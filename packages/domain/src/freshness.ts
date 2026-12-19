/**
 * Frescura del dato. Dominio puro: la hora se recibe por parámetro.
 */
import type { DataFreshness } from './types';

const HOUR_MS = 60 * 60 * 1000;

/** Antigüedad por encima de la cual el dato se considera atrasado (Req 5.2). */
export const STALE_THRESHOLD_MS = 25 * HOUR_MS;

/** Antigüedad por encima de la cual el dato se considera no disponible (Req 5.5). */
export const UNAVAILABLE_THRESHOLD_MS = 48 * HOUR_MS;

/**
 * Clasifica la frescura de la última lectura de una estación.
 * Comparación estricta: exactamente en el umbral no escala.
 *
 * @param lastTimestamp Unix ms de la última lectura válida.
 * @param now Unix ms del instante de evaluación.
 */
export function computeFreshness(lastTimestamp: number, now: number): DataFreshness {
  const ageMs = now - lastTimestamp;
  if (ageMs > UNAVAILABLE_THRESHOLD_MS) return 'unavailable';
  if (ageMs > STALE_THRESHOLD_MS) return 'stale';
  return 'fresh';
}
