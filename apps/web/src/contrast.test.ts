import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COLOR_PAIRS, COLOR_TOKENS } from './colorTokens';

/** Req. 6.3: contraste >= 4.5:1 en cada par texto/fondo, y tokens iguales a las variables de styles.css. */
function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
const kebab = (k: string) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

describe('contraste de colores (Req. 6.3)', () => {
  it('calcula referencias conocidas', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrast('#777777', '#ffffff')).toBeLessThan(4.5);
  });

  it.each(COLOR_PAIRS.map(([fg, bg]) => [fg, bg] as const))('%s sobre %s es >= 4.5:1', (fg, bg) => {
    expect(contrast(COLOR_TOKENS[fg], COLOR_TOKENS[bg])).toBeGreaterThanOrEqual(4.5);
  });

  it('incluye los colores de gráfica y de marcadores en los pares', () => {
    const fgs = COLOR_PAIRS.map(([f]) => f);
    for (const k of ['graficaVigilancia', 'graficaAlerta', 'graficaIdeam', 'graficaSimulacion', 'normalTexto', 'neutralTexto'])
      expect(fgs).toContain(k);
  });

  it('los tokens coinciden con las variables de :root en styles.css', () => {
    const css = readFileSync(join(__dirname, 'styles.css'), 'utf8');
    const root = /:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    const vars = new Map([...root.matchAll(/--color-([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1]!, m[2]!.toLowerCase()]));
    for (const [k, v] of Object.entries(COLOR_TOKENS)) expect(vars.get(kebab(k)), k).toBe(v);
    expect(vars.size).toBe(Object.keys(COLOR_TOKENS).length);
  });
});
