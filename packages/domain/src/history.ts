/**
 * Historial de lecturas. Dominio puro: la hora se recibe por parámetro.
 */
import type { DataSource, Reading } from './types';

/** Ventana del historial: las últimas 48 horas. */
export const HISTORY_WINDOW_MS = 48 * 60 * 60 * 1000;

export interface HistoryPoint {
  /** Unix ms, UTC */
  timestamp: number;
  /** Entero, en centímetros */
  levelCm: number;
}

export interface SourceHistory {
  source: DataSource;
  readings: HistoryPoint[];
}

export interface ReadingHistory {
  stationId: string;
  /** Inicio de la ventana, Unix ms (inclusivo) */
  from: number;
  /** Fin de la ventana, Unix ms (inclusivo) */
  to: number;
  ideam: SourceHistory;
  simulation: SourceHistory;
}

/**
 * Filtra las lecturas de la estación en [now - 48 h, now], las separa por fuente,
 * las ordena por marca de tiempo ascendente y las proyecta a HistoryPoint.
 *
 * @param stationId Estación solicitada; se ignoran lecturas de otras estaciones.
 * @param readings Lecturas en cualquier orden y de cualquier fuente.
 * @param now Unix ms del instante de consulta.
 */
export function buildReadingHistory(
  stationId: string,
  readings: readonly Reading[],
  now: number,
): ReadingHistory {
  const from = now - HISTORY_WINDOW_MS;
  const ideam: HistoryPoint[] = [];
  const simulation: HistoryPoint[] = [];

  for (const r of readings) {
    if (r.stationId !== stationId || r.timestamp < from || r.timestamp > now) continue;
    const point: HistoryPoint = { timestamp: r.timestamp, levelCm: r.levelCm };
    (r.source === 'simulation' ? simulation : ideam).push(point);
  }

  const byTime = (a: HistoryPoint, b: HistoryPoint): number => a.timestamp - b.timestamp;
  ideam.sort(byTime);
  simulation.sort(byTime);

  return {
    stationId,
    from,
    to: now,
    ideam: { source: 'ideam', readings: ideam },
    simulation: { source: 'simulation', readings: simulation },
  };
}
