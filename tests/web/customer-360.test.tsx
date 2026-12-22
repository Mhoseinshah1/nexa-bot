import { describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { COMMERCE_ERROR_CODES } from '@nexa/contracts';
import { UserDetailPage } from '../../apps/web/src/pages/users';
import {
  TOGGLE_REFUSAL_LABELS,
  parsePersonalDiscountPercent,
} from '../../apps/web/src/pages/customer-360-sections';
import { customer, panel, product, renderPage, stubApi } from './harness';
import { openC360Tab } from './c360-helpers';
import { t, type WebKey } from '../../apps/web/src/i18n/web.fa';

/**
 * Customer 360 (spec §11) — the redesigned customer page, rendered against the shapes the
 * server returns: every fixture below goes through the real API client and is parsed by the
 * contract's schema.
 *
 * What is asserted is what the owner asked for: the Telegram numeric id as the identity,
 * terms shown honestly as unavailable, controls drawn only under their own permission and
 * sent with a reason and an idempotency key, the account transfer refusing to confirm a
 * blocked preview and binding its confirmation to the preview's fingerprint, and the
 * dangerous operations kept apart.
 */

const ID = '019210ab-cdef-7012-8345-6789abcdef01';
const OFF = {
  mayBlock: false,
  mayViewWallet: false,
  mayCredit: false,
  mayDebit: false,
  mayViewOrders: false,
  mayViewServices: false,
  mayEditTrial: false,
  mayViewReferrals: false,
  mayViewReseller: false,
  mayEditReseller: false,
} as const;

const overview = (overrides: Record<string, unknown> = {}) => ({
  overview: {
    customerId: ID,
    channelMembershipExemptAt: null,
    phoneVerificationExemptAt: null,
    phone: null,
    locationOverride: null,
    marketingOptOutAt: null,
    personalDiscount: { percent: 0, setAt: null, enabled: false },
    reminders: { optOutAt: null, enabled: false },
    terms: { available: false },
    ...overrides,
  },
});

const summary = {
  summary: {
    orders: {
      purchases: [{ currency: 'IRT', count: 3, amount: '750000' }],
      discounts: [{ currency: 'IRT', count: 3, amount: '50000' }],
      refunded: [],
      awaitingPayment: 1,
      orderCount: 5,
    },
    payments: {
      confirmed: [{ currency: 'IRT', count: 3, amount: '750000' }],
      pending: 0,
      paymentCount: 3,
    },
    ledger: [
      {
        reason: 'CASHBACK_PURCHASE',
        direction: 'CREDIT',
        currency: 'IRT',
        count: 1,
        amount: '7500',
      },
    ],
    services: { byState: [{ state: 'ACTIVE', count: 2 }], serviceCount: 2 },
    denied: [],
  },
};

const routes = (
  extra: readonly { url: string; body: unknown; status?: number }[] = [],
  ov = overview(),
) => [
  { url: `/users/${ID}`, body: { customer: customer() } },
  { url: `/users/${ID}/overview`, body: ov },
  { url: `/users/${ID}/financial-summary`, body: summary },
  { url: `/users/${ID}/trial`, body: { trial: trialBody } },
  ...extra,
];

const trialBody = {
  customerId: ID,
  featureEnabled: true,
  globalLimit: 1,
  override: null,
  effectiveLimit: 1,
  used: 0,
  remaining: 1,
};

describe('Customer 360 — the customer page', () => {
  it('names the customer by the Telegram numeric id and says terms are not available, not "not accepted"', async () => {
    stubApi(
      routes(
        [],
        overview({
          phone: {
            number: '+989121234567',
            masked: '\u20264567',
            verifiedAt: '2026-09-01T00:00:00.000Z',
          },
        }),
      ),
    );
    const { container } = renderPage(<UserDetailPage id={ID} {...OFF} denied={false} />);
    const head = await waitFor(() => {
      const found = container.querySelector('.detail-head');
      if (found === null) throw new Error('no head yet');
      return found as HTMLElement;
    });
    expect(within(head).getByText('5551234567')).toBeTruthy();
    // The internal uuid is never the operator's identity on the page head.
    expect(head.textContent ?? '').not.toContain(ID);
    // R11 B7: the identity card shows the masked number; the full one only in the controls.
    expect((await screen.findAllByText('\u20264567')).length).toBeGreaterThan(0);
    // W5: a server without the terms domain shows a dash, never a «not built» note.
    expect(screen.queryByText(/در این نسخه پیاده نشده/)).toBeNull();
    // Exact aggregates only: the purchase count, from the server's summary — in the stat strip
    // AFTER the operations panel (demo parity), never inside the identity head.
    const strip = container.querySelector('.kpi-row') as HTMLElement;
    await waitFor(() => expect(within(strip).getByText('تعداد خرید')).toBeTruthy());
    expect(within(strip).getByText('سرویس‌های فعال')).toBeTruthy();
    expect(within(head).queryByText('تعداد خرید')).toBeNull();
    const panel = container.querySelector('.action-panel, [data-action-panel]');
    if (panel !== null) {
      // DOCUMENT_POSITION_FOLLOWING: the strip comes after the panel.
      expect(panel.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('R11 B7: says verified with the MASKED number when the server withholds the full one', async () => {
    stubApi(
      routes(
        [],
        overview({
          phone: { number: null, masked: '\u20264567', verifiedAt: '2026-09-01T00:00:00.000Z' },
        }),
      ),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} denied={false} />);
    expect((await screen.findAllByText('\u20264567')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(t('web.c360_phone_verified')).length).toBeGreaterThan(0);
    expect(document.body.textContent ?? '').not.toContain('+98912');
  });

  it('R11 B7: shows the full number in the phone control to its editor (users.phone.verify)', async () => {
    stubApi(
      routes(
        [],
        overview({
          phone: {
            number: '+989121234567',
            masked: '\u20264567',
            verifiedAt: '2026-09-01T00:00:00.000Z',
          },
        }),
      ),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayVerifyPhone denied={false} />);
    await openC360Tab('controls');
    expect((await screen.findAllByText('+989121234567')).length).toBeGreaterThan(0);
  });

  it('R11 B7: says not verified when there is no verified number', async () => {
    stubApi(routes());
    renderPage(<UserDetailPage id={ID} {...OFF} denied={false} />);
    expect((await screen.findAllByText(t('web.c360_phone_not_verified'))).length).toBeGreaterThan(
      0,
    );
  });

  it('draws no control and no dangerous operation without their permissions', async () => {
    const api = stubApi(routes());
    renderPage(<UserDetailPage id={ID} {...OFF} denied={false} />);
    await openC360Tab('controls');
    await screen.findByText('محدودیت‌ها و کنترل‌ها', { selector: 'h2' });
    expect(screen.queryByRole('button', { name: 'معاف کردن' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'انتقال حساب کاربری' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'افزودن دستی سفارش' })).toBeNull();
    await openC360Tab('timeline');
    expect(
      await screen.findByText('برای دیدن تاریخچه مدیریتی مجوز audit.view لازم است.'),
    ).toBeTruthy();
    expect(api.calls.some((call) => call.url.includes('/timeline'))).toBe(false);
  });

  it('exempts from channel membership only with a reason, sending an idempotency key', async () => {
    const api = stubApi(
      routes([
        {
          url: `/users/${ID}/channel-exemption`,
          body: {
            ...overview({ channelMembershipExemptAt: '2026-10-02T10:00:00.000Z' }),
            changed: true,
          },
        },
      ]),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayExemptChannel denied={false} />);
    await openC360Tab('controls');
    fireEvent.click(await screen.findByRole('switch', { name: 'معاف از عضویت اجباری کانال' }));
    const confirm = screen.getByRole('button', { name: 'تأیید' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText('دلیل (اجباری)'), { target: { value: 'VIP' } });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.includes('/channel-exemption'))).toBe(true),
    );
    const sent = api.calls.find((call) => call.url.includes('/channel-exemption'));
    expect(sent?.method).toBe('POST');
    expect(sent?.body).toMatchObject({ exempt: true, reason: 'VIP' });
    expect(typeof (sent?.body as { idempotencyKey?: unknown }).idempotencyKey).toBe('string');
    // The page now shows the stored state the server answered with.
    expect((await screen.findAllByText('معاف از عضویت کانال')).length).toBeGreaterThan(0);
  });

  it('NEXA v095 PR-4 D: «معاف از تأیید شماره» beside «معاف از عضویت اجباری کانال», only with a reason', async () => {
    const api = stubApi(
      routes([
        {
          url: `/users/${ID}/phone-exemption`,
          body: {
            ...overview({ phoneVerificationExemptAt: '2026-11-03T10:00:00.000Z' }),
            changed: true,
          },
        },
      ]),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayExemptPhone denied={false} />);
    await openC360Tab('controls');
    // Both exemptions are on the card, each under a label that says what it does.
    const phoneSwitch = await screen.findByRole('switch', { name: 'تأیید شماره توسط مدیر' });
    const channelSwitch = screen.getByRole('switch', { name: 'معاف از عضویت اجباری کانال' });
    // Only the control this administrator holds can be flipped.
    expect(phoneSwitch).toBeEnabled();
    expect(channelSwitch).toBeDisabled();
    fireEvent.click(phoneSwitch);
    const confirm = screen.getByRole('button', { name: 'تأیید' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText('دلیل (اجباری)'), { target: { value: 'پشتیبانی' } });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.includes('/phone-exemption'))).toBe(true),
    );
    const sent = api.calls.find((call) => call.url.includes('/phone-exemption'));
    expect(sent?.method).toBe('POST');
    expect(sent?.body).toMatchObject({ exempt: true, reason: 'پشتیبانی' });
    expect(typeof (sent?.body as { idempotencyKey?: unknown }).idempotencyKey).toBe('string');
    expect((await screen.findAllByText('تأییدشده توسط مدیر')).length).toBeGreaterThan(0);
    expect(await screen.findByRole('switch', { name: 'تأیید شماره توسط مدیر' })).toBeChecked();
  });

  it('v099: «تأیید شماره توسط مدیر» is always on the access tab, even with phone verification off', async () => {
    // A customer with no number and no exemption: what phone verification being OFF leaves.
    stubApi(routes());
    renderPage(<UserDetailPage id={ID} {...OFF} denied={false} />);
    await openC360Tab('controls');
    const phoneSwitch = await screen.findByRole('switch', { name: 'تأیید شماره توسط مدیر' });
    expect(phoneSwitch).toHaveAttribute('aria-checked', 'false');
    // Without the permission it is shown, read-only; the channel exemption and the block line too.
    expect(phoneSwitch).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'معاف از عضویت اجباری کانال' })).toBeTruthy();
    expect(screen.getByText('وضعیت حساب')).toBeTruthy();
  });

  it('v099: a stored non-Iranian number reads «مجاز نیست (غیر ایران)» unless it counts as verified', async () => {
    stubApi(
      routes(
        [],
        overview({
          phoneNotAccepted: {
            number: '+14155550100',
            masked: '\u20260100',
            sharedAt: '2026-11-01T10:00:00.000Z',
            countsAsVerified: false,
          },
        }),
      ),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayVerifyPhone denied={false} />);
    await openC360Tab('controls');
    expect(await screen.findByText('+14155550100')).toBeTruthy();
    expect(screen.getAllByText('مجاز نیست (غیر ایران)').length).toBeGreaterThan(0);
  });

  it('R10 D3: sets a personal discount — a whole percent 0..100 and a reason, Persian errors', async () => {
    const api = stubApi(
      routes([
        {
          url: `/users/${ID}/personal-discount`,
          body: {
            ...overview({
              personalDiscount: { percent: 25, setAt: '2026-10-26T10:00:00.000Z', enabled: true },
            }),
            changed: true,
          },
        },
      ]),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayEditPersonalDiscount denied={false} />);
    await openC360Tab('controls');
    expect(await screen.findByText('تخفیف شخصی')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'تعیین درصد' }));
    const confirm = screen.getByRole('button', { name: 'تأیید' });
    fireEvent.change(screen.getByLabelText('دلیل (اجباری)'), { target: { value: 'وفادار' } });
    const percent = screen.getByLabelText('درصد تخفیف شخصی (0 تا 100)');
    // Out of range: the Persian sentence, and nothing can be sent.
    fireEvent.change(percent, { target: { value: '۱۵۰' } });
    expect(screen.getByText('درصد باید یک عدد صحیح از 0 تا 100 باشد.')).toBeTruthy();
    expect(confirm).toBeDisabled();
    // Persian digits are read as the number they are.
    fireEvent.change(percent, { target: { value: '۲۵' } });
    expect(screen.queryByText('درصد باید یک عدد صحیح از 0 تا 100 باشد.')).toBeNull();
    expect(confirm).not.toBeDisabled();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.includes('/personal-discount'))).toBe(true),
    );
    const sent = api.calls.find((call) => call.url.includes('/personal-discount'));
    expect(sent?.method).toBe('POST');
    expect(sent?.body).toMatchObject({ percent: 25, reason: 'وفادار' });
    expect(typeof (sent?.body as { idempotencyKey?: unknown }).idempotencyKey).toBe('string');
  });

  it('R10 D3: draws no personal-discount control without users.discount.edit, and says when the feature is off', async () => {
    stubApi(
      routes([], overview({ personalDiscount: { percent: 15, setAt: null, enabled: false } })),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} denied={false} />);
    await openC360Tab('controls');
    expect(await screen.findByText('تخفیف شخصی')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'تعیین درصد' })).toBeNull();
    expect(
      screen.getByText(
        'قابلیت «تخفیف شخصی مشتری» خاموش است؛ این درصد فعلاً روی هیچ سفارشی اعمال نمی‌شود',
      ),
    ).toBeTruthy();
  });

  it('R11 B6: turns the customer’s expiry and volume reminders off with a reason, sending an idempotency key', async () => {
    const api = stubApi(
      routes([
        {
          url: `/users/${ID}/reminders`,
          body: {
            ...overview({
              reminders: { optOutAt: '2026-10-27T10:00:00.000Z', enabled: true },
            }),
            changed: true,
          },
        },
      ]),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayEditNotifications denied={false} />);
    await openC360Tab('controls');
    expect(await screen.findByText('یادآوری انقضا و حجم')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'قطع یادآوری انقضا و حجم' }));
    const confirm = screen.getByRole('button', { name: 'تأیید' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText('دلیل (اجباری)'), {
      target: { value: 'درخواست مشتری' },
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.includes('/reminders'))).toBe(true),
    );
    const sent = api.calls.find((call) => call.url.includes('/reminders'));
    expect(sent?.method).toBe('POST');
    expect(sent?.body).toMatchObject({ remindersOptedOut: true, reason: 'درخواست مشتری' });
    expect(typeof (sent?.body as { idempotencyKey?: unknown }).idempotencyKey).toBe('string');
    // The page now shows the stored state the server answered with, and the way back.
    expect(
      await screen.findByRole('button', { name: 'فعال کردن یادآوری انقضا و حجم' }),
    ).toBeTruthy();
  });

  it('R11 B6: draws no reminder control without users.notifications.edit, and says when the feature is off', async () => {
    stubApi(
      routes([], overview({ reminders: { optOutAt: '2026-10-27T10:00:00.000Z', enabled: false } })),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} denied={false} />);
    await openC360Tab('controls');
    expect(await screen.findByText('یادآوری انقضا و حجم')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'قطع یادآوری انقضا و حجم' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'فعال کردن یادآوری انقضا و حجم' })).toBeNull();
    expect(screen.getByText('قطع کرده است', { exact: false })).toBeTruthy();
    expect(screen.getByText('فعلاً اعمال نمی‌شود (امکان خاموش است)')).toBeTruthy();
  });

  it('R10 D3: reads a typed percent as a whole number from 0 to 100, or nothing', () => {
    expect(parsePersonalDiscountPercent('0')).toBe(0);
    expect(parsePersonalDiscountPercent(' 100 ')).toBe(100);
    expect(parsePersonalDiscountPercent('۳۵')).toBe(35);
    expect(parsePersonalDiscountPercent('٤٠')).toBe(40);
    for (const bad of ['', '101', '-5', '12.5', 'ده', '1e2']) {
      expect(parsePersonalDiscountPercent(bad), bad).toBeNull();
    }
  });

  it('refuses to confirm a transfer whose preview has blockers, and lists them', async () => {
    const api = stubApi(
      routes([
        {
          url: `/users/${ID}/transfer/preview`,
          body: {
            preview: {
              source: {
                id: ID,
                telegramUserId: '5551234567',
                username: null,
                firstName: null,
                lastName: null,
                status: 'ACTIVE',
              },
              destination: null,
              moves: { services: [], walletAmount: '0', currency: 'IRT' },
              stays: {
                closedServices: 0,
                trialServices: 0,
                orders: 0,
                payments: 0,
                referredCustomers: 0,
                referredBy: false,
                openTickets: 0,
                trialOverride: false,
                locationOverride: false,
                channelExemption: false,
                phoneExemption: false,
                verifiedPhone: false,
              },
              blockers: ['DESTINATION_UNKNOWN', 'NOTHING_TO_MOVE'],
              warnings: [],
              fingerprint: 'a'.repeat(64),
            },
          },
        },
      ]),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayTransfer denied={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'انتقال حساب کاربری' }));
    fireEvent.change(screen.getByLabelText('آی‌دی عددی تلگرام مقصد'), { target: { value: '999' } });
    fireEvent.click(screen.getByRole('button', { name: 'پیش‌نمایش انتقال' }));
    await screen.findByText('مشتری با این آی‌دی عددی در این ربات وجود ندارد.');
    expect(screen.getByText('سرویس یا موجودی قابل انتقالی وجود ندارد.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'انتقال قطعی' })).toBeDisabled();
    // No way to confirm at all: the typed confirmation is not even offered.
    expect(screen.queryByLabelText('برای تأیید، آی‌دی عددی مقصد را دوباره بنویسید')).toBeNull();
    expect(api.calls.some((call) => call.url.endsWith(`/users/${ID}/transfer`))).toBe(false);
  });

  it('names the channel and phone exemptions that stay with the source on the preview (OQ-V095-P4-03)', async () => {
    const preview = (channelExemption: boolean, phoneExemption: boolean) => ({
      preview: {
        source: {
          id: ID,
          telegramUserId: '5551234567',
          username: null,
          firstName: null,
          lastName: null,
          status: 'ACTIVE',
        },
        destination: {
          id: '019210ab-cdef-7012-8345-6789abcdef02',
          telegramUserId: '777',
          username: null,
          firstName: 'مقصد',
          lastName: null,
          status: 'ACTIVE',
        },
        moves: { services: [], walletAmount: '5000', currency: 'IRT' },
        stays: {
          closedServices: 0,
          trialServices: 0,
          orders: 0,
          payments: 0,
          referredCustomers: 0,
          referredBy: false,
          openTickets: 0,
          trialOverride: false,
          locationOverride: false,
          channelExemption,
          phoneExemption,
          verifiedPhone: false,
        },
        blockers: [],
        warnings: channelExemption || phoneExemption ? ['SOURCE_OVERRIDES_STAY'] : [],
        fingerprint: 'c'.repeat(64),
      },
    });
    stubApi(routes([{ url: `/users/${ID}/transfer/preview`, body: preview(true, true) }]));
    renderPage(<UserDetailPage id={ID} {...OFF} mayTransfer denied={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'انتقال حساب کاربری' }));
    fireEvent.change(screen.getByLabelText('آی‌دی عددی تلگرام مقصد'), { target: { value: '777' } });
    fireEvent.click(screen.getByRole('button', { name: 'پیش‌نمایش انتقال' }));
    await screen.findByText('معافیت از تأیید شماره (می‌ماند)');
    expect(screen.getByText('معافیت از عضویت اجباری کانال (می‌ماند)')).toBeTruthy();
    expect(screen.getAllByText('دارد؛ به حساب مقصد منتقل نمی‌شود')).toHaveLength(2);
  });

  it('names no exemption on the preview when the source holds none', async () => {
    stubApi(
      routes([
        {
          url: `/users/${ID}/transfer/preview`,
          body: {
            preview: {
              source: {
                id: ID,
                telegramUserId: '5551234567',
                username: null,
                firstName: null,
                lastName: null,
                status: 'ACTIVE',
              },
              destination: null,
              moves: { services: [], walletAmount: '0', currency: 'IRT' },
              stays: {
                closedServices: 0,
                trialServices: 0,
                orders: 0,
                payments: 0,
                referredCustomers: 0,
                referredBy: false,
                openTickets: 0,
                trialOverride: false,
                locationOverride: false,
                channelExemption: false,
                phoneExemption: false,
                verifiedPhone: false,
              },
              blockers: ['DESTINATION_UNKNOWN'],
              warnings: [],
              fingerprint: 'd'.repeat(64),
            },
          },
        },
      ]),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayTransfer denied={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'انتقال حساب کاربری' }));
    fireEvent.change(screen.getByLabelText('آی‌دی عددی تلگرام مقصد'), { target: { value: '999' } });
    fireEvent.click(screen.getByRole('button', { name: 'پیش‌نمایش انتقال' }));
    await screen.findByText('مشتری با این آی‌دی عددی در این ربات وجود ندارد.');
    expect(screen.queryByText('معافیت از تأیید شماره (می‌ماند)')).toBeNull();
    expect(screen.queryByText('معافیت از عضویت اجباری کانال (می‌ماند)')).toBeNull();
  });

  it('binds the transfer to the preview fingerprint and the retyped destination id', async () => {
    const fingerprint = 'b'.repeat(64);
    const api = stubApi(
      routes([
        {
          url: `/users/${ID}/transfer/preview`,
          body: {
            preview: {
              source: {
                id: ID,
                telegramUserId: '5551234567',
                username: null,
                firstName: null,
                lastName: null,
                status: 'ACTIVE',
              },
              destination: {
                id: '019210ab-cdef-7012-8345-6789abcdef02',
                telegramUserId: '777',
                username: null,
                firstName: 'مقصد',
                lastName: null,
                status: 'ACTIVE',
              },
              moves: {
                services: [
                  { id: 's1', providerUsername: 'nx_abc', state: 'ACTIVE', expiresAt: null },
                ],
                walletAmount: '5000',
                currency: 'IRT',
              },
              stays: {
                closedServices: 1,
                trialServices: 1,
                orders: 2,
                payments: 2,
                referredCustomers: 0,
                referredBy: false,
                openTickets: 0,
                trialOverride: false,
                locationOverride: false,
                channelExemption: false,
                phoneExemption: false,
                verifiedPhone: false,
              },
              blockers: [],
              warnings: ['TRIAL_SERVICES_STAY'],
              fingerprint,
            },
          },
        },
        {
          url: `/users/${ID}/transfer`,
          body: {
            transfer: {
              transferId: 't1',
              fromCustomerId: ID,
              toCustomerId: '019210ab-cdef-7012-8345-6789abcdef02',
              servicesMoved: 1,
              walletMovedAmount: '5000',
              currency: 'IRT',
              createdAt: '2026-10-02T10:00:00.000Z',
              replayed: false,
            },
          },
        },
      ]),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayTransfer denied={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'انتقال حساب کاربری' }));
    fireEvent.change(screen.getByLabelText('آی‌دی عددی تلگرام مقصد'), { target: { value: '777' } });
    fireEvent.click(screen.getByRole('button', { name: 'پیش‌نمایش انتقال' }));
    await screen.findByText('سرویس‌های آزمایشی منتقل نمی‌شوند.');
    const go = screen.getByRole('button', { name: 'انتقال قطعی' });
    expect(go).toBeDisabled();
    fireEvent.change(screen.getByLabelText('برای تأیید، آی‌دی عددی مقصد را دوباره بنویسید'), {
      target: { value: '777' },
    });
    fireEvent.change(screen.getByLabelText('دلیل (اجباری)'), { target: { value: 'lost account' } });
    fireEvent.click(go);
    await screen.findByText('انتقال حساب انجام شد.', { exact: false });
    const sent = api.calls.find((call) => call.url.endsWith(`/users/${ID}/transfer`));
    expect(sent?.body).toMatchObject({
      destinationTelegramUserId: '777',
      fingerprint,
      confirmTelegramUserId: '777',
      reason: 'lost account',
    });
  });

  it('lists the management timeline in Persian with the reason, when audit.view is held', async () => {
    stubApi(
      routes([
        {
          url: `/users/${ID}/timeline`,
          body: {
            entries: [
              {
                id: 'a1',
                action: 'customer.channel_exemption.grant',
                actorType: 'WEB_ADMIN',
                actorLabel: 'owner',
                surface: 'WEB',
                result: 'SUCCESS',
                occurredAt: '2026-10-02T10:00:00.000Z',
                reason: 'VIP',
                before: null,
                after: null,
              },
            ],
          },
        },
      ]),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayViewAudit denied={false} />);
    await openC360Tab('timeline');
    await screen.findByText('معافیت از عضویت کانال');
    expect(screen.getByText('owner — VIP')).toBeTruthy();
  });

  it('shows the reason of a reseller suspension in the customer timeline (OQ-V095-01)', async () => {
    stubApi(
      routes([
        {
          url: `/users/${ID}/timeline`,
          body: {
            entries: [
              {
                id: 'a2',
                action: 'reseller.update',
                actorType: 'WEB_ADMIN',
                actorLabel: 'owner',
                surface: 'WEB',
                result: 'SUCCESS',
                occurredAt: '2026-10-03T10:00:00.000Z',
                reason: 'تأخیر در تسویه',
                before: { status: 'ACTIVE' },
                after: { status: 'SUSPENDED' },
              },
            ],
          },
        },
      ]),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayViewAudit denied={false} />);
    await openC360Tab('timeline');
    expect(await screen.findByText('owner — تأخیر در تسویه')).toBeTruthy();
  });

  it('runs the VPN preview for the chosen plan and panel through an explicit customer action', async () => {
    const planId = '019220ab-cdef-7012-8345-6789abcdef01';
    const panelId = '019220ab-cdef-7012-8345-6789abcdef02';
    const path = `/users/${ID}/services/attach-preview`;
    const api = stubApi(
      routes([
        {
          url: '/products',
          body: { products: [product({ id: planId, title: 'Synthetic Plan' })], nextCursor: null },
        },
        {
          url: '/panels',
          body: {
            panels: [panel({ id: panelId, providerType: 'rickpanel', name: 'Synthetic Panel' })],
            nextCursor: null,
          },
        },
        {
          url: path,
          body: {
            outcome: 'FOUND',
            panelRevision: '0'.repeat(64),
            status: 'ACTIVE',
            observedAt: '2026-01-01T00:00:00.000Z',
            usedBytes: '1',
            totalBytes: '5',
            remainingBytes: '4',
            trafficKnown: true,
            expiresAt: null,
            expiryKnown: true,
            planTrafficBytes: '10',
            planDurationDays: 30,
            differences: ['TRAFFIC', 'EXPIRY'],
          },
        },
      ]),
    );
    const { unmount } = renderPage(<UserDetailPage id={ID} {...OFF} denied={false} />);
    await screen.findByRole('tablist');
    expect(screen.queryByRole('button', { name: t('web.c360_vpn_attachment_preview') })).toBeNull();
    expect(api.calls.some((call) => call.url.includes('/panels'))).toBe(false);
    unmount();

    renderPage(<UserDetailPage id={ID} {...OFF} mayPreviewVpnAttachment denied={false} />);
    fireEvent.click(
      await screen.findByRole('button', { name: t('web.c360_vpn_attachment_preview') }),
    );
    const dialog = within(screen.getByRole('dialog'));
    await dialog.findByRole('option', { name: 'Synthetic Plan' });
    await dialog.findByRole('option', { name: 'Synthetic Panel' });
    fireEvent.change(dialog.getByLabelText(t('web.c360_manual_order_product')), {
      target: { value: planId },
    });
    fireEvent.change(dialog.getByLabelText(t('web.c360_vpn_attach_panel')), {
      target: { value: panelId },
    });
    fireEvent.change(dialog.getByLabelText(t('web.c360_manual_order_username')), {
      target: { value: 'synthetic01' },
    });
    expect(api.calls.some((call) => call.method === 'POST')).toBe(false);
    fireEvent.click(dialog.getByRole('button', { name: t('web.c360_vpn_attach_lookup') }));
    expect(
      await dialog.findByText(t('web.c360_vpn_attach_traffic_difference')),
    ).toBeInTheDocument();
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([
      expect.objectContaining({
        url: expect.stringContaining(path),
        body: { productId: planId, panelId, username: 'synthetic01' },
      }),
    ]);
  });

  describe('attaching the VPN account the preview found', () => {
    const planId = '019220ab-cdef-7012-8345-6789abcdef01';
    const panelId = '019220ab-cdef-7012-8345-6789abcdef02';
    const found = {
      outcome: 'FOUND',
      panelRevision: '0'.repeat(64),
      status: 'ACTIVE',
      observedAt: '2026-01-01T00:00:00.000Z',
      usedBytes: '1',
      totalBytes: '5',
      remainingBytes: '4',
      trafficKnown: true,
      expiresAt: '2026-02-01T00:00:00.000Z',
      expiryKnown: true,
      planTrafficBytes: '10',
      planDurationDays: 30,
      differences: [],
    };
    async function previewed(
      answer: Record<string, unknown>,
      preview: Record<string, unknown> = found,
      props: Record<string, unknown> = { mayAttachVpnService: true },
    ) {
      const api = stubApi(
        routes([
          {
            url: '/products',
            body: {
              products: [product({ id: planId, title: 'Synthetic Plan' })],
              nextCursor: null,
            },
          },
          {
            url: '/panels',
            body: {
              panels: [panel({ id: panelId, providerType: 'rickpanel', name: 'Synthetic Panel' })],
              nextCursor: null,
            },
          },
          { url: `/users/${ID}/services/attach-preview`, body: preview },
          { url: `/users/${ID}/services/attach`, body: answer },
        ]),
      );
      renderPage(
        <UserDetailPage id={ID} {...OFF} mayPreviewVpnAttachment {...props} denied={false} />,
      );
      fireEvent.click(
        await screen.findByRole('button', { name: t('web.c360_vpn_attachment_preview') }),
      );
      const dialog = within(screen.getByRole('dialog'));
      await dialog.findByRole('option', { name: 'Synthetic Plan' });
      await dialog.findByRole('option', { name: 'Synthetic Panel' });
      for (const [label, value] of [
        ['web.c360_manual_order_product', planId],
        ['web.c360_vpn_attach_panel', panelId],
        ['web.c360_manual_order_username', 'synthetic01'],
      ] as const) {
        fireEvent.change(dialog.getByLabelText(t(label)), { target: { value } });
      }
      fireEvent.click(dialog.getByRole('button', { name: t('web.c360_vpn_attach_lookup') }));
      await dialog.findByText(t('web.c360_vpn_attach_used'));
      const sent = () => api.calls.filter((call) => call.url.endsWith('/services/attach'));
      const confirm = () => dialog.getByRole('button', { name: t('web.c360_vpn_attach_confirm') });
      const agree = () => {
        fireEvent.change(dialog.getByLabelText(t('web.c360_reason_label')), {
          target: { value: 'moved from the old bot' },
        });
        fireEvent.click(confirm());
      };
      return { dialog, sent, confirm, agree };
    }

    it('needs a reason, and sends back exactly what the operator was shown', async () => {
      const { dialog, sent, confirm, agree } = await previewed({
        outcome: 'ATTACHED',
        serviceId: 's1',
        state: 'ACTIVE',
        hasLink: false,
        overCapacity: false,
      });
      expect(confirm()).toBeDisabled();
      agree();
      expect(await dialog.findByText(t('web.c360_vpn_attach_done'))).toBeInTheDocument();
      expect(dialog.getByText(t('web.c360_vpn_attach_done_no_link'))).toBeInTheDocument();
      expect(sent()).toHaveLength(1);
      expect(sent()[0]?.body).toEqual({
        productId: planId,
        panelId,
        username: 'synthetic01',
        confirmed: {
          panelRevision: found.panelRevision,
          status: 'ACTIVE',
          totalBytes: '5',
          expiresAt: '2026-02-01T00:00:00.000Z',
        },
        reason: 'moved from the old bot',
        idempotencyKey: expect.any(String),
      });
      expect(dialog.queryByRole('button', { name: t('web.c360_vpn_attach_confirm') })).toBeNull();
    });

    it('says when nothing was written because the panel moved on', async () => {
      const { dialog, agree } = await previewed({ outcome: 'CHANGED' });
      agree();
      expect(await dialog.findByText(t('web.c360_vpn_attach_changed'))).toBeInTheDocument();
      expect(dialog.queryByText(t('web.c360_vpn_attach_done'))).toBeNull();
    });

    it('offers nothing to confirm without the permission, or when a figure is unknown', async () => {
      const without = await previewed({}, found, {});
      expect(
        without.dialog.queryByRole('button', { name: t('web.c360_vpn_attach_confirm') }),
      ).toBeNull();
      cleanup();
      const unknown = await previewed({}, { ...found, expiryKnown: false, expiresAt: null });
      expect(unknown.dialog.getByText(t('web.c360_vpn_attach_not_exact'))).toBeInTheDocument();
      expect(
        unknown.dialog.queryByRole('button', { name: t('web.c360_vpn_attach_confirm') }),
      ).toBeNull();
    });
  });

  it('offers a manual order only with the wallet-debit key too, and lists every product page', async () => {
    stubApi(
      routes([
        {
          url: '/products',
          body: { products: [product({ title: 'پلن اول' })], nextCursor: 'p2' },
        },
        {
          url: 'limit=100&cursor=p2',
          body: {
            products: [product({ id: '019220ab-cdef-7012-8345-6789abcdef09', title: 'پلن دوم' })],
            nextCursor: null,
          },
        },
      ]),
    );
    const { unmount } = renderPage(
      <UserDetailPage id={ID} {...OFF} mayManualOrder denied={false} />,
    );
    await screen.findByRole('tablist');
    // orders.manual.create without users.wallet.debit: a guaranteed refusal, so no button.
    expect(screen.queryByRole('button', { name: 'افزودن دستی سفارش' })).toBeNull();
    unmount();

    renderPage(<UserDetailPage id={ID} {...OFF} mayManualOrder mayDebit denied={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'افزودن دستی سفارش' }));
    // The second page's product is offered too.
    expect(await screen.findByRole('option', { name: 'پلن دوم' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'پلن اول' })).toBeTruthy();
  });

  it("opens the order list by the unified search, ?q=<customerId>, from the «سفارش‌ها» box's button", async () => {
    stubApi(routes());
    renderPage(<UserDetailPage id={ID} {...OFF} mayViewOrders denied={false} />);
    // Demo parity: «مشاهده سفارش‌ها» is a BUTTON in the orders box (it navigates, it is not a link).
    const button = await screen.findByRole('button', { name: 'مشاهده سفارش‌ها' });
    expect(screen.queryByRole('link', { name: 'مشاهده سفارش‌ها' })).toBeNull();
    fireEvent.click(button);
    expect(window.location.pathname + window.location.search).toBe(`/orders?q=${ID}`);
  });
});

