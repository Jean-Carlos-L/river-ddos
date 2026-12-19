import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { evaluateStationsResponse } from './smoke-test.mjs';

const ids = fc.uniqueArray(fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/), { minLength: 1, maxLength: 8 });
const asEntry = (id, asObject) => (asObject ? { stationId: id } : id);

describe('evaluateStationsResponse (propiedades)', () => {
  // Feature: project-completion, Property 7: Verificación de la lista de estaciones
  it('Property 7: pasa si y solo si el estado es 200 y están todos los stationId del catálogo', () => {
    // **Validates: Requirements 12.2**
    fc.assert(
      fc.property(
        ids,
        fc.infiniteStream(fc.boolean()),
        fc.oneof(fc.constant(200), fc.integer({ min: 100, max: 599 })),
        fc.boolean(),
        fc.array(fc.stringMatching(/^X[A-Za-z0-9]{1,6}$/), { maxLength: 3 }),
        (catalog, flags, status, wrapped, extras) => {
          const it = flags[Symbol.iterator]();
          const kept = catalog.filter(() => it.next().value);
          const list = [...kept, ...extras].map((id) => asEntry(id, it.next().value));
          const body = wrapped ? { stations: list } : list;
          const result = evaluateStationsResponse(status, body, catalog);
          const expected = status === 200 && catalog.every((id) => kept.includes(id));
          expect(result.ok).toBe(expected);
        },
      ),
      { numRuns: 200 },
    );
  });
});
