import { Boom } from '@hapi/boom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

const loadPrismaAuthState = vi.hoisted(() => vi.fn());
vi.mock('@utils/use-multi-file-auth-state-prisma', () => ({ default: loadPrismaAuthState }));

import {
  closeAction,
  CORRUPT_CREDS_LIMIT,
  isPairedSession,
  ReconnectCircuit,
  REPLACED_RECONNECT_LIMIT,
  ReplacedStreak,
  waitsForQrCode,
} from '@api/integrations/channel/whatsapp/baileys-reconnect';
import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { Events } from '@api/types/wa.types';
import { AuthStateReadError } from '@utils/auth-state-read-error';

const ownJid = ['5511', '999999999'].join('') + ':12@s.whatsapp.net';
const pairedCreds = { me: { id: ownJid }, account: { details: new Uint8Array([1]) } };
const pairingCodeCreds = { me: { id: ownJid, name: '~' } };

describe('isPairedSession', () => {
  it('is paired only after pair-success stored the account', () => {
    expect(isPairedSession(undefined)).toBe(false);
    expect(isPairedSession({})).toBe(false);
    expect(isPairedSession(pairingCodeCreds)).toBe(false);
    expect(isPairedSession({ account: {} })).toBe(false);
    expect(isPairedSession(pairedCreds)).toBe(true);
  });
});

describe('waitsForQrCode', () => {
  it('waits for the QR code on the first close of an unpaired instance', () => {
    expect(waitsForQrCode(false, 0, false)).toBe(true);
  });

  it('does not wait once the instance opened or showed a QR code', () => {
    expect(waitsForQrCode(true, 0, false)).toBe(false);
    expect(waitsForQrCode(false, 1, false)).toBe(false);
  });

  it('does not wait for a paired instance whose first connection after a restart fails', () => {
    expect(waitsForQrCode(false, 0, true)).toBe(false);
  });
});

describe('closeAction', () => {
  it('reconnects a paired 408 with backoff, however many attempts', () => {
    for (let attempt = 1; attempt < 200; attempt++) {
      expect(closeAction(408, attempt, false, true, 0).type).toBe('reconnect');
    }
    expect(closeAction(408, 1, false, true, 0)).toEqual({ type: 'reconnect', delayMs: 3_000 });
  });

  it('ends the attempt on 408 while waiting for a pairing code, as the QR codes ran out', () => {
    expect(closeAction(408, 1, false, isPairedSession(pairingCodeCreds), 0)).toEqual({ type: 'logout' });
  });

  it('logs out on 401, 403 and 406', () => {
    for (const code of [401, 403, 406]) {
      expect(closeAction(code, 1, false, true, 0)).toEqual({ type: 'logout' });
    }
  });

  it('stops on 402 and keeps the credentials, paired or not', () => {
    expect(closeAction(402, 1, false, true, 0)).toEqual({ type: 'stop' });
    expect(closeAction(402, 1, false, false, 0)).toEqual({ type: 'stop' });
  });

  it('reconnects on 440 with growing delays, then stops after the limit, never logging out', () => {
    const actions = Array.from({ length: REPLACED_RECONNECT_LIMIT + 2 }, (_, index) =>
      closeAction(440, 1, false, true, index + 1),
    );

    expect(actions.slice(0, REPLACED_RECONNECT_LIMIT)).toEqual([
      { type: 'reconnect', delayMs: 3_000 },
      { type: 'reconnect', delayMs: 6_000 },
      { type: 'reconnect', delayMs: 12_000 },
      { type: 'reconnect', delayMs: 24_000 },
    ]);
    expect(actions.slice(REPLACED_RECONNECT_LIMIT)).toEqual([{ type: 'stop' }, { type: 'stop' }]);
    expect(closeAction(440, 1, false, false, REPLACED_RECONNECT_LIMIT + 1)).toEqual({ type: 'stop' });
  });

  it('keeps the upstream decisions for the other codes', () => {
    expect(closeAction(515, 1, false, false, 0)).toEqual({ type: 'reconnect', delayMs: 3_000 });
    expect(closeAction(428, 3, false, true, 0)).toEqual({ type: 'reconnect', delayMs: 12_000 });
    expect(closeAction(401, 1, true, true, 0)).toEqual({ type: 'reconnect', delayMs: 3_000 });
  });
});

