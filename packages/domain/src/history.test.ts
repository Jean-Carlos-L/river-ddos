import { describe, expect, it } from 'vitest';
import { buildReadingHistory, HISTORY_WINDOW_MS } from './history';
import type { Reading } from './types';

const NOW = 1_700_000_000_000;
const r = (timestamp: number, source: Reading['source'], levelCm = 100, stationId = 'S1'): Reading => ({
  stationId,
  sensorId: 'x',
  timestamp,
  levelCm,
  source,
});

describe('buildReadingHistory', () => {
  it('separa por fuente, ordena ascendente y proyecta a timestamp/levelCm', () => {
    const h = buildReadingHistory(
      'S1',
      [r(NOW - 1000, 'ideam', 3), r(NOW - 3000, 'ideam', 1), r(NOW - 2000, 'simulation', 2)],
      NOW,
    );
    expect(h.ideam).toEqual({
      source: 'ideam',
      readings: [
        { timestamp: NOW - 3000, levelCm: 1 },
        { timestamp: NOW - 1000, levelCm: 3 },
      ],
    });
    expect(h.simulation.readings).toEqual([{ timestamp: NOW - 2000, levelCm: 2 }]);
  });

  it('incluye los bordes de la ventana y excluye lo que queda fuera', () => {
    const from = NOW - HISTORY_WINDOW_MS;
    const h = buildReadingHistory(
      'S1',
      [r(from - 1, 'ideam'), r(from, 'ideam'), r(NOW, 'ideam'), r(NOW + 1, 'ideam')],
      NOW,
    );
    expect(h.from).toBe(from);
    expect(h.to).toBe(NOW);
    expect(h.ideam.readings.map((p) => p.timestamp)).toEqual([from, NOW]);
  });

  it('devuelve listas vacías sin lecturas e ignora otras estaciones', () => {
    const h = buildReadingHistory('S1', [r(NOW, 'ideam', 1, 'S2')], NOW);
    expect(h.ideam.readings).toEqual([]);
    expect(h.simulation.readings).toEqual([]);
    expect(h.simulation.source).toBe('simulation');
  });
});
