/**
 * Lambda `evaluate`: orquestación. Lee el estado previo, llama al dominio,
 * escribe el nuevo estado (con outbox transaccional si cambia) y publica
 * `StationStateChanged` vía relay. Sin lógica de negocio propia.
 */
import { randomUUID } from 'node:crypto';
import { Logger } from '@aws-lambda-powertools/logger';
import { Metrics, MetricUnit } from '@aws-lambda-powertools/metrics';
import { Tracer } from '@aws-lambda-powertools/tracer';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { computeFreshness } from '../../../packages/domain/src/freshness.js';
import { evaluateStation } from '../../../packages/domain/src/rules/evaluate.js';
import { getStation } from '../../../packages/domain/src/stations.js';
import type {
  AlertState,
  DataSource,
  Reading,
  StationStateChangedEvent,
} from '../../../packages/domain/src/types.js';
import * as repositories from '../common/repositories.js';
import type {
  OutboxRecord,
  StateChangeWithOutboxInput,
  StationRecord,
} from '../common/repositories.js';

/** Subconjunto del evento SQS que usa el handler. */
export interface SQSEvent {
  Records: { messageId: string; body: string }[];
}

/**
 * Evento de entrada del modo relay (respaldo periódico del outbox). Lo envía el
 * scheduler de infraestructura como input estático: `{ "mode": "relay" }`.
 */
export interface OutboxRelayEvent {
  mode: 'relay';
}
export function isOutboxRelayEvent(event: unknown): event is OutboxRelayEvent {
  return (
    typeof event === 'object' &&
    event !== null &&
    (event as Record<string, unknown>)['mode'] === 'relay'
  );
}
/** Mensaje SQS que produce `ingest`. */
export interface EvaluationMessage {
  stationId: string;
  readings: Reading[];
  source: DataSource;
  /** Unix ms */
  ingestedAt: number;
}

/** Detalle del evento publicado en el bus. */
export type StateChangedDetail = StationStateChangedEvent['detail'];

export type EvaluateOutcome =
  | 'unknown-station'
  | 'no-readings'
  | 'duplicate'
  | 'concurrent-duplicate'
  | 'unchanged'
  | 'changed';

/** Subconjunto de Logger que usa el flujo (permite inyectar uno falso). */
export interface EvaluateLogger {
  info(message: string, extra?: Record<string, unknown>): void;
  warn(message: string, extra?: Record<string, unknown>): void;
  error(message: string, extra?: Record<string, unknown>): void;
}

/** Emisor de la métrica `StateChanged` (Count; dimensiones `stationId` y `source`). */
export type StateChangedMetric = (stationId: string, source: DataSource) => void;

export interface EvaluateDeps {
  /** Persiste las lecturas en la serie histórica (idempotente; Req 1.1, 1.2). */
  putReadings: (readings: readonly Reading[], now: number) => Promise<void>;
  getStationState: (stationId: string, source: DataSource) => Promise<StationRecord | null>;
  putStationState: (record: StationRecord, prevTimestamp?: number) => Promise<void>;
  /** Transacción lectura + estado + outbox. `false` si alguna condición falló. */
  putStateChangeWithOutbox: (input: StateChangeWithOutboxInput) => Promise<boolean>;
  listPendingOutbox: (options?: { stationId?: string }) => Promise<OutboxRecord[]>;
  markOutboxPublished: (eventId: string, source: DataSource, now: number) => Promise<boolean>;
  publishStateChanged: (detail: StateChangedDetail) => Promise<void>;
  /** Reloj: Unix ms. */
  now: () => number;
  newEventId: () => string;
  logger: EvaluateLogger;
  /** Opcional: si se omite (p. ej. en tests) no se emite métrica. */
  emitStateChanged?: StateChangedMetric;
  /** Opcional: antigüedad (ms) del pendiente más antiguo tras un relay; 0 si no hay (Req 4.7). */
  emitOutboxOldestPendingAge?: (ageMs: number) => void;
}

