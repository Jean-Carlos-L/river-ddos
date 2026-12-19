import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveRecipientMunicipios, STATIONS } from './stations';

const municipio = fc.constantFrom('Riofrío', 'Tuluá', 'Bugalagrande', 'Andalucía', 'San Pedro');

describe('resolveRecipientMunicipios (propiedades)', () => {
  /**
   * Property: el resultado no tiene duplicados, incluye el municipio de la estación
   * y todos los de notifyMunicipios, y no agrega otros.
   * **Validates: Requirements 3.1, 3.4**
   */
  it('deduplica e incluye municipio de la estación y notifyMunicipios', () => {
    fc.assert(
      fc.property(municipio, fc.array(municipio, { maxLength: 10 }), (m, notify) => {
        const result = resolveRecipientMunicipios({ municipio: m, notifyMunicipios: notify });
        expect(new Set(result).size).toBe(result.length);
        expect(result).toContain(m);
        for (const n of notify) expect(result).toContain(n);
        for (const r of result) expect([m, ...notify]).toContain(r);
      }),
    );
  });

  it('es idempotente respecto al orden de duplicados y no muta la entrada', () => {
    fc.assert(
      fc.property(municipio, fc.array(municipio, { maxLength: 10 }), (m, notify) => {
        const copy = [...notify];
        const a = resolveRecipientMunicipios({ municipio: m, notifyMunicipios: notify });
        const b = resolveRecipientMunicipios({ municipio: m, notifyMunicipios: notify });
        expect(a).toEqual(b);
        expect(notify).toEqual(copy);
      }),
    );
  });

  it('funciona con las estaciones del catálogo', () => {
    for (const s of STATIONS) {
      const r = resolveRecipientMunicipios(s);
      expect(r[0]).toBe(s.municipio);
      expect(new Set(r).size).toBe(r.length);
    }
  });
});
