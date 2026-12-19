import { useCallback } from 'react';
import { fetchReadings, type ReadingHistory } from '../api';
import type { RefreshState } from '../model/refresh';
import { useRefreshing } from './useRefreshing';

/** Historial de 48 h de una estación; se consulta al montar o al cambiar de estación. */
export function useReadings(stationId: string): { state: RefreshState<ReadingHistory>; retry: () => void } {
  const fetcher = useCallback((signal: AbortSignal) => fetchReadings(stationId, signal), [stationId]);
  return useRefreshing(fetcher, 0);
}
