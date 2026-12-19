#!/usr/bin/env node
/**
 * Registra el webhook de Telegram del bot.
 * Token y secreto se leen de SSM Parameter Store (SecureString, con descifrado);
 * la URL sale de las salidas del stack. No acepta secretos por línea de comandos.
 * Es idempotente: repetirlo con los mismos valores deja el mismo webhook.
 *
 *   STACK_NAME=RiverDdosStack node scripts/set-webhook.mjs
 */
import { fileURLToPath } from 'node:url';
import { readStackOutputs } from './lib/outputs.mjs';
import { redact } from './lib/redact.mjs';

export const TOKEN_PARAM = '/river-ddos/telegram-bot-token';
export const SECRET_PARAM = '/river-ddos/webhook-secret';
export const TIMEOUT_MS = 10_000;

const normalizeUrl = (u) => String(u ?? '').replace(/\/+$/, '');

/** Lee un parámetro SecureString descifrado. */
async function defaultReadParam(name) {
  const sdk = await import('@aws-sdk/client-ssm');
  const client = new sdk.SSMClient({});
  const res = await client.send(new sdk.GetParameterCommand({ Name: name, WithDecryption: true }));
  const value = res?.Parameter?.Value;
  if (!value) throw new Error(`El parámetro ${name} está vacío.`);
  return value;
}

async function telegram(fetchFn, token, method, body) {
  const res = await fetchFn(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let json;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }
  return { status: res.status, json };
}

/**
 * Lógica principal con dependencias inyectables.
 * @param {{
 *   stackName?: string,
 *   readParam?: (name: string) => Promise<string>,
 *   readOutputs?: (stackName: string) => Promise<Record<string,string>>,
 *   fetchFn?: typeof fetch,
 *   log?: (line: string) => void,
 *   logError?: (line: string) => void,
 * }} [deps]
 * @returns {Promise<number>} código de salida
 */
export async function setWebhook(deps = {}) {
  const {
    stackName = 'RiverDdosStack',
    readParam = defaultReadParam,
    readOutputs = readStackOutputs,
    fetchFn = fetch,
    log = console.log,
    logError = console.error,
  } = deps;
  let token;
  let secret;
  let url;
  const secrets = () => [token, secret];
  const fail = (msg) => {
    logError(redact(msg, secrets()));
    return 1;
  };
  try {
    [token, secret] = await Promise.all([readParam(TOKEN_PARAM), readParam(SECRET_PARAM)]);
    const outputs = await readOutputs(stackName);
    url = outputs?.TelegramWebhookUrl;
    if (!url) return fail('Falta la salida TelegramWebhookUrl del stack.');
  } catch (err) {
    return fail(`No se pudo leer la configuración: ${err?.name ?? 'Error'}`);
  }

  try {
    const set = await telegram(fetchFn, token, 'setWebhook', { url, secret_token: secret });
    if (set.status !== 200 || set.json?.ok !== true) {
      const code = set.json?.error_code ?? set.status;
      return fail(`Telegram rechazó setWebhook (código ${code}): ${set.json?.description ?? 'sin descripción'}`);
    }
    const info = await telegram(fetchFn, token, 'getWebhookInfo');
    if (info.status !== 200 || info.json?.ok !== true) {
      const code = info.json?.error_code ?? info.status;
      return fail(`Telegram rechazó getWebhookInfo (código ${code}).`);
    }
    const registered = info.json?.result?.url;
    if (normalizeUrl(registered) !== normalizeUrl(url)) {
      return fail(`La URL registrada (${registered || 'vacía'}) no coincide con la esperada (${url}).`);
    }
    log(redact(`Webhook registrado: ${registered}`, secrets()));
    return 0;
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return fail(timedOut ? `Telegram no respondió en ${TIMEOUT_MS / 1000} s.` : `Error de red (${err?.name ?? 'Error'}).`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  setWebhook({ stackName: process.env.STACK_NAME || 'RiverDdosStack' }).then(
    (code) => process.exit(code),
    () => {
      console.error('Error inesperado al registrar el webhook.');
      process.exit(1);
    },
  );
}
