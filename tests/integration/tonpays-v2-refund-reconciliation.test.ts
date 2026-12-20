import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PaymentId } from '@nexa/contracts';
import {
  customers,
  gatewayInvoices,
  paymentGatewayCredentials,
  paymentGateways,
  payments,
  walletEntries,
} from '../../apps/api/src/infrastructure/persistence/schema';
import type { TonPaysV2RefundLookup } from '../../apps/api/src/modules/commerce/payments/application/tonpays-v2-refund.ports';
import { DrizzleTonPaysV2RefundReconciliationRepository } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-tonpays-v2-refund-reconciliation';
import { createTestContext, tenantA, tenantB, type TestContext } from './harness';

const start = new Date('2026-12-12T11:11:07.552Z');
const after = (ms: number) => new Date(start.getTime() + ms);
const paymentId = 'cc000000-0000-4000-8000-000000000001' as PaymentId;
const accountId = 'bb000000-0000-4000-8000-000000000001';
const customerId = 'dd000000-0000-4000-8000-000000000001';
const invoiceId = 'TP-3SSCGYT3XR';
const mode = { mode: 'custom', source: 'telegram', returnUrl: null } as const;
const identity = {
  paymentId,
  providerAccountId: accountId,
  invoiceId,
  amount: 500000n,
  currency: 'IRR',
  paymentMode: mode,
} as const;
const payout = {
  kind: 'OBSERVED',
  invoiceId,
  publicId: 4817203396n,
  amount: 500000n,
  status: 'paid',
  updatedAt: '2026-12-12T14:41:07.552320+03:30',
} as const;

describe('TonPays V2 overpayment reconciliation persistence', () => {
  let context: TestContext;
  let repository: DrizzleTonPaysV2RefundReconciliationRepository;

  beforeAll(async () => {
    context = await createTestContext();
    repository = new DrizzleTonPaysV2RefundReconciliationRepository(context.applicationDatabase.db);
  }, 120_000);

  afterAll(async () => {
    await context?.close();
  });

  beforeEach(async () => {
    await context.reset();
    const owner = context.container.database.db;
    await owner.insert(customers).values({
      id: customerId,
      tenantId: tenantA.tenantId,
      telegramUserId: '1122334455',
    });
    await owner.insert(payments).values({
      id: paymentId,
      tenantId: tenantA.tenantId,
      customerId,
      method: 'GATEWAY',
      gatewayProvider: 'TONPAYS_V2',
      currency: 'IRR',
      amount: 2500000n,
      reference: 'fixture-v2-refund',
    });
    await owner
      .insert(paymentGateways)
      .values({
        tenantId: tenantA.tenantId,
        provider: 'TONPAYS_V2',
        status: 'DISABLED',
      })
      .onConflictDoNothing();
    await owner.insert(paymentGatewayCredentials).values({
      id: accountId,
      tenantId: tenantA.tenantId,
      provider: 'TONPAYS_V2',
      apiKeyCiphertext: 'unused-fixture-ciphertext',
      apiKeyKeyId: 'unused-fixture-key-id',
      apiKeySetAt: start,
    });
    await owner.insert(gatewayInvoices).values({
      tenantId: tenantA.tenantId,
      paymentId,
      provider: 'TONPAYS_V2',
      providerOrderId: 'NX1234567890abcdef12',
      providerInvoiceId: invoiceId,
      providerUserId: '1234567890',
      creationState: 'CREATED',
      createdInvoiceAt: start,
      providerUnit: 'IRR',
      conversionPolicy: 'SAME_UNIT',
      sentAmount: 2500000n,
      finalAmount: 2509250n,
      tonPaysV2AccountId: accountId,
      tonPaysV2Mode: mode,
      tonPaysV2OverpaymentAmount: 500000n,
      providerStatus: 'need_action_more',
    });
    await context.container.uow.run(tenantA, async (tx) => {
      expect(await repository.schedule(tenantA, identity, start, after(1000), tx)).toBe(true);
    });
  });

  const bindRegistered = () =>
    context.container.uow.run(tenantA, (tx) =>
      repository.bindRegistered(tenantA, paymentId, payout.publicId, tx),
    );

  const claim = (ms: number) =>
    context.container.uow.run(tenantA, (tx) =>
      repository.claimDue(tenantA, { at: after(ms), leaseUntil: after(ms + 1000), limit: 1 }, tx),
    );

  async function complete(ms: number, result: TonPaysV2RefundLookup) {
    const [lease] = await claim(ms);
    expect(lease).toBeDefined();
    const written = await context.container.uow.run(tenantA, (tx) =>
      repository.complete(
        tenantA,
        lease!,
        result,
        {
          at: after(ms + 100),
          nextInquiryAt: after(ms + 1000),
        },
        tx,
      ),
    );
    expect(written).toBe(true);
  }

  it('keeps 404 unknown, rejects an older same-millisecond response, and records one proven payout', async () => {
    expect(await bindRegistered()).toBe(true);
    expect(await repository.find(tenantB, paymentId)).toBeNull();
    expect(await repository.find(tenantA, paymentId)).toMatchObject({
      status: 'unknown',
      providerPublicId: payout.publicId,
    });
    await complete(1000, { kind: 'UNKNOWN', reason: 'NOT_FOUND' });
    expect(await repository.find(tenantA, paymentId)).toMatchObject({ status: 'unknown' });
    await complete(2000, {
      ...payout,
      status: 'processing',
      updatedAt: '2026-12-12T14:41:07.552319+03:30',
    });
    await complete(3000, { ...payout, updatedAt: '2026-12-12T14:41:07.552318+03:30' });
    expect(await repository.find(tenantA, paymentId)).toMatchObject({ status: 'processing' });
    await complete(4000, payout);
    expect(await repository.find(tenantA, paymentId)).toMatchObject({
      status: 'paid',
      amount: identity.amount,
      currency: 'IRR',
      providerPublicId: payout.publicId,
      needsReview: false,
    });
    expect(await claim(5000)).toEqual([]);
    expect(await context.container.database.db.select().from(walletEntries)).toEqual([]);
  });

  it.each([
    { ...payout, amount: 500001n },
    { ...payout, invoiceId: 'TP-OTHER' },
    { ...payout, publicId: 4817203397n },
  ])('moves mismatched payout evidence to review without marking paid', async (observation) => {
    expect(await bindRegistered()).toBe(true);
    await complete(1000, observation);
    expect(await repository.find(tenantA, paymentId)).toMatchObject({
      status: 'unknown',
      providerPublicId: payout.publicId,
      needsReview: true,
    });
    expect(await claim(2000)).toEqual([]);
  });

  it('distinguishes an existing refund reference from proof that its card destination is set', async () => {
    await complete(1000, { ...payout, status: 'pending' });
    expect(await repository.find(tenantA, paymentId)).toMatchObject({
      status: 'pending',
      providerPublicId: payout.publicId,
      destinationRegistered: false,
    });
    const sameSchedule = () =>
      context.container.uow.run(tenantA, (tx) =>
        repository.schedule(tenantA, identity, after(1250), after(2000), tx),
      );
    expect(await sameSchedule()).toBe(true);
    expect(await bindRegistered()).toBe(true);
    expect(await sameSchedule()).toBe(false);
    expect(await repository.find(tenantA, paymentId)).toMatchObject({
      status: 'pending',
      destinationRegistered: true,
    });
  });
});
