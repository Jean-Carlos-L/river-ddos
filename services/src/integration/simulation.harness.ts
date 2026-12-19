/**
 * Arnés en memoria para la prueba de aislamiento de simulación.
 * Imita las claves de `repositories.ts` (STATION#<id> / STATE#<source>) y la
 * condición de escritura de `putStationState`, sin tocar AWS.
 */
import type { EvaluateDeps, StateChangedDetail } from '../evaluate/handler.js';
import type {
  NotifyDeps,
  NotifyRepositories,
  TelegramClient,
} from '../notify/processNotification.js';
import { buildStateKey } from '../common/repositories.js';
import type { OutboxRecord, StationRecord } from '../common/repositories.js';

export interface SentMessage {
  chatId: string;
  text: string;
}

export function createInMemoryPipeline(opts: { now: number; subscribers: Record<string, string[]> }) {
  /** Almacén "DynamoDB": clave `pk|sk` → registro. */
  const store = new Map<string, StationRecord>();
  const processed = new Set<string>();
  const marks = new Set<string>();
  const outbox = new Map<string, OutboxRecord>();
  const published: StateChangedDetail[] = [];
  const sent: SentMessage[] = [];
  /** Interruptor para simular una caída del bus: mientras sea `true`, publicar lanza. */
  const control = { failPublish: false };
  const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
  const keyOf = (stationId: string, source: StationRecord['source']) => {
    const k = buildStateKey(stationId, source);
    return `${k.pk}|${k.sk}`;
  };

  let seq = 0;
  const evaluateDeps: EvaluateDeps = {
    putReadings: async () => undefined,
    getStationState: async (stationId, source) => store.get(keyOf(stationId, source)) ?? null,
    putStationState: async (record, prevTimestamp) => {
      const existing = store.get(keyOf(record.stationId, record.source));
      const ok = prevTimestamp === undefined ? !existing : existing?.lastTimestamp === prevTimestamp;
      if (!ok) {
        const err = new Error('conditional check failed');
        err.name = 'ConditionalCheckFailedException';
        throw err;
      }
      store.set(keyOf(record.stationId, record.source), { ...record });
    },
    putStateChangeWithOutbox: async ({ record, prevState, event }) => {
      const existing = store.get(keyOf(record.stationId, record.source));
      const mark = `${record.source}#${record.stationId}#${record.lastTimestamp}`;
      const stateOk = prevState === null ? !existing : existing?.state === prevState;
      if (marks.has(mark) || !stateOk) return false;
      marks.add(mark);
      store.set(keyOf(record.stationId, record.source), { ...record });
      outbox.set(`${record.source}#${event.eventId}`, {
        eventId: event.eventId,
        source: record.source,
        stationId: record.stationId,
        payload: event,
        createdAt: opts.now,
      });
      return true;
    },
    listPendingOutbox: async (o) =>
      [...outbox.values()].filter((r) => !o?.stationId || r.stationId === o.stationId),
    markOutboxPublished: async (eventId, source) => outbox.delete(`${source}#${eventId}`),
    publishStateChanged: async (detail) => {
      if (control.failPublish) throw new Error('bus no disponible');
      published.push(detail);
    },
    now: () => opts.now,
    newEventId: () => `evt-${++seq}`,
    logger: silent,
  };

  const telegram: TelegramClient = {
    sendMessage: async (chatId, text) => {
      sent.push({ chatId, text });
      return { ok: true };
    },
  };
  const repos: NotifyRepositories = {
    claimDelivery: async (eventId, chatId) => {
      const key = `${eventId}#${chatId}`;
      if (processed.has(key)) return false;
      processed.add(key);
      return true;
    },
    releaseDelivery: async (eventId, chatId) => {
      processed.delete(`${eventId}#${chatId}`);
    },
    listSubscribers: async (m) => (opts.subscribers[m] ?? []).map((chatId) => ({ chatId })),
    deleteSubscription: async () => undefined,
  };
  const notifyDeps: NotifyDeps = {
    repos,
    telegram,
    sleep: async () => undefined,
    now: () => opts.now,
    logger: silent,
  };

  return { store, outbox, control, published, sent, evaluateDeps, notifyDeps, keyOf };
}
