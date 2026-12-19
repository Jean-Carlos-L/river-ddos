/**
 * Lambda `api` (API Gateway HTTP, payload v2): solo orquesta.
 *  - `POST /simulate`: valida con el dominio (`parseSimulationRequest`), publica en la
 *    cola de evaluación y responde 202 (Req 1.1, 1.2, 1.3, 1.5).
 *  - `GET /stations/{stationId}/readings`: historial de 48 h por fuente (Req 1.1, 1.2, 1.5, 1.6).
 *  - `GET /stations`: estado real y simulado en campos separados, cada uno con su `source` (Req 2.3).
 * Los logs no incluyen el cuerpo de la petición ni datos personales (Req 1.6).
 */
import { Logger } from '@aws-lambda-powertools/logger';
import { Tracer } from '@aws-lambda-powertools/tracer';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { buildReadingHistory, HISTORY_WINDOW_MS } from '../../../packages/domain/src/history.js';
import { parseSimulationRequest } from '../../../packages/domain/src/simulation.js';
import { STATIONS } from '../../../packages/domain/src/stations.js';
import type { DataSource, Reading } from '../../../packages/domain/src/types.js';
import * as repositories from '../common/repositories.js';
import type { StationRecord } from '../common/repositories.js';

/** Subconjunto del evento API Gateway HTTP (payload v2) que usa el handler. */
export interface ApiEvent {
  rawPath?: string;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext?: { http?: { method?: string } };
}

export interface ApiResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

/** Estado de una fuente (real o simulada) de una estación. */
export interface SourceStatus {
  source: DataSource;
  state: StationRecord['state'];
  levelCm: number;
  lastTimestamp: number;
  dataFreshness: StationRecord['dataFreshness'];
  updatedAt: number;
}

export interface StationStatus {
  stationId: string;
  name: string;
  municipio: string;
  latitude: number;
  longitude: number;
  /** Umbrales de referencia (no oficiales) del catálogo, para rotular la gráfica. */
  thresholds: { vigilanciaCm: number; alertaCm: number };
  /** Estado calculado con datos del IDEAM; `null` si aún no hay. */
  real: SourceStatus | null;
  /** Estado de la simulación; `null` si no hay. Nunca se mezcla con `real`. */
  simulated: SourceStatus | null;
}

export interface ApiLogger {
  info(message: string, extra?: Record<string, unknown>): void;
  warn(message: string, extra?: Record<string, unknown>): void;
  error(message: string, extra?: Record<string, unknown>): void;
}

export interface ApiDeps {
  /** Envía el cuerpo a la cola de evaluación (SQS SendMessage). */
  sendMessage?: (queueUrl: string, body: string) => Promise<void>;
  getStationState?: (stationId: string, source: DataSource) => Promise<StationRecord | null>;
  queryReadings?: (
    stationId: string,
    source: DataSource,
    from: number,
    to: number,
  ) => Promise<Reading[]>;
  queueUrl?: string;
  /** Interruptor del simulador; por defecto `SIMULATE_ENABLED === 'true'`, leído por petición. */
  simulateEnabled?: () => boolean;
  /** Reloj: Unix ms. */
  now?: () => number;
  logger?: ApiLogger;
  tracer?: Tracer;
}

function json(statusCode: number, payload: unknown): ApiResult {
  return {
    statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(payload),
  };
}

function toSourceStatus(rec: StationRecord | null): SourceStatus | null {
  if (!rec) return null;
  return {
    source: rec.source,
    state: rec.state,
    levelCm: rec.levelCm,
    lastTimestamp: rec.lastTimestamp,
    dataFreshness: rec.dataFreshness,
    updatedAt: rec.updatedAt,
  };
}

