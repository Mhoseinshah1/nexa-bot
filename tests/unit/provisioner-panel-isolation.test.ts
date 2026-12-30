import { describe, expect, it } from 'vitest';
import type { TenantContext, TenantId } from '@nexa/contracts';
import {
  TenantFanOut,
  type LoopTenantScope,
} from '../../apps/api/src/infrastructure/lifecycle/tenant-pass';
import {
  ProvisionerLoop,
  PROVISIONER_TENANT_PARALLELISM,
} from '../../apps/api/src/modules/commerce/provisioning/application/provisioner-loop';
import type {
  ProvisionerService,
  ProvisionDispatch,
} from '../../apps/api/src/modules/commerce/provisioning/application/provisioner.service';
import type { DeliveryService } from '../../apps/api/src/modules/commerce/provisioning/application/delivery.service';
import type { OperationOutcomeAnnouncer } from '../../apps/api/src/modules/commerce/messaging/application/operation-outcome-announcer';

const scope = { tenantId: 'tenant', botInstanceId: null } as unknown as TenantContext;
function fixture(
  queue: string[],
  perform: (panel: string) => Promise<'TIMEOUT' | null>,
  tenants?: LoopTenantScope,
) {
  let now = 0;
  const started: string[] = [];
  const announced: string[] = [];
  let delivered = 0;
  const executor = {
    async runOnce(_scope: TenantContext, dispatch?: ProvisionDispatch) {
      const service = (panel: string) => (panel === 'moved' ? 'slow' : panel);
      const index = queue.findIndex(
        (panel) =>
          (!tenants || panel === _scope.tenantId) &&
          !dispatch?.excludedPanels.includes(panel) &&
          !dispatch?.excludedServices.includes(service(panel)),
      );
      if (index < 0) return { kind: 'IDLE' };
      const panelId = queue.splice(index, 1)[0]!;
      dispatch?.claimed(panelId, service(panelId));
      started.push(panelId);
      const failureKind = await perform(panelId);
      return {
        kind: 'ATTEMPTED',
        operationId: panelId,
        panelId,
        operationType: 'PROVISION',
        outcome: failureKind ? 'UNKNOWN' : 'SUCCEEDED',
        failureKind,
      };
    },
  } as unknown as ProvisionerService;
  const delivery = {
    deliverDue: async () => {
      delivered += 1;
    },
  } as unknown as DeliveryService;
  const outcomes = {
    announce: async (_scope: TenantContext, id: string) => {
      announced.push(id);
    },
    announceDue: async () => 0,
  } as unknown as OperationOutcomeAnnouncer;
  const lane = { settleDue: async () => 0 };
  const loop = new ProvisionerLoop(executor, delivery, outcomes, {
    scope: tenants ?? (() => scope),
    cashback: lane,
    referrals: lane,
    serviceRefunds: lane,
    now: () => now,
    tickMs: 1000,
    logger: { info: () => undefined, error: () => undefined },
  });
  return {
    loop,
    started,
    announced,
    delivered: () => delivered,
    advance: () => {
      now += 60_000;
    },
  };
}

describe('provisioner panel isolation', () => {
  it('finishes and delivers another panel before a hung panel returns, with one job per panel', async () => {
    let release!: () => void;
    const hanging = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = fixture(['slow', 'slow', 'moved', 'fast'], async (panel) => {
      if (panel === 'slow') await hanging;
      return null;
    });
    const tick = f.loop.tick();
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(f.started).toEqual(['slow', 'fast']);
      expect(f.announced).toEqual(['fast']);
      expect(f.delivered()).toBeGreaterThan(0);
    } finally {
      release();
      await tick;
    }
    expect(f.started).toEqual(['slow', 'fast', 'slow', 'moved']);
  });

  it('rechecks an idle lane on the next tick while the first panel is still hanging', async () => {
    let release!: () => void;
    const hanging = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queue = ['slow'];
    const f = fixture(queue, async (panel) => {
      if (panel === 'slow') await hanging;
      return null;
    });
    const tick = f.loop.tick();
    try {
      await new Promise((resolve) => setImmediate(resolve));
      f.advance();
      await f.loop.tick();
      await new Promise((resolve) => setImmediate(resolve));
      expect(f.loop.isWorking(60_000)).toBe(false);
      queue.push('slow', 'moved', 'fast');
      await f.loop.tick();
      await new Promise((resolve) => setImmediate(resolve));
      expect(f.started).toEqual(['slow', 'fast']);
      expect(f.announced).toEqual(['fast']);
      expect(f.delivered()).toBeGreaterThan(0);
    } finally {
      release();
      await tick;
    }
  });

  it('serves a hosted tenant while the installation tenant is blocked', async () => {
    const tenants = new TenantFanOut({
      installationTenantId: () => 'owner' as TenantId,
      activeTenants: async () => ['owner', 'hosted'] as TenantId[],
      now: () => 0,
      logger: { error: () => undefined },
    }).pass('provisioner', { budgetMs: 1000, parallelism: PROVISIONER_TENANT_PARALLELISM });
    let release!: () => void;
    const hanging = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = fixture(
      ['owner', 'hosted'],
      async (panel) => {
        if (panel === 'owner') await hanging;
        return null;
      },
      tenants,
    );
    const tick = f.loop.tick();
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(f.announced).toEqual(['hosted']);
      expect(f.delivered()).toBeGreaterThan(0);
    } finally {
      release();
      await tick;
    }
  });

  it('backs off repeated timeouts on just that panel, then permits a probe', async () => {
    const queue = ['bad', 'bad', 'bad', 'good'];
    const f = fixture(queue, async (panel) => (panel === 'bad' ? 'TIMEOUT' : null));
    await f.loop.tick();
    expect(queue).toEqual(['bad']);
    queue.push('good');
    await f.loop.tick();
    expect(queue).toEqual(['bad']);
    f.advance();
    await f.loop.tick();
    expect(queue).toEqual([]);
  });
});
