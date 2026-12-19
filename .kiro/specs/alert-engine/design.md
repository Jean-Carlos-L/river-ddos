# Design Document — Alert Engine

## Overview

El motor de alertas implementa un pipeline event-driven de tres etapas: **ingesta** (descarga y normalización de lecturas IDEAM), **evaluación** (aplicación de reglas de dominio y persistencia de estado) y **notificación** (envío Telegram a suscriptores). Las tres etapas están desacopladas mediante SQS y EventBridge, lo que permite reintentos independientes, idempotencia y tolerancia a fallos sin acoplamiento temporal entre Lambdas.

### Decisiones clave

| Decisión | Alternativa descartada | Razón |
|---|---|---|
| Dominio puro en `packages/domain/` | Lógica en el handler | Permite testear reglas sin infraestructura AWS |
| Escritura condicional DynamoDB por `(pk, sk)` | Verificar antes de escribir (check-then-act) | Elimina race condition bajo concurrencia SQS |
| Deduplicación de eventos en DynamoDB (TTL 24 h) | FIFO SQS | FIFO tiene límite de 300 TPS; DynamoDB escala sin límite de grupo |
| Partición separada `source#simulation` en DynamoDB | Tabla separada | Mantiene un único acceso vía `repositories.ts`, evita proliferación de tablas |
| Fallback a fixtures locales en `ingest` | Reintentar y fallar | Los datos IDEAM llegan con hasta 24 h de retraso; un fallo puntual no debe detener el sistema |
| Bus EventBridge `river-ddos` para `StationStateChanged` | Invocar `notify` directamente | Desacopla evaluate de notify; permite añadir consumidores futuros sin cambiar evaluate |

---

## Architecture

```mermaid
flowchart TD
    SCH[EventBridge Scheduler\ncada hora] -->|invoke| INGEST[Lambda ingest]
    API_SIM[POST /simulate\nAPI Gateway] -->|invoke| INGEST

    INGEST -->|SendMessage batch| SQS_EVAL[SQS\nevaluation-queue\n+ DLQ]
    SQS_EVAL -->|trigger| EVALUATE[Lambda evaluate]

    EVALUATE -->|PutItem conditional| DDB[(DynamoDB\nriver-ddos-table)]
    EVALUATE -->|PutEvents| EB[EventBridge\nbus river-ddos\nStationStateChanged]

    EB -->|trigger via SQS| SQS_NOTIFY[SQS\nnotify-queue\n+ DLQ]
    SQS_NOTIFY -->|trigger| NOTIFY[Lambda notify]

    NOTIFY -->|GetItem subscribers| DDB
    NOTIFY -->|sendMessage| TG[Telegram Bot API]
    NOTIFY -->|PutItem dedup| DDB

    DDB -.->|read state| API_GET[GET /stations\nLambda api]

    IDEAM[API Socrata\nbdmn-sqnh] -.->|fetch| INGEST
    FIXTURES[fixtures/\ncontingencia] -.->|fallback| INGEST
```

El flujo de simulación es idéntico al real: `POST /simulate` llama a la misma Lambda `ingest` con un payload marcado `source: 'simulation'`. La bifurcación real/simulada ocurre únicamente en la clave de DynamoDB y en el formateador de mensajes Telegram.

---

## Components and Interfaces

### `packages/domain/` — Dominio puro

#### Tipos centrales

```typescript
type DataSource = 'ideam' | 'simulation';

type AlertState = 'normal' | 'vigilancia' | 'alerta';

type DataFreshness = 'fresh' | 'stale' | 'unavailable';

interface Reading {
  stationId: string;
  sensorId: string;
  timestamp: number;       // Unix ms, UTC
  levelCm: number;         // entero, centímetros
  source: DataSource;
}

interface StationThresholds {
  stationId: string;
  vigilanciaCm: number;
  alertaCm: number;
  riseLimitCm: number;     // subida máxima en 24 h antes de vigilancia
}

interface EvaluationResult {
  stationId: string;
  state: AlertState;
  levelCm: number;
  timestamp: number;
  source: DataSource;
  trendApplied: boolean;
}
```

