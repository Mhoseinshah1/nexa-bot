import { describe, expect, it, vi } from 'vitest';
import { withinTransaction } from '../../apps/api/src/infrastructure/transaction-boundary';
import { TonPaysV2Adapter } from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-v2-adapter';
import {
  TONPAYS_V2_MAXIMUM_RIAL,
  TONPAYS_V2_MINIMUM_RIAL,
} from '../../apps/api/src/modules/commerce/payments/domain/tonpays-v2';
import {
  TONPAYS_V2_BASE_URL,
  TonPaysV2Client,
} from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-v2-client';

const ORDER = 'NX000000000000000001';
const INVOICE = 'TP-MOCKINVOICE';
const PAYER = '2700000027';
const API_KEY = 'tpk_fixture_synthetic';
const CREATED = '2026-12-12T14:30:23.803883+03:30';
const UPDATED = '2026-12-12T15:02:11.204518+03:30';
const CREATE = { orderId: ORDER, amount: 2_500_000n, payer: PAYER } as const;

const hostedInvoice = {
  invoice_id: INVOICE,
  order_id: ORDER,
  description: 'خرید نمونه',
  payer: PAYER,
  currency: 'IRR',
  amount: 2_500_000,
  payer_fee_amount: 0,
  final_amount: 2_509_250,
  paid_amount: 0,
  remaining_amount: 2_509_250,
  web_invoice_url: `https://pay.tonpays.org/i/${INVOICE}`,
  bot_invoice_url: `https://t.me/TonPaysInvoiceApp?start=${INVOICE}`,
  callback_url: null,
  return_url: null,
  status: 'pending',
  rejection: null,
  verification: null,
  receipts: [],
  created_at: CREATED,
};

const refund = {
  public_id: 4_800_000_001,
  invoice_id: INVOICE,
  card_number: '0000000000000000',
  card_name: 'آزمایشی',
  amount: 500_000,
  status: 'pending',
  web_refund_url: 'https://refund.tonpays.org/r/4800000001?t=synthetic',
  receipts: [],
  created_at: CREATED,
  updated_at: UPDATED,
  cancelled_at: null,
};

function success(data: object, status = 201): Response {
  return Response.json({ success: true, message: 'Success.', data }, { status });
}

function failure(
  code: string,
  status: number,
  data: unknown = null,
  headers?: ResponseInit['headers'],
): Response {
  return Response.json(
    { success: false, code, message: 'Fixture reason', user_message: 'آزمایشی', data },
    { status, ...(headers === undefined ? {} : { headers }) },
  );
}

function clientFor(...responses: Response[]) {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  const client = new TonPaysV2Client({
    apiKey: API_KEY,
    fetch,
    webOrigin: 'https://shop.example/',
  });
  return { client, fetch };
}

