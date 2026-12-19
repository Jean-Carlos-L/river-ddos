/**
 * Integración del pipeline completo: `ingest` (fixture) → cola → `evaluate` → bus → `notify`.
 *
 * Requisitos: 1.4, 3.1, 4.6, 7.1, 8.1.
 *
 * DECISIÓN: DynamoDB Local no se usa. Requiere Docker (aquí el daemon no está activo) o
 * Java + descarga del JAR, y haría la suite dependiente del entorno. En su lugar se inyecta
 * por `deps` un repositorio EN MEMORIA que replica la semántica de `repositories.ts` que
 * el pipeline usa: claves pk/sk, `putStationState` condicional
 * (`attribute_not_exists(sk) OR lastTimestamp = :prevTs`, con `ConditionalCheckFailedException`),
 * `putProcessedEvent` con TTL absoluto en segundos (los ítems vencidos se tratan como
 * inexistentes) y la query de suscriptores por municipio (`pk` + `begins_with(sk, 'SUB#')`).
 *
 * LIMITACIÓN: esto valida el cableado y la idempotencia del pipeline, no las expresiones
 * reales de DynamoDB, que cubren `common/repositories.test.ts`. El borrado diferido real
 * del TTL (hasta ~48 h) no se simula. Tampoco se simula SQS (reentregas fuera de las que
 * se provocan a mano), EventBridge (el bus es un arreglo) ni Telegram real.
 *
 * Los umbrales de `stations.ts` son provisionales: las lecturas se construyen relativas a ellos.
 */
import type { Logger } from '@aws-lambda-powertools/logger';
import type { Metrics } from '@aws-lambda-powertools/metrics';
import type { Tracer } from '@aws-lambda-powertools/tracer';
import { describe, expect, it, vi } from 'vitest';
import { getStation } from '../../../packages/domain/src/stations.js';
import type { AlertState, DataSource } from '../../../packages/domain/src/types.js';
import { buildStateKey, type OutboxRecord, type StationRecord } from '../common/repositories.js';
import {
  processBatch,
  type EvaluateDeps,
  type StateChangedDetail,
} from '../evaluate/handler.js';
import { createHandler as createIngest } from '../ingest/handler.js';
import { handler as notifyHandler } from '../notify/handler.js';
import type { NotifyDeps } from '../notify/processNotification.js';

const RIOFRIO = getStation('2611700158');
const GRACIOSA = getStation('2636700098');
if (!RIOFRIO || !GRACIOSA) throw new Error('Faltan estaciones en el catálogo');

const QUEUE = 'https://sqs.test/evaluation';
const T0 = Date.parse('2025-01-16T12:00:00Z');
const HOUR = 3_600_000;

// ───────────────────────── Repositorio DynamoDB en memoria ─────────────────────────

type Item = Record<string, unknown>;

class InMemoryTable {
  private items = new Map<string, Item>();
  constructor(private readonly clock: () => number) {}

  private k(pk: string, sk: string): string {
    return `${pk}|${sk}`;
  }
  private live(pk: string, sk: string): Item | undefined {
    const item = this.items.get(this.k(pk, sk));
    if (!item) return undefined;
    const ttl = item['ttl'];
    if (typeof ttl === 'number' && ttl <= this.clock() / 1000) return undefined;
    return item;
  }

  seedSubscriber(municipio: string, chatId: string): void {
    this.items.set(this.k(`MUNICIPALITY#${municipio}`, `SUB#${chatId}`), {
      pk: `MUNICIPALITY#${municipio}`,
      sk: `SUB#${chatId}`,
      chatId,
      municipio,
      createdAt: this.clock(),
    });
  }

  async getStationState(stationId: string, source: DataSource): Promise<StationRecord | null> {
    const key = buildStateKey(stationId, source);
    const item = this.live(key.pk, key.sk);
    if (!item) return null;
    return {
      stationId,
      source,
      state: item['state'] as AlertState,
      levelCm: item['levelCm'] as number,
      lastTimestamp: item['lastTimestamp'] as number,
      dataFreshness: item['dataFreshness'] as StationRecord['dataFreshness'],
      municipio: item['municipio'] as string,
      updatedAt: item['updatedAt'] as number,
    };
  }

