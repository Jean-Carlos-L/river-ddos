# Design Document

## Overview

Este diseño cierra el MVP de RiverDDoS con lo que los specs `alert-engine`, `alert-engine-gaps` y `simulator` no cubren: historial de lecturas, panel de monitoreo, alojamiento en S3 y CloudFront, CI/CD, alarmas, prueba de humo, registro del webhook, interruptor de simulación, higiene del repositorio y runbook.

Lenguaje de implementación: TypeScript (Node.js 24) y scripts `.mjs` para operación.

### Decisiones clave

| # | Decisión | Motivo |
|---|---|---|
| D1 | Las lecturas se persisten como serie temporal nueva: `pk = SERIES#<source>#<stationId>`, `sk = T#<timestamp con 13 dígitos>`, con TTL de 7 días. | Hoy `repositories.ts` solo guarda estado, marcas de dedupe (`READING#…`, una por `pk`) y outbox. Ninguna permite consultar por rango. El prefijo numérico fijo de 13 dígitos hace que el orden lexicográfico sea el cronológico. Satisface 1.8 con `Query … BETWEEN`, sin índice nuevo ni escaneo. |
| D2 | `evaluate` escribe la serie con `putReadings` antes de evaluar. | Es el único punto donde pasan lecturas reales y simuladas por la misma tubería. La escritura es idempotente: reescribir la misma clave y el mismo valor no cambia nada. |
| D3 | La lógica de armado del historial es una función pura en el dominio: `buildReadingHistory(readings, now)`. | Cumple la regla de dominio puro y permite pruebas de propiedades. El handler `api` solo orquesta: valida la estación, llama a `repositories.queryReadings` dos veces (una por fuente) y delega en la función. |
| D4 | El panel separa la lógica de la presentación: funciones puras en `apps/web/src/model/` y componentes delgados. | Las reglas de marcadores, series, frescura y reducción de estado se prueban con propiedades sin renderizar. |
| D5 | La URL de la API llega al panel por `config.json` generado por el despliegue. `VITE_API_URL` queda como valor de desarrollo. | Hay una dependencia circular: la CORS de la API necesita el dominio de la Distribución, y el panel necesita la URL de la API antes de construirse. Con `config.json` (`Source.jsonData` de `BucketDeployment`) el build no depende del stack. **Pide confirmar**: el requisito 8.3 dice "en tiempo de build". Propongo ajustarlo a "`VITE_API_URL` en desarrollo y `config.json` en producción". |
| D6 | El `Content-Security-Policy` permite `connect-src 'self' https://*.execute-api.<región>.amazonaws.com`. | Evita que la Distribución referencie la URL de la API, lo que cerraría el ciclo con la CORS. |
| D7 | El Interruptor de Simulación es la variable de entorno `SIMULATE_ENABLED` de la Lambda `api`, tomada del contexto `simulateEnabled` (por defecto `false`). | Sin ruta ni recurso nuevo. El rechazo es lógico (404), no de infraestructura. |
| D8 | El Flujo de CD usa un rol OIDC y `cdk deploy --require-approval never`, protegido por el entorno `production`. | La aprobación humana la aporta el entorno, no el CLI. |
| D9 | La Prueba de Humo y el Script de Webhook comparten `scripts/lib/outputs.mjs` y `scripts/lib/redact.mjs`. | Un solo lector de salidas del stack y una sola función de ocultación de secretos. |

### Dependencias con otros specs

- El stack ya tiene la alarma de antigüedad del outbox solo si `alert-engine-gaps` 5.2 está hecha. La tarea de alarmas de este spec la conecta al tópico y falla si no existe.
- `POST /simulate` y `GET /stations` los entrega `alert-engine-gaps` 4.3. Este spec añade `simulationEnabled` a la respuesta y el rechazo 404.
- El panel de simulación es del spec `simulator`. Este spec crea el esqueleto de `apps/web` (resuelve la pregunta abierta 3 del spec `simulator`).

## Architecture

