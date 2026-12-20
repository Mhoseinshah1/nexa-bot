import { describe, expect, it, vi } from 'vitest';
import type { GatewayCreateRequest } from '../../apps/api/src/modules/commerce/payments/application/gateway-invoice-ports';
import type { FetchLike } from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-adapter';
import { TonPaysV2Adapter } from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-v2-adapter';

const request: GatewayCreateRequest = {
  orderId: 'NX000000000000000001',
  amount: 2_500_000n,
  providerUserId: '1234567890',
  callbackUrl: 'https://shop.example/tonpays-v2/callback',
  buyerChatId: null,
  presentation: null,
  tonPaysV2: {
    accountId: '01900000-0000-7000-8000-000000000001',
    paymentMode: { mode: 'hosted', returnUrl: null },
  },
};

describe('TonPays V2 create response classification', () => {
  it.each([
    {
      status: 500,
      code: 'payment_card_unavailable',
      expected: { kind: 'UNKNOWN', code: 'payment_card_unavailable', httpStatus: 500 },
    },
    {
      status: 502,
      code: 'payment_card_unavailable',
      expected: { kind: 'UNKNOWN', code: 'payment_card_unavailable', httpStatus: 502 },
    },
    {
      status: 503,
      code: 'payment_card_unavailable',
      expected: {
        kind: 'RATE_LIMITED',
        code: 'payment_card_unavailable',
        httpStatus: 503,
        retryAfterMs: 60_000,
      },
    },
    {
      status: 429,
      code: 'rate_limited',
      expected: { kind: 'RATE_LIMITED', code: 'http_error', httpStatus: 429, retryAfterMs: 60_000 },
    },
    {
      status: 400,
      code: 'order_id_already_used',
      expected: { kind: 'AMBIGUOUS', code: 'order_id_already_used', httpStatus: 400 },
    },
  ])('classifies HTTP $status with $code', async ({ status, code, expected }) => {
    const fetch = vi
      .fn<FetchLike>()
      .mockResolvedValue(
        Response.json(
          { success: false, code, data: null },
          { status, headers: { 'Retry-After': '60' } },
        ),
      );
    const adapter = new TonPaysV2Adapter(fetch);

    expect(await adapter.createInvoice('tpk_fixture_synthetic', request)).toEqual(expected);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      'https://api.tonpays.org/api/v2/invoices/',
      expect.objectContaining({ method: 'POST', redirect: 'error' }),
    );
  });
});
