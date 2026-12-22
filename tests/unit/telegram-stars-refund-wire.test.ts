import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  telegramGetStarTransactions,
  telegramRefundStarPayment,
} from '../../apps/api/src/infrastructure/telegram/send-message.js';

const telegram = {
  apiBaseUrl: 'https://telegram.example.test',
  token: 'synthetic-token',
  timeoutMs: 1_000,
};
const charge = { telegramUserId: '1700000000000', telegramPaymentChargeId: 'synthetic-charge' };
const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }));

afterEach(() => vi.unstubAllGlobals());

describe('Telegram Stars refund transport', () => {
  it('sends one native refund for the exact user and charge and requires boolean true', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(ok(true));
    vi.stubGlobal('fetch', request);
    expect(await telegramRefundStarPayment({ ...telegram, ...charge })).toBe(true);
    expect(request).toHaveBeenCalledOnce();
    const [url, options] = request.mock.calls[0] ?? [];
    expect(url).toBe('https://telegram.example.test/botsynthetic-token/refundStarPayment');
    expect(JSON.parse(String(options?.body))).toEqual({
      user_id: 1_700_000_000_000,
      telegram_payment_charge_id: 'synthetic-charge',
    });
    expect(options?.redirect).toBe('error');
  });

  it.each([false, 'true', { refunded: true }, null])(
    'does not treat result %j as confirmation or initiate another refund',
    async (result) => {
      const request = vi.fn<typeof fetch>().mockResolvedValueOnce(ok(result));
      vi.stubGlobal('fetch', request);
      expect(await telegramRefundStarPayment({ ...telegram, ...charge })).toBe(false);
      expect(request).toHaveBeenCalledOnce();
    },
  );

  it('does not send for an invalid payer or an already aborted attempt', async () => {
    const request = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', request);
    expect(await telegramRefundStarPayment({ ...telegram, ...charge, telegramUserId: '01' })).toBe(
      false,
    );
    const controller = new AbortController();
    controller.abort();
    expect(
      await telegramRefundStarPayment({ ...telegram, ...charge, signal: controller.signal }),
    ).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('uses the read-only method with a bounded page and passes the lease cancellation through', async () => {
    const controller = new AbortController();
    const request = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
      controller.abort();
      expect(options?.signal?.aborted).toBe(true);
      throw new DOMException('Aborted', 'AbortError');
    });
    vi.stubGlobal('fetch', request);
    expect(
      await telegramGetStarTransactions({
        ...telegram,
        offset: 100,
        limit: 100,
        signal: controller.signal,
      }),
    ).toBeNull();
    const [url, options] = request.mock.calls[0] ?? [];
    expect(url).toBe('https://telegram.example.test/botsynthetic-token/getStarTransactions');
    expect(JSON.parse(String(options?.body))).toEqual({ offset: 100, limit: 100 });
    expect(options?.signal?.aborted).toBe(true);
    expect(await telegramGetStarTransactions({ ...telegram, offset: 0, limit: 101 })).toBeNull();
    expect(request).toHaveBeenCalledOnce();
  });
});