#### `sources/ideam.ts` — Adaptador IDEAM

```typescript
// Único lugar donde viven los nombres de columna del dataset bdmn-sqnh
interface IdeamRow {
  codigoestacion: string;
  codigosensor: string;
  fechaobservacion: string;   // ISO-8601
  valorobservado: string;     // metros, como string
  unidadmedida: string;
}

function parseIdeamRow(row: IdeamRow, now: number): Reading | null
// Devuelve null si el registro no pasa validación (Req 2.1–2.3)
// Convierte metros → cm con Math.round (Req 2.4)
// Asigna source: 'ideam'
```

#### `rules/levelRule.ts`

```typescript
function applyLevelRule(
  levelCm: number,
  thresholds: StationThresholds
): AlertState
// Comparación estricta (>) (Req 4.1, 4.4)
```

#### `rules/trendRule.ts`

```typescript
function applyTrendRule(
  readings: Reading[],
  thresholds: StationThresholds,
  now: number
): AlertState | null
// Devuelve null si la serie cubre < 2 horas (Req 4.5)
// Rise = nivel más reciente - nivel más antiguo en [now-24h, now] (Req 4.2)
//   (no es máximo - mínimo: una bajada posterior a un pico no cuenta como subida)
// Si rise > riseLimitCm (estricto) → 'vigilancia'; si no → 'normal'.
//   La regla de tendencia nunca devuelve 'alerta'.
```

#### `rules/combineStates.ts`

```typescript
const SEVERITY: Record<AlertState, number> = {
  normal: 0, vigilancia: 1, alerta: 2
};

function combineStates(...states: AlertState[]): AlertState
// Devuelve el estado de mayor severidad (Req 4.3)
```

#### `rules/evaluate.ts`

```typescript
function evaluateStation(
  readings: Reading[],
  thresholds: StationThresholds,
  now: number
): EvaluationResult
// Orquesta levelRule + trendRule + combineStates
// Entrada: lecturas de una sola fuente (real o simulación) — nunca mezcladas
```

#### `freshness.ts`

```typescript
function computeFreshness(lastTimestamp: number, now: number): DataFreshness
// > 48 h → 'unavailable'; > 25 h → 'stale'; else → 'fresh' (Req 5.2, 5.5)
```

#### `messages.ts`

```typescript
function formatAlertMessage(params: {
  municipio: string;          // municipio del suscriptor
  estacion: string;           // nombre de la estación (catálogo)
  municipioEstacion: string;  // municipio donde está la estación
  estadoNuevo: AlertState;
  nivelCm: number;
  source: DataSource;
}): string
// Español de Colombia, sin jerga técnica (Req 7.2)
// Prefijo "SIMULACIÓN" cuando source === 'simulation' (Req 7.3)
// Incluye advertencia de umbrales no oficiales
```

---

### `services/src/ingest/handler.ts`

**Trigger:** EventBridge Scheduler (cada hora) + invocación directa desde Lambda `api` para simulación.

**Responsabilidades:**
1. Determinar si la solicitud es real o simulada (campo `source` del evento de entrada).
2. Para lecturas reales: consultar Socrata con timeout de 10 s; en caso de error, cargar fixtures (Req 1.3).
3. Filtrar por `codigoestacion` del catálogo; desechar registros inválidos (Req 2.1–2.3).
4. Publicar un mensaje SQS por estación con el lote de `Reading[]` correspondiente (Req 1.4).

**Payload SQS de salida:**
```typescript
interface EvaluationMessage {
  stationId: string;
  readings: Reading[];     // ya normalizadas (cm, enteros)
  source: DataSource;
  ingestedAt: number;      // Unix ms
}
```

---

### `services/src/evaluate/handler.ts`

**Trigger:** SQS `evaluation-queue` (batch size 1 por estación para simplificar el manejo de errores parciales).

**Flujo:**

