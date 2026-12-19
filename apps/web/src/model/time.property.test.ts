import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { formatColombiaTime } from './time';

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

// Epoch en ms entre 2000-01-01 y 2100-01-01 (años de cuatro dígitos).
const tsArb = fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2100, 0, 1) - 1 });

describe('formatColombiaTime (Property 4)', () => {
  /**
   * Property 4: Hora local de Colombia
   * **Validates: Requirements 3.9**
   */
  it('coincide con los campos de reloj UTC de t − 5 h (UTC−5)', () => {
    fc.assert(
      fc.property(tsArb, (t) => {
        const local = new Date(t - 5 * 3600_000);
        const expected = `${pad(local.getUTCDate())}/${pad(local.getUTCMonth() + 1)}/${pad(
          local.getUTCFullYear(),
          4,
        )} ${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`;
        expect(formatColombiaTime(t)).toBe(expected);
        expect(formatColombiaTime(new Date(t))).toBe(expected);
        expect(formatColombiaTime(new Date(t).toISOString())).toBe(expected);
      }),
      { numRuns: 200 },
    );
  });
});
