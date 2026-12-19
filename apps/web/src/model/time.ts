/**
 * Hora local de Colombia (America/Bogota, UTC-5, sin horario de verano).
 * Función pura: sin React ni I/O; la marca de tiempo se recibe por parámetro.
 */

const formatter = new Intl.DateTimeFormat('es-CO', {
  timeZone: 'America/Bogota',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * Formatea una marca de tiempo (ISO 8601, epoch en ms o Date) como `DD/MM/AAAA HH:mm`
 * en hora de Colombia. Devuelve cadena vacía si la marca no es válida.
 */
export function formatColombiaTime(ts: string | number | Date): string {
  const date = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  const parts: Record<string, string> = {};
  for (const p of formatter.formatToParts(date)) parts[p.type] = p.value;
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}
