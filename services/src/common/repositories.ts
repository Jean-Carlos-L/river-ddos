/**
 * Único punto de acceso a DynamoDB (single-table, claves pk/sk).
 * Los handlers no construyen clientes ni expresiones de DynamoDB.
 */
import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type {
  AlertState,
  DataFreshness,
  DataSource,
  Reading,
  StationStateChangedEvent,
} from '../../../packages/domain/src/types.js';

/** Dependencias inyectables (para pruebas). Por defecto: cliente real y tabla desde `TABLE_NAME`. */
export interface RepositoryDeps {
  client?: DynamoDBDocumentClient;
  tableName?: string;
  /** Espera entre reintentos de `putReadings` (para pruebas). */
  sleep?: (ms: number) => Promise<void>;
}

export interface StationRecord {
  stationId: string;
  source: DataSource;
  state: AlertState;
  levelCm: number;
  /** Unix ms de la última lectura evaluada */
  lastTimestamp: number;
  dataFreshness: DataFreshness;
  municipio: string;
  /** Unix ms */
  updatedAt: number;
}

export interface Subscriber {
  chatId: string;
  municipio: string;
  createdAt: number;
}

export interface ItemKey {
  pk: string;
  sk: string;
}

let defaultClient: DynamoDBDocumentClient | undefined;

function resolveClient(deps: RepositoryDeps): DynamoDBDocumentClient {
  if (deps.client) return deps.client;
  defaultClient ??= DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
  return defaultClient;
}

function resolveTable(deps: RepositoryDeps): string {
  const name = deps.tableName ?? process.env['TABLE_NAME'];
  if (!name) throw new Error('TABLE_NAME no está configurada');
  return name;
}

/**
 * Clave del estado de una estación: `pk = STATION#<stationId>`, `sk = STATE#<source>`.
 * Como `sk` incluye la fuente, el estado real (`ideam`) y el simulado (`simulation`)
 * son ítems distintos y nunca se sobrescriben entre sí.
 * La usan `getStationState` y `putStationState`.
 */
export function buildStateKey(stationId: string, source: DataSource): ItemKey {
  return { pk: `STATION#${stationId}`, sk: `STATE#${source}` };
}

function buildSubscriberKey(municipio: string, chatId: string): ItemKey {
  return { pk: `MUNICIPALITY#${municipio}`, sk: `SUB#${chatId}` };
}

function buildProcessedEventKey(eventId: string): ItemKey {
  return { pk: `PROCESSED_EVENT#${eventId}`, sk: 'DEDUP' };
}

/**
 * Reclamo de entrega por destinatario: `pk = DELIVERY#<eventId>`, `sk = CHAT#<chatId>`.
 * No incluye la fuente: el `eventId` es único por cambio de estado y el de simulación
 * no puede coincidir con el real.
 */
function buildDeliveryKey(eventId: string, chatId: string): ItemKey {
  return { pk: `DELIVERY#${eventId}`, sk: `CHAT#${chatId}` };
}

export async function getStationState(
  stationId: string,
  source: DataSource,
  deps: RepositoryDeps = {},
): Promise<StationRecord | null> {
  const out = await resolveClient(deps).send(
    new GetCommand({
      TableName: resolveTable(deps),
      Key: buildStateKey(stationId, source),
    }),
  );
  const item = out.Item;
  if (!item) return null;
  return {
    stationId,
    source,
    state: item['state'] as AlertState,
    levelCm: item['levelCm'] as number,
    lastTimestamp: item['lastTimestamp'] as number,
    dataFreshness: item['dataFreshness'] as DataFreshness,
    municipio: item['municipio'] as string,
    updatedAt: item['updatedAt'] as number,
  };
}

/**
 * Escritura condicional (idempotente). Sin `prevTimestamp` solo crea el ítem
 * (`attribute_not_exists(sk)`). Con `prevTimestamp` también permite actualizar
 * si el ítem sigue en esa lectura. Si la condición falla, lanza
 * `ConditionalCheckFailedException`; el llamador la trata como éxito.
 */
