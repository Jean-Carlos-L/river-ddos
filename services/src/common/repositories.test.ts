import { ConditionalCheckFailedException, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { describe, expect, it, vi } from 'vitest';
import {
  claimDelivery,
  deleteSubscription,
  getProcessedEvent,
  getSubscribersByMunicipality,
  listPendingOutbox,
  markOutboxPublished,
  putStateChangeWithOutbox,
  putProcessedEvent,
  putStationState,
  releaseDelivery,
  listSubscribers,
  subscribe,
  unsubscribeChat,
  buildSeriesKey,
  putReadings,
  queryReadings,
  type StationRecord,
} from './repositories.js';

function makeDeps(send: ReturnType<typeof vi.fn>) {
  return {
    // Justificación: el doble solo implementa `send`, única función que usa repositories.ts.
    client: { send } as unknown as DynamoDBDocumentClient,
    tableName: 'test-table',
  };
}

const record: StationRecord = {
  stationId: '26137010',
  source: 'ideam',
  state: 'vigilancia',
  levelCm: 350,
  lastTimestamp: 1_700_000_000_000,
  dataFreshness: 'fresh',
  municipio: 'Riofrío',
  updatedAt: 1_700_000_100_000,
};

describe('putStationState', () => {
  it('escribe con ConditionExpression attribute_not_exists(sk) y claves aisladas por fuente', async () => {
    const send = vi.fn().mockResolvedValue({});
    await putStationState(record, undefined, makeDeps(send));

    expect(send).toHaveBeenCalledTimes(1);
    const cmd = send.mock.calls[0]![0] as PutCommand;
    expect(cmd).toBeInstanceOf(PutCommand);
    expect(cmd.input.TableName).toBe('test-table');
    expect(cmd.input.ConditionExpression).toBe('attribute_not_exists(sk)');
    expect(cmd.input.Item).toMatchObject({
      pk: 'STATION#26137010',
      sk: 'STATE#ideam',
      state: 'vigilancia',
      levelCm: 350,
    });
  });

  it('con prevTimestamp permite actualizar si la lectura previa coincide', async () => {
    const send = vi.fn().mockResolvedValue({});
    await putStationState(record, 123, makeDeps(send));
    const cmd = send.mock.calls[0]![0] as PutCommand;
    expect(cmd.input.ConditionExpression).toBe('attribute_not_exists(sk) OR lastTimestamp = :prevTs');
    expect(cmd.input.ExpressionAttributeValues).toEqual({ ':prevTs': 123 });
  });

  it('propaga ConditionalCheckFailedException para que el llamador la trate como éxito', async () => {
    const err = new ConditionalCheckFailedException({
      message: 'condition failed',
      $metadata: {},
    });
    const send = vi.fn().mockRejectedValue(err);
    await expect(putStationState(record, undefined, makeDeps(send))).rejects.toMatchObject({
      name: 'ConditionalCheckFailedException',
    });
  });
});

describe('getSubscribersByMunicipality', () => {
  it('consulta por pk del municipio y prefijo SUB# y mapea los ítems', async () => {
    const send = vi.fn().mockResolvedValue({
      Items: [
        { chatId: '111', municipio: 'Tuluá', createdAt: 1 },
        { chatId: '222', municipio: 'Tuluá', createdAt: 2 },
      ],
    });
    const subs = await getSubscribersByMunicipality('Tuluá', makeDeps(send));

    const cmd = send.mock.calls[0]![0] as QueryCommand;
    expect(cmd).toBeInstanceOf(QueryCommand);
    expect(cmd.input.ExpressionAttributeValues).toEqual({
      ':pk': 'MUNICIPALITY#Tuluá',
      ':prefix': 'SUB#',
    });
    expect(subs).toEqual([
      { chatId: '111', municipio: 'Tuluá', createdAt: 1 },
      { chatId: '222', municipio: 'Tuluá', createdAt: 2 },
    ]);
  });

  it('sigue la paginación con LastEvaluatedKey', async () => {
    const lastKey = { pk: 'MUNICIPALITY#Tuluá', sk: 'SUB#111' };
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        Items: [{ chatId: '111', municipio: 'Tuluá', createdAt: 1 }],
        LastEvaluatedKey: lastKey,
      })
      .mockResolvedValueOnce({ Items: [{ chatId: '222', municipio: 'Tuluá', createdAt: 2 }] });
    const subs = await getSubscribersByMunicipality('Tuluá', makeDeps(send));

    expect(send).toHaveBeenCalledTimes(2);
    expect((send.mock.calls[1]![0] as QueryCommand).input.ExclusiveStartKey).toEqual(lastKey);
    expect(subs.map((s) => s.chatId)).toEqual(['111', '222']);
  });

  it('devuelve lista vacía si no hay ítems', async () => {
    const send = vi.fn().mockResolvedValue({});
    expect(await getSubscribersByMunicipality('Andalucía', makeDeps(send))).toEqual([]);
  });
});

