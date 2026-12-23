import { BufferJSON, initAuthCreds } from 'baileys';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@config/path.config', async (importOriginal) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const actual: any = await importOriginal();
  return { ...actual, INSTANCE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'auth-read-')) };
});

const session = vi.hoisted(() => ({
  findUnique: vi.fn(),
  create: vi.fn(async () => ({})),
  update: vi.fn(async () => ({})),
  upsert: vi.fn(async () => ({})),
  delete: vi.fn(async () => ({})),
}));

vi.mock('@api/server.module', () => ({ prismaRepository: { session } }));

import { AuthStateProvider } from '@utils/use-multi-file-auth-state-provider-files';
import { AuthStateReadError } from '@utils/auth-state-read-error';
import useMultiFileAuthStatePrisma, { saveKey } from '@utils/use-multi-file-auth-state-prisma';
import { useMultiFileAuthStateRedisDb } from '@utils/use-multi-file-auth-state-redis-db';
import { CacheService } from '@api/services/cache.service';

const pairedCreds = () => ({ ...initAuthCreds(), me: { id: '5511999999999:1@s.whatsapp.net' }, account: {} });
const storedRow = (creds: object) => ({
  sessionId: 's',
  creds: JSON.stringify(JSON.stringify(creds, BufferJSON.replacer)),
});

beforeEach(() => {
  session.findUnique.mockReset();
  session.create.mockClear();
  session.update.mockClear();
  session.upsert.mockClear();
});

describe('Prisma auth state', () => {
  it('fails when the Session row cannot be read, and writes nothing', async () => {
    session.findUnique.mockRejectedValue(new Error('Connection terminated unexpectedly'));

    const error = await useMultiFileAuthStatePrisma('read-fails', new CacheService(undefined)).catch((e) => e);

    expect(error).toBeInstanceOf(AuthStateReadError);
    expect(error.corrupt).toBe(false);
    expect(session.create).not.toHaveBeenCalled();
    expect(session.update).not.toHaveBeenCalled();
    expect(session.upsert).not.toHaveBeenCalled();
  });

  it('fails on a Session row it cannot parse, and writes nothing', async () => {
    session.findUnique.mockResolvedValue({ sessionId: 's', creds: '{not json' });

    const error = await useMultiFileAuthStatePrisma('corrupt', new CacheService(undefined)).catch((e) => e);

    expect(error).toBeInstanceOf(AuthStateReadError);
    expect(error.corrupt).toBe(true);
    expect(session.create).not.toHaveBeenCalled();
    expect(session.update).not.toHaveBeenCalled();
    expect(session.upsert).not.toHaveBeenCalled();
  });

  it('loads the stored credentials', async () => {
    session.findUnique.mockResolvedValue(storedRow(pairedCreds()));

    const { state } = await useMultiFileAuthStatePrisma('paired', new CacheService(undefined));

    expect(state.creds.me?.id).toBe('5511999999999:1@s.whatsapp.net');
    expect(session.create).not.toHaveBeenCalled();
    expect(session.update).not.toHaveBeenCalled();
  });

  it('creates fresh credentials only when there is no Session row', async () => {
    session.findUnique.mockResolvedValue(null);

    const { state } = await useMultiFileAuthStatePrisma('new', new CacheService(undefined));

    expect(state.creds.me).toBeUndefined();
    expect(session.upsert).toHaveBeenCalledTimes(1);
  });

  it('saves the credentials even when checking for the Session row fails', async () => {
    session.findUnique.mockResolvedValueOnce(storedRow(pairedCreds()));
    const { saveCreds } = await useMultiFileAuthStatePrisma('save', new CacheService(undefined));
    session.findUnique.mockRejectedValue(new Error('Connection terminated unexpectedly'));

    await saveCreds();

    expect(session.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { sessionId: 'save' }, update: { creds: expect.any(String) } }),
    );
  });
});