export async function putStationState(
  record: StationRecord,
  prevTimestamp?: number,
  deps: RepositoryDeps = {},
): Promise<void> {
  const condition =
    prevTimestamp === undefined
      ? { ConditionExpression: 'attribute_not_exists(sk)' }
      : {
          ConditionExpression: 'attribute_not_exists(sk) OR lastTimestamp = :prevTs',
          ExpressionAttributeValues: { ':prevTs': prevTimestamp },
        };
  await resolveClient(deps).send(
    new PutCommand({
      TableName: resolveTable(deps),
      Item: {
        ...buildStateKey(record.stationId, record.source),
        state: record.state,
        levelCm: record.levelCm,
        lastTimestamp: record.lastTimestamp,
        dataFreshness: record.dataFreshness,
        municipio: record.municipio,
        updatedAt: record.updatedAt,
      },
      ...condition,
    }),
  );
}

export async function getSubscribersByMunicipality(
  municipio: string,
  deps: RepositoryDeps = {},
): Promise<Subscriber[]> {
  const client = resolveClient(deps);
  const subscribers: Subscriber[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const out = await client.send(
      new QueryCommand({
        TableName: resolveTable(deps),
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
        ExpressionAttributeValues: { ':pk': `MUNICIPALITY#${municipio}`, ':prefix': 'SUB#' },
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      }),
    );
    for (const item of out.Items ?? []) {
      subscribers.push({
        chatId: item['chatId'] as string,
        municipio: item['municipio'] as string,
        createdAt: item['createdAt'] as number,
      });
    }
    startKey = out.LastEvaluatedKey;
  } while (startKey);
  return subscribers;
}

/** Alias de `getSubscribersByMunicipality` (nombre del spec). Consulta los ítems `SUB#`. */
export function listSubscribers(
  municipio: string,
  deps: RepositoryDeps = {},
): Promise<Subscriber[]> {
  return getSubscribersByMunicipality(municipio, deps);
}

/**
 * Ítem inverso por chat: `pk = CHAT#<chatId>`, `sk = MUNICIPALITY#<municipio>`.
 * Permite que `/cancelar` encuentre todas las suscripciones de un chat sin Scan.
 */
function buildChatSubscriptionKey(chatId: string, municipio: string): ItemKey {
  return { pk: `CHAT#${chatId}`, sk: `MUNICIPALITY#${municipio}` };
}

const SUBSCRIPTION_UPSERT =
  'SET chatId = :chatId, municipio = :municipio, createdAt = if_not_exists(createdAt, :now)';

/**
 * Registra la suscripción de forma idempotente: una transacción hace upsert del ítem
 * `MUNICIPALITY#<municipio>/SUB#<chatId>` (el que lee `notify`) y del ítem inverso
 * `CHAT#<chatId>/MUNICIPALITY#<municipio>`. Repetirla no cambia `createdAt`.
 * No registra `chatId`.
 */
export async function subscribe(
  chatId: string,
  municipio: string,
  now: number,
  deps: RepositoryDeps = {},
): Promise<void> {
  const table = resolveTable(deps);
  const values = { ':chatId': chatId, ':municipio': municipio, ':now': now };
  await resolveClient(deps).send(
    new TransactWriteCommand({
      TransactItems: [
        {
          Update: {
            TableName: table,
            Key: buildSubscriberKey(municipio, chatId),
            UpdateExpression: SUBSCRIPTION_UPSERT,
            ExpressionAttributeValues: values,
          },
        },
        {
          Update: {
            TableName: table,
            Key: buildChatSubscriptionKey(chatId, municipio),
            UpdateExpression: SUBSCRIPTION_UPSERT,
            ExpressionAttributeValues: values,
          },
        },
      ],
    }),
  );
}