  /** Misma condición que `repositories.putStationState`. */
  async putStationState(record: StationRecord, prevTimestamp?: number): Promise<void> {
    const key = buildStateKey(record.stationId, record.source);
    const existing = this.live(key.pk, key.sk);
    const allowed =
      prevTimestamp === undefined
        ? existing === undefined
        : existing === undefined || existing['lastTimestamp'] === prevTimestamp;
    if (!allowed) {
      const err = new Error('The conditional request failed');
      err.name = 'ConditionalCheckFailedException';
      throw err;
    }
    this.items.set(this.k(key.pk, key.sk), {
      ...key,
      state: record.state,
      levelCm: record.levelCm,
      lastTimestamp: record.lastTimestamp,
      dataFreshness: record.dataFreshness,
      municipio: record.municipio,
      updatedAt: record.updatedAt,
    });
  }

  private readonly readingMarks = new Set<string>();
  readonly outbox = new Map<string, OutboxRecord & { status: 'pending' | 'published' }>();

  /** Replica `putStateChangeWithOutbox`: marca de lectura, estado previo y outbox, o nada. */
  async putStateChangeWithOutbox(input: {
    record: StationRecord;
    prevState: AlertState | null;
    event: StateChangedDetail;
    now: number;
  }): Promise<boolean> {
    const { record, prevState, event, now } = input;
    const mark = `${record.source}#${record.stationId}#${record.lastTimestamp}`;
    const key = buildStateKey(record.stationId, record.source);
    const existing = this.live(key.pk, key.sk);
    const stateOk = prevState === null ? existing === undefined : existing?.['state'] === prevState;
    if (this.readingMarks.has(mark) || !stateOk) return false;
    this.readingMarks.add(mark);
    this.items.set(this.k(key.pk, key.sk), {
      ...key,
      state: record.state,
      levelCm: record.levelCm,
      lastTimestamp: record.lastTimestamp,
      dataFreshness: record.dataFreshness,
      municipio: record.municipio,
      updatedAt: record.updatedAt,
    });
    this.outbox.set(`${record.source}#${event.eventId}`, {
      eventId: event.eventId,
      source: record.source,
      stationId: record.stationId,
      payload: event,
      createdAt: now,
      status: 'pending',
    });
    return true;
  }

  async listPendingOutbox(options: { stationId?: string } = {}): Promise<OutboxRecord[]> {
    return [...this.outbox.values()].filter(
      (o) => o.status === 'pending' && (!options.stationId || o.stationId === options.stationId),
    );
  }

  async markOutboxPublished(eventId: string, source: DataSource): Promise<boolean> {
    const rec = this.outbox.get(`${source}#${eventId}`);
    if (!rec || rec.status !== 'pending') return false;
    rec.status = 'published';
    return true;
  }

  async claimDelivery(eventId: string, chatId: string): Promise<boolean> {
    const key = this.k(`DELIVERY#${eventId}`, `CHAT#${chatId}`);
    if (this.items.has(key)) return false;
    this.items.set(key, { eventId });
    return true;
  }
  async releaseDelivery(eventId: string, chatId: string): Promise<void> {
    this.items.delete(this.k(`DELIVERY#${eventId}`, `CHAT#${chatId}`));
  }
  async listSubscribers(municipio: string): Promise<{ chatId: string }[]> {
    const pk = `MUNICIPALITY#${municipio}`;
    return [...this.items.values()]
      .filter((i) => i['pk'] === pk && String(i['sk']).startsWith('SUB#'))
      .map((i) => ({ chatId: i['chatId'] as string }));
  }
  async deleteSubscription(chatId: string, municipio: string): Promise<void> {
    this.items.delete(this.k(`MUNICIPALITY#${municipio}`, `SUB#${chatId}`));
    this.items.delete(this.k(`CHAT#${chatId}`, `MUNICIPALITY#${municipio}`));
  }
}

// ───────────────────────── Cableado del pipeline ─────────────────────────

function ideamRow(stationId: string, at: number, levelCm: number) {
  return {
    codigoestacion: stationId,
    codigosensor: '0230',
    // Socrata entrega fechas sin zona; el adaptador las interpreta como UTC.
    fechaobservacion: new Date(at).toISOString().replace('Z', ''),
    valorobservado: (levelCm / 100).toFixed(2),
    unidadmedida: 'm',
  };
}

