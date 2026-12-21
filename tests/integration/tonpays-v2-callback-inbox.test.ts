import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  paymentGatewayCredentials,
  paymentGateways,
} from '../../apps/api/src/infrastructure/persistence/schema';
import type { TonPaysV2CallbackEvidence } from '../../apps/api/src/modules/commerce/payments/application/tonpays-v2-callback.ports';
import { DrizzleTonPaysV2CallbackInbox } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-tonpays-v2-callback-inbox';
import { createTestContext, tenantA, tenantB, type TestContext } from './harness';

const start = new Date('2026-12-12T11:11:07.552Z');
const accountA = 'bb000000-0000-4000-8000-000000000001';
const accountB = 'bb000000-0000-4000-8000-000000000002';
const evidence = {
  providerAccountId: accountA,
  deliveryId: 'approved-delivery',
  event: 'invoice.approved',
  invoiceId: 'TP-3SSCGYT3XR',
  orderId: 'ORDER-1024',
  payer: 'fixture_payer',
  currency: 'IRR',
  requestAmount: 2500000n,
  finalAmount: 2509250n,
  paidAmount: 2509250n,
  payerFeeAmount: 0n,
  merchantFeeAmount: 375000n,
  providerCreatedAt: '2026-12-12T14:30:23.803883+03:30',
  providerUpdatedAt: '2026-12-12T14:41:07.552310+03:30',
  receivedAt: start,
} satisfies TonPaysV2CallbackEvidence;

const after = (ms: number) => new Date(start.getTime() + ms);

describe('TonPays V2 durable callback inbox', () => {
  let context: TestContext;
  let inbox: DrizzleTonPaysV2CallbackInbox;

  beforeAll(async () => {
    context = await createTestContext();
    inbox = new DrizzleTonPaysV2CallbackInbox(context.applicationDatabase.db);
  }, 120_000);

  afterAll(async () => {
    await context?.close();
  });

  beforeEach(async () => {
    await context.reset();
    const owner = context.container.database.db;
    await owner
      .insert(paymentGateways)
      .values(
        [tenantA, tenantB].map((tenant) => ({
          tenantId: tenant.tenantId,
          provider: 'TONPAYS_V2',
          status: 'DISABLED',
        })),
      )
      .onConflictDoNothing();
    await owner.insert(paymentGatewayCredentials).values(
      [
        { scope: tenantA, id: accountA },
        { scope: tenantB, id: accountB },
      ].map(({ scope, id }) => ({
        id,
        tenantId: scope.tenantId,
        provider: 'TONPAYS_V2',
        apiKeyCiphertext: 'unused-fixture-ciphertext',
        apiKeyKeyId: 'unused-fixture-key-id',
        apiKeySetAt: start,
      })),
    );
  });

  it('deduplicates concurrent deliveries and events, keeping the first signed figures', async () => {
    const record = (input: TonPaysV2CallbackEvidence) =>
      context.container.uow.run(tenantA, (tx) => inbox.record(tenantA, input, tx));

    expect(await Promise.all([record(evidence), record(evidence)])).toEqual(
      expect.arrayContaining(['STORED', 'DUPLICATE']),
    );
    expect(await record({ ...evidence, deliveryId: 'same-event-redelivered' })).toBe('DUPLICATE');
    expect(await record({ ...evidence, paidAmount: evidence.paidAmount + 1n })).toBe('CONFLICT');
    expect(await record({ ...evidence, event: 'invoice.expired' })).toBe('CONFLICT');
    expect(await inbox.findApproved(tenantA, evidence)).toMatchObject({
      paidAmount: evidence.paidAmount,
      merchantFeeAmount: evidence.merchantFeeAmount,
    });
    expect(
      await inbox.findApproved(tenantA, { ...evidence, orderId: 'DIFFERENT-ORDER' }),
    ).toBeNull();
  });

  it('refuses another tenant’s credential and scopes lookup independently of caller input', async () => {
    await context.container.uow.run(tenantA, (tx) => inbox.record(tenantA, evidence, tx));
    expect(await inbox.findApproved(tenantB, evidence)).toBeNull();
    await expect(
      context.container.uow.run(tenantB, (tx) => inbox.record(tenantB, evidence, tx)),
    ).rejects.toThrow();
    expect(
      await context.container.uow.run(tenantB, (tx) =>
        inbox.record(tenantB, { ...evidence, providerAccountId: accountB }, tx),
      ),
    ).toBe('STORED');
  });

  it('reclaims expired leases and fences the previous worker before scheduling an inquiry', async () => {
    await context.container.uow.run(tenantA, (tx) => inbox.record(tenantA, evidence, tx));
    const claim = (at: Date, leaseUntil: Date) =>
      context.container.uow.run(tenantA, (tx) =>
        inbox.claimDue(tenantA, { at, leaseUntil, limit: 1 }, tx),
      );
    const [claimedA, claimedB] = await Promise.all([
      claim(start, after(1000)),
      claim(start, after(1000)),
    ]);
    expect(claimedA.length + claimedB.length).toBe(1);
    const first = [...claimedA, ...claimedB][0]!;
    const [recovered] = await claim(after(1000), after(2000));
    expect(recovered).toMatchObject({ id: first.id, attempts: first.attempts + 1 });
    expect(
      await context.container.uow.run(tenantA, (tx) =>
        inbox.complete(tenantA, first, { kind: 'SCHEDULED', at: after(1100) }, tx),
      ),
    ).toBe(false);
    expect(
      await context.container.uow.run(tenantA, (tx) =>
        inbox.complete(tenantA, recovered!, { kind: 'SCHEDULED', at: after(1100) }, tx),
      ),
    ).toBe(true);
    expect(await claim(after(2000), after(3000))).toEqual([]);
  });
});
