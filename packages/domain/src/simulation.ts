/**
 * Validación de peticiones de simulación (POST /simulate).
 * Dominio puro: sin I/O y sin Date.now(); la hora llega por parámetro.
 *
 * El cliente nunca define `source` ni `timestamp`: se ignoran si vienen en el cuerpo.
 * Todo `Reading` devuelto lleva `source: 'simulation'`.
 */
import { getStation } from './stations';
import type { Reading } from './types';

/** Rango válido de levelCm: de 0 a este múltiplo de `alertaCm` de la estación. */
export const SIMULATION_MAX_LEVEL_FACTOR = 2;

export type SimulationErrorCode =
  | 'invalid_body'
  | 'missing_station'
  | 'unknown_station'
  | 'invalid_level'
  | 'level_out_of_range';

export interface SimulationError {
  code: SimulationErrorCode;
  /** Mensaje en español, apto para responder al cliente. */
  message: string;
}

export type SimulationParseResult =
  | { ok: true; reading: Reading }
  | { ok: false; error: SimulationError };

/** Rango [min, max] permitido de levelCm para una estación del catálogo. */
export function simulationLevelRange(stationId: string): { min: number; max: number } | undefined {
  const station = getStation(stationId);
  if (!station) return undefined;
  return { min: 0, max: station.thresholds.alertaCm * SIMULATION_MAX_LEVEL_FACTOR };
}

function fail(code: SimulationErrorCode, message: string): SimulationParseResult {
  return { ok: false, error: { code, message } };
}

/**
 * Valida el cuerpo ya parseado (JSON) y construye una lectura simulada.
 * `levelCm` decimal se redondea al entero más cercano (Reading usa centímetros enteros).
 * @param body Valor ya deserializado; el JSON mal formado lo maneja el handler.
 * @param now Unix ms de la petición, usado como `timestamp`.
 */
export function parseSimulationRequest(body: unknown, now: number): SimulationParseResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return fail('invalid_body', 'El cuerpo de la petición debe ser un objeto JSON.');
  }
  const { stationId, levelCm } = body as Record<string, unknown>;

  if (typeof stationId !== 'string' || stationId.length === 0) {
    return fail('missing_station', 'Falta el identificador de la estación (stationId).');
  }
  const station = getStation(stationId);
  if (!station) {
    return fail('unknown_station', 'La estación indicada no existe en el catálogo.');
  }

  if (typeof levelCm !== 'number' || !Number.isFinite(levelCm)) {
    return fail('invalid_level', 'El nivel (levelCm) debe ser un número finito.');
  }
  const level = Math.round(levelCm);
  const { min, max } = simulationLevelRange(stationId)!;
  if (level < min || level > max) {
    return fail('level_out_of_range', `El nivel debe estar entre ${min} y ${max} cm para esta estación.`);
  }

  return {
    ok: true,
    reading: {
      stationId: station.stationId,
      sensorId: station.sensorId,
      timestamp: now,
      levelCm: level,
      source: 'simulation',
    },
  };
}
