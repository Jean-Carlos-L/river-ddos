import { describe, expect, it, vi } from 'vitest';
import { createHandler, secretsMatch, type BotEvent } from './handler.js';

const SECRET = 'secreto-de-prueba';
const TOKEN_LIKE = 'token-123:ABC';
const CHAT_ID = 987654321;
const NOW = 1_700_000_000_000;

function update(text: unknown, chatId: number = CHAT_ID): string {
  return JSON.stringify({ message: { text, chat: { id: chatId } } });
}

function event(body: string, secret: string | null = SECRET): BotEvent {
  return {
    headers: secret === null ? {} : { 'X-Telegram-Bot-Api-Secret-Token': secret },
    body,
  };
}

function setup(over: Parameters<typeof createHandler>[0] = {}) {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const sendMessage = vi.fn<(c: string, t: string) => Promise<boolean>>().mockResolvedValue(true);
  const subscribe = vi.fn<(c: string, m: string, n: number) => Promise<void>>().mockResolvedValue();
  const unsubscribeChat = vi.fn<(c: string) => Promise<number>>().mockResolvedValue(1);
  const handler = createHandler({
    getSecret: async () => SECRET,
    sendMessage,
    subscribe,
    unsubscribeChat,
    now: () => NOW,
    logger: log,
    ...over,
  });
  return { handler, log, sendMessage, subscribe, unsubscribeChat };
}

describe('secretsMatch', () => {
  it('compara igual, distinto y ausente', () => {
    expect(secretsMatch('abc', 'abc')).toBe(true);
    expect(secretsMatch('abd', 'abc')).toBe(false);
    expect(secretsMatch('abcd', 'abc')).toBe(false);
    expect(secretsMatch(undefined, 'abc')).toBe(false);
  });
});

describe('telegram-bot: secreto (Req 5.1)', () => {
  it.each([['incorrecto'], [null]])('401 con secreto %s y no procesa', async (secret) => {
    const { handler, subscribe, sendMessage } = setup();
    const res = await handler(event(update('/suscribir Tuluá'), secret));
    expect(res.statusCode).toBe(401);
    expect(subscribe).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('500 si no se puede leer el secreto', async () => {
    const { handler } = setup({
      getSecret: async () => {
        throw new Error('ssm caído');
      },
    });
    expect((await handler(event(update('/ayuda')))).statusCode).toBe(500);
  });
});

describe('telegram-bot: comandos', () => {
  it('/suscribir con municipio válido suscribe y confirma (Req 5.2)', async () => {
    const { handler, subscribe, sendMessage } = setup();
    const res = await handler(event(update('/suscribir Tuluá')));
    expect(res.statusCode).toBe(200);
    expect(subscribe).toHaveBeenCalledWith(String(CHAT_ID), 'Tuluá', NOW);
    expect(sendMessage.mock.calls[0]![1]).toContain('Quedó suscrito');
  });

  it('/suscribir sin municipio o inválido responde con la lista y no suscribe (Req 5.3)', async () => {
    for (const text of ['/suscribir', '/suscribir Narnia']) {
      const { handler, subscribe, sendMessage } = setup();
      expect((await handler(event(update(text)))).statusCode).toBe(200);
      expect(subscribe).not.toHaveBeenCalled();
      expect(sendMessage.mock.calls[0]![1]).toContain('Municipios disponibles');
    }
  });

  it('/cancelar elimina las suscripciones y confirma (Req 5.4)', async () => {
    const { handler, unsubscribeChat, sendMessage } = setup();
    expect((await handler(event(update('/cancelar')))).statusCode).toBe(200);
    expect(unsubscribeChat).toHaveBeenCalledWith(String(CHAT_ID));
    expect(sendMessage.mock.calls[0]![1]).toContain('Canceló');
  });

  it('texto desconocido responde ayuda', async () => {
    const { handler, sendMessage } = setup();
    expect((await handler(event(update('hola qué tal')))).statusCode).toBe(200);
    expect(sendMessage.mock.calls[0]![1]).toContain('no es un sistema en tiempo real');
  });
});

describe('telegram-bot: robustez', () => {
  it.each([['no es json'], [JSON.stringify({ edited_message: {} })], [update(42)]])(
    '200 sin reprocesar updates no soportados: %s',
    async (body) => {
      const { handler, sendMessage } = setup();
      expect((await handler(event(body))).statusCode).toBe(200);
      expect(sendMessage).not.toHaveBeenCalled();
    },
  );

  it('acepta cuerpo en base64', async () => {
    const { handler, subscribe } = setup();
    const res = await handler({
      ...event(Buffer.from(update('/suscribir Tuluá')).toString('base64')),
      isBase64Encoded: true,
    });
    expect(res.statusCode).toBe(200);
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('500 si falla DynamoDB (Telegram reintenta)', async () => {
    const { handler, sendMessage } = setup({
      subscribe: async () => {
        throw new Error('dynamo');
      },
    });
    expect((await handler(event(update('/suscribir Tuluá')))).statusCode).toBe(500);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('200 aunque falle el envío de la respuesta', async () => {
    const { handler } = setup({ sendMessage: async () => false });
    expect((await handler(event(update('/cancelar')))).statusCode).toBe(200);
  });

  it('200 si no se puede leer el token al responder', async () => {
    const { handler } = setup({
      sendMessage: async () => {
        throw new Error(TOKEN_LIKE);
      },
    });
    expect((await handler(event(update('/cancelar')))).statusCode).toBe(200);
  });
});

describe('telegram-bot: logs (Req 5.6, 5.7)', () => {
  it('no contienen chatId, texto de usuario, token ni secreto', async () => {
    const failing = setup({
      subscribe: async () => {
        throw new Error(`${CHAT_ID} ${TOKEN_LIKE}`);
      },
    });
    const throwing = setup({
      sendMessage: async () => {
        throw new Error(TOKEN_LIKE);
      },
    });
    const calls = [
      await (async () => {
        const s = setup();
        await s.handler(event(update('/suscribir Tuluá')));
        await s.handler(event(update('mensaje privado xyz')));
        await s.handler(event(update('/cancelar'), 'mal-secreto'));
        return s.log;
      })(),
      (await failing.handler(event(update('/suscribir Tuluá'))), failing.log),
      (await throwing.handler(event(update('/cancelar'))), throwing.log),
    ].flatMap((l) => [...l.info.mock.calls, ...l.warn.mock.calls, ...l.error.mock.calls]);
    const logged = JSON.stringify(calls);
    expect(calls.length).toBeGreaterThan(0);
    for (const forbidden of [String(CHAT_ID), 'mensaje privado xyz', TOKEN_LIKE, SECRET, 'mal-secreto']) {
      expect(logged).not.toContain(forbidden);
    }
  });
});
