/**
 * Combinación de estados de alerta. Dominio puro: sin I/O ni acceso al reloj.
 */
import type { AlertState } from '../types';

/** Orden de severidad: normal < vigilancia < alerta. */
export const SEVERITY: Record<AlertState, number> = {
  normal: 0,
  vigilancia: 1,
  alerta: 2,
};

/**
 * Devuelve el estado de mayor severidad entre los recibidos.
 * Sin argumentos devuelve 'normal'.
 */
export function combineStates(...states: AlertState[]): AlertState {
  let result: AlertState = 'normal';
  for (const state of states) {
    if (SEVERITY[state] > SEVERITY[result]) {
      result = state;
    }
  }
  return result;
}
