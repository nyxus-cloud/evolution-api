import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { InstanceController } from '@api/controllers/instance.controller';

const logger = { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), verbose: vi.fn() };

function controllerWith(instance: Record<string, unknown>) {
  return Object.assign(Object.create(InstanceController.prototype), {
    logger,
    waMonitor: { waInstances: { waiting: instance } },
  });
}

describe('InstanceController.connectToWhatsapp', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('connects now a number that reads connecting only because it waits to reconnect', async () => {
    const instance = {
      connectionStatus: { state: 'connecting' },
      waitingToReconnect: true,
      connectToWhatsapp: vi.fn(async () => undefined),
      qrCode: { count: 0 },
    };

    const result = controllerWith(instance).connectToWhatsapp({ instanceName: 'waiting' });
    await vi.advanceTimersByTimeAsync(2_000);

    expect(await result).toEqual({ count: 0 });
    expect(instance.connectToWhatsapp).toHaveBeenCalledTimes(1);
  });

  it('leaves a number that is really connecting alone', async () => {
    const instance = {
      connectionStatus: { state: 'connecting' },
      waitingToReconnect: false,
      connectToWhatsapp: vi.fn(async () => undefined),
      qrCode: { count: 1 },
    };

    expect(await controllerWith(instance).connectToWhatsapp({ instanceName: 'waiting' })).toEqual({ count: 1 });
    expect(instance.connectToWhatsapp).not.toHaveBeenCalled();
  });
});

describe('InstanceController.logout', () => {
  it('logs out a closed number whose stored credentials cannot be parsed, so it can pair again', async () => {
    const instance = {
      connectionStatus: { state: 'close' },
      credentialsUnreadable: true,
      logoutInstance: vi.fn(async () => undefined),
    };

    await controllerWith(instance).logout({ instanceName: 'waiting' });

    expect(instance.logoutInstance).toHaveBeenCalledTimes(1);
  });

  it('answers that a closed number is already disconnected', async () => {
    const instance = {
      connectionStatus: { state: 'close' },
      credentialsUnreadable: false,
      logoutInstance: vi.fn(async () => undefined),
    };

    const result = await controllerWith(instance).logout({ instanceName: 'waiting' });

    expect(result.response.message).toBe('Instance was already disconnected');
    expect(instance.logoutInstance).not.toHaveBeenCalled();
  });
});
