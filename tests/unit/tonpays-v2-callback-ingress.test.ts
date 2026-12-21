import { createHmac } from 'node:crypto';
import type { ScopeContext } from '@nexa/contracts';
import { describe, expect, it, vi } from 'vitest';
import { FixedClock } from '../../apps/api/src/infrastructure/clock';
import type { TransactionScope } from '../../apps/api/src/infrastructure/persistence/unit-of-work';
import {
  TonPaysV2CallbackIngress,
  tonPaysV2CallbackPath,
} from '../../apps/api/src/modules/commerce/payments/application/tonpays-v2-callback-ingress';
import { authenticateTonPaysV2Callback } from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-v2-callback-authenticator';

const now = new Date('2026-12-12T11:11:07.552Z');
const scope = { tenantId: 'aa000000-0000-4000-8000-000000000001' as never, botInstanceId: null };
const accountId = 'bb000000-0000-4000-8000-000000000002';
const fixtureKey = 'whsec_isolated_v2_fixture';

function request() {
  const body = Buffer.from(
    JSON.stringify({
      event: 'invoice.approved',
      invoice_id: 'TP-3SSCGYT3XR',
      order_id: 'ORDER-1024',
      status: 'approved',
      payer: 'fixture_payer',
      currency: 'IRR',
      request_amount: 2500000,
      final_amount: 2509250,
      paid_amount: 2509250,
      payer_fee_amount: 0,
      merchant_fee_amount: 375000,
      rejection: null,
      created_at: '2026-12-12T14:30:23.803883+03:30',
      updated_at: '2026-12-12T14:41:07.552310+03:30',
    }),
  );
  const timestamp = Math.floor(now.getTime() / 1000);
  const signature = createHmac('sha256', fixtureKey)
    .update(`${timestamp}.`)
    .update(body)
    .digest('hex');
  return {
    body,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-tonpays-signature': `t=${timestamp},v1=${signature}`,
      'x-tonpays-delivery': '7351846092',
      'x-tonpays-attempt': '1',
      'x-tonpays-event': 'invoice.approved',
      'x-tonpays-invoice-id': 'TP-3SSCGYT3XR',
    },
  };
}

function fixture(withMetrics = false) {
  const tx: TransactionScope = { scope, tx: {} as TransactionScope['tx'] };
  const commit = vi.fn(async () => {});
  const stored = vi.fn(async (): Promise<'STORED' | 'DUPLICATE' | 'CONFLICT'> => 'STORED');
  const active = vi.fn(async () => true);
  const readKeys = vi.fn(async (): Promise<{ active: string } | null> => ({ active: fixtureKey }));
  const countCallback = vi.fn(async () => {});
  const receive = new TonPaysV2CallbackIngress({
    clock: new FixedClock(now),
    uow: {
      async run<T>(_scope: ScopeContext, action: (transaction: TransactionScope) => Promise<T>) {
        const result = await action(tx);
        await commit();
        return result;
      },
      runSnapshot: vi.fn(),
      runNested: vi.fn(),
    },
    scopeActivity: { scopeIsActive: active },
    inbox: { record: stored, claimDue: vi.fn(), complete: vi.fn(), findApproved: vi.fn() },
    authenticate: authenticateTonPaysV2Callback,
    ...(withMetrics ? { countCallback } : {}),
    readKeys,
  });
  return { receive, commit, stored, active, readKeys, countCallback, tx };
}

describe('TonPays V2 callback ingress', () => {
  it('uses the dedicated account-scoped path and persists an exact, allow-listed projection', async () => {
    const { receive, stored, active, readKeys, tx } = fixture();
    expect(tonPaysV2CallbackPath(scope.tenantId, accountId)).toBe(
      `/payments/webhook/tonpays_v2/${scope.tenantId}/${accountId}`,
    );
    expect(await receive.receive(scope, accountId, request())).toBe('STORED');
    expect(readKeys).toHaveBeenCalledWith(scope, accountId, tx);
    expect(active).toHaveBeenCalledWith(scope, tx);
    expect(stored).toHaveBeenCalledExactlyOnceWith(
      scope,
      {
        providerAccountId: accountId,
        deliveryId: '7351846092',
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
        receivedAt: now,
      },
      tx,
    );
  });

  it('refuses different raw bytes, contradictory headers, and a missing account before writing', async () => {
    const { receive, stored, readKeys } = fixture();
    const original = request();
    const differentBytes = Buffer.concat([original.body, Buffer.from(' ')]);
    expect(await receive.receive(scope, accountId, { ...original, body: differentBytes })).toBe(
      'UNVERIFIED',
    );
    expect(
      await receive.receive(scope, accountId, {
        ...original,
        headers: { ...original.headers, 'x-tonpays-event': 'invoice.rejected' },
      }),
    ).toBe('MALFORMED');
    readKeys.mockResolvedValueOnce(null);
    expect(await receive.receive(scope, accountId, original)).toBe('UNVERIFIED');
    expect(stored).not.toHaveBeenCalled();
  });

  it('leaves a stopped tenant unsaved and propagates a failed commit for a provider retry', async () => {
    const { receive, active, stored, commit } = fixture();
    active.mockResolvedValueOnce(false);
    expect(await receive.receive(scope, accountId, request())).toBe('INACTIVE');
    expect(stored).not.toHaveBeenCalled();

    commit.mockRejectedValueOnce(new Error('temporary database failure'));
    await expect(receive.receive(scope, accountId, request())).rejects.toThrow(
      'temporary database failure',
    );
    expect(stored).toHaveBeenCalledTimes(1);
  });

  it('counts only committed outcomes for a known active account, independently of webhook success', async () => {
    const { receive, commit, countCallback, stored, readKeys, active } = fixture(true);
    countCallback.mockRejectedValueOnce(new Error('synthetic diagnostics outage'));
    expect(await receive.receive(scope, accountId, request())).toBe('STORED');
    expect(countCallback).toHaveBeenCalledExactlyOnceWith(scope, 'accepted');
    expect(commit.mock.invocationCallOrder[0]).toBeLessThan(
      countCallback.mock.invocationCallOrder[0]!,
    );

    stored.mockResolvedValueOnce('DUPLICATE');
    expect(await receive.receive(scope, accountId, request())).toBe('DUPLICATE');
    expect(countCallback).toHaveBeenLastCalledWith(scope, 'duplicate');

    const unsigned = request();
    delete (unsigned.headers as Record<string, string>)['x-tonpays-signature'];
    expect(await receive.receive(scope, accountId, unsigned)).toBe('UNVERIFIED');
    await vi.waitFor(() => expect(countCallback).toHaveBeenLastCalledWith(scope, 'invalid'));

    readKeys.mockResolvedValueOnce(null);
    expect(await receive.receive(scope, accountId, unsigned)).toBe('UNVERIFIED');
    active.mockResolvedValueOnce(false);
    expect(await receive.receive(scope, accountId, unsigned)).toBe('UNVERIFIED');
    commit.mockRejectedValueOnce(new Error('synthetic transaction failure'));
    await expect(receive.receive(scope, accountId, request())).rejects.toThrow();
    expect(countCallback.mock.calls).toHaveLength(3);
  });
});
