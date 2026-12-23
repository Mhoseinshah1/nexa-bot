import { describe, expect, it, vi } from 'vitest';
import type { ActorContext, LuckyWheelPlanSnapshot, TenantContext, UserId } from '@nexa/contracts';
import type { TransactionScope } from '../../apps/api/src/infrastructure/persistence/unit-of-work.js';
import {
  LuckyWheelFulfillment,
  type LuckyWheelFulfillmentDeps,
} from '../../apps/api/src/modules/commerce/lucky-wheel/application/lucky-wheel-fulfillment.js';
import type { LiveWheelAward } from '../../apps/api/src/modules/commerce/lucky-wheel/application/ports.js';

const scope = {} as TenantContext;
const actor = { surface: 'TELEGRAM' } as ActorContext;
const tx = {} as TransactionScope;
const customerId = '0195aaaa-2222-7000-8000-000000000001' as UserId;
const serviceId = '0195aaaa-2222-7000-8000-000000000002';
const awardId = '0195aaaa-2222-7000-8000-000000000003';
const productId = '0195aaaa-2222-7000-8000-000000000004';
const panelId = '0195aaaa-2222-7000-8000-000000000005';
const now = new Date('2026-12-20T08:30:00Z');
const commonPrize = { id: awardId, title: 'prize', chanceBps: 10_000, enabled: true };
const emptyDelivery = {
  awardId,
  customerId,
  serviceId: null,
  operationIds: [],
  planSnapshot: null,
};

function setup() {
  const deps = {
    clock: { now: () => now },
    ids: { uuid: () => 'ledger-entry' },
    settings: { valueOf: vi.fn().mockResolvedValue('IRT') },
    audit: { record: vi.fn() },
    outbox: { write: vi.fn() },
    uow: { runNested: vi.fn((_scope, nested, action) => action(nested)) },
    wallet: { lockCustomer: vi.fn().mockResolvedValue(true), append: vi.fn() },
    products: { findById: vi.fn() },
    orders: {
      findById: vi.fn().mockResolvedValue(null),
      create: vi.fn((_scope, draft) => Promise.resolve({ ...draft, state: 'DRAFT' })),
      transition: vi.fn().mockResolvedValue(true),
    },
    usernames: {
      modesFor: vi.fn().mockResolvedValue(['AUTOMATIC']),
      require: vi.fn().mockResolvedValue({}),
    },
    services: {
      findById: vi.fn().mockResolvedValue({ id: serviceId, customerId }),
      findByOrderId: vi.fn(),
      lockLifecycle: vi.fn(),
    },
    operations: { findById: vi.fn() },
    provisioning: {
      prepareCommercialAction: vi.fn().mockResolvedValue({ outcome: 'FULFILLABLE' }),
      planGrant: vi.fn(),
      prepareFulfilment: vi.fn().mockResolvedValue({ outcome: 'FULFILLABLE' }),
      planForSettledOrder: vi.fn().mockResolvedValue({
        operation: { id: 'provision' },
        service: { id: serviceId },
      }),
    },
  };
  return {
    deps,
    fulfillment: new LuckyWheelFulfillment(deps as unknown as LuckyWheelFulfillmentDeps),
  };
}

