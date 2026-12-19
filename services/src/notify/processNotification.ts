/**
 * Flujo de notificación testeable: todas las dependencias (repos, Telegram,
 * sleep, reloj, logger) se inyectan. Sin lógica de negocio propia: orquesta
 * repositorios, `resolveRecipientMunicipios`, `formatAlertMessage` y Telegram.
 *
 * Cómo se evitan duplicados (Req 3.3, 3.4, 3.5):
 *  - Se expande el evento a los municipios de `resolveRecipientMunicipios(estación)` y se
 *    deduplica por `chatId`: un chat suscrito a varios municipios recibe un solo mensaje.
 *  - Antes de enviar se reclama la entrega `eventId` + `chatId` (escritura condicional).
 *    Si ya estaba reclamada, se omite.
 *  - El reclamo se libera solo si el envío falló de forma transitoria (reintentos agotados
 *    o excepción) y el mensaje SQS se reintentará. No se libera tras éxito ni tras
 *    400/401/403, que no se resolverían al reintentar.
 *  - Estación fuera del catálogo: se registra el error y se lanza, sin notificar; SQS
 *    reintenta y tras `maxReceiveCount` el mensaje llega a la DLQ (Req 3.6).
 *  - Ventana residual: si la Lambda muere entre reclamar y enviar, ese chat no recibe el
 *    mensaje en la reentrega (se prioriza no duplicar).
 */
import type { AlertState, DataSource } from '../../../packages/domain/src/types.js';
import { getStation, resolveRecipientMunicipios } from '../../../packages/domain/src/stations.js';
import { formatAlertMessage } from '../../../packages/domain/src/messages.js';

export const BACKOFF_MS = [1000, 2000, 4000] as const;

export interface StateChangedDetail {
  eventId: string;
  stationId: string;
  municipio: string;
  estadoAnterior: AlertState;
  estadoNuevo: AlertState;
  nivelCm: number;
  timestamp: number;
  dataSource: DataSource;
}

/** `status` 0 = error de red (se trata como recuperable). */
export type TelegramResult = { ok: true } | { ok: false; status: number };

export interface TelegramClient {
  sendMessage(chatId: string, text: string): Promise<TelegramResult>;
}

export interface NotifyRepositories {
  listSubscribers(municipio: string): Promise<Array<{ chatId: string }>>;
  /** `true` si este llamador reclamó la entrega (debe enviar); `false` si ya existía. */
  claimDelivery(eventId: string, chatId: string): Promise<boolean>;
  releaseDelivery(eventId: string, chatId: string): Promise<void>;
  deleteSubscription(chatId: string, municipio: string): Promise<void>;
}

