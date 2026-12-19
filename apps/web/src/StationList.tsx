import type { StationStatus } from './api';
import { FreshnessBadge } from './FreshnessBadge';
import { displayState, type DisplayState } from './model/freshness';
import { formatColombiaTime } from './model/time';

const STATE_LABEL: Record<DisplayState, string> = {
  normal: 'Normal',
  vigilancia: 'Vigilancia',
  alerta: 'Alerta',
  'sin-datos': 'Sin datos',
};

/**
 * Lista de texto de estaciones con nombre y estado (no depende del color ni del mapa).
 * Solo muestra el dato real (IDEAM); la simulación se presenta aparte.
 */
export function StationList({
  stations,
  lastSuccessfulFetch,
}: {
  stations: readonly StationStatus[];
  /** Marca de tiempo (ms) de la última consulta exitosa a la API, o `null` si aún no hubo. */
  lastSuccessfulFetch: number | null;
}) {
  return (
    <section aria-labelledby="lista-estaciones-titulo" className="lista-estaciones">
      <h2 id="lista-estaciones-titulo">Estaciones</h2>
      <p className="ultima-consulta">
        Última consulta exitosa:{' '}
        {lastSuccessfulFetch !== null ? (
          <time dateTime={new Date(lastSuccessfulFetch).toISOString()}>
            {formatColombiaTime(lastSuccessfulFetch)}
          </time>
        ) : (
          'aún no hay una consulta exitosa'
        )}{' '}
        (hora de Colombia)
      </p>
      <ul>
        {stations.map((s) => {
          const real = s.real;
          const state: DisplayState = real === null ? 'sin-datos' : displayState(real);
          const freshness = real === null ? 'unavailable' : real.dataFreshness;
          return (
            <li key={s.stationId} className={`estacion estado-${state}`}>
              <strong className="estacion-nombre">{s.name}</strong> ({s.municipio}) ·{' '}
              <span className="estacion-estado">Estado: {STATE_LABEL[state]}</span>
              <br />
              <FreshnessBadge freshness={freshness} lastTimestamp={real === null ? null : real.lastTimestamp} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
