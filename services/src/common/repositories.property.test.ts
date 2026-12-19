import fc from 'fast-check';
import { describe, it } from 'vitest';
import { buildStateKey } from './repositories.js';

describe('repositories - propiedades', () => {
  /**
   * Property 11: La clave DynamoDB de simulación es disjunta de la real.
   * **Validates: Requirements 9.2, 9.6**
   */
  it('Property 11: buildStateKey separa ideam y simulation para cualquier stationId', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), (stationId) => {
        const real = buildStateKey(stationId, 'ideam');
        const sim = buildStateKey(stationId, 'simulation');
        return (
          real.sk !== sim.sk &&
          `${real.pk}|${real.sk}` !== `${sim.pk}|${sim.sk}`
        );
      }),
      { numRuns: 100 },
    );
  });
});