describe('live wheel fulfillment', () => {
  it('uses the award as the unique wallet credit reference and emits once', async () => {
    const { deps, fulfillment } = setup();
    const entry = {
      id: 'ledger-entry',
      customerId,
      amount: { amountMinor: 123n, currency: 'IRT' },
    };
    deps.wallet.append
      .mockResolvedValueOnce({ entry, inserted: true })
      .mockResolvedValueOnce({ entry, inserted: false });
    const award = {
      ...emptyDelivery,
      prize: {
        ...commonPrize,
        kind: 'WALLET' as const,
        amountMinor: '123',
        currency: 'IRT' as const,
      },
    };
    await expect(fulfillment.advance(scope, actor, award, tx)).resolves.toMatchObject({
      status: 'DELIVERED',
    });
    await expect(fulfillment.advance(scope, actor, award, tx)).resolves.toMatchObject({
      status: 'DELIVERED',
    });
    expect(deps.wallet.append).toHaveBeenNthCalledWith(
      2,
      scope,
      expect.objectContaining({ reference: `lucky-wheel:${awardId}`, reason: 'LUCK_WHEEL_WIN' }),
      tx,
    );
    expect(deps.outbox.write).toHaveBeenCalledTimes(1);
  });

  it('keeps the original service if the combined prize has started, and plans each component once', async () => {
    const { deps, fulfillment } = setup();
    deps.provisioning.planGrant
      .mockResolvedValueOnce({ outcome: 'PLANNED', operation: { id: 'traffic' } })
      .mockResolvedValueOnce({ outcome: 'PLANNED', operation: { id: 'time' } });
    const award = {
      ...emptyDelivery,
      serviceId,
      prize: { ...commonPrize, kind: 'VOLUME_TIME' as const, volumeBytes: '1024', days: 7 },
    };
    await expect(fulfillment.advance(scope, actor, award, tx)).resolves.toEqual({
      status: 'DELIVERING',
      operationIds: ['traffic'],
      reason: null,
    });
    deps.operations.findById.mockResolvedValueOnce({
      serviceId,
      type: 'ADD_TRAFFIC',
      state: 'UNKNOWN',
    });
    await expect(
      fulfillment.advance(scope, actor, { ...award, operationIds: ['traffic'] }, tx),
    ).resolves.toMatchObject({ status: 'DELIVERING', operationIds: ['traffic'] });
    expect(deps.provisioning.planGrant).toHaveBeenCalledTimes(1);
    deps.operations.findById.mockResolvedValueOnce({
      serviceId,
      type: 'ADD_TRAFFIC',
      state: 'SUCCEEDED',
    });
    await expect(
      fulfillment.advance(scope, actor, { ...award, operationIds: ['traffic'] }, tx),
    ).resolves.toMatchObject({ status: 'DELIVERING', operationIds: ['traffic', 'time'] });
    expect(deps.provisioning.planGrant).toHaveBeenNthCalledWith(
      2,
      scope,
      actor,
      expect.objectContaining({ serviceId, kind: 'ADD_TIME', durationDays: 7 }),
      now,
      tx,
    );
    deps.operations.findById.mockResolvedValueOnce({
      serviceId,
      type: 'ADD_TIME',
      state: 'SUCCEEDED',
    });
    await expect(
      fulfillment.advance(scope, actor, { ...award, operationIds: ['traffic', 'time'] }, tx),
    ).resolves.toMatchObject({ status: 'DELIVERED', operationIds: ['traffic', 'time'] });
    expect(deps.provisioning.planGrant).toHaveBeenCalledTimes(2);
  });

  it('keeps a partial combination on its original service when the final component fails', async () => {
    const { deps, fulfillment } = setup();
    deps.operations.findById.mockResolvedValue({
      serviceId,
      type: 'ADD_TIME',
      state: 'FAILED',
      nextAttemptAt: null,
    });
    const award = {
      ...emptyDelivery,
      serviceId,
      operationIds: ['traffic', 'time'],
      prize: { ...commonPrize, kind: 'VOLUME_TIME' as const, volumeBytes: '1024', days: 7 },
    };
    await expect(fulfillment.advance(scope, actor, award, tx)).resolves.toEqual({
      status: 'NEEDS_ATTENTION',
      operationIds: ['traffic', 'time'],
      reason: 'OPERATION_FAILED',
    });
    expect(deps.provisioning.planGrant).not.toHaveBeenCalled();
  });

  it('asks again, on an operator’s retry, only for a component the panel definitively refused', async () => {
    const { deps, fulfillment } = setup();
    const award = {
      ...emptyDelivery,
      serviceId,
      operationIds: ['traffic', 'time'],
      prize: { ...commonPrize, kind: 'VOLUME_TIME' as const, volumeBytes: '1024', days: 7 },
      replaceRefused: true as const,
    };
    const last = (state: string) =>
      deps.operations.findById.mockResolvedValue({
        id: 'time',
        serviceId,
        type: 'ADD_TIME',
        state,
        nextAttemptAt: null,
      });
    for (const state of ['UNKNOWN', 'ABANDONED', 'IN_FLIGHT', 'PLANNED']) {
      last(state);
      expect(await fulfillment.advance(scope, actor, award, tx)).toMatchObject({
        operationIds: ['traffic', 'time'],
      });
    }
    expect(deps.provisioning.planGrant).not.toHaveBeenCalled();

    last('FAILED');
    deps.provisioning.planGrant.mockResolvedValue({
      outcome: 'PLANNED',
      operation: { id: 'time-2' },
    });
    // The traffic that was already added is not added again, and a repeat plans under one key.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await fulfillment.advance(scope, actor, award, tx)).toEqual({
        status: 'DELIVERING',
        operationIds: ['traffic', 'time-2'],
        reason: null,
      });
    }
    const keys = deps.provisioning.planGrant.mock.calls.map(
      (call) => `${String(call[2].kind)} ${String(call[2].grantKey)}`,
    );
    expect(new Set(keys)).toEqual(new Set([`ADD_TIME lucky-wheel:${awardId}:after:time`]));
  });

  it('tells how far a running delivery has got without calling an unanswered one lost', async () => {
    const { deps, fulfillment } = setup();
    const award = { id: awardId, operationIds: ['one'], planSnapshot: null } as never;
    const phase = async (operation: object) => {
      deps.operations.findById.mockResolvedValue(operation);
      return fulfillment.deliveryPhase(scope, award);
    };
    expect(await phase({ state: 'PLANNED', attempts: 0 })).toBe('QUEUED');
    expect(await phase({ state: 'PLANNED', attempts: 1 })).toBe('WORKING');
    expect(await phase({ state: 'IN_FLIGHT', attempts: 1 })).toBe('WORKING');
    expect(await phase({ state: 'UNKNOWN', attempts: 1 })).toBe('UNCERTAIN');
    expect(
      await fulfillment.deliveryPhase(scope, { ...(award as object), operationIds: [] } as never),
    ).toBe('QUEUED');
    deps.services.findByOrderId.mockResolvedValue({ state: 'UNRECONCILED' });
    expect(
      await fulfillment.deliveryPhase(scope, { ...(award as object), planSnapshot: {} } as never),
    ).toBe('UNCERTAIN');
  });

  it('leaves a prize available for selection if the customer does not own the proposed service', async () => {
    const { deps, fulfillment } = setup();
    deps.services.findById.mockResolvedValue({ id: serviceId, customerId: 'another-customer' });
    const award = {
      ...emptyDelivery,
      serviceId,
      prize: { ...commonPrize, kind: 'TIME' as const, days: 7 },
    };
    await expect(fulfillment.advance(scope, actor, award, tx)).resolves.toMatchObject({
      status: 'AWAITING_SERVICE',
      operationIds: [],
      reason: 'SERVICE_UNAVAILABLE',
    });
    expect(deps.provisioning.planGrant).not.toHaveBeenCalled();
  });

  it.each(['INTRO_PLAN', 'SPECIAL_PLAN', 'MONTHLY_PLAN'] as const)(
    '%s provisions the frozen terms through the free order edge, with no ledger movement',
    async (kind) => {
      const { deps, fulfillment } = setup();
      const planSnapshot: LuckyWheelPlanSnapshot = {
        productId,
        panelId,
        title: 'frozen plan',
        durationDays: 30,
        trafficBytes: '1024',
        deviceLimit: 2,
      };
      deps.products.findById.mockResolvedValue({
        id: productId,
        title: 'edited',
        specification: { durationDays: 10 },
      });
      const award = {
        ...emptyDelivery,
        prize: { ...commonPrize, kind, planId: productId, quota: 10 },
        planSnapshot,
      };
      await expect(fulfillment.advance(scope, actor, award, tx)).resolves.toMatchObject({
        status: 'DELIVERING',
        operationIds: ['provision'],
      });
      expect(deps.orders.create).toHaveBeenCalledWith(
        scope,
        expect.objectContaining({
          id: awardId,
          customerId,
          purpose: 'WHEEL_PRIZE',
          line: expect.objectContaining({
            productId,
            panelId,
            title: 'frozen plan',
            specification: { durationDays: 30, trafficBytes: 1024n, deviceLimit: 2 },
          }),
          totals: expect.objectContaining({ total: { amountMinor: 0n, currency: 'IRT' } }),
        }),
        tx,
      );
      expect(deps.wallet.append).not.toHaveBeenCalled();
      deps.orders.findById.mockResolvedValue({ customerId, purpose: 'WHEEL_PRIZE', state: 'PAID' });
      deps.services.findByOrderId.mockResolvedValue({
        state: 'ACTIVE',
        subscriptionUrl: 'provisioned',
      });
      await expect(
        fulfillment.advance(scope, actor, { ...award, operationIds: ['provision'] }, tx),
      ).resolves.toMatchObject({ status: 'DELIVERED' });
      expect(deps.orders.create).toHaveBeenCalledTimes(1);
    },
  );
});

