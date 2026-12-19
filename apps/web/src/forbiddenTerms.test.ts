import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Req. 4.7: la interfaz no debe sugerir inmediatez ("en vivo", "tiempo real") sin negación cercana. */
const SRC = __dirname;
const FORBIDDEN = /en\s+vivo|tiempo\s+real/gi;
const NEGATION = /\b(no|nunca|ni|sin|tampoco|jam[aá]s)\b/i;
const WINDOW = 40;

/** Devuelve las apariciones prohibidas que no tienen una negación en los 40 caracteres previos. */
export function findViolations(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(FORBIDDEN)) {
    const start = m.index ?? 0;
    const before = text.slice(Math.max(0, start - WINDOW), start);
    if (!NEGATION.test(before)) out.push(text.slice(Math.max(0, start - WINDOW), start + m[0].length));
  }
  return out;
}

function uiFiles(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith('.d.ts'))
    .map((f) => join(SRC, f));
}

describe('términos prohibidos en la interfaz (Req. 4.7)', () => {
  it('detecta el término sin negación y acepta el negado', () => {
    expect(findViolations('Datos en vivo del río')).toHaveLength(1);
    expect(findViolations('Monitoreo en tiempo real')).toHaveLength(1);
    expect(findViolations('No es tiempo real: llegan con retraso')).toHaveLength(0);
    expect(findViolations('Datos sin actualización en vivo')).toHaveLength(0);
  });

  it('incluye los archivos de texto de la interfaz', () => {
    const names = uiFiles().map((f) => f.slice(SRC.length + 1));
    for (const n of ['texts.ts', 'Notices.tsx', 'States.tsx', 'App.tsx']) expect(names).toContain(n);
  });

  it('ningún archivo de la interfaz usa "en vivo" o "tiempo real" sin negación', () => {
    const bad = uiFiles().flatMap((f) => findViolations(readFileSync(f, 'utf8')).map((v) => `${f}: ${v}`));
    expect(bad).toEqual([]);
  });
});