/** Máximo de suscripciones por transacción (2 ítems cada una; el límite de DynamoDB es 100). */
const UNSUBSCRIBE_CHUNK = 25;

/**
 * Elimina todas las suscripciones de un chat (`/cancelar`): lee los ítems inversos y
 * borra ambos ítems de cada suscripción en transacción. Idempotente; devuelve cuántas
 * suscripciones tenía (0 si no había ninguna). No registra `chatId`.
 */
export async function unsubscribeChat(
  chatId: string,
  deps: RepositoryDeps = {},
): Promise<number> {
  const client = resolveClient(deps);
  const table = resolveTable(deps);
  const municipios: string[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const out = await client.send(
      new QueryCommand({
        TableName: table,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': `CHAT#${chatId}` },
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      }),
    );
    for (const item of out.Items ?? []) municipios.push(item['municipio'] as string);
    startKey = out.LastEvaluatedKey;
  } while (startKey);

  for (let i = 0; i < municipios.length; i += UNSUBSCRIBE_CHUNK) {
    const chunk = municipios.slice(i, i + UNSUBSCRIBE_CHUNK);
    await client.send(
      new TransactWriteCommand({
        TransactItems: chunk.flatMap((municipio) => [
          { Delete: { TableName: table, Key: buildSubscriberKey(municipio, chatId) } },
          { Delete: { TableName: table, Key: buildChatSubscriptionKey(chatId, municipio) } },
        ]),
      }),
    );
  }
  return municipios.length;
}

/**
 * Elimina una suscripción: borra en una transacción el ítem `SUB#` y su ítem inverso
 * `CHAT#`, para no dejar huérfano el inverso (p. ej. tras un 403 de Telegram).
 * La clave incluye el municipio (pk), por eso se requiere además del `chatId`. Idempotente.
 */
export async function deleteSubscription(
  chatId: string,
  municipio: string,
  deps: RepositoryDeps = {},
): Promise<void> {
  const table = resolveTable(deps);
  await resolveClient(deps).send(
    new TransactWriteCommand({
      TransactItems: [
        { Delete: { TableName: table, Key: buildSubscriberKey(municipio, chatId) } },
        { Delete: { TableName: table, Key: buildChatSubscriptionKey(chatId, municipio) } },
      ],
    }),
  );
}

export async function getProcessedEvent(
  eventId: string,
  deps: RepositoryDeps = {},
): Promise<boolean> {
  const out = await resolveClient(deps).send(
    new GetCommand({
      TableName: resolveTable(deps),
      Key: buildProcessedEventKey(eventId),
    }),
  );
  return out.Item !== undefined;
}

/**
 * Marca el evento como procesado. `ttlSeconds` es la expiración absoluta en
 * Unix segundos (atributo `ttl` de DynamoDB TTL), p. ej. `now/1000 + 24 h`.
 */
export async function putProcessedEvent(
  eventId: string,
  ttlSeconds: number,
  now: number,
  deps: RepositoryDeps = {},
): Promise<void> {
  await resolveClient(deps).send(
    new PutCommand({
      TableName: resolveTable(deps),
      Item: { ...buildProcessedEventKey(eventId), processedAt: now, ttl: ttlSeconds },
    }),
  );
}

// ---------------------------------------------------------------------------
// Outbox transaccional (design D2)
// ---------------------------------------------------------------------------

export type StateChangeDetail = StationStateChangedEvent['detail'];

export interface OutboxRecord {
  eventId: string;
  source: DataSource;
  stationId: string;
  payload: StateChangeDetail;
  /** Unix ms */
  createdAt: number;
}

export interface StateChangeWithOutboxInput {
  /** Nuevo estado de la estación. `record.source` define todas las claves. */
  record: StationRecord;
  /** Estado previo esperado; `null` si la estación aún no tiene ítem de estado. */
  prevState: AlertState | null;
  /** Evento a publicar. `detail.dataSource` debe coincidir con `record.source`. */
  event: StateChangeDetail;
  /** Unix ms */
  now: number;
}

