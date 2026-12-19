#!/usr/bin/env node
/**
 * Captura respuestas reales del dataset `bdmn-sqnh` (IDEAM, datos.gov.co) para todas las
 * estaciones del catálogo y las guarda en `fixtures/` para la contingencia sin red.
 *
 * - Conserva las filas tal como las devuelve Socrata (nombres de columna originales).
 * - Registra la fecha de captura en `fixtures/ideam-bdmn-sqnh.meta.json`.
 * - No escribe nada si alguna estación no devuelve filas (no deja fixtures a medias).
 *
 * Uso: node scripts/capture-fixtures.mjs [--limit=500]
 *
 * Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos
 * en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.
 */
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { STATIONS } from '../packages/domain/src/stations.ts';

const DATASET_URL = 'https://www.datos.gov.co/resource/bdmn-sqnh.json';
const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/', import.meta.url));
const DATA_FILE = 'ideam-bdmn-sqnh.json';
const META_FILE = 'ideam-bdmn-sqnh.meta.json';
const TIMEOUT_MS = 30_000;

const limitArg = process.argv.find((a) => a.startsWith('--limit='));
const limit = limitArg ? Number(limitArg.split('=')[1]) : 500;
if (!Number.isInteger(limit) || limit < 1 || limit > 5000) {
  console.error('--limit debe ser un entero entre 1 y 5000');
  process.exit(1);
}

const quote = (v) => `'${v.replace(/'/g, "''")}'`;

async function fetchStation(station) {
  const params = new URLSearchParams({
    $where: `codigoestacion=${quote(station.stationId)} AND codigosensor=${quote(station.sensorId)}`,
    $order: 'fechaobservacion DESC',
    $limit: String(limit),
  });
  const res = await fetch(`${DATASET_URL}?${params}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} para la estación ${station.stationId}`);
  const rows = await res.json();
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`Sin filas para la estación ${station.stationId}`);
  }
  return rows.reverse(); // ascendente por fecha
}

async function main() {
  const capturedAt = new Date().toISOString();
  const rows = [];
  const perStation = {};
  for (const station of STATIONS) {
    const stationRows = await fetchStation(station);
    perStation[station.stationId] = {
      rows: stationRows.length,
      firstObservation: stationRows[0].fechaobservacion,
      lastObservation: stationRows[stationRows.length - 1].fechaobservacion,
    };
    rows.push(...stationRows);
  }

  const meta = {
    capturedAt,
    source: 'IDEAM, dataset bdmn-sqnh en datos.gov.co',
    license: 'CC BY-SA 4.0',
    note: 'Datos crudos, no validados. Columnas originales del IDEAM, sin transformar.',
    script: 'scripts/capture-fixtures.mjs',
    limitPerStation: limit,
    stations: perStation,
  };

  await mkdir(FIXTURES_DIR, { recursive: true });
  // Escritura vía archivo temporal para no dejar un fixture truncado si algo falla.
  const dataTmp = `${FIXTURES_DIR}${DATA_FILE}.tmp`;
  await writeFile(dataTmp, `${JSON.stringify(rows, null, 2)}\n`);
  await writeFile(`${FIXTURES_DIR}${META_FILE}`, `${JSON.stringify(meta, null, 2)}\n`);
  await rename(dataTmp, `${FIXTURES_DIR}${DATA_FILE}`);

  console.log(`Capturadas ${rows.length} filas (${capturedAt}):`);
  for (const [id, s] of Object.entries(perStation)) {
    console.log(`  ${id}: ${s.rows} filas, ${s.firstObservation} → ${s.lastObservation}`);
  }
}

main().catch((err) => {
  console.error(`Error al capturar fixtures: ${err.message}`);
  process.exit(1);
});
