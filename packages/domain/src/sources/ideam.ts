/**
 * Adaptador de la fuente IDEAM (dataset `bdmn-sqnh` en datos.gov.co).
 * Único lugar donde viven los nombres de columna del IDEAM.
 * Dominio puro: sin I/O, sin Date.now(); la hora llega por parámetro.
 *
 * Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos
 * en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.
 */
import { isKnownStation } from '../stations';
import type { Reading } from '../types';

/** Fila cruda del dataset `bdmn-sqnh`. */
export interface IdeamRow {
  codigoestacion: string;
  codigosensor: string;
  /** ISO-8601 */
  fechaobservacion: string;
  /** Metros, como string */
  valorobservado: string;
  unidadmedida: string;
}

const NUMBER_RE = /^[+]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
// ISO-8601 fecha y hora; zona opcional (Socrata suele omitirla: se asume UTC).
const ISO_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

function parseTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!ISO_RE.test(text)) return null;
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/.test(text);
  const ms = Date.parse(hasZone ? text : `${text}Z`);
  return Number.isNaN(ms) ? null : ms;
}

export type IdeamRejectionReason =
  | 'malformed_row'
  | 'invalid_value'
  | 'invalid_date'
  | 'unknown_station';

function parseWithReason(
  row: IdeamRow,
  now: number,
): { reading: Reading } | { reason: IdeamRejectionReason } {
  if (typeof row.valorobservado !== 'string') return { reason: 'invalid_value' };
  const raw = row.valorobservado.trim();
  if (!NUMBER_RE.test(raw)) return { reason: 'invalid_value' };
  const meters = Number(raw);
  if (!Number.isFinite(meters) || !(meters > 0)) return { reason: 'invalid_value' };
  const timestamp = parseTimestamp(row.fechaobservacion);
  if (timestamp === null || timestamp > now) return { reason: 'invalid_date' };
  if (typeof row.codigoestacion !== 'string' || !isKnownStation(row.codigoestacion)) {
    return { reason: 'unknown_station' };
  }
  return {
    reading: {
      stationId: row.codigoestacion,
      sensorId: row.codigosensor,
      timestamp,
      levelCm: Math.round(meters * 100),
      source: 'ideam',
    },
  };
}

/**
 * Normaliza una fila del IDEAM a `Reading`.
 * Devuelve null si el valor no es un número > 0 (Req 2.1), la fecha no es ISO-8601
 * válida o es posterior a `now` (Req 2.2), o la estación no está en el catálogo (Req 2.3).
 * Convierte metros → cm con `Math.round` (Req 2.4) y asigna `source: 'ideam'`.
 */
export function parseIdeamRow(row: IdeamRow, now: number): Reading | null {
  const result = parseWithReason(row, now);
  return 'reading' in result ? result.reading : null;
}

/** Registro rechazado, con los identificadores necesarios para el log (Req 2.1). */
export interface IdeamRejection {
  /** `codigoestacion` del registro, si venía como texto */
  stationId: string | null;
  /** `fechaobservacion` del registro, si venía como texto */
  observedAt: string | null;
  reason: IdeamRejectionReason;
}

function asText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * Normaliza un lote crudo (JSON de Socrata o fixture) sin interrumpirse por filas inválidas
 * (Req 2.3). Devuelve las lecturas válidas ordenadas por (stationId, timestamp), sin duplicados
 * exactos (Req 1.5), y los rechazos con sus identificadores.
 */
export function normalizeIdeamRows(
  rows: readonly unknown[],
  now: number,
): { readings: Reading[]; rejected: IdeamRejection[] } {
  const byKey = new Map<string, Reading>();
  const rejected: IdeamRejection[] = [];
  for (const item of rows) {
    if (typeof item !== 'object' || item === null) {
      rejected.push({ stationId: null, observedAt: null, reason: 'malformed_row' });
      continue;
    }
    const row = item as IdeamRow; // fila JSON sin tipar: parseWithReason valida cada campo
    const result = parseWithReason(row, now);
    if ('reading' in result) {
      const r = result.reading;
      byKey.set(`${r.stationId}|${r.sensorId}|${r.timestamp}`, r);
    } else {
      rejected.push({
        stationId: asText(row.codigoestacion),
        observedAt: asText(row.fechaobservacion),
        reason: result.reason,
      });
    }
  }
  const readings = [...byKey.values()].sort(
    (a, b) => a.stationId.localeCompare(b.stationId) || a.timestamp - b.timestamp,
  );
  return { readings, rejected };
}

/**
 * Parámetros de consulta Socrata para las lecturas de las estaciones dadas desde `sinceMs`
 * (Req 1.1). Aquí viven los nombres de columna, para que ningún otro archivo los repita.
 */
export function buildIdeamQuery(
  stations: readonly { stationId: string; sensorId: string }[],
  sinceMs: number,
): Record<string, string> {
  const quote = (v: string): string => `'${v.replace(/'/g, "''")}'`;
  const perStation = stations
    .map((s) => `(codigoestacion=${quote(s.stationId)} AND codigosensor=${quote(s.sensorId)})`)
    .join(' OR ');
  // Socrata usa timestamps flotantes: ISO sin la "Z" final.
  const since = new Date(sinceMs).toISOString().slice(0, -1);
  return {
    $where: `(${perStation}) AND fechaobservacion >= '${since}'`,
    $order: 'fechaobservacion ASC',
    $limit: '5000',
  };
}

/** Conserva solo los registros cuya estación está en el catálogo (Req 2.3). */
export function filterByKnownStations<T extends { stationId: string }>(
  readings: readonly T[],
): T[] {
  return readings.filter((r) => isKnownStation(r.stationId));
}
