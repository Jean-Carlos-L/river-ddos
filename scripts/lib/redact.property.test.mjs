import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { redact } from './redact.mjs';

const alnum = fc.stringMatching(/^[A-Za-z0-9:_-]{4,24}$/);
const secrets = fc.array(alnum, { minLength: 1, maxLength: 5 });

describe('redact (propiedades)', () => {
  // Feature: project-completion, Property 8: Ocultación de secretos
  it('Property 8: el resultado no contiene ningún secreto', () => {
    // **Validates: Requirements 12.9, 13.5**
    fc.assert(
      fc.property(fc.string(), secrets, fc.nat(4), (noise, list, pos) => {
        const embedded = list.reduce(
          (acc, s, i) => (i % 2 === 0 ? `${acc} ${s} ` : `${s}${acc}`),
          noise.slice(0, pos) + noise,
        );
        const out = redact(embedded, list);
        for (const s of list) expect(out.includes(s)).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  it('Property 8: un texto sin secretos queda intacto', () => {
    // **Validates: Requirements 12.9, 13.5**
    // Texto sobre un alfabeto disjunto del de los secretos.
    const clean = fc.stringMatching(/^[ .,;!?*#]{0,60}$/);
    fc.assert(
      fc.property(clean, secrets, (text, list) => {
        expect(redact(text, list)).toBe(text);
      }),
      { numRuns: 200 },
    );
  });
});