```
1. Deserializar EvaluationMessage
2. Validar stationId contra catálogo → si desconocido, descartar (Req 6.3)
3. Leer estado previo de DynamoDB vía repositories.getStationState(stationId, source)
4. Verificar si la lectura más reciente ya fue procesada:
   key = (stationId, source, maxTimestamp) → si existe, return (Req 3.1)
5. Llamar evaluateStation(readings, thresholds, now)
6. Calcular dataFreshness = computeFreshness(result.timestamp, now)
7. PutItem condicional en DynamoDB (Req 3.2):
   ConditionExpression: attribute_not_exists(sk)
8. Si ConditionalCheckFailedException → tratar como éxito (Req 3.3)
9. Si newState ≠ prevState → PutEvents en bus river-ddos (Req 4.6)
   Emitir métrica StateChanged (Req 10.2)
```

---

### `services/src/notify/handler.ts`

**Trigger:** SQS `notify-queue` (alimentado por EventBridge → SQS pipe).

**Flujo:**

```
1. Deserializar StationStateChangedEvent
2. Comprobar deduplicación: GetItem DynamoDB con eventId → si existe, return (Req 8.1–8.2)
3. Leer suscriptores del municipio: repositories.getSubscribersByMunicipality(municipio)
4. Para cada suscriptor:
   a. Formatear mensaje (messages.formatAlertMessage)
   b. POST https://api.telegram.org/bot<token>/sendMessage
   c. En 429/5xx: reintentar con backoff exponencial ×3 (Req 7.4)
   d. En agotamiento: continuar con el siguiente suscriptor;
      el mensaje fallido queda en la DLQ vía maxReceiveCount (Req 7.5)
   e. En 403: repositories.deleteSubscription(chatId) (Req 7.6)
5. PutItem eventId en DynamoDB con TTL = now + 24 h (Req 8.3)
```

---

### `services/src/common/repositories.ts`

Único punto de acceso a DynamoDB. Funciones exportadas:

```typescript
// Estado de estación
getStationState(stationId: string, source: DataSource): Promise<StationRecord | null>
putStationState(record: StationRecord, prevTimestamp?: number): Promise<void>
// prevTimestamp usado en la condición attribute_not_exists

// Suscriptores
getSubscribersByMunicipality(municipio: string): Promise<Subscriber[]>
deleteSubscription(chatId: string): Promise<void>

// Deduplicación de eventos en notify
getProcessedEvent(eventId: string): Promise<boolean>
putProcessedEvent(eventId: string, ttlSeconds: number): Promise<void>
```

---

## Data Models

### Tabla DynamoDB `river-ddos-table`

Una sola tabla, diseño single-table.

#### Ítem: estado de estación (real)

| Atributo | Tipo | Valor ejemplo |
|---|---|---|
| `pk` | S | `STATION#2130012` |
| `sk` | S | `STATE#ideam` |
| `state` | S | `vigilancia` |
| `levelCm` | N | `342` |
| `lastTimestamp` | N | `1734567890000` |
| `dataFreshness` | S | `fresh` |
| `municipio` | S | `Bugalagrande` |
| `updatedAt` | N | `1734567900000` |

#### Ítem: estado de estación (simulación)

Idéntico pero con `sk = STATE#simulation`. Garantiza aislamiento real/simulado (Req 9.2, 9.6).

#### Ítem: suscriptor

| Atributo | Tipo | Valor ejemplo |
|---|---|---|
| `pk` | S | `MUNICIPALITY#Bugalagrande` |
| `sk` | S | `SUB#chatId_abc123` |
| `chatId` | S | `abc123` |
| `municipio` | S | `Bugalagrande` |
| `createdAt` | N | `1734000000000` |

#### Ítem: evento procesado (deduplicación notify)

| Atributo | Tipo | Valor ejemplo |
|---|---|---|
| `pk` | S | `PROCESSED_EVENT#evt-uuid-xyz` |
| `sk` | S | `DEDUP` |
| `processedAt` | N | `1734567900000` |
| `ttl` | N | `1734654300` (Unix s, +24 h) |

