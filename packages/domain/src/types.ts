/**
 * Tipos centrales del dominio. Sin imports: dominio puro, sin AWS ni I/O.
 */

/** Origen del dato. Todo dato simulado lleva 'simulation' y nunca se mezcla con datos reales. */
export type DataSource = 'ideam' | 'simulation';

export type AlertState = 'normal' | 'vigilancia' | 'alerta';

export type DataFreshness = 'fresh' | 'stale' | 'unavailable';

export interface Reading {
  stationId: string;
  sensorId: string;
  /** Unix ms, UTC */
  timestamp: number;
  /** Entero, en centímetros */
  levelCm: number;
  source: DataSource;
}

/**
 * Umbrales de referencia del prototipo (percentiles históricos).
 * No son oficiales ni están aprobados por autoridad competente.
 */
export interface StationThresholds {
  stationId: string;
  vigilanciaCm: number;
  alertaCm: number;
  /** Subida máxima en 24 h antes de pasar a vigilancia */
  riseLimitCm: number;
}

export interface EvaluationResult {
  stationId: string;
  state: AlertState;
  levelCm: number;
  /** Unix ms de la lectura evaluada */
  timestamp: number;
  source: DataSource;
  trendApplied: boolean;
}

export interface StationStateChangedEvent {
  source: 'river-ddos';
  'detail-type': 'StationStateChanged';
  detail: {
    /** UUID v4, generado en evaluate */
    eventId: string;
    stationId: string;
    municipio: string;
    estadoAnterior: AlertState;
    estadoNuevo: AlertState;
    nivelCm: number;
    /** Unix ms de la lectura */
    timestamp: number;
    dataSource: DataSource;
  };
}