export interface NotifyLogger {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

/** Emisión de métricas; no-op por defecto en tests. Nunca recibe `chatId`. */
export interface NotifyMetrics {
  /** Métrica `NotificationFailed` (Count, dimensión `municipio`). */
  notificationFailed(municipio: string): void;
}
export const noopMetrics: NotifyMetrics = { notificationFailed: () => undefined };

export interface NotifyDeps {
  repos: NotifyRepositories;
  /** Opcional; por defecto no-op. */
  metrics?: NotifyMetrics;
  telegram: TelegramClient;
  sleep: (ms: number) => Promise<void>;
  /** Unix ms */
  now: () => number;
  logger: NotifyLogger;
}

export interface NotifyOutcome {
  status: 'completed' | 'partial';
  sent: number;
  skipped: number;
  removed: number;
  /** Rechazos permanentes (400/401/403): no se reintentan. */
  rejected: number;
  /** Fallos transitorios: el mensaje SQS se reintentará. */
  failed: number;
}

type SendOutcome =
  | { kind: 'sent' }
  | { kind: 'blocked'; status: number }
  | { kind: 'rejected'; status: number }
  | { kind: 'exhausted'; status: number };

function isRecoverable(status: number): boolean {
  return status === 0 || status === 429 || status >= 500;
}

async function sendWithRetry(
  deps: NotifyDeps,
  chatId: string,
  text: string,
): Promise<SendOutcome> {
  for (let attempt = 0; ; attempt++) {
    const result = await deps.telegram.sendMessage(chatId, text);
    if (result.ok) return { kind: 'sent' };
    if (result.status === 403) return { kind: 'blocked', status: 403 };
    if (!isRecoverable(result.status)) return { kind: 'rejected', status: result.status };
    const delay = BACKOFF_MS[attempt];
    if (delay === undefined) return { kind: 'exhausted', status: result.status };
    await deps.sleep(delay);
  }
}

export async function processNotification(
  detail: StateChangedDetail,
  deps: NotifyDeps,
): Promise<NotifyOutcome> {
  const { repos, logger } = deps;
  const metrics = deps.metrics ?? noopMetrics;
  const ctx = {
    eventId: detail.eventId,
    stationId: detail.stationId,
    source: detail.dataSource,
    estadoNuevo: detail.estadoNuevo,
  };

  // 1. Estación fuera del catálogo: error y DLQ, sin notificar (Req 3.6).
  const station = getStation(detail.stationId);
  if (!station) {
    logger.error('Estación fuera del catálogo', ctx);
    throw new Error(`Estación desconocida: ${detail.stationId}`);
  }

  // 2. Expansión por municipios y deduplicación por chat (Req 3.1, 3.4).
  const municipiosByChat = new Map<string, string[]>();
  for (const municipio of resolveRecipientMunicipios(station)) {
    for (const { chatId } of await repos.listSubscribers(municipio)) {
      const list = municipiosByChat.get(chatId);
      if (list) list.push(municipio);
      else municipiosByChat.set(chatId, [municipio]);
    }
  }

  const outcome: NotifyOutcome = {
    status: 'completed',
    sent: 0,
    skipped: 0,
    removed: 0,
    rejected: 0,
    failed: 0,
  };

  for (const [chatId, municipios] of municipiosByChat) {
    // Municipio de referencia del mensaje: el primero de la lista donde está suscrito.
    const municipio = municipios[0]!;
    // 3. Reclamar antes de enviar (Req 3.3, 3.5).
    if (!(await repos.claimDelivery(detail.eventId, chatId))) {
      outcome.skipped++;
      continue;
    }
    const text = formatAlertMessage({
      municipio,
      estacion: station.name,
      municipioEstacion: station.municipio,
      estadoNuevo: detail.estadoNuevo,
      nivelCm: detail.nivelCm,
      source: detail.dataSource,
    });

    let result: SendOutcome;
    try {
      result = await sendWithRetry(deps, chatId, text);
    } catch (err) {
      // Excepción transitoria (p. ej. SSM): se libera para que el reintento SQS envíe.
      await repos.releaseDelivery(detail.eventId, chatId);
      throw err;
    }

    if (result.kind === 'sent') {
      outcome.sent++;
    } else if (result.kind === 'exhausted') {
      await repos.releaseDelivery(detail.eventId, chatId);
      outcome.failed++;
      metrics.notificationFailed(municipio);
      logger.error('Reintentos de Telegram agotados para un suscriptor', {
        ...ctx,
        municipio,
        status: result.status,
      });
    } else {
      // 400/401/403 y otros 4xx: permanente; el reclamo se conserva (Req 11.5).
      outcome.rejected++;
      metrics.notificationFailed(municipio);
      if (result.kind === 'blocked') {
        for (const m of municipios) await repos.deleteSubscription(chatId, m);
        outcome.removed++;
        logger.info('Suscripción eliminada: el bot fue bloqueado', {
          ...ctx,
          municipio,
          status: result.status,
        });
      } else {
        logger.error('Telegram rechazó el envío (error no recuperable)', {
          ...ctx,
          municipio,
          status: result.status,
        });
      }
    }
  }

  if (outcome.failed > 0) {
    outcome.status = 'partial';
    logger.warn('Notificación incompleta; el mensaje SQS se reintentará', { ...ctx, ...outcome });
    return outcome;
  }
  logger.info('Notificación completada', { ...ctx, ...outcome });
  return outcome;
}
