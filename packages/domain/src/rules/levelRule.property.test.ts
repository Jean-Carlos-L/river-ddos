import fc from 'fast-check';
import { describe, it } from 'vitest';
import type { StationThresholds } from '../types';
import { SEVERITY } from './combineStates';
import { applyLevelRule } from './levelRule';

describe('applyLevelRule (propiedades)', () => {
  /**
   * Property 4: la regla de nivel es monótona.
   * **Validates: Requirements 4.1, 4.4**
   */
  it('Property 4: un nivel mayor nunca produce un estado de menor severidad', () => {
    const thresholdsArb: fc.Arbitrary<StationThresholds> = fc
      .record({
        vigilanciaCm: fc.integer({ min: 100, max: 500 }),
        alertaCm: fc.integer({ min: 501, max: 900 }),
        riseLimitCm: fc.integer({ min: 1, max: 200 }),
      })
      .filter((t) => t.vigilanciaCm < t.alertaCm)
      .map((t) => ({ stationId: 'TEST', ...t }));

    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1000 }),
        fc.integer({ min: 0, max: 1000 }),
        thresholdsArb,
        (a, b, thresholds) => {
          const low = Math.min(a, b);
          const high = Math.max(a, b);
          return (
            SEVERITY[applyLevelRule(high, thresholds)] >=
            SEVERITY[applyLevelRule(low, thresholds)]
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
