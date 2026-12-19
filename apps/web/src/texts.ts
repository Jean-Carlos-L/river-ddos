// Textos canónicos del steering product.md. No reformular.
export const POSICIONAMIENTO =
  'Monitoreo de tendencia del río Cauca con datos abiertos oficiales. Construimos el sistema completo de alertas y lo demostramos con simulación, listo para conectarse a fuentes de mayor frecuencia.';

export const ATRIBUCION =
  'Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.';

export const AVISOS = [
  'No es tiempo real: los datos abiertos del IDEAM llegan con hasta ~24 h de retraso.',
  'Los umbrales son de referencia del prototipo (percentiles históricos). No son oficiales ni están aprobados por una autoridad competente.',
  'Este panel no reemplaza los avisos oficiales del IDEAM ni de las entidades de gestión del riesgo.',
  'No cubre el río Tuluá: no existe una estación abierta del IDEAM en ese río.',
] as const;

export const ESTADOS = {
  cargando: 'Cargando…',
  cargandoEstaciones: 'Cargando estaciones…',
  cargandoHistorial: 'Cargando historial de lecturas…',
  errorEstaciones: 'No pudimos cargar las estaciones. Revisa tu conexión e inténtalo de nuevo.',
  errorHistorial: 'No pudimos cargar el historial de lecturas. Inténtalo de nuevo.',
  reintentar: 'Reintentar',
} as const;

export const ESTACIONES =
  'Las estaciones monitoreadas (Riofrío y Bugalagrande) están sobre el río Cauca. "Río Frío" es solo el nombre de la estación del IDEAM.';
