/**
 * Modelo puro del mapa: una vista de marcador por estación.
 * El color depende solo del estado de la fuente `ideam` (campo `real`); la simulación
 * nunca influye en el marcador. Sin React, Leaflet ni I/O.
 */
import type { AlertState, SourceStatus, StationStatus } from '../api';

export type MarkerTone = AlertState | 'neutral';

/** Estación del catálogo con sus coordenadas y el estado de la fuente `ideam`. */
export interface MarkerStation extends Pick<StationStatus, 'stationId' | 'name' | 'municipio'> {
  latitude: number;
  longitude: number;
  real: Pick<SourceStatus, 'state' | 'dataFreshness'> | null;
}

export interface MarkerView {
  stationId: string;
  name: string;
  municipio: string;
  latitude: number;
  longitude: number;
  tone: MarkerTone;
  /** Etiqueta de texto no vacía, para no depender solo del color. */
  label: string;
}

const LABELS: Record<AlertState, string> = {
  normal: 'Normal',
  vigilancia: 'Vigilancia',
  alerta: 'Alerta',
};

export const NO_DATA_LABEL = 'Sin datos';

export function toMarkerViews(stations: readonly MarkerStation[]): MarkerView[] {
  return stations.map((s) => {
    const base = {
      stationId: s.stationId,
      name: s.name,
      municipio: s.municipio,
      latitude: s.latitude,
      longitude: s.longitude,
    };
    const real = s.real;
    if (real === null || real.dataFreshness === 'unavailable') {
      return { ...base, tone: 'neutral' as const, label: NO_DATA_LABEL };
    }
    return { ...base, tone: real.state, label: LABELS[real.state] };
  });
}
