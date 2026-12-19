/**
 * Regla de nivel. Función pura, sin I/O ni acceso al reloj.
 * Los umbrales son de referencia del prototipo (percentiles históricos), no oficiales.
 */
import type { AlertState, StationThresholds } from '../types';

/**
 * Compara el nivel contra los umbrales de la estación con desigualdad estricta (`>`):
 * la igualdad exacta con un umbral no activa el estado superior.
 */
export function applyLevelRule(levelCm: number, thresholds: StationThresholds): AlertState {
  if (levelCm > thresholds.alertaCm) return 'alerta';
  if (levelCm > thresholds.vigilanciaCm) return 'vigilancia';
  return 'normal';
}
