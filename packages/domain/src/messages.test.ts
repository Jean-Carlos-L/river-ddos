import { describe, expect, it } from 'vitest';
import { formatAlertMessage } from './messages';
import type { AlertState } from './types';

const estados: AlertState[] = ['normal', 'vigilancia', 'alerta'];

describe('formatAlertMessage', () => {
  it.each(estados)('incluye municipio, estado y nivel en cm para %s', (estado) => {
    const msg = formatAlertMessage({
      municipio: 'Bugalagrande',
      estacion: 'Hacienda La Graciosa',
      municipioEstacion: 'Bugalagrande',
      estadoNuevo: estado,
      nivelCm: 342,
      source: 'ideam',
    });
    expect(msg).toContain('Bugalagrande');
    expect(msg).toContain(`estado ${estado.charAt(0).toUpperCase()}${estado.slice(1)}`);
    expect(msg).toContain('342 cm');
  });

  it('genera textos distintos para cada estado', () => {
    const textos = estados.map((estadoNuevo) =>
      formatAlertMessage({ municipio: 'Riofrío', estacion: 'Río Frío', municipioEstacion: 'Riofrío', estadoNuevo, nivelCm: 100, source: 'ideam' }),
    );
    expect(new Set(textos).size).toBe(estados.length);
  });

  it('no lleva prefijo SIMULACIÓN con datos reales', () => {
    const msg = formatAlertMessage({
      municipio: 'Riofrío',
      estacion: 'Río Frío',
      municipioEstacion: 'Riofrío',
      estadoNuevo: 'alerta',
      nivelCm: 500,
      source: 'ideam',
    });
    expect(msg).not.toContain('SIMULACIÓN');
  });

  it('lleva prefijo SIMULACIÓN al inicio con datos simulados', () => {
    const msg = formatAlertMessage({
      municipio: 'Riofrío',
      estacion: 'Río Frío',
      municipioEstacion: 'Riofrío',
      estadoNuevo: 'alerta',
      nivelCm: 500,
      source: 'simulation',
    });
    expect(msg.startsWith('SIMULACIÓN')).toBe(true);
    expect(msg).toContain('Riofrío');
    expect(msg).toContain('500 cm');
  });

  it('advierte que los umbrales no son oficiales', () => {
    const msg = formatAlertMessage({
      municipio: 'Tuluá',
      estacion: 'Río Frío',
      municipioEstacion: 'Riofrío',
      estadoNuevo: 'vigilancia',
      nivelCm: 250,
      source: 'ideam',
    });
    expect(msg).toContain('no oficial');
  });

  it('indica nombre de la estación y su ubicación en el río Cauca', () => {
    const msg = formatAlertMessage({
      municipio: 'Tuluá',
      estacion: 'Río Frío',
      municipioEstacion: 'Riofrío',
      estadoNuevo: 'alerta',
      nivelCm: 230,
      source: 'ideam',
    });
    expect(msg).toContain('Estación Río Frío, en el río Cauca (Riofrío)');
    expect(msg).not.toMatch(/el río Frío/i);
  });
});