describe('TonPays V2 HTTP transport with provider fixtures', () => {
  it('creates hosted and both custom sources using the same fixed HTTPS base and exact fields', async () => {
    const customInvoice = {
      ...hostedInvoice,
      card: { bank_name: 'نمونه', card_name: 'آزمایشی', card_number: '0000000000000000' },
      can_change_card: true,
      card_change_available_at: null,
    };
    const { client, fetch } = clientFor(
      success(hostedInvoice),
      success(customInvoice),
      success(customInvoice),
    );
    await expect(client.createInvoice(CREATE)).resolves.toEqual(hostedInvoice);
    await expect(
      client.createInvoice({ ...CREATE, mode: 'custom', source: 'telegram' }),
    ).resolves.toEqual(customInvoice);
    await expect(
      client.createInvoice({
        ...CREATE,
        mode: 'custom',
        source: 'web',
        callbackUrl: 'https://shop.example/gateway/callback',
        returnUrl: 'https://shop.example/return',
      }),
    ).resolves.toEqual(customInvoice);

    const sent = fetch.mock.calls.map(([url, init]) => ({
      url,
      method: init.method,
      redirect: init.redirect,
      headers: new Headers(init.headers),
      payload: JSON.parse(String(init.body)),
    }));
    expect(sent).toHaveLength(3);
    for (const call of sent) {
      expect(call.url).toBe(`${TONPAYS_V2_BASE_URL}/invoices/`);
      expect(call.method).toBe('POST');
      expect(call.redirect).toBe('error');
      expect(call.headers.get('x-api-key')).toBe(API_KEY);
      expect(call.headers.get('content-type')).toBe('application/json');
      expect(call.payload).toMatchObject({ order_id: ORDER, amount: 2_500_000, payer: PAYER });
    }
    expect(sent[0]?.payload).not.toHaveProperty('source');
    expect(sent[1]?.headers.get('origin')).toBeNull();
    expect(sent[1]?.payload).toMatchObject({ mode: 'custom', source: 'telegram' });
    expect(sent[2]?.headers.get('origin')).toBe('https://shop.example');
    expect(sent[2]?.payload).toMatchObject({
      mode: 'custom',
      source: 'web',
      callback_url: 'https://shop.example/gateway/callback',
      return_url: 'https://shop.example/return',
    });
  });

  it('enforces local create amount, payer, ID and source before sending', async () => {
    const { client, fetch } = clientFor(success(hostedInvoice), success(hostedInvoice));
    await expect(
      client.createInvoice({ ...CREATE, amount: TONPAYS_V2_MINIMUM_RIAL - 1n }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      client.createInvoice({ ...CREATE, amount: TONPAYS_V2_MAXIMUM_RIAL + 1n }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      client.createInvoice({ ...CREATE, amount: 100_000.1 as unknown as bigint }),
    ).rejects.toMatchObject({
      code: 'invalid_request',
    });
    await expect(client.createInvoice({ ...CREATE, payer: '@alias' })).rejects.toMatchObject({
      code: 'invalid_request',
    });
    // P. 49: only the custom Web gateway may name its payer by anything but a numeric id.
    for (const payer of ['customer_27', '27']) {
      await expect(client.createInvoice({ ...CREATE, payer })).rejects.toMatchObject({
        code: 'invalid_request',
      });
    }
    for (const expirationMinutes of [9, 4321, 60.5]) {
      await expect(client.createInvoice({ ...CREATE, expirationMinutes })).rejects.toMatchObject({
        code: 'invalid_request',
      });
    }
    await expect(client.createInvoice({ ...CREATE, orderId: ORDER + '1' })).rejects.toMatchObject({
      code: 'invalid_request',
    });
    await expect(client.createInvoice({ ...CREATE, mode: 'custom' })).rejects.toMatchObject({
      code: 'invalid_request',
    });
    await expect(client.getInvoice('../refunds')).rejects.toMatchObject({
      code: 'invalid_request',
    });
    expect(fetch).not.toHaveBeenCalled();
    await client.createInvoice({ ...CREATE, amount: TONPAYS_V2_MINIMUM_RIAL });
    await client.createInvoice({ ...CREATE, amount: TONPAYS_V2_MAXIMUM_RIAL });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reads an invoice whose payer has still to verify: a link, no card, and nothing lost', async () => {
    const waiting = {
      ...hostedInvoice,
      verification: {
        status: 'pending',
        url: `https://verify.tonpays.org/v/${INVOICE}?t=synthetic`,
        attempts_left: 3,
      },
      card: null,
      can_change_card: false,
      card_change_available_at: null,
      expires_at: UPDATED,
    };
    const { client } = clientFor(success(waiting));
    await expect(
      client.createInvoice({ ...CREATE, mode: 'custom', source: 'telegram' }),
    ).resolves.toEqual(waiting);
  });

  it.each([
    'http://verify.tonpays.org/v/1',
    'https://verify.tonpays.org.example/v/1',
    'https://verify.tonpays.org@example.org/v/1',
    'https://tonpays.org.evil.example/',
    'javascript:alert(1)',
  ])('never hands on a verification link that is not the provider’s own page: %s', async (url) => {
    const { client } = clientFor(
      success(
        { ...hostedInvoice, verification: { status: 'pending', url, attempts_left: 1 } },
        200,
      ),
    );
    expect((await client.getInvoice(INVOICE)).verification).toEqual({
      status: 'pending',
      url: null,
      attempts_left: 1,
    });
  });

  it.each([
    [
      403,
      [
        'not_authenticated',
        'invalid_api_key',
        'merchant_not_approved',
        'merchant_suspended',
        'merchant_inactive',
        'account_banned',
        'origin_required',
        'origin_mismatch',
        'custom_gateway_not_approved',
        'custom_gateway_required',
        'verification_required',
      ],
    ],
    [
      400,
      [
        'validation_failed',
        'order_id_already_used',
        'source_required',
        'amount_below_minimum',
        'amount_above_maximum',
        'invoice_creation_disabled',
        'payable_amount_unavailable',
        'receipt_not_allowed',
        'receipt_already_used',
        'receipt_limit_reached',
        'invoice_not_cancellable',
        'card_change_not_allowed',
        'no_other_card_available',
        'refund_destination_already_set',
        'refund_not_pending',
        'refund_not_allowed',
      ],
    ],
    [404, ['not_found']],
    [429, ['throttled', 'card_change_too_soon']],
    [503, ['payment_card_unavailable']],
  ] as const)(
    'preserves documented HTTP %i machine codes without leaking messages',
    async (status, codes) => {
      for (const code of codes) {
        const { client } = clientFor(failure(code, status, null, { 'retry-after': '32' }));
        await expect(client.getInvoice(INVOICE)).rejects.toMatchObject({
          status,
          code,
          message: 'TonPays V2: ' + code,
          retryAfterSeconds: 32,
        });
      }
    },
  );

  it('rejects undocumented order characters before an invoice can leave Nexa (p. 19)', async () => {
    const { client, fetch } = clientFor(success(hostedInvoice));
    for (const orderId of ['NX.test', 'NX%23', 'NX 1', 'NX#1', 'NX?1', 'NX۱۲']) {
      await expect(client.createInvoice({ ...CREATE, orderId })).rejects.toMatchObject({
        code: 'invalid_request',
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    'receipt_amount_mismatch',
    'duplicate_receipt',
    'amount_not_received',
    'fake_receipt',
    'invalid_receipt',
    'destination_mismatch',
    'underpaid',
    'other',
    'future_code',
    null,
  ])(
    'separates rejection %s from historical payment and an independent refund page',
    async (code) => {
      const rejected = {
        ...hostedInvoice,
        status: 'rejected',
        rejection: code === null ? null : { code, user_message: 'x' },
      };
      const url = 'https://refund.tonpays.org/r/4800000001?t=synthetic';
      const { fetch } = clientFor(
        success({ ...rejected, web_refund_url: null }, 200),
        success(
          { ...rejected, paid_amount: 55156, remaining_amount: 2454094, web_refund_url: url },
          200,
        ),
        success(rejected, 200),
      );
      const adapter = new TonPaysV2Adapter(fetch);
      const read = () =>
        adapter.inquire(API_KEY, INVOICE, {
          providerOrderId: ORDER,
          providerUserId: PAYER,
          sentAmount: 2500000n,
          hintedPaymentId: null,
          tonPaysV2: {
            accountId: 'test',
            paymentMode: { mode: 'hosted', returnUrl: null },
            finalAmount: 2509250n,
            customerFeeCharged: false,
            signedApproval: null,
          },
        });
      const documented = code !== null && code !== 'future_code';
      const first = await read();
      expect(first).toMatchObject({
        kind: 'OBSERVED',
        paid: false,
        verdict: documented ? 'UNSUCCESSFUL' : 'MISMATCH',
      });
      if (code === 'other') expect(first).toMatchObject({ tonPaysV2: { refundUrl: null } });
      const second = await read();
      expect(second).toMatchObject({
        kind: 'OBSERVED',
        paid: false,
        verdict: code === 'other' || code === 'underpaid' ? 'UNSUCCESSFUL' : 'MISMATCH',
      });
      if (code === 'other') expect(second).toMatchObject({ tonPaysV2: { refundUrl: url } });
      if (code === 'other' || code === 'underpaid') {
        fetch.mockRejectedValueOnce(new Error('timeout'));
        const omitted = await read();
        expect(omitted).toMatchObject({ kind: 'OBSERVED', verdict: 'UNSUCCESSFUL' });
        expect(omitted).not.toHaveProperty('tonPaysV2.refundUrl');
      }
    },
  );

  it('reads a rejection for a reason nobody documented yet as a rejection', async () => {
    const rejected = (code: string) =>
      success(
        { ...hostedInvoice, status: 'rejected', rejection: { code, user_message: 'x' } },
        200,
      );
    const { client } = clientFor(rejected('underpaid'), rejected('something_new'));
    expect((await client.getInvoice(INVOICE)).rejection?.code).toBe('underpaid');
    expect((await client.getInvoice(INVOICE)).rejection?.code).toBe('other');
  });

  it('knows the refusal of a write before the payer verified as a definite one', async () => {
    const { client } = clientFor(
      failure('verification_required', 403, { status: 'pending', url: 'x', attempts_left: 3 }),
    );
    await expect(client.changeCard(INVOICE, 'other', 'telegram')).rejects.toMatchObject({
      code: 'verification_required',
      status: 403,
      outcomeUnknown: false,
    });
  });

  it('supports both identifiers for inquiry and reads documented numeric fields, including negative remainder', async () => {
    const overpaid = {
      ...hostedInvoice,
      status: 'need_action_more',
      paid_amount: 3_009_250,
      remaining_amount: -500_000,
    };
    const { client, fetch } = clientFor(success(overpaid, 200), success(overpaid, 200));
    await expect(client.getInvoice(ORDER)).resolves.toEqual(overpaid);
    await expect(client.getInvoice(INVOICE)).resolves.toEqual(overpaid);
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method, init.body])).toEqual([
      [`${TONPAYS_V2_BASE_URL}/invoices/${ORDER}/`, 'GET', undefined],
      [`${TONPAYS_V2_BASE_URL}/invoices/${INVOICE}/`, 'GET', undefined],
    ]);
  });

  it('uses migrated API keys unchanged and reads only provider refund links', async () => {
    const apiKey = 'synthetic-migrated-key';
    const refundUrl = 'https://refund.tonpays.org/r/123?t=synthetic';
    const { fetch } = clientFor(
      success({ ...hostedInvoice, web_refund_url: refundUrl }, 200),
      success({ ...hostedInvoice, web_refund_url: 'https://unrelated.example/refund' }, 200),
    );
    const client = new TonPaysV2Client({ apiKey, fetch });
    expect((await client.getInvoice(INVOICE)).web_refund_url).toBe(refundUrl);
    expect((await client.getInvoice(INVOICE)).web_refund_url).toBeNull();
    expect(new Headers(fetch.mock.calls[0]?.[1].headers).get('X-API-Key')).toBe(apiKey);
    expect(() => new TonPaysV2Client({ apiKey: 'synthetic key', fetch })).toThrow(
      'invalid_configuration',
    );
  });

  it('uses the single multipart file field and never forwards the original filename', async () => {
    const { client, fetch } = clientFor(success({ ...hostedInvoice, status: 'processing' }));
    const bytes = Uint8Array.of(0xff, 0xd8, 0xff, 0xdb);
    await client.submitReceipt(ORDER, {
      bytes,
      contentType: 'image/jpeg',
      filename: 'private-name.jpg',
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`${TONPAYS_V2_BASE_URL}/invoices/${ORDER}/receipt/`);
    expect(new Headers(init.headers).get('content-type')).toBeNull();
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    expect([...form.keys()]).toEqual(['file']);
    const file = form.get('file');
    expect(file).toBeInstanceOf(File);
    expect(file).toMatchObject({ type: 'image/jpeg', name: 'receipt.jpg' });
    expect(new Uint8Array(await (file as File).arrayBuffer())).toEqual(bytes);
    await expect(
      client.submitReceipt(ORDER, { bytes, contentType: 'image/png' }),
    ).rejects.toMatchObject({
      code: 'invalid_request',
    });
    await expect(
      client.submitReceipt(ORDER, {
        bytes: new TextEncoder().encode('GIF89a synthetic fixture'),
        contentType: 'image/gif',
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('holds an upload response that repeats only the original receipt', async () => {
    const originalReceipt = { file: 'https://api.tonpays.org/synthetic.jpg', created_at: CREATED };
    const shortfall = {
      ...hostedInvoice,
      paid_amount: 2_500_000,
      remaining_amount: 9_250,
      status: 'need_action_less',
      receipts: [originalReceipt],
    };
    const { fetch } = clientFor(
      success(shortfall, 200),
      success({ ...shortfall, status: 'processing' }),
    );
    const adapter = new TonPaysV2Adapter(fetch);
    const result = await adapter.uploadReceipt(
      API_KEY,
      INVOICE,
      {
        bytes: Uint8Array.of(0xff, 0xd8, 0xff, 0xdb),
        mimeType: 'image/jpeg',
        fileName: 'receipt.jpg',
      },
      {
        accountId: 'synthetic-merchant',
        paymentMode: { mode: 'custom', source: 'telegram', returnUrl: null },
        orderId: ORDER,
        payer: PAYER,
        sentAmount: 2_500_000n,
        finalAmount: 2_509_250n,
        overpaymentAmount: null,
      },
    );
    expect(result.kind).toBe('UNKNOWN');
    expect(fetch.mock.calls.map(([, request]) => request.method)).toEqual(['GET', 'POST']);
  });

  it('does not send a change at the provider deadline even if pending and permitted', async () => {
    const { fetch } = clientFor(
      success({ ...hostedInvoice, can_change_card: true, expires_at: UPDATED }, 200),
    );
    const adapter = new TonPaysV2Adapter(fetch);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(UPDATED));
    try {
      const result = await adapter.changeCard(API_KEY, INVOICE, {
        accountId: 'synthetic-merchant',
        paymentMode: { mode: 'custom', source: 'telegram', returnUrl: null },
        orderId: ORDER,
        payer: PAYER,
        sentAmount: 2_500_000n,
        finalAmount: 2_509_250n,
        overpaymentAmount: null,
      });
      expect(result).toMatchObject({ kind: 'REFUSED', code: 'nexa.tonpays_v2_state_changed' });
      expect(fetch.mock.calls.map(([, request]) => request.method)).toEqual(['GET']);
    } finally {
      clock.mockRestore();
    }
  });

  it('cancels without a request body and sends the documented custom-card reason', async () => {
    const { client, fetch } = clientFor(
      success({ ...hostedInvoice, status: 'cancelled' }),
      success({ ...hostedInvoice, can_change_card: false }),
    );
    await expect(client.cancelInvoice(ORDER)).resolves.toMatchObject({ status: 'cancelled' });
    await expect(client.changeCard(INVOICE, 'transfer_failed', 'web')).resolves.toMatchObject({
      can_change_card: false,
    });
    const [cancel, change] = fetch.mock.calls;
    expect(cancel?.[0]).toBe(`${TONPAYS_V2_BASE_URL}/invoices/${ORDER}/cancel/`);
    expect(cancel?.[1].body).toBeUndefined();
    expect(new Headers(cancel?.[1].headers).get('content-type')).toBeNull();
    expect(change?.[0]).toBe(`${TONPAYS_V2_BASE_URL}/invoices/${INVOICE}/change-card/`);
    expect(change?.[1].body).toBe('{"reason":"transfer_failed"}');
    expect(new Headers(change?.[1].headers).get('origin')).toBe('https://shop.example');
  });

  it('distinguishes an omitted refund page from explicit removal on the fallback endpoint', async () => {
    const { client } = clientFor(
      success({ ...refund, web_refund_url: undefined }, 200),
      success({ ...refund, web_refund_url: null }, 200),
    );
    expect((await client.getRefund(INVOICE)).web_refund_url).toBeUndefined();
    expect((await client.getRefund(INVOICE)).web_refund_url).toBeNull();
  });

  it('keeps refund registration, inquiry and missing records separate from a paid result', async () => {
    const { client, fetch } = clientFor(
      success(refund),
      success({ ...refund, status: 'paid' }, 200),
      failure('not_found', 404),
    );
    await expect(
      client.registerRefundDestination({
        invoiceId: INVOICE,
        cardNumber: '0000000000000000',
        cardName: 'آزمایشی',
      }),
    ).resolves.toMatchObject({ status: 'pending', amount: 500_000 });
    await expect(client.getRefund(INVOICE)).resolves.toMatchObject({ status: 'paid' });
    await expect(client.getRefund(INVOICE)).rejects.toMatchObject({
      code: 'not_found',
      status: 404,
    });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `${TONPAYS_V2_BASE_URL}/refunds/`,
      `${TONPAYS_V2_BASE_URL}/refunds/${INVOICE}/`,
      `${TONPAYS_V2_BASE_URL}/refunds/${INVOICE}/`,
    ]);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1].body))).toEqual({
      invoice_id: INVOICE,
      card_number: '0000000000000000',
      card_name: 'آزمایشی',
    });
  });

  it.each([
    'not_authenticated',
    'invalid_api_key',
    'merchant_not_approved',
    'merchant_suspended',
    'merchant_inactive',
    'account_banned',
  ])('preserves the documented authentication code %s without provider content', async (code) => {
    const { client } = clientFor(failure(code, 403, { apiKey: API_KEY }));
    await expect(client.createInvoice(CREATE)).rejects.toMatchObject({
      code,
      status: 403,
      outcomeUnknown: false,
      details: {},
    });
  });

  it('reports safe delay hints and uncertain prior effects without retrying or leaking error payload', async () => {
    const { client, fetch } = clientFor(
      failure('order_id_already_used', 400, { order_id: ORDER }),
      failure('payment_card_unavailable', 503, { retry_after: 12 }, { 'retry-after': '27' }),
      failure('card_change_too_soon', 429, {
        retry_after: 999_999,
        card_number: refund.card_number,
      }),
      failure('refund_destination_already_set', 400),
      failure(API_KEY, 500, { unexpected: 'sensitive' }),
    );
    await expect(client.createInvoice(CREATE)).rejects.toMatchObject({
      code: 'order_id_already_used',
      outcomeUnknown: true,
      details: {},
    });
    await expect(client.createInvoice(CREATE)).rejects.toMatchObject({
      code: 'payment_card_unavailable',
      outcomeUnknown: false,
      retryAfterSeconds: 27,
    });
    await expect(client.changeCard(INVOICE)).rejects.toMatchObject({
      code: 'card_change_too_soon',
      retryAfterSeconds: 3600,
      details: { retry_after: 999_999 },
    });
    await expect(
      client.registerRefundDestination({
        invoiceId: INVOICE,
        cardNumber: '0000000000000000',
        cardName: 'آزمایشی',
      }),
    ).rejects.toMatchObject({ code: 'refund_destination_already_set', outcomeUnknown: true });
    const unknownError = await client.createInvoice(CREATE).catch((error: unknown) => error);
    expect(unknownError).toMatchObject({
      code: 'http_error',
      outcomeUnknown: true,
      details: {},
      message: 'TonPays V2: http_error',
    });
    expect(JSON.stringify(unknownError)).not.toContain(API_KEY);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('categorizes redirects, unreadable bodies and invalid money as unverified, never as success', async () => {
    const { client, fetch } = clientFor(
      new Response('', { status: 301, headers: { Location: 'https://elsewhere.example/' } }),
      success({ ...hostedInvoice, amount: 2_500_000.5 }),
      success({ ...hostedInvoice, remaining_amount: -1 }, 200),
      new Response('large', { status: 200, headers: { 'content-length': '10000000' } }),
      success({ ...hostedInvoice, currency: 'IRT' }, 200),
    );
    await expect(client.createInvoice(CREATE)).rejects.toMatchObject({
      status: 301,
      outcomeUnknown: true,
    });
    await expect(client.createInvoice(CREATE)).rejects.toMatchObject({
      code: 'unexpected_response',
      outcomeUnknown: true,
    });
    for (let failedInquiries = 0; failedInquiries < 3; failedInquiries += 1) {
      await expect(client.getInvoice(INVOICE)).rejects.toMatchObject({
        code: 'unexpected_response',
        outcomeUnknown: false,
      });
    }
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('observes received headers without changing provider outcomes or sampling transport failures', async () => {
    const fetch = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(success(hostedInvoice, 200))
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '9' } }))
      .mockRejectedValueOnce(new Error('connection lost'));
    const onResponseTime = vi.fn<(elapsedMs: number) => void>(() => {
      throw new Error('diagnostics unavailable');
    });
    const client = new TonPaysV2Client({ apiKey: API_KEY, fetch, onResponseTime });
    await expect(client.getInvoice(INVOICE)).resolves.toMatchObject({ invoice_id: INVOICE });
    await expect(client.getInvoice(INVOICE)).rejects.toMatchObject({
      status: 429,
      retryAfterSeconds: 9,
    });
    await expect(client.getInvoice(INVOICE)).rejects.toMatchObject({ code: 'transport_error' });
    expect(onResponseTime).toHaveBeenCalledTimes(2);
    for (const [elapsedMs] of onResponseTime.mock.calls) {
      expect(elapsedMs).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(elapsedMs)).toBe(true);
    }
  });

  it('aborts timed-out requests without replay or exception details', async () => {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error(API_KEY)), { once: true });
        }),
    );
    const client = new TonPaysV2Client({ apiKey: API_KEY, fetch, timeoutMs: 5 });
    await expect(client.createInvoice(CREATE)).rejects.toMatchObject({
      code: 'request_timeout',
      outcomeUnknown: true,
      message: 'TonPays V2: request_timeout',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid refund destinations and unsafe configuration without sending', async () => {
    const { client, fetch } = clientFor();
    await expect(
      client.registerRefundDestination({
        invoiceId: INVOICE,
        cardNumber: '0000-0000-0000-0000',
        cardName: 'آزمایشی',
      }),
    ).rejects.toMatchObject({ code: 'invalid_request', outcomeUnknown: false });
    await expect(
      client.registerRefundDestination({
        invoiceId: INVOICE,
        cardNumber: '0000000000000000',
        cardName: ' ',
      }),
    ).rejects.toMatchObject({ code: 'invalid_request', outcomeUnknown: false });
    expect(() => new TonPaysV2Client({ apiKey: '', fetch })).toThrow('invalid_configuration');
    expect(
      () => new TonPaysV2Client({ apiKey: API_KEY, fetch, webOrigin: 'http://shop.example/' }),
    ).toThrow('invalid_configuration');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses IO inside the database transaction and custom Web without a configured origin', async () => {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
    const client = new TonPaysV2Client({ apiKey: API_KEY, fetch });
    await expect(withinTransaction('unit', () => client.createInvoice(CREATE))).rejects.toThrow(
      'inside a database transaction',
    );
    await expect(
      client.createInvoice({ ...CREATE, mode: 'custom', source: 'web' }),
    ).rejects.toMatchObject({
      code: 'invalid_configuration',
      outcomeUnknown: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
