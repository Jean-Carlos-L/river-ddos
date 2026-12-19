import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildReadingHistory, HISTORY_WINDOW_MS, type HistoryPoint } from './history';
import type { Reading } from './types';

const STATION = 'station-1';
const NOW_MAX = 2_000_000_000_000;

const nowArb = fc.integer({ min: HISTORY_WINDOW_MS, max: NOW_MAX });

/** Marcas de tiempo alrededor de la ventana: antes, dentro, en los bordes y después. */
const readingsArb = (now: number): fc.Arbitrary<Reading[]> =>
  fc.array(
    fc.record({
      stationId: fc.constant(STATION),
      sensorId: fc.constant('sensor-1'),
      timestamp: fc.oneof(
        fc.integer({ min: now - 3 * HISTORY_WINDOW_MS, max: now + HISTORY_WINDOW_MS }),
        fc.constantFrom(
          now - HISTORY_WINDOW_MS - 1,
          now - HISTORY_WINDOW_MS,
          now,
          now + 1,
        ),
      ),
      levelCm: fc.integer({ min: 0, max: 5000 }),
      source: fc.constantFrom('ideam' as const, 'simulation' as const),
    }),
    { maxLength: 60 },
  );

const cmp = (a: HistoryPoint, b: HistoryPoint): number =>
  a.timestamp - b.timestamp || a.levelCm - b.levelCm;

describe('buildReadingHistory (propiedades)', () => {
  /**
   * Property 1: Historial acotado, separado, ordenado y completo.
   * **Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.6**
   */
  it('acota a la ventana, separa por fuente, ordena y conserva todo lo de la ventana', () => {
    fc.assert(
      fc.property(
        nowArb.chain((now) => fc.tuple(fc.constant(now), readingsArb(now))),
        ([now, readings]) => {
          const h = buildReadingHistory(STATION, readings, now);
          const from = now - HISTORY_WINDOW_MS;

          expect(h.stationId).toBe(STATION);
          expect(h.from).toBe(from);
          expect(h.to).toBe(now);
          expect(h.ideam.source).toBe('ideam');
          expect(h.simulation.source).toBe('simulation');

          for (const list of [h.ideam.readings, h.simulation.readings]) {
            for (let i = 0; i < list.length; i++) {
              const p = list[i]!;
              expect(Number.isFinite(p.timestamp)).toBe(true);
              expect(Number.isFinite(p.levelCm)).toBe(true);
              expect(p.timestamp).toBeGreaterThanOrEqual(from);
              expect(p.timestamp).toBeLessThanOrEqual(now);
              if (i > 0) expect(p.timestamp).toBeGreaterThanOrEqual(list[i - 1]!.timestamp);
            }
          }

          // Separación y completitud por fuente (comparación como multiconjunto).
          for (const source of ['ideam', 'simulation'] as const) {
            const expected = readings
              .filter((r) => r.source === source && r.timestamp >= from && r.timestamp <= now)
              .map((r) => ({ timestamp: r.timestamp, levelCm: r.levelCm }))
              .sort(cmp);
            const actual = [...h[source].readings].sort(cmp);
            expect(actual).toEqual(expected);
          }

          // La unión de ambas listas es el subconjunto de la entrada dentro de la ventana.
          const inWindow = readings.filter((r) => r.timestamp >= from && r.timestamp <= now);
          expect(h.ideam.readings.length + h.simulation.readings.length).toBe(inWindow.length);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('con entrada vacía devuelve ambas listas vacías', () => {
    const h = buildReadingHistory(STATION, [], HISTORY_WINDOW_MS);
    expect(h.ideam.readings).toEqual([]);
    expect(h.simulation.readings).toEqual([]);
  });
});
