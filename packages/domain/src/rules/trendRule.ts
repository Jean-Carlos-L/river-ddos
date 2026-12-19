import type { AlertState, Reading, StationThresholds } from '../types';

const HOUR_MS = 60 * 60 * 1000;
const WINDOW_MS = 24 * HOUR_MS;
const MIN_COVERAGE_MS = 2 * HOUR_MS;

/**
 * Regla de tendencia (Req 4.2, 4.5).
 *
 * Considera las lecturas dentro de [now - 24 h, now]. Si la serie cubre menos
 * de 2 horas (o está vacía) devuelve `null`: la tendencia no se aplica.
 * Si no, la subida es nivel más reciente - nivel más antiguo de la ventana;
 * si `subida > riseLimitCm` (estricto) devuelve 'vigilancia', si no 'normal'.
 *
 * Las lecturas deben ser de una sola fuente (ver `selectSeries`). Pura: la hora
 * llega por parámetro. El límite es de referencia del prototipo, no oficial.
 */
export function applyTrendRule(
  readings: Reading[],
  thresholds: StationThresholds,
  now: number,
): AlertState | null {
  const windowStart = now - WINDOW_MS;
  const inWindow = readings
    .filter((r) => r.timestamp >= windowStart && r.timestamp <= now)
    .sort((a, b) => a.timestamp - b.timestamp);

  const oldest = inWindow[0];
  const latest = inWindow[inWindow.length - 1];
  if (oldest === undefined || latest === undefined) return null;
  if (latest.timestamp - oldest.timestamp < MIN_COVERAGE_MS) return null;

  const rise = latest.levelCm - oldest.levelCm;
  return rise > thresholds.riseLimitCm ? 'vigilancia' : 'normal';
}
