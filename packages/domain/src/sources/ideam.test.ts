import { describe, expect, it } from 'vitest';
import { parseIdeamRow, type IdeamRow } from './ideam';

const NOW = Date.parse('2025-03-10T12:00:00Z');

function row(overrides: Partial<IdeamRow> = {}): IdeamRow {
  return {
    codigoestacion: '2611700158',
    codigosensor: '0230',
    fechaobservacion: '2025-03-10T10:00:00.000',
    valorobservado: '12.34',
    unidadmedida: 'm',
    ...overrides,
  };
}

describe('parseIdeamRow', () => {
  it('normaliza una fila válida a Reading con source ideam', () => {
    expect(parseIdeamRow(row(), NOW)).toEqual({
      stationId: '2611700158',
      sensorId: '0230',
      timestamp: Date.parse('2025-03-10T10:00:00Z'),
      levelCm: 1234,
      source: 'ideam',
    });
  });

  it('acepta fechas con zona explícita y fecha igual a now', () => {
    const r = parseIdeamRow(row({ fechaobservacion: '2025-03-10T12:00:00Z' }), NOW);
    expect(r?.timestamp).toBe(NOW);
    const r2 = parseIdeamRow(row({ fechaobservacion: '2025-03-10T07:00:00-05:00' }), NOW);
    expect(r2?.timestamp).toBe(NOW);
  });

  it.each(['0', '-1.5', '0.0', '', 'abc', 'NaN', 'Infinity', '1,5'])(
    'rechaza valorobservado inválido o ≤ 0: %j',
    (valorobservado) => {
      expect(parseIdeamRow(row({ valorobservado }), NOW)).toBeNull();
    },
  );

  it.each(['', 'no-es-fecha', '2025-13-45T10:00:00', '2025-03-10', '10/03/2025'])(
    'rechaza fecha inválida: %j',
    (fechaobservacion) => {
      expect(parseIdeamRow(row({ fechaobservacion }), NOW)).toBeNull();
    },
  );

  it('rechaza fecha posterior a now', () => {
    expect(
      parseIdeamRow(row({ fechaobservacion: '2025-03-10T12:00:00.001Z' }), NOW),
    ).toBeNull();
    expect(parseIdeamRow(row({ fechaobservacion: '2026-01-01T00:00:00' }), NOW)).toBeNull();
  });

  it('rechaza codigoestacion desconocido', () => {
    expect(parseIdeamRow(row({ codigoestacion: '0000000000' }), NOW)).toBeNull();
  });

  it('convierte metros a cm redondeando al entero más cercano', () => {
    expect(parseIdeamRow(row({ valorobservado: '0.004' }), NOW)?.levelCm).toBe(0);
    expect(parseIdeamRow(row({ valorobservado: '0.006' }), NOW)?.levelCm).toBe(1);
    expect(parseIdeamRow(row({ valorobservado: '2.345' }), NOW)?.levelCm).toBe(235);
    expect(parseIdeamRow(row({ valorobservado: '7' }), NOW)?.levelCm).toBe(700);
  });
});
