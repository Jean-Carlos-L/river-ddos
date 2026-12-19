/**
 * Fallo de publicación y recuperación (Req 4.3, 4.4): el bus falla tras la transacción,
 * el outbox queda pendiente y el reintento (lectura duplicada de SQS o modo relay)
 * republica con el mismo eventId. `notify` entrega una sola vez por eventId + chatId.
 *
 * Usa el arnés en memoria de `simulation.harness.ts`; el caso contra DynamoDB Local
 * vive en `common/repositories.integration.test.ts` (gateado por DYNAMODB_ENDPOINT).
 */
import { describe, expect, it } from 'vitest';
import { getStation } from '../../../packages/domain/src/stations.js';
import type { Reading } from '../../../packages/domain/src/types.js';
import { evaluateMessage, runRelay, type EvaluationMessage } from '../evaluate/handler.js';
import { handler as notifyHandler } from '../notify/handler.js';
import { createInMemoryPipeline } from './simulation.harness.js';
const STATION = getStation('2611700158');
if (!STATION) throw new Error('Falta la estación Río Frío en el catálogo');
const ID = STATION.stationId;
const NOW = Date.parse('2025-01-16T12:00:00Z');
const HOUR = 3_600_000;
function message(levelCm: number): EvaluationMessage {
  const readings: Reading[] = [3, 2].map((h) => ({
    stationId: ID,
    sensorId: '0230',
    timestamp: NOW - h * HOUR,
    levelCm,
    source: 'ideam',
  }));
  return { stationId: ID, source: 'ideam', ingestedAt: NOW, readings };
}
const ALERT_LEVEL = STATION.thresholds.alertaCm + 10;
function setup() {
  const p = createInMemoryPipeline({
    now: NOW,
    subscribers: { [STATION!.municipio]: ['chat-1', 'chat-2'] },
  });
  const deliver = (details: unknown[]) =>
    notifyHandler(
      {
        Records: details.map((detail, i) => ({
          messageId: `e${i}`,
          body: JSON.stringify({ detail }),
        })),
      },
      p.notifyDeps,
    );
  return { p, deliver };
}
describe('fallo de publicación: el evento se recupera (Req 4.3, 4.4)', () => {
  it('si el bus falla, el outbox queda pendiente y no se publica nada', async () => {
    const { p } = setup();
    p.control.failPublish = true;
    const outcome = await evaluateMessage(message(ALERT_LEVEL), p.evaluateDeps);
    expect(outcome).toBe('changed');
    expect(p.published).toHaveLength(0);
    expect(p.outbox.size).toBe(1);
    expect(p.store.get(p.keyOf(ID, 'ideam'))).toMatchObject({ state: 'alerta' });
  });
  it('el reintento SQS (lectura duplicada) republica con el mismo eventId y no duplica el outbox', async () => {
    const { p, deliver } = setup();
    p.control.failPublish = true;
    await evaluateMessage(message(ALERT_LEVEL), p.evaluateDeps);
    const [pending] = [...p.outbox.values()];
    p.control.failPublish = false;
    const outcome = await evaluateMessage(message(ALERT_LEVEL), p.evaluateDeps);
    expect(outcome).toBe('duplicate');
    expect(p.published).toHaveLength(1);
    expect(p.published[0]?.eventId).toBe(pending?.eventId);
    expect(p.outbox.size).toBe(0);
    await deliver(p.published.splice(0));
    expect(p.sent.map((m) => m.chatId).sort()).toEqual(['chat-1', 'chat-2']);
  });
  it('el modo relay republica con el mismo eventId y marca publicado; sigue pendiente mientras falle', async () => {
    const { p } = setup();
    p.control.failPublish = true;
    await evaluateMessage(message(ALERT_LEVEL), p.evaluateDeps);
    const [pending] = [...p.outbox.values()];
    expect(await runRelay(p.evaluateDeps)).toEqual({ published: 0, failed: 1 });
    expect(p.outbox.size).toBe(1);
    p.control.failPublish = false;
    expect(await runRelay(p.evaluateDeps)).toEqual({ published: 1, failed: 0 });
    expect(p.published.map((d) => d.eventId)).toEqual([pending?.eventId]);
    expect(p.outbox.size).toBe(0);
    // Nada pendiente: otro relay no vuelve a publicar.
    expect(await runRelay(p.evaluateDeps)).toEqual({ published: 0, failed: 0 });
    expect(p.published).toHaveLength(1);
  });
  it('notify entrega una sola vez por eventId+chatId aunque el evento se publique dos veces', async () => {
    const { p, deliver } = setup();
    await evaluateMessage(message(ALERT_LEVEL), p.evaluateDeps);
    expect(p.published).toHaveLength(1);
    const detail = p.published[0];
    // Publicación duplicada (at-least-once): mismo detail entregado de nuevo.
    await deliver([detail]);
    await deliver([detail, detail]);
    expect(p.sent.map((m) => m.chatId).sort()).toEqual(['chat-1', 'chat-2']);
  });
});