/**
 * Marca de lectura procesada (dedupe). Incluye la fuente: las lecturas simuladas
 * nunca colisionan con las reales.
 */
function buildReadingKey(stationId: string, source: DataSource, timestamp: number): ItemKey {
  return { pk: `READING#${source}#${stationId}#${timestamp}`, sk: 'READING' };
}

/** Outbox con prefijo por fuente: el de simulación es disjunto del real. */
function buildOutboxKey(eventId: string, source: DataSource): ItemKey {
  return { pk: `OUTBOX#${source}#${eventId}`, sk: 'EVENT' };
}

/**
 * Transacción atómica: marca de lectura (attribute_not_exists), estado condicionado
 * al estado previo y registro de outbox `pending`. Devuelve `true` si se escribió y
 * `false` si alguna condición falló (lectura ya procesada o estado cambiado por otro);
 * en ese caso no se escribe nada, así que no hay outbox duplicado. Otros errores se propagan.
 */
export async function putStateChangeWithOutbox(
  input: StateChangeWithOutboxInput,
  deps: RepositoryDeps = {},
): Promise<boolean> {
  const { record, prevState, event, now } = input;
  if (event.dataSource !== record.source) {
    throw new Error('El evento y el estado deben tener la misma fuente de datos');
  }
  const table = resolveTable(deps);
  const stateCondition =
    prevState === null
      ? { ConditionExpression: 'attribute_not_exists(pk)' }
      : {
          ConditionExpression: '#state = :prevState',
          ExpressionAttributeValues: { ':prevState': prevState },
        };
  try {
    await resolveClient(deps).send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: table,
              Item: {
                ...buildReadingKey(record.stationId, record.source, record.lastTimestamp),
                processedAt: now,
              },
              ConditionExpression: 'attribute_not_exists(pk)',
            },
          },
          {
            Update: {
              TableName: table,
              Key: buildStateKey(record.stationId, record.source),
              UpdateExpression:
                'SET #state = :state, levelCm = :levelCm, lastTimestamp = :lastTimestamp, ' +
                'dataFreshness = :dataFreshness, municipio = :municipio, updatedAt = :updatedAt',
              ...stateCondition,
              ExpressionAttributeNames: { '#state': 'state' },
              ExpressionAttributeValues: {
                ...stateCondition.ExpressionAttributeValues,
                ':state': record.state,
                ':levelCm': record.levelCm,
                ':lastTimestamp': record.lastTimestamp,
                ':dataFreshness': record.dataFreshness,
                ':municipio': record.municipio,
                ':updatedAt': record.updatedAt,
              },
            },
          },
          {
            Put: {
              TableName: table,
              Item: {
                ...buildOutboxKey(event.eventId, record.source),
                eventId: event.eventId,
                source: record.source,
                stationId: record.stationId,
                payload: event,
                status: 'pending',
                createdAt: now,
              },
              ConditionExpression: 'attribute_not_exists(pk)',
            },
          },
        ],
      }),
    );
    return true;
  } catch (err) {
    if (
      err instanceof TransactionCanceledException &&
      (err.CancellationReasons ?? []).some((r) => r.Code === 'ConditionalCheckFailed')
    ) {
      return false;
    }
    throw err;
  }
}

/**
 * Registros de outbox pendientes, con paginación. La tabla no tiene índice para
 * esto, así que usa Scan con filtro (volumen bajo, ver D2). `stationId` limita a una estación.
 */
