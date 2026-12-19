import { loadConfig } from './config';

/** Cliente de la API. El panel consume solo la API; nunca AWS directamente. */
export type DataSource = 'ideam' | 'simulation';
export type AlertState = 'normal' | 'vigilancia' | 'alerta';

export interface SourceStatus {
  source: DataSource;
  state: AlertState;
  levelCm: number;
  lastTimestamp: number;
  dataFreshness: 'fresh' | 'stale' | 'unavailable';
  updatedAt: number;
}

export interface StationThresholds {
  vigilanciaCm: number;
  alertaCm: number;
}
export interface StationStatus {
  stationId: string;
  name: string;
  municipio: string;
  latitude: number;
  longitude: number;
  /** Umbrales de referencia (no oficiales); pueden faltar en respuestas antiguas. */
  thresholds?: StationThresholds;
  real: SourceStatus | null;
  simulated: SourceStatus | null;
}

export interface StationsResponse {
  stations: StationStatus[];
  simulationEnabled: boolean;
}
export interface HistoryPoint {
  timestamp: number;
  levelCm: number;
}
export interface SourceHistory {
  source: DataSource;
  readings: HistoryPoint[];
}
export interface ReadingHistory {
  stationId: string;
  from: number;
  to: number;
  ideam: SourceHistory;
  simulation: SourceHistory;
}
export async function fetchStations(signal?: AbortSignal): Promise<StationsResponse> {
  const { apiUrl } = await loadConfig();
  const res = await fetch(`${apiUrl}/stations`, signal ? { signal } : {});
  if (!res.ok) throw new Error('No se pudo consultar el estado de las estaciones.');
  const data = (await res.json()) as Partial<StationsResponse>;
  return { stations: data.stations ?? [], simulationEnabled: data.simulationEnabled === true };
}
export async function fetchReadings(stationId: string, signal?: AbortSignal): Promise<ReadingHistory> {
  const { apiUrl } = await loadConfig();
  const res = await fetch(`${apiUrl}/stations/${encodeURIComponent(stationId)}/readings`, signal ? { signal } : {});
  if (!res.ok) throw new Error('No se pudo consultar el historial de lecturas.');
  return (await res.json()) as ReadingHistory;
}
export async function postSimulation(stationId: string, levelCm: number): Promise<void> {
  const { apiUrl } = await loadConfig();
  const res = await fetch(`${apiUrl}/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stationId, levelCm }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(
      res.status === 429
        ? 'Demasiadas simulaciones seguidas. Espera unos segundos.'
        : (body.message ?? 'No se pudo enviar la simulación.'),
    );
  }
}
