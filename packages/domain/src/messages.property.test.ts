import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { formatAlertMessage } from './messages';
import type { AlertState, DataSource } from './types';

// Property 9: el formateador incluye todos los campos requeridos
// **Validates: Requirements 7.2, 7.3, 9.4**

// Nombres de municipio sensatos: 1 a 3 palabras de letras minúsculas (con tildes y ñ).
const palabra = fc.stringMatching(/^[a-záéíóúñ]{3,12}$/);
const municipioArb = fc
  .array(palabra, { minLength: 1, maxLength: 3 })
  .map((p) => p.join(' '));

describe('Property 9: formatAlertMessage incluye los campos requeridos', () => {
  it('incluye municipio, estado, nivel en cm y advertencia de no oficial', () => {
    fc.assert(
      fc.property(
        municipioArb,
        fc.constantFrom<AlertState>('normal', 'vigilancia', 'alerta'),
        fc.integer({ min: 0, max: 2000 }),
        fc.constantFrom<DataSource>('ideam', 'simulation'),
        (municipio, estado, nivelCm, source) => {
          const msg = formatAlertMessage({
            municipio,
            estacion: 'Río Frío',
            municipioEstacion: 'Riofrío',
            estadoNuevo: estado,
            nivelCm,
            source,
          });
          expect(msg).toContain(municipio);
          expect(msg.toLowerCase()).toContain(estado);
          expect(msg).toContain(`${nivelCm} cm`);
          expect(msg.toLowerCase()).toContain('no oficial');
          expect(msg).toContain('Estación Río Frío, en el río Cauca (Riofrío)');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('incluye el prefijo SIMULACIÓN solo cuando source es simulation', () => {
    fc.assert(
      fc.property(
        municipioArb,
        fc.constantFrom<AlertState>('normal', 'vigilancia', 'alerta'),
        fc.integer({ min: 0, max: 2000 }),
        fc.constantFrom<DataSource>('ideam', 'simulation'),
        (municipio, estado, nivelCm, source) => {
          const msg = formatAlertMessage({
            municipio,
            estacion: 'Río Frío',
            municipioEstacion: 'Riofrío',
            estadoNuevo: estado,
            nivelCm,
            source,
          });
          if (source === 'simulation') {
            expect(msg.startsWith('SIMULACIÓN')).toBe(true);
          } else {
            expect(msg).not.toContain('SIMULACIÓN');
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