```mermaid
flowchart LR
  U[Usuario] -->|HTTPS| CF[CloudFront]
  CF -->|OAC| S3[(Bucket del Panel)]
  U -->|fetch| APIGW[API Gateway HTTP]
  APIGW --> API[Lambda api]
  API -->|Query SERIES#| DDB[(DynamoDB)]
  EV[Lambda evaluate] -->|putReadings| DDB
  CW[CloudWatch Alarms] --> SNS[Tópico de Alertas Operativas]
  SNS --> MAIL[Correo opcional]
  GH[GitHub Actions] -->|OIDC| AWS[cdk deploy]
  AWS --> CF
  GH --> SMOKE[smoke-test.mjs]
  SMOKE --> CF
  SMOKE --> APIGW
```

Orden del Flujo de CD:

```mermaid
sequenceDiagram
  participant Dev as Operador
  participant GH as Flujo de CD
  participant AWS as AWS
  Dev->>GH: workflow_dispatch
  GH->>GH: espera aprobación del entorno production
  GH->>GH: typecheck, test, build:web
  GH->>AWS: OIDC, cdk deploy
  GH->>AWS: lee salidas del stack
  GH->>GH: smoke-test.mjs
  GH->>Dev: resumen del flujo
```

## Components and Interfaces

### Dominio (`packages/domain/src/`)

`history.ts` (nuevo, puro):

```ts
export const HISTORY_WINDOW_MS = 48 * 60 * 60 * 1000;

export interface HistoryPoint { timestamp: number; levelCm: number }
export interface SourceHistory { source: DataSource; readings: HistoryPoint[] }
export interface ReadingHistory {
  stationId: string;
  from: number;
  to: number;
  ideam: SourceHistory;
  simulation: SourceHistory;
}

/** Filtra [now - 48 h, now], separa por fuente, ordena ascendente y proyecta a HistoryPoint. */
export function buildReadingHistory(
  stationId: string,
  readings: readonly Reading[],
  now: number,
): ReadingHistory;
```

### Servicios (`services/src/`)

`common/repositories.ts` (ampliado):

```ts
export function buildSeriesKey(stationId: string, source: DataSource, timestamp: number): ItemKey;
export async function putReadings(readings: readonly Reading[], now: number, deps?: RepositoryDeps): Promise<void>;
export async function queryReadings(
  stationId: string, source: DataSource, from: number, to: number, deps?: RepositoryDeps,
): Promise<Reading[]>;
```

- `putReadings` usa `BatchWriteCommand` en bloques de 25, reintenta `UnprocessedItems` con espera exponencial y fija `ttl = now/1000 + 7 días`.
- `queryReadings` usa `QueryCommand` con `pk = :pk AND sk BETWEEN :from AND :to`, pagina con `LastEvaluatedKey`.

`api/handler.ts` (ampliado):

| Ruta | Comportamiento |
|---|---|
| `GET /stations/{stationId}/readings` | Busca la estación en `STATIONS`. Si no existe, 404 en español sin llamar al repositorio. Si existe, consulta ambas fuentes, llama a `buildReadingHistory` y responde 200. |
| `GET /stations` | Se agrega `simulationEnabled: boolean`. |
| `POST /simulate` | Si `SIMULATE_ENABLED !== 'true'`, responde 404 `{ message: 'No disponible' }`, registra `simulate_rejected` con `stationId` ausente y sin cuerpo, y no publica. |

Respuesta de historial:

```json
{
  "stationId": "…", "from": 0, "to": 0,
  "ideam": { "source": "ideam", "readings": [{ "timestamp": 0, "levelCm": 0 }] },
  "simulation": { "source": "simulation", "readings": [] }
}
```

### Panel (`apps/web/src/`)

Esqueleto: Vite, React 19, Leaflet con `react-leaflet`, Recharts, Vitest y Testing Library.

Modelo puro en `model/`:

