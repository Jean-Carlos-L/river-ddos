/**
 * Pruebas de integración de `repositories.ts` contra DynamoDB Local (Req 9.1, 9.2, 9.3).
 *
 * Se activan con `DYNAMODB_ENDPOINT` (p. ej. `http://localhost:8000`):
 *   docker run --rm -p 8000:8000 amazon/dynamodb-local
 *   DYNAMODB_ENDPOINT=http://localhost:8000 npm test
 * Sin la variable se omiten y se muestra un mensaje; las pruebas unitarias con
 * doble en memoria (`repositories.test.ts`) siguen ejecutándose.
 *
 * La tabla se crea con `TABLE_SCHEMA`, la misma definición que usa el stack CDK.
 * Los IDs son sintéticos (UUID); no hay datos personales.
 */
import {
  CreateTableCommand,
  DeleteTableCommand,
  DynamoDBClient,
  UpdateTimeToLiveCommand,
} from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TABLE_SCHEMA } from '../../../infra/lib/table-schema.js';
import {
  buildStateKey,
  claimDelivery,
  getStationState,
  listPendingOutbox,
  listSubscribers,
  markOutboxPublished,
  putStateChangeWithOutbox,
  putReadings,
  putStationState,
  queryReadings,
  releaseDelivery,
  subscribe,
  unsubscribeChat,
  type RepositoryDeps,
  type StateChangeDetail,
  type StationRecord,
} from './repositories.js';
import { relayOutbox, type EvaluateDeps } from '../evaluate/handler.js';
import type { AlertState, DataSource, Reading } from '../../../packages/domain/src/types.js';

const endpoint = process.env['DYNAMODB_ENDPOINT'];

if (!endpoint) {
  console.warn(
    '[integración] Pruebas contra DynamoDB Local omitidas: define DYNAMODB_ENDPOINT ' +
      '(p. ej. http://localhost:8000) con DynamoDB Local en marcha (Req 9.3).',
  );
}

const NOW = 1_700_000_000_000;

function makeRecord(
  stationId: string,
  source: DataSource,
  state: AlertState,
  lastTimestamp: number,
  municipio: string,
): StationRecord {
  return {
    stationId,
    source,
    state,
    levelCm: 300,
    lastTimestamp,
    dataFreshness: 'fresh',
    municipio,
    updatedAt: NOW,
  };
}

function makeEvent(
  record: StationRecord,
  estadoAnterior: AlertState,
): StateChangeDetail {
  return {
    eventId: randomUUID(),
    stationId: record.stationId,
    municipio: record.municipio,
    estadoAnterior,
    estadoNuevo: record.state,
    nivelCm: record.levelCm,
    timestamp: record.lastTimestamp,
    dataSource: record.source,
  };
}

function makeReading(
  stationId: string,
  source: DataSource,
  timestamp: number,
  levelCm = 300,
): Reading {
  return { stationId, sensorId: 'sensor-1', timestamp, levelCm, source };
}