describe('deleteSubscription', () => {
  it('elimina en una transacción el ítem SUB# y el inverso CHAT#', async () => {
    const send = vi.fn().mockResolvedValue({});
    await deleteSubscription('999', 'Bugalagrande', makeDeps(send));

    const cmd = send.mock.calls[0]![0] as TransactWriteCommand;
    expect(cmd).toBeInstanceOf(TransactWriteCommand);
    const items = cmd.input.TransactItems!;
    expect(items).toHaveLength(2);
    expect(items[0]!.Delete!.Key).toEqual({ pk: 'MUNICIPALITY#Bugalagrande', sk: 'SUB#999' });
    expect(items[1]!.Delete!.Key).toEqual({ pk: 'CHAT#999', sk: 'MUNICIPALITY#Bugalagrande' });
    expect(items[0]!.Delete!.TableName).toBe('test-table');
  });
});

describe('subscribe / unsubscribeChat / listSubscribers', () => {
  it('subscribe hace upsert idempotente del ítem SUB# y del ítem inverso CHAT# en una transacción', async () => {
    const send = vi.fn().mockResolvedValue({});
    await subscribe('999', 'Riofrío', 1_700_000_000_000, makeDeps(send));
    const cmd = send.mock.calls[0]![0] as TransactWriteCommand;
    expect(cmd).toBeInstanceOf(TransactWriteCommand);
    const items = cmd.input.TransactItems!;
    expect(items).toHaveLength(2);
    expect(items[0]!.Update!.Key).toEqual({ pk: 'MUNICIPALITY#Riofrío', sk: 'SUB#999' });
    expect(items[1]!.Update!.Key).toEqual({ pk: 'CHAT#999', sk: 'MUNICIPALITY#Riofrío' });
    for (const item of items) {
      expect(item.Update!.UpdateExpression).toContain('createdAt = if_not_exists(createdAt, :now)');
      expect(item.Update!.ExpressionAttributeValues).toEqual({
        ':chatId': '999',
        ':municipio': 'Riofrío',
        ':now': 1_700_000_000_000,
      });
    }
  });
  it('unsubscribeChat borra ambos ítems de cada suscripción y devuelve el conteo', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        Items: [
          { chatId: '999', municipio: 'Riofrío' },
          { chatId: '999', municipio: 'Tuluá' },
        ],
      })
      .mockResolvedValueOnce({});
    const n = await unsubscribeChat('999', makeDeps(send));
    expect(n).toBe(2);
    const query = send.mock.calls[0]![0] as QueryCommand;
    expect(query.input.ExpressionAttributeValues).toEqual({ ':pk': 'CHAT#999' });
    const tx = send.mock.calls[1]![0] as TransactWriteCommand;
    expect(tx.input.TransactItems!.map((i) => i.Delete!.Key)).toEqual([
      { pk: 'MUNICIPALITY#Riofrío', sk: 'SUB#999' },
      { pk: 'CHAT#999', sk: 'MUNICIPALITY#Riofrío' },
      { pk: 'MUNICIPALITY#Tuluá', sk: 'SUB#999' },
      { pk: 'CHAT#999', sk: 'MUNICIPALITY#Tuluá' },
    ]);
  });
  it('unsubscribeChat sin suscripciones devuelve 0 y no escribe', async () => {
    const send = vi.fn().mockResolvedValue({});
    expect(await unsubscribeChat('999', makeDeps(send))).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('unsubscribeChat pagina la consulta y parte las transacciones en lotes de 25', async () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ municipio: `M${i}` }));
    const send = vi
      .fn()
      .mockResolvedValueOnce({ Items: mk(20), LastEvaluatedKey: { pk: 'CHAT#9', sk: 'x' } })
      .mockResolvedValueOnce({ Items: mk(10).map((m) => ({ municipio: `${m.municipio}b` })) })
      .mockResolvedValue({});
    expect(await unsubscribeChat('9', makeDeps(send))).toBe(30);
    expect(send).toHaveBeenCalledTimes(4);
    expect((send.mock.calls[2]![0] as TransactWriteCommand).input.TransactItems).toHaveLength(50);
    expect((send.mock.calls[3]![0] as TransactWriteCommand).input.TransactItems).toHaveLength(10);
  });
  it('listSubscribers consulta SUB# del municipio', async () => {
    const send = vi.fn().mockResolvedValue({ Items: [{ chatId: '1', municipio: 'Tuluá', createdAt: 5 }] });
    expect(await listSubscribers('Tuluá', makeDeps(send))).toEqual([
      { chatId: '1', municipio: 'Tuluá', createdAt: 5 },
    ]);
  });
});
describe('putProcessedEvent / getProcessedEvent', () => {
  it('guarda el TTL en segundos tal como se recibe, y processedAt en ms', async () => {
    const send = vi.fn().mockResolvedValue({});
    const now = 1_700_000_000_000;
    const ttlSeconds = Math.floor(now / 1000) + 24 * 60 * 60;
    await putProcessedEvent('evt-1', ttlSeconds, now, makeDeps(send));

    const cmd = send.mock.calls[0]![0] as PutCommand;
    expect(cmd).toBeInstanceOf(PutCommand);
    expect(cmd.input.Item).toEqual({
      pk: 'PROCESSED_EVENT#evt-1',
      sk: 'DEDUP',
      processedAt: now,
      ttl: 1_700_086_400,
    });
  });

  it('getProcessedEvent devuelve true si existe el ítem y false si no', async () => {
    const found = vi.fn().mockResolvedValue({ Item: { pk: 'x' } });
    const missing = vi.fn().mockResolvedValue({});
    expect(await getProcessedEvent('evt-1', makeDeps(found))).toBe(true);
    expect(await getProcessedEvent('evt-2', makeDeps(missing))).toBe(false);
    expect((found.mock.calls[0]![0] as GetCommand).input.Key).toEqual({
      pk: 'PROCESSED_EVENT#evt-1',
      sk: 'DEDUP',
    });
  });
});

