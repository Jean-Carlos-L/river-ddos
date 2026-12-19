import { describe, expect, it } from 'vitest';
import type { SourceStatus, StationStatus } from './api';
import { hasSimulatedData, separateSeries } from './series';

const status = (source: SourceStatus['source'], levelCm: number): SourceStatus => ({
  source,
  state: 'normal',
  levelCm,
  lastTimestamp: 0,
  dataFreshness: 'fresh',
  updatedAt: 0,
});

const station = (
  name: string,
  real: SourceStatus | null,
  simulated: SourceStatus | null,
): StationStatus => ({ stationId: name, name, municipio: 'X', latitude: 4, longitude: -76, real, simulated });

describe('separateSeries', () => {
  it('mantiene los datos reales y simulados en series distintas', () => {
    const out = separateSeries([
      station('A', status('ideam', 100), status('simulation', 900)),
      station('B', status('ideam', 200), null),
    ]);
    expect(out.real).toEqual([
      { station: 'A', levelCm: 100 },
      { station: 'B', levelCm: 200 },
    ]);
    expect(out.simulated).toEqual([{ station: 'A', levelCm: 900 }]);
  });

  it('descarta un dato cuyo source no corresponde a la serie', () => {
    const out = separateSeries([station('A', status('simulation', 1), status('ideam', 2))]);
    expect(out.real).toEqual([]);
    expect(out.simulated).toEqual([]);
  });
});

describe('hasSimulatedData', () => {
  it('es verdadero solo si hay un dato simulado', () => {
    expect(hasSimulatedData([station('A', status('ideam', 1), null)])).toBe(false);
    expect(hasSimulatedData([station('A', null, status('simulation', 1))])).toBe(true);
  });
});
