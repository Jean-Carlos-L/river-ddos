# Implementation Plan — Alert Engine

## Overview

El plan sigue el orden natural de dependencias del diseño: primero los tipos compartidos y el scaffolding, luego todo el dominio puro (adaptador, reglas, frescura, mensajes) junto con sus property tests, después la capa de acceso a datos, luego los tres handlers en paralelo con la infraestructura CDK, y finalmente los tests de integración end-to-end.

## Tasks

- [x] 1. Scaffolding del proyecto y tipos compartidos
  - [x] 1.1 Inicializar `package.json` raíz con workspaces (`packages/domain`, `services`, `apps/web`, `infra`), instalar TypeScript 5, Node 24, Vitest y fast-check
    _Requirements: 1.1_
  - [x] 1.2 Crear `packages/domain/src/types.ts` con `DataSource`, `AlertState`, `DataFreshness`, `Reading`, `StationThresholds`, `EvaluationResult` y `StationStateChangedEvent`
    _Requirements: 1.2, 4.1, 4.2, 4.6_
  - [x] 1.3 Crear `packages/domain/src/stations.ts` con el catálogo de estaciones del río Cauca (Riofrío y Bugalagrande): `stationId`, coordenadas, `municipio`, `notifyMunicipios` y umbrales de referencia (`vigilanciaCm`, `alertaCm`, `riseLimitCm`)
    _Requirements: 2.3, 4.1, 4.2_
  - [x] 1.4 Configurar `tsconfig.json` estricto en `packages/domain` (sin `any`, sin imports externos de AWS/Express/I/O)
    _Requirements: 1.2_

- [x] 2. Dominio puro — adaptador IDEAM y validación
  - [x] 2.1 Implementar `packages/domain/src/sources/ideam.ts`: interfaz `IdeamRow` con los nombres de columna de `bdmn-sqnh`, función `parseIdeamRow(row, now)` que valida `valorobservado > 0`, `fechaobservacion` ISO-8601 no futura, `codigoestacion` en catálogo, convierte metros → cm con `Math.round` y asigna `source: 'ideam'`
    _Requirements: 2.1, 2.2, 2.3, 2.4_
  - [x] 2.2 Escribir tests unitarios Vitest para `parseIdeamRow`: casos válidos, `valorobservado ≤ 0`, fecha inválida, fecha futura, `codigoestacion` desconocido, conversión a cm
    _Requirements: 2.1, 2.2, 2.3, 2.4_
  - [x] 2.3 Escribir **Property 1** (fast-check): conversión metros → cm produce `Math.round(m * 100)` para cualquier `m > 0`
    _Requirements: 1.2, 2.4_
  - [x] 2.4 Escribir **Property 2** (fast-check): `parseIdeamRow` con el mismo input produce objetos `Reading` iguales (determinismo)
    _Requirements: 1.5_
  - [x] 2.5 Escribir **Property 3** (fast-check): `filterByKnownStations` con registros de estaciones conocidas devuelve la lista completa sin descartar ninguno
    _Requirements: 2.3_

