import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MINIAPP_IDEMPOTENCY_HEADER,
  type DigitalShopOrderDetail,
  type DigitalShopVariant,
} from '@nexa/contracts';
import { MiniAppApi, isWebShop, loginFromHash } from '../../apps/miniapp/src/api';
import { MINIAPP_FA } from '../../apps/miniapp/src/i18n/miniapp.fa';
import {
  DigitalOrder,
  DigitalProduct,
  DigitalShop,
} from '../../apps/miniapp/src/screens/digital-shop';

const state = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../apps/miniapp/src/app', () => ({ useApp: () => state.ctx }));

const BOT = '01900000-0000-7000-8000-00000000a001';
const ID = '01900000-0000-7000-8000-00000000b001';
const OTHER = '01900000-0000-7000-8000-00000000b002';
const HASH = 'a'.repeat(64);
const fa = (key: keyof typeof MINIAPP_FA) => MINIAPP_FA[key];
let sent: { path: string; body: unknown }[] = [];
const replace = vi.fn();

function serve(answers: Record<string, unknown>, outside = true) {
  sent = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const path = `${init.method ?? 'GET'} ${url.replace('/miniapp/api/v1', '').split('?')[0] ?? ''}`;
      if (init.method === 'POST') sent.push({ path, body: JSON.parse(String(init.body)) });
      const body = answers[path];
      return new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 404 : 200 });
    }),
  );
  state.ctx = {
    api: new MiniAppApi(BOT),
    me: { botLink: 'https://t.me/sample_bot' },
    outside,
    navigate: vi.fn(),
    replace,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const variant: DigitalShopVariant = {
  id: ID,
  title: 'یک‌ماهه',
  revision: 3,
  region: null,
  denomination: null,
  durationDays: 30,
  price: { kind: 'MONEY', money: { amountMinor: '250000', currency: 'IRT' } },
  minQuantity: 1,
  maxQuantity: 2,
  available: true,
  instant: true,
  terms: 'شرایط آزمایشی',
  termsTextHash: HASH,
  warrantyDays: null,
  form: {
    id: OTHER,
    version: 1,
    fields: [
      {
        key: 'player',
        titleFa: 'شناسهٔ بازیکن',
        titleEn: null,
        helpFa: null,
        helpEn: null,
        kind: 'SHORT_TEXT',
        classification: 'PUBLIC_IDENTIFIER',
        required: true,
        requiresWhen: null,
        options: [],
        playerId: null,
      },
    ],
  },
};
const detail = (over: Partial<DigitalShopOrderDetail>): DigitalShopOrderDetail => ({
  order: {
    id: ID,
    code: 'O-1',
    state: 'AWAITING_PAYMENT',
    fulfillment: null,
    refunded: false,
    productTitle: 'حساب',
    variantTitle: 'یک‌ماهه',
    quantity: 1,
    channel: 'EXTERNAL_WEB',
    price: { kind: 'MONEY', money: { amountMinor: '250000', currency: 'IRT' } },
    createdAt: '2026-12-24T10:00:00.000Z',
    expiresAt: null,
  },
  payment: null,
  codes: [],
  handDelivered: false,
  terms: '',
  refundRequest: null,
  mayRequestRefund: false,
  ...over,
});

describe('the digital shop’s screens', () => {
  it('renders only the real catalog and opens the selected product', async () => {
    serve(
      {
        'GET /digital-shop': {
          channel: 'TELEGRAM_MINIAPP',
          open: true,
          categories: [{ id: OTHER, parentId: null, title: 'نرم‌افزار' }],
          products: [
            {
              id: ID,
              title: 'محصول واقعی',
              categoryId: OTHER,
              fromPrice: { kind: 'STARS', stars: '15' },
              available: true,
            },
          ],
          nextCursor: null,
        },
      },
      false,
    );
    render(<DigitalShop />);
    expect(await screen.findByText('محصول واقعی')).toBeTruthy();
    expect(screen.getAllByText('نرم‌افزار').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: fa('miniapp.digital_view') }));
    expect((state.ctx as { navigate: ReturnType<typeof vi.fn> }).navigate).toHaveBeenCalledWith({
      name: 'digital-product',
      productId: ID,
    });
  });

  it('keeps pages together and restarts the catalog on category change', async () => {
    serve({}, false);
    const queries: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (raw: string) => {
        const query = new URL(raw, 'https://shop.example').searchParams;
        queries.push(query.toString());
        const category = query.get('categoryId');
        const second = query.get('cursor') !== null;
        return new Response(
          JSON.stringify({
            channel: 'TELEGRAM_MINIAPP',
            open: true,
            categories: [{ id: OTHER, parentId: null, title: 'نرم‌افزار' }],
            products: [
              {
                id: category !== null || second ? OTHER : ID,
                title: category !== null ? 'دسته انتخابی' : second ? 'محصول دوم' : 'محصول اول',
                categoryId: OTHER,
                fromPrice: { kind: 'STARS', stars: '15' },
                available: true,
              },
            ],
            nextCursor: category !== null || second ? null : 'next-page',
          }),
          { status: 200 },
        );
      }),
    );
    render(<DigitalShop />);
    await screen.findByText('محصول اول');
    fireEvent.click(screen.getByRole('button', { name: fa('miniapp.store_more') }));
    await screen.findByText('محصول دوم');
    expect(screen.getByText('محصول اول')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'نرم‌افزار' }));
    await screen.findByText('دسته انتخابی');
    expect(screen.queryByText('محصول اول')).toBeNull();
    const last = new URLSearchParams(queries.at(-1));
    expect(last.get('categoryId')).toBe(OTHER);
    expect(last.has('cursor')).toBe(false);
  });

  it('uses the newer overlapping product and blocks stale pagination while filtering', async () => {
    serve({}, false);
    const category = { id: OTHER, parentId: null, title: 'انتخاب دسته' };
    function answer(second: boolean) {
      return new Response(
        JSON.stringify({
          channel: 'TELEGRAM_MINIAPP',
          open: true,
          categories: [category],
          products: [
            {
              id: ID,
              categoryId: OTHER,
              title: second ? 'نسخه جدید' : 'نسخه قدیم',
              available: !second,
              fromPrice: { kind: 'STARS', stars: second ? '56' : '40' },
            },
          ],
          nextCursor: second ? 'third' : 'second',
        }),
      );
    }
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(answer(false))
      .mockResolvedValueOnce(answer(true))
      .mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal('fetch', fetcher);
    render(<DigitalShop />);
    await screen.findByText('نسخه قدیم');
    fireEvent.click(screen.getByText(fa('miniapp.store_more')));
    await screen.findByText('نسخه جدید');
    expect(screen.queryByText('نسخه قدیم')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: category.title }));
    expect(screen.queryByText('نسخه جدید')).toBeNull();
    expect(screen.queryByText(fa('miniapp.store_more'))).toBeNull();
    expect(fetcher.mock.calls[2]?.[0]).not.toContain('cursor=');
  });

  it('switches the detail image with the variant and falls back on a failed asset', async () => {
    const previous = location.pathname;
    history.replaceState(null, '', '/miniapp/' + BOT + '/shop');
    try {
      serve({
        [`GET /digital-shop/products/${ID}`]: {
          id: ID,
          title: 'حساب',
          description: null,
          artwork: [HASH],
          variants: [
            variant,
            { ...variant, id: OTHER, title: 'بلندمدت', imageDigest: 'b'.repeat(64) },
          ],
        },
      });
      const page = render(<DigitalProduct productId={ID} />);
      const choice = await screen.findByRole('radio', { name: /بلندمدت/u });
      const image = () => page.container.querySelector('.ds-detail-art img')!;
      expect(image().getAttribute('src')).toContain(HASH);
      fireEvent.click(choice);
      expect(image().getAttribute('src')).toContain('b'.repeat(64));
      fireEvent.error(image());
      expect(image().getAttribute('src')).toContain(HASH);
    } finally {
      history.replaceState(null, '', previous);
    }
  });
  it('shows real variant prices and preserves the selected form', async () => {
    serve({
      [`GET /digital-shop/products/${ID}`]: {
        id: ID,
        title: 'حساب',
        description: 'توضیح فروشگاه',
        variants: [
          variant,
          {
            ...variant,
            id: OTHER,
            title: 'دوازده‌ماهه',
            price: { kind: 'MONEY', money: { amountMinor: '500000', currency: 'IRT' } },
          },
        ],
      },
    });
    render(<DigitalProduct productId={ID} />);
    expect(await screen.findByText('توضیح فروشگاه')).toBeTruthy();
    const choice = screen.getByRole('radio', { name: /دوازده‌ماهه/u });
    fireEvent.click(choice);
    expect(choice.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByLabelText('شناسهٔ بازیکن')).toBeTruthy();
  });

  it('sends exactly the revision, terms and answers the buyer saw', async () => {
    serve({
      [`GET /digital-shop/products/${ID}`]: {
        id: ID,
        title: 'حساب',
        description: null,
        variants: [variant],
      },
      'POST /digital-orders/confirm': {
        orderId: OTHER,
        lineId: ID,
        paymentId: null,
        expiresAt: '2026-12-24T10:00:00.000Z',
        starsAmount: null,
      },
    });
    render(<DigitalProduct productId={ID} />);
    fireEvent.change(await screen.findByLabelText('شناسهٔ بازیکن'), { target: { value: ' ali ' } });
    const place = screen.getByRole('button', { name: fa('miniapp.digital_place') });
    expect((place as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(fa('miniapp.digital_accept_terms')));
    fireEvent.click(place);
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith({ name: 'digital-order', orderId: OTHER }),
    );
    expect(sent).toEqual([
      {
        path: 'POST /digital-orders/confirm',
        body: {
          variantId: ID,
          expectedRevision: 3,
          quantity: 1,
          expectedForm: { id: OTHER, version: 1 },
          termsTextHash: HASH,
          inputs: { player: 'ali' },
        },
      },
    ]);
  });

  it.each(['UNKNOWN', 'PENDING'] as const)(
    'holds a %s payment under review without offering another charge',
    async (state) => {
      serve({
        [`GET /digital-orders/${ID}`]: detail({
          payment: {
            id: OTHER,
            method: 'TONPAYS',
            state,
            ...(state === 'PENDING' ? { underReview: true } : {}),
            receiptFiled: false,
            transfer: null,
            gateway: null,
          },
        }),
      });
      render(<DigitalOrder orderId={ID} />);
      await screen.findByText(fa('miniapp.digital_under_review'));
      expect(
        vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('?reviewStatus=1')),
      ).toBe(true);
      expect(screen.queryByText(fa('miniapp.digital_cancel'))).toBeNull();
      expect(screen.queryByText(fa('miniapp.digital_other_method'))).toBeNull();
      expect(sent).toEqual([]);
    },
  );

  it('offers the shop’s methods on the web, and Stars alone inside Telegram', async () => {
    serve({
      [`GET /digital-orders/${ID}`]: detail({}),
      [`GET /digital-orders/${ID}/methods`]: {
        items: [
          {
            method: 'TONPAYS',
            displayName: null,
            instructions: null,
            feeBasisPoints: 0,
            checkout: 'INVOICE',
          },
        ],
      },
      [`POST /digital-orders/${ID}/pay`]: { paymentId: OTHER },
    });
    const view = render(<DigitalOrder orderId={ID} />);
    fireEvent.click(
      await screen.findByRole('button', { name: fa('miniapp.digital_method_tonpays') }),
    );
    await waitFor(() =>
      expect(sent).toEqual([
        { path: `POST /digital-orders/${ID}/pay`, body: { method: 'TONPAYS' } },
      ]),
    );
    view.unmount();

    const inside = detail({
      payment: {
        id: OTHER,
        method: 'TELEGRAM_STARS',
        state: 'PENDING',
        receiptFiled: false,
        transfer: null,
        gateway: {
          paymentId: OTHER,
          orderId: ID,
          provider: 'TELEGRAM_STARS',
          invoiceReady: true,
          payUrl: null,
          paysInChat: true,
          inAppInvoice: true,
          expiresAt: null,
        },
      },
    });
    serve(
      {
        [`GET /digital-orders/${ID}`]: {
          ...inside,
          order: {
            ...inside.order,
            channel: 'TELEGRAM_MINIAPP',
            price: { kind: 'STARS', stars: '15' },
          },
        },
      },
      false,
    );
    render(<DigitalOrder orderId={ID} />);
    expect(
      await screen.findByRole('button', { name: fa('miniapp.digital_pay_stars') }),
    ).toBeTruthy();
    expect(screen.queryByText(fa('miniapp.digital_choose_method'))).toBeNull();
    expect(screen.getByRole('button', { name: fa('miniapp.service_support') })).toBeTruthy();
    expect(screen.queryByText(fa('miniapp.digital_other_method'))).toBeNull();
  });

  it('only offers a warranty claim when the server permits it and opens the returned ticket', async () => {
    serve(
      {
        [`GET /digital-orders/${ID}`]: detail({
          order: {
            ...detail({}).order,
            state: 'PAID',
            fulfillment: 'DELIVERED',
            channel: 'TELEGRAM_MINIAPP',
          },
          warrantyUntil: '2027-01-01T10:00:00.000Z',
          mayClaimWarranty: true,
          terms: 'شرایط ثبت‌شده',
        }),
        [`POST /digital-orders/${ID}/warranty-request`]: { ticketId: OTHER },
      },
      false,
    );
    render(<DigitalOrder orderId={ID} />);
    fireEvent.click(
      await screen.findByRole('button', { name: fa('miniapp.digital_warranty_claim') }),
    );
    fireEvent.change(screen.getByLabelText(fa('miniapp.digital_warranty_reason')), {
      target: { value: 'broken' },
    });
    fireEvent.change(screen.getByLabelText(fa('miniapp.digital_warranty_note')), {
      target: { value: '  کد کار نمی‌کند  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: fa('miniapp.digital_warranty_send') }));
    await waitFor(() =>
      expect((state.ctx as { navigate: ReturnType<typeof vi.fn> }).navigate).toHaveBeenCalledWith({
        name: 'ticket',
        ticketId: OTHER,
      }),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      path: `POST /digital-orders/${ID}/warranty-request`,
      body: { reason: 'broken', note: 'کد کار نمی‌کند', idempotencyKey: expect.any(String) },
    });
    expect(screen.getByText('شرایط ثبت‌شده')).toBeTruthy();
  });

  it('reuses the warranty request key after an uncertain failure', async () => {
    serve({});
    const orderUrl = `/miniapp/api/v1/digital-orders/${ID}`;
    const getOrder = `GET ${orderUrl}?reviewStatus=1`;
    const claim = `POST ${orderUrl}/warranty-request`;
    const order = detail({
      order: { ...detail({}).order, state: 'PAID', fulfillment: 'DELIVERED' },
      warrantyUntil: '2027-01-01T10:00:00.000Z',
      mayClaimWarranty: true,
    });
    const paths: string[] = [];
    const requests: { reason: string; idempotencyKey: string }[] = [];
    const keys: (string | null)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const path = `${init.method ?? 'GET'} ${url}`;
        paths.push(path);
        if (path === getOrder) return new Response(JSON.stringify(order), { status: 200 });
        if (path !== claim) throw new Error(`Unexpected request: ${path}`);
        keys.push(new Headers(init.headers).get(MINIAPP_IDEMPOTENCY_HEADER));
        requests.push(JSON.parse(String(init.body)) as { reason: string; idempotencyKey: string });
        return requests.length === 1
          ? new Response('{}', { status: 503 })
          : new Response(JSON.stringify({ ticketId: OTHER }), { status: 200 });
      }),
    );
    render(<DigitalOrder orderId={ID} />);
    fireEvent.click(
      await screen.findByRole('button', { name: fa('miniapp.digital_warranty_claim') }),
    );
    fireEvent.change(screen.getByLabelText(fa('miniapp.digital_warranty_reason')), {
      target: { value: 'other' },
    });
    const send = screen.getByRole('button', { name: fa('miniapp.digital_warranty_send') });
    fireEvent.click(send);
    const error = await screen.findByText(fa('miniapp.error'));
    expect(send.closest('form')?.contains(error)).toBe(true);
    expect(requests).toHaveLength(1);
    expect(screen.queryByText(fa('miniapp.digital_warranty_sent'))).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: fa('miniapp.digital_warranty_send') }));
    await screen.findByText(fa('miniapp.digital_warranty_sent'));
    expect(screen.queryByText(fa('miniapp.error'))).toBeNull();
    expect(paths).toEqual([getOrder, claim, claim]);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual({ reason: 'other', idempotencyKey: expect.stringMatching(/.+/) });
    expect(requests[1]).toEqual(requests[0]);
    expect(keys).toEqual([requests[0]?.idempotencyKey, requests[0]?.idempotencyKey]);
  });

  it('does not offer a warranty claim without server permission', async () => {
    serve({ [`GET /digital-orders/${ID}`]: detail({ mayClaimWarranty: false }) });
    render(<DigitalOrder orderId={ID} />);
    await screen.findByText('حساب');
    expect(screen.queryByRole('button', { name: fa('miniapp.digital_warranty_claim') })).toBeNull();
  });

  it('opens what was delivered only when it is asked for', async () => {
    serve({
      [`GET /digital-orders/${ID}`]: detail({
        order: { ...detail({}).order, state: 'PAID', fulfillment: 'DELIVERED' },
        handDelivered: true,
      }),
      [`POST /digital-orders/${ID}/delivery/reveal`]: { text: 'نام: علی' },
    });
    render(<DigitalOrder orderId={ID} />);
    const show = await screen.findByRole('button', {
      name: fa('miniapp.digital_show').replace('{label}', fa('miniapp.digital_delivery')),
    });
    expect(sent).toEqual([]);
    expect(screen.queryByText('نام: علی')).toBeNull();
    fireEvent.click(show);
    expect(await screen.findByText('نام: علی')).toBeTruthy();
    // Help from the web goes to the bot; there is no chat here.
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    fireEvent.click(screen.getByRole('button', { name: fa('miniapp.service_support') }));
    expect(opened).toHaveBeenCalledWith('https://t.me/sample_bot', '_blank', 'noopener');
  });

  it('knows the shop’s address, and reads Telegram’s answer from it', () => {
    expect(isWebShop(`/miniapp/${BOT}/shop`)).toBe(true);
    expect(isWebShop(`/miniapp/${BOT}/`)).toBe(false);
    const login = { id: 7, first_name: 'علی', hash: HASH };
    const encoded = Buffer.from(JSON.stringify(login)).toString('base64url');
    expect(loginFromHash(`#tgAuthResult=${encoded}`)).toEqual(login);
    expect(loginFromHash('#tgAuthResult=%%')).toBeNull();
    expect(loginFromHash('#tgAuthResult=bm90IGpzb24')).toBeNull();
  });
});