const VALID_SOURCES: readonly DataSource[] = ['ideam', 'simulation'];

function isConditionalCheckFailed(err: unknown): boolean {
  return err instanceof Error && err.name === 'ConditionalCheckFailedException';
}

/** Valida la forma del mensaje en el borde de confianza (SQS). */
export function parseEvaluationMessage(body: string): EvaluationMessage {
  const raw: unknown = JSON.parse(body);
  if (typeof raw !== 'object' || raw === null) throw new Error('Mensaje de evaluación inválido');
  const m = raw as Record<string, unknown>;
  if (
    typeof m['stationId'] !== 'string' ||
    !Array.isArray(m['readings']) ||
    typeof m['source'] !== 'string' ||
    !VALID_SOURCES.includes(m['source'] as DataSource) ||
    typeof m['ingestedAt'] !== 'number'
  ) {
    throw new Error('Mensaje de evaluación inválido');
  }
  return {
    stationId: m['stationId'],
    readings: m['readings'] as Reading[],
    source: m['source'] as DataSource,
    ingestedAt: m['ingestedAt'],
  };
}

export interface RelayResult {
  published: number;
  failed: number;
}
/**
 * Relay del outbox (design D2): publica cada registro con su `eventId` y lo marca
 * publicado. Si publicar falla, el registro sigue pendiente y se reintenta después
 * (Req 4.2, 4.3). Publicar es at-least-once: `notify` deduplica por eventId+chatId.
 */
