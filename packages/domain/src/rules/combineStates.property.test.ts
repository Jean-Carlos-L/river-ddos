import fc from 'fast-check';
import { describe, it } from 'vitest';
import type { AlertState } from '../types';
import { SEVERITY, combineStates } from './combineStates';

const alertState = fc.constantFrom<AlertState>('normal', 'vigilancia', 'alerta');

describe('Property 6: combineStates devuelve el estado de mayor severidad', () => {
  /** **Validates: Requirements 4.3** */
  it('combineStates(a, b) tiene la severidad máxima entre a y b y es uno de ellos', () => {
    fc.assert(
      fc.property(alertState, alertState, (a, b) => {
        const result = combineStates(a, b);
        const max = Math.max(SEVERITY[a], SEVERITY[b]);
        return SEVERITY[result] === max && (result === a || result === b);
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 4.3** */
  it('es conmutativa en severidad', () => {
    fc.assert(
      fc.property(alertState, alertState, (a, b) => {
        return SEVERITY[combineStates(a, b)] === SEVERITY[combineStates(b, a)];
      }),
      { numRuns: 200 },
    );
  });
});
