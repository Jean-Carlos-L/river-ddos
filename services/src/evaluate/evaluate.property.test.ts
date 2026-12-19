import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { STATIONS } from '../../../packages/domain/src/stations.js';
import type { AlertState, DataSource, Reading } from '../../../packages/domain/src/types.js';
import type { StationRecord } from '../common/repositories.js';
import {
  evaluateMessage,
  type EvaluateDeps,
  type StateChangedDetail,
} from './handler.js';

const STATES: readonly AlertState[] = ['normal', 'vigilancia', 'alerta'];
const NOW = 1_700_000_000_000;

/** Nivel que, con una sola lectura (sin tendencia), produce `state` con la regla de nivel. */
function levelFor(
  state: AlertState,
  t: { vigilanciaCm: number; alertaCm: number },
  offset: number,
): number {
  if (state === 'alerta') return t.alertaCm + 1 + offset;
  if (state === 'vigilancia') return t.vigilanciaCm + 1; // > vigilancia y <= alerta
  return t.vigilanciaCm - offset; // <= vigilancia
}

function makeDeps(prev: StationRecord | null) {
  const published: StateChangedDetail[] = [];
  const written: StationRecord[] = [];
  const deps: EvaluateDeps = {
    putReadings: async () => {},
    getStationState: async () => prev,
    putStationState: async (record) => {
      written.push(record);
    },
    putStateChangeWithOutbox: async ({ record }) => {
      written.push(record);
      return true;
    },
    listPendingOutbox: async () => [],
    markOutboxPublished: async () => true,
    publishStateChanged: async (detail) => {
      published.push(detail);
    },
    now: () => NOW,
    newEventId: () => 'evt-1',
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  };
  return { deps, published, written };
}

describe('evaluate - propiedades', () => {
  /**
   * Property 7: Se publica un evento si y solo si el estado cambia.
   * **Validates: Requirements 4.6, 4.7**
   */
  it('Property 7: publica evento sii prevState ≠ newState', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...STATIONS),
        fc.constantFrom(...STATES),
        fc.constantFrom(...STATES),
        fc.constantFrom<DataSource>('ideam', 'simulation'),
        fc.integer({ min: 0, max: 50 }),
        async (station, prevState, newState, source, offset) => {
          const t = station.thresholds;
          const prev: StationRecord = {
            stationId: station.stationId,
            source,
            state: prevState,
            levelCm: levelFor(prevState, t, 0),
            lastTimestamp: NOW - 2 * 3_600_000,
            dataFreshness: 'fresh',
            municipio: station.municipio,
            updatedAt: NOW - 2 * 3_600_000,
          };
          const reading: Reading = {
            stationId: station.stationId,
            sensorId: station.sensorId,
            timestamp: NOW - 3_600_000,
            levelCm: levelFor(newState, t, offset),
            source,
          };
          const { deps, published, written } = makeDeps(prev);
          const outcome = await evaluateMessage(
            { stationId: station.stationId, readings: [reading], source, ingestedAt: NOW },
            deps,
          );
          expect(written[0]?.state).toBe(newState);
          if (prevState === newState) {
            expect(published).toHaveLength(0);
            expect(outcome).toBe('unchanged');
          } else {
            expect(published).toHaveLength(1);
            expect(outcome).toBe('changed');
            expect(published[0]).toMatchObject({
              estadoAnterior: prevState,
              estadoNuevo: newState,
              stationId: station.stationId,
              dataSource: source,
            });
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Property 7 (sin estado previo): se parte de 'normal'.
   * **Validates: Requirements 4.6, 4.7**
   */
  it('Property 7: sin estado previo se parte de normal (solo notifica si el nuevo estado no es normal)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...STATIONS),
        fc.constantFrom(...STATES),
        fc.constantFrom<DataSource>('ideam', 'simulation'),
        fc.integer({ min: 0, max: 50 }),
        async (station, newState, source, offset) => {
          const reading: Reading = {
            stationId: station.stationId,
            sensorId: station.sensorId,
            timestamp: NOW - 3_600_000,
            levelCm: levelFor(newState, station.thresholds, offset),
            source,
          };
          const { deps, published } = makeDeps(null);
          await evaluateMessage(
            { stationId: station.stationId, readings: [reading], source, ingestedAt: NOW },
            deps,
          );
          if (newState === 'normal') {
            expect(published).toHaveLength(0);
          } else {
            expect(published).toHaveLength(1);
            expect(published[0]?.estadoAnterior).toBe('normal');
            expect(published[0]?.estadoNuevo).toBe(newState);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
