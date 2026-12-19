import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { toMarkerViews, NO_DATA_LABEL, type MarkerStation } from './markers';

const realArb = fc.option(
  fc.record({
    state: fc.constantFrom('normal', 'vigilancia', 'alerta' as const),
    dataFreshness: fc.constantFrom('fresh', 'stale', 'unavailable' as const),
  }),
  { nil: null },
);

const stationArb: fc.Arbitrary<MarkerStation> = fc.record({
  stationId: fc.string({ minLength: 1 }),
  name: fc.string({ minLength: 1 }),
  municipio: fc.string({ minLength: 1 }),
  latitude: fc.double({ min: -90, max: 90, noNaN: true }),
  longitude: fc.double({ min: -180, max: 180, noNaN: true }),
  real: realArb,
});

describe('toMarkerViews (Property 2)', () => {
  /**
   * Property 2: Marcadores fieles al catálogo y al estado
   * **Validates: Requirements 2.1, 2.2, 2.3, 2.5, 2.8**
   */
  it('produce un marcador por estación, en sus coordenadas, con etiqueta y tono según el estado ideam', () => {
    fc.assert(
      fc.property(fc.array(stationArb, { maxLength: 20 }), (stations) => {
        const views = toMarkerViews(stations);
        expect(views).toHaveLength(stations.length);
        views.forEach((v, i) => {
          const s = stations[i]!;
          expect(v.stationId).toBe(s.stationId);
          expect(v.latitude).toBe(s.latitude);
          expect(v.longitude).toBe(s.longitude);
          expect(v.label.trim().length).toBeGreaterThan(0);
          if (s.real === null || s.real.dataFreshness === 'unavailable') {
            expect(v.tone).toBe('neutral');
            expect(v.label).toBe(NO_DATA_LABEL);
          } else {
            expect(v.tone).toBe(s.real.state);
          }
        });
      }),
      { numRuns: 100 },
    );
  });

  it('el tono depende solo del estado ideam, no de los demás campos', () => {
    fc.assert(
      fc.property(stationArb, stationArb, (a, b) => {
        const [va] = toMarkerViews([a]);
        const [vb] = toMarkerViews([{ ...b, real: a.real }]);
        expect(vb!.tone).toBe(va!.tone);
        expect(vb!.label).toBe(va!.label);
      }),
      { numRuns: 100 },
    );
  });
});
