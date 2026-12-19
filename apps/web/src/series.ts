import type { SourceStatus, StationStatus } from './api';

export interface LevelPoint {
  station: string;
  levelCm: number;
}

export interface SeparatedSeries {
  /** Solo datos del IDEAM. */
  real: LevelPoint[];
  /** Solo datos simulados. */
  simulated: LevelPoint[];
}

/**
 * Separa las lecturas por origen. Un punto entra a una serie solo si su `source`
 * coincide con ella; así nunca se mezclan datos reales y simulados (Req 2.4).
 */
export function separateSeries(stations: readonly StationStatus[]): SeparatedSeries {
  const real: LevelPoint[] = [];
  const simulated: LevelPoint[] = [];
  for (const s of stations) {
    if (s.real?.source === 'ideam') real.push({ station: s.name, levelCm: s.real.levelCm });
    if (s.simulated?.source === 'simulation') {
      simulated.push({ station: s.name, levelCm: s.simulated.levelCm });
    }
  }
  return { real, simulated };
}

/** El banner se muestra cuando hay al menos un dato simulado en pantalla. */
export function hasSimulatedData(stations: readonly StationStatus[]): boolean {
  return stations.some((s) => s.simulated?.source === 'simulation');
}

export type { SourceStatus };
