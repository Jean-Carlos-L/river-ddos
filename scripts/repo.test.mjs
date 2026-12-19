// Prueba del repositorio: higiene de secretos, nombre anterior, README y runbook.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;
const read = (p) => readFileSync(`${root}${p}`, 'utf8');

// Archivos versionados (git ls-files) más los nuevos no ignorados.
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
  cwd: root,
  encoding: 'utf8',
})
  .split('\0')
  .filter((f) => f && existsSync(`${root}${f}`))
  .filter((f) => !/\.(png|jpe?g|gif|ico|webp|woff2?|map)$/i.test(f) && f !== 'package-lock.json');
const text = (f) => {
  const buf = readFileSync(`${root}${f}`);
  return buf.includes(0) ? null : buf.toString('utf8');
};

describe('Requisito 15.6: sin secretos ni identificadores de chat', () => {
  const SECRET_PATTERNS = [
    /\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/, // token de bot de Telegram
    /\bAKIA[0-9A-Z]{16}\b/, // clave de acceso AWS
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /chat_?id["']?\s*[:=]\s*["']?-?\d{6,}/i, // chat id numérico real
  ];
  it('ningún archivo versionado coincide con patrones de secretos', () => {
    // Valores de ejemplo conocidos (documentación y pruebas); no son identificadores reales.
    const PLACEHOLDER = /^-?(123456789|987654321|1234567890|100200300)$/;
    const hits = files.flatMap((f) => {
      const t = text(f);
      if (t === null) return [];
      const found = SECRET_PATTERNS.some((re) => {
        const m = new RegExp(re.source, `${re.flags}g`);
        return [...t.matchAll(m)].some((x) => !PLACEHOLDER.test(x[0].match(/-?\d+$/)?.[0] ?? ''));
      });
      return found ? [f] : [];
    });
    expect(hits).toEqual([]);
  });
  it('no se versionan archivos .env', () => {
    expect(files.filter((f) => /(^|\/)\.env/.test(f))).toEqual([]);
  });
});

describe('Requisito 15.8: sin el nombre anterior', () => {
  // Se arma por partes para que esta prueba no se detecte a sí misma.
  const OLD = new RegExp(['R[íi]o', 'Vig[íi]a'].join('\\s?'), 'i');
  // Historial permitido: guía de migración y specs que documentan el cambio.
  const allowed = (f) => f === 'docs/despliegue-renombrado.md' || f.startsWith('.kiro/specs/');
  it('solo aparece en la guía de migración y en los specs', () => {
    const hits = files.filter((f) => !allowed(f)).filter((f) => {
      const t = text(f);
      return t !== null && OLD.test(t);
    });
    expect(hits).toEqual([]);
  });
});

describe('Requisito 15.7: README lista los comandos de package.json', () => {
  const scripts = Object.keys(JSON.parse(read('package.json')).scripts);
  const readme = read('README.md');
  it.each(scripts)('menciona `npm run %s` (o `npm test`)', (name) => {
    const cmd = name === 'test' ? 'npm test' : `npm run ${name}`;
    expect(readme).toContain(cmd);
  });
});

describe('Requisito 16.1: encabezados de docs/operacion.md', () => {
  const doc = read('docs/operacion.md');
  const headings = doc.split('\n').filter((l) => /^#{1,6}\s/.test(l)).map((l) => l.replace(/^#+\s*/, '').trim());
  it.each([
    'Puesta en marcha',
    'Interruptor de simulación',
    'Atención de alarmas y reenvío de DLQ',
    'Reversión del despliegue y restauración del panel',
    'Rotación del token y del secreto',
    'Costos y apagado del scheduler de ingesta',
    'Limitaciones del producto',
  ])('incluye el encabezado "%s"', (h) => {
    expect(headings).toContain(h);
  });
});
