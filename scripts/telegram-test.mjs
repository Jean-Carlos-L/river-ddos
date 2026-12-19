#!/usr/bin/env node
/**
 * Utilidades para probar el bot de Telegram desde la terminal.
 * El token se lee SOLO de la variable de entorno BOT_TOKEN. Nunca se imprime.
 *
 *   BOT_TOKEN=... node scripts/telegram-test.mjs chat-id
 *   BOT_TOKEN=... CHAT_ID=... node scripts/telegram-test.mjs send
 */
const token = process.env.BOT_TOKEN;
if (!token) {
  console.error('Falta la variable de entorno BOT_TOKEN.');
  process.exit(1);
}
const api = (method) => `https://api.telegram.org/bot${token}/${method}`;

async function call(method, body) {
  const res = await fetch(api(method), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok) {
    // No se imprime la URL (contiene el token).
    console.error(`Telegram respondió ${res.status}: ${json.description ?? 'error desconocido'}`);
    process.exit(1);
  }
  return json.result;
}

const command = process.argv[2];

if (command === 'chat-id') {
  // Antes: escribe cualquier mensaje al bot desde tu cuenta de Telegram.
  const updates = await call('getUpdates');
  const chats = new Map();
  for (const u of updates) {
    const chat = u.message?.chat ?? u.my_chat_member?.chat;
    if (chat) chats.set(chat.id, chat.type);
  }
  if (chats.size === 0) {
    console.error('Sin mensajes. Escríbele al bot en Telegram y vuelve a ejecutar.');
    process.exit(1);
  }
  for (const [id, type] of chats) console.log(`CHAT_ID=${id} (${type})`);
} else if (command === 'send') {
  const chatId = process.env.CHAT_ID;
  if (!chatId) {
    console.error('Falta la variable de entorno CHAT_ID.');
    process.exit(1);
  }
  await call('sendMessage', {
    chat_id: chatId,
    text: 'SIMULACIÓN: mensaje de prueba de RiverDDoS. Esto no es una alerta real.',
  });
  console.log('Mensaje enviado.');
} else {
  console.error('Uso: node scripts/telegram-test.mjs <chat-id|send>');
  process.exit(1);
}
