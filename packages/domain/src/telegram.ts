/**
 * Parser de comandos del bot de Telegram y textos de respuesta.
 * Dominio puro: sin I/O. Los municipios soportados salen del catálogo de estaciones.
 */
import { resolveRecipientMunicipios, STATIONS } from './stations';
import type { Municipio } from './stations';

/** Municipios que pueden recibir alertas: unión de los destinatarios de todas las estaciones. */
export const SUPPORTED_MUNICIPIOS: readonly Municipio[] = [
  ...new Set(STATIONS.flatMap((s) => resolveRecipientMunicipios(s))),
];

export type SubscribeErrorReason = 'missing_municipio' | 'unsupported_municipio';

export type TelegramCommand =
  | { type: 'subscribe'; municipio: Municipio }
  | { type: 'subscribe_error'; reason: SubscribeErrorReason }
  | { type: 'cancel' }
  | { type: 'help' }
  | { type: 'unknown' };

/** Minúsculas y sin tildes, para comparar sin importar cómo escriba el usuario. */
function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Devuelve el nombre canónico del municipio soportado, o undefined. */
export function findSupportedMunicipio(input: string): Municipio | undefined {
  const wanted = normalize(input);
  if (wanted.length === 0) return undefined;
  return SUPPORTED_MUNICIPIOS.find((m) => normalize(m) === wanted);
}

/**
 * Interpreta el texto de un mensaje de Telegram.
 * Acepta mayúsculas y el sufijo `@nombre_del_bot` (`/Suscribir@MiBot Tuluá`).
 * `ayuda` y `start` se reconocen con o sin `/`.
 */
export function parseTelegramCommand(text: string): TelegramCommand {
  const trimmed = text.trim();
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return { type: 'unknown' };

  const rawCommand = match[1] ?? '';
  const args = match[2] ?? '';
  const command = normalize(rawCommand.replace(/^\//, '').replace(/@.*$/, ''));

  switch (command) {
    case 'suscribir': {
      if (!rawCommand.startsWith('/')) return { type: 'unknown' };
      if (normalize(args).length === 0) {
        return { type: 'subscribe_error', reason: 'missing_municipio' };
      }
      const municipio = findSupportedMunicipio(args);
      return municipio
        ? { type: 'subscribe', municipio }
        : { type: 'subscribe_error', reason: 'unsupported_municipio' };
    }
    case 'cancelar':
      return rawCommand.startsWith('/') ? { type: 'cancel' } : { type: 'unknown' };
    case 'ayuda':
    case 'start':
    case 'help':
      return { type: 'help' };
    default:
      return { type: 'unknown' };
  }
}

function listaMunicipios(): string {
  return SUPPORTED_MUNICIPIOS.map((m) => `• ${m}`).join('\n');
}

/** Mensaje de ayuda / bienvenida, con los avisos obligatorios del producto. */
export function formatHelpMessage(): string {
  return [
    'Hola. Este bot avisa sobre la tendencia del nivel del río Cauca en el Centro del Valle.',
    'Comandos:',
    '/suscribir <municipio>: recibir alertas de ese municipio',
    '/cancelar: dejar de recibir alertas',
    '/ayuda: ver este mensaje',
    'Municipios disponibles:',
    listaMunicipios(),
    'Importante: no es un sistema en tiempo real. Los datos abiertos del IDEAM llegan con hasta 24 horas de retraso. ' +
      'Los umbrales son de referencia del prototipo, no son oficiales. ' +
      'Este bot no reemplaza los avisos oficiales del IDEAM ni de gestión del riesgo.',
  ].join('\n');
}

/** Respuesta cuando falta el municipio o no está soportado (Req 5.3). */
export function formatUnsupportedMunicipioMessage(reason: SubscribeErrorReason): string {
  const motivo =
    reason === 'missing_municipio'
      ? 'Falta indicar el municipio.'
      : 'No reconozco ese municipio.';
  return [
    motivo,
    'Escriba, por ejemplo: /suscribir Tuluá',
    'Municipios disponibles:',
    listaMunicipios(),
  ].join('\n');
}

export function formatSubscribedMessage(municipio: Municipio): string {
  return `Listo. Quedó suscrito a las alertas de ${municipio}. Para dejar de recibirlas, escriba /cancelar.`;
}

export function formatCancelledMessage(): string {
  return 'Listo. Canceló sus suscripciones y ya no recibirá alertas.';
}