export async function relayOutbox(
  records: OutboxRecord[],
  deps: EvaluateDeps,
): Promise<RelayResult> {
  const result: RelayResult = { published: 0, failed: 0 };
  for (const rec of records) {
    try {
      await deps.publishStateChanged(rec.payload);
    } catch (err) {
      result.failed++;
      deps.logger.warn('publicación fallida; el evento sigue pendiente', {
        eventId: rec.eventId,
        stationId: rec.stationId,
        source: rec.source,
        error: err instanceof Error ? err.message : String(err),
      });
      continue;
    }
    try {
      await deps.markOutboxPublished(rec.eventId, rec.source, deps.now());
      result.published++;
      deps.emitStateChanged?.(rec.stationId, rec.source);
    } catch (err) {
      // Publicado pero sin marcar: se republicará (at-least-once).
      result.failed++;
      deps.logger.warn('no se pudo marcar el evento como publicado', {
        eventId: rec.eventId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return result;
}
/** Reintenta los pendientes de una estación sin propagar errores (Req 4.3, 4.4). */
async function retryStationPending(stationId: string, deps: EvaluateDeps): Promise<void> {
  try {
    const pending = await deps.listPendingOutbox({ stationId });
    if (pending.length > 0) await relayOutbox(pending, deps);
  } catch (err) {
    deps.logger.warn('no se pudieron reintentar los pendientes de la estación', {
      stationId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
/** Modo relay: respaldo periódico. Republica todos los pendientes y emite la métrica de antigüedad. */
export async function runRelay(deps: EvaluateDeps): Promise<RelayResult> {
  const pending = await deps.listPendingOutbox();
  const now = deps.now();
  const result = await relayOutbox(pending, deps);
  // Antigüedad de lo que sigue pendiente: se recalcula leyendo de nuevo.
  const remaining = result.failed > 0 ? await deps.listPendingOutbox() : [];
  const oldest = remaining.length > 0 ? Math.min(...remaining.map((r) => r.createdAt)) : null;
  deps.emitOutboxOldestPendingAge?.(oldest === null ? 0 : Math.max(0, deps.now() - oldest));
  deps.logger.info('relay del outbox ejecutado', {
    found: pending.length,
    published: result.published,
    failed: result.failed,
    at: now,
  });
  return result;
}
/**
 * Flujo de evaluación de un mensaje (Req 3.1-3.3, 4.1-4.3, 4.6, 4.7, 5.1, 5.2, 6.3).
 * Los errores inesperados se propagan para que SQS reintente.
 */
export async function evaluateMessage(
  message: EvaluationMessage,
  deps: EvaluateDeps,
): Promise<EvaluateOutcome> {
  const { logger } = deps;
  const { stationId, source } = message;

  // 2. stationId desconocido: descartar sin DLQ (Req 6.3)
  const station = getStation(stationId);
  if (!station) {
    logger.warn('stationId desconocido; mensaje descartado', { stationId, source });
    return 'unknown-station';
  }

  // Solo lecturas de la estación y de la fuente del mensaje: nunca se mezclan fuentes.
  const readings = message.readings.filter(
    (r) => r.stationId === stationId && r.source === source,
  );
  if (readings.length === 0) {
    logger.warn('mensaje sin lecturas utilizables; descartado', { stationId, source });
    return 'no-readings';
  }
  // Historial (Req 1.1, 1.2): se guarda antes de evaluar, también si la lectura es
  // duplicada (la escritura es idempotente). Un fallo se propaga para que SQS reintente.
  await deps.putReadings(readings, deps.now());

  const maxTimestamp = Math.max(...readings.map((r) => r.timestamp));

  // 3-4. Estado previo y verificación de lectura ya procesada (Req 3.1)
  const prev = await deps.getStationState(stationId, source);
  if (prev && maxTimestamp <= prev.lastTimestamp) {
    logger.info('lectura ya procesada; sin cambios', {
      stationId,
      source,
      lastTimestamp: prev.lastTimestamp,
    });
    // No se crea outbox, pero se reintentan los pendientes de la estación (Req 4.4).
    await retryStationPending(stationId, deps);
    return 'duplicate';
  }

  // 5-6. Dominio y frescura. `now` lo aporta el handler.
  const now = deps.now();
  const result = evaluateStation(readings, station.thresholds, now);
  const dataFreshness = computeFreshness(result.timestamp, now);

  // 7-8. Escritura condicional; si otra entrega ganó, es éxito (Req 3.2, 3.3)
  const record: StationRecord = {
    stationId,
    source,
    state: result.state,
    levelCm: result.levelCm,
    lastTimestamp: result.timestamp,
    dataFreshness,
    municipio: station.municipio,
    updatedAt: now,
  };
  // 9. Evento solo si cambia el estado (Req 4.6, 4.7).
  // Sin estado previo se parte de 'normal': un primer estado 'normal' no notifica.
  const prevState: AlertState = prev?.state ?? 'normal';
  if (result.state === prevState) {
    try {
      await deps.putStationState(record, prev?.lastTimestamp);
    } catch (err) {
      if (isConditionalCheckFailed(err)) {
        logger.info('escritura condicional rechazada; otra entrega ya la procesó', {
          stationId,
          source,
        });
        return 'concurrent-duplicate';
      }
      throw err;
    }
    logger.info('estado sin cambios', { stationId, source, state: result.state, dataFreshness });
    return 'unchanged';
  }
  // Cambio de estado: estado + lectura procesada + outbox en una transacción (Req 4.1).
  const event: StateChangedDetail = {
    eventId: deps.newEventId(),
    stationId,
    municipio: station.municipio,
    estadoAnterior: prevState,
    estadoNuevo: result.state,
    nivelCm: result.levelCm,
    timestamp: result.timestamp,
    dataSource: source,
  };
  const written = await deps.putStateChangeWithOutbox({
    record,
    prevState: prev?.state ?? null,
    event,
    now,
  });
  if (!written) {
    logger.info('transacción rechazada; otra entrega ya la procesó', { stationId, source });
    return 'concurrent-duplicate';
  }
  // Relay inmediato (Req 4.5). Si falla, el registro queda pendiente para el respaldo.
  await relayOutbox(
    [{ eventId: event.eventId, source, stationId, payload: event, createdAt: now }],
    deps,
  );
  logger.info('estado cambiado; relay ejecutado', {
    stationId,
    source,
    estadoAnterior: prevState,
    estadoNuevo: result.state,
  });
  return 'changed';
}
const logger = new Logger({ serviceName: 'evaluate' });
const metrics = new Metrics({ namespace: 'RiverDDoS', serviceName: 'evaluate' });
const tracer = new Tracer({ serviceName: 'evaluate' });
let eventBridge: EventBridgeClient | undefined;

/** Publica en el bus indicado por `EVENT_BUS_NAME` (p. ej. `river-ddos`). */
async function publishToBus(detail: StateChangedDetail): Promise<void> {
  const busName = process.env['EVENT_BUS_NAME'];
  if (!busName) throw new Error('EVENT_BUS_NAME no está configurada');
  eventBridge ??= tracer.captureAWSv3Client(new EventBridgeClient({}));
  const out = await eventBridge.send(
    new PutEventsCommand({
      Entries: [
        {
          EventBusName: busName,
          Source: 'river-ddos',
          DetailType: 'StationStateChanged',
          Detail: JSON.stringify(detail),
        },
      ],
    }),
  );
  if ((out.FailedEntryCount ?? 0) > 0) {
    throw new Error(`PutEvents falló: ${out.Entries?.[0]?.ErrorCode ?? 'desconocido'}`);
  }
}

const defaultDeps: EvaluateDeps = {
  putReadings: (readings, now) => repositories.putReadings(readings, now),
  getStationState: (stationId, source) => repositories.getStationState(stationId, source),
  putStationState: (record, prevTimestamp) => repositories.putStationState(record, prevTimestamp),
  putStateChangeWithOutbox: (input) => repositories.putStateChangeWithOutbox(input),
  listPendingOutbox: (options) => repositories.listPendingOutbox(options),
  markOutboxPublished: (eventId, source, now) =>
    repositories.markOutboxPublished(eventId, source, now),
  publishStateChanged: publishToBus,
  now: () => Date.now(),
  newEventId: () => randomUUID(),
  emitStateChanged: (stationId, source) => {
    // Métrica propia con sus dimensiones; se vuelca al terminar cada invocación.
    const single = metrics.singleMetric();
    single.addDimension('stationId', stationId);
    single.addDimension('source', source);
    single.addMetric('StateChanged', MetricUnit.Count, 1);
  },
  emitOutboxOldestPendingAge: (ageMs) => {
    const single = metrics.singleMetric();
    single.addMetric('OutboxOldestPendingAgeMs', MetricUnit.Milliseconds, ageMs);
  },
  logger: {
    info: (message, extra) => (extra ? logger.info(message, extra) : logger.info(message)),
    warn: (message, extra) => (extra ? logger.warn(message, extra) : logger.warn(message)),
    error: (message, extra) => (extra ? logger.error(message, extra) : logger.error(message)),
  },
};

/** Procesa un lote SQS (tamaño 1 por configuración). Re-lanza errores inesperados. */
export async function processBatch(event: SQSEvent, deps: EvaluateDeps): Promise<void> {
  for (const record of event.Records) {
    try {
      await evaluateMessage(parseEvaluationMessage(record.body), deps);
    } catch (err) {
      deps.logger.error('error al evaluar mensaje', {
        messageId: record.messageId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }
}

export async function handler(event: SQSEvent | OutboxRelayEvent): Promise<void> {
  // Subsegmento X-Ray de la invocación; sin segmento activo (tests/local) Powertools lo ignora.
  const parent = tracer.getSegment();
  const segment = parent?.addNewSubsegment('## evaluate.handler');
  if (segment) tracer.setSegment(segment);
  try {
    if (isOutboxRelayEvent(event)) {
      await runRelay(defaultDeps);
    } else {
      await processBatch(event, defaultDeps);
    }
  } catch (err) {
    if (segment && err instanceof Error) tracer.addErrorAsMetadata(err);
    throw err;
  } finally {
    segment?.close();
    if (parent) tracer.setSegment(parent);
  }
}
