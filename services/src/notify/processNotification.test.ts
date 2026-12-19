import { describe, expect, it, vi } from 'vitest';
import { handler } from './handler.js';
import {
  BACKOFF_MS,
  processNotification,
  type NotifyDeps,
  type StateChangedDetail,
  type TelegramResult,
} from './processNotification.js';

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

function setup(
  subs: string[] | Record<string, string[]>,
  respond: (chatId: string, attempt: number) => TelegramResult = () => ({ ok: true }),
  claimedInit: string[] = [],
) {
  const byMunicipio: Record<string, string[]> = Array.isArray(subs) ? { Riofrío: subs } : subs;
  const claimed = new Set<string>(claimedInit);
  const attempts = new Map<string, number>();
  const sends: Array<{ chatId: string; text: string }> = [];
  const sleeps: number[] = [];
  const deleted: Array<{ chatId: string; municipio: string }> = [];
  const released: string[] = [];
  const failedMetrics: string[] = [];
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const deps: NotifyDeps = {
    repos: {
      listSubscribers: async (m) => (byMunicipio[m] ?? []).map((chatId) => ({ chatId })),
      claimDelivery: async (eventId, chatId) => {
        const key = `${eventId}#${chatId}`;
        if (claimed.has(key)) return false;
        claimed.add(key);
        return true;
      },
      releaseDelivery: async (eventId, chatId) => {
        claimed.delete(`${eventId}#${chatId}`);
        released.push(chatId);
      },
      deleteSubscription: async (chatId, municipio) => {
        deleted.push({ chatId, municipio });
      },
    },
    metrics: { notificationFailed: (m) => failedMetrics.push(m) },
    telegram: {
      sendMessage: async (chatId, text) => {
        const n = (attempts.get(chatId) ?? 0) + 1;
        attempts.set(chatId, n);
        sends.push({ chatId, text });
        return respond(chatId, n);
      },
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => 1_700_000_000_000,
    logger,
  };
  return { deps, claimed, sends, sleeps, deleted, released, failedMetrics, logger };
}

describe('processNotification', () => {
  it('envío exitoso: envía a cada suscriptor y conserva el reclamo (Req 3.3)', async () => {
    const t = setup(['1', '2']);
    const out = await processNotification(detail, t.deps);
    expect(out).toMatchObject({ status: 'completed', sent: 2, failed: 0, removed: 0 });
    expect(t.sends.map((s) => s.chatId)).toEqual(['1', '2']);
    expect(t.sends[0]!.text).toContain('Riofrío');
    expect(t.sends[0]!.text).not.toContain('SIMULACIÓN');
    expect(t.sleeps).toEqual([]);
    expect(t.claimed.has('evt-1#1')).toBe(true);
    expect(t.released).toEqual([]);
  });

  it('expande a todos los municipios de la estación (Req 3.1)', async () => {
    const t = setup({ Riofrío: ['1'], Tuluá: ['2'], Andalucía: ['9'] });
    const out = await processNotification(detail, t.deps);
    expect(out).toMatchObject({ status: 'completed', sent: 2 });
    expect(t.sends.map((s) => s.chatId)).toEqual(['1', '2']);
  });

  it('un chat suscrito a varios municipios recibe un solo mensaje (Req 3.4)', async () => {
    const t = setup({ Riofrío: ['1'], Tuluá: ['1', '2'] });
    const out = await processNotification(detail, t.deps);
    expect(out).toMatchObject({ sent: 2, skipped: 0 });
    expect(t.sends.filter((s) => s.chatId === '1')).toHaveLength(1);
  });

  it('reintenta en 429 con backoff 1000/2000/4000 ms y luego envía', async () => {
    const t = setup(['1'], (_c, n) => (n <= 3 ? { ok: false, status: 429 } : { ok: true }));
    const out = await processNotification(detail, t.deps);
    expect(out.status).toBe('completed');
    expect(t.sends).toHaveLength(4);
    expect(t.sleeps).toEqual([1000, 2000, 4000]);
    expect([...BACKOFF_MS]).toEqual([1000, 2000, 4000]);
  });

  it('agota reintentos: libera el reclamo, continúa con otros, emite NotificationFailed y queda parcial (Req 3.5)', async () => {
    const t = setup(['1', '2'], (c) => (c === '1' ? { ok: false, status: 429 } : { ok: true }));
    const out = await processNotification(detail, t.deps);
    expect(out).toMatchObject({ status: 'partial', sent: 1, failed: 1 });
    expect(t.sends.filter((s) => s.chatId === '1')).toHaveLength(4);
    expect(t.sends.some((s) => s.chatId === '2')).toBe(true);
    expect(t.sleeps).toEqual([1000, 2000, 4000]);
    expect(t.failedMetrics).toEqual(['Riofrío']);
    expect(t.released).toEqual(['1']);
    expect(t.claimed.has('evt-1#1')).toBe(false);
    expect(t.claimed.has('evt-1#2')).toBe(true);
  });

  it('tras el fallo parcial, la reentrega solo envía a los pendientes (Req 3.5)', async () => {
    let failFirst = true;
    const t = setup(['1', '2'], (c) =>
      c === '1' && failFirst ? { ok: false, status: 500 } : { ok: true },
    );
    await processNotification(detail, t.deps);
    failFirst = false;
    t.sends.length = 0;
    const out = await processNotification(detail, t.deps);
    expect(out).toMatchObject({ status: 'completed', sent: 1, skipped: 1 });
    expect(t.sends.map((s) => s.chatId)).toEqual(['1']);
  });

  it('si el envío lanza una excepción, libera el reclamo y la propaga', async () => {
    const t = setup(['1']);
    t.deps.telegram.sendMessage = async () => {
      throw new Error('ssm caído');
    };
    await expect(processNotification(detail, t.deps)).rejects.toThrow('ssm caído');
    expect(t.released).toEqual(['1']);
    expect(t.claimed.has('evt-1#1')).toBe(false);
  });

  it('el handler lanza error si hay fallo parcial para que SQS reentregue/DLQ', async () => {
    const t = setup(['1'], () => ({ ok: false, status: 500 }));
    const body = JSON.stringify({ detail });
    await expect(handler({ Records: [{ messageId: 'm1', body }] }, t.deps)).rejects.toThrow(
      /incompleta/,
    );
  });

  it('omite chats con entrega ya reclamada', async () => {
    const t = setup(['1', '2'], () => ({ ok: true }), ['evt-1#1']);
    const out = await processNotification(detail, t.deps);
    expect(out).toMatchObject({ status: 'completed', sent: 1, skipped: 1 });
    expect(t.sends.map((s) => s.chatId)).toEqual(['2']);
  });

  it('403 elimina la suscripción (en todos sus municipios), conserva el reclamo y emite métrica (Req 11.5)', async () => {
    const t = setup({ Riofrío: ['1', '2'], Tuluá: ['1'] }, (c) =>
      c === '1' ? { ok: false, status: 403 } : { ok: true },
    );
    const out = await processNotification(detail, t.deps);
    expect(out).toMatchObject({ status: 'completed', removed: 1, sent: 1, failed: 0, rejected: 1 });
    expect(t.sends.filter((s) => s.chatId === '1')).toHaveLength(1);
    expect(t.sleeps).toEqual([]);
    expect(t.deleted).toEqual([
      { chatId: '1', municipio: 'Riofrío' },
      { chatId: '1', municipio: 'Tuluá' },
    ]);
    expect(t.failedMetrics).toEqual(['Riofrío']);
    expect(t.released).toEqual([]);
    expect(t.claimed.has('evt-1#1')).toBe(true);
  });

  it.each([400, 401])('%i: no reintenta ni libera, registra el código y emite métrica (Req 11.5)', async (status) => {
    const t = setup(['1'], () => ({ ok: false, status }));
    const out = await processNotification(detail, t.deps);
    expect(out).toMatchObject({ status: 'completed', rejected: 1, failed: 0 });
    expect(t.sends).toHaveLength(1);
    expect(t.released).toEqual([]);
    expect(t.failedMetrics).toEqual(['Riofrío']);
    expect(t.logger.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ status }),
    );
    expect(JSON.stringify(t.logger.error.mock.calls)).not.toContain('"1"');
  });

  it('estación desconocida: registra el error, lanza y no notifica (Req 3.6)', async () => {
    const t = setup(['1']);
    await expect(
      processNotification({ ...detail, stationId: 'no-existe' }, t.deps),
    ).rejects.toThrow(/desconocida/);
    expect(t.logger.error).toHaveBeenCalled();
    expect(t.sends).toEqual([]);
    expect(t.claimed.size).toBe(0);
  });

  it('antepone SIMULACIÓN cuando la fuente es simulation', async () => {
    const t = setup(['1']);
    await processNotification({ ...detail, dataSource: 'simulation' }, t.deps);
    expect(t.sends[0]!.text).toContain('SIMULACIÓN');
  });
});
