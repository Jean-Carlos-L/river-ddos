import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import {
  processNotification,
  type NotifyDeps,
  type StateChangedDetail,
  type TelegramResult,
} from './processNotification.js';

interface LogEntry {
  level: string;
  message: string;
  data?: Record<string, unknown> | undefined;
}

/** Busca la clave `chatId` en cualquier nivel de anidamiento (objetos y arreglos). */
function hasChatIdKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasChatIdKey);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(([k, v]) => k === 'chatId' || hasChatIdKey(v));
  }
  return false;
}

const statusArb = fc.constantFrom<TelegramResult>(
  { ok: true }, // éxito
  { ok: false, status: 403 }, // bot bloqueado
  { ok: false, status: 429 }, // reintentos agotados
  { ok: false, status: 500 }, // reintentos agotados
  { ok: false, status: 400 }, // rechazo no recuperable
);

describe('notify - logs sin PII', () => {
  /**
   * Property 12: Los payloads de log no contienen PII.
   * **Validates: Requirements 8.3**
   */
  it('Property 12: ningún log de notify contiene la clave chatId ni su valor', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.constantFrom('Tuluá', 'Bugalagrande', 'Riofrío', 'Andalucía', 'San Pedro'),
        fc.constantFrom('normal', 'atencion', 'alerta', 'critico') as fc.Arbitrary<
          StateChangedDetail['estadoNuevo']
        >,
        fc.constantFrom('ideam', 'simulation') as fc.Arbitrary<StateChangedDetail['dataSource']>,
        fc.integer({ min: 0, max: 2000 }),
        fc.uniqueArray(
          fc.record({
            id: fc.stringMatching(/^[0-9]{6,12}$/).map((d) => `tgchat${d}`),
            result: statusArb,
          }),
          { selector: (s) => s.id, minLength: 1, maxLength: 5 },
        ),
        fc.boolean(), // procesar dos veces (cubre camino de duplicado)
        async (eventId, municipio, estadoNuevo, dataSource, nivelCm, subs, twice) => {
          const logs: LogEntry[] = [];
          const spy = (level: string) => (message: string, data?: Record<string, unknown>) => {
            logs.push({ level, message, data });
          };
          const results = new Map(subs.map((s) => [s.id, s.result]));
          const processed = new Set<string>();
          const deps: NotifyDeps = {
            repos: {
              listSubscribers: async (m) =>
                m === 'Riofrío' ? subs.map((s) => ({ chatId: s.id })) : [],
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
              sendMessage: async (chatId) => results.get(chatId) ?? { ok: true },
            },
            sleep: async () => {},
            now: () => 1_700_000_000_000,
            logger: { info: spy('info'), warn: spy('warn'), error: spy('error') },
          };
          const detail: StateChangedDetail = {
            eventId,
            stationId: '2611700158',
            municipio,
            estadoAnterior: 'normal',
            estadoNuevo,
            nivelCm,
            timestamp: 1_700_000_000_000,
            dataSource,
          };
          await processNotification(detail, deps);
          if (twice) await processNotification(detail, deps);

          expect(logs.length).toBeGreaterThan(0);
          for (const entry of logs) {
            expect(hasChatIdKey(entry)).toBe(false);
            const json = JSON.stringify(entry);
            for (const s of subs) expect(json).not.toContain(s.id);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