/** Fixture con nivel constante `levelCm` en las últimas 3 h (sin tendencia de subida). */
function fixtureAt(now: number, levels: Record<string, number>): unknown[] {
  return Object.entries(levels).flatMap(([stationId, levelCm]) =>
    [3, 2, 1].map((h) => ideamRow(stationId, now - h * HOUR, levelCm)),
  );
}

function setup(subscribers: Record<string, string[]>) {
  let clock = T0;
  const now = () => clock;
  const table = new InMemoryTable(now);
  for (const [municipio, chats] of Object.entries(subscribers)) {
    for (const chatId of chats) table.seedSubscriber(municipio, chatId);
  }

  const queue: string[] = []; // SQS falsa ingest → evaluate
  const bus: StateChangedDetail[] = []; // bus `river-ddos` falso (evaluate → notify)
  const telegram: { chatId: string; text: string }[] = [];
  let fixtureRows: unknown[] = [];
  let eventSeq = 0;

  const silent = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  const ingest = createIngest({
    // Socrata caído: fuerza el camino de contingencia con fixtures.
    fetchFn: vi.fn(async () => {
      throw new Error('sin red');
    }) as unknown as typeof fetch,
    loadFixtures: async () => fixtureRows,
    sendMessage: async (_url, body) => {
      queue.push(body);
    },
    queueUrl: QUEUE,
    now,
    // Justificación: dobles mínimos con solo los métodos que usa el handler.
    logger: silent as unknown as Logger,
    metrics: { addMetric: vi.fn(), publishStoredMetrics: vi.fn() } as unknown as Metrics,
    tracer: { getSegment: vi.fn(() => undefined) } as unknown as Tracer,
  });

  const evaluateDeps: EvaluateDeps = {
    putReadings: async () => undefined,
    getStationState: (id, source) => table.getStationState(id, source),
    putStationState: (record, prev) => table.putStationState(record, prev),
    putStateChangeWithOutbox: (input) => table.putStateChangeWithOutbox(input),
    listPendingOutbox: (o) => table.listPendingOutbox(o),
    markOutboxPublished: (id, source) => table.markOutboxPublished(id, source),
    publishStateChanged: async (detail) => {
      bus.push(detail);
    },
    now,
    newEventId: () => `evt-${++eventSeq}`,
    logger: silent,
  };

  const notifyDeps: NotifyDeps = {
    repos: table,
    telegram: {
      sendMessage: async (chatId, text) => {
        telegram.push({ chatId, text });
        return { ok: true };
      },
    },
    sleep: async () => undefined,
    now,
    logger: silent,
  };

  /** Drena la cola hacia evaluate y el bus hacia notify, como harían SQS y EventBridge. */
  async function drain(): Promise<void> {
    const messages = queue.splice(0);
    await processBatch(
      { Records: messages.map((body, i) => ({ messageId: `m${i}`, body })) },
      evaluateDeps,
    );
    const events = bus.splice(0);
    // Cada evento llega a notify dentro de un sobre EventBridge → SQS: `{ detail }`.
    await notifyHandler(
      { Records: events.map((detail, i) => ({ messageId: `e${i}`, body: JSON.stringify({ detail }) })) },
      notifyDeps,
    );
  }

  return {
    table,
    queue,
    telegram,
    drain,
    ingest,
    setFixture: (rows: unknown[]) => {
      fixtureRows = rows;
    },
    advance: (ms: number) => {
      clock += ms;
    },
    clock: now,
  };
}

const ALTA_RIOFRIO = RIOFRIO.thresholds.alertaCm + 100;
const ALTA_GRACIOSA = GRACIOSA.thresholds.alertaCm + 100;

