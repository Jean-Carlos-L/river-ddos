import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeFreshness, STALE_THRESHOLD_MS, UNAVAILABLE_THRESHOLD_MS } from './freshness';

describe('computeFreshness (propiedades)', () => {
  /**
   * Property 8: computeFreshness es monótona en el tiempo.
   * **Validates: Requirements 5.2, 5.5**
   */
  it('si con t1 es stale, con cualquier t2 > t1 es stale o unavailable', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2_000_000_000_000 }),
        // Antigüedad en t1: > 25 h y ≤ 48 h (estrictamente stale, no unavailable).
        fc.integer({ min: STALE_THRESHOLD_MS + 1, max: UNAVAILABLE_THRESHOLD_MS }),
        fc.integer({ min: 1, max: 1_000_000_000_000 }),
        (ts, ageAtT1, delta) => {
          const t1 = ts + ageAtT1;
          const t2 = t1 + delta;
          expect(computeFreshness(ts, t1)).toBe('stale');
          expect(['stale', 'unavailable']).toContain(computeFreshness(ts, t2));
        },
      ),
      { numRuns: 100 },
    );
  });
});