| Módulo | Función | Responsabilidad |
|---|---|---|
| `markers.ts` | `toMarkerViews(stations)` | Un `MarkerView` por estación: coordenadas, `label` de texto, `tone` (`normal`, `vigilancia`, `alerta`, `neutral`). `unavailable` o ausencia de dato `ideam` produce `neutral` con "Sin datos". |
| `freshness.ts` | `freshnessNotice(freshness)` y `displayState(station)` | Aviso de `stale` y `unavailable`. `displayState` nunca devuelve un estado de alerta cuando la Frescura es `unavailable`. |
| `chartData.ts` | `toChartSeries(history, showSimulation)` y `toTableRows(series)` | Dos series independientes y filas de tabla derivadas de los mismos puntos. |
| `time.ts` | `formatColombiaTime(ts)` | Formato `America/Bogota` (UTC-5, sin horario de verano) con `Intl.DateTimeFormat`. |
| `refresh.ts` | `refreshReducer(state, action)` | Estados `loading`, `ready`, `error`, con `data`, `lastSuccessAt` y `refreshFailed`. |

Componentes: `App`, `StationMap`, `StationList`, `TrendChart` (con `ReadingsTable`), `FreshnessBadge`, `Notices`, `LoadingState`, `ErrorState`. `Notices.tsx`, `texts.ts`, `api.ts` y `series.ts` ya existen y se reutilizan o refactorizan, no se duplican.

Hooks: `useStations` (consulta cada 10 min con `AbortController` y cancelación al desmontar) y `useReadings(stationId)`.

Configuración: `config.ts` lee `/config.json` en producción y `import.meta.env.VITE_API_URL` en desarrollo.

### Infraestructura (`infra/lib/river-ddos-stack.ts`)

- **Panel**: `s3.Bucket` (`BLOCK_ALL`, `S3_MANAGED`, `enforceSSL`, `RemovalPolicy.RETAIN`) y `cloudfront.Distribution` con `S3BucketOrigin.withOriginAccessControl`, `REDIRECT_TO_HTTPS`, `defaultRootObject: index.html`, `errorResponses` 403 y 404 → `/index.html` con 200, y `ResponseHeadersPolicy` con HSTS, `nosniff`, `Referrer-Policy` y CSP.
- **Publicación**: dos `BucketDeployment`. El primero publica `apps/web/dist` con `Cache-Control: public,max-age=31536000,immutable` para `assets/*` y `max-age=60` para `index.html`. El segundo publica `config.json` con `Source.jsonData`. Ambos usan `distribution` y `distributionPaths: ['/*']`. Si `apps/web/dist/index.html` no existe, el constructor lanza `Error('Falta el build del panel. Ejecuta: npm run build:web')`.
- **Salidas**: `PanelUrl`, `PanelBucketName`, `DistributionId`, `ApiUrl`, `TelegramWebhookUrl` (esta ya existe).
- **CORS de la API**: `corsPreflight` con `allowOrigins` = `https://<dominio de la Distribución>` y `http://localhost:5173`, métodos `GET`, `POST`, `OPTIONS`.
- **Límite de tasa de historial**: nueva ruta `GET /stations/{stationId}/readings` con `ThrottlingRateLimit` y `ThrottlingBurstLimit` propios en `routeSettings`.
- **Observabilidad**: `sns.Topic` con `masterKey` gestionada (`alias/aws/sns` no sirve para alarmas de CloudWatch, así que se crea una `kms.Key` con permiso para `cloudwatch.amazonaws.com`). Alarmas:
  - `ApproximateNumberOfMessagesVisible >= 1` por cada DLQ.
  - `Errors >= 1`, 2 de 2 períodos de 5 minutos, por cada Lambda.
  - `NotificationFailed > 0`, un período de 5 minutos.
  - Acción de la alarma del outbox existente.
  - `treatMissingData: NOT_BREACHING` en todas.
  - `cloudwatch.Dashboard` con colas, errores y `StateChanged`.
  - Correo opcional con el contexto `alertEmail`.
- **Interruptor**: `SIMULATE_ENABLED` en el entorno de `api`, tomado de `this.node.tryGetContext('simulateEnabled')` con comparación estricta a `true` o `'true'`.

### Scripts (`scripts/`)

