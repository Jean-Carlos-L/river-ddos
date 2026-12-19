import { describe, expect, it, vi } from 'vitest';
import { STATIONS } from '../../../packages/domain/src/stations.js';
import type { DataSource, Reading } from '../../../packages/domain/src/types.js';
import type { OutboxRecord, StationRecord } from '../common/repositories.js';
import {
  evaluateMessage,
  isOutboxRelayEvent,
  runRelay,
  type EvaluateDeps,
  type EvaluationMessage,
  type StateChangedDetail,
} from './handler.js';

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
const station = STATIONS[0]!;
const t = station.thresholds;

function reading(over: Partial<Reading> = {}): Reading {
  return {
    stationId: station.stationId,
    sensorId: station.sensorId,
    timestamp: NOW - HOUR,
    levelCm: t.vigilanciaCm - 10, // normal
    source: 'ideam',
    ...over,
  };
}

function message(readings: Reading[], source: DataSource = 'ideam'): EvaluationMessage {
  return { stationId: station.stationId, readings, source, ingestedAt: NOW };
}

function prevRecord(over: Partial<StationRecord> = {}): StationRecord {
  return {
    stationId: station.stationId,
    source: 'ideam',
    state: 'normal',
    levelCm: t.vigilanciaCm - 10,
    lastTimestamp: NOW - 5 * HOUR,
    dataFreshness: 'fresh',
    municipio: station.municipio,
    updatedAt: NOW - 5 * HOUR,
    ...over,
  };
}

function setup(prev: StationRecord | null = null, now = NOW) {
  const published: StateChangedDetail[] = [];
  const written: StationRecord[] = [];
  const getStationState = vi.fn(async (_id: string, _source: DataSource) => prev);
  const putStationState = vi.fn(async (record: StationRecord, _prevTs?: number) => {
    written.push(record);
  });
  const putStateChangeWithOutbox = vi.fn(
    async (input: { record: StationRecord; prevState: unknown; event: StateChangedDetail }) => {
      written.push(input.record);
      return true;
    },
  );
  const pending: OutboxRecord[] = [];
  const listPendingOutbox = vi.fn(async (_o?: { stationId?: string }) => [...pending]);
  const markOutboxPublished = vi.fn(async (_id: string, _s: DataSource, _n: number) => true);
  const emitAge = vi.fn();
  const publishStateChanged = vi.fn(async (detail: StateChangedDetail) => {
    published.push(detail);
  });
  const warn = vi.fn();
  const order: string[] = [];
  const putReadings = vi.fn(async (_r: readonly Reading[], _n: number) => {
    order.push('putReadings');
  });
  getStationState.mockImplementation(async () => {
    order.push('getStationState');
    return prev;
  });
  const deps: EvaluateDeps = {
    putReadings,
    getStationState,
    putStationState,
    putStateChangeWithOutbox,
    listPendingOutbox,
    markOutboxPublished,
    publishStateChanged,
    emitOutboxOldestPendingAge: emitAge,
    now: () => now,
    newEventId: () => 'evt-1',
    logger: { info: () => {}, warn, error: () => {} },
  };
  return {
    deps,
    putReadings,
    order,
    published,
    written,
    pending,
    getStationState,
    putStationState,
    putStateChangeWithOutbox,
    listPendingOutbox,
    markOutboxPublished,
    emitAge,
    publishStateChanged,
    warn,
  };
}

