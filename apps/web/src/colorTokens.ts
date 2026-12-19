/**
 * Tokens de color de la interfaz. Deben coincidir con las variables CSS de `styles.css`
 * (`:root`). La prueba de contraste (tarea 5.9) verifica cada par texto/fondo (Req. 6.3).
 */
export const COLOR_TOKENS = {
  texto: '#111827',
  textoSecundario: '#374151',
  fondo: '#ffffff',
  fondoSuave: '#f3f4f6',
  enlace: '#0b5cad',
  borde: '#6b7280',
  foco: '#1d4ed8',
  simulacionFondo: '#92400e',
  simulacionTexto: '#ffffff',
  simulacionCelda: '#fef3c7',
  simulacionCeldaTexto: '#111827',
  normalFondo: '#166534',
  normalTexto: '#ffffff',
  vigilanciaFondo: '#fde047',
  vigilanciaTexto: '#111827',
  alertaFondo: '#b91c1c',
  alertaTexto: '#ffffff',
  neutralFondo: '#4b5563',
  neutralTexto: '#ffffff',
  errorFondo: '#fef2f2',
  errorTexto: '#7f1d1d',
  botonFondo: '#0b5cad',
  botonTexto: '#ffffff',
  graficaVigilancia: '#8a6100',
  graficaAlerta: '#b00020',
  graficaIdeam: '#0b5cad',
  graficaSimulacion: '#6a1b9a',
} as const;

/** Pares [texto, fondo] que se muestran juntos y requieren contraste >= 4.5:1. */
export const COLOR_PAIRS: ReadonlyArray<readonly [keyof typeof COLOR_TOKENS, keyof typeof COLOR_TOKENS]> = [
  ['texto', 'fondo'],
  ['textoSecundario', 'fondo'],
  ['textoSecundario', 'fondoSuave'],
  ['enlace', 'fondo'],
  ['simulacionTexto', 'simulacionFondo'],
  ['simulacionCeldaTexto', 'simulacionCelda'],
  ['normalTexto', 'normalFondo'],
  ['vigilanciaTexto', 'vigilanciaFondo'],
  ['alertaTexto', 'alertaFondo'],
  ['neutralTexto', 'neutralFondo'],
  ['errorTexto', 'errorFondo'],
  ['botonTexto', 'botonFondo'],
  ['graficaVigilancia', 'fondo'],
  ['graficaAlerta', 'fondo'],
  ['graficaIdeam', 'fondo'],
  ['graficaSimulacion', 'fondo'],
];
