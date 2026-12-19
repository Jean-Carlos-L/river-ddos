import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { toChartSeries, toTableRows, type HistoryPoint, type ReadingHistory } from './chartData';

// Rangos de marca de tiempo disjuntos por fuente: un punto filtrado a la serie
// equivocada se detecta por su marca de tiempo.
const IDEAM_RANGE = { min: 0, max: 999_999 };
const SIM_RANGE = { min: 1_000_000, max: 1_999_999 };

const pointsArb = (range: { min: number; max: number }): fc.Arbitrary<HistoryPoint[]> =>
  fc.array(
    fc.record({
      timestamp: fc.integer(range),
      levelCm: fc.double({ min: 0, max: 2000, noNaN: true }),
    }),
    { maxLength: 30 },
  );

const historyArb: fc.Arbitrary<ReadingHistory> = fc.record({
  stationId: fc.string({ minLength: 1 }),
  from: fc.integer({ min: 0, max: 1_000 }),
  to: fc.integer({ min: 1_000, max: 2_000_000 }),
  ideam: fc.record({ source: fc.constant('ideam' as const), readings: pointsArb(IDEAM_RANGE) }),
  simulation: fc.record({
    source: fc.constant('simulation' as const),
    readings: pointsArb(SIM_RANGE),
  }),
});

const pairs = (ps: readonly HistoryPoint[]) => ps.map((p) => [p.timestamp, p.levelCm]);

describe('toChartSeries / toTableRows (Property 3)', () => {
  /**
   * Property 3: Series independientes y tabla equivalente
   * **Validates: Requirements 3.3, 3.8**
   */
  it('las series no mezclan fuentes y la tabla contiene exactamente los pares de las series', () => {
    fc.assert(
      fc.property(historyArb, fc.boolean(), (history, showSimulation) => {
        const series = toChartSeries(history, showSimulation);

        // Independencia de fuentes.
        expect(series.ideam.source).toBe('ideam');
        expect(pairs(series.ideam.points)).toEqual(pairs(history.ideam.readings));
        expect(series.ideam.points.every((p) => p.timestamp <= IDEAM_RANGE.max)).toBe(true);
        if (showSimulation) {
          expect(series.simulation?.source).toBe('simulation');
          expect(pairs(series.simulation?.points ?? [])).toEqual(pairs(history.simulation.readings));
          expect(series.simulation?.points.every((p) => p.timestamp >= SIM_RANGE.min)).toBe(true);
        } else {
          expect(series.simulation).toBeNull();
        }

        // Tabla equivalente a las series visibles.
        const rows = toTableRows(series);
        const expectedIdeam = history.ideam.readings.map((p) => ['ideam', p.timestamp, p.levelCm]);
        const expectedSim = showSimulation
          ? history.simulation.readings.map((p) => ['simulation', p.timestamp, p.levelCm])
          : [];
        expect(rows.map((r) => [r.source, r.timestamp, r.levelCm])).toEqual([
          ...expectedIdeam,
          ...expectedSim,
        ]);
      }),
      { numRuns: 100 },
    );
  });
});
