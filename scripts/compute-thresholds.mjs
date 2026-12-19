#!/usr/bin/env node
/**
 * Calcula umbrales de referencia (no oficiales) desde el histórico del dataset `bdmn-sqnh`
 * (IDEAM, datos.gov.co) para cada estación del catálogo.
 *
 *   vigilanciaCm = P90 del nivel
 *   alertaCm     = P97 del nivel
 *   riseLimitCm  = P95 de la subida en 24 h (último menos más antiguo de la ventana,
 *                  igual que `applyTrendRule`; se exige cobertura ≥ 2 h)
 *
 * Calidad de datos (el histórico crudo no es homogéneo):
 *  - Las filas antiguas (2019–2021) vienen rotuladas "mt" pero están en cm (p. ej. 120 "mt").
 *    Tras la conversión del adaptador quedan > 20 m y se descartan (MAX_PLAUSIBLE_CM).
 *  - Hay saltos de nivel entre periodos separados por huecos largos (cambio de sensor o de
 *    referencia). Se usa solo el último tramo continuo (huecos ≤ MAX_GAP_DAYS) para no
 *    mezclar regímenes distintos.
 *  - Se marca "provisional" si el tramo tiene < MIN_DAYS de cobertura Y < MIN_READINGS lecturas.
 *
 * Normalización de filas y nombres de columna: `packages/domain/src/sources/ideam.ts`.
 * Salida: `docs/umbrales.json` y `docs/umbrales.md`. Pasar los valores a `stations.ts` a mano.
 *
 * Uso: npx tsx scripts/compute-thresholds.mjs
 *
 * Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos
 * en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { STATIONS } from '../packages/domain/src/stations.ts';
import { buildIdeamQuery, normalizeIdeamRows } from '../packages/domain/src/sources/ideam.ts';

const DATASET_URL = 'https://www.datos.gov.co/resource/bdmn-sqnh.json';
const DOCS_DIR = fileURLToPath(new URL('../docs/', import.meta.url));
const PAGE = 5000;
const TIMEOUT_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_PLAUSIBLE_CM = 2000;
const MAX_GAP_DAYS = 30;
const MIN_DAYS = 365;
const MIN_READINGS = 1000;
const MIN_TREND_COVERAGE_MS = 2 * HOUR_MS;
const P_VIGILANCIA = 90;
const P_ALERTA = 97;
const P_RISE = 95;

/** Percentil por rango más cercano (entero, sin interpolar). */
export function percentile(sorted, p) {
  if (sorted.length === 0) throw new Error('Serie vacía');
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

/** Subidas en 24 h: para cada lectura, nivel actual menos el más antiguo de [t-24h, t]. */
export function computeRises(readings) {
  const rises = [];
  let start = 0;
  for (let i = 0; i < readings.length; i++) {
    while (readings[start].timestamp < readings[i].timestamp - DAY_MS) start++;
    if (readings[i].timestamp - readings[start].timestamp < MIN_TREND_COVERAGE_MS) continue;
    rises.push(readings[i].levelCm - readings[start].levelCm);
  }
  return rises;
}

/** Último tramo cuyos huecos consecutivos no superan `maxGapDays`. */
export function lastContinuousSegment(readings, maxGapDays = MAX_GAP_DAYS) {
  let from = 0;
  for (let i = 1; i < readings.length; i++) {
    if (readings[i].timestamp - readings[i - 1].timestamp > maxGapDays * DAY_MS) from = i;
  }
  return readings.slice(from);
}

async function fetchRows(station, nowMs) {
  const rows = [];
  for (let offset = 0; ; offset += PAGE) {
    const params = new URLSearchParams({ ...buildIdeamQuery([station], 0), $offset: String(offset) });
    const res = await fetch(`${DATASET_URL}?${params}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status} para la estación ${station.stationId}`);
    const page = await res.json();
    if (!Array.isArray(page)) throw new Error(`Respuesta inesperada para ${station.stationId}`);
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  const { readings } = normalizeIdeamRows(rows, nowMs);
  return { rawCount: rows.length, readings: readings.filter((r) => r.stationId === station.stationId) };
}

function computeStation(station, all, rawCount) {
  const plausible = all.filter((r) => r.levelCm <= MAX_PLAUSIBLE_CM);
  const segment = lastContinuousSegment(plausible);
  const note = [];
  if (segment.length === 0) {
    return {
      stationId: station.stationId,
      name: station.name,
      provisional: true,
      note: ['Sin lecturas utilizables; se conservan los umbrales actuales.'],
      rawRows: rawCount,
      validReadings: all.length,
      plausibleReadings: 0,
      usedReadings: 0,
      thresholds: null,
    };
  }
  const levels = segment.map((r) => r.levelCm).sort((a, b) => a - b);
  const rises = computeRises(segment).sort((a, b) => a - b);
  const vigilanciaCm = percentile(levels, P_VIGILANCIA);
  let alertaCm = percentile(levels, P_ALERTA);
  if (alertaCm <= vigilanciaCm) {
    alertaCm = vigilanciaCm + 1;
    note.push('P97 igual a P90 tras redondeo; alertaCm = vigilanciaCm + 1.');
  }
  let riseLimitCm = rises.length > 0 ? percentile(rises, P_RISE) : 1;
  if (riseLimitCm < 1) {
    riseLimitCm = 1;
    note.push('P95 de subida < 1 cm; se usa 1 cm como mínimo.');
  }
  const first = segment[0].timestamp;
  const last = segment[segment.length - 1].timestamp;
  const coverageDays = Math.round(((last - first) / DAY_MS) * 10) / 10;
  const provisional = coverageDays < MIN_DAYS && segment.length < MIN_READINGS;
  if (coverageDays < MIN_DAYS) note.push(`Cobertura de ${coverageDays} días (< ${MIN_DAYS}): no incluye un ciclo anual completo; revisar al acumular más datos.`);
  const discarded = all.length - plausible.length;
  if (discarded > 0) note.push(`${discarded} lecturas > ${MAX_PLAUSIBLE_CM} cm descartadas (unidad inconsistente).`);
  const outOfSegment = plausible.length - segment.length;
  if (outOfSegment > 0) note.push(`${outOfSegment} lecturas de tramos anteriores excluidas (huecos > ${MAX_GAP_DAYS} días).`);
  return {
    stationId: station.stationId,
    name: station.name,
    provisional,
    note,
    rawRows: rawCount,
    validReadings: all.length,
    plausibleReadings: plausible.length,
    usedReadings: segment.length,
    periodStart: new Date(first).toISOString(),
    periodEnd: new Date(last).toISOString(),
    coverageDays,
    levelMinCm: levels[0],
    levelMaxCm: levels[levels.length - 1],
    riseSamples: rises.length,
    thresholds: { vigilanciaCm, alertaCm, riseLimitCm },
  };
}

function renderMarkdown(result) {
  const lines = [
    '# Umbrales de referencia',
    '',
    '> Generado por `scripts/compute-thresholds.mjs`. No editar a mano.',
    '',
    '**Los umbrales son de referencia del prototipo, calculados con datos históricos del IDEAM. No son oficiales, no están aprobados por ninguna autoridad y no reemplazan los avisos oficiales del IDEAM ni de gestión del riesgo.**',
    '',
    `Fecha de cálculo: ${result.computedAt}`,
    '',
    '## Método',
    '',
    `- \`vigilanciaCm\` = P${P_VIGILANCIA} del nivel; \`alertaCm\` = P${P_ALERTA} del nivel; \`riseLimitCm\` = P${P_RISE} de la subida en 24 h (último menos más antiguo de la ventana, con cobertura ≥ 2 h, igual que la regla de tendencia). Percentil por rango más cercano.`,
    `- Se descartan lecturas con nivel > ${MAX_PLAUSIBLE_CM} cm: las filas antiguas del IDEAM (2019–2021) están en cm aunque la unidad dice "mt".`,
    `- Se usa solo el último tramo continuo (huecos ≤ ${MAX_GAP_DAYS} días): el histórico tiene saltos de nivel entre periodos separados por huecos largos, y mezclarlos distorsiona los percentiles.`,
    `- "Umbral provisional" si el tramo cubre menos de ${MIN_DAYS} días y tiene menos de ${MIN_READINGS} lecturas.`,
    '',
    '## Resultados',
    '',
    '| Estación | Periodo usado | Días | Lecturas usadas | Vigilancia (cm) | Alerta (cm) | Subida 24 h (cm) | Estado |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const s of result.stations) {
    if (!s.thresholds) {
      lines.push(`| ${s.name} (${s.stationId}) | — | — | 0 | — | — | — | provisional |`);
      continue;
    }
    const t = s.thresholds;
    lines.push(
      `| ${s.name} (${s.stationId}) | ${s.periodStart.slice(0, 10)} a ${s.periodEnd.slice(0, 10)} | ${s.coverageDays} | ${s.usedReadings} | ${t.vigilanciaCm} | ${t.alertaCm} | ${t.riseLimitCm} | ${s.provisional ? 'umbral provisional' : 'calculado'} |`,
    );
  }
  lines.push('', '## Detalle por estación', '');
  for (const s of result.stations) {
    lines.push(`### ${s.name} (${s.stationId})`, '');
    lines.push(`- Filas descargadas: ${s.rawRows}; lecturas válidas tras el adaptador: ${s.validReadings}; plausibles: ${s.plausibleReadings}; usadas: ${s.usedReadings}.`);
    if (s.thresholds) {
      lines.push(`- Rango de nivel usado: ${s.levelMinCm} a ${s.levelMaxCm} cm; ventanas de subida evaluadas: ${s.riseSamples}.`);
    }
    for (const n of s.note) lines.push(`- ${n}`);
    lines.push('');
  }
  lines.push(
    '## Advertencias',
    '',
    '- Datos crudos no validados: el IDEAM puede corregirlos o cambiar de referencia, y los percentiles cambiarían.',
    '- Al calcular sobre un solo tramo reciente, los umbrales describen ese periodo y no una serie climática larga.',
    '',
    '## Atribución',
    '',
    'Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.',
    '',
  );
  return lines.join('\n');
}

async function main() {
  const nowMs = Date.now();
  const stations = [];
  for (const station of STATIONS) {
    const { rawCount, readings } = await fetchRows(station, nowMs);
    stations.push(computeStation(station, readings, rawCount));
  }
  const result = {
    computedAt: new Date(nowMs).toISOString(),
    dataset: 'bdmn-sqnh',
    params: { P_VIGILANCIA, P_ALERTA, P_RISE, MAX_PLAUSIBLE_CM, MAX_GAP_DAYS, MIN_DAYS, MIN_READINGS },
    stations,
  };
  await mkdir(DOCS_DIR, { recursive: true });
  await writeFile(`${DOCS_DIR}umbrales.json`, `${JSON.stringify(result, null, 2)}\n`);
  await writeFile(`${DOCS_DIR}umbrales.md`, renderMarkdown(result));
  for (const s of stations) {
    console.log(`${s.stationId} ${s.name}: ${JSON.stringify(s.thresholds)} provisional=${s.provisional}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`Error al calcular umbrales: ${err.message}`);
    process.exit(1);
  });
}