DynamoDB TTL habilitado en el atributo `ttl` para limpiar automáticamente los registros de deduplicación (Req 8.3).

### Evento EventBridge `StationStateChanged`

```typescript
interface StationStateChangedEvent {
  source: 'river-ddos';
  'detail-type': 'StationStateChanged';
  detail: {
    eventId: string;           // UUID v4, generado en evaluate
    stationId: string;
    municipio: string;
    estadoAnterior: AlertState;
    estadoNuevo: AlertState;
    nivelCm: number;
    timestamp: number;         // Unix ms de la lectura
    dataSource: DataSource;    // 'ideam' | 'simulation'
  };
}
```

---

## Error Handling

| Escenario | Comportamiento | Requisito |
|---|---|---|
| Socrata timeout / error HTTP | Fallback a fixtures; log WARNING | 1.3 |
| Registro IDEAM inválido (valor, fecha, ID) | Descartar registro; log WARNING con identificadores; continuar lote | 2.1–2.3 |
| DynamoDB ConditionalCheckFailedException en evaluate | Tratar como éxito; eliminar mensaje SQS | 3.3 |
| stationId desconocido en evaluate | Descartar mensaje; log WARNING; no DLQ | 6.3 |
| Telegram 429 / 5xx | Backoff exponencial: 1 s → 2 s → 4 s; máx 3 reintentos | 7.4 |
| Telegram 403 | Eliminar suscripción de DynamoDB; no reintentar; continuar | 7.6 |
| Reintentos Telegram agotados | El mensaje SQS supera `maxReceiveCount` → mueve a DLQ; continuar con otros suscriptores | 7.5 |
| Lambda termina con error no controlado | Powertools Logger.error + re-throw; SQS reintenta según `visibilityTimeout` | 10.4 |
| eventId duplicado en notify | Retornar inmediatamente; eliminar mensaje SQS como éxito | 8.1–8.2 |

---

## Infrastructure (CDK — `infra/lib/river-ddos-stack.ts`)

```
EventBridge Scheduler → Lambda ingest
  └─ SQS evaluation-queue (maxReceiveCount=3) + DLQ
       └─ Lambda evaluate
            └─ EventBridge bus river-ddos (rule: StationStateChanged)
                 └─ SQS notify-queue (maxReceiveCount=3) + DLQ
                      └─ Lambda notify
                           └─ DynamoDB river-ddos-table

API Gateway HTTP → Lambda api
  └─ POST /simulate → Lambda api → invoke Lambda ingest (simulación)
  └─ GET /stations  → Lambda api → DynamoDB

SSM Parameter Store:
  /river-ddos/telegram-bot-token (SecureString)
  /river-ddos/webhook-secret      (SecureString)
```

Permisos mínimos: cada Lambda recibe solo `grantRead` / `grantWrite` / `grantSendMessages` sobre los recursos que usa. Ninguna política inline amplia.

---

## Testing Strategy

### Dominio puro — Vitest unit tests

Toda función en `packages/domain/` se prueba junto al archivo que la define. Las funciones puras no requieren mocks.

### Handlers — Vitest con mocks

Los handlers se prueban con clientes DynamoDB, SQS y EventBridge mockeados. Se verifica el flujo completo incluyendo ramas de error.

### Integración — Vitest + AWS SDK real (entorno local o CI)

Cubren el pipeline completo: `ingest → evaluate → notify` con DynamoDB Local y un mock HTTP para Telegram.

---

## Correctness Properties

Las siguientes propiedades se implementan con **Vitest** (mediante la librería `fast-check`) con al menos 100 iteraciones cada una. `fast-check` está disponible en el ecosistema Node.js/TypeScript y se integra directamente con Vitest.

---

### Property 1: Conversión metros → cm es monotona y correcta

**Propiedad:** Para cualquier valor positivo `m` en metros, `parseIdeamRow` produce `levelCm = Math.round(m * 100)` y `levelCm` es un entero positivo.