| Archivo | Interfaz |
|---|---|
| `lib/outputs.mjs` | `readStackOutputs(stackName)` usa `DescribeStacks` y devuelve un objeto con `PanelUrl`, `ApiUrl`, `TelegramWebhookUrl`, etc. |
| `lib/redact.mjs` | `redact(text, secrets)` reemplaza cada secreto por `***`. |
| `smoke-test.mjs` | Exporta `runChecks({ outputs, fetchFn, stations })` y una función por verificación. `main()` imprime una línea por verificación y sale con código 1 si alguna falla. Cada `fetch` usa `AbortSignal.timeout(10_000)`. |
| `set-webhook.mjs` | Lee `/river-ddos/telegram-bot-token` y `/river-ddos/webhook-secret` desde SSM con descifrado, llama `setWebhook` con `url` y `secret_token`, luego `getWebhookInfo`, y compara la URL. Sin argumentos de CLI para secretos. |
| `probe-ideam.mjs` | Consulta el dataset `bdmn-sqnh` y muestra una tabla de estaciones; es el script que citan `structure.md` y la skill. |

### CI/CD (`.github/workflows/`)

- `ci.yml` (ampliado): `permissions: contents: read`, `concurrency` con `cancel-in-progress: true`, acciones fijadas por versión mayor, y pasos `typecheck`, `test`, `build:web`, `synth` además de los actuales.
- `deploy.yml` (nuevo): `workflow_dispatch`, `environment: production`, `permissions: id-token: write, contents: read`, `concurrency: { group: deploy-production, cancel-in-progress: false }`, `aws-actions/configure-aws-credentials` con `role-to-assume` desde `vars.AWS_DEPLOY_ROLE_ARN`, pasos de verificación, `npm run deploy`, `node scripts/smoke-test.mjs` y escritura del resultado en `$GITHUB_STEP_SUMMARY`.

### Documentación

`README.md`, `docs/operacion.md`, `docs/oidc-despliegue.md`, y corrección de `.gitignore`, `.kiro/skills/` y referencias al nombre anterior del proyecto.

## Data Models

Ítem de serie temporal en la tabla única:

| Atributo | Tipo | Valor |
|---|---|---|
| `pk` | S | `SERIES#<source>#<stationId>` |
| `sk` | S | `T#` + timestamp con relleno de ceros a 13 dígitos |
| `levelCm` | N | Entero en centímetros |
| `timestamp` | N | Unix ms |
| `ttl` | N | Unix s, `now + 7 días` |

El prefijo por fuente garantiza que real y simulación nunca compartan partición. Volumen estimado: unas pocas decenas de ítems por estación y día.

`GET /stations` añade `simulationEnabled: boolean`. No hay otros cambios de contrato.

`config.json` del panel: `{ "apiUrl": "https://…" }`.

## Error Handling

| Situación | Respuesta |
|---|---|
| Estación inexistente en el historial | 404, mensaje en español, sin consulta a DynamoDB. |
| Falla de DynamoDB al consultar el historial | 500 con mensaje genérico en español; el detalle va al log sin datos personales. |
| `POST /simulate` con interruptor apagado | 404 y log `simulate_rejected`. |
| `putReadings` con `UnprocessedItems` persistente | Lanza error; SQS reintenta el mensaje y, tras 3 intentos, va a la DLQ, que dispara alarma. |
| `GET /stations` falla en el panel | Carga inicial: `ErrorState` con "Reintentar". Actualización periódica: se conservan los datos y se muestra un aviso. |
| `GET …/readings` falla | `ErrorState` en el área de la gráfica con "Reintentar". |
| `apps/web/dist` ausente al sintetizar | `Error` con la instrucción `npm run build:web`. |
| Smoke: verificación fallida o timeout | Código de salida 1, línea con el nombre de la verificación, secretos ocultos. |
| `setWebhook` rechazado | Código de salida 1, código de error de Telegram, sin token ni secreto. |

## Testing Strategy

