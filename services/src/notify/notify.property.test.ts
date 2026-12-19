import fc from 'fast-check';
import { describe, it } from 'vitest';
import {
  processNotification,
  type NotifyDeps,
  type StateChangedDetail,
} from './processNotification.js';

function buildDeps(chatIds: string[]): { deps: NotifyDeps; calls: string[] } {
  const processed = new Set<string>();
  const calls: string[] = [];
  const deps: NotifyDeps = {
    repos: {
      listSubscribers: async () => chatIds.map((chatId) => ({ chatId })),
      claimDelivery: async (eventId, chatId) => {
        const key = `${eventId}#${chatId}`;
        if (processed.has(key)) return false;
        processed.add(key);
        return true;
      },
      releaseDelivery: async (eventId, chatId) => {
        processed.delete(`${eventId}#${chatId}`);
      },
      deleteSubscription: async () => {},
    },
    telegram: {
      sendMessage: async (chatId) => {
        calls.push(chatId);
        return { ok: true };
      },
    },
    sleep: async () => {},
    now: () => 1_700_000_000_000,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  };
  return { deps, calls };
}

describe('notify - propiedades', () => {
  /**
   * Property 10: La deduplicación en `notify` garantiza envío único.
   * **Validates: Requirements 8.1, 8.2**
   */
  it('Property 10: procesar el mismo eventId N veces envía una sola vez por suscriptor', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 10 }),
        fc.uuid(),
        fc.uniqueArray(fc.stringMatching(/^[0-9]{1,12}$/), { minLength: 1, maxLength: 5 }),
        async (n, eventId, chatIds) => {
          const { deps, calls } = buildDeps(chatIds);
          const detail: StateChangedDetail = {
            eventId,
            stationId: '2611700158',
            municipio: 'Tuluá',
            estadoAnterior: 'normal',
            estadoNuevo: 'alerta',
            nivelCm: 500,
            timestamp: 1_700_000_000_000,
            dataSource: 'ideam',
          };
          for (let i = 0; i < n; i++) await processNotification(detail, deps);
          return (
            calls.length === chatIds.length &&
            chatIds.every((id) => calls.filter((c) => c === id).length === 1)
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
