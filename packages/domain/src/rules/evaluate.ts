/**
 * Evaluación de una estación. Dominio puro: sin I/O ni acceso al reloj.
 * Los umbrales son de referencia del prototipo, no oficiales.
 */
import type { AlertState, EvaluationResult, Reading, StationThresholds } from '../types';
import { combineStates } from './combineStates';
import { applyLevelRule } from './levelRule';
import { applyTrendRule } from './trendRule';

/**
 * Orquesta la regla de nivel (sobre la lectura más reciente), la regla de
 * tendencia y `combineStates` (Req 4.1, 4.2, 4.3).
 *
 * `trendApplied` es `false` cuando la serie cubre menos de 2 horas y la regla
 * de tendencia no se aplica (Req 4.5); en ese caso solo cuenta el nivel.
 *
 * Precondición: `readings` no está vacío y es de una sola fuente (real o
 * simulación, nunca mezcladas). Si no se cumple, lanza un error.
 */
export function evaluateStation(
  readings: Reading[],
  thresholds: StationThresholds,
  now: number,
): EvaluationResult {
  const first = readings[0];
  if (first === undefined) {
    throw new RangeError('evaluateStation requiere al menos una lectura');
  }
  if (readings.some((r) => r.source !== first.source)) {
    throw new RangeError('evaluateStation requiere lecturas de una sola fuente');
  }

  const latest = readings.reduce((acc, r) => (r.timestamp > acc.timestamp ? r : acc), first);

  const levelState = applyLevelRule(latest.levelCm, thresholds);
  const trendState: AlertState | null = applyTrendRule(readings, thresholds, now);
  const state =
    trendState === null ? levelState : combineStates(levelState, trendState);

  return {
    stationId: thresholds.stationId,
    state,
    levelCm: latest.levelCm,
    timestamp: latest.timestamp,
    source: latest.source,
    trendApplied: trendState !== null,
  };
}
