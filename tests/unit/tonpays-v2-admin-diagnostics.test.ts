import { describe, expect, it } from 'vitest';
import { PaymentsController } from '../../apps/api/src/surfaces/web/payments.controller.js';
import { tonPaysV2InvoiceDiagnosticsOf } from '../../apps/api/src/surfaces/web/tonpays-v2-invoice-diagnostics.js';
import { RedisProviderDiagnostics } from '../../apps/api/src/modules/platform/providers/infrastructure/redis-provider-diagnostics.js';

const invoice = {
  provider: 'TONPAYS_V2',
  providerUnit: 'IRR',
  requestAmount: 9_007_199_254_740_993n,
  finalAmount: 9_007_199_254_741_493n,
  tonPaysV2PaidAmount: 9_007_199_254_743_993n,
  tonPaysV2RemainingAmount: -2_500n,
  tonPaysV2PayerFee: 300n,
  tonPaysV2MerchantFee: 0n,
  tonPaysV2OverpaymentAmount: 2_500n,
  creationAttempts: 1,
  creationRetryAt: null,
  inquiryAttempts: 3,
  nextInquiryAt: new Date('2026-12-20T08:30:00Z'),
} as const;

describe('TonPays V2 Web Admin diagnostics', () => {
  it('loads the scoped admin payment controller with the registered gateway contracts', () => {
    expect(PaymentsController).toBeTypeOf('function');
  });

  it('projects exact IRR evidence and retry status without leaking attempt details', () => {
    const stored = { ...invoice, providerUserId: 'private-payer', cardNumber: 'private-card' };
    expect(tonPaysV2InvoiceDiagnosticsOf(stored, 'processing')).toEqual({
      currency: 'IRR',
      requestAmount: '9007199254740993',
      finalAmount: '9007199254741493',
      paidAmount: '9007199254743993',
      remainingAmount: '-2500',
      payerFee: '300',
      merchantFee: '0',
      uniqueAmountAdjustment: '200',
      overpaymentAmount: '2500',
      refundStatus: 'processing',
      creationAttempts: 1,
      creationRetryAt: null,
      inquiryAttempts: 3,
      nextInquiryAt: '2026-12-20T08:30:00.000Z',
    });
  });

  it('keeps missing or inconsistent figures unknown', () => {
    const { tonPaysV2PayerFee: _missing, ...partial } = invoice;
    expect(tonPaysV2InvoiceDiagnosticsOf(partial, 'unrecognized')).toMatchObject({
      payerFee: null,
      uniqueAmountAdjustment: null,
      refundStatus: null,
    });
    expect(
      tonPaysV2InvoiceDiagnosticsOf({ ...invoice, finalAmount: invoice.requestAmount }, 'unknown'),
    ).toMatchObject({ uniqueAmountAdjustment: null, refundStatus: 'unknown' });
  });

  it('limits the projection to TonPays V2 attempts denominated in IRR', () => {
    expect(
      tonPaysV2InvoiceDiagnosticsOf({ ...invoice, provider: 'TONPAYS' }, 'paid'),
    ).toBeUndefined();
    expect(
      tonPaysV2InvoiceDiagnosticsOf({ ...invoice, providerUnit: 'IRT' }, 'paid'),
    ).toBeUndefined();
  });
});

it('keeps callback totals and response timings within the tenant, hour and diagnostics namespace', async () => {
  const hashes = new Map<string, Record<string, string>>();
  const retention = new Map<string, number>();
  const redis = {
    pipeline() {
      const operations: (() => void)[] = [];
      const pipeline = {
        hincrby(key: string, field: string, count: number) {
          operations.push(() => {
            const hash = hashes.get(key) ?? {};
            hash[field] = String(Number(hash[field] ?? 0) + count);
            hashes.set(key, hash);
          });
          return pipeline;
        },
        expire(key: string, seconds: number) {
          operations.push(() => retention.set(key, seconds));
          return pipeline;
        },
        eval(
          _script: string,
          _keyCount: number,
          key: string,
          responses: number,
          totalMs: number,
          maximumMs: number,
          seconds: number,
        ) {
          operations.push(() => {
            const previous = hashes.get(key) ?? {};
            hashes.set(key, {
              responses: String(Number(previous.responses ?? 0) + responses),
              totalMs: String(Number(previous.totalMs ?? 0) + totalMs),
              maximumMs: String(Math.max(Number(previous.maximumMs ?? 0), maximumMs)),
            });
            retention.set(key, seconds);
          });
          return pipeline;
        },
        async exec() {
          operations.forEach((op) => op());
        },
      };
      return pipeline;
    },
    async hgetall(key: string) {
      return hashes.get(key) ?? {};
    },
    async zcount() {
      return 0;
    },
  } as unknown as ConstructorParameters<typeof RedisProviderDiagnostics>[0];
  let now = Date.parse('2026-12-20T08:30:00Z');
  const diagnostics = new RedisProviderDiagnostics(redis, () => now);
  try {
    expect(await diagnostics.readTonPaysV2CallbackTraffic('a')).toBeNull();
    expect(await diagnostics.readTonPaysV2ResponseTime('a')).toBeNull();
    diagnostics.recordTonPaysV2ResponseTime('a', 100);
    diagnostics.recordTonPaysV2ResponseTime('a', 300);
    diagnostics.recordTonPaysV2ResponseTime('b', 42);
    diagnostics.recordTonPaysV2ResponseTime('a', Number.NaN);
    diagnostics.countTonPaysV2Callback('a', 'invalid');
    diagnostics.countTonPaysV2Callback('a', 'duplicate');
    diagnostics.countTonPaysV2Callback('b', 'accepted');
    diagnostics.count('a', 'loginRequests');
    await diagnostics.flush();

    expect(await diagnostics.readTonPaysV2CallbackTraffic('a')).toEqual({
      windowStartedAt: '2026-12-20T08:00:00.000Z',
      accepted: 0,
      invalid: 1,
      duplicate: 1,
    });
    expect(await diagnostics.readTonPaysV2CallbackTraffic('b')).toMatchObject({
      accepted: 1,
      invalid: 0,
      duplicate: 0,
    });
    expect((await diagnostics.read('a', null))?.loginRequests).toBe(1);
    expect(await diagnostics.read('a', null)).not.toHaveProperty('invalid');
    expect(await diagnostics.readTonPaysV2ResponseTime('a')).toEqual({
      windowStartedAt: '2026-12-20T08:00:00.000Z',
      responses: 2,
      averageMs: 200,
      maximumMs: 300,
    });
    expect(await diagnostics.readTonPaysV2ResponseTime('b')).toMatchObject({
      responses: 1,
      averageMs: 42,
      maximumMs: 42,
    });
    expect([...retention.values()]).toEqual(Array(5).fill(172_800));

    now += 60 * 60 * 1_000;
    expect(await diagnostics.readTonPaysV2CallbackTraffic('a')).toBeNull();
    expect(await diagnostics.readTonPaysV2ResponseTime('a')).toBeNull();
  } finally {
    await diagnostics.close();
  }
});