describe('pipeline ingest (fixture) → evaluate → notify', () => {
  it('un cambio de estado produce exactamente un mensaje por suscriptor (Req 4.6, 7.1)', async () => {
    const p = setup({ Riofrío: ['111', '222'], Bugalagrande: ['333'], 'Tuluá': ['999'] });
    p.setFixture(fixtureAt(T0, { [RIOFRIO.stationId]: ALTA_RIOFRIO, [GRACIOSA.stationId]: ALTA_GRACIOSA }));

    const result = await p.ingest();
    expect(result).toMatchObject({ usedFixtures: true, published: 2, rejected: 0 });
    await p.drain();

    // Un mensaje por suscriptor de los municipios de cada estación (incluye Tuluá por
    // `notifyMunicipios`, Req 3.1); cada chat una sola vez.
    const porChat = p.telegram.map((m) => m.chatId).sort();
    expect(porChat).toEqual(['111', '222', '333', '999']);
    for (const m of p.telegram) {
      expect(m.text).toContain('estado Alerta');
      expect(m.text).not.toContain('SIMULACIÓN');
    }
    expect(p.telegram.find((m) => m.chatId === '333')?.text).toContain(`${ALTA_GRACIOSA} cm`);

    // El estado quedó persistido para la fuente real (Req 3.1).
    const state = await p.table.getStationState(RIOFRIO.stationId, 'ideam');
    expect(state).toMatchObject({ state: 'alerta', levelCm: ALTA_RIOFRIO, lastTimestamp: T0 - HOUR });
    expect(await p.table.getStationState(RIOFRIO.stationId, 'simulation')).toBeNull();
  });

  it('re-ejecutar el mismo fixture no produce un segundo mensaje (Req 1.4, 3.1, 8.1)', async () => {
    const p = setup({ Riofrío: ['111', '222'], Bugalagrande: ['333'] });
    p.setFixture(fixtureAt(T0, { [RIOFRIO.stationId]: ALTA_RIOFRIO, [GRACIOSA.stationId]: ALTA_GRACIOSA }));

    await p.ingest();
    await p.drain();
    expect(p.telegram).toHaveLength(3);

    // Misma lectura, ejecución posterior: evaluate la descarta por lastTimestamp.
    p.advance(HOUR);
    await p.ingest();
    expect(p.queue).toHaveLength(2);
    await p.drain();
    expect(p.telegram).toHaveLength(3);
  });

  it('la reentrega del mismo mensaje SQS y del mismo evento del bus no duplica mensajes (Req 8.1)', async () => {
    const p = setup({ Riofrío: ['111', '222'] });
    p.setFixture(fixtureAt(T0, { [RIOFRIO.stationId]: ALTA_RIOFRIO }));
    await p.ingest();
    const [body] = p.queue;
    if (!body) throw new Error('ingest no publicó');

    // SQS entrega el mismo mensaje dos veces antes de que se evalúe.
    p.queue.push(body);
    await p.drain();
    expect(p.telegram).toHaveLength(2);

    // EventBridge/SQS reentrega el mismo evento ya notificado: reutiliza el eventId existente.
    const detail: StateChangedDetail = {
      eventId: 'evt-1',
      stationId: RIOFRIO.stationId,
      municipio: RIOFRIO.municipio,
      estadoAnterior: 'normal',
      estadoNuevo: 'alerta',
      nivelCm: ALTA_RIOFRIO,
      timestamp: T0 - HOUR,
      dataSource: 'ideam',
    };
    await notifyHandler(
      { Records: [{ messageId: 'r', body: JSON.stringify({ detail }) }] },
      {
        repos: p.table,
        telegram: {
          sendMessage: async (chatId, text) => {
            p.telegram.push({ chatId, text });
            return { ok: true };
          },
        },
        sleep: async () => undefined,
        now: p.clock,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    );
    expect(p.telegram).toHaveLength(2);
  });

  it('un cambio de estado posterior sí notifica de nuevo (la deduplicación no sobre-bloquea)', async () => {
    const p = setup({ Riofrío: ['111'] });
    p.setFixture(fixtureAt(T0, { [RIOFRIO.stationId]: ALTA_RIOFRIO }));
    await p.ingest();
    await p.drain();
    expect(p.telegram).toHaveLength(1);

    // Nueva lectura más reciente y bajo vigilancia: alerta → normal.
    p.advance(6 * HOUR);
    const normal = Math.floor(RIOFRIO.thresholds.vigilanciaCm / 2);
    p.setFixture(fixtureAt(p.clock(), { [RIOFRIO.stationId]: normal }));
    await p.ingest();
    await p.drain();

    expect(p.telegram).toHaveLength(2);
    expect(p.telegram[1]?.text).toContain('estado Normal');
  });
});
