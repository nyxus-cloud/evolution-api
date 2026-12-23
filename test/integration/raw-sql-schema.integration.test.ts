import { execSync } from 'node:child_process';

import { PrismaRepository } from '@api/repository/repository.service';
import { generateWAMessage } from 'baileys';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';

import { DATABASE_URI } from './env';

const SCHEMA = 'evolution_it_raw';
const uri = (() => {
  const url = new URL(DATABASE_URI);
  url.searchParams.set('schema', SCHEMA);
  return url.toString();
})();
const contact = ['5511', '900000001'].join('') + '@s.whatsapp.net';
const contactLid = '100000000000001@lid';
const group = '120363000000000001@g.us';
const memberLid = '100000000000002@lid';
const config = {
  get: (key: string) =>
    key === 'DATABASE'
      ? { PROVIDER: 'postgresql', CONNECTION: { URI: uri } }
      : key === 'CACHE'
        ? { REDIS: {}, LOCAL: {} }
        : {},
};

let prisma: PrismaRepository;
let service: any;

beforeAll(async () => {
  execSync('npm run db:deploy', {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_PROVIDER: 'postgresql', DATABASE_CONNECTION_URI: uri },
    stdio: 'ignore',
  });

  prisma = new PrismaRepository(config as any);
  const instance = await prisma.instance.create({ data: { name: `raw-sql-${Date.now()}` } });
  await prisma.message.create({
    data: {
      instanceId: instance.id,
      key: { id: 'RAWQUOTE1', remoteJid: contact, fromMe: false },
      message: { conversation: 'the quoted message' },
      messageType: 'conversation',
      messageTimestamp: Math.floor(Date.now() / 1000),
      source: 'android',
    },
  });

  const stored = (id: string, key: Record<string, unknown>, participant?: string) => ({
    instanceId: instance.id,
    key: { id, fromMe: false, ...key },
    participant,
    message: { conversation: `quoted ${id}` },
    messageType: 'conversation',
    messageTimestamp: Math.floor(Date.now() / 1000),
    source: 'android' as const,
  });
  await prisma.message.createMany({
    data: [
      stored('LIDQUOTE1', { remoteJid: contactLid, remoteJidAlt: contact, addressingMode: 'lid', participant: '' }, ''),
      stored('GROUPQUOTE1', { remoteJid: group, participant: memberLid, addressingMode: 'lid' }),
    ],
  });

  service = Object.create(BaileysStartupService.prototype);
  Object.assign(service, {
    prismaRepository: prisma,
    configService: config,
    instance: { id: instance.id, name: instance.name, wuid: ['5511', '900000002'].join('') + '@s.whatsapp.net' },
    logger: { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    localSettings: {},
  });
}, 120_000);

afterAll(async () => {
  await prisma?.instance.deleteMany({ where: { name: { startsWith: 'raw-sql-' } } });
  await prisma?.$disconnect();
});

describe(`raw SQL with ?schema=${SCHEMA}`, () => {
  it('finds a stored message by its key', async () => {
    const stored = await service.getMessage({ id: 'RAWQUOTE1' }, true);

    expect(stored?.key).toMatchObject({ id: 'RAWQUOTE1', remoteJid: contact });
    expect(stored?.message).toEqual({ conversation: 'the quoted message' });
  });

  it('builds the quote of a reply from the stored message', async () => {
    let quoted: any;
    service.whatsappNumber = vi.fn(async () => [{ exists: true, jid: contact }]);
    service.sendMessage = vi.fn(async (...args: any[]) => {
      quoted = args[4];
      throw new Error('stop before sending');
    });

    await expect(
      service.sendMessageWithTyping(
        contact,
        { conversation: 'reply' },
        { quoted: { key: { id: 'RAWQUOTE1' } }, linkPreview: false },
      ),
    ).rejects.toBeDefined();

    expect(quoted?.key?.id).toBe('RAWQUOTE1');
    const reply = await generateWAMessage(contact, { text: 'reply' }, {
      quoted,
      userJid: service.instance.wuid,
      upload: async () => ({ mediaUrl: '', directPath: '' }),
    } as any);
    expect(reply.message?.extendedTextMessage?.contextInfo).toMatchObject({
      stanzaId: 'RAWQUOTE1',
      quotedMessage: { conversation: 'the quoted message' },
    });
  });

  describe('quote chat', () => {
    async function replyContext(destination: string, quotedId: string) {
      let quoted: any;
      service.whatsappNumber = vi.fn(async () => [{ exists: true, jid: destination }]);
      service.findGroup = vi.fn(async () => ({ id: group, participants: [] }));
      service.sendMessage = vi.fn(async (...args: any[]) => {
        quoted = args[4];
        throw new Error('stop before sending');
      });

      await expect(
        service.sendMessageWithTyping(
          destination,
          { conversation: 'reply' },
          { quoted: { key: { id: quotedId } }, linkPreview: false },
        ),
      ).rejects.toBeDefined();

      const reply = await generateWAMessage(destination, { text: 'reply' }, {
        quoted,
        userJid: service.instance.wuid,
        upload: async () => ({ mediaUrl: '', directPath: '' }),
      } as any);
      return reply.message?.extendedTextMessage?.contextInfo;
    }

    it("quotes a LID contact's message in the phone-number chat it is sent to", async () => {
      const contextInfo = await replyContext(contact, 'LIDQUOTE1');

      expect(contextInfo?.stanzaId).toBe('LIDQUOTE1');
      expect(contextInfo?.participant).toBe(contactLid);
      expect(contextInfo?.remoteJid).toBeUndefined();
    });

    it('keeps the group of a group message quoted in a private reply', async () => {
      const contextInfo = await replyContext(contact, 'GROUPQUOTE1');

      expect(contextInfo?.stanzaId).toBe('GROUPQUOTE1');
      expect(contextInfo?.participant).toBe(memberLid);
      expect(contextInfo?.remoteJid).toBe(group);
    });

    it('quotes a group message in its group without a chat', async () => {
      const contextInfo = await replyContext(group, 'GROUPQUOTE1');

      expect(contextInfo?.stanzaId).toBe('GROUPQUOTE1');
      expect(contextInfo?.participant).toBe(memberLid);
      expect(contextInfo?.remoteJid).toBeUndefined();
    });
  });
});