- [x] 3. Dominio puro — reglas de evaluación
  - [x] 3.1 Implementar `packages/domain/src/rules/levelRule.ts`: `applyLevelRule(levelCm, thresholds)` con comparación estricta `>`
    _Requirements: 4.1, 4.4_
  - [x] 3.2 Implementar `packages/domain/src/rules/trendRule.ts`: `applyTrendRule(readings, thresholds, now)` que calcula la subida en las últimas 24 h, devuelve `null` si la serie cubre < 2 horas
    _Requirements: 4.2, 4.5_
  - [x] 3.3 Implementar `packages/domain/src/rules/combineStates.ts`: exportar `SEVERITY` y `combineStates(...states)`
    _Requirements: 4.3_
  - [x] 3.4 Implementar `packages/domain/src/rules/evaluate.ts`: `evaluateStation(readings, thresholds, now)` que orquesta las tres funciones y devuelve `EvaluationResult` con `trendApplied`
    _Requirements: 4.1, 4.2, 4.3, 4.5_
  - [x] 3.5 Escribir tests unitarios para `applyLevelRule`: estado a cada umbral, igualdad exacta al umbral (no escala), por debajo, por encima
    _Requirements: 4.1, 4.4_
  - [x] 3.6 Escribir tests unitarios para `applyTrendRule`: serie ≥ 24 h con subida que supera límite, serie < 2 horas (devuelve null), subida igual al límite (no escala)
    _Requirements: 4.2, 4.4, 4.5_
  - [x] 3.7 Escribir **Property 4** (fast-check): `applyLevelRule` es monotona — nivel mayor nunca produce estado de menor severidad
    _Requirements: 4.1, 4.4_
  - [x] 3.8 Escribir **Property 5** (fast-check): `applyTrendRule` nunca devuelve `'normal'` cuando la subida supera `riseLimitCm` y la serie cubre ≥ 2 horas
    _Requirements: 4.2_
  - [x] 3.9 Escribir **Property 6** (fast-check): `combineStates(a, b)` siempre devuelve el estado de mayor severidad entre `a` y `b`
    _Requirements: 4.3_

- [x] 4. Dominio puro — frescura y mensajes
  - [x] 4.1 Implementar `packages/domain/src/freshness.ts`: `computeFreshness(lastTimestamp, now)` con umbrales 25 h (`stale`) y 48 h (`unavailable`)
    _Requirements: 5.2, 5.5_
  - [x] 4.2 Escribir tests unitarios para `computeFreshness`: 0 h (fresh), 24 h (fresh), 25 h + 1 ms (stale), 48 h + 1 ms (unavailable), exactamente en umbral (no escala)
    _Requirements: 5.2, 5.5_
  - [x] 4.3 Escribir **Property 8** (fast-check): `computeFreshness` es monotona — si `t1` es `stale`, cualquier `t2 > t1` es `stale` o `unavailable`
    _Requirements: 5.2, 5.5_
  - [x] 4.4 Implementar `packages/domain/src/messages.ts`: `formatAlertMessage({ municipio, estadoNuevo, nivelCm, source })` en español de Colombia con prefijo `"SIMULACIÓN"` para simulación y advertencia de umbrales no oficiales
    _Requirements: 7.2, 7.3_
  - [x] 4.5 Escribir tests unitarios para `formatAlertMessage`: cada estado, source real vs simulación (prefijo), presencia de municipio y nivel en cm
    _Requirements: 7.2, 7.3_
  - [x] 4.6 Escribir **Property 9** (fast-check): `formatAlertMessage` incluye municipio, estado, nivel en cm, advertencia de no oficial, y prefijo SIMULACIÓN cuando corresponde
    _Requirements: 7.2, 7.3, 9.4_

- [x] 5. Capa de acceso a datos — `repositories.ts`
  - [x] 5.1 Crear `services/src/common/repositories.ts` con funciones: `getStationState`, `putStationState` (con `ConditionExpression: attribute_not_exists(sk)`), `getSubscribersByMunicipality`, `deleteSubscription`, `getProcessedEvent`, `putProcessedEvent` (con TTL en segundos)
    _Requirements: 3.2, 5.1, 7.6, 8.1, 8.3_
  - [x] 5.2 Implementar `buildStateKey(stationId, source)` en `repositories.ts`: `pk = STATION#<stationId>`, `sk = STATE#<source>` — garantiza aislamiento real/simulación
    _Requirements: 9.2, 9.6_
  - [x] 5.3 Escribir **Property 11** (fast-check): `buildStateKey(stationId, 'ideam').sk ≠ buildStateKey(stationId, 'simulation').sk` para cualquier `stationId`
    _Requirements: 9.2, 9.6_
  - [x] 5.4 Escribir tests unitarios para `repositories.ts` con cliente DynamoDB mockeado: escritura condicional exitosa, `ConditionalCheckFailedException`, query de suscriptores, eliminación de suscripción, `putProcessedEvent` con TTL correcto
    _Requirements: 3.2, 3.3, 7.6, 8.3_

