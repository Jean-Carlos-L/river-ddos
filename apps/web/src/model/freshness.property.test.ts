import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { freshnessNotice, displayState } from './freshness';

const freshnessArb = fc.constantFrom('fresh', 'stale', 'unavailable' as const);
const stateArb = fc.constantFrom('normal', 'vigilancia', 'alerta' as const);

describe('freshness (Property 5)', () => {
  /**
   * Property 5: Frescura visible y estado vigente
   * **Validates: Requirements 4.2, 4.3**
   */
  it('el aviso es no vacío si y solo si la frescura no es fresh', () => {
    fc.assert(
      fc.property(freshnessArb, (freshness) => {
        const notice = freshnessNotice(freshness);
        expect(notice.trim().length > 0).toBe(freshness !== 'fresh');
      }),
      { numRuns: 100 },
    );
  });

  it('con frescura unavailable nunca muestra vigilancia ni alerta; en otro caso conserva el estado', () => {
    fc.assert(
      fc.property(stateArb, freshnessArb, (state, dataFreshness) => {
        const shown = displayState({ state, dataFreshness });
        if (dataFreshness === 'unavailable') {
          expect(shown).not.toBe('vigilancia');
          expect(shown).not.toBe('alerta');
        } else {
          expect(shown).toBe(state);
        }
      }),
      { numRuns: 100 },
    );
  });
});
