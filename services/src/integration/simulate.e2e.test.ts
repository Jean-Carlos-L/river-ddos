/**
 * Integración de punta a punta de la simulación (Req 2.1, 2.2, 2.5):
 * `POST /simulate` (handler `api` real) → cola SQS simulada → `evaluate` (processBatch)
 * → bus simulado → `notify` (handler real) → Telegram falso.
 *
 * Reutiliza el arnés en memoria de `simulation.harness.ts`. Limitación: no cubre las
 * expresiones reales de DynamoDB, SQS, EventBridge ni Telegram.
 *
 * Umbrales de Río Frío tomados de `stations.ts` (vigilancia 209 cm, alerta 220 cm).
 */
import { describe, expect, it, vi } from 'vitest';
import { getStation } from '../../../packages/domain/src/stations.js';
import { createHandler, type ApiEvent, type StationStatus } from '../api/handler.js';
import { processBatch } from '../evaluate/handler.js';
import { handler as notifyHandler } from '../notify/handler.js';
import { createInMemoryPipeline } from './simulation.harness.js';

const STATION = getStation('2611700158');
if (!STATION) throw new Error('Falta la estación Río Frío en el catálogo');
const ID = STATION.stationId;
const { vigilanciaCm, alertaCm } = STATION.thresholds;
const QUEUE = 'https://sqs.test/evaluation';
const NOW = Date.parse('2025-01-16T12:00:00Z');
const HOUR = 3_600_000;
const REAL_LEVEL = 150; // normal: muy por debajo de vigilancia (209)
const SIM_LEVEL = alertaCm + 10; // 230 cm: alerta

function setup() {
  const p = createInMemoryPipeline({
    now: NOW,
    subscribers: { Riofrío: ['chat-1', 'chat-2'], Tuluá: ['chat-2', 'chat-3'] },
  });
  const queue: string[] = []; // SQS falsa api → evaluate
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const api = createHandler({
    sendMessage: async (_url, body) => {
      queue.push(body);
    },
    getStationState: (id, source) => p.evaluateDeps.getStationState(id, source),
    queueUrl: QUEUE,
    now: () => NOW,
    simulateEnabled: () => true,
    logger: log,
  });

  /** Drena la cola hacia evaluate y el bus hacia notify, como SQS y EventBridge. */
  async function drain(): Promise<void> {
    const messages = queue.splice(0);
    await processBatch(
      { Records: messages.map((body, i) => ({ messageId: `m${i}`, body })) },
      p.evaluateDeps,
    );
    const events = p.published.splice(0);
    await notifyHandler(
      { Records: events.map((detail, i) => ({ messageId: `e${i}`, body: JSON.stringify({ detail }) })) },
      p.notifyDeps,
    );
  }
  return { p, queue, api, drain };
}

const simulate = (levelCm: number): ApiEvent => ({
  rawPath: '/simulate',
  body: JSON.stringify({ stationId: ID, levelCm }),
  requestContext: { http: { method: 'POST' } },
});
const getStations: ApiEvent = { rawPath: '/stations', requestContext: { http: { method: 'GET' } } };

/** Estado real previo: dos lecturas normales publicadas por la cola de evaluación (como `ingest`). */
async function seedReal(t: ReturnType<typeof setup>): Promise<void> {
  const readings = [3, 2].map((h) => ({
    stationId: ID,
    sensorId: '0230',
    timestamp: NOW - h * HOUR,
    levelCm: REAL_LEVEL,
    source: 'ideam' as const,
  }));
  t.queue.push(JSON.stringify({ stationId: ID, source: 'ideam', ingestedAt: NOW, readings }));
  await t.drain();
}

describe('POST /simulate → SQS → evaluate → bus → notify (Req 2.1, 2.2, 2.5)', () => {
  it('guarda el estado en el ítem de simulación y deja intacto el real (Req 2.1)', async () => {
    const t = setup();
    await seedReal(t);
    const realBefore = structuredClone(t.p.store.get(t.p.keyOf(ID, 'ideam')));
    expect(realBefore).toMatchObject({ state: 'normal', levelCm: REAL_LEVEL });
    expect(t.p.sent).toHaveLength(0);

    const res = await t.api(simulate(SIM_LEVEL));
    expect(res.statusCode).toBe(202);
    expect(t.queue).toHaveLength(1);
    await t.drain();

    expect(t.p.store.get(t.p.keyOf(ID, 'ideam'))).toEqual(realBefore);
    expect(t.p.store.get(t.p.keyOf(ID, 'simulation'))).toMatchObject({
      source: 'simulation',
      state: 'alerta',
      levelCm: SIM_LEVEL,
      lastTimestamp: NOW,
    });
    expect(t.p.store.size).toBe(2);
  });

  it('el evento lleva source simulation y cada chat recibe un solo mensaje "SIMULACIÓN" (Req 2.2)', async () => {
    const t = setup();
    await seedReal(t);
    await t.api(simulate(SIM_LEVEL));

    // Captura el evento en el bus antes de entregarlo a notify.
    const messages = t.queue.splice(0);
    await processBatch(
      { Records: messages.map((body, i) => ({ messageId: `m${i}`, body })) },
      t.p.evaluateDeps,
    );
    expect(t.p.published).toHaveLength(1);
    expect(t.p.published[0]).toMatchObject({
      stationId: ID,
      estadoAnterior: 'normal',
      estadoNuevo: 'alerta',
      dataSource: 'simulation',
    });
    const events = t.p.published.splice(0);
    await notifyHandler(
      { Records: events.map((detail, i) => ({ messageId: `e${i}`, body: JSON.stringify({ detail }) })) },
      t.p.notifyDeps,
    );

    expect(t.p.sent.map((m) => m.chatId).sort()).toEqual(['chat-1', 'chat-2', 'chat-3']);
    for (const m of t.p.sent) expect(m.text.startsWith('SIMULACIÓN')).toBe(true);
  });

  it('GET /stations separa el estado real y el simulado, cada uno con su source (Req 2.3)', async () => {
    const t = setup();
    await seedReal(t);
    await t.api(simulate(SIM_LEVEL));
    await t.drain();

    const res = await t.api(getStations);
    expect(res.statusCode).toBe(200);
    const { stations } = JSON.parse(res.body) as { stations: StationStatus[] };
    const riofrio = stations.find((s) => s.stationId === ID);
    expect(riofrio?.real).toMatchObject({ source: 'ideam', state: 'normal', levelCm: REAL_LEVEL });
    expect(riofrio?.simulated).toMatchObject({ source: 'simulation', state: 'alerta', levelCm: SIM_LEVEL });
    // Las demás estaciones no tienen simulación ni mezcla.
    for (const s of stations.filter((x) => x.stationId !== ID)) expect(s.simulated).toBeNull();
  });

  it('una simulación por debajo de vigilancia no cambia estado ni envía mensajes', async () => {
    const t = setup();
    await seedReal(t);
    expect(vigilanciaCm).toBeGreaterThan(REAL_LEVEL + 10);
    await t.api(simulate(REAL_LEVEL + 10));
    await t.drain();
    expect(t.p.sent).toHaveLength(0);
    expect(t.p.store.get(t.p.keyOf(ID, 'ideam'))).toMatchObject({ state: 'normal' });
  });
});
