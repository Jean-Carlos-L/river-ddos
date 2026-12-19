/**
 * Lambda `telegram-bot` (Function URL, webhook de Telegram): solo orquesta.
 *  - Valida `X-Telegram-Bot-Api-Secret-Token` en tiempo constante; si falla, 401 (Req 5.1).
 *  - Interpreta el texto con `parseTelegramCommand` y responde con los formatters del dominio (Req 5.2, 5.3, 5.4).
 *  - Token y secreto salen de SSM SecureString, con caché por contenedor (Req 5.6).
 * Los logs no incluyen `chatId`, texto de usuarios, token ni secreto (Req 5.6, 5.7).
 * Tras un secreto válido responde 200 aunque el mensaje no sea procesable, para que Telegram
 * no reintente; solo responde 500 ante fallos reales (SSM o DynamoDB).
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { Logger } from '@aws-lambda-powertools/logger';
import { Tracer } from '@aws-lambda-powertools/tracer';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import {
  formatCancelledMessage,
  formatHelpMessage,
  formatSubscribedMessage,
  formatUnsupportedMunicipioMessage,
  parseTelegramCommand,
} from '../../../packages/domain/src/telegram.js';
import * as repositories from '../common/repositories.js';

export const TOKEN_PARAMETER = '/river-ddos/telegram-bot-token';
export const SECRET_PARAMETER = '/river-ddos/webhook-secret';
const SECRET_HEADER = 'x-telegram-bot-api-secret-token';

/** Subconjunto del evento de Lambda Function URL (payload v2). */
export interface BotEvent {
  headers?: Record<string, string | undefined>;
  body?: string | null;
  isBase64Encoded?: boolean;
}

export interface BotResult {
  statusCode: number;
  body: string;
}

export interface BotLogger {
  info(message: string, extra?: Record<string, unknown>): void;
  warn(message: string, extra?: Record<string, unknown>): void;
  error(message: string, extra?: Record<string, unknown>): void;
}

export interface BotDeps {
  getSecret?: () => Promise<string>;
  /** Envía un mensaje al chat; devuelve false si Telegram lo rechaza. */
  sendMessage?: (chatId: string, text: string) => Promise<boolean>;
  subscribe?: (chatId: string, municipio: string, now: number) => Promise<void>;
  unsubscribeChat?: (chatId: string) => Promise<number>;
  now?: () => number;
  logger?: BotLogger;
}

/** Comparación en tiempo constante: se comparan los SHA-256 para igualar longitudes. */
export function secretsMatch(provided: string | undefined, expected: string): boolean {
  if (provided === undefined) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

const ssm = new Tracer({ serviceName: 'telegram-bot' }).captureAWSv3Client(new SSMClient({}));
const cache = new Map<string, Promise<string>>();

/** Lee un parámetro SecureString una vez por contenedor; un error no se cachea. */
function readParameter(name: string): Promise<string> {
  let cached = cache.get(name);
  if (!cached) {
    cached = ssm
      .send(new GetParameterCommand({ Name: name, WithDecryption: true }))
      .then((out) => {
        const value = out.Parameter?.Value;
        if (!value) throw new Error('Parámetro vacío');
        return value;
      })
      .catch((err: unknown) => {
        cache.delete(name);
        throw err;
      });
    cache.set(name, cached);
  }
  return cached;
}

/** Envía por la API de Telegram. Nunca se registra la URL ni el error (contienen el token). */
async function sendTelegram(chatId: string, text: string): Promise<boolean> {
  const token = await readParameter(TOKEN_PARAMETER);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Extrae `chatId` y `text` de un update de Telegram; undefined si no es un mensaje de texto. */
function extractMessage(body: string): { chatId: string; text: string } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const message = (parsed as { message?: unknown }).message;
  if (typeof message !== 'object' || message === null) return undefined;
  const { text, chat } = message as { text?: unknown; chat?: unknown };
  if (typeof text !== 'string' || typeof chat !== 'object' || chat === null) return undefined;
  const id = (chat as { id?: unknown }).id;
  if (typeof id !== 'number' && typeof id !== 'string') return undefined;
  return { chatId: String(id), text };
}

function decodeBody(event: BotEvent): string {
  const raw = event.body ?? '';
  return event.isBase64Encoded ? Buffer.from(raw, 'base64').toString('utf8') : raw;
}

export function createHandler(deps: BotDeps = {}) {
  const pt = new Logger({ serviceName: 'telegram-bot' });
  const logger: BotLogger = deps.logger ?? {
    info: (m, e) => (e ? pt.info(m, e) : pt.info(m)),
    warn: (m, e) => (e ? pt.warn(m, e) : pt.warn(m)),
    error: (m, e) => (e ? pt.error(m, e) : pt.error(m)),
  };
  const getSecret = deps.getSecret ?? (() => readParameter(SECRET_PARAMETER));
  const sendMessage = deps.sendMessage ?? sendTelegram;
  const subscribe = deps.subscribe ?? ((c, m, n) => repositories.subscribe(c, m, n));
  const unsubscribeChat = deps.unsubscribeChat ?? ((c) => repositories.unsubscribeChat(c));
  const now = deps.now ?? (() => Date.now());

  return async function handler(event: BotEvent): Promise<BotResult> {
    let expected: string;
    try {
      expected = await getSecret();
    } catch (err) {
      logger.error('no se pudo leer el secreto del webhook', {
        status: 500,
        error: err instanceof Error ? err.name : 'unknown',
      });
      return { statusCode: 500, body: 'Error interno' };
    }

    const headers = Object.fromEntries(
      Object.entries(event.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    );
    if (!secretsMatch(headers[SECRET_HEADER], expected)) {
      logger.warn('secreto del webhook inválido', { status: 401 });
      return { statusCode: 401, body: 'No autorizado' };
    }

    const message = extractMessage(decodeBody(event));
    if (!message) {
      logger.info('update ignorado', { status: 200, reason: 'no_text_message' });
      return { statusCode: 200, body: 'OK' };
    }

    const command = parseTelegramCommand(message.text);
    let reply: string;
    try {
      switch (command.type) {
        case 'subscribe':
          await subscribe(message.chatId, command.municipio, now());
          reply = formatSubscribedMessage(command.municipio);
          break;
        case 'subscribe_error':
          reply = formatUnsupportedMunicipioMessage(command.reason);
          break;
        case 'cancel':
          await unsubscribeChat(message.chatId);
          reply = formatCancelledMessage();
          break;
        default:
          reply = formatHelpMessage();
      }
    } catch (err) {
      logger.error('no se pudo procesar el comando', {
        status: 500,
        command: command.type,
        error: err instanceof Error ? err.name : 'unknown',
      });
      return { statusCode: 500, body: 'Error interno' };
    }

    let delivered = false;
    try {
      delivered = await sendMessage(message.chatId, reply);
    } catch (err) {
      logger.error('no se pudo leer el token del bot', {
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
    // La suscripción ya quedó guardada: no se pide reintento a Telegram por un fallo al responder.
    logger.info('comando procesado', { status: 200, command: command.type, replied: delivered });
    return { statusCode: 200, body: 'OK' };
  };
}

export const handler = createHandler();