export function createHandler(deps: ApiDeps = {}) {
  const pt = new Logger({ serviceName: 'api' });
  const logger: ApiLogger = deps.logger ?? {
    info: (m, e) => (e ? pt.info(m, e) : pt.info(m)),
    warn: (m, e) => (e ? pt.warn(m, e) : pt.warn(m)),
    error: (m, e) => (e ? pt.error(m, e) : pt.error(m)),
  };
  const tracer = deps.tracer ?? new Tracer({ serviceName: 'api' });
  const clock = deps.now ?? Date.now;
  const getState = deps.getStationState ?? ((id, source) => repositories.getStationState(id, source));
  const queryReadings =
    deps.queryReadings ?? ((id, source, from, to) => repositories.queryReadings(id, source, from, to));
  let sqs: SQSClient | undefined;
  const sendMessage =
    deps.sendMessage ??
    (async (queueUrl: string, body: string) => {
      sqs ??= tracer.captureAWSv3Client(new SQSClient({}));
      await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: body }));
    });

  const isSimulationEnabled = deps.simulateEnabled ?? (() => process.env['SIMULATE_ENABLED'] === 'true');
  async function simulate(event: ApiEvent): Promise<ApiResult> {
    if (!isSimulationEnabled()) {
      // Sin cuerpo ni identificadores en el log.
      logger.warn('simulate_rejected', { status: 404 });
      return json(404, { message: 'No disponible' });
    }
    // La hora de la petición se toma una sola vez aquí y se pasa al dominio (Req 1.3).
    const now = clock();
    let raw = event.body ?? '';
    if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      logger.warn('simulación rechazada', { status: 400, code: 'malformed_json' });
      return json(400, { message: 'El cuerpo de la petición no es un JSON válido.' });
    }
    const result = parseSimulationRequest(parsed, now);
    if (!result.ok) {
      logger.warn('simulación rechazada', { status: 400, code: result.error.code });
      return json(400, { message: result.error.message });
    }
    const reading: Reading = result.reading;
    try {
      const queueUrl = deps.queueUrl ?? process.env['EVALUATION_QUEUE_URL'];
      if (!queueUrl) throw new Error('Falta EVALUATION_QUEUE_URL');
      // Mismo formato que `ingest` publica hacia `evaluate`.
      await sendMessage(
        queueUrl,
        JSON.stringify({
          stationId: reading.stationId,
          readings: [reading],
          source: 'simulation',
          ingestedAt: now,
        }),
      );
    } catch (err) {
      logger.error('no se pudo publicar la simulación en SQS', {
        status: 500,
        stationId: reading.stationId,
        error: err instanceof Error ? err.name : 'unknown',
      });
      return json(500, { message: 'No se pudo encolar la simulación. Intenta de nuevo más tarde.' });
    }
    logger.info('simulación encolada', {
      status: 202,
      stationId: reading.stationId,
      timestamp: reading.timestamp,
    });
    return json(202, {
      stationId: reading.stationId,
      timestamp: reading.timestamp,
      source: 'simulation',
    });
  }

  async function stations(): Promise<ApiResult> {
    try {
      const items: StationStatus[] = await Promise.all(
        STATIONS.map(async (s) => {
          const [real, simulated] = await Promise.all([
            getState(s.stationId, 'ideam'),
            getState(s.stationId, 'simulation'),
          ]);
          return {
            stationId: s.stationId,
            name: s.name,
            municipio: s.municipio,
            latitude: s.latitude,
            longitude: s.longitude,
            thresholds: { vigilanciaCm: s.thresholds.vigilanciaCm, alertaCm: s.thresholds.alertaCm },
            real: toSourceStatus(real),
            simulated: toSourceStatus(simulated),
          };
        }),
      );
      logger.info('estado consultado', { status: 200, count: items.length });
      return json(200, { stations: items, simulationEnabled: isSimulationEnabled() });
    } catch (err) {
      logger.error('no se pudo consultar el estado', {
        status: 500,
        error: err instanceof Error ? err.name : 'unknown',
      });
      return json(500, { message: 'No se pudo consultar el estado de las estaciones.' });
    }
  }

  async function readings(stationId: string): Promise<ApiResult> {
    if (!STATIONS.some((s) => s.stationId === stationId)) {
      logger.warn('estación no encontrada', { status: 404 });
      return json(404, { message: 'Estación no encontrada.' });
    }
    try {
      const now = clock();
      const from = now - HISTORY_WINDOW_MS;
      const [real, simulated] = await Promise.all([
        queryReadings(stationId, 'ideam', from, now),
        queryReadings(stationId, 'simulation', from, now),
      ]);
      const history = buildReadingHistory(stationId, [...real, ...simulated], now);
      logger.info('historial consultado', { status: 200, stationId });
      return json(200, history);
    } catch (err) {
      logger.error('no se pudo consultar el historial', {
        status: 500,
        error: err instanceof Error ? err.name : 'unknown',
      });
      return json(500, { message: 'No se pudo consultar el historial de lecturas.' });
    }
  }

  return async function handler(event: ApiEvent): Promise<ApiResult> {
    const method = event.requestContext?.http?.method?.toUpperCase();
    const path = event.rawPath ?? '';
    if (method === 'POST' && path === '/simulate') return simulate(event);
    if (method === 'GET' && path === '/stations') return stations();
    const match = method === 'GET' ? /^\/stations\/([^/]+)\/readings$/.exec(path) : null;
    if (match?.[1] !== undefined) {
      let id = match[1];
      try {
        id = decodeURIComponent(id);
      } catch {
        // Identificador mal codificado: se trata como estación desconocida.
      }
      return readings(id);
    }
    logger.warn('ruta no encontrada', { status: 404, method, path });
    return json(404, { message: 'Ruta no encontrada.' });
  };
}

export const handler = createHandler();
