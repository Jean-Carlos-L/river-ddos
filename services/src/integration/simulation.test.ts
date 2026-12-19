/**
 * Aislamiento de simulación a nivel de pipeline: evaluate → notify, con almacén
 * en memoria y Telegram falso. Req 9.2, 9.3, 9.4, 9.6.
 *
 * Limitación: no cubre `POST /simulate` (Req 9.1, 9.5); la Lambda `api` es un
 * placeholder 501. Aquí la lectura simulada entra como EvaluationMessage.
 */
import { describe, expect, it } from 'vitest';
import { evaluateMessage } from '../evaluate/handler.js';
import type { EvaluationMessage } from '../evaluate/handler.js';
import { processNotification } from '../notify/processNotification.js';
import { createInMemoryPipeline } from './simulation.harness.js';

// Río Frío (Riofrío): vigilancia 209, alerta 220, subida 10 cm (ver docs/umbrales.md).
// Niveles de prueba reescalados: real 150–160 cm (normal), simulado 300 cm (alerta).
const STATION = '2611700158';
const SENSOR = '0230';
const NOW = Date.parse('2025-01-10T12:00:00Z');
const HOUR = 3_600_000;

const realMessage: EvaluationMessage = {
  stationId: STATION,
  source: 'ideam',
  ingestedAt: NOW,
  readings: [
    { stationId: STATION, sensorId: SENSOR, timestamp: NOW - 3 * HOUR, levelCm: 150, source: 'ideam' },
    { stationId: STATION, sensorId: SENSOR, timestamp: NOW - 2 * HOUR, levelCm: 155, source: 'ideam' },
  ],
};

const simMessage: EvaluationMessage = {
  stationId: STATION,
  source: 'simulation',
  ingestedAt: NOW,
  readings: [
    { stationId: STATION, sensorId: SENSOR, timestamp: NOW - HOUR, levelCm: 300, source: 'simulation' },
  ],
};

async function run() {
  const p = createInMemoryPipeline({ now: NOW, subscribers: { Riofrío: ['chat-1', 'chat-2'] } });
  // Estado real previo (normal, sin eventos).
  expect(await evaluateMessage(realMessage, p.evaluateDeps)).toBe('unchanged');
  const realBefore = structuredClone(p.store.get(p.keyOf(STATION, 'ideam')));
  expect(p.published).toHaveLength(0);

  const outcome = await evaluateMessage(simMessage, p.evaluateDeps);
  for (const detail of p.published) await processNotification(detail, p.notifyDeps);
  return { p, realBefore, outcome };
}

describe('aislamiento de la simulación (evaluate → notify)', () => {
  it('no modifica el estado real STATE#ideam (Req 9.2, 9.6)', async () => {
    const { p, realBefore } = await run();
    const after = p.store.get(p.keyOf(STATION, 'ideam'));
    expect(after).toEqual(realBefore);
    expect(after).toMatchObject({ state: 'normal', lastTimestamp: NOW - 2 * HOUR, dataFreshness: 'fresh' });
  });

  it('guarda el estado simulado bajo STATE#simulation (Req 9.2)', async () => {
    const { p, outcome } = await run();
    expect(outcome).toBe('changed');
    expect(p.keyOf(STATION, 'simulation')).toBe(`STATION#${STATION}|STATE#simulation`);
    expect(p.store.get(p.keyOf(STATION, 'simulation'))).toMatchObject({
      source: 'simulation',
      state: 'alerta',
      levelCm: 300,
    });
    expect(p.store.size).toBe(2);
  });

  it('publica StationStateChanged con dataSource simulation (Req 9.3)', async () => {
    const { p } = await run();
    expect(p.published).toHaveLength(1);
    expect(p.published[0]).toMatchObject({
      stationId: STATION,
      estadoAnterior: 'normal',
      estadoNuevo: 'alerta',
      dataSource: 'simulation',
    });
  });

  it('envía el mensaje Telegram con prefijo "SIMULACIÓN" a cada suscriptor (Req 9.4)', async () => {
    const { p } = await run();
    expect(p.sent.map((m) => m.chatId).sort()).toEqual(['chat-1', 'chat-2']);
    for (const m of p.sent) expect(m.text.startsWith('SIMULACIÓN')).toBe(true);
  });

  it('una lectura real posterior no contamina el estado simulado', async () => {
    const { p } = await run();
    const simBefore = structuredClone(p.store.get(p.keyOf(STATION, 'simulation')));
    const later: EvaluationMessage = {
      ...realMessage,
      readings: [
        { stationId: STATION, sensorId: SENSOR, timestamp: NOW - HOUR / 2, levelCm: 160, source: 'ideam' },
      ],
    };
    await evaluateMessage(later, p.evaluateDeps);
    expect(p.store.get(p.keyOf(STATION, 'simulation'))).toEqual(simBefore);
    expect(p.store.get(p.keyOf(STATION, 'ideam'))?.lastTimestamp).toBe(NOW - HOUR / 2);
  });
});
