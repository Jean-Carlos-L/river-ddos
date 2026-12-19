/**
 * Req 11.5: ante 400/401/403 se registra solo el código de estado (sin token ni chatId,
 * ni en URL ni en mensajes de error) y se emite `NotificationFailed`.
 * Sin red ni secretos reales: fetch, token y repositorios son falsos.
 */
import { describe, expect, it, vi } from 'vitest';
import { createTelegramClient } from './handler.js';
import { processNotification, type NotifyDeps, type StateChangedDetail } from './processNotification.js';

const FAKE_TOKEN = '123456789:FAKE-token_for-tests-only';
const FAKE_CHAT = '987654321';

const detail: StateChangedDetail = {
  eventId: 'evt-1',
  stationId: '2611700158',
  municipio: 'Riofrío',
  estadoAnterior: 'normal',
  estadoNuevo: 'alerta',
  nivelCm: 512,
  timestamp: 1_700_000_000_000,
  dataSource: 'ideam',
};

function run(fetchFn: typeof fetch) {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const failed: string[] = [];
  const deps: NotifyDeps = {
    repos: {
      listSubscribers: async (m) => (m === 'Riofrío' ? [{ chatId: FAKE_CHAT }] : []),
      claimDelivery: async () => true,
      releaseDelivery: async () => {},
      deleteSubscription: async () => {},
    },
    metrics: { notificationFailed: (m) => failed.push(m) },
    telegram: createTelegramClient(fetchFn, async () => FAKE_TOKEN),
    sleep: async () => {},
    now: () => detail.timestamp,
    logger,
  };
  return { deps, logger, failed };
}

function allLogs(logger: ReturnType<typeof run>['logger']): string {
  return JSON.stringify([
    ...logger.info.mock.calls,
    ...logger.warn.mock.calls,
    ...logger.error.mock.calls,
  ]);
}

describe('notify: fallos 400/401/403 (Req 11.5)', () => {
  it.each([400, 401, 403])(
    '%i: registra el código, emite NotificationFailed y no filtra token ni chatId',
    async (status) => {
      const urls: string[] = [];
      const fetchFn = (async (url: string) => {
        urls.push(url);
        return new Response('{}', { status });
      }) as unknown as typeof fetch; // doble de fetch para pruebas
      const t = run(fetchFn);

      const out = await processNotification(detail, t.deps);

      expect(out.rejected).toBe(1);
      expect(urls).toHaveLength(1); // sin reintentos
      expect(t.failed).toEqual(['Riofrío']);
      const logs = allLogs(t.logger);
      expect(logs).toContain(`"status":${status}`);
      expect(logs).not.toContain(FAKE_TOKEN);
      expect(logs).not.toContain(FAKE_CHAT);
      expect(logs).not.toContain('api.telegram.org');
      expect(logs).not.toContain('chatId');
    },
  );

  it('un error de red cuyo mensaje contiene la URL con token no se propaga a los logs', async () => {
    const fetchFn = (async (url: string) => {
      throw new Error(`fetch failed: ${url} chat ${FAKE_CHAT}`);
    }) as unknown as typeof fetch; // doble de fetch para pruebas
    const t = run(fetchFn);

    await processNotification(detail, t.deps);

    const logs = allLogs(t.logger);
    expect(logs).not.toContain(FAKE_TOKEN);
    expect(logs).not.toContain(FAKE_CHAT);
  });
});
