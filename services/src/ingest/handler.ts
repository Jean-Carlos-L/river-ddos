/**
 * Lambda `ingest`: descarga lecturas del IDEAM (Socrata `bdmn-sqnh`), las normaliza con el
 * adaptador del dominio y publica un mensaje SQS por estación. Solo orquesta.
 *
 * Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos
 * en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.
 */
import { Logger } from '@aws-lambda-powertools/logger';
import { Metrics, MetricUnit } from '@aws-lambda-powertools/metrics';
import { Tracer } from '@aws-lambda-powertools/tracer';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { STATIONS } from '../../../packages/domain/src/stations.js';
import { buildIdeamQuery, normalizeIdeamRows } from '../../../packages/domain/src/sources/ideam.js';
import type { DataSource, Reading } from '../../../packages/domain/src/types.js';
import { loadFixtureRows } from './fixtures.js';

export const SOCRATA_URL = 'https://www.datos.gov.co/resource/bdmn-sqnh.json';
export const SOCRATA_TIMEOUT_MS = 10_000;
export const WINDOW_MS = 26 * 60 * 60 * 1000;

/** Payload SQS hacia `evaluate` (design.md). */
export interface EvaluationMessage {
  stationId: string;
  readings: Reading[];
  source: DataSource;
  /** Unix ms */
  ingestedAt: number;
}

export interface IngestDeps {
  fetchFn?: typeof fetch;
  sendMessage?: (queueUrl: string, body: string) => Promise<void>;
  loadFixtures?: () => Promise<unknown[]>;
  now?: () => number;
  logger?: Logger;
  /** Inyectable para tests; por defecto Tracer real (se desactiva solo fuera de Lambda). */
  tracer?: Tracer;
  /** Inyectable para tests; por defecto Metrics real (namespace `RiverDDoS`). */
  metrics?: Metrics;
  queueUrl?: string;
}

export interface IngestResult {
  usedFixtures: boolean;
  published: number;
  rejected: number;
}

async function fetchSocrataRows(
  fetchFn: typeof fetch,
  now: number,
): Promise<unknown[]> {
  const params = new URLSearchParams(buildIdeamQuery(STATIONS, now - WINDOW_MS));
  const res = await fetchFn(`${SOCRATA_URL}?${params.toString()}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(SOCRATA_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Socrata respondió HTTP ${res.status}`);
  const body: unknown = await res.json();
  if (!Array.isArray(body)) throw new Error('Socrata devolvió una respuesta que no es un arreglo');
  return body;
}

export function createHandler(deps: IngestDeps = {}) {
  const logger = deps.logger ?? new Logger({ serviceName: 'ingest' });
  const tracer = deps.tracer ?? new Tracer({ serviceName: 'ingest' });
  const metrics = deps.metrics ?? new Metrics({ namespace: 'RiverDDoS', serviceName: 'ingest' });
  const fetchFn = deps.fetchFn ?? fetch;
  const loadFixtures = deps.loadFixtures ?? loadFixtureRows;
  const clock = deps.now ?? Date.now;
  let sqs: SQSClient | undefined;
  const sendMessage =
    deps.sendMessage ??
    (async (queueUrl: string, body: string) => {
      sqs ??= tracer.captureAWSv3Client(new SQSClient({}));
      await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: body }));
    });

  return async function handler(): Promise<IngestResult> {
    // Subsegmento X-Ray del handler; sin segmento activo (tests/local) Powertools lo ignora.
    const parent = tracer.getSegment();
    const segment = parent?.addNewSubsegment('## ingest.handler');
    if (segment) tracer.setSegment(segment);
    try {
      const queueUrl = deps.queueUrl ?? process.env['EVALUATION_QUEUE_URL'];
      if (!queueUrl) throw new Error('Falta EVALUATION_QUEUE_URL');

      // La hora se toma una sola vez aquí y se pasa al dominio (Req 2.2).
      const now = clock();

      let rows: unknown[];
      let usedFixtures = false;
      try {
        rows = await fetchSocrataRows(fetchFn, now);
      } catch (error) {
        logger.warn('Socrata no disponible; se usan los fixtures de contingencia', {
          error: error instanceof Error ? error.message : String(error),
        });
        rows = await loadFixtures();
        usedFixtures = true;
      }

      const { readings, rejected } = normalizeIdeamRows(rows, now);
      metrics.addMetric('ReadingsIngested', MetricUnit.Count, readings.length);
      metrics.addMetric('FixtureFallback', MetricUnit.Count, usedFixtures ? 1 : 0);
      for (const r of rejected) {
        logger.warn('Registro del IDEAM rechazado', {
          stationId: r.stationId,
          observedAt: r.observedAt,
          reason: r.reason,
        });
      }

      const byStation = new Map<string, Reading[]>();
      for (const reading of readings) {
        const list = byStation.get(reading.stationId) ?? [];
        list.push(reading);
        byStation.set(reading.stationId, list);
      }

      // Estación sin lecturas: no se publica nada, así el estado previo en DynamoDB
      // queda intacto (Req 6.1).
      for (const station of STATIONS) {
        if (!byStation.has(station.stationId)) {
          logger.warn('Estación sin lecturas; no se publica mensaje y se conserva su estado', {
            stationId: station.stationId,
            usedFixtures,
          });
        }
      }
      if (byStation.size === 0) {
        logger.error('Alerta operacional: ninguna estación tiene lecturas válidas', {
          usedFixtures,
          rejected: rejected.length,
        });
        return { usedFixtures, published: 0, rejected: rejected.length };
      }

      for (const [stationId, stationReadings] of byStation) {
        const message: EvaluationMessage = {
          stationId,
          readings: stationReadings,
          source: 'ideam',
          ingestedAt: now,
        };
        await sendMessage(queueUrl, JSON.stringify(message));
        logger.info('Mensaje de evaluación publicado', {
          stationId,
          source: 'ideam',
          readings: stationReadings.length,
        });
      }

      return { usedFixtures, published: byStation.size, rejected: rejected.length };
    } catch (error) {
      if (segment && error instanceof Error) tracer.addErrorAsMetadata(error);
      logger.error('Fallo no controlado en ingest', error as Error);
      throw error;
    } finally {
      segment?.close();
      if (parent) tracer.setSegment(parent);
      metrics.publishStoredMetrics();
    }
  };
}

export const handler = createHandler();
