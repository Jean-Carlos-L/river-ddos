import { useMemo } from 'react';
import { MapContainer, Marker, Popup, TileLayer } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { COLOR_TOKENS } from './colorTokens';
import type { StationStatus } from './api';
import { displayState, type Freshness } from './model/freshness';
import { toMarkerViews, type MarkerTone, type MarkerView } from './model/markers';
import { ATRIBUCION } from './texts';

// Los marcadores usan L.divIcon (sin imágenes), por lo que no dependen de los
// iconos por defecto de Leaflet, que Vite no resuelve por rutas relativas.

/** Atribución del mapa base (OpenStreetMap). */
export const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
export const OSM_TILES_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';

const FRESHNESS_TEXT: Record<Freshness, string> = {
  fresh: 'Reciente',
  stale: 'Con retraso',
  unavailable: 'No disponible',
};

const STATE_TEXT: Record<string, string> = {
  normal: 'Normal',
  vigilancia: 'Vigilancia',
  alerta: 'Alerta',
  'sin-datos': 'Sin datos',
};

const TONE_COLORS: Record<MarkerTone, { bg: string; fg: string }> = {
  normal: { bg: COLOR_TOKENS.normalFondo, fg: COLOR_TOKENS.normalTexto },
  vigilancia: { bg: COLOR_TOKENS.vigilanciaFondo, fg: COLOR_TOKENS.vigilanciaTexto },
  alerta: { bg: COLOR_TOKENS.alertaFondo, fg: COLOR_TOKENS.alertaTexto },
  neutral: { bg: COLOR_TOKENS.neutralFondo, fg: COLOR_TOKENS.neutralTexto },
};

function markerIcon(view: MarkerView): L.DivIcon {
  const { bg, fg } = TONE_COLORS[view.tone];
  // `label` y `tone` provienen de constantes del modelo, no de datos externos.
  const html =
    `<span class="station-marker station-marker-${view.tone}" ` +
    `style="display:inline-block;white-space:nowrap;padding:2px 8px;border-radius:12px;` +
    `border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.5);font:600 12px system-ui,sans-serif;` +
    `background:${bg};color:${fg}">${view.label}</span>`;
  return L.divIcon({ html, className: 'station-marker-icon', iconSize: undefined });
}

export interface StationMapProps {
  stations: readonly StationStatus[];
}

const CENTER: [number, number] = [4.1, -76.15];

export function StationMap({ stations }: StationMapProps) {
  const views = useMemo(() => toMarkerViews(stations), [stations]);
  const byId = useMemo(() => new Map(stations.map((s) => [s.stationId, s])), [stations]);

  return (
    <section aria-label="Mapa de estaciones del río Cauca" className="station-map">
      <MapContainer
        center={CENTER}
        zoom={10}
        scrollWheelZoom={false}
        keyboard
        style={{ height: '24rem', width: '100%' }}
      >
        <TileLayer url={OSM_TILES_URL} attribution={OSM_ATTRIBUTION} />
        {views.map((view) => {
          const station = byId.get(view.stationId);
          const real = station?.real ?? null;
          const state = real ? displayState(real) : 'sin-datos';
          return (
            <Marker
              key={view.stationId}
              position={[view.latitude, view.longitude]}
              icon={markerIcon(view)}
              keyboard
              title={`${view.name}, ${view.municipio}: ${view.label}`}
            >
              <Popup>
                <strong>{view.name}</strong>
                <dl className="station-popup">
                  <dt>Municipio</dt>
                  <dd>{view.municipio}</dd>
                  <dt>Nivel</dt>
                  <dd>{real && real.dataFreshness !== 'unavailable' ? `${real.levelCm} cm` : 'Sin datos'}</dd>
                  <dt>Estado</dt>
                  <dd>{STATE_TEXT[state]}</dd>
                  <dt>Frescura</dt>
                  <dd>{real ? FRESHNESS_TEXT[real.dataFreshness] : FRESHNESS_TEXT.unavailable}</dd>
                </dl>
              </Popup>
            </Marker>
          );
        })}
      </MapContainer>
      <p className="map-attribution">{ATRIBUCION}</p>
    </section>
  );
}
