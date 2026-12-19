/**
 * Modelo puro de frescura: aviso visible cuando el dato no es fresco y estado a mostrar.
 * Sin React ni I/O. Evita lenguaje de inmediatez.
 */
import type { AlertState, SourceStatus } from '../api';

export type Freshness = SourceStatus['dataFreshness'];
export type DisplayState = AlertState | 'sin-datos';

export const STALE_NOTICE =
  'Este dato no es reciente: la última lectura del IDEAM tiene más retraso de lo habitual.';
export const UNAVAILABLE_NOTICE =
  'No hay lecturas disponibles de esta estación. No se muestra un estado de alerta.';

/** Aviso no vacío si y solo si la Frescura no es `fresh`. */
export function freshnessNotice(freshness: Freshness): string {
  switch (freshness) {
    case 'fresh':
      return '';
    case 'stale':
      return STALE_NOTICE;
    case 'unavailable':
      return UNAVAILABLE_NOTICE;
  }
}

/** Estado a mostrar: con Frescura `unavailable` nunca es `vigilancia` ni `alerta`. */
export function displayState(station: Pick<SourceStatus, 'state' | 'dataFreshness'>): DisplayState {
  return station.dataFreshness === 'unavailable' ? 'sin-datos' : station.state;
}
