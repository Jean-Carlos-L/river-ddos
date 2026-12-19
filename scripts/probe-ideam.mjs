#!/usr/bin/env node
/**
 * Explora el dataset `bdmn-sqnh` (IDEAM, datos.gov.co) y muestra una tabla de estaciones
 * con sensor de nivel: código de estación, código de sensor, nombre, municipio, latitud,
 * longitud, última observación y si ya están en el catálogo (`STATIONS`).
 * Sirve para encontrar los datos de una estación nueva (skill `agregar-estacion`).
 * Solo lee; no escribe archivos.
 *
 * Uso: node scripts/probe-ideam.mjs [--departamento="Valle Del Cauca"] [--zona=Cauca]
 *                                   [--sensor=0230] [--municipio=Riofrío]
 *
 * Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos
 * en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.
 */
import { STATIONS } from '../packages/domain/src/stations.ts';

const DATASET_URL = 'https://www.datos.gov.co/resource/bdmn-sqnh.json';
const TIMEOUT_MS = 30_000;

function readArg(name, fallback) {
  const prefix = `--${name}=`;
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : fallback;
}

const quote = (v) => `'${String(v).replace(/'/g, "''")}'`;

/** Construye la consulta SoQL: una fila por estación y sensor. */
function buildProbeQuery({ departamento, zona, sensor, municipio }) {
  const conditions = [`codigosensor=${quote(sensor)}`];
  if (departamento) conditions.push(`departamento=${quote(departamento)}`);
  if (zona) conditions.push(`zonahidrografica=${quote(zona)}`);
  if (municipio) conditions.push(`municipio=${quote(municipio)}`);
  return new URLSearchParams({
    $select:
      'codigoestacion,codigosensor,nombreestacion,municipio,latitud,longitud,max(fechaobservacion) as ultima',
    $where: conditions.join(' AND '),
    $group: 'codigoestacion,codigosensor,nombreestacion,municipio,latitud,longitud',
    $order: 'latitud ASC',
    $limit: '200',
  });
}

function toTable(rows) {
  const known = new Set(STATIONS.map((s) => `${s.stationId}:${s.sensorId}`));
  return rows.map((r) => ({
    codigoestacion: r.codigoestacion,
    codigosensor: r.codigosensor,
    nombre: String(r.nombreestacion ?? '').replace(/\s+/g, ' ').trim(),
    municipio: r.municipio ?? '',
    latitud: r.latitud ?? '',
    longitud: r.longitud ?? '',
    ultima: r.ultima ?? '',
    enCatalogo: known.has(`${r.codigoestacion}:${r.codigosensor}`) ? 'sí' : 'no',
  }));
}

async function main() {
  const options = {
    departamento: readArg('departamento', 'Valle Del Cauca'),
    zona: readArg('zona', 'Cauca'),
    sensor: readArg('sensor', '0230'),
    municipio: readArg('municipio', ''),
  };
  const res = await fetch(`${DATASET_URL}?${buildProbeQuery(options)}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} al consultar bdmn-sqnh`);
  const rows = await res.json();
  if (!Array.isArray(rows) || rows.length === 0) {
    console.log('Sin estaciones para ese filtro.');
    return;
  }
  console.log(
    `Dataset bdmn-sqnh. Filtro: departamento="${options.departamento}", zona="${options.zona}", sensor=${options.sensor}` +
      (options.municipio ? `, municipio="${options.municipio}"` : ''),
  );
  console.table(toTable(rows));
  console.log(
    'Menor latitud = aguas arriba (el Cauca corre al norte). Datos crudos, no validados; ' +
      'con hasta ~24 h de retraso.',
  );
  console.log(
    'IDEAM, datos abiertos en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.',
  );
}

main().catch((err) => {
  console.error(`Error al consultar el IDEAM: ${err.message}`);
  process.exit(1);
});
