import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('./lib/outputs.mjs', () => ({
  readStackOutputs: vi.fn(async () => ({
    PanelUrl: 'https://panel.example.test',
    ApiUrl: 'https://api.example.test/',
    TelegramWebhookUrl: 'https://hook.example.test/secret-path-123',
  })),
}));

import { runChecks, formatResults, checkReadings, TIMEOUT_MS, main } from './smoke-test.mjs';

const outputs = {
  PanelUrl: 'https://panel.example.test',
  ApiUrl: 'https://api.example.test/',
  TelegramWebhookUrl: 'https://hook.example.test/secret-path-123',
};
const stations = ['S1', 'S2'];

const reply = (status, body, asText = false) => ({
  status,
  text: async () => (asText ? body : JSON.stringify(body)),
  json: async () => (asText ? JSON.parse(body) : body),
});

const readingsBody = {
  ideam: { source: 'ideam', readings: [] },
  simulation: { source: 'simulation', readings: [] },
};

/** fetch simulado que responde según URL; permite sobrescribir por URL. */
function makeFetch(overrides = {}) {
  const calls = [];
  const fn = vi.fn(async (url, init = {}) => {
    calls.push({ url, init });
    if (overrides[url]) return overrides[url](init);
    if (url === outputs.PanelUrl) return reply(200, '<!doctype html><html></html>', true);
    if (url === 'https://api.example.test/stations') return reply(200, stations.map((stationId) => ({ stationId })));
    if (url.startsWith('https://api.example.test/stations/')) return reply(200, readingsBody);
    if (url === outputs.TelegramWebhookUrl) return reply(401, {});
    return reply(404, {});
  });
  fn.calls = calls;
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('Prueba de humo (ejemplos)', () => {
  it('todas las verificaciones pasan con respuestas correctas', async () => {
    const results = await runChecks({ outputs, fetchFn: makeFetch(), stations });
    expect(results.every((r) => r.ok)).toBe(true);
  });

  // 12.1
  it('panel: falla si no responde 200 o no es HTML', async () => {
    const non200 = makeFetch({ [outputs.PanelUrl]: () => reply(500, 'x', true) });
    const [a] = await runChecks({ outputs, fetchFn: non200, stations });
    expect(a).toMatchObject({ name: 'panel', ok: false });
    const notHtml = makeFetch({ [outputs.PanelUrl]: () => reply(200, '{"a":1}', true) });
    const [b] = await runChecks({ outputs, fetchFn: notHtml, stations });
    expect(b.ok).toBe(false);
  });

  // 12.3
  it('historial: exige los campos ideam y simulation con su source', async () => {
    const bad = makeFetch({
      'https://api.example.test/stations/S1/readings': () => reply(200, { ideam: readingsBody.ideam }),
    });
    const results = await runChecks({ outputs, fetchFn: bad, stations });
    const r = results.find((x) => x.name.includes('readings'));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('simulation');
  });

  // 12.4
  it.each([401, 403])('webhook sin secreto: %i pasa', async (status) => {
    const f = makeFetch({ [outputs.TelegramWebhookUrl]: () => reply(status, {}) });
    const results = await runChecks({ outputs, fetchFn: f, stations });
    expect(results.find((x) => x.name === 'webhook sin secreto').ok).toBe(true);
  });

  it('webhook sin secreto: 200 falla', async () => {
    const f = makeFetch({ [outputs.TelegramWebhookUrl]: () => reply(200, {}) });
    const results = await runChecks({ outputs, fetchFn: f, stations });
    expect(results.find((x) => x.name === 'webhook sin secreto').ok).toBe(false);
  });

  // 12.5
  it('nunca llama a POST /simulate', async () => {
    const f = makeFetch();
    await runChecks({ outputs, fetchFn: f, stations });
    expect(f.calls.some((c) => String(c.url).includes('/simulate'))).toBe(false);
    const posts = f.calls.filter((c) => c.init.method === 'POST');
    expect(posts.map((c) => c.url)).toEqual([outputs.TelegramWebhookUrl]);
  });

  // 12.6: salida distinta de cero indicando la verificación
  it('main devuelve 1 e indica cuál verificación falló', async () => {
    vi.stubGlobal('fetch', makeFetch({ [outputs.PanelUrl]: () => reply(503, 'x', true) }));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const code = await main({});
    const msg = err.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(code).toBe(1);
    expect(msg).toContain('panel');
    vi.restoreAllMocks();
  });

  // 12.6: éxito
  it('main devuelve 0 cuando todo pasa', async () => {
    vi.stubGlobal('fetch', makeFetch({
      'https://api.example.test/stations': async () => {
        const { readFileSync } = await import('node:fs');
        const src = readFileSync(new URL('../packages/domain/src/stations.ts', import.meta.url), 'utf8');
        const ids = [...src.matchAll(/stationId:\s*'([^']+)'/g)].map((m) => m[1]);
        return reply(200, ids.map((stationId) => ({ stationId })));
      },
    }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await main({})).toBe(0);
    vi.restoreAllMocks();
  });

  // 12.8 tiempo de espera
  it('usa un tiempo de espera de 10 s y reporta el fallo por timeout', async () => {
    expect(TIMEOUT_MS).toBe(10_000);
    const signals = [];
    const f = vi.fn(async (_url, init) => {
      signals.push(init.signal);
      throw new DOMException('timeout', 'TimeoutError');
    });
    const results = await runChecks({ outputs, fetchFn: f, stations });
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
    expect(results.every((r) => !r.ok && r.detail.includes('10 s'))).toBe(true);
  });

  // catálogo vacío
  it('catálogo vacío: la verificación de historial falla', async () => {
    const r = await checkReadings({ outputs, fetchFn: makeFetch(), stations: [] });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('vacío');
  });

  // secretos ocultos
  it('formatResults oculta secretos en la salida', () => {
    const lines = formatResults(
      [{ name: 'webhook sin secreto', ok: false, detail: `error en ${outputs.TelegramWebhookUrl} con tok-ABC-999` }],
      [outputs.TelegramWebhookUrl, 'tok-ABC-999'],
    );
    const text = lines.join('\n');
    expect(text).not.toContain('secret-path-123');
    expect(text).not.toContain('tok-ABC-999');
    expect(text).toContain('webhook sin secreto');
  });
});
