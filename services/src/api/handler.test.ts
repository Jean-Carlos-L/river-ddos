import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { STATIONS } from '../../../packages/domain/src/stations.js';
import type { DataSource } from '../../../packages/domain/src/types.js';
import type { StationRecord } from '../common/repositories.js';
import { createHandler, type ApiDeps, type ApiEvent } from './handler.js';

const NOW = 1_700_000_000_000;
const station = STATIONS[0]!;
const QUEUE = 'https://sqs.test/queue';

function logger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function post(body: string | null, path = '/simulate'): ApiEvent {
  return { rawPath: path, body, requestContext: { http: { method: 'POST' } } };
}

function setup(over: ApiDeps = {}) {
  const sendMessage = vi.fn<(q: string, b: string) => Promise<void>>().mockResolvedValue();
  const log = logger();
  const handler = createHandler({ sendMessage, queueUrl: QUEUE, now: () => NOW, logger: log, simulateEnabled: () => true, ...over });
  return { handler, sendMessage, log };
}

describe('POST /simulate', () => {
  it('202 con stationId, timestamp y source simulation; publica en SQS', async () => {
    const { handler, sendMessage } = setup();
    const res = await handler(post(JSON.stringify({ stationId: station.stationId, levelCm: 100 })));
    expect(res.statusCode).toBe(202);
    expect(JSON.parse(res.body)).toEqual({
      stationId: station.stationId,
      timestamp: NOW,
      source: 'simulation',
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [queue, body] = sendMessage.mock.calls[0]!;
    expect(queue).toBe(QUEUE);
    const msg = JSON.parse(body);
    expect(msg.source).toBe('simulation');
    expect(msg.readings).toHaveLength(1);
    expect(msg.readings[0]).toMatchObject({ source: 'simulation', timestamp: NOW, levelCm: 100 });
  });

  it('ignora source y timestamp enviados por el cliente', async () => {
    const { handler, sendMessage } = setup();
    const res = await handler(
      post(JSON.stringify({ stationId: station.stationId, levelCm: 50, source: 'ideam', timestamp: 1 })),
    );
    expect(res.statusCode).toBe(202);
    const msg = JSON.parse(sendMessage.mock.calls[0]![1]);
    expect(msg.readings[0]).toMatchObject({ source: 'simulation', timestamp: NOW });
  });

  it('JSON mal formado -> 400 en español y sin SQS', async () => {
    const { handler, sendMessage } = setup();
    const res = await handler(post('{no es json'));
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).message).toMatch(/JSON/);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('cuerpo ausente -> 400', async () => {
    const { handler, sendMessage } = setup();
    expect((await handler(post(null))).statusCode).toBe(400);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('estación desconocida -> 400 sin SQS', async () => {
    const { handler, sendMessage } = setup();
    const res = await handler(post(JSON.stringify({ stationId: 'nope', levelCm: 10 })));
    expect(res.statusCode).toBe(400);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('nivel fuera de rango -> 400 sin SQS', async () => {
    const { handler, sendMessage } = setup();
    const res = await handler(post(JSON.stringify({ stationId: station.stationId, levelCm: -5 })));
    expect(res.statusCode).toBe(400);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('500 si falla SQS', async () => {
    const { handler, log } = setup({ sendMessage: () => Promise.reject(new Error('boom')) });
    const res = await handler(post(JSON.stringify({ stationId: station.stationId, levelCm: 100 })));
    expect(res.statusCode).toBe(500);
    expect(log.error).toHaveBeenCalled();
  });

  it('los logs no contienen el cuerpo de la petición', async () => {
    const { handler, log } = setup();
    await handler(post('{"secreto":"dato-personal-xyz"'));
    await handler(post(JSON.stringify({ stationId: station.stationId, levelCm: 100, nota: 'dato-personal-xyz' })));
    const logged = JSON.stringify([...log.info.mock.calls, ...log.warn.mock.calls, ...log.error.mock.calls]);
    expect(logged).not.toContain('dato-personal-xyz');
  });

  it('propiedad: toda respuesta 202 lleva source simulation y nunca el source del cliente', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string(), fc.double({ min: 0, max: 100, noNaN: true }), async (src, levelCm) => {
        const { handler, sendMessage } = setup();
        const res = await handler(post(JSON.stringify({ stationId: station.stationId, levelCm, source: src })));
        expect(res.statusCode).toBe(202);
        expect(JSON.parse(res.body).source).toBe('simulation');
        expect(JSON.parse(sendMessage.mock.calls[0]![1]).readings[0].source).toBe('simulation');
      }),
      { numRuns: 50 },
    );
  });
});

describe('GET /stations', () => {
  const rec = (source: DataSource, levelCm: number): StationRecord => ({
    stationId: station.stationId,
    source,
    state: 'normal',
    levelCm,
    lastTimestamp: NOW,
    dataFreshness: 'fresh' as StationRecord['dataFreshness'],
    municipio: station.municipio,
    updatedAt: NOW,
  });

  it('devuelve real y simulated separados, cada uno con su source', async () => {
    const getStationState = vi.fn(async (id: string, source: DataSource) =>
      id === station.stationId ? rec(source, source === 'ideam' ? 111 : 222) : null,
    );
    const { handler } = setup({ getStationState });
    const res = await handler({ rawPath: '/stations', requestContext: { http: { method: 'GET' } } });
    expect(res.statusCode).toBe(200);
    const item = JSON.parse(res.body).stations.find(
      (s: { stationId: string }) => s.stationId === station.stationId,
    );
    expect(item.real).toMatchObject({ source: 'ideam', levelCm: 111 });
    expect(item.simulated).toMatchObject({ source: 'simulation', levelCm: 222 });
  });

  it('incluye latitud y longitud del catálogo', async () => {
    const { handler } = setup({ getStationState: async () => null });
    const res = await handler({ rawPath: '/stations', requestContext: { http: { method: 'GET' } } });
    for (const s of STATIONS) {
      const item = JSON.parse(res.body).stations.find(
        (x: { stationId: string }) => x.stationId === s.stationId,
      );
      expect(item.latitude).toBe(s.latitude);
      expect(item.longitude).toBe(s.longitude);
    }
  });
  it('incluye los umbrales de vigilancia y alerta del catálogo', async () => {
    const { handler } = setup({ getStationState: async () => null });
    const res = await handler({ rawPath: '/stations', requestContext: { http: { method: 'GET' } } });
    for (const s of STATIONS) {
      const item = JSON.parse(res.body).stations.find(
        (x: { stationId: string }) => x.stationId === s.stationId,
      );
      expect(item.thresholds).toEqual({
        vigilanciaCm: s.thresholds.vigilanciaCm,
        alertaCm: s.thresholds.alertaCm,
      });
    }
  });
  it('campos en null cuando no hay estado', async () => {
    const { handler } = setup({ getStationState: async () => null });
    const res = await handler({ rawPath: '/stations', requestContext: { http: { method: 'GET' } } });
    const item = JSON.parse(res.body).stations[0];
    expect(item.real).toBeNull();
    expect(item.simulated).toBeNull();
  });

  it('500 si falla el repositorio', async () => {
    const { handler } = setup({ getStationState: () => Promise.reject(new Error('ddb')) });
    const res = await handler({ rawPath: '/stations', requestContext: { http: { method: 'GET' } } });
    expect(res.statusCode).toBe(500);
  });
});

const getReq = (path: string): ApiEvent => ({ rawPath: path, requestContext: { http: { method: 'GET' } } });

describe('GET /stations/{stationId}/readings (Req 1.5)', () => {
  it('estación desconocida -> 404 en español sin llamar al repositorio', async () => {
    const queryReadings = vi.fn(async () => []);
    const { handler } = setup({ queryReadings });
    const res = await handler(getReq('/stations/no-existe/readings'));
    expect(res.statusCode).toBe(404);
    expect(JSON.parse(res.body).message).toBe('Estación no encontrada.');
    expect(queryReadings).not.toHaveBeenCalled();
  });

  it('200 con la forma del historial: ventana de 48 h y una serie por fuente, ordenadas', async () => {
    const reading = (source: DataSource, timestamp: number, levelCm: number) => ({
      stationId: station.stationId,
      sensorId: '0230',
      timestamp,
      levelCm,
      source,
    });
    const queryReadings = vi.fn(async (_id: string, source: DataSource) =>
      source === 'ideam'
        ? [reading('ideam', NOW - 1000, 120), reading('ideam', NOW - 5000, 110)]
        : [reading('simulation', NOW - 2000, 230)],
    );
    const { handler } = setup({ queryReadings });
    const res = await handler(getReq(`/stations/${station.stationId}/readings`));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({
      stationId: station.stationId,
      from: NOW - 48 * 3_600_000,
      to: NOW,
      ideam: {
        source: 'ideam',
        readings: [
          { timestamp: NOW - 5000, levelCm: 110 },
          { timestamp: NOW - 1000, levelCm: 120 },
        ],
      },
      simulation: { source: 'simulation', readings: [{ timestamp: NOW - 2000, levelCm: 230 }] },
    });
  });
});

describe('interruptor de simulación (Req 14.1, 14.3, 14.5, 14.6)', () => {
  const body = JSON.stringify({ stationId: station.stationId, levelCm: 100, nota: 'dato-personal-xyz' });

  it('apagado: POST /simulate -> 404 sin publicar', async () => {
    const { handler, sendMessage } = setup({ simulateEnabled: () => false });
    const res = await handler(post(body));
    expect(res.statusCode).toBe(404);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('apagado: el log del rechazo no incluye cuerpo ni identificadores', async () => {
    const { handler, log } = setup({ simulateEnabled: () => false });
    await handler(post(body));
    expect(log.warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify([...log.info.mock.calls, ...log.warn.mock.calls, ...log.error.mock.calls]);
    expect(logged).not.toContain('dato-personal-xyz');
    expect(logged).not.toContain(station.stationId);
  });

  it('encendido: POST /simulate -> 202 y publica', async () => {
    const { handler, sendMessage } = setup({ simulateEnabled: () => true });
    const res = await handler(post(body));
    expect(res.statusCode).toBe(202);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('GET /stations informa simulationEnabled: %s', async (enabled) => {
    const { handler } = setup({ simulateEnabled: () => enabled, getStationState: async () => null });
    const res = await handler(getReq('/stations'));
    expect(JSON.parse(res.body).simulationEnabled).toBe(enabled);
  });
});

describe('rutas', () => {
  it('404 en ruta desconocida', async () => {
    const { handler } = setup();
    const res = await handler({ rawPath: '/x', requestContext: { http: { method: 'GET' } } });
    expect(res.statusCode).toBe(404);
  });
});