describe('evaluateMessage', () => {
  it('publica evento cuando el estado cambia (Req 4.6)', async () => {
    const s = setup(prevRecord({ state: 'normal' }));
    const outcome = await evaluateMessage(
      message([reading({ levelCm: t.alertaCm + 5 })]),
      s.deps,
    );
    expect(outcome).toBe('changed');
    expect(s.published).toHaveLength(1);
    expect(s.published[0]).toMatchObject({
      eventId: 'evt-1',
      stationId: station.stationId,
      estadoAnterior: 'normal',
      estadoNuevo: 'alerta',
      dataSource: 'ideam',
    });
    expect(s.written[0]?.state).toBe('alerta');
  });

  it('no publica evento cuando el estado no cambia (Req 4.7)', async () => {
    const s = setup(prevRecord({ state: 'normal' }));
    const outcome = await evaluateMessage(message([reading()]), s.deps);
    expect(outcome).toBe('unchanged');
    expect(s.publishStateChanged).not.toHaveBeenCalled();
    expect(s.putStationState).toHaveBeenCalledTimes(1);
  });

  it('pasa el lastTimestamp previo a la escritura condicional (Req 3.2)', async () => {
    const prev = prevRecord();
    const s = setup(prev);
    await evaluateMessage(message([reading()]), s.deps);
    expect(s.putStationState.mock.calls[0]?.[1]).toBe(prev.lastTimestamp);
  });

  it('trata ConditionalCheckFailedException como éxito y no publica (Req 3.3)', async () => {
    const s = setup(prevRecord());
    s.putStateChangeWithOutbox.mockResolvedValueOnce(false);
    const outcome = await evaluateMessage(
      message([reading({ levelCm: t.alertaCm + 5 })]),
      s.deps,
    );
    expect(outcome).toBe('concurrent-duplicate');
    expect(s.publishStateChanged).not.toHaveBeenCalled();
  });

  it('propaga errores inesperados de escritura para que SQS reintente', async () => {
    const s = setup(prevRecord());
    s.putStationState.mockRejectedValueOnce(new Error('boom'));
    await expect(evaluateMessage(message([reading()]), s.deps)).rejects.toThrow('boom');
  });
  it('un cambio de estado usa la transacción con outbox y no putStationState (Req 4.1)', async () => {
    const s = setup(prevRecord({ state: 'normal' }));
    await evaluateMessage(message([reading({ levelCm: t.alertaCm + 5 })]), s.deps);
    expect(s.putStationState).not.toHaveBeenCalled();
    expect(s.putStateChangeWithOutbox.mock.calls[0]?.[0]).toMatchObject({
      prevState: 'normal',
      event: { eventId: 'evt-1' },
    });
  });
  it('tras la transacción publica con el mismo eventId y marca publicado (Req 4.2)', async () => {
    const s = setup(null);
    await evaluateMessage(message([reading({ levelCm: t.alertaCm + 5 })]), s.deps);
    expect(s.putStateChangeWithOutbox.mock.calls[0]?.[0].prevState).toBeNull();
    expect(s.published[0]?.eventId).toBe('evt-1');
    expect(s.markOutboxPublished).toHaveBeenCalledWith('evt-1', 'ideam', NOW);
  });
  it('si publicar falla no marca publicado, no lanza y queda pendiente (Req 4.3)', async () => {
    const s = setup(prevRecord());
    s.publishStateChanged.mockRejectedValueOnce(new Error('bus caído'));
    const outcome = await evaluateMessage(
      message([reading({ levelCm: t.alertaCm + 5 })]),
      s.deps,
    );
    expect(outcome).toBe('changed');
    expect(s.markOutboxPublished).not.toHaveBeenCalled();
    expect(s.warn).toHaveBeenCalled();
  });
  it('lectura duplicada: no crea outbox pero reintenta pendientes de la estación (Req 4.4)', async () => {
    const ts = NOW - 2 * HOUR;
    const s = setup(prevRecord({ lastTimestamp: ts }));
    const payload: StateChangedDetail = {
      eventId: 'evt-old',
      stationId: station.stationId,
      municipio: station.municipio,
      estadoAnterior: 'normal',
      estadoNuevo: 'alerta',
      nivelCm: t.alertaCm + 5,
      timestamp: ts,
      dataSource: 'ideam',
    };
    s.pending.push({
      eventId: 'evt-old',
      source: 'ideam',
      stationId: station.stationId,
      payload,
      createdAt: NOW - HOUR,
    });
    const outcome = await evaluateMessage(message([reading({ timestamp: ts })]), s.deps);
    expect(outcome).toBe('duplicate');
    expect(s.putStateChangeWithOutbox).not.toHaveBeenCalled();
    expect(s.listPendingOutbox).toHaveBeenCalledWith({ stationId: station.stationId });
    expect(s.published[0]?.eventId).toBe('evt-old');
    expect(s.markOutboxPublished).toHaveBeenCalledWith('evt-old', 'ideam', NOW);
  });
  describe('historial de lecturas (Req 1.1, 1.2)', () => {
    it('guarda las lecturas de la estación y fuente antes de evaluar', async () => {
      const s = setup(prevRecord());
      const mine = reading();
      const otherSource = reading({ source: 'simulation' });
      await evaluateMessage(message([mine, otherSource]), s.deps);
      expect(s.putReadings).toHaveBeenCalledTimes(1);
      expect(s.putReadings).toHaveBeenCalledWith([mine], NOW);
      expect(s.order.indexOf('putReadings')).toBeLessThan(s.order.indexOf('getStationState'));
    });
    it('guarda también cuando la lectura es duplicada', async () => {
      const ts = NOW - 2 * HOUR;
      const s = setup(prevRecord({ lastTimestamp: ts }));
      const outcome = await evaluateMessage(message([reading({ timestamp: ts })]), s.deps);
      expect(outcome).toBe('duplicate');
      expect(s.putReadings).toHaveBeenCalledTimes(1);
    });
    it('no guarda si la estación es desconocida o no hay lecturas utilizables', async () => {
      const s = setup();
      await evaluateMessage(
        { stationId: 'no-existe', readings: [reading({ stationId: 'no-existe' })], source: 'ideam', ingestedAt: NOW },
        s.deps,
      );
      await evaluateMessage(message([reading({ source: 'simulation' })]), s.deps);
      expect(s.putReadings).not.toHaveBeenCalled();
    });
    it('si guardar falla, propaga el error y no evalúa ni escribe estado', async () => {
      const s = setup(prevRecord());
      s.putReadings.mockRejectedValueOnce(new Error('dynamo caído'));
      await expect(evaluateMessage(message([reading()]), s.deps)).rejects.toThrow('dynamo caído');
      expect(s.getStationState).not.toHaveBeenCalled();
      expect(s.putStationState).not.toHaveBeenCalled();
      expect(s.publishStateChanged).not.toHaveBeenCalled();
    });
  });
  describe('modo relay (Req 4.5, 4.7)', () => {
    const pendingRec = (id: string, createdAt: number): OutboxRecord => ({
      eventId: id,
      source: 'ideam',
      stationId: station.stationId,
      createdAt,
      payload: {
        eventId: id,
        stationId: station.stationId,
        municipio: station.municipio,
        estadoAnterior: 'normal',
        estadoNuevo: 'alerta',
        nivelCm: t.alertaCm + 5,
        timestamp: createdAt,
        dataSource: 'ideam',
      },
    });
    it('reconoce el evento { mode: "relay" }', () => {
      expect(isOutboxRelayEvent({ mode: 'relay' })).toBe(true);
      expect(isOutboxRelayEvent({ Records: [] })).toBe(false);
      expect(isOutboxRelayEvent(null)).toBe(false);
    });
    it('republica todos los pendientes y reporta antigüedad 0', async () => {
      const s = setup();
      s.pending.push(pendingRec('a', NOW - HOUR), pendingRec('b', NOW - 2 * HOUR));
      const r = await runRelay(s.deps);
      expect(r).toEqual({ published: 2, failed: 0 });
      expect(s.published.map((e) => e.eventId)).toEqual(['a', 'b']);
      expect(s.emitAge).toHaveBeenCalledWith(0);
    });
    it('si la publicación falla, reporta la antigüedad del pendiente más viejo', async () => {
      const s = setup();
      s.pending.push(pendingRec('a', NOW - 3 * HOUR));
      s.publishStateChanged.mockRejectedValue(new Error('bus caído'));
      const r = await runRelay(s.deps);
      expect(r).toEqual({ published: 0, failed: 1 });
      expect(s.emitAge).toHaveBeenCalledWith(3 * HOUR);
    });
  });

  it('descarta stationId desconocido sin lanzar y sin tocar DynamoDB (Req 6.3)', async () => {
    const s = setup();
    const outcome = await evaluateMessage(
      { stationId: 'no-existe', readings: [reading({ stationId: 'no-existe' })], source: 'ideam', ingestedAt: NOW },
      s.deps,
    );
    expect(outcome).toBe('unknown-station');
    expect(s.warn).toHaveBeenCalled();
    expect(s.getStationState).not.toHaveBeenCalled();
    expect(s.putStationState).not.toHaveBeenCalled();
    expect(s.publishStateChanged).not.toHaveBeenCalled();
  });

  it('descarta mensaje duplicado cuyo timestamp ya fue procesado (Req 3.1)', async () => {
    const ts = NOW - 2 * HOUR;
    const s = setup(prevRecord({ lastTimestamp: ts }));
    const outcome = await evaluateMessage(
      message([reading({ timestamp: ts, levelCm: t.alertaCm + 5 })]),
      s.deps,
    );
    expect(outcome).toBe('duplicate');
    expect(s.putStationState).not.toHaveBeenCalled();
    expect(s.publishStateChanged).not.toHaveBeenCalled();
  });

  describe('frescura (Req 5.2)', () => {
    const cases: [string, number, string][] = [
      ['fresh a 1 h', 1 * HOUR, 'fresh'],
      ['fresh a 25 h exactos', 25 * HOUR, 'fresh'],
      ['stale a 25 h + 1 ms', 25 * HOUR + 1, 'stale'],
      ['stale a 48 h exactos', 48 * HOUR, 'stale'],
      ['unavailable a 48 h + 1 ms', 48 * HOUR + 1, 'unavailable'],
    ];
    it.each(cases)('%s', async (_name, age, expected) => {
      const s = setup(null);
      await evaluateMessage(message([reading({ timestamp: NOW - age })]), s.deps);
      expect(s.written[0]?.dataFreshness).toBe(expected);
    });

    it('usa el reloj inyectado para calcular la frescura', async () => {
      const r = reading({ timestamp: NOW - HOUR });
      const fresh = setup(null, NOW);
      const stale = setup(null, NOW + 30 * HOUR);
      await evaluateMessage(message([r]), fresh.deps);
      await evaluateMessage(message([r]), stale.deps);
      expect(fresh.written[0]?.dataFreshness).toBe('fresh');
      expect(stale.written[0]?.dataFreshness).toBe('stale');
    });
  });

  describe('aislamiento de fuentes (Req 9)', () => {
    it('una fuente simulation ignora lecturas ideam y usa el estado simulation', async () => {
      const s = setup(null);
      const sim = reading({ source: 'simulation', levelCm: t.alertaCm + 5, timestamp: NOW - 2 * HOUR });
      // Lectura ideam más reciente y de nivel normal: no debe influir.
      const real = reading({ source: 'ideam', levelCm: t.vigilanciaCm - 10, timestamp: NOW - HOUR });
      const outcome = await evaluateMessage(message([real, sim], 'simulation'), s.deps);
      expect(outcome).toBe('changed');
      expect(s.getStationState).toHaveBeenCalledWith(station.stationId, 'simulation');
      expect(s.written[0]).toMatchObject({
        source: 'simulation',
        state: 'alerta',
        lastTimestamp: sim.timestamp,
      });
      expect(s.published[0]?.dataSource).toBe('simulation');
    });

    it('descarta el mensaje simulation si solo trae lecturas ideam', async () => {
      const s = setup(null);
      const outcome = await evaluateMessage(
        message([reading({ source: 'ideam', levelCm: t.alertaCm + 5 })], 'simulation'),
        s.deps,
      );
      expect(outcome).toBe('no-readings');
      expect(s.putStationState).not.toHaveBeenCalled();
      expect(s.publishStateChanged).not.toHaveBeenCalled();
    });
  });
});
