import { useEffect, useState } from 'react';
import { postSimulation, type SourceStatus, type StationStatus } from './api';
import { FreshnessBadge } from './FreshnessBadge';
import { useReadings } from './hooks/useReadings';
import { useStations } from './hooks/useStations';
import { Footer, Positioning } from './Notices';
import { hasSimulatedData } from './series';
import { ErrorState, LoadingState } from './States';
import { StationList } from './StationList';
import { StationMap } from './StationMap';
import { ATRIBUCION, ESTADOS } from './texts';
import { TrendChart } from './TrendChart';

const STATE_LABEL = { normal: 'Normal', vigilancia: 'Vigilancia', alerta: 'Alerta' } as const;

function SimulationBanner() {
  return (
    <div className="banner-simulacion" role="alert">
      SIMULACIÓN: estás viendo datos simulados. No son lecturas reales del río Cauca.
    </div>
  );
}

/** Dato simulado de una estación; siempre prefijado y separado del dato real. */
function SimulatedList({ stations }: { stations: readonly StationStatus[] }) {
  const items = stations.filter(
    (s): s is StationStatus & { simulated: SourceStatus } => s.simulated?.source === 'simulation',
  );
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="lista-simulada-titulo" className="lista-simulada">
      <h2 id="lista-simulada-titulo">SIMULACIÓN · Estaciones simuladas</h2>
      <ul>
        {items.map((s) => (
          <li key={s.stationId} className="estacion-simulada">
            SIMULACIÓN · {s.name} ({s.municipio}): {STATE_LABEL[s.simulated.state]} · {s.simulated.levelCm} cm
          </li>
        ))}
      </ul>
    </section>
  );
}

function StationDetail({
  station,
  simulationEnabled,
  onSimulationSeen,
}: {
  station: StationStatus;
  simulationEnabled: boolean;
  onSimulationSeen: (seen: boolean) => void;
}) {
  const { state, retry } = useReadings(station.stationId);
  const history = state.status === 'ready' ? state.data : null;
  const seen = history !== null && history.simulation.readings.length > 0;
  // Avisa al padre para mostrar el banner si el historial trae simulación.
  useEffect(() => {
    onSimulationSeen(seen);
    return () => onSimulationSeen(false);
  }, [seen, onSimulationSeen]);
  return (
    <section aria-labelledby="detalle-titulo" className="detalle-estacion">
      <h2 id="detalle-titulo">
        {station.name} ({station.municipio})
      </h2>
      <FreshnessBadge
        freshness={station.real?.dataFreshness ?? 'unavailable'}
        lastTimestamp={station.real?.lastTimestamp ?? null}
      />
      {state.status === 'loading' && <LoadingState message={ESTADOS.cargandoHistorial} />}
      {state.status === 'error' && <ErrorState message={ESTADOS.errorHistorial} onRetry={retry} />}
      {history && (
        <TrendChart
          history={history}
          stationName={station.name}
          thresholds={station.thresholds}
          showSimulation={simulationEnabled}
        />
      )}
      <p className="atribucion-datos">{ATRIBUCION}</p>
    </section>
  );
}

function SimulatorForm({
  stations,
  stationId,
  onDone,
}: {
  stations: readonly StationStatus[];
  stationId: string;
  onDone: () => void;
}) {
  const [target, setTarget] = useState(stationId);
  const [levelCm, setLevelCm] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await postSimulation(target, Number(levelCm));
      setError(null);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error desconocido.');
    }
  }

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="simulador" aria-label="Simulador">
      <h2>Simulador</h2>
      <p>Los datos que generes aquí son una SIMULACIÓN y no representan lecturas reales.</p>
      <label>
        Estación
        <select value={target} onChange={(e) => setTarget(e.target.value)} required>
          <option value="">Estación…</option>
          {stations.map((s) => (
            <option key={s.stationId} value={s.stationId}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Nivel (cm)
        <input type="number" value={levelCm} onChange={(e) => setLevelCm(e.target.value)} required />
      </label>
      <button type="submit">Simular</button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

export function App() {
  const { state, retry } = useStations();
  const [selectedId, setSelectedId] = useState('');
  const [detailVersion, setDetailVersion] = useState(0);
  const [historySimulated, setHistorySimulated] = useState(false);

  const stations = state.status === 'ready' ? state.data.stations : [];
  const simulationEnabled = state.status === 'ready' && state.data.simulationEnabled;
  const selected = stations.find((s) => s.stationId === selectedId) ?? stations[0];
  const showBanner = hasSimulatedData(stations) || historySimulated;

  function onSimulated() {
    retry();
    setDetailVersion((v) => v + 1);
  }

  return (
    <main>
      {showBanner && <SimulationBanner />}
      <h1>RiverDDoS · Centro del Valle</h1>
      <Positioning />

      {state.status === 'loading' && <LoadingState message={ESTADOS.cargandoEstaciones} />}
      {state.status === 'error' && <ErrorState message={ESTADOS.errorEstaciones} onRetry={retry} />}
      {state.status === 'ready' && state.refreshFailed && (
        <p role="status" className="aviso-actualizacion">
          No pudimos actualizar los datos. Mostramos la última consulta exitosa.
        </p>
      )}

      {state.status === 'ready' && (
        <>
          <StationMap stations={stations} />
          <StationList stations={stations} lastSuccessfulFetch={state.lastSuccessAt} />
          <SimulatedList stations={stations} />

          {stations.length > 0 && (
            <div className="selector-estacion">
              <label>
                Ver estación
                <select value={selected?.stationId ?? ''} onChange={(e) => setSelectedId(e.target.value)}>
                  {stations.map((s) => (
                    <option key={s.stationId} value={s.stationId}>
                      {s.name} ({s.municipio})
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {selected && (
            <StationDetail
              key={`${selected.stationId}-${detailVersion}`}
              station={selected}
              simulationEnabled={simulationEnabled}
              onSimulationSeen={setHistorySimulated}
            />
          )}

          {simulationEnabled && (
            <SimulatorForm
              key={selected?.stationId ?? 'ninguna'}
              stations={stations}
              stationId={selected?.stationId ?? ''}
              onDone={onSimulated}
            />
          )}
        </>
      )}
      <Footer />
    </main>
  );
}