export async function listPendingOutbox(
  options: { stationId?: string } = {},
  deps: RepositoryDeps = {},
): Promise<OutboxRecord[]> {
  const client = resolveClient(deps);
  const records: OutboxRecord[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const out = await client.send(
      new ScanCommand({
        TableName: resolveTable(deps),
        FilterExpression:
          'begins_with(pk, :prefix) AND #status = :pending' +
          (options.stationId ? ' AND stationId = :stationId' : ''),
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':prefix': 'OUTBOX#',
          ':pending': 'pending',
          ...(options.stationId ? { ':stationId': options.stationId } : {}),
        },
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      }),
    );
    for (const item of out.Items ?? []) {
      records.push({
        eventId: item['eventId'] as string,
        source: item['source'] as DataSource,
        stationId: item['stationId'] as string,
        payload: item['payload'] as StateChangeDetail,
        createdAt: item['createdAt'] as number,
      });
    }
    startKey = out.LastEvaluatedKey;
  } while (startKey);
  return records;
}

/**
 * Marca el registro como publicado solo si sigue `pending`. Devuelve `false` si ya
 * estaba publicado (otro relay lo hizo); otros errores se propagan.
 */
export async function markOutboxPublished(
  eventId: string,
  source: DataSource,
  now: number,
  deps: RepositoryDeps = {},
): Promise<boolean> {
  try {
    await resolveClient(deps).send(
      new UpdateCommand({
        TableName: resolveTable(deps),
        Key: buildOutboxKey(eventId, source),
        UpdateExpression: 'SET #status = :published, publishedAt = :now',
        ConditionExpression: '#status = :pending',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':published': 'published', ':pending': 'pending', ':now': now },
      }),
    );
    return true;
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException) return false;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Idempotencia de envío por destinatario (eventId + chatId)
// ---------------------------------------------------------------------------
/**
 * Reclama la entrega de un evento a un chat con un Put condicional
 * (`attribute_not_exists(pk)`), que debe hacerse antes de enviar. Devuelve `true`
 * si este llamador la reclamó (debe enviar) y `false` si ya existía (omitir).
 * Otros errores se propagan. No registra `chatId`.
 */
export async function claimDelivery(
  eventId: string,
  chatId: string,
  deps: RepositoryDeps = {},
): Promise<boolean> {
  try {
    await resolveClient(deps).send(
      new PutCommand({
        TableName: resolveTable(deps),
        Item: { ...buildDeliveryKey(eventId, chatId), eventId },
        ConditionExpression: 'attribute_not_exists(pk)',
      }),
    );
    return true;
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException) return false;
    throw err;
  }
}
// ---------------------------------------------------------------------------
// Serie temporal de lecturas (design D1)
// ---------------------------------------------------------------------------

const BATCH_WRITE_LIMIT = 25;
const SERIES_TTL_SECONDS = 7 * 24 * 60 * 60;
const MAX_BATCH_ATTEMPTS = 6;
const BATCH_BASE_DELAY_MS = 50;
/** Ancho fijo del timestamp en `sk`: el orden lexicográfico es el cronológico. */
const TIMESTAMP_DIGITS = 13;

/**
 * Clave de una lectura: `pk = SERIES#<source>#<stationId>`, `sk = T#<timestamp a 13 dígitos>`.
 * El prefijo por fuente mantiene separadas las lecturas reales y las simuladas.
 */
