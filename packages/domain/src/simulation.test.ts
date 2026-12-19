import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseSimulationRequest, simulationLevelRange } from './simulation';
import { STATIONS } from './stations';

const NOW = 1_800_000_000_000;
const st = STATIONS[0]!;

describe('parseSimulationRequest', () => {
  it('construye una lectura simulada válida con la hora recibida', () => {
    const r = parseSimulationRequest({ stationId: st.stationId, levelCm: 150 }, NOW);
    expect(r).toEqual({
      ok: true,
      reading: { stationId: st.stationId, sensorId: st.sensorId, timestamp: NOW, levelCm: 150, source: 'simulation' },
    });
  });

  it('ignora source y timestamp enviados por el cliente', () => {
    const r = parseSimulationRequest({ stationId: st.stationId, levelCm: 10, source: 'ideam', timestamp: 5 }, NOW);
    expect(r.ok && r.reading.source).toBe('simulation');
    expect(r.ok && r.reading.timestamp).toBe(NOW);
  });

  it('acepta los límites del rango y rechaza fuera de él', () => {
    const { max } = simulationLevelRange(st.stationId)!;
    expect(max).toBe(st.thresholds.alertaCm * 2);
    expect(parseSimulationRequest({ stationId: st.stationId, levelCm: 0 }, NOW).ok).toBe(true);
    expect(parseSimulationRequest({ stationId: st.stationId, levelCm: max }, NOW).ok).toBe(true);
    for (const levelCm of [-1, max + 1]) {
      const r = parseSimulationRequest({ stationId: st.stationId, levelCm }, NOW);
      expect(!r.ok && r.error.code).toBe('level_out_of_range');
    }
  });

  it.each([
    [null, 'invalid_body'],
    ['texto', 'invalid_body'],
    [[], 'invalid_body'],
    [{ levelCm: 10 }, 'missing_station'],
    [{ stationId: 123, levelCm: 10 }, 'missing_station'],
    [{ stationId: 'nope', levelCm: 10 }, 'unknown_station'],
    [{ stationId: st.stationId }, 'invalid_level'],
    [{ stationId: st.stationId, levelCm: '10' }, 'invalid_level'],
    [{ stationId: st.stationId, levelCm: NaN }, 'invalid_level'],
    [{ stationId: st.stationId, levelCm: Infinity }, 'invalid_level'],
  ])('rechaza %j con %s y mensaje en español', (body, code) => {
    const r = parseSimulationRequest(body, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe(code);
      expect(r.error.message.length).toBeGreaterThan(0);
    }
  });

  /**
   * Propiedad: cualquier cuerpo produce error o una lectura con source 'simulation'.
   * **Validates: Requirements 1.2, 1.3**
   */
  it('nunca devuelve una lectura con source distinto de simulation', () => {
    fc.assert(
      fc.property(fc.anything(), fc.string(), fc.double(), (extra, source, levelCm) => {
        const body = { ...(typeof extra === 'object' && extra ? extra : {}), stationId: st.stationId, levelCm, source };
        const r = parseSimulationRequest(body, NOW);
        if (r.ok) {
          expect(r.reading.source).toBe('simulation');
          expect(r.reading.timestamp).toBe(NOW);
        }
      }),
      { numRuns: 100 },
    );
  });
});