- **Propiedades** (Vitest + fast-check, mínimo 100 iteraciones, etiqueta `Feature: project-completion, Property N`): una prueba por propiedad abajo, junto al archivo que prueba.
- **Ejemplos**: handler `api` con repositorio simulado (404, `simulationEnabled`, rechazo de `/simulate`), componentes con Testing Library (carga, error, popup, avisos, `aria-live`, `lang`), temporizadores falsos (10 min, timeout de 10 s), escaneo de textos prohibidos y de secretos en archivos versionados.
- **Integración**: `queryReadings` y `putReadings` contra DynamoDB Local (job de CI existente), con verificación de orden y ventana.
- **Infraestructura**: pruebas con `Template.fromStack` de `aws-cdk-lib/assertions` para bucket, Distribución, encabezados, CORS, throttling, alarmas, tópico, tablero, salidas y variable `SIMULATE_ENABLED`. No se usan pruebas de propiedades para IaC.
- **Flujos y runbook**: verificación estática de YAML (permisos, concurrencia, OIDC, versiones fijadas) y de que `docs/operacion.md` tenga los encabezados exigidos. El diseño responsivo y la navegación por teclado (6.1, 6.6, 2.7) se revisan a mano.

## Correctness Properties

*Una propiedad es una afirmación que debe cumplirse para toda entrada válida. Sirve de puente entre la especificación legible y la verificación automática.*

### Property 1: Historial acotado, separado, ordenado y completo

*Para todo* conjunto de lecturas con fuentes y marcas de tiempo arbitrarias, en cualquier orden y con listas vacías posibles, y para todo `now`, `buildReadingHistory` devuelve en `ideam` solo lecturas con `source = 'ideam'` y en `simulation` solo las de `simulation`; cada lista tiene marcas dentro de `[now − 48 h, now]`, ordenadas de forma ascendente; cada elemento tiene `timestamp` y `levelCm`; y la unión de ambas listas es igual al subconjunto de la entrada dentro de la ventana.

**Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.6**

### Property 2: Marcadores fieles al catálogo y al estado

*Para toda* lista de estaciones con estado `ideam` arbitrario (incluida la ausencia de dato), `toMarkerViews` produce exactamente un marcador por estación, en sus coordenadas, con una etiqueta de texto no vacía; el tono depende solo del estado `ideam`; y si no hay dato, el tono es `neutral` y la etiqueta es "Sin datos".

**Validates: Requirements 2.1, 2.2, 2.3, 2.5, 2.8**

### Property 3: Series independientes y tabla equivalente

*Para todo* historial y para todo valor de `showSimulation`, `toChartSeries` no incluye en la serie `ideam` ningún punto de `simulation` ni al revés; y `toTableRows` contiene exactamente los mismos pares (marca de tiempo, nivel) que las series de la gráfica.

**Validates: Requirements 3.3, 3.8**

### Property 4: Hora local de Colombia

*Para toda* marca de tiempo, `formatColombiaTime` produce la hora de UTC−5 correspondiente; es decir, formatear `t` y formatear `t + 5 h` en UTC coinciden en los campos de reloj.

**Validates: Requirements 3.9**

### Property 5: Frescura visible y estado vigente

*Para toda* estación con Frescura `fresh`, `stale` o `unavailable` y estado de alerta arbitrario, `freshnessNotice` devuelve un aviso no vacío si y solo si la Frescura no es `fresh`, y `displayState` nunca devuelve `vigilancia` ni `alerta` cuando la Frescura es `unavailable`.

**Validates: Requirements 4.2, 4.3**

### Property 6: Una falla periódica conserva los datos

*Para toda* secuencia de resultados de consulta (éxito con datos o fallo), `refreshReducer` termina con `data` igual a los datos del último éxito (o ausentes si no hubo ninguno), y con `refreshFailed = true` si y solo si el último resultado fue un fallo posterior a algún éxito.

**Validates: Requirements 5.5**

### Property 7: Verificación de la lista de estaciones

*Para toda* respuesta de `GET /stations` con un subconjunto arbitrario de estaciones y un código de estado arbitrario, la verificación de la Prueba de Humo pasa si y solo si el código es 200 y la respuesta contiene todos los `stationId` del catálogo.

**Validates: Requirements 12.2**

### Property 8: Ocultación de secretos

*Para todo* texto y toda lista de secretos no vacíos (de al menos 4 caracteres), `redact(text, secrets)` no contiene ningún secreto como subcadena, y deja intacto un texto que no contiene ninguno.

**Validates: Requirements 12.9, 13.5**
