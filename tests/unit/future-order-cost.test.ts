import { describe, expect, it, vi } from 'vitest';
import type { FutureCostRules, TenantContext } from '@nexa/contracts';
import type { TransactionScope } from '../../apps/api/src/infrastructure/persistence/unit-of-work.js';
import { CostCaptureService } from '../../apps/api/src/modules/commerce/costs/application/cost-capture.service.js';
import type {
  CostRepository,
  CostedOrder,
  CostRuleRecord,
} from '../../apps/api/src/modules/commerce/costs/application/ports.js';

const now = new Date('2026-10-10T00:00:00Z');
const scope = {} as TenantContext;
const tx = {} as TransactionScope;
const GiB = 1024n ** 3n;
const settings: FutureCostRules = {
  sales: true,
  trial: true,
  gift: true,
  time: true,
  rateToman: 3000,
};

function setup(order: Partial<CostedOrder>, options: Partial<FutureCostRules> = {}) {
  const snapshot = vi.fn().mockResolvedValue(true);
  const grant = vi.fn().mockResolvedValue(undefined);
  const rules = vi.fn<CostRepository['rulesInForce']>().mockResolvedValue([]);
  const native = vi.fn().mockResolvedValue(true);
  const error = vi.fn();
  const row: CostedOrder = {
    id: 'order',
    purpose: 'NEW_SERVICE',
    currency: 'IRT',
    settledAt: now,
    productId: 'product',
    panelId: 'panel',
    trafficBytes: GiB / 2n,
    days: 1,
    listed: 2000n,
    discount: 0n,
    paid: 2000n,
    digitalLines: [],
    ...order,
  };
  const capture = new CostCaptureService({
    repository: {
      orderForCapture: vi.fn().mockResolvedValue(row),
      rulesInForce: rules,
      insertSnapshot: snapshot,
      nativeGiftOrder: native,
      insertTrafficGift: grant,
    } as unknown as CostRepository,
    fx: { quoteFor: vi.fn() },
    giftCurrency: async () => 'IRT',
    uow: { runNested: (_scope, transaction, work) => work(transaction) },
    logger: { error },
    futureRules: async () => ({ ...settings, ...options }),
  });
  const settle = async () => {
    if (row.purpose === 'TRIAL') await capture.trialDelivered(scope, row.id, now, tx);
    else await capture.orderSettled(scope, row.id, now, tx);
    expect(error).not.toHaveBeenCalled();
  };
  const gift = async () => {
    await capture.trafficGift(
      scope,
      {
        orderId: row.id,
        operationId: 'op',
        trafficBytes: GiB + 1n,
        productId: 'product',
        panelId: 'panel',
      },
      now,
      tx,
    );
    expect(error).not.toHaveBeenCalled();
  };
  return { settle, gift, snapshot, grant, rules, native };
}

describe('opt-in estimates for future VPN orders', () => {
  it.each([
    'NEW_SERVICE',
    'CUSTOM_SERVICE',
    'ADD_TRAFFIC',
    'RENEW',
    'ADD_TRAFFIC_TIME',
    'TRIAL',
  ] as const)(
    'uses the frozen traffic on %s and records the unit and conversion',
    async (purpose) => {
      const { settle, snapshot } = setup({ purpose, currency: 'IRR' });
      await settle();
      expect(snapshot).toHaveBeenCalledWith(
        scope,
        'order',
        expect.objectContaining({
          status: 'RECORDED',
          lines: [
            expect.objectContaining({
              component: 'PROVIDER',
              source: 'TRAFFIC_SETTING',
              basis: 'PER_GB',
              unitAmount: 3000n,
              amount: 1500n,
              currency: 'IRT',
              converted: 15000n,
            }),
          ],
        }),
        tx,
      );
    },
  );
  it.each([0, -1, 0.1])(
    'does not turn a missing or invalid rate (%s) into a free transfer',
    async (rateToman) => {
      for (const purpose of ['RENEW', 'TRIAL'] as const) {
        const { settle, snapshot } = setup({ purpose }, { rateToman });
        await settle();
        expect(snapshot).toHaveBeenCalledWith(
          scope,
          'order',
          expect.objectContaining({ status: 'UNKNOWN', lines: [] }),
          tx,
        );
      }
      const { gift, grant } = setup({}, { rateToman });
      await gift();
      expect(grant).toHaveBeenCalledWith(scope, expect.objectContaining({ amount: null }), tx);
    },
  );
  it('only a configured time extension has a known zero cost', async () => {
    for (const time of [false, true]) {
      const { settle, snapshot } = setup(
        { purpose: 'ADD_TIME', trafficBytes: 0n },
        { time, rateToman: 0 },
      );
      await settle();
      expect(snapshot).toHaveBeenCalledWith(
        scope,
        'order',
        expect.objectContaining(
          time
            ? {
                status: 'RECORDED',
                lines: [expect.objectContaining({ amount: 0n, converted: 0n })],
              }
            : { status: 'UNKNOWN', lines: [] },
        ),
        tx,
      );
    }
  });
  it('never applies a fallback to digital lines, devices or disabled sales', async () => {
    for (const purpose of ['DIGITAL_PRODUCT', 'ADD_DEVICES', 'NEW_SERVICE'] as const) {
      const { settle, snapshot } = setup({ purpose }, { sales: purpose !== 'NEW_SERVICE' });
      await settle();
      expect(snapshot).toHaveBeenCalledWith(
        scope,
        'order',
        expect.objectContaining({ status: 'UNKNOWN', lines: [] }),
        tx,
      );
    }
  });
  it('does not capture disabled trials', async () => {
    const { settle, snapshot } = setup({ purpose: 'TRIAL' }, { trial: false });
    await settle();
    expect(snapshot).not.toHaveBeenCalled();
  });
  it('respects explicit statements and withdrawals before fallback', async () => {
    for (const amount of [2000n, null]) {
      const { settle, snapshot, rules } = setup({});
      rules.mockResolvedValue([
        {
          id: 'rule',
          subject: 'PRODUCT',
          component: 'PROVIDER',
          basis: 'PER_ORDER',
          currency: 'IRT',
          amount,
        } as CostRuleRecord,
      ]);
      await settle();
      expect(snapshot).toHaveBeenCalledWith(
        scope,
        'order',
        expect.objectContaining({
          lines:
            amount === null
              ? []
              : [expect.objectContaining({ source: 'RULE', ruleId: 'rule', converted: amount })],
        }),
        tx,
      );
    }
  });
  it('prices a grant on the actual delta and rejects grants on non-native orders', async () => {
    const { gift, native, grant } = setup({}, { rateToman: 2100 });
    native.mockResolvedValueOnce(false);
    await gift();
    expect(grant).not.toHaveBeenCalled();
    await gift();
    expect(grant).toHaveBeenCalledWith(
      scope,
      expect.objectContaining({ amount: 2101n, ruleIds: [], trafficBytes: GiB + 1n }),
      tx,
    );
  });
});