```typescript
fc.property(fc.float({ min: 0.01, max: 20.0 }), (m) => {
  const row = buildRow({ valorobservado: String(m) });
  const reading = parseIdeamRow(row, Date.now());
  expect(reading).not.toBeNull();
  expect(reading!.levelCm).toBe(Math.round(m * 100));
  expect(Number.isInteger(reading!.levelCm)).toBe(true);
});
```

**Validates: Requirements 1.2, 2.4**

---

### Property 2: Normalización es determinista (idempotente en re-ejecución)

**Propiedad:** Normalizar el mismo registro IDEAM dos veces produce objetos `Reading` iguales (mismos `stationId`, `timestamp`, `levelCm`, `source`).

```typescript
fc.property(fc.record({ valorobservado: fc.float({ min: 0.01, max: 20 }), ... }), (row) => {
  const r1 = parseIdeamRow(row, now);
  const r2 = parseIdeamRow(row, now);
  expect(r1).toEqual(r2);
});
```

**Validates: Requirements 1.5**

---

### Property 3: El filtro por estaciones conocidas nunca rechaza registros válidos

**Propiedad:** Para cualquier lista de registros donde todos los `codigoestacion` pertenecen al catálogo, el filtro devuelve la lista completa (ningún registro válido es descartado).

```typescript
fc.property(fc.array(fc.record({ codigoestacion: fc.constantFrom(...KNOWN_IDS), ... })), (rows) => {
  const filtered = filterByKnownStations(rows, KNOWN_IDS);
  expect(filtered.length).toBe(rows.length);
});
```

**Validates: Requirements 2.3**

---

### Property 4: La regla de nivel es monotona

**Propiedad:** Si `levelCm` aumenta, el estado resultante no disminuye en severidad.

```typescript
fc.property(
  fc.integer({ min: 0, max: 1000 }),
  fc.integer({ min: 0, max: 1000 }),
  fc.record({ vigilanciaCm: fc.integer({ min: 100, max: 500 }), alertaCm: fc.integer({ min: 501, max: 900 }) }),
  (a, b, thresholds) => {
    const low = Math.min(a, b);
    const high = Math.max(a, b);
    const stateLow = applyLevelRule(low, thresholds);
    const stateHigh = applyLevelRule(high, thresholds);
    expect(SEVERITY[stateHigh]).toBeGreaterThanOrEqual(SEVERITY[stateLow]);
  }
);
```

**Validates: Requirements 4.1, 4.4**

---

### Property 5: La regla de tendencia nunca devuelve 'normal' cuando la subida supera el límite

**Propiedad:** Si `rise > riseLimitCm` (nivel más reciente menos nivel más antiguo de la ventana de 24 h) y la serie cubre ≥ 2 horas, el resultado de `applyTrendRule` es `'vigilancia'`, nunca `'normal'`.

```typescript
fc.property(
  buildReadingsWithRise({ minRise: 1 }),   // genera serie con subida > límite
  (readings, thresholds, now) => {
    const result = applyTrendRule(readings, thresholds, now);
    expect(result).not.toBe('normal');
  }
);
```

**Validates: Requirements 4.2**

---

### Property 6: `combineStates` devuelve la severidad máxima

**Propiedad:** `combineStates(a, b) = max(severity(a), severity(b))` para todo par `(a, b)`.

```typescript
fc.property(
  fc.constantFrom<AlertState>('normal', 'vigilancia', 'alerta'),
  fc.constantFrom<AlertState>('normal', 'vigilancia', 'alerta'),
  (a, b) => {
    const combined = combineStates(a, b);
    const expected = SEVERITY[a] >= SEVERITY[b] ? a : b;
    expect(combined).toBe(expected);
  }
);
```

**Validates: Requirements 4.3**

---

### Property 7: El evento se emite si y solo si el estado cambia

**Propiedad:** Para cualquier par `(prevState, newState)`, se emite un evento `StationStateChanged` exactamente cuando `prevState ≠ newState`.

