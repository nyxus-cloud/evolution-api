import { LIDMappingStore } from 'baileys/lib/Signal/lid-mapping.js';
import express, { NextFunction, Request, Response } from 'express';
import { Server } from 'http';
import { validate } from 'jsonschema';
import { AddressInfo } from 'net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const findLidPhones = vi.hoisted(() => vi.fn());

vi.mock('@api/server.module', () => ({
  chatController: { findLidPhones },
  chatbotController: { emit: vi.fn() },
}));

import '@api/routes/index.router';
import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { ChatRouter } from '@api/routes/chat.router';
import { findLidPhonesSchema } from '@validate/chat.schema';

const lidA = '111111111111111@lid';
const lidB = '222222222222222@lid';
const lidUnknown = '333333333333333@lid';
const phoneA = ['5511', '900000001'].join('');
const phoneB = ['5511', '900000002'].join('');

const silentLogger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function memoryKeys() {
  const data: Record<string, Record<string, unknown>> = {};
  return {
    get: async (type: string, ids: string[]) =>
      Object.fromEntries(ids.filter((id) => data[type]?.[id] !== undefined).map((id) => [id, data[type][id]])),
    set: async (values: Record<string, Record<string, unknown>>) => {
      for (const [type, entries] of Object.entries(values)) {
        data[type] = { ...data[type], ...entries };
      }
    },
    transaction: async (work: () => Promise<unknown>) => work(),
  };
}

async function serviceWithStore() {
  const lidMapping = new LIDMappingStore(memoryKeys() as any, silentLogger as any, async () => undefined);
  await lidMapping.storeLIDPNMappings([
    { lid: lidA, pn: `${phoneA}@s.whatsapp.net` },
    { lid: lidB, pn: `${phoneB}@s.whatsapp.net` },
  ]);
  const service = Object.create(BaileysStartupService.prototype);
  Object.assign(service, {
    instance: { name: 'lid-test' },
    logger: silentLogger,
    client: { signalRepository: { lidMapping } },
  });
  return service;
}

describe('BaileysStartupService.findLidPhones', () => {
  it('answers each LID with its phone JID from the local store, or null', async () => {
    const service = await serviceWithStore();

    const result = await service.findLidPhones({ lids: [lidA, lidUnknown, lidB] });

    expect(result).toEqual({
      phones: {
        [lidA]: `${phoneA}@s.whatsapp.net`,
        [lidUnknown]: null,
        [lidB]: `${phoneB}@s.whatsapp.net`,
      },
    });
    expect(Object.keys(result.phones)).toEqual([lidA, lidUnknown, lidB]);
  });

  it('drops the device of a LID with a device suffix', async () => {
    const service = await serviceWithStore();

    const result = await service.findLidPhones({ lids: ['111111111111111:3@lid'] });

    expect(result).toEqual({ phones: { '111111111111111:3@lid': `${phoneA}@s.whatsapp.net` } });
  });

  it('refuses an instance without a WhatsApp session', async () => {
    const service = Object.create(BaileysStartupService.prototype);
    Object.assign(service, { instance: { name: 'lid-test' }, logger: silentLogger, client: undefined });

    await expect(service.findLidPhones({ lids: [lidA] })).rejects.toMatchObject({ status: 400 });
  });
});

describe('findLidPhonesSchema', () => {
  it('accepts 1 to 200 distinct LID JIDs', () => {
    expect(validate({ lids: [lidA, '111111111111111:3@lid'] }, findLidPhonesSchema).valid).toBe(true);
    const many = Array.from({ length: 200 }, (_, index) => `${100000 + index}@lid`);
    expect(validate({ lids: many }, findLidPhonesSchema).valid).toBe(true);
  });

  it('rejects an empty, too long or repeated list and non-LID items', () => {
    expect(validate({}, findLidPhonesSchema).valid).toBe(false);
    expect(validate({ lids: [] }, findLidPhonesSchema).valid).toBe(false);
    const tooMany = Array.from({ length: 201 }, (_, index) => `${100000 + index}@lid`);
    expect(validate({ lids: tooMany }, findLidPhonesSchema).valid).toBe(false);
    expect(validate({ lids: [lidA, lidA] }, findLidPhonesSchema).valid).toBe(false);
    expect(validate({ lids: [`${phoneA}@s.whatsapp.net`] }, findLidPhonesSchema).valid).toBe(false);
  });
});

describe('POST /chat/findLidPhones/:instanceName', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/chat', new ChatRouter().router);
    app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
      res.status(err?.status || 500).json({ status: err?.status || 500, error: err?.error, response: err });
    });
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => findLidPhones.mockReset());

  it('passes the path instance and the LIDs to the controller and returns its answer', async () => {
    findLidPhones.mockResolvedValue({ phones: { [lidA]: `${phoneA}@s.whatsapp.net`, [lidUnknown]: null } });

    const response = await fetch(`${baseUrl}/chat/findLidPhones/inst-1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lids: [lidA, lidUnknown] }),
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(
      JSON.stringify({ phones: { [lidA]: `${phoneA}@s.whatsapp.net`, [lidUnknown]: null } }),
    );
    expect(findLidPhones).toHaveBeenCalledWith(
      expect.objectContaining({ instanceName: 'inst-1' }),
      expect.objectContaining({ lids: [lidA, lidUnknown] }),
    );
  });

  it('answers 400 for an invalid body without calling the controller', async () => {
    const response = await fetch(`${baseUrl}/chat/findLidPhones/inst-1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lids: [] }),
    });

    expect(response.status).toBe(400);
    expect(findLidPhones).not.toHaveBeenCalled();
  });
});