export function buildSeriesKey(
  stationId: string,
  source: DataSource,
  timestamp: number,
): ItemKey {
  if (!Number.isInteger(timestamp) || timestamp < 0) {
    throw new Error('La marca de tiempo debe ser un entero no negativo');
  }
  const padded = String(timestamp).padStart(TIMESTAMP_DIGITS, '0');
  if (padded.length > TIMESTAMP_DIGITS) {
    throw new Error('La marca de tiempo excede 13 dígitos');
  }
  return { pk: `SERIES#${source}#${stationId}`, sk: `T#${padded}` };
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Escribe lecturas en la serie con `BatchWriteCommand` en bloques de 25 y TTL de 7 días
 * desde `now` (Unix ms). Idempotente: la misma lectura produce la misma clave y el mismo
 * valor. Reintenta `UnprocessedItems` con espera exponencial; si persisten, lanza error
 * para que SQS reintente el mensaje.
 */
export async function putReadings(
  readings: readonly Reading[],
  now: number,
  deps: RepositoryDeps = {},
): Promise<void> {
  if (readings.length === 0) return;
  const client = resolveClient(deps);
  const table = resolveTable(deps);
  const sleep = deps.sleep ?? defaultSleep;
  const ttl = Math.floor(now / 1000) + SERIES_TTL_SECONDS;

  // BatchWrite rechaza claves repetidas en una misma llamada: la última gana.
  const items = new Map<string, Record<string, unknown>>();
  for (const r of readings) {
    const key = buildSeriesKey(r.stationId, r.source, r.timestamp);
    items.set(`${key.pk}|${key.sk}`, {
      ...key,
      stationId: r.stationId,
      sensorId: r.sensorId,
      source: r.source,
      timestamp: r.timestamp,
      levelCm: r.levelCm,
      ttl,
    });
  }
  const all = [...items.values()];

  for (let i = 0; i < all.length; i += BATCH_WRITE_LIMIT) {
    let pending: Record<string, unknown>[] = all.slice(i, i + BATCH_WRITE_LIMIT);
    for (let attempt = 0; pending.length > 0; attempt++) {
      if (attempt >= MAX_BATCH_ATTEMPTS) {
        throw new Error(`No se pudieron escribir ${pending.length} lecturas tras reintentos`);
      }
      if (attempt > 0) await sleep(BATCH_BASE_DELAY_MS * 2 ** (attempt - 1));
      const out = await client.send(
        new BatchWriteCommand({
          RequestItems: { [table]: pending.map((Item) => ({ PutRequest: { Item } })) },
        }),
      );
      pending = (out.UnprocessedItems?.[table] ?? []).flatMap((w) =>
        w.PutRequest?.Item ? [w.PutRequest.Item] : [],
      );
    }
  }
}

/**
 * Lecturas de una estación y fuente con `from <= timestamp <= to` (Unix ms), en orden
 * ascendente. Usa `Query` con `sk BETWEEN` y pagina con `LastEvaluatedKey`; nunca `Scan`.
 */
export async function queryReadings(
  stationId: string,
  source: DataSource,
  from: number,
  to: number,
  deps: RepositoryDeps = {},
): Promise<Reading[]> {
  const client = resolveClient(deps);
  const table = resolveTable(deps);
  const { pk, sk: fromSk } = buildSeriesKey(stationId, source, Math.max(0, from));
  const { sk: toSk } = buildSeriesKey(stationId, source, Math.max(0, to));
  const readings: Reading[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const out = await client.send(
      new QueryCommand({
        TableName: table,
        KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
        ExpressionAttributeValues: { ':pk': pk, ':from': fromSk, ':to': toSk },
        ScanIndexForward: true,
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      }),
    );
    for (const item of out.Items ?? []) {
      readings.push({
        stationId,
        sensorId: item['sensorId'] as string,
        timestamp: item['timestamp'] as number,
        levelCm: item['levelCm'] as number,
        source,
      });
    }
    startKey = out.LastEvaluatedKey;
  } while (startKey);
  return readings;
}

/**
 * Libera un reclamo cuando el envío falló y el mensaje SQS se reintentará.
 * Es necesaria para el Req 3.5: sin ella, un fallo transitorio tras `claimDelivery`
 * dejaría el chat marcado como notificado y el reintento lo omitiría (alerta perdida).
 * El llamador NO debe liberar tras un envío exitoso, ni tras errores permanentes
 * (400/401/403) que no se resolverían al reintentar. Es idempotente.
 */
export async function releaseDelivery(
  eventId: string,
  chatId: string,
  deps: RepositoryDeps = {},
): Promise<void> {
  await resolveClient(deps).send(
    new DeleteCommand({
      TableName: resolveTable(deps),
      Key: buildDeliveryKey(eventId, chatId),
    }),
  );
}