describe('ReplacedStreak', () => {
  const clock = () => {
    let time = 0;
    return { now: () => time, advance: (ms: number) => (time += ms) };
  };

  it('counts 440 closes across short opens and other codes', () => {
    const time = clock();
    const streak = new ReplacedStreak(120_000, time.now);

    expect(streak.closed(440)).toBe(1);
    streak.opened();
    time.advance(5_000);
    expect(streak.closed(428)).toBe(1);
    streak.opened();
    time.advance(119_999);
    expect(streak.closed(440)).toBe(2);
  });

  it('starts over after a stable open', () => {
    const time = clock();
    const streak = new ReplacedStreak(120_000, time.now);
    streak.closed(440);
    streak.closed(440);

    streak.opened();
    time.advance(120_000);
    expect(streak.closed(440)).toBe(1);
  });
});

describe('BaileysStartupService close handling', () => {
  const limits = { MAX_ATTEMPTS: 0, CIRCUIT_MAX_DROPS: 0, CIRCUIT_WINDOW_MS: 1_800_000, STABLE_MS: 120_000 };

  function fakeService(options: { creds?: object; wuid?: string; qrCodeCount?: number }) {
    const service = Object.create(BaileysStartupService.prototype);
    Object.assign(service, {
      instance: {
        name: 'reconnect-test',
        wuid: options.wuid,
        qrcode: { count: options.qrCodeCount ?? 0 },
        authState: { state: { creds: options.creds ?? {} } },
      },
      logger: { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      configService: { get: (key: string) => (key === 'CHATWOOT' ? { ENABLED: false } : {}) },
      eventEmitter: { emit: vi.fn() },
      sendDataWebhook: vi.fn(),
      persistConnectionStatus: vi.fn(async () => undefined),
      clearStoredCredentials: vi.fn(async () => undefined),
      connectToWhatsapp: vi.fn(async () => undefined),
      client: { ws: { close: vi.fn() }, end: vi.fn() },
      stateConnection: { state: 'open' },
      reconnectAttempts: 0,
      reconnectCircuit: new ReconnectCircuit(limits),
      replacedStreak: new ReplacedStreak(limits.STABLE_MS),
      connectionEventOrder: 0,
      _lastStream515At: 0,
      isDeleting: false,
      endSession: false,
      corruptCredsReads: 0,
      prismaRepository: {
        instance: { findUnique: vi.fn(async () => ({ id: 'instance-id' })) },
        session: { findFirst: vi.fn(async () => ({ sessionId: 'instance-id' })), delete: vi.fn(async () => ({})) },
      },
    });
    return service;
  }

  const withRealConnect = (service: any, createClient: ReturnType<typeof vi.fn>) => {
    delete service.connectToWhatsapp;
    Object.assign(service, {
      loadChatwoot: vi.fn(),
      loadSettings: vi.fn(),
      loadWebhook: vi.fn(),
      loadProxy: vi.fn(),
      messageProcessor: { mount: vi.fn() },
      messageHandle: { 'messages.upsert': vi.fn() },
      createClient,
    });
    return service;
  };

  const close = (service: any, statusCode: number) =>
    service.connectionUpdate({
      connection: 'close',
      lastDisconnect: { error: new Boom('closed', { statusCode }), date: new Date() },
    });

  const loggedOut = (service: any) =>
    service.eventEmitter.emit.mock.calls.some(([event]: [string]) => event === 'logout.instance');

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reconnects a paired number whose first connection after a restart fails', async () => {
    const service = fakeService({ creds: pairedCreds });

    await close(service, 428);
    await vi.advanceTimersByTimeAsync(3_000);

    expect(service.connectToWhatsapp).toHaveBeenCalledTimes(1);
    expect(loggedOut(service)).toBe(false);
  });

  it('reads connecting while a paired number waits to reconnect, closed once it stops', async () => {
    const service = fakeService({ creds: pairedCreds, wuid: ownJid });

    await close(service, 428);

    expect(service.connectionStatus).toEqual({ state: 'connecting', statusReason: 428 });
    expect(service.persistConnectionStatus).toHaveBeenLastCalledWith('connecting', expect.any(Number));

    await close(service, 402);

    expect(service.connectionStatus).toEqual({ state: 'close', statusReason: 402 });
  });

  it('reads close while an unpaired instance waits to reconnect', async () => {
    const service = fakeService({ qrCodeCount: 1 });

    await close(service, 515);

    expect(service.connectionStatus).toEqual({ state: 'close', statusReason: 515 });
  });

  it('still waits for the QR code on the first close of an unpaired instance', async () => {
    const service = fakeService({});

    await close(service, 428);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(service.connectToWhatsapp).not.toHaveBeenCalled();
    expect(loggedOut(service)).toBe(false);
  });

  it('never wipes the session on 440: reconnects up to the limit, then stays closed', async () => {
    const service = fakeService({ creds: pairedCreds, wuid: ownJid });

    for (let replaced = 1; replaced <= REPLACED_RECONNECT_LIMIT; replaced++) {
      await close(service, 440);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(service.connectToWhatsapp).toHaveBeenCalledTimes(replaced);
    }
    await close(service, 440);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(service.connectToWhatsapp).toHaveBeenCalledTimes(REPLACED_RECONNECT_LIMIT);
    expect(loggedOut(service)).toBe(false);
    expect(service.clearStoredCredentials).not.toHaveBeenCalled();
    expect(service.persistConnectionStatus).toHaveBeenLastCalledWith(
      'close',
      expect.any(Number),
      expect.objectContaining({ disconnectionReasonCode: 440 }),
    );
    expect(service.sendDataWebhook).toHaveBeenCalledWith(
      Events.CONNECTION_UPDATE,
      expect.objectContaining({ state: 'close', statusReason: 440 }),
    );
  });

  it('closes on 402 and keeps the credentials', async () => {
    const service = fakeService({ creds: pairedCreds, wuid: ownJid });

    await close(service, 402);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(service.connectToWhatsapp).not.toHaveBeenCalled();
    expect(loggedOut(service)).toBe(false);
    expect(service.clearStoredCredentials).not.toHaveBeenCalled();
    expect(service.sendDataWebhook).toHaveBeenCalledWith(
      Events.STATUS_INSTANCE,
      expect.objectContaining({ status: 'closed', disconnectionReasonCode: 402 }),
    );
  });

  it('stores connecting while a paired number waits to reconnect, so a restart reconnects it', async () => {
    const service = fakeService({ creds: pairedCreds, wuid: ownJid });

    await close(service, 428);

    expect(service.persistConnectionStatus).toHaveBeenLastCalledWith('connecting', expect.any(Number));
  });

  it('stores close while an unpaired instance waits to reconnect', async () => {
    const service = fakeService({ qrCodeCount: 1 });

    await close(service, 515);

    expect(service.persistConnectionStatus).toHaveBeenLastCalledWith('close', expect.any(Number));
  });

  it('retries a scheduled reconnect that fails to start, with backoff, still reading connecting', async () => {
    const service = fakeService({ creds: pairedCreds, wuid: ownJid });
    service.connectToWhatsapp.mockRejectedValueOnce(new Error('auth state unavailable'));

    await close(service, 428);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(service.connectToWhatsapp).toHaveBeenCalledTimes(1);
    expect(service.connectionStatus.state).toBe('connecting');
    expect(service.waitingToReconnect).toBe(true);

    await vi.advanceTimersByTimeAsync(5_999);
    expect(service.connectToWhatsapp).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(service.connectToWhatsapp).toHaveBeenCalledTimes(2);
    expect(service.waitingToReconnect).toBe(false);
  });

  it('falls back to close and says so when a scheduled reconnect is dropped', async () => {
    const service = fakeService({ creds: pairedCreds, wuid: ownJid });

    await close(service, 428);
    service.connectionEventOrder++;
    await vi.advanceTimersByTimeAsync(60_000);

    expect(service.connectToWhatsapp).not.toHaveBeenCalled();
    expect(service.connectionStatus.state).toBe('close');
    expect(service.waitingToReconnect).toBe(false);
    expect(service.persistConnectionStatus).toHaveBeenLastCalledWith('close', expect.any(Number));
    expect(service.sendDataWebhook).toHaveBeenLastCalledWith(
      Events.CONNECTION_UPDATE,
      expect.objectContaining({ state: 'close' }),
    );
  });

  it('retries a connect whose stored credentials could not be read, without reading connecting as close', async () => {
    const service = fakeService({ creds: pairedCreds, wuid: ownJid });
    delete service.connectToWhatsapp;
    Object.assign(service, {
      loadChatwoot: vi.fn(),
      loadSettings: vi.fn(),
      loadWebhook: vi.fn(),
      loadProxy: vi.fn(),
      messageProcessor: { mount: vi.fn() },
      messageHandle: { 'messages.upsert': vi.fn() },
      createClient: vi
        .fn()
        .mockRejectedValueOnce(new AuthStateReadError('creds', new Error('connection terminated')))
        .mockResolvedValue({}),
    });

    await expect(service.connectToWhatsapp()).rejects.toBeDefined();
    expect(service.connectionStatus.state).toBe('connecting');
    expect(service.waitingToReconnect).toBe(true);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(service.createClient).toHaveBeenCalledTimes(2);
    expect(service.waitingToReconnect).toBe(false);
  });

  it('logs out a paired number on 401', async () => {
    const service = fakeService({ creds: pairedCreds, wuid: ownJid });

    await close(service, 401);

    expect(loggedOut(service)).toBe(true);
  });

  it('ends a pairing-code attempt on 408 instead of reconnecting', async () => {
    const service = fakeService({ creds: pairingCodeCreds, qrCodeCount: 1 });

    await close(service, 408);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(service.connectToWhatsapp).not.toHaveBeenCalled();
    expect(loggedOut(service)).toBe(true);
  });

  it('never reconnects a number removed while it waits to reconnect', async () => {
    const service = fakeService({ creds: pairedCreds, wuid: ownJid });

    await close(service, 428);
    service.stopReconnecting();
    await vi.advanceTimersByTimeAsync(600_000);

    expect(service.connectToWhatsapp).not.toHaveBeenCalled();
    expect(service.waitingToReconnect).toBe(false);
  });

  it('never retries a failed connect of a number removed in the meantime', async () => {
    const service = withRealConnect(
      fakeService({ creds: pairedCreds, wuid: ownJid }),
      vi.fn(async () => {
        throw new AuthStateReadError('creds', new Error('connection terminated'));
      }),
    );

    await expect(service.connectToWhatsapp()).rejects.toBeDefined();
    service.stopReconnecting();
    await vi.advanceTimersByTimeAsync(600_000);

    expect(service.createClient).toHaveBeenCalledTimes(1);
  });

  const failingConnect = () =>
    withRealConnect(
      fakeService({ creds: pairedCreds, wuid: ownJid }),
      vi.fn(async () => {
        throw new AuthStateReadError('creds', new Error('Connection terminated unexpectedly'));
      }),
    );

  it('does not retry a failed connect of a number whose instance no longer exists', async () => {
    const service = failingConnect();
    service.prismaRepository.instance.findUnique.mockResolvedValue(null);

    await expect(service.connectToWhatsapp()).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(600_000);

    expect(service.createClient).toHaveBeenCalledTimes(1);
    expect(service.waitingToReconnect).toBe(false);
  });

  it('retries a manual connect after a logout when its stored credentials cannot be read', async () => {
    const service = failingConnect();
    service.stopReconnecting();

    await expect(service.connectToWhatsapp()).rejects.toBeDefined();
    expect(service.waitingToReconnect).toBe(true);
    await vi.advanceTimersByTimeAsync(3_000);

    expect(service.createClient).toHaveBeenCalledTimes(2);
  });

  it('still retries when it cannot tell whether the instance exists', async () => {
    const service = failingConnect();
    service.prismaRepository.instance.findUnique.mockRejectedValue(new Error('Connection terminated'));

    await expect(service.connectToWhatsapp()).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(3_000);

    expect(service.createClient).toHaveBeenCalledTimes(2);
  });

  it('keeps reading connecting when a restart fails while a retry is scheduled', async () => {
    const service = fakeService({ creds: pairedCreds, wuid: ownJid });
    service.connectToWhatsapp.mockImplementation(async () => {
      service.stateConnection = { state: 'connecting', statusReason: 200 };
      service.reconnectWaiting = true;
      throw new Error('stored credentials could not be read');
    });

    await expect(service.restartConnection()).rejects.toBeDefined();

    expect(service.connectionStatus.state).toBe('connecting');
  });

  it('reads close when a restart fails with no retry scheduled', async () => {
    const service = fakeService({ creds: pairedCreds, wuid: ownJid });
    service.connectToWhatsapp.mockRejectedValue(new Error('boom'));

    await expect(service.restartConnection()).rejects.toBeDefined();

    expect(service.connectionStatus.state).toBe('close');
  });

  it('gives up on stored credentials that cannot be parsed, says so, and leaves them in place', async () => {
    const corrupt = () => new AuthStateReadError('creds', new SyntaxError('Unexpected token n in JSON'));
    const service = withRealConnect(
      fakeService({ creds: pairedCreds, wuid: ownJid }),
      vi.fn(async () => {
        throw corrupt();
      }),
    );

    await expect(service.connectToWhatsapp()).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(600_000);

    expect(service.createClient).toHaveBeenCalledTimes(CORRUPT_CREDS_LIMIT);
    expect(service.connectionStatus.state).toBe('close');
    expect(service.waitingToReconnect).toBe(false);
    expect(service.persistConnectionStatus).toHaveBeenLastCalledWith('close', expect.any(Number));
    expect(service.sendDataWebhook).toHaveBeenLastCalledWith(
      Events.CONNECTION_UPDATE,
      expect.objectContaining({ state: 'close' }),
    );
    expect(service.clearStoredCredentials).not.toHaveBeenCalled();
    expect(service.prismaRepository.session.delete).not.toHaveBeenCalled();
    expect(service.credentialsUnreadable).toBe(true);
  });

  it('keeps retrying stored credentials that cannot be read while the store is down', async () => {
    const service = withRealConnect(
      fakeService({ creds: pairedCreds, wuid: ownJid }),
      vi.fn(async () => {
        throw new AuthStateReadError('creds', new Error('Connection terminated unexpectedly'));
      }),
    );

    await expect(service.connectToWhatsapp()).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(600_000);

    expect(service.createClient.mock.calls.length).toBeGreaterThan(CORRUPT_CREDS_LIMIT + 3);
    expect(service.connectionStatus.state).toBe('connecting');
  });

  it('clears stored credentials it cannot parse on logout', async () => {
    const service = fakeService({ creds: pairedCreds, wuid: ownJid });
    delete service.clearStoredCredentials;
    service.instance.id = 'instance-id';
    service.configService = {
      get: (key: string) =>
        ({
          DATABASE: { SAVE_DATA: { INSTANCE: true } },
          CACHE: { REDIS: { ENABLED: false } },
          PROVIDER: { ENABLED: false },
        })[key] ?? {},
    };
    loadPrismaAuthState.mockRejectedValue(new AuthStateReadError('creds', new SyntaxError('Unexpected token')));

    await service.clearStoredCredentials();

    expect(service.prismaRepository.session.delete).toHaveBeenCalledWith({ where: { sessionId: 'instance-id' } });
    expect(service.persistConnectionStatus).toHaveBeenLastCalledWith('close', expect.any(Number));
  });
});