/**
 * The demo's Customer 360 (W1.5, W2, W3): one action panel with its four groups, nine
 * real tabs drawing only the chosen one, another customer opening on «نمای کلی», and the
 * trial override's writes as dialogs.
 */
describe('Customer 360 — tabs and the action panel', () => {
  const OTHER = '019210ab-cdef-7012-8345-6789abcdef02';

  it('draws only the chosen tab, and opens another customer on «نمای کلی»', async () => {
    stubApi([
      ...routes([{ url: `/users/${ID}/timeline`, body: { entries: [] } }]),
      { url: `/users/${OTHER}`, body: { customer: customer({ id: OTHER }) } },
      { url: `/users/${OTHER}/overview`, body: overview() },
      { url: `/users/${OTHER}/financial-summary`, body: summary },
      { url: `/users/${OTHER}/trial`, body: { trial: trialBody } },
    ]);
    const view = renderPage(<UserDetailPage id={ID} {...OFF} denied={false} />);
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'نمای کلی',
      'سرویس‌ها و سفارش‌ها',
      'مالی',
      'محدودیت‌ها و کنترل‌ها',
      'تاریخچهٔ مدیریتی',
      'پشتیبانی',
      'معرف و نماینده',
      'یادداشت‌ها و برچسب‌ها',
    ]);
    expect(screen.queryByText('محدودیت‌ها و کنترل‌ها', { selector: 'h2' })).toBeNull();
    await openC360Tab('controls');
    expect(
      await screen.findByText('محدودیت‌ها و کنترل‌ها', { selector: 'h2' }),
    ).toBeInTheDocument();
    view.rerender(<UserDetailPage id={OTHER} {...OFF} denied={false} />);
    expect(
      await screen.findByRole('tab', { name: 'نمای کلی', selected: true }),
    ).toBeInTheDocument();
    expect(screen.queryByText('محدودیت‌ها و کنترل‌ها', { selector: 'h2' })).toBeNull();
  });

  it('groups the actions in titled boxes of one panel, the dangerous ones in the red «عملیات حساس» box', async () => {
    stubApi(routes());
    renderPage(
      <UserDetailPage
        id={ID}
        {...OFF}
        mayBlock
        mayViewWallet
        mayCredit
        mayDebit
        mayManualOrder
        mayMessage
        mayTransfer
        mayEditServices
        mayViewServices
        mayViewOrders
        denied={false}
      />,
    );
    const panel = await screen.findByRole('region', { name: 'عملیات روی این مشتری' });
    // Demo parity: a panel of its own under the head, NOT a strip inside the head card.
    expect(panel.closest('.detail-head')).toBeNull();
    const group = (name: string) => within(panel).getByRole('group', { name });
    expect(within(group('کیف پول')).getByRole('button', { name: 'افزایش موجودی' })).toBeTruthy();
    expect(within(group('کیف پول')).getByRole('button', { name: 'کسر موجودی' })).toBeTruthy();
    expect(
      within(group('سفارش‌ها')).getByRole('button', { name: 'افزودن دستی سفارش' }),
    ).toBeTruthy();
    expect(within(group('سفارش‌ها')).getByRole('button', { name: 'مشاهده سفارش‌ها' })).toBeTruthy();
    expect(
      within(group('ارتباط و دسترسی')).getByRole('button', { name: 'ارسال پیام' }),
    ).toBeTruthy();
    expect(
      within(group('ارتباط و دسترسی')).getByRole('button', { name: 'مسدود کردن…' }),
    ).toHaveClass('danger');
    // The red box: the demo prints the two account-wide actions without a trailing «…».
    const sensitive = group('عملیات حساس');
    expect(sensitive).toHaveClass('danger');
    expect(within(sensitive).getByRole('button', { name: 'انتقال حساب کاربری' })).toHaveClass(
      'danger',
    );
    expect(
      within(sensitive).getByRole('button', { name: 'غیرفعال کردن همه کانفیگ‌ها' }),
    ).toHaveClass('danger');
    expect(
      within(sensitive).getByRole('button', { name: 'فعال کردن همه کانفیگ‌ها' }),
    ).not.toHaveClass('danger');
    // «افزایش موجودی» opens the wallet dialog directly — no scroll, no tab change needed.
    fireEvent.click(within(group('کیف پول')).getByRole('button', { name: 'افزایش موجودی' }));
    expect(screen.getByRole('dialog', { name: 'واریز به کیف پول' })).toBeInTheDocument();
  });

  it('draws a blocked customer as a red alert card with its sentence, and unblock in the contact box', async () => {
    stubApi(
      routes([], undefined).map((route) =>
        route.url === `/users/${ID}`
          ? {
              ...route,
              body: {
                customer: customer({
                  status: 'BLOCKED',
                  blockedAt: '2026-09-11T09:00:00.000Z',
                  blockedReason: 'spam',
                }),
              },
            }
          : route,
      ),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayBlock denied={false} />);
    const panel = await screen.findByRole('region', { name: 'عملیات روی این مشتری' });
    const unblock = within(within(panel).getByRole('group', { name: 'ارتباط و دسترسی' })).getByRole(
      'button',
      { name: 'رفع مسدودی' },
    );
    expect(unblock).not.toHaveClass('danger');
    const alert = screen.getByRole('alert');
    expect(alert.textContent ?? '').toContain(t('web.user_blocked_banner_title'));
    expect(alert.textContent ?? '').toContain(t('web.user_blocked_banner_body'));
  });

  it('sets a trial override through a dialog, asking before a typed limit is dropped', async () => {
    const api = stubApi(
      routes([{ url: `/users/${ID}/trial/override`, body: { trial: trialBody } }]),
    );
    renderPage(<UserDetailPage id={ID} {...OFF} mayEditTrial denied={false} />);
    await openC360Tab('controls');
    expect(screen.queryByLabelText('سقف اختصاصی')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'ثبت سقف اختصاصی' }));
    const dialog = screen.getByRole('dialog', { name: 'ثبت سقف اختصاصی' });
    const limit = within(dialog).getAllByRole('textbox')[0] as HTMLInputElement;
    fireEvent.change(limit, { target: { value: '3' } });
    fireEvent.click(within(dialog).getByRole('button', { name: t('web.close') }));
    const ask = screen.getByRole('alertdialog');
    fireEvent.click(within(ask).getByRole('button', { name: t('web.unsaved_stay') }));
    expect(limit.value).toBe('3');
    fireEvent.click(within(dialog).getByRole('button', { name: t('web.trial_override_set') }));
    await waitFor(() =>
      expect(api.calls.some((call) => call.method !== 'GET' && call.url.includes('/trial'))).toBe(
        true,
      ),
    );
  });
});

describe('Customer 360 — machine keys read in Persian (W5)', () => {
  it('names every refusal a suspend-all / resume-all item can carry', () => {
    for (const code of [
      COMMERCE_ERROR_CODES.SERVICE_ACTION_NOT_ALLOWED,
      COMMERCE_ERROR_CODES.SERVICE_ACTION_IN_PROGRESS,
      COMMERCE_ERROR_CODES.PANEL_NOT_OPERABLE,
      COMMERCE_ERROR_CODES.ORDER_STATE_INVALID,
    ]) {
      const label = TOGGLE_REFUSAL_LABELS[code];
      expect(label, code).toBeDefined();
      expect(t(label as WebKey), code).toMatch(/[؀-ۿ]/u);
    }
  });
});