- [x] 6. Lambda `ingest`
  - [x] 6.1 Implementar `services/src/ingest/handler.ts`: consulta Socrata `bdmn-sqnh` con timeout 10 s filtrando por `codigoestacion` del catálogo para las últimas 26 horas; en error HTTP o timeout, carga `fixtures/`; valida y normaliza lecturas con `parseIdeamRow`; publica un mensaje SQS por estación; loguea rechazos con Powertools Logger
    _Requirements: 1.1, 1.2, 1.3, 1.4, 2.1, 2.2, 2.3, 6.2_
  - [x] 6.2 Manejar el caso de estación sin lecturas: conservar estado existente en DynamoDB sin sobrescribir; registrar alerta operacional si ninguna estación tiene lecturas
    _Requirements: 6.1, 6.2_
  - [x] 6.3 Escribir tests unitarios con HTTP mockeado: respuesta Socrata válida produce mensajes SQS correctos, timeout activa fallback a fixtures, registros inválidos son descartados sin interrumpir el lote
    _Requirements: 1.3, 1.4, 2.1, 2.2, 2.3_
  - [x] 6.4 Añadir instrumentación X-Ray y métrica Powertools al handler de ingesta
    _Requirements: 10.1, 10.5_

- [x] 7. Lambda `evaluate`
  - [x] 7.1 Implementar `services/src/evaluate/handler.ts` siguiendo el flujo del diseño: deserializar `EvaluationMessage`, validar `stationId`, leer estado previo, verificar timestamp duplicado, llamar `evaluateStation`, calcular `computeFreshness`, escribir con `putStationState` condicional, publicar `StationStateChanged` solo si el estado cambió
    _Requirements: 3.1, 3.2, 3.3, 4.1, 4.2, 4.3, 4.6, 4.7, 5.1, 5.2, 6.3_
  - [x] 7.2 Escribir **Property 7** (fast-check): para cualquier par `(prevState, newState)`, se publica un evento si y solo si `prevState ≠ newState`
    _Requirements: 4.6, 4.7_
  - [x] 7.3 Escribir tests unitarios con DynamoDB y EventBridge mockeados: transición de estado publica evento, mismo estado no publica, `ConditionalCheckFailedException` tratada como éxito, `stationId` desconocido descartado sin DLQ, frescura calculada correctamente
    _Requirements: 3.1, 3.2, 3.3, 4.6, 4.7, 5.2, 6.3_
  - [x] 7.4 Emitir métrica `StateChanged` (etiquetada con `stationId` y `source`) al publicar evento en el bus
    _Requirements: 10.2_
  - [x] 7.5 Añadir instrumentación X-Ray al handler de evaluación
    _Requirements: 10.5_

- [x] 8. Lambda `notify`
  - [x] 8.1 Implementar `services/src/notify/handler.ts`: deduplicar por `eventId` antes de cualquier operación, obtener suscriptores del municipio, formatear mensaje con `formatAlertMessage`, enviar a Telegram con backoff exponencial (1 s / 2 s / 4 s, máx 3 reintentos), capturar 403 y eliminar suscripción, continuar con el siguiente suscriptor en caso de agotamiento, registrar `eventId` procesado con TTL 24 h
    _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 8.1, 8.2, 8.3_
  - [x] 8.2 Escribir **Property 10** (fast-check): procesar el mismo `eventId` N veces produce exactamente una llamada a la API de Telegram
    _Requirements: 8.1, 8.2_
  - [x] 8.3 Escribir **Property 12** (fast-check): ningún payload de log de `notify` contiene la clave `chatId`
    _Requirements: 10.1_
  - [x] 8.4 Escribir tests unitarios con Telegram mockeado: envío exitoso, reintento en 429 (backoff), agotamiento de reintentos (DLQ), eliminación de suscripción en 403, deduplicación de `eventId`
    _Requirements: 7.4, 7.5, 7.6, 8.1, 8.2_
  - [x] 8.5 Emitir métrica `NotificationFailed` (etiquetada con `municipio`) al agotar reintentos; añadir X-Ray
    _Requirements: 10.3, 10.5_

