import { describe, expect, it } from 'vitest';
import { setWebhook, TOKEN_PARAM, SECRET_PARAM } from './set-webhook.mjs';

const TOKEN = '123456:ABC-token-super-secreto';
const SECRET = 'webhook-secret-xyz-987';
const URL_ = 'https://abc.lambda-url.us-east-1.on.aws/';

const json = (status, body) => ({ status, json: async () => body });

function setup({ fetchImpl, params, outputs } = {}) {
  const calls = [];
  const out = [];
  const err = [];
  const paramCalls = [];
  const deps = {
    readParam: async (name) => {
      paramCalls.push(name);
      const p = params ?? { [TOKEN_PARAM]: TOKEN, [SECRET_PARAM]: SECRET };
      if (!(name in p)) throw Object.assign(new Error('x'), { name: 'ParameterNotFound' });
      return p[name];
    },
    readOutputs: async () => outputs ?? { TelegramWebhookUrl: URL_ },
    fetchFn: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return fetchImpl ? fetchImpl(url, calls.length) : defaultFetch(url);
    },
    log: (l) => out.push(l),
    logError: (l) => err.push(l),
  };
  return { deps, calls, out, err, paramCalls };
}

const defaultFetch = (url) =>
  url.endsWith('/setWebhook')
    ? json(200, { ok: true, result: true })
    : json(200, { ok: true, result: { url: URL_ } });

const allOutput = (s) => [...s.out, ...s.err].join('\n');

describe('set-webhook', () => {
  it('lee token y secreto de SSM y registra el webhook con el secreto', async () => {
    const s = setup();
    expect(await setWebhook(s.deps)).toBe(0);
    expect(s.paramCalls.sort()).toEqual([SECRET_PARAM, TOKEN_PARAM].sort());
    expect(s.calls[0].url).toBe(`https://api.telegram.org/bot${TOKEN}/setWebhook`);
    expect(s.calls[0].body).toEqual({ url: URL_, secret_token: SECRET });
    expect(s.calls[1].url).toMatch(/\/getWebhookInfo$/);
    expect(allOutput(s)).not.toContain(TOKEN);
    expect(allOutput(s)).not.toContain(SECRET);
  });

  it('es idempotente: dos ejecuciones dejan el mismo resultado', async () => {
    const s = setup();
    expect(await setWebhook(s.deps)).toBe(0);
    expect(await setWebhook(s.deps)).toBe(0);
    expect(s.calls[0]).toEqual(s.calls[2]);
    expect(s.out[0]).toBe(s.out[1]);
  });

  it('acepta diferencias de barra final al comparar la URL', async () => {
    const s = setup({
      fetchImpl: (url) =>
        url.endsWith('/setWebhook')
          ? json(200, { ok: true })
          : json(200, { ok: true, result: { url: URL_.replace(/\/$/, '') } }),
    });
    expect(await setWebhook(s.deps)).toBe(0);
  });

  it('falla con código 1 si Telegram rechaza setWebhook, sin token ni secreto en la salida', async () => {
    const s = setup({
      fetchImpl: () =>
        json(401, { ok: false, error_code: 401, description: `Unauthorized ${TOKEN} ${SECRET}` }),
    });
    expect(await setWebhook(s.deps)).toBe(1);
    expect(s.err.join('\n')).toContain('401');
    expect(allOutput(s)).not.toContain(TOKEN);
    expect(allOutput(s)).not.toContain(SECRET);
    expect(s.calls).toHaveLength(1);
  });

  it('falla con código 1 si getWebhookInfo es rechazado', async () => {
    const s = setup({
      fetchImpl: (url) =>
        url.endsWith('/setWebhook') ? json(200, { ok: true }) : json(500, { ok: false }),
    });
    expect(await setWebhook(s.deps)).toBe(1);
    expect(allOutput(s)).not.toContain(TOKEN);
  });

  it('falla con código 1 si la URL registrada no coincide', async () => {
    const s = setup({
      fetchImpl: (url) =>
        url.endsWith('/setWebhook')
          ? json(200, { ok: true })
          : json(200, { ok: true, result: { url: 'https://otra.example/' } }),
    });
    expect(await setWebhook(s.deps)).toBe(1);
    expect(s.err.join('\n')).toContain('no coincide');
    expect(allOutput(s)).not.toContain(SECRET);
  });

  it('falla con código 1 si falta un parámetro de SSM, sin llamar a Telegram', async () => {
    const s = setup({ params: { [TOKEN_PARAM]: TOKEN } });
    expect(await setWebhook(s.deps)).toBe(1);
    expect(s.calls).toHaveLength(0);
    expect(allOutput(s)).not.toContain(TOKEN);
  });

  it('falla con código 1 si falta la salida TelegramWebhookUrl', async () => {
    const s = setup({ outputs: {} });
    expect(await setWebhook(s.deps)).toBe(1);
    expect(s.calls).toHaveLength(0);
  });

  it('falla con código 1 ante error de red sin filtrar secretos', async () => {
    const s = setup({
      fetchImpl: () => {
        throw Object.assign(new Error(`fallo ${TOKEN}`), { name: 'TimeoutError' });
      },
    });
    expect(await setWebhook(s.deps)).toBe(1);
    expect(allOutput(s)).not.toContain(TOKEN);
    expect(allOutput(s)).not.toContain(SECRET);
  });
});
