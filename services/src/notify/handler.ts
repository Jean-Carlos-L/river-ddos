/**
 * Lambda `notify`: consume `StationStateChanged` desde SQS (vía EventBridge) y
 * avisa por Telegram a los suscriptores de los municipios de la estación. Solo cableado; el flujo
 * vive en `processNotification.ts`.
 */
import { Logger } from '@aws-lambda-powertools/logger';
import { Metrics, MetricUnit } from '@aws-lambda-powertools/metrics';
import { Tracer } from '@aws-lambda-powertools/tracer';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import {
  claimDelivery,
  deleteSubscription,
  listSubscribers,
  releaseDelivery,
} from '../common/repositories.js';
import {
  processNotification,
  type NotifyDeps,
  type NotifyMetrics,
  type StateChangedDetail,
  type TelegramClient,
  type TelegramResult,
} from './processNotification.js';

export const TOKEN_PARAMETER = '/river-ddos/telegram-bot-token';

interface SqsRecord {
  messageId: string;
  body: string;
}
interface SqsEvent {
  Records: SqsRecord[];
}

const logger = new Logger({ serviceName: 'notify' });
const metrics = new Metrics({ namespace: 'RiverDDoS', serviceName: 'notify' });
const tracer = new Tracer({ serviceName: 'notify' });
const ssm = tracer.captureAWSv3Client(new SSMClient({}));

const powertoolsMetrics: NotifyMetrics = {
  notificationFailed(municipio) {
    const single = metrics.singleMetric();
    single.addDimension('municipio', municipio);
    single.addMetric('NotificationFailed', MetricUnit.Count, 1);
  },
};

let cachedToken: Promise<string> | undefined;

/** Lee el token una vez por contenedor; si falla, no se cachea el error. */
export function getBotToken(): Promise<string> {
  cachedToken ??= ssm
    .send(new GetParameterCommand({ Name: TOKEN_PARAMETER, WithDecryption: true }))
    .then((out) => {
      const value = out.Parameter?.Value;
      if (!value) throw new Error('Parámetro del token del bot vacío');
      return value;
    })
    .catch((err: unknown) => {
      cachedToken = undefined;
      throw err;
    });
  return cachedToken;
}

/** Cliente Telegram sobre fetch. Nunca se registran URL ni mensajes de error (contienen el token). */
export function createTelegramClient(
  fetchFn: typeof fetch,
  tokenProvider: () => Promise<string>,
): TelegramClient {
  return {
    async sendMessage(chatId: string, text: string): Promise<TelegramResult> {
      const token = await tokenProvider();
      try {
        const res = await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text }),
        });
        return res.ok ? { ok: true } : { ok: false, status: res.status };
      } catch {
        return { ok: false, status: 0 };
      }
    },
  };
}

function parseDetail(body: string): StateChangedDetail {
  const parsed: unknown = JSON.parse(body);
  const detail =
    typeof parsed === 'object' && parsed !== null && 'detail' in parsed
      ? (parsed as { detail: unknown }).detail
      : undefined;
  if (typeof detail !== 'object' || detail === null) throw new Error('Mensaje sin detail');
  const d = detail as Partial<StateChangedDetail>;
  if (
    typeof d.eventId !== 'string' ||
    typeof d.stationId !== 'string' ||
    typeof d.municipio !== 'string' ||
    typeof d.estadoNuevo !== 'string' ||
    typeof d.nivelCm !== 'number' ||
    (d.dataSource !== 'ideam' && d.dataSource !== 'simulation')
  ) {
    throw new Error('Evento StationStateChanged inválido');
  }
  return d as StateChangedDetail;
}

function defaultDeps(): NotifyDeps {
  return {
    repos: {
      listSubscribers: (m) => listSubscribers(m),
      claimDelivery: (eventId, chatId) => claimDelivery(eventId, chatId),
      releaseDelivery: (eventId, chatId) => releaseDelivery(eventId, chatId),
      deleteSubscription: (chatId, m) => deleteSubscription(chatId, m),
    },
    metrics: powertoolsMetrics,
    telegram: createTelegramClient(fetch, getBotToken),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    logger: {
      info: (m, d) => logger.info(m, d ?? {}),
      warn: (m, d) => logger.warn(m, d ?? {}),
      error: (m, d) => logger.error(m, d ?? {}),
    },
  };
}

/**
 * Si algún suscriptor falla, se lanza error: SQS reentrega y, tras
 * `maxReceiveCount`, envía a la DLQ. Los ya notificados se omiten en la reentrega.
 * Recomendado: batchSize 1 en el event source.
 */
export async function handler(event: SqsEvent, deps: NotifyDeps = defaultDeps()): Promise<void> {
  // Subsegmento X-Ray del handler; sin segmento activo (tests/local) Powertools lo ignora.
  const parent = tracer.getSegment();
  const segment = parent?.addNewSubsegment('## notify.handler');
  if (segment) tracer.setSegment(segment);
  try {
    let failedRecords = 0;
    for (const record of event.Records) {
      const detail = parseDetail(record.body);
      const outcome = await processNotification(detail, deps);
      if (outcome.status === 'partial') failedRecords++;
    }
    if (failedRecords > 0) {
      throw new Error(`Notificación incompleta en ${failedRecords} mensaje(s); se reintentará`);
    }
  } catch (err) {
    if (segment && err instanceof Error) tracer.addErrorAsMetadata(err);
    throw err;
  } finally {
    segment?.close();
    if (parent) tracer.setSegment(parent);
    metrics.publishStoredMetrics();
  }
}