- [x] 9. Infraestructura CDK
  - [x] 9.1 Crear `infra/lib/river-ddos-stack.ts` con tabla DynamoDB `river-ddos-table`: clave primaria `pk (S)` + `sk (S)`, TTL en atributo `ttl`, billing mode PAY_PER_REQUEST
    _Requirements: 5.1, 8.3_
  - [x] 9.2 Declarar cola SQS `evaluation-queue` con `maxReceiveCount=3` y su DLQ; cola `notify-queue` con `maxReceiveCount=3` y su DLQ
    _Requirements: 7.5, 10.4_
  - [x] 9.3 Declarar EventBridge bus `river-ddos`, regla que filtra eventos `StationStateChanged` y los enruta a `notify-queue`; EventBridge Scheduler horario que invoca Lambda `ingest`
    _Requirements: 1.1, 4.6_
  - [x] 9.4 Declarar las cinco Lambdas (`ingest`, `evaluate`, `notify`, `telegram-bot`, `api`) con `tracing: Tracing.ACTIVE` para X-Ray; otorgar permisos con `grantRead*` / `grantWrite*` / `grantSendMessages` sin políticas inline amplias
    _Requirements: 10.4, 10.5_
  - [x] 9.5 Leer tokens de SSM Parameter Store bajo `/river-ddos/telegram-bot-token` y `/river-ddos/webhook-secret`; configurar rate limit en API Gateway para `POST /simulate`
    _Requirements: 9.5_
  - [x] 9.6 Verificar `npm run synth` sin errores ni warnings de seguridad CDK
    _Requirements: 9.5, 10.4_

- [x] 10. Integración y checkpoint final
  - [x] 10.1 Escribir test de integración del pipeline completo: `ingest` (fixture) → `evaluate` → `notify` con DynamoDB Local y Telegram mockeado; verificar que un cambio de estado produce exactamente un mensaje Telegram y que re-ejecutar el mismo fixture no produce un segundo mensaje
    _Requirements: 1.4, 3.1, 4.6, 7.1, 8.1_
  - [x] 10.2 Verificar aislamiento de simulación end-to-end: inyectar lectura simulada vía `POST /simulate`, confirmar que el estado real en DynamoDB no cambia y que el mensaje Telegram lleva prefijo "SIMULACIÓN"
    _Requirements: 9.1, 9.2, 9.3, 9.4, 9.6_
  - [x] 10.3 Ejecutar `npm test` (suite completa Vitest), `npm run typecheck` y `npm run synth`; corregir todos los fallos
    _Requirements: 1.1–10.5_

## Notes

- Las propiedades fast-check (Property N) se ubican junto al archivo que prueban, en `*.property.test.ts`.
- `npm test` ejecuta toda la suite Vitest incluyendo property tests.
- Los handlers nunca construyen clientes DynamoDB directamente; todo acceso pasa por `repositories.ts`.
- Ninguna función de `packages/domain/` llama a `Date.now()`; el tiempo siempre se recibe como parámetro.
- Los umbrales en `stations.ts` son de referencia (percentiles históricos), no oficiales; documentarlos así en el código.

---

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3", "1.4"] },
    { "id": 1, "tasks": ["2.1", "2.2", "2.3", "2.4", "2.5", "3.1", "3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9", "4.1", "4.2", "4.3", "4.4", "4.5", "4.6"] },
    { "id": 2, "tasks": ["5.1", "5.2", "5.3", "5.4"] },
    { "id": 3, "tasks": ["6.1", "6.2", "6.3", "6.4", "7.1", "7.2", "7.3", "7.4", "7.5", "8.1", "8.2", "8.3", "8.4", "8.5", "9.1", "9.2", "9.3", "9.4", "9.5", "9.6"] },
    { "id": 4, "tasks": ["10.1", "10.2", "10.3"] }
  ]
}
```
