import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { KNOWN_STATION_IDS } from '../stations';
import { filterByKnownStations, parseIdeamRow, type IdeamRow } from './ideam';

const NOW = Date.parse('2025-03-10T12:00:00Z');

function buildRow(overrides: Partial<IdeamRow> = {}): IdeamRow {
  return {
    codigoestacion: '2611700158',
    codigosensor: '0230',
    fechaobservacion: '2025-03-10T10:00:00.000',
    valorobservado: '1',
    unidadmedida: 'm',
    ...overrides,
  };
}

describe('parseIdeamRow — propiedades', () => {
  // Property 1: Conversión metros → cm es correcta
  // **Validates: Requirements 1.2, 2.4**
  it('Property 1: levelCm = Math.round(m * 100) y es entero positivo para todo m > 0', () => {
    // Rango [0.01, 20] m: String(m) nunca usa notación exponencial (solo ocurre < 1e-6 o ≥ 1e21).
    fc.assert(
      fc.property(
        fc.double({ min: 0.01, max: 20, noNaN: true, noDefaultInfinity: true }),
        (m) => {
          const reading = parseIdeamRow(buildRow({ valorobservado: String(m) }), NOW);
          expect(reading).not.toBeNull();
          expect(reading!.levelCm).toBe(Math.round(m * 100));
          expect(Number.isInteger(reading!.levelCm)).toBe(true);
          expect(reading!.levelCm).toBeGreaterThan(0);
        },
      ),
      { numRuns: 200 },
    );
  });

  // Property 2: La normalización es determinista
  // **Validates: Requirements 1.5**
  it('Property 2: el mismo row y now producen Readings iguales (incluido null para filas inválidas)', () => {
    const rowArb = fc.record({
      codigoestacion: fc.oneof(fc.constant('2611700158'), fc.string()),
      codigosensor: fc.string(),
      fechaobservacion: fc.oneof(
        fc
          .integer({ min: Date.parse('2024-01-01T00:00:00Z'), max: Date.parse('2025-06-01T00:00:00Z') })
          .map((ms) => new Date(ms).toISOString()),
        fc.string(),
      ),
      valorobservado: fc.oneof(
        fc.double({ min: 0.01, max: 20, noNaN: true, noDefaultInfinity: true }).map(String),
        fc.string(),
      ),
      unidadmedida: fc.string(),
    });
    fc.assert(
      fc.property(rowArb, fc.integer({ min: 0, max: Date.parse('2026-01-01T00:00:00Z') }), (row, now) => {
        const r1 = parseIdeamRow(row, now);
        const r2 = parseIdeamRow({ ...row }, now);
        expect(r2).toEqual(r1);
      }),
      { numRuns: 200 },
    );
  });
});

describe('filterByKnownStations — propiedades', () => {
  // Property 3: El filtro conserva todos los registros de estaciones conocidas
  // **Validates: Requirements 2.3**
  it('Property 3: con solo estaciones conocidas devuelve la lista completa, sin descartar ninguna', () => {
    const readingArb = fc.record({
      stationId: fc.constantFrom(...KNOWN_STATION_IDS),
      sensorId: fc.string(),
      timestamp: fc.integer({ min: 0, max: Date.parse('2026-01-01T00:00:00Z') }),
      levelCm: fc.integer({ min: 1, max: 5000 }),
      source: fc.constant('ideam' as const),
    });
    fc.assert(
      fc.property(fc.array(readingArb, { maxLength: 50 }), (readings) => {
        const result = filterByKnownStations(readings);
        expect(result).toHaveLength(readings.length);
        expect(result).toEqual(readings);
      }),
      { numRuns: 200 },
    );
  });
});