describe('Prisma creds writes', () => {
  const deferred = () => {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  const writtenCreds = () => session.upsert.mock.calls.map(([args]: any[]) => JSON.parse(args.update.creds));

  it('commits the writes of one session in the order they were made', async () => {
    const first = deferred();
    const committed: string[] = [];
    session.upsert.mockImplementationOnce(async (args: any) => {
      await first.promise;
      committed.push(JSON.parse(args.update.creds));
    });
    session.upsert.mockImplementationOnce(async (args: any) => {
      committed.push(JSON.parse(args.update.creds));
    });

    const older = saveKey('ordered', 'older');
    const newer = saveKey('ordered', 'newer');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(session.upsert).toHaveBeenCalledTimes(1);

    first.resolve();
    await Promise.all([older, newer]);

    expect(committed).toEqual(['older', 'newer']);
    expect(writtenCreds()).toEqual(['older', 'newer']);
  });

  it('goes on with the next write after one fails, without throwing', async () => {
    session.upsert.mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));

    const failed = saveKey('after-failure', 'lost');
    const next = saveKey('after-failure', 'kept');

    await expect(failed).resolves.toBeNull();
    await next;
    expect(writtenCreds()).toEqual(['lost', 'kept']);
  });

  it('does not make one session wait for another', async () => {
    const first = deferred();
    session.upsert.mockImplementationOnce(async () => first.promise);

    const slow = saveKey('slow', 'a');
    await saveKey('fast', 'b');

    expect(session.upsert).toHaveBeenCalledTimes(2);
    first.resolve();
    await slow;
  });
});

describe('Redis auth state', () => {
  const engine = (hGet: () => Promise<unknown>) =>
    ({
      hGet,
      hGetStrict: hGet,
      hSet: vi.fn(async () => undefined),
      hDelete: vi.fn(),
      hFields: vi.fn(async () => []),
      get: vi.fn(),
      set: vi.fn(),
      has: vi.fn(),
      keys: vi.fn(),
      delete: vi.fn(),
      deleteAll: vi.fn(),
    }) as any;

  it('fails when Redis cannot be read, and writes nothing', async () => {
    const cache = engine(async () => {
      throw new Error('Socket closed unexpectedly');
    });

    await expect(useMultiFileAuthStateRedisDb('read-fails', new CacheService(cache))).rejects.toBeInstanceOf(
      AuthStateReadError,
    );
    expect(cache.hSet).not.toHaveBeenCalled();
  });

  it('starts with fresh credentials when Redis has none', async () => {
    const cache = engine(async () => null);

    const { state } = await useMultiFileAuthStateRedisDb('new', new CacheService(cache));

    expect(state.creds.me).toBeUndefined();
  });
});

describe('provider auth state', () => {
  const providerFiles = (read: () => Promise<unknown>) =>
    ({
      create: vi.fn(async () => [{ status: 200 }]),
      read,
      write: vi.fn(async () => [{ status: 200 }]),
      delete: vi.fn(),
      removeSession: vi.fn(),
    }) as any;

  it('fails when the provider cannot be read, and writes nothing', async () => {
    const files = providerFiles(async () => [{ status: 503 }, new Error('Request failed with status code 503')]);

    await expect(new AuthStateProvider(files).authStateProvider('read-fails')).rejects.toBeInstanceOf(
      AuthStateReadError,
    );
    expect(files.write).not.toHaveBeenCalled();
  });

  it('fails when the provider folder cannot be created', async () => {
    const files = providerFiles(async () => [{ status: 200, data: null }]);
    files.create = vi.fn(async () => [undefined, new Error('connect ECONNREFUSED')]);

    await expect(new AuthStateProvider(files).authStateProvider('no-folder')).rejects.toBeInstanceOf(
      AuthStateReadError,
    );
  });

  it('starts with fresh credentials when the provider has none', async () => {
    const files = providerFiles(async () => [{ status: 404 }, new Error('Request failed with status code 404')]);

    const { state } = await new AuthStateProvider(files).authStateProvider('new');

    expect(state.creds.me).toBeUndefined();
  });
});
