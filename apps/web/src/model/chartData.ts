/**
 * Modelo puro de la gráfica de tendencia: dos series independientes (`ideam` y
 * `simulation`) y las filas de la tabla accesible, derivadas de los mismos puntos.
 * Sin React, Recharts ni I/O. Nunca mezcla puntos de una fuente en la serie de otra.
 */
import type { DataSource } from '../api';

export interface HistoryPoint {
  timestamp: number;
  levelCm: number;
}

export interface SourceHistory {
  source: DataSource;
  readings: readonly HistoryPoint[];
}

/** Forma de la respuesta de `GET /stations/{stationId}/readings`. */
export interface ReadingHistory {
  stationId: string;
  from: number;
  to: number;
  ideam: SourceHistory;
  simulation: SourceHistory;
}

export interface ChartSeries {
  source: DataSource;
  /** Rótulo de la serie; la simulación siempre se rotula "SIMULACIÓN" (Req 3.4). */
  label: string;
  points: HistoryPoint[];
}

export interface ChartSeriesSet {
  ideam: ChartSeries;
  /** `null` cuando el usuario no activó la vista de simulación. */
  simulation: ChartSeries | null;
}

export interface TableRow {
  source: DataSource;
  label: string;
  timestamp: number;
  levelCm: number;
}

export const IDEAM_LABEL = 'IDEAM';
export const SIMULATION_LABEL = 'SIMULACIÓN';

function pointsOf(history: SourceHistory, source: DataSource): HistoryPoint[] {
  // Defensa: solo entran lecturas de la fuente esperada y se copian los puntos.
  if (history.source !== source) return [];
  return history.readings.map((p) => ({ timestamp: p.timestamp, levelCm: p.levelCm }));
}

export function toChartSeries(history: ReadingHistory, showSimulation: boolean): ChartSeriesSet {
  return {
    ideam: { source: 'ideam', label: IDEAM_LABEL, points: pointsOf(history.ideam, 'ideam') },
    simulation: showSimulation
      ? {
          source: 'simulation',
          label: SIMULATION_LABEL,
          points: pointsOf(history.simulation, 'simulation'),
        }
      : null,
  };
}

/** Filas de la tabla: exactamente los pares (marca de tiempo, nivel) de cada serie visible. */
export function toTableRows(series: ChartSeriesSet): TableRow[] {
  const all = series.simulation ? [series.ideam, series.simulation] : [series.ideam];
  return all.flatMap((s) =>
    s.points.map((p) => ({
      source: s.source,
      label: s.label,
      timestamp: p.timestamp,
      levelCm: p.levelCm,
    })),
  );
}
