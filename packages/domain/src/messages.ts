/**
 * Mensajes de alerta para residentes. Dominio puro, sin I/O.
 */
import type { AlertState, DataSource } from './types';

const ETIQUETA_ESTADO: Record<AlertState, string> = {
  normal: 'Normal',
  vigilancia: 'Vigilancia',
  alerta: 'Alerta',
};

const ORIENTACION: Record<AlertState, string> = {
  normal: 'El nivel del río Cauca volvió a valores habituales.',
  vigilancia: 'El nivel del río Cauca viene subiendo. Esté atento a la situación.',
  alerta: 'El nivel del río Cauca está alto. Tome precauciones.',
};

export function formatAlertMessage(params: {
  municipio: string;
  /** Nombre de la estación (catálogo), por ejemplo "Río Frío". */
  estacion: string;
  /** Municipio donde está la estación; puede diferir de `municipio` del suscriptor. */
  municipioEstacion: string;
  estadoNuevo: AlertState;
  nivelCm: number;
  source: DataSource;
}): string {
  const { municipio, estacion, municipioEstacion, estadoNuevo, nivelCm, source } = params;
  const prefijo = source === 'simulation' ? 'SIMULACIÓN: ' : '';

  return [
    `${prefijo}${municipio}: estado ${ETIQUETA_ESTADO[estadoNuevo]}`,
    `Estación ${estacion}, en el río Cauca (${municipioEstacion}).`,
    `${ORIENTACION[estadoNuevo]} Último nivel registrado: ${nivelCm} cm.`,
    'Los datos tienen hasta 24 horas de retraso y los umbrales son de referencia, no oficial. ' +
      'Esto no reemplaza los avisos del IDEAM ni de gestión del riesgo.',
  ].join('\n');
}