describe.skipIf(!endpoint)('repositories contra DynamoDB Local', () => {
  const tableName = `${TABLE_SCHEMA.tableName}-it-${randomUUID().slice(0, 8)}`;
  let raw: DynamoDBClient;
  let deps: RepositoryDeps;

  beforeAll(async () => {
    raw = new DynamoDBClient({
      endpoint: endpoint!,
      region: 'us-east-1',
      credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
    });
    await raw.send(
      new CreateTableCommand({
        TableName: tableName,
        AttributeDefinitions: [
          { AttributeName: TABLE_SCHEMA.partitionKey, AttributeType: 'S' },
          { AttributeName: TABLE_SCHEMA.sortKey, AttributeType: 'S' },
        ],
        KeySchema: [
          { AttributeName: TABLE_SCHEMA.partitionKey, KeyType: 'HASH' },
          { AttributeName: TABLE_SCHEMA.sortKey, KeyType: 'RANGE' },
        ],
        BillingMode: 'PAY_PER_REQUEST',
      }),
    );
    await raw.send(
      new UpdateTimeToLiveCommand({
        TableName: tableName,
        TimeToLiveSpecification: { AttributeName: TABLE_SCHEMA.ttlAttribute, Enabled: true },
      }),
    );
    deps = {
      client: DynamoDBDocumentClient.from(raw, {
        marshallOptions: { removeUndefinedValues: true },
      }),
      tableName,
    };
  });

  afterAll(async () => {
    await raw.send(new DeleteTableCommand({ TableName: tableName }));
    raw.destroy();
  });

  describe('escritura condicional de lectura duplicada (3.1)', () => {
    it('putStationState sin prevTimestamp rechaza la segunda escritura y conserva la primera', async () => {
      const id = `st-${randomUUID()}`;
      const first = makeRecord(id, 'ideam', 'normal', 1000, 'm');
      await putStationState(first, undefined, deps);
      await expect(
        putStationState({ ...first, state: 'alerta', levelCm: 999 }, undefined, deps),
      ).rejects.toMatchObject({ name: 'ConditionalCheckFailedException' });
      expect(await getStationState(id, 'ideam', deps)).toEqual(first);
    });

    it('putStationState con prevTimestamp solo actualiza si la lectura previa coincide', async () => {
      const id = `st-${randomUUID()}`;
      await putStationState(makeRecord(id, 'ideam', 'normal', 1000, 'm'), undefined, deps);
      const next = makeRecord(id, 'ideam', 'vigilancia', 2000, 'm');
      await putStationState(next, 1000, deps);
      await expect(putStationState(next, 1000, deps)).rejects.toMatchObject({
        name: 'ConditionalCheckFailedException',
      });
      expect((await getStationState(id, 'ideam', deps))?.lastTimestamp).toBe(2000);
    });

    it('putStateChangeWithOutbox ignora la misma lectura procesada dos veces', async () => {
      const id = `st-${randomUUID()}`;
      const rec = makeRecord(id, 'ideam', 'vigilancia', 5000, 'm');
      const ev = makeEvent(rec, 'normal');
      expect(await putStateChangeWithOutbox({ record: rec, prevState: null, event: ev, now: NOW }, deps)).toBe(true);
      // Reentrega SQS: mismo timestamp, otro eventId candidato.
      const retry = makeEvent(rec, 'normal');
      expect(await putStateChangeWithOutbox({ record: rec, prevState: null, event: retry, now: NOW }, deps)).toBe(false);
      const pending = await listPendingOutbox({ stationId: id }, deps);
      expect(pending.map((p) => p.eventId)).toEqual([ev.eventId]);
    });
  });

  describe('TransactWriteItems con outbox (3.1)', () => {
    it('escribe estado y outbox pendiente de forma atómica', async () => {
      const id = `st-${randomUUID()}`;
      const rec = makeRecord(id, 'ideam', 'alerta', 7000, 'm');
      const ev = makeEvent(rec, 'normal');
      await putStationState(makeRecord(id, 'ideam', 'normal', 6000, 'm'), undefined, deps);
      const ok = await putStateChangeWithOutbox(
        { record: rec, prevState: 'normal', event: ev, now: NOW },
        deps,
      );
      expect(ok).toBe(true);
      expect((await getStationState(id, 'ideam', deps))?.state).toBe('alerta');
      const pending = await listPendingOutbox({ stationId: id }, deps);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ eventId: ev.eventId, source: 'ideam', payload: ev });
    });

    it('si el estado previo cambió, no escribe nada (ni outbox ni marca de lectura)', async () => {
      const id = `st-${randomUUID()}`;
      await putStationState(makeRecord(id, 'ideam', 'vigilancia', 6000, 'm'), undefined, deps);
      const rec = makeRecord(id, 'ideam', 'alerta', 7000, 'm');
      const ev = makeEvent(rec, 'normal');
      // prevState desactualizado: el estado real es 'vigilancia'.
      expect(
        await putStateChangeWithOutbox({ record: rec, prevState: 'normal', event: ev, now: NOW }, deps),
      ).toBe(false);
      expect((await getStationState(id, 'ideam', deps))?.state).toBe('vigilancia');
      expect(await listPendingOutbox({ stationId: id }, deps)).toHaveLength(0);
      // La marca de lectura no quedó escrita: el reintento correcto sí procede.
      expect(
        await putStateChangeWithOutbox({ record: rec, prevState: 'vigilancia', event: ev, now: NOW }, deps),
      ).toBe(true);
    });

    it('markOutboxPublished es idempotente y saca el registro de pendientes', async () => {
      const id = `st-${randomUUID()}`;
      const rec = makeRecord(id, 'ideam', 'vigilancia', 8000, 'm');
      const ev = makeEvent(rec, 'normal');
      await putStateChangeWithOutbox({ record: rec, prevState: null, event: ev, now: NOW }, deps);
      expect(await markOutboxPublished(ev.eventId, 'ideam', NOW + 1, deps)).toBe(true);
      expect(await markOutboxPublished(ev.eventId, 'ideam', NOW + 2, deps)).toBe(false);
      expect(await listPendingOutbox({ stationId: id }, deps)).toHaveLength(0);
    });
  });

  describe('idempotencia de claimDelivery (3.2)', () => {
    it('solo el primer reclamo por eventId + chatId gana', async () => {
      const eventId = randomUUID();
      const chatId = `chat-${randomUUID()}`;
      expect(await claimDelivery(eventId, chatId, deps)).toBe(true);
      expect(await claimDelivery(eventId, chatId, deps)).toBe(false);
    });

    it('reclamos concurrentes: exactamente uno gana', async () => {
      const eventId = randomUUID();
      const chatId = `chat-${randomUUID()}`;
      const results = await Promise.all(
        Array.from({ length: 8 }, () => claimDelivery(eventId, chatId, deps)),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it('distingue chats y eventos; releaseDelivery permite reclamar de nuevo', async () => {
      const eventId = randomUUID();
      const a = `chat-${randomUUID()}`;
      const b = `chat-${randomUUID()}`;
      expect(await claimDelivery(eventId, a, deps)).toBe(true);
      expect(await claimDelivery(eventId, b, deps)).toBe(true);
      expect(await claimDelivery(randomUUID(), a, deps)).toBe(true);
      await releaseDelivery(eventId, a, deps);
      expect(await claimDelivery(eventId, a, deps)).toBe(true);
    });
  });

  describe('suscripciones (3.3)', () => {
    it('subscribe es idempotente y conserva createdAt', async () => {
      const municipio = `muni-${randomUUID()}`;
      const chatId = `chat-${randomUUID()}`;
      await subscribe(chatId, municipio, 1000, deps);
      await subscribe(chatId, municipio, 2000, deps);
      expect(await listSubscribers(municipio, deps)).toEqual([
        { chatId, municipio, createdAt: 1000 },
      ]);
    });

    it('listSubscribers devuelve solo los del municipio', async () => {
      const m1 = `muni-${randomUUID()}`;
      const m2 = `muni-${randomUUID()}`;
      const a = `chat-${randomUUID()}`;
      const b = `chat-${randomUUID()}`;
      await subscribe(a, m1, 1, deps);
      await subscribe(b, m2, 1, deps);
      expect((await listSubscribers(m1, deps)).map((s) => s.chatId)).toEqual([a]);
      expect((await listSubscribers(m2, deps)).map((s) => s.chatId)).toEqual([b]);
    });

    it('unsubscribeChat elimina todas las suscripciones del chat y no toca otros chats', async () => {
      const m1 = `muni-${randomUUID()}`;
      const m2 = `muni-${randomUUID()}`;
      const chat = `chat-${randomUUID()}`;
      const other = `chat-${randomUUID()}`;
      await subscribe(chat, m1, 1, deps);
      await subscribe(chat, m2, 1, deps);
      await subscribe(other, m1, 1, deps);
      expect(await unsubscribeChat(chat, deps)).toBe(2);
      expect(await unsubscribeChat(chat, deps)).toBe(0);
      expect((await listSubscribers(m1, deps)).map((s) => s.chatId)).toEqual([other]);
      expect(await listSubscribers(m2, deps)).toEqual([]);
    });

    it('unsubscribeChat maneja más de un lote de transacción', async () => {
      const chat = `chat-${randomUUID()}`;
      const municipios = Array.from({ length: 30 }, () => `muni-${randomUUID()}`);
      for (const m of municipios) await subscribe(chat, m, 1, deps);
      expect(await unsubscribeChat(chat, deps)).toBe(30);
      expect(await listSubscribers(municipios[0]!, deps)).toEqual([]);
    });
  });

  describe('aislamiento de simulación', () => {
    it('estado real y simulado de la misma estación son ítems independientes', async () => {
      const id = `st-${randomUUID()}`;
      await putStationState(makeRecord(id, 'ideam', 'normal', 1000, 'm'), undefined, deps);
      await putStationState(makeRecord(id, 'simulation', 'alerta', 1000, 'm'), undefined, deps);
      expect((await getStationState(id, 'ideam', deps))?.state).toBe('normal');
      expect((await getStationState(id, 'simulation', deps))?.state).toBe('alerta');
      expect(buildStateKey(id, 'ideam').sk).not.toBe(buildStateKey(id, 'simulation').sk);
    });

    it('la misma lectura y transición en ambas fuentes no colisionan y el outbox queda separado', async () => {
      const id = `st-${randomUUID()}`;
      const real = makeRecord(id, 'ideam', 'alerta', 9000, 'm');
      const sim = makeRecord(id, 'simulation', 'alerta', 9000, 'm');
      const realEv = makeEvent(real, 'normal');
      const simEv = makeEvent(sim, 'normal');
      expect(await putStateChangeWithOutbox({ record: real, prevState: null, event: realEv, now: NOW }, deps)).toBe(true);
      expect(await putStateChangeWithOutbox({ record: sim, prevState: null, event: simEv, now: NOW }, deps)).toBe(true);
      const pending = await listPendingOutbox({ stationId: id }, deps);
      const bySource = Object.fromEntries(pending.map((p) => [p.source, p]));
      expect(Object.keys(bySource).sort()).toEqual(['ideam', 'simulation']);
      expect(bySource['ideam']?.payload.dataSource).toBe('ideam');
      expect(bySource['simulation']?.payload.dataSource).toBe('simulation');
      // Publicar el simulado no afecta al real.
      expect(await markOutboxPublished(simEv.eventId, 'simulation', NOW + 1, deps)).toBe(true);
      expect((await listPendingOutbox({ stationId: id }, deps)).map((p) => p.source)).toEqual(['ideam']);
    });

    it('un evento simulado no puede marcarse publicado como real', async () => {
      const id = `st-${randomUUID()}`;
      const sim = makeRecord(id, 'simulation', 'vigilancia', 1, 'm');
      const ev = makeEvent(sim, 'normal');
      await putStateChangeWithOutbox({ record: sim, prevState: null, event: ev, now: NOW }, deps);
      expect(await markOutboxPublished(ev.eventId, 'ideam', NOW, deps)).toBe(false);
      expect((await listPendingOutbox({ stationId: id }, deps)).map((p) => p.source)).toEqual([
        'simulation',
      ]);
    });

    it('rechaza un evento cuya fuente no coincide con la del estado', async () => {
      const id = `st-${randomUUID()}`;
      const sim = makeRecord(id, 'simulation', 'vigilancia', 1, 'm');
      const ev = { ...makeEvent(sim, 'normal'), dataSource: 'ideam' as const };
      await expect(
        putStateChangeWithOutbox({ record: sim, prevState: null, event: ev, now: NOW }, deps),
      ).rejects.toThrow();
      const out = await deps.client!.send(
        new GetCommand({ TableName: tableName, Key: buildStateKey(id, 'simulation') }),
      );
      expect(out.Item).toBeUndefined();
    });
  });

  describe('fallo de publicación y reintento (4.3, 4.4)', () => {
    it('el outbox sigue pendiente si publicar falla y el relay lo republica con el mismo eventId', async () => {
      const id = `st-${randomUUID()}`;
      const rec = makeRecord(id, 'ideam', 'alerta', 9000, 'm');
      const ev = makeEvent(rec, 'normal');
      expect(
        await putStateChangeWithOutbox({ record: rec, prevState: null, event: ev, now: NOW }, deps),
      ).toBe(true);
      const publishedIds: string[] = [];
      let busDown = true;
      const relayDeps = {
        publishStateChanged: async (d: StateChangeDetail) => {
          if (busDown) throw new Error('bus no disponible');
          publishedIds.push(d.eventId);
        },
        markOutboxPublished: (eventId: string, source: DataSource, now: number) =>
          markOutboxPublished(eventId, source, now, deps),
        now: () => NOW + 1,
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      } as unknown as EvaluateDeps; // doble parcial: relayOutbox solo usa estos cuatro campos
      let pending = await listPendingOutbox({ stationId: id }, deps);
      expect(await relayOutbox(pending, relayDeps)).toEqual({ published: 0, failed: 1 });
      pending = await listPendingOutbox({ stationId: id }, deps);
      expect(pending.map((p) => p.eventId)).toEqual([ev.eventId]);
      busDown = false;
      expect(await relayOutbox(pending, relayDeps)).toEqual({ published: 1, failed: 0 });
      expect(publishedIds).toEqual([ev.eventId]);
      expect(await listPendingOutbox({ stationId: id }, deps)).toHaveLength(0);
      // La lectura duplicada no crea un segundo outbox.
      expect(
        await putStateChangeWithOutbox(
          { record: rec, prevState: null, event: makeEvent(rec, 'normal'), now: NOW },
          deps,
        ),
      ).toBe(false);
      expect(await listPendingOutbox({ stationId: id }, deps)).toHaveLength(0);
    });
  });

  describe('serie de lecturas: putReadings y queryReadings (1.2, 1.3, 1.8)', () => {
    const HOUR = 3_600_000;

    it('devuelve solo la ventana [from, to], con límites inclusivos y en orden ascendente', async () => {
      const id = `st-${randomUUID()}`;
      const base = NOW;
      // Escritura en desorden a propósito.
      const stamps = [5, 1, 4, 0, 3, 2, 6].map((h) => base + h * HOUR);
      await putReadings(stamps.map((t, i) => makeReading(id, 'ideam', t, 100 + i)), NOW, deps);
      const out = await queryReadings(id, 'ideam', base + 1 * HOUR, base + 4 * HOUR, deps);
      expect(out.map((r) => r.timestamp)).toEqual([1, 2, 3, 4].map((h) => base + h * HOUR));
      expect(out.every((r) => r.stationId === id && r.source === 'ideam')).toBe(true);
      expect(await queryReadings(id, 'ideam', base + 7 * HOUR, base + 9 * HOUR, deps)).toEqual([]);
    });

    it('conserva los campos de la lectura', async () => {
      const id = `st-${randomUUID()}`;
      const r: Reading = { stationId: id, sensorId: 'sensor-x', timestamp: NOW, levelCm: 412, source: 'ideam' };
      await putReadings([r], NOW, deps);
      expect(await queryReadings(id, 'ideam', NOW, NOW, deps)).toEqual([r]);
    });

    it('es idempotente: repetir la escritura no duplica y la lectura repetida reemplaza el valor', async () => {
      const id = `st-${randomUUID()}`;
      const batch = [0, 1, 2].map((h) => makeReading(id, 'ideam', NOW + h * HOUR, 200 + h));
      await putReadings(batch, NOW, deps);
      await putReadings(batch, NOW, deps);
      expect(await queryReadings(id, 'ideam', NOW, NOW + 2 * HOUR, deps)).toEqual(batch);
      // Misma clave dentro de una misma llamada: gana la última, sin error.
      await putReadings(
        [makeReading(id, 'ideam', NOW, 1), makeReading(id, 'ideam', NOW, 2)],
        NOW,
        deps,
      );
      const [first] = await queryReadings(id, 'ideam', NOW, NOW, deps);
      expect(first?.levelCm).toBe(2);
    });

    it('escribe y consulta más de un lote de 25 lecturas', async () => {
      const id = `st-${randomUUID()}`;
      const readings = Array.from({ length: 60 }, (_, i) => makeReading(id, 'ideam', NOW + i * 60_000, i));
      await putReadings(readings, NOW, deps);
      const out = await queryReadings(id, 'ideam', NOW, NOW + 59 * 60_000, deps);
      expect(out).toHaveLength(60);
      expect(out.map((r) => r.levelCm)).toEqual(readings.map((r) => r.levelCm));
    });

    it('separa ideam y simulation de la misma estación', async () => {
      const id = `st-${randomUUID()}`;
      await putReadings([makeReading(id, 'ideam', NOW, 100)], NOW, deps);
      await putReadings([makeReading(id, 'simulation', NOW, 900), makeReading(id, 'simulation', NOW + HOUR, 950)], NOW, deps);
      const real = await queryReadings(id, 'ideam', 0, NOW + 2 * HOUR, deps);
      const sim = await queryReadings(id, 'simulation', 0, NOW + 2 * HOUR, deps);
      expect(real.map((r) => [r.source, r.levelCm])).toEqual([['ideam', 100]]);
      expect(sim.map((r) => [r.source, r.levelCm])).toEqual([
        ['simulation', 900],
        ['simulation', 950],
      ]);
    });

    it('no mezcla estaciones distintas', async () => {
      const a = `st-${randomUUID()}`;
      const b = `st-${randomUUID()}`;
      await putReadings([makeReading(a, 'ideam', NOW, 1), makeReading(b, 'ideam', NOW, 2)], NOW, deps);
      expect((await queryReadings(a, 'ideam', NOW, NOW, deps)).map((r) => r.levelCm)).toEqual([1]);
    });

    it('putReadings con lista vacía no falla', async () => {
      await expect(putReadings([], NOW, deps)).resolves.toBeUndefined();
    });
  });
});