```typescript
fc.property(
  fc.constantFrom<AlertState>('normal', 'vigilancia', 'alerta'),
  fc.constantFrom<AlertState>('normal', 'vigilancia', 'alerta'),
  (prev, next) => {
    const events = runEvaluateWithMocks({ prevState: prev, newState: next });
    if (prev !== next) expect(events).toHaveLength(1);
    else expect(events).toHaveLength(0);
  }
);
```

**Validates: Requirements 4.6, 4.7**

---

### Property 8: `computeFreshness` es monotona en el tiempo

**Propiedad:** Si `computeFreshness(ts, t1) = 'stale'` entonces `computeFreshness(ts, t2) ∈ {'stale', 'unavailable'}` para todo `t2 > t1`.

```typescript
fc.property(
  fc.integer({ min: 0 }),
  fc.integer({ min: 25 * 3600 * 1000 + 1 }),  // t1 ya es stale
  fc.integer({ min: 1 }),                       // delta positivo
  (ts, t1Offset, delta) => {
    const t1 = ts + t1Offset;
    const t2 = t1 + delta;
    const f1 = computeFreshness(ts, t1);
    const f2 = computeFreshness(ts, t2);
    expect(f1).toBe('stale');
    expect(['stale', 'unavailable']).toContain(f2);
  }
);
```

**Validates: Requirements 5.2, 5.5**

---

### Property 9: El formateador incluye todos los campos requeridos

**Propiedad:** Para cualquier combinación válida de inputs, el mensaje formateado contiene el nombre del municipio, el estado, el nivel en cm, y la advertencia de umbrales no oficiales.

```typescript
fc.property(
  fc.string(),                                                      // municipio
  fc.constantFrom<AlertState>('normal', 'vigilancia', 'alerta'),
  fc.integer({ min: 0, max: 2000 }),
  fc.constantFrom<DataSource>('ideam', 'simulation'),
  (municipio, estado, nivelCm, source) => {
    const msg = formatAlertMessage({
      municipio, estacion: 'Río Frío', municipioEstacion: 'Riofrío',
      estadoNuevo: estado, nivelCm, source,
    });
    expect(msg).toContain(municipio);
    expect(msg.toLowerCase()).toContain(estado);
    expect(msg).toContain(String(nivelCm));
    expect(msg.toLowerCase()).toContain('no oficial');
    if (source === 'simulation') expect(msg).toContain('SIMULACIÓN');
  }
);
```

**Validates: Requirements 7.2, 7.3, 9.4**

---

### Property 10: La deduplicación en `notify` garantiza envío único

**Propiedad:** Procesar el mismo `eventId` N veces (N ≥ 2) produce exactamente una llamada a la API de Telegram, sin importar el valor de N.

```typescript
fc.property(
  fc.integer({ min: 2, max: 10 }),   // número de entregas del mismo mensaje
  fc.uuid(),                          // eventId
  async (n, eventId) => {
    const telegramCalls = await simulateNotifyDeliveries(n, eventId);
    expect(telegramCalls).toBe(1);
  }
);
```

**Validates: Requirements 8.1, 8.2**

---

### Property 11: La clave DynamoDB de simulación es disjunta de la real

**Propiedad:** Para cualquier `stationId`, la clave `pk+sk` construida con `source='simulation'` nunca es igual a la construida con `source='ideam'`.

```typescript
fc.property(
  fc.string({ minLength: 1 }),   // stationId
  (stationId) => {
    const realKey = buildStateKey(stationId, 'ideam');
    const simKey  = buildStateKey(stationId, 'simulation');
    expect(realKey.sk).not.toBe(simKey.sk);
  }
);
```

**Validates: Requirements 9.2, 9.6**

---

### Property 12: Los payloads de log no contienen PII

**Propiedad:** Para cualquier input válido a un handler, ningún objeto de log emitido por Powertools contiene la clave `chatId`.

```typescript
fc.property(
  fc.record({ stationId: fc.string(), source: fc.constantFrom('ideam', 'simulation'), ... }),
  (input) => {
    const logs = captureLogPayloads(() => runNotifyHandler(input));
    logs.forEach(log => expect(log).not.toHaveProperty('chatId'));
  }
);
```

**Validates: Requirements 10.1**
