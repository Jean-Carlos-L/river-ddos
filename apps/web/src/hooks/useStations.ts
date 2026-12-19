import { fetchStations, type StationsResponse } from '../api';
import type { RefreshState } from '../model/refresh';
import { useRefreshing } from './useRefreshing';

export const STATIONS_REFRESH_MS = 10 * 60 * 1000;

export function useStations(): { state: RefreshState<StationsResponse>; retry: () => void } {
  return useRefreshing(fetchStations, STATIONS_REFRESH_MS);
}
