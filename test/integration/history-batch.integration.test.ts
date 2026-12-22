import { insertManyResilient } from '@api/integrations/channel/whatsapp/helpers/messagePersistence.helper';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { historyBatch, prepareRow, SECRET, selectStorable, textMessage } from '../utils/history-batch';
import { DATABASE_URI } from './env';

const schema = new URL(DATABASE_URI).searchParams.get('schema') ?? undefined;
const prisma = new PrismaClient({ adapter: new PrismaPg(DATABASE_URI, schema ? { schema } : undefined) });
let instanceId: string;

beforeAll(async () => {
  const instance = await prisma.instance.create({ data: { name: `history-test-${Date.now()}` } });
  instanceId = instance.id;
});

afterAll(async () => {
  await prisma.instance.deleteMany({ where: { id: instanceId } });
  await prisma.$disconnect();
});

const savedIds = async () =>
  (await prisma.message.findMany({ where: { instanceId }, select: { key: true } }))
    .map((row) => (row.key as { id: string }).id)
    .sort();

describe('history batch against Postgres', () => {
  it('one notice in the batch makes a plain createMany store nothing', async () => {
    const rows = historyBatch().map((message) => prepareRow(message, instanceId));

    await expect(prisma.message.createMany({ data: rows as any, skipDuplicates: true })).rejects.toMatchObject({
      name: 'PrismaClientValidationError',
    });
    expect(await savedIds()).toEqual([]);
  });

  it('skips notices and loses only the rows the database rejects', async () => {
    const { rows, skipped } = selectStorable(instanceId);
    const wrongStatusType = { ...prepareRow(textMessage('B2', SECRET), instanceId), status: 123 };
    const nullByteText = prepareRow(textMessage('B3', `${SECRET}\u0000`), instanceId);
    const batch = [...rows.slice(0, 2), wrongStatusType, ...rows.slice(2), nullByteText];

    const result = await insertManyResilient(batch, (data) =>
      prisma.message.createMany({ data: data as any, skipDuplicates: true }),
    );

    expect(Object.values(skipped).reduce((a, b) => a + b, 0)).toBe(2);
    expect(result.failed).toBe(2);
    expect(await savedIds()).toEqual(['A1', 'A2', 'A3', 'A4']);
    expect(Object.keys(result.reasons).some((reason) => reason.startsWith('PrismaClientValidationError'))).toBe(true);
    expect(JSON.stringify(result.reasons)).not.toContain(SECRET);
  });
});