describe('outbox', () => {
  const event = {
    eventId: 'evt-1',
    stationId: '26137010',
    municipio: 'Riofrío',
    estadoAnterior: 'normal' as const,
    estadoNuevo: 'vigilancia' as const,
    nivelCm: 350,
    timestamp: 1_700_000_000_000,
    dataSource: 'ideam' as const,
  };
  const input = { record, prevState: 'normal' as const, event, now: 1_700_000_200_000 };

  it('putStateChangeWithOutbox escribe lectura, estado condicionado y outbox pending en una transacción', async () => {
    const send = vi.fn().mockResolvedValue({});
    expect(await putStateChangeWithOutbox(input, makeDeps(send))).toBe(true);

    const cmd = send.mock.calls[0]![0] as TransactWriteCommand;
    expect(cmd).toBeInstanceOf(TransactWriteCommand);
    const [reading, state, outbox] = cmd.input.TransactItems!;
    expect(reading!.Put!.Item).toMatchObject({ pk: 'READING#ideam#26137010#1700000000000' });
    expect(reading!.Put!.ConditionExpression).toBe('attribute_not_exists(pk)');
    expect(state!.Update!.Key).toEqual({ pk: 'STATION#26137010', sk: 'STATE#ideam' });
    expect(state!.Update!.ConditionExpression).toBe('#state = :prevState');
    expect(state!.Update!.ExpressionAttributeValues).toMatchObject({
      ':prevState': 'normal',
      ':state': 'vigilancia',
    });
    expect(outbox!.Put!.Item).toMatchObject({
      pk: 'OUTBOX#ideam#evt-1',
      status: 'pending',
      payload: event,
      createdAt: input.now,
    });
    expect(outbox!.Put!.ConditionExpression).toBe('attribute_not_exists(pk)');
  });

  it('sin estado previo exige que el ítem de estado no exista', async () => {
    const send = vi.fn().mockResolvedValue({});
    await putStateChangeWithOutbox({ ...input, prevState: null }, makeDeps(send));
    const upd = (send.mock.calls[0]![0] as TransactWriteCommand).input.TransactItems![1]!.Update!;
    expect(upd.ConditionExpression).toBe('attribute_not_exists(pk)');
    expect(upd.ExpressionAttributeValues).not.toHaveProperty(':prevState');
  });

  it('usa claves con prefijo propio para simulación', async () => {
    const send = vi.fn().mockResolvedValue({});
    await putStateChangeWithOutbox(
      {
        ...input,
        record: { ...record, source: 'simulation' },
        event: { ...event, dataSource: 'simulation' },
      },
      makeDeps(send),
    );
    const items = (send.mock.calls[0]![0] as TransactWriteCommand).input.TransactItems!;
    expect(items[0]!.Put!.Item!['pk']).toBe('READING#simulation#26137010#1700000000000');
    expect(items[1]!.Update!.Key).toEqual({ pk: 'STATION#26137010', sk: 'STATE#simulation' });
    expect(items[2]!.Put!.Item!['pk']).toBe('OUTBOX#simulation#evt-1');
  });

  it('rechaza un evento cuya fuente no coincide con la del estado', async () => {
    const send = vi.fn();
    await expect(
      putStateChangeWithOutbox(
        { ...input, event: { ...event, dataSource: 'simulation' } },
        makeDeps(send),
      ),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('devuelve false si una condición falla (lectura duplicada) y propaga otros errores', async () => {
    const cancelled = new TransactionCanceledException({
      message: 'cancelled',
      $metadata: {},
      CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }, { Code: 'None' }],
    });
    expect(
      await putStateChangeWithOutbox(input, makeDeps(vi.fn().mockRejectedValue(cancelled))),
    ).toBe(false);
    await expect(
      putStateChangeWithOutbox(input, makeDeps(vi.fn().mockRejectedValue(new Error('boom')))),
    ).rejects.toThrow('boom');
  });

  it('listPendingOutbox filtra por status pending, pagina y mapea', async () => {
    const item = (id: string) => ({
      eventId: id,
      source: 'ideam',
      stationId: '26137010',
      payload: { ...event, eventId: id },
      createdAt: 5,
    });
    const send = vi
      .fn()
      .mockResolvedValueOnce({ Items: [item('a')], LastEvaluatedKey: { pk: 'x', sk: 'y' } })
      .mockResolvedValueOnce({ Items: [item('b')] });
    const res = await listPendingOutbox({ stationId: '26137010' }, makeDeps(send));

    expect(res.map((r) => r.eventId)).toEqual(['a', 'b']);
    const cmd = send.mock.calls[0]![0] as ScanCommand;
    expect(cmd).toBeInstanceOf(ScanCommand);
    expect(cmd.input.ExpressionAttributeValues).toMatchObject({
      ':prefix': 'OUTBOX#',
      ':pending': 'pending',
      ':stationId': '26137010',
    });
    expect((send.mock.calls[1]![0] as ScanCommand).input.ExclusiveStartKey).toEqual({
      pk: 'x',
      sk: 'y',
    });
  });

  it('markOutboxPublished condiciona a status = pending y devuelve false si ya estaba publicado', async () => {
    const ok = vi.fn().mockResolvedValue({});
    expect(await markOutboxPublished('evt-1', 'ideam', 9, makeDeps(ok))).toBe(true);
    const cmd = ok.mock.calls[0]![0] as UpdateCommand;
    expect(cmd.input.Key).toEqual({ pk: 'OUTBOX#ideam#evt-1', sk: 'EVENT' });
    expect(cmd.input.ConditionExpression).toBe('#status = :pending');

    const failed = vi
      .fn()
      .mockRejectedValue(new ConditionalCheckFailedException({ message: 'x', $metadata: {} }));
    expect(await markOutboxPublished('evt-1', 'ideam', 9, makeDeps(failed))).toBe(false);
  });
});

describe('claimDelivery / releaseDelivery', () => {
  it('reclama con Put condicional attribute_not_exists y devuelve true', async () => {
    const send = vi.fn().mockResolvedValue({});
    expect(await claimDelivery('evt-1', '123', makeDeps(send))).toBe(true);
    const cmd = send.mock.calls[0]![0] as PutCommand;
    expect(cmd).toBeInstanceOf(PutCommand);
    expect(cmd.input.ConditionExpression).toBe('attribute_not_exists(pk)');
    expect(cmd.input.Item).toMatchObject({ pk: 'DELIVERY#evt-1', sk: 'CHAT#123' });
  });
  it('devuelve false si el reclamo ya existía', async () => {
    const send = vi
      .fn()
      .mockRejectedValue(new ConditionalCheckFailedException({ message: 'x', $metadata: {} }));
    expect(await claimDelivery('evt-1', '123', makeDeps(send))).toBe(false);
  });
  it('propaga errores distintos de la condición', async () => {
    const boom = new Error('throttled');
    const send = vi.fn().mockRejectedValue(boom);
    await expect(claimDelivery('evt-1', '123', makeDeps(send))).rejects.toBe(boom);
  });
  it('releaseDelivery borra el reclamo para que el reintento pueda volver a reclamar', async () => {
    const send = vi.fn().mockResolvedValue({});
    await releaseDelivery('evt-1', '123', makeDeps(send));
    const cmd = send.mock.calls[0]![0] as DeleteCommand;
    expect(cmd).toBeInstanceOf(DeleteCommand);
    expect(cmd.input.Key).toEqual({ pk: 'DELIVERY#evt-1', sk: 'CHAT#123' });
  });
});

describe('buildSeriesKey / queryReadings / putReadings', () => {
  it('usa claves distintas para ideam y simulation de la misma estación y marca', () => {
    const a = buildSeriesKey('26137010', 'ideam', 1_700_000_000_000);
    const b = buildSeriesKey('26137010', 'simulation', 1_700_000_000_000);
    expect(a.pk).not.toBe(b.pk);
    expect(a.sk).toBe(b.sk);
  });

  it('el orden lexicográfico de sk coincide con el cronológico', () => {
    const stamps = [0, 9, 10, 999, 1_000, 86_400_000, 1_699_999_999_999, 1_700_000_000_000];
    const sks = stamps.map((t) => buildSeriesKey('s', 'ideam', t).sk);
    expect([...sks].sort()).toEqual(sks);
  });

  it('rechaza marcas de tiempo inválidas', () => {
    expect(() => buildSeriesKey('s', 'ideam', -1)).toThrow();
    expect(() => buildSeriesKey('s', 'ideam', 1.5)).toThrow();
  });

  it('queryReadings usa QueryCommand con BETWEEN y nunca ScanCommand', async () => {
    const send = vi.fn().mockResolvedValue({ Items: [] });
    await queryReadings('26137010', 'ideam', 1_000, 2_000, makeDeps(send));
    expect(send).toHaveBeenCalledTimes(1);
    const cmd = send.mock.calls[0]![0];
    expect(cmd).toBeInstanceOf(QueryCommand);
    expect(cmd).not.toBeInstanceOf(ScanCommand);
    expect(cmd.input.KeyConditionExpression).toContain('BETWEEN');
    expect(cmd.input.ExpressionAttributeValues).toEqual({
      ':pk': 'SERIES#ideam#26137010',
      ':from': buildSeriesKey('26137010', 'ideam', 1_000).sk,
      ':to': buildSeriesKey('26137010', 'ideam', 2_000).sk,
    });
  });

  it('queryReadings consulta con la clave de la fuente pedida', async () => {
    const send = vi.fn().mockResolvedValue({ Items: [] });
    await queryReadings('26137010', 'simulation', 1, 2, makeDeps(send));
    expect(send.mock.calls[0]![0].input.ExpressionAttributeValues[':pk']).toBe(
      'SERIES#simulation#26137010',
    );
  });

  it('queryReadings pagina con LastEvaluatedKey y conserva el orden', async () => {
    const item = (t: number) => ({ sensorId: 'x', timestamp: t, levelCm: t / 10 });
    const send = vi
      .fn()
      .mockResolvedValueOnce({ Items: [item(10), item(20)], LastEvaluatedKey: { pk: 'p', sk: 's' } })
      .mockResolvedValueOnce({ Items: [item(30)] });
    const out = await queryReadings('s1', 'ideam', 0, 100, makeDeps(send));
    expect(out.map((r) => r.timestamp)).toEqual([10, 20, 30]);
    expect(out.every((r) => r.source === 'ideam' && r.stationId === 's1')).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0].input.ExclusiveStartKey).toEqual({ pk: 'p', sk: 's' });
    expect(send.mock.calls.every((c) => c[0] instanceof QueryCommand)).toBe(true);
  });

  it('putReadings escribe claves distintas por fuente con TTL de 7 días', async () => {
    const send = vi.fn().mockResolvedValue({});
    const base = { stationId: '26137010', sensorId: 'x', timestamp: 1_700_000_000_000, levelCm: 100 };
    const now = 1_700_000_100_000;
    await putReadings(
      [
        { ...base, source: 'ideam' },
        { ...base, source: 'simulation' },
      ],
      now,
      makeDeps(send),
    );
    const cmd = send.mock.calls[0]![0];
    expect(cmd).toBeInstanceOf(BatchWriteCommand);
    const items = cmd.input.RequestItems['test-table'].map(
      (w: { PutRequest: { Item: Record<string, unknown> } }) => w.PutRequest.Item,
    );
    expect(items.map((i: Record<string, unknown>) => i['pk']).sort()).toEqual([
      'SERIES#ideam#26137010',
      'SERIES#simulation#26137010',
    ]);
    expect(items[0].ttl).toBe(Math.floor(now / 1000) + 7 * 24 * 60 * 60);
  });
});
