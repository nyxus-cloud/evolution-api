import {
  describePersistError,
  insertManyResilient,
  missingMessageColumns,
} from '@api/integrations/channel/whatsapp/helpers/messagePersistence.helper';
import { getContentType } from 'baileys';
import { describe, expect, it } from 'vitest';

import { historyNotice, prepareRow, SECRET, selectStorable, textMessage } from '../utils/history-batch';

describe('missingMessageColumns', () => {
  it('accepts a prepared text message', () => {
    expect(missingMessageColumns(prepareRow(textMessage('X'), 'inst'))).toEqual([]);
  });

  it('reports messageType for a messageHistoryNotice, which getContentType does not map', () => {
    expect(getContentType(historyNotice('N').message)).toBeUndefined();
    expect(missingMessageColumns(prepareRow(historyNotice('N'), 'inst'))).toEqual(['messageType']);
  });

  it('reports every missing required column', () => {
    expect(missingMessageColumns({})).toEqual([
      'key',
      'messageType',
      'message',
      'messageTimestamp',
      'source',
      'instanceId',
    ]);
  });
});

describe('history batch selection', () => {
  it('skips notice and protocol-only messages and keeps the rest', () => {
    const { rows, skipped } = selectStorable('inst');

    expect(rows.map((row) => row.key.id)).toEqual(['A1', 'A2', 'A3', 'A4']);
    expect(skipped).toEqual({
      'messageType missing [messageContextInfo+messageHistoryNotice]': 1,
      'messageType missing [messageContextInfo+senderKeyDistributionMessage]': 1,
    });
  });
});

describe('describePersistError', () => {
  it('names class, code and field without the message text', () => {
    const validation = Object.assign(
      new Error(
        `Invalid invocation: { data: [{ message: { conversation: "${SECRET}" } }] }\nArgument \`messageType\` is missing.`,
      ),
      { name: 'PrismaClientValidationError' },
    );
    const tooLong = Object.assign(new Error(`value ${SECRET} too long`), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2000',
      meta: { column_name: 'pushName' },
    });

    expect(describePersistError(validation)).toBe('PrismaClientValidationError (messageType)');
    expect(describePersistError(tooLong)).toBe('PrismaClientKnownRequestError P2000 (pushName)');
    expect(describePersistError(validation)).not.toContain(SECRET);
  });
});

describe('insertManyResilient', () => {
  const fakeTable = (isBad: (row: { id: string }) => boolean) => {
    const saved: string[] = [];
    let calls = 0;

    const insert = async (rows: { id: string }[]) => {
      calls += 1;
      if (rows.some(isBad)) {
        throw Object.assign(new Error(`row ${SECRET}`), { name: 'PrismaClientValidationError' });
      }
      saved.push(...rows.map((row) => row.id));
    };

    return { saved, insert, calls: () => calls };
  };

  it('inserts everything in one call when nothing fails', async () => {
    const table = fakeTable(() => false);

    const result = await insertManyResilient([{ id: '1' }, { id: '2' }], table.insert);

    expect(result).toEqual({ failed: 0, reasons: {} });
    expect(table.saved).toEqual(['1', '2']);
    expect(table.calls()).toBe(1);
  });

  it('saves every row except the bad ones, through chunks and then row by row', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: String(i) }));
    const table = fakeTable((row) => row.id === '7' || row.id === '21');

    const result = await insertManyResilient(rows, table.insert, 10);

    expect(result.failed).toBe(2);
    expect(result.reasons).toEqual({ PrismaClientValidationError: 2 });
    expect([...table.saved].sort((a, b) => Number(a) - Number(b))).toEqual(
      rows.map((row) => row.id).filter((id) => id !== '7' && id !== '21'),
    );
  });

  it('never sends more than one chunk per insert and never inserts a row twice', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: String(i) }));
    const inserted = new Map<string, number>();
    let largest = 0;
    const insert = async (part: { id: string }[]) => {
      largest = Math.max(largest, part.length);
      if (part.some((row) => row.id === '13')) {
        throw Object.assign(new Error('row'), { name: 'PrismaClientValidationError' });
      }
      for (const row of part) inserted.set(row.id, (inserted.get(row.id) ?? 0) + 1);
    };

    const result = await insertManyResilient(rows, insert, 10);

    expect(result.failed).toBe(1);
    expect(largest).toBe(10);
    expect([...inserted.values()].every((count) => count === 1)).toBe(true);
    expect(inserted.size).toBe(24);
  });

  it.each([
    ['57P01', 'admin shutdown'],
    ['57014', 'statement timeout'],
    ['40P01', 'deadlock'],
    ['08006', 'connection failure'],
    ['53200', 'out of memory'],
  ])('rethrows a driver adapter error with SQLSTATE %s (%s) without retrying row by row', async (sqlState) => {
    let calls = 0;
    const insert = async () => {
      calls += 1;
      throw Object.assign(new Error('postgres error'), {
        name: 'DriverAdapterError',
        cause: { kind: 'postgres', code: sqlState, originalCode: sqlState },
      });
    };

    await expect(insertManyResilient([{ id: '1' }, { id: '2' }], insert)).rejects.toMatchObject({
      name: 'DriverAdapterError',
    });
    expect(calls).toBe(1);
  });

  it('rethrows a pool error without a code without retrying row by row', async () => {
    let calls = 0;
    const insert = async () => {
      calls += 1;
      throw new Error('timeout exceeded when trying to connect');
    };

    await expect(insertManyResilient([{ id: '1' }, { id: '2' }], insert)).rejects.toThrow('timeout exceeded');
    expect(calls).toBe(1);
  });

  it('retries row by row a driver adapter error about a row', async () => {
    const insert = async (part: { id: string }[]) => {
      if (part.some((row) => row.id === '2')) {
        throw Object.assign(new Error('invalid byte sequence'), {
          name: 'DriverAdapterError',
          cause: { kind: 'postgres', code: '22021', originalCode: '22021' },
        });
      }
    };

    const result = await insertManyResilient([{ id: '1' }, { id: '2' }, { id: '3' }], insert);

    expect(result.failed).toBe(1);
    expect(result.reasons).toEqual({ 'DriverAdapterError 22021': 1 });
  });

  it.each([
    ['P1001', 'database unreachable'],
    ['P1017', 'connection closed'],
    ['P2024', 'pool timeout'],
    ['P2037', 'too many connections'],
  ])('rethrows %s (%s), which is not about a row', async (code) => {
    let calls = 0;
    const insert = async () => {
      calls += 1;
      throw Object.assign(new Error('database error'), { name: 'PrismaClientKnownRequestError', code });
    };

    await expect(insertManyResilient([{ id: '1' }, { id: '2' }], insert)).rejects.toMatchObject({ code });
    expect(calls).toBe(1);
  });
});
