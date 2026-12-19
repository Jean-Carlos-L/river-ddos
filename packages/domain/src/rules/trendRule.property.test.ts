import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Reading, StationThresholds } from '../types';
import { applyTrendRule } from './trendRule';

const HOUR_MS = 60 * 60 * 1000;
const MIN_MS = 60 * 1000;

interface Scenario {
  readings: Reading[];
  thresholds: StationThresholds;
  now: number;
}

/**
 * Serie dentro de la ventana de 24 h que cubre ≥ 2 h, con
 * (nivel más reciente − nivel más antiguo) > riseLimitCm.
 * Las lecturas intermedias tienen niveles arbitrarios y orden aleatorio.
 */
const scenarioArb: fc.Arbitrary<Scenario> = fc
  .record({
    now: fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2035, 0, 1) }),
    riseLimitCm: fc.integer({ min: 0, max: 200 }),
    extraRise: fc.integer({ min: 1, max: 500 }),
    oldestLevel: fc.integer({ min: 0, max: 1000 }),
    // minutos desde `now` hasta la lectura más antigua: [120, 1440]
    oldestAgoMin: fc.integer({ min: 120, max: 24 * 60 }),
    latestAgoMin: fc.integer({ min: 0, max: 24 * 60 - 120 }),
  })
  .filter((p) => p.oldestAgoMin - p.latestAgoMin >= 120)
  .chain((p) =>
    fc
      .array(
        fc.record({
          // estrictamente entre la más antigua y la más reciente
          ago: fc.integer({ min: p.latestAgoMin + 1, max: p.oldestAgoMin - 1 }),
          levelCm: fc.integer({ min: -500, max: 3000 }),
        }),
        { maxLength: 20 },
      )
      .chain((mid) => {
        const make = (agoMin: number, levelCm: number): Reading => ({
          stationId: 'TEST',
          sensorId: 'S1',
          timestamp: p.now - agoMin * MIN_MS,
          levelCm,
          source: 'ideam',
        });
        const readings = [
          make(p.oldestAgoMin, p.oldestLevel),
          make(p.latestAgoMin, p.oldestLevel + p.riseLimitCm + p.extraRise),
          ...mid.map((m) => make(m.ago, m.levelCm)),
        ];
        return fc.shuffledSubarray(readings, { minLength: readings.length }).map((shuffled) => ({
          readings: shuffled,
          thresholds: {
            stationId: 'TEST',
            vigilanciaCm: 300,
            alertaCm: 400,
            riseLimitCm: p.riseLimitCm,
          },
          now: p.now,
        }));
      }),
  );

describe('applyTrendRule — propiedades', () => {
  it('Property 5: nunca devuelve normal ni null cuando la subida supera riseLimitCm y la serie cubre ≥ 2 h', () => {
    // **Validates: Requirements 4.2**
    fc.assert(
      fc.property(scenarioArb, ({ readings, thresholds, now }) => {
        const result = applyTrendRule(readings, thresholds, now);
        expect(result).not.toBe('normal');
        expect(result).not.toBeNull();
        expect(['vigilancia', 'alerta']).toContain(result);
      }),
      { numRuns: 200 },
    );
  });
});

void HOUR_MS;
