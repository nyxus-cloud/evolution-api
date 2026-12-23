import { describe, expect, it, vi } from 'vitest';

const init = vi.hoisted(() => vi.fn());

vi.mock('@api/server.module', () => ({ channelController: { init } }));

import { WAMonitoringService } from '@api/services/monitor.service';

describe('WAMonitoringService boot connect', () => {
  it('keeps an instance whose first connect fails, so it can retry and be reached', async () => {
    const instance = {
      setInstance: vi.fn(),
      connectToWhatsapp: vi.fn(async () => {
        throw new Error('stored credentials could not be read');
      }),
    };
    init.mockReturnValue(instance);
    const monitor = Object.assign(Object.create(WAMonitoringService.prototype), {
      waInstances: {},
      logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
      configService: {},
    });

    await monitor.setInstance(
      { instanceId: 'id-1', instanceName: 'paired', integration: 'WHATSAPP-BAILEYS', connectionStatus: 'open' },
      0,
    );

    expect(instance.connectToWhatsapp).toHaveBeenCalledTimes(1);
    expect(monitor.waInstances.paired).toBe(instance);
  });
});
