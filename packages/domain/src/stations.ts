/**
 * Catálogo de estaciones monitoreadas. Fuente de verdad de IDs, coordenadas y municipios.
 * Dominio puro: sin imports de AWS ni I/O.
 *
 * Estaciones sobre el río Cauca en el Centro del Valle (Riofrío y Bugalagrande).
 * No existe estación abierta del IDEAM en el río Tuluá.
 * La estación del IDEAM "RIO FRIO" (2611700158) está sobre el río Cauca (confirmado por el equipo);
 * "Río Frío" es solo el nombre de la estación, no el de otro río.
 *
 * ── Origen de los datos ─────────────────────────────────────────────
 * IDs, sensor, nombre y coordenadas se verificaron contra el dataset de niveles del IDEAM
 * en datos.gov.co (consulta Socrata, sensor `0230` "NIVEL INSTANTANEO").
 * Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos
 * en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.
 *
 * ── UMBRALES: REFERENCIA, NO OFICIALES ──────────────────────────────
 * `vigilanciaCm`, `alertaCm` y `riseLimitCm` son valores de referencia del prototipo.
 * No están aprobados por el IDEAM, la CVC ni ninguna autoridad de gestión del riesgo,
 * y no reemplazan los avisos oficiales. No presentarlos como oficiales en mensajes ni UI.
 *
 * Valores calculados con `scripts/compute-thresholds.mjs` (P90 y P97 del nivel, P95 de la
 * subida en 24 h) sobre el último tramo continuo del histórico `bdmn-sqnh`. Método, periodo,
 * fecha y lecturas usadas por estación: `docs/umbrales.md`. Para recalcular, ejecutar el script
 * y copiar los valores aquí.
 */
import type { StationThresholds } from './types';

/** Nombre de municipio tal como aparece en el catálogo. */
export type Municipio = string;

export interface Station {
  /** Código de estación del IDEAM (verificado contra el dataset abierto). */
  stationId: string;
  /** Código del sensor de nivel instantáneo (verificado contra el dataset abierto). */
  sensorId: string;
  name: string;
  /** Municipio donde está la estación. */
  municipio: string;
  /** Municipios cuyos suscriptores reciben alertas de esta estación. */
  notifyMunicipios: readonly string[];
  latitude: number;
  longitude: number;
  /** Posición aguas abajo: el Cauca corre al norte, menor latitud = aguas arriba (1). */
  order: number;
  /** Umbrales de referencia, no oficiales (ver nota del archivo). */
  thresholds: StationThresholds;
}

export const STATIONS: readonly Station[] = [
  {
    stationId: '2611700158',
    sensorId: '0230',
    name: 'Río Frío',
    municipio: 'Riofrío',
    // PROVISIONAL: asignación de municipios por revisar con el equipo.
    notifyMunicipios: ['Riofrío', 'Tuluá'],
    latitude: 4.152194444,
    longitude: -76.290080556,
    order: 1,
    thresholds: {
      stationId: '2611700158',
      // De referencia y no oficial. Calculado (ver docs/umbrales.md): 3599 lecturas,
      // 2026-06-22 a 2026-12-18; cobertura < 1 año, revisar al acumular más datos.
      vigilanciaCm: 209,
      alertaCm: 220,
      riseLimitCm: 10,
    },
  },
  {
    stationId: '2636700098',
    sensorId: '0230',
    name: 'Hacienda La Graciosa',
    municipio: 'Bugalagrande',
    // PROVISIONAL: asignación de municipios por revisar con el equipo.
    notifyMunicipios: ['Bugalagrande', 'Andalucía', 'San Pedro'],
    latitude: 4.2398,
    longitude: -76.049247222,
    order: 2,
    thresholds: {
      stationId: '2636700098',
      // De referencia y no oficial. Calculado (ver docs/umbrales.md): 11378 lecturas,
      // 2025-07-20 a 2026-12-18.
      vigilanciaCm: 49,
      alertaCm: 54,
      riseLimitCm: 6,
    },
  },
];

/** IDs de estaciones del catálogo, para filtrar registros (Req 2.3). */
export const KNOWN_STATION_IDS: readonly string[] = STATIONS.map((s) => s.stationId);

export function getStation(stationId: string): Station | undefined {
  return STATIONS.find((s) => s.stationId === stationId);
}

export function isKnownStation(stationId: string): boolean {
  return getStation(stationId) !== undefined;
}

export function getThresholds(stationId: string): StationThresholds | undefined {
  return getStation(stationId)?.thresholds;
}

/**
 * Municipios cuyos suscriptores reciben alertas de la estación: el municipio de la
 * estación más `notifyMunicipios`, sin duplicados y conservando el orden de primera aparición.
 */
export function resolveRecipientMunicipios(
  station: Pick<Station, 'municipio' | 'notifyMunicipios'>,
): Municipio[] {
  return [...new Set<Municipio>([station.municipio, ...station.notifyMunicipios])];
}