describe('giving a reservation back', () => {
  const service = (operationIds: string[]) =>
    ({
      id: awardId,
      customerId,
      status: 'NEEDS_ATTENTION',
      operationIds,
      prize: { ...commonPrize, kind: 'VOLUME_TIME', volumeBytes: '1024', days: 7 },
    }) as unknown as LiveWheelAward;
  const plan = {
    ...service([]),
    prize: { ...commonPrize, kind: 'MONTHLY_PLAN', planId: productId, quota: 1 },
  } as LiveWheelAward;

  it('is refused when one part of the reward was given, or may still be', async () => {
    const { deps, fulfillment } = setup();
    const refusal = (award: LiveWheelAward) => fulfillment.releaseRefusal(scope, award, tx);
    expect(await refusal(service([]))).toBeNull();
    deps.operations.findById
      .mockResolvedValueOnce({ state: 'SUCCEEDED' })
      .mockResolvedValueOnce({ state: 'FAILED', nextAttemptAt: null });
    expect(await refusal(service(['traffic', 'time']))).toBe('PART_DELIVERED');
    deps.operations.findById.mockReset().mockResolvedValue({ state: 'PLANNED' });
    expect(await refusal(service(['traffic']))).toBe('STILL_OPEN');
    deps.operations.findById.mockResolvedValue(null);
    expect(await refusal(service(['traffic']))).toBe('STILL_OPEN');
    deps.operations.findById.mockResolvedValue({ state: 'FAILED', nextAttemptAt: null });
    expect(await refusal(service(['traffic']))).toBeNull();
  });

  it('is refused for a plan whose service could still turn up on the panel', async () => {
    const { deps, fulfillment } = setup();
    const refusal = () => fulfillment.releaseRefusal(scope, plan, tx);
    expect(await refusal()).toBeNull();
    deps.orders.findById.mockResolvedValue({ state: 'SETTLED' });
    deps.services.findByOrderId.mockResolvedValue({ state: 'UNRECONCILED', subscriptionUrl: null });
    expect(await refusal()).toBe('STILL_OPEN');
    deps.services.findByOrderId.mockResolvedValue({
      state: 'ACTIVE',
      subscriptionUrl: 'https://x',
    });
    expect(await refusal()).toBe('PART_DELIVERED');
    deps.services.findByOrderId.mockResolvedValue({ state: 'TERMINATED', subscriptionUrl: null });
    expect(await refusal()).toBeNull();
  });
});
