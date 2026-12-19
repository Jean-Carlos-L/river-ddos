#!/usr/bin/env node
/**
 * Prueba de humo posterior al despliegue.
 * Lee las URLs de las salidas del stack (no hay URLs escritas en el código).
 * Solo hace GET al panel y a la API, y un POST sin secreto al webhook.
 * NUNCA llama a POST /simulate ni envía mensajes a suscriptores.
 *
 *   STACK_NAME=RiverDdosStack node scripts/smoke-test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readStackOutputs } from './lib/outputs.mjs';
import { redact } from './lib/redact.mjs';

export const TIMEOUT_MS = 10_000;

/** @typedef {{ name: string, ok: boolean, detail: string }} CheckResult */

const ok = (name, detail = 'OK') => ({ name, ok: true, detail });
const fail = (name, detail) => ({ name, ok: false, detail });

const joinUrl = (base, path) => `${String(base).replace(/\/+$/, '')}${path}`;
const idOf = (s) => (typeof s === 'string' ? s : s?.stationId);

/** Ejecuta una verificación; cualquier excepción (red, timeout) se vuelve un fallo. */
async function guard(name, fn) {
  try {
    return await fn();
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return fail(name, timedOut ? `sin respuesta en ${TIMEOUT_MS / 1000} s` : `error de red (${err?.name ?? 'Error'})`);
  }
}

function request(fetchFn, url, init = {}) {
  return fetchFn(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

/** 12.1: el panel responde 200 con un documento HTML. */
export async function checkPanel({ outputs, fetchFn }) {
  const name = 'panel';
  if (!outputs?.PanelUrl) return fail(name, 'falta la salida PanelUrl');
  return guard(name, async () => {
    const res = await request(fetchFn, outputs.PanelUrl);
    if (res.status !== 200) return fail(name, `estado ${res.status}, se esperaba 200`);
    const body = await res.text();
    if (!/<html|<!doctype html/i.test(body)) return fail(name, 'la respuesta no es un documento HTML');
    return ok(name);
  });
}

/** Evalúa la respuesta de GET /stations (pura, para pruebas). */
export function evaluateStationsResponse(status, body, stations) {
  if (status !== 200) return { ok: false, detail: `estado ${status}, se esperaba 200` };
  const list = Array.isArray(body) ? body : body?.stations;
  if (!Array.isArray(list)) return { ok: false, detail: 'la respuesta no contiene una lista de estaciones' };
  const present = new Set(list.map((s) => idOf(s)));
  const missing = stations.map(idOf).filter((id) => !present.has(id));
  if (missing.length > 0) return { ok: false, detail: `faltan estaciones: ${missing.join(', ')}` };
  return { ok: true, detail: 'OK' };
}

/** 12.2: GET /stations 200 con todas las estaciones del catálogo. */
export async function checkStations({ outputs, fetchFn, stations }) {
  const name = 'GET /stations';
  if (!outputs?.ApiUrl) return fail(name, 'falta la salida ApiUrl');
  return guard(name, async () => {
    const res = await request(fetchFn, joinUrl(outputs.ApiUrl, '/stations'));
    const r = evaluateStationsResponse(res.status, await readJson(res), stations);
    return r.ok ? ok(name) : fail(name, r.detail);
  });
}

/** Evalúa la respuesta del historial (pura): campos de ambas fuentes. */
export function evaluateReadingsResponse(status, body) {
  if (status !== 200) return { ok: false, detail: `estado ${status}, se esperaba 200` };
  for (const source of ['ideam', 'simulation']) {
    const part = body?.[source];
    if (!part || typeof part !== 'object') return { ok: false, detail: `falta el campo ${source}` };
    if (part.source !== source) return { ok: false, detail: `${source}.source no es "${source}"` };
    if (!Array.isArray(part.readings)) return { ok: false, detail: `${source}.readings no es una lista` };
  }
  return { ok: true, detail: 'OK' };
}

/** 12.3: GET /stations/{id}/readings 200 con los campos de ambas fuentes. */
export async function checkReadings({ outputs, fetchFn, stations }) {
  const name = 'GET /stations/{stationId}/readings';
  if (!outputs?.ApiUrl) return fail(name, 'falta la salida ApiUrl');
  const id = idOf(stations?.[0]);
  if (!id) return fail(name, 'el catálogo de estaciones está vacío');
  return guard(name, async () => {
    const res = await request(fetchFn, joinUrl(outputs.ApiUrl, `/stations/${encodeURIComponent(id)}/readings`));
    const r = evaluateReadingsResponse(res.status, await readJson(res));
    return r.ok ? ok(name) : fail(name, r.detail);
  });
}

/** 12.4: el webhook sin secreto responde 401 o 403. */
export async function checkWebhook({ outputs, fetchFn }) {
  const name = 'webhook sin secreto';
  if (!outputs?.TelegramWebhookUrl) return fail(name, 'falta la salida TelegramWebhookUrl');
  return guard(name, async () => {
    const res = await request(fetchFn, outputs.TelegramWebhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    if (res.status !== 401 && res.status !== 403) return fail(name, `estado ${res.status}, se esperaba 401 o 403`);
    return ok(name);
  });
}

/**
 * Ejecuta todas las verificaciones en orden y devuelve los resultados.
 * @param {{ outputs: Record<string,string>, fetchFn: typeof fetch, stations: ReadonlyArray<string | { stationId: string }> }} args
 * @returns {Promise<CheckResult[]>}
 */
export async function runChecks({ outputs, fetchFn, stations }) {
  const ctx = { outputs, fetchFn, stations };
  return [
    await checkPanel(ctx),
    await checkStations(ctx),
    await checkReadings(ctx),
    await checkWebhook(ctx),
  ];
}

/** Formatea una línea por verificación, con secretos ocultos. */
export function formatResults(results, secrets = []) {
  return results.map((r) => redact(`${r.ok ? 'OK   ' : 'FALLO'} ${r.name}${r.ok ? '' : `: ${r.detail}`}`, secrets));
}

/** IDs del catálogo, leídos de packages/domain/src/stations.ts (único origen de verdad). */
function loadCatalogIds() {
  const file = fileURLToPath(new URL('../packages/domain/src/stations.ts', import.meta.url));
  const src = readFileSync(file, 'utf8');
  return [...src.matchAll(/stationId:\s*'([^']+)'/g)].map((m) => m[1]);
}

export async function main(env = process.env) {
  const stackName = env.STACK_NAME || 'RiverDdosStack';
  const stations = loadCatalogIds();
  if (stations.length === 0) {
    console.error('El catálogo de estaciones extraído está vacío; no se puede verificar GET /stations.');
    return 1;
  }
  const outputs = await readStackOutputs(stackName);
  const secrets = [outputs.TelegramWebhookUrl, env.BOT_TOKEN, env.WEBHOOK_SECRET];
  const results = await runChecks({ outputs, fetchFn: fetch, stations });
  for (const line of formatResults(results, secrets)) console.log(line);
  const failed = results.filter((r) => !r.ok);
  if (failed.length > 0) {
    console.error(redact(`Fallaron: ${failed.map((f) => f.name).join('; ')}`, secrets));
    return 1;
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`Error en la prueba de humo: ${err?.message ?? 'desconocido'}`);
      process.exit(1);
    },
  );
}
