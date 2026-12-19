import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { normalizeIdeamRows } from '../../../packages/domain/src/sources/ideam.js';
import { STATIONS } from '../../../packages/domain/src/stations.js';
import { FIXTURE_FILE, loadFixtureRows } from './fixtures.js';

const META_FILE = FIXTURE_FILE.replace('.json', '.meta.json');
const COLUMNS = [
  'codigoestacion',
  'codigosensor',
  'fechaobservacion',
  'valorobservado',
  'unidadmedida',
];

async function readMeta(): Promise<{ capturedAt: string }> {
  const url = new URL(`../../../fixtures/${META_FILE}`, import.meta.url);
  return JSON.parse(await readFile(fileURLToPath(url), 'utf8')) as { capturedAt: string };
}

describe('fixtures reales del IDEAM (bdmn-sqnh)', () => {
  it('registra la fecha de captura en formato ISO-8601', async () => {
    const { capturedAt } = await readMeta();
    expect(Number.isNaN(Date.parse(capturedAt))).toBe(false);
  });

  it('conserva los nombres de columna originales del IDEAM', async () => {
    const rows = (await loadFixtureRows()) as Record<string, unknown>[];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      for (const column of COLUMNS) expect(row).toHaveProperty(column);
    }
  });

  it('incluye filas de todas las estaciones del catálogo y el adaptador las acepta', async () => {
    const rows = await loadFixtureRows();
    const { capturedAt } = await readMeta();
    const { readings, rejected } = normalizeIdeamRows(rows, Date.parse(capturedAt));
    expect(rejected).toEqual([]);
    for (const station of STATIONS) {
      expect(readings.some((r) => r.stationId === station.stationId)).toBe(true);
    }
    expect(readings.every((r) => r.source === 'ideam')).toBe(true);
  });
});
