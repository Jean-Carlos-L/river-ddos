import type { Logger } from '@aws-lambda-powertools/logger';
import type { Metrics } from '@aws-lambda-powertools/metrics';
import type { Tracer } from '@aws-lambda-powertools/tracer';
import { describe, expect, it, vi } from 'vitest';
import { STATIONS } from '../../../packages/domain/src/stations.js';
import { createHandler, type EvaluationMessage } from './handler.js';

const NOW = Date.parse('2025-01-15T12:00:00Z');
const QUEUE = 'https://sqs.test/queue';
const [A, B] = STATIONS;
if (!A || !B) throw new Error('El catálogo debe tener al menos dos estaciones');

function row(stationId: string, iso: string, value: string, sensorId = '0230') {
  return {
    codigoestacion: stationId,
    codigosensor: sensorId,
    fechaobservacion: iso,
    valorobservado: value,
    unidadmedida: 'm',
  };
}

const validRows = [
  row(A.stationId, '2025-01-15T09:00:00.000', '3.50'),
  row(A.stationId, '2025-01-15T10:00:00.000', '3.60'),
  row(B.stationId, '2025-01-15T10:00:00.000', '2.10'),
];

function setup(opts: {
  fetchFn?: typeof fetch;
  fixtures?: unknown[] | Error;
}) {
  const sent: { queueUrl: string; body: EvaluationMessage }[] = [];
  const sendMessage = vi.fn(async (queueUrl: string, body: string) => {
    sent.push({ queueUrl, body: JSON.parse(body) as EvaluationMessage });
  });
  const loadFixtures = vi.fn(async () => {
    if (opts.fixtures instanceof Error) throw opts.fixtures;
    return opts.fixtures ?? [];
  });
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const metrics = { addMetric: vi.fn(), publishStoredMetrics: vi.fn() };
  const tracer = { getSegment: vi.fn(() => undefined) };
  const handler = createHandler({
    fetchFn: opts.fetchFn ?? (vi.fn() as unknown as typeof fetch),
    sendMessage,
    loadFixtures,
    now: () => NOW,
    queueUrl: QUEUE,
    // Justificación: dobles mínimos con solo los métodos que usa el handler.
    logger: log as unknown as Logger,
    metrics: metrics as unknown as Metrics,
    tracer: tracer as unknown as Tracer,
  });
  return { handler, sent, sendMessage, loadFixtures, log, metrics };
}

const okResponse = (body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

describe('ingest handler', () => {
  it('publica un mensaje SQS por estación con sus lecturas (Socrata válido)', async () => {
    const fetchFn = okResponse(validRows);
    const { handler, sent, loadFixtures } = setup({ fetchFn });

    const result = await handler();

    expect(result).toEqual({ usedFixtures: false, published: 2, rejected: 0 });
    expect(loadFixtures).not.toHaveBeenCalled();
    expect(sent).toHaveLength(2);
    expect(sent.every((m) => m.queueUrl === QUEUE)).toBe(true);
    const msgA = sent.find((m) => m.body.stationId === A.stationId)?.body;
    const msgB = sent.find((m) => m.body.stationId === B.stationId)?.body;
    expect(msgA).toMatchObject({ source: 'ideam', ingestedAt: NOW });
    expect(msgA?.readings.map((r) => r.levelCm)).toEqual([350, 360]);
    expect(msgB?.readings).toHaveLength(1);
    expect(msgB?.readings[0]).toMatchObject({ stationId: B.stationId, levelCm: 210, source: 'ideam' });
  });

  it('consulta Socrata con la ventana de 26 h y las estaciones del catálogo', async () => {
    const fetchFn = okResponse(validRows);
    const { handler } = setup({ fetchFn });
    await handler();
    const url = String((vi.mocked(fetchFn).mock.calls[0] ?? [])[0]);
    expect(url).toContain('bdmn-sqnh.json');
    const where = new URL(url).searchParams.get('$where') ?? '';
    expect(where).toContain(A.stationId);
    expect(where).toContain(B.stationId);
    expect(where).toContain('2025-01-14T10:00:00.000');
  });

  it('usa fixtures cuando Socrata falla por error de red/timeout', async () => {
    const fetchFn = vi.fn(async () => {
      throw new DOMException('timeout', 'TimeoutError');
    }) as unknown as typeof fetch;
    const { handler, sent, loadFixtures, log } = setup({ fetchFn, fixtures: validRows });

    const result = await handler();

    expect(loadFixtures).toHaveBeenCalledOnce();
    expect(result).toEqual({ usedFixtures: true, published: 2, rejected: 0 });
    expect(sent).toHaveLength(2);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('fixtures'),
      expect.objectContaining({ error: expect.any(String) }),
    );
  });

  it('usa fixtures cuando Socrata responde con error HTTP', async () => {
    const fetchFn = vi.fn(async () => new Response('boom', { status: 503 })) as unknown as typeof fetch;
    const { handler, sent, loadFixtures } = setup({ fetchFn, fixtures: validRows });

    const result = await handler();

    expect(loadFixtures).toHaveBeenCalledOnce();
    expect(result.usedFixtures).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it('descarta registros inválidos sin interrumpir el lote', async () => {
    const rows = [
      row(A.stationId, '2025-01-15T09:00:00.000', '3.50'),
      row(A.stationId, '2025-01-15T10:00:00.000', '-1'),
      row(A.stationId, 'no-es-fecha', '3.00'),
      row(A.stationId, '2025-01-16T10:00:00.000', '3.00'),
      row('9999999999', '2025-01-15T10:00:00.000', '3.00'),
      null,
      row(B.stationId, '2025-01-15T10:00:00.000', '2.10'),
    ];
    const { handler, sent, log } = setup({ fetchFn: okResponse(rows) });

    const result = await handler();

    expect(result).toEqual({ usedFixtures: false, published: 2, rejected: 5 });
    expect(sent.find((m) => m.body.stationId === A.stationId)?.body.readings).toHaveLength(1);
    expect(sent.find((m) => m.body.stationId === B.stationId)?.body.readings).toHaveLength(1);
    const rejections = log.warn.mock.calls.filter(([msg]) => String(msg).includes('rechazado'));
    expect(rejections).toHaveLength(5);
  });

  it('no publica y registra alerta operacional si no hay lecturas válidas', async () => {
    const { handler, sendMessage, log } = setup({ fetchFn: okResponse([]) });

    const result = await handler();

    expect(result).toEqual({ usedFixtures: false, published: 0, rejected: 0 });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledWith(
      expect.stringContaining('Alerta operacional'),
      expect.objectContaining({ usedFixtures: false }),
    );
  });

  it('con una estación sin lecturas publica solo la otra y avisa de la faltante', async () => {
    const rows = [row(A.stationId, '2025-01-15T09:00:00.000', '3.50')];
    const { handler, sent, log } = setup({ fetchFn: okResponse(rows) });

    const result = await handler();

    expect(result.published).toBe(1);
    expect(sent.map((m) => m.body.stationId)).toEqual([A.stationId]);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('sin lecturas'),
      expect.objectContaining({ stationId: B.stationId }),
    );
  });

  it('propaga el error si Socrata y los fixtures fallan', async () => {
    const fetchFn = vi.fn(async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
    const { handler, sendMessage } = setup({ fetchFn, fixtures: new Error('sin fixture') });

    await expect(handler()).rejects.toThrow('sin fixture');
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
