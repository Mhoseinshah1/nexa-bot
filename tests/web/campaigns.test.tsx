import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  CampaignDetailPage,
  CampaignNewPage,
  CampaignsPage,
} from '../../apps/web/src/pages/campaigns';
import { NAV, resolve } from '../../apps/web/src/app';
import { LeaveGuardHost } from '../../apps/web/src/ui/kit';
import { navigate } from '../../apps/web/src/router';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi, type Api } from './harness';
import { addAudienceCondition, openFilterPanel } from './ui-helpers';

/** Holds every request whose URL contains `path` until `release` is called. */
function holdRequests(path: string): { release: () => void } {
  const inner = globalThis.fetch;
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) =>
    String(input).includes(path)
      ? gate.then(() => inner(input as string, init))
      : inner(input as string, init),
  );
  return { release: () => open() };
}

/**
 * Round N, C1 on the Web Admin: «کمپین‌ها».
 *
 * Every response goes through the real client and the real zod schemas. What these cases
 * hold is what the screen DOES: say in Persian what a campaign is and is not, confirm with
 * exactly the figures the preview showed (and never without the operator ticking that they
 * reviewed it), ask twice before a cancel, and report only persisted facts.
 */

const CAMPAIGN_ID = '019310ab-cdef-7012-8345-6789abcdef01';
const HASH = 'a'.repeat(64);
const FINGERPRINT = 'b'.repeat(32);
const WALLET_FINGERPRINT = 'c'.repeat(32);

function summary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: CAMPAIGN_ID,
    name: 'جشنواره پاییز',
    description: '',
    state: 'DRAFT',
    startsAt: '2026-10-02T10:30:00.000Z',
    endsAt: '2026-10-12T10:30:00.000Z',
    startLocal: { date: '1405-07-10', time: '14:00' },
    endLocal: { date: '1405-07-20', time: '14:00' },
    audienceConfirmedCount: null,
    actionKinds: ['DISCOUNT', 'WALLET_GIFT'],
    scheduledAt: null,
    startedAt: null,
    pausedAt: null,
    completedAt: null,
    cancelledAt: null,
    createdAt: '2026-09-29T10:00:00.000Z',
    updatedAt: '2026-09-29T10:00:00.000Z',
    ...overrides,
  };
}

function detail(overrides: Record<string, unknown> = {}) {
  return {
    campaign: {
      ...summary(overrides),
      audience: { version: 1 },
      audienceHash: HASH,
      audienceFingerprint: null,
      actions: [
        {
          kind: 'DISCOUNT',
          state: 'PENDING',
          terms: {
            kind: 'AUTOMATIC',
            code: null,
            type: 'PERCENTAGE',
            value: '20',
            currency: null,
            appliesTo: ['NEW_SERVICE'],
            productId: null,
            categoryId: null,
            firstPurchaseOnly: false,
            minimumSubtotalAmount: null,
            totalRedemptionsLimit: null,
            perCustomerLimit: null,
            priority: 0,
            stackable: false,
          },
          ruleStatus: null,
          discountId: null,
          cashbackRuleId: null,
          broadcastId: null,
          bulkOperationId: null,
          frozenAudienceId: null,
          failureCode: null,
          launchedAt: null,
        },
        {
          kind: 'WALLET_GIFT',
          state: 'PENDING',
          terms: { amountMinor: '50000', currency: 'IRT', notify: true },
          ruleStatus: null,
          discountId: null,
          cashbackRuleId: null,
          broadcastId: null,
          bulkOperationId: null,
          frozenAudienceId: null,
          failureCode: null,
          launchedAt: null,
        },
      ],
      ...overrides,
    },
    presentation: { timezone: 'Asia/Tehran', calendar: 'jalali' },
  };
}

const preview = {
  audience: {
    asOf: '2026-09-29T10:00:00.000Z',
    definition: { version: 1 },
    definitionHash: HASH,
    customers: 3,
    reachable: 2,
    fingerprint: FINGERPRINT,
    sample: [{ id: 'x', firstName: 'زهرا', username: null, telegramUserId: '930001' }],
  },
  discountMaxLiability: null,
  walletGift: {
    count: 3,
    customers: 3,
    fingerprint: WALLET_FINGERPRINT,
    totalLiability: { amountMinor: '150000', currency: 'IRT' },
  },
  trafficGift: null,
  timeGift: null,
  typedCountRequired: { audience: false, walletGift: true, trafficGift: false, timeGift: false },
};

const ALL = {
  discount: true,
  cashback: true,
  walletGift: true,
  serviceGift: true,
  announcement: true,
};

const listWithPresentation = {
  url: '/campaigns?limit=1',
  body: {
    campaigns: [],
    nextCursor: null,
    presentation: { timezone: 'Asia/Tehran', calendar: 'jalali' },
  },
};

/** Brings one section of the campaign form to the front: the form is a tab per section. */
const section = (label: string) => {
  fireEvent.click(screen.getByRole('tab', { name: new RegExp(label) }));
  return screen.getByRole('tabpanel');
};

const posts = (api: Api, path: string) =>
  api.calls.filter((call) => call.method === 'POST' && call.url.includes(path));

describe('the campaigns list', () => {
  it('names each state and action in Persian, never as an internal key', async () => {
    stubApi([
      {
        url: '/campaigns',
        body: {
          campaigns: [summary({ state: 'SCHEDULED', audienceConfirmedCount: 1200 })],
          nextCursor: null,
          presentation: { timezone: 'Asia/Tehran', calendar: 'jalali' },
        },
      },
    ]);
    renderPage(
      <CampaignsPage
        route={{ path: '/campaigns', query: new URLSearchParams() }}
        denied={false}
        mayManage
      />,
    );
    const table = await screen.findByRole('table', { name: 'کمپین‌ها' });
    const row = within(table).getByText('جشنواره پاییز').closest('tr') as HTMLElement;
    expect(within(row).getByText('زمان‌بندی‌شده')).toBeInTheDocument();
    expect(row.textContent).toContain('تخفیف');
    expect(row.textContent).toContain('هدیهٔ کیف پول');
    expect(row.textContent).toContain('۱۴۰۵/۰۷/۱۰ ۱۴:۰۰');
    expect(row.textContent).toContain('۱٬۲۰۰');
    expect(row.textContent).not.toContain('WALLET_GIFT');
    expect(row.textContent).not.toContain('SCHEDULED');
    // What a campaign does NOT do is said before anything else.
    expect(screen.getByText(/نه فقط برای مخاطبان/)).toBeInTheDocument();
  });

  it('asks for ten a page, and keeps the state filter in the quick-filter chips', async () => {
    const api = stubApi([{ url: '/campaigns', body: { campaigns: [], nextCursor: null } }]);
    renderPage(
      <CampaignsPage
        route={{ path: '/campaigns', query: new URLSearchParams('state=ACTIVE') }}
        denied={false}
        mayManage
      />,
    );
    await waitFor(() => expect(api.calls.length).toBeGreaterThan(0));
    const list = new URL(api.calls[0]?.url ?? '', 'http://x');
    expect(list.searchParams.get('limit')).toBe('10');
    expect(list.searchParams.get('state')).toBe('ACTIVE');
    const panel = openFilterPanel();
    expect(
      within(panel).getByRole('button', { name: t('web.campaign_filter_all') }),
    ).toHaveAttribute('aria-pressed', 'false');
    expect(
      within(panel).getByRole('button', { name: t('web.campaign_state_active') }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('is reachable from the navigation under its own view key', () => {
    const entry = NAV.find((item) => item.id === 'campaigns');
    expect(entry?.path).toBe('/campaigns');
    expect(entry?.permission).toBe('campaigns.view');
    expect(
      resolve({ path: '/campaigns', query: new URLSearchParams() }, ['campaigns.view']).title,
    ).toBe('کمپین‌ها');
  });
});

describe('a new campaign', () => {
  it('edits its audience with the SHARED builder and sends the definition as it stands', async () => {
    const api = stubApi([
      {
        url: '/audience/options',
        body: { currency: 'IRT', resellerTiers: [], products: [], panels: [], tags: [] },
      },
      { url: '/products', body: { products: [], nextCursor: null } },
      { url: '/product-categories', body: { categories: [] } },
      listWithPresentation,
      { url: '/campaigns', body: detail() },
    ]);
    renderPage(<CampaignNewPage denied={false} mayManage may={ALL} />);
    await screen.findByLabelText(t('web.campaign_name'));
    // Broadcast's own builder, not a second one.
    section(t('web.campaign_section_audience'));
    expect(await screen.findByText(t('web.aud_status'))).toBeInTheDocument();
    fireEvent.click(
      within(addAudienceCondition(t('web.aq_segment'))).getByRole('button', {
        name: 'کاربران عادی (غیر نماینده)',
      }),
    );

    section(t('web.campaign_section_identity'));
    const inputs = screen.getAllByRole('textbox');
    fireEvent.change(inputs[0] as HTMLElement, { target: { value: 'جشنواره پاییز' } });
    section(t('web.campaign_window'));
    fireEvent.change(screen.getByPlaceholderText('1405-07-10'), {
      target: { value: '1405-07-10' },
    });
    fireEvent.change(screen.getByPlaceholderText('1405-07-20'), {
      target: { value: '1405-07-20' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیرهٔ پیش‌نویس' }));

    await waitFor(() => expect(posts(api, '/campaigns')).toHaveLength(1));
    const body = posts(api, '/campaigns')[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      name: 'جشنواره پاییز',
      start: { date: '1405-07-10', time: '10:00' },
      end: { date: '1405-07-20', time: '10:00' },
      audience: { version: 1, segment: { ordinary: true, resellerTierIds: [] } },
      actions: {},
    });
  });
});

describe('the new-campaign form, by permission and calendar', () => {
  const routes = [
    {
      url: '/audience/options',
      body: { currency: 'IRT', resellerTiers: [], products: [], panels: [], tags: [] },
    },
    { url: '/products', body: { products: [], nextCursor: null } },
    { url: '/product-categories', body: { categories: [] } },
    listWithPresentation,
  ];

  it('draws the window in the tenant calendar and zone, loaded before the inputs', async () => {
    stubApi(routes);
    renderPage(<CampaignNewPage denied={false} mayManage may={ALL} />);
    await screen.findByLabelText(t('web.campaign_name'));
    section(t('web.campaign_window'));
    expect(await screen.findByText(/تقویم شمسی · Asia\/Tehran/)).toBeInTheDocument();
  });

  it('does not draw an editor for an action the actor may not perform', async () => {
    stubApi(routes);
    renderPage(
      <CampaignNewPage
        denied={false}
        mayManage
        may={{ ...ALL, cashback: false, walletGift: false }}
      />,
    );
    await screen.findByLabelText(t('web.campaign_name'));
    const cashback = section('کش‌بک');
    expect(within(cashback).queryByRole('checkbox')).toBeNull();
    expect(within(cashback).getByText(/شما مجوز این اقدام را ندارید/)).toBeInTheDocument();
    // The discount editor, which the actor may use, is still offered.
    const discount = section('تخفیف');
    expect(within(discount).getByRole('checkbox')).toBeInTheDocument();
    section(t('web.campaign_section_gifts'));
    expect(screen.queryByLabelText('هدیهٔ کیف پول')).toBeNull();
  });
});

describe('one campaign', () => {
  it('sends no schedule request until both required counts match the preview', async () => {
    const api = stubApi([
      {
        url: `/campaigns/${CAMPAIGN_ID}/preview`,
        body: {
          ...preview,
          audience: { ...preview.audience, customers: 1250 },
          walletGift: { ...preview.walletGift, count: 125, customers: 125 },
          typedCountRequired: { ...preview.typedCountRequired, audience: true },
        },
      },
      { url: `/campaigns/${CAMPAIGN_ID}/schedule`, body: detail({ state: 'SCHEDULED' }) },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail() },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage may={ALL} />);
    fireEvent.click(await screen.findByRole('button', { name: 'پیش‌نمایش و تأیید' }));
    fireEvent.click(await screen.findByLabelText(/پیش‌نمایش را بررسی کردم/));
    const confirm = screen.getByRole('button', { name: 'تأیید و زمان‌بندی' });
    const [audience, gift] = screen.getAllByLabelText('برای تأیید، تعداد را تایپ کنید');
    fireEvent.change(audience!, { target: { value: '۱٬۲۵۰' } });
    for (const value of ['', '۱۲٬۵', '1,2,5', '۱ ۲۵', '125.0', '124']) {
      fireEvent.change(gift!, { target: { value } });
      expect(confirm).toBeDisabled();
      fireEvent.click(confirm);
      expect(posts(api, '/schedule')).toHaveLength(0);
    }
    fireEvent.change(gift!, { target: { value: '١٢٥' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(posts(api, '/schedule')).toHaveLength(1));
    expect(posts(api, '/schedule')[0]?.body).toMatchObject({
      typedCount: 1250,
      expectedRecipients: 1250,
      walletGift: { typedCount: 125, count: 125 },
      idempotencyKey: expect.any(String),
    });
  });

  it('confirms with exactly the figures the preview showed, only once reviewed', async () => {
    const api = stubApi([
      { url: `/campaigns/${CAMPAIGN_ID}/preview`, body: preview },
      { url: `/campaigns/${CAMPAIGN_ID}/schedule`, body: detail({ state: 'SCHEDULED' }) },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail() },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage may={ALL} />);
    // The preview and confirmation open from the page head, in a drawer.
    fireEvent.click(await screen.findByRole('button', { name: 'پیش‌نمایش و تأیید' }));

    // The exact liability is on screen before anything can be confirmed.
    await screen.findByText('تعهد مالی کل هدیهٔ کیف پول');
    expect(screen.getByText('۱۵۰٬۰۰۰')).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: 'تأیید و زمان‌بندی' });
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByLabelText('برای تأیید، تعداد را تایپ کنید'), {
      target: { value: '۳' },
    });
    fireEvent.click(screen.getByLabelText(/پیش‌نمایش را بررسی کردم/));
    fireEvent.click(confirm);

    await waitFor(() => expect(posts(api, '/schedule')).toHaveLength(1));
    // Scheduled: the drawer closes; the outcome is the page's.
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'پیش‌نمایش و تأیید' })).toBeNull(),
    );
    const body = posts(api, '/schedule')[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      expectedDefinitionHash: HASH,
      expectedRecipients: 3,
      expectedFingerprint: FINGERPRINT,
      walletGift: {
        count: 3,
        fingerprint: WALLET_FINGERPRINT,
        typedCount: 3,
        totalMinor: '150000',
      },
      trafficGift: null,
      timeGift: null,
      confirmed: true,
    });
  });

  it('confirms again under the SAME key after a lost answer and a close and reopen of the drawer', async () => {
    const api = stubApi([
      { url: `/campaigns/${CAMPAIGN_ID}/preview`, body: preview },
      {
        url: `/campaigns/${CAMPAIGN_ID}/schedule`,
        status: 503,
        body: {
          error: { kind: 'INTERNAL', code: 'internal.unhandled', message: 'x', correlationId: 'c' },
        },
      },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail() },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage may={ALL} />);
    const confirmOnce = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'پیش‌نمایش و تأیید' }));
      await screen.findByText('تعهد مالی کل هدیهٔ کیف پول');
      fireEvent.change(screen.getByLabelText('برای تأیید، تعداد را تایپ کنید'), {
        target: { value: '3' },
      });
      fireEvent.click(screen.getByLabelText(/پیش‌نمایش را بررسی کردم/));
      fireEvent.click(screen.getByRole('button', { name: 'تأیید و زمان‌بندی' }));
    };
    await confirmOnce();
    await waitFor(() => expect(posts(api, '/schedule')).toHaveLength(1));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'پیش‌نمایش و تأیید' })).toBeNull(),
    );
    await confirmOnce();
    await waitFor(() => expect(posts(api, '/schedule')).toHaveLength(2));
    const keyOf = (body: unknown) => (body as { idempotencyKey: string }).idempotencyKey;
    const [first, second] = posts(api, '/schedule');
    expect(keyOf(second!.body)).toBe(keyOf(first!.body));
  });

  it('will not confirm a wallet gift whose total the preview could not state — no 0 stands in (FIX-12)', async () => {
    const api = stubApi([
      {
        url: `/campaigns/${CAMPAIGN_ID}/preview`,
        body: { ...preview, walletGift: { ...preview.walletGift, totalLiability: null } },
      },
      { url: `/campaigns/${CAMPAIGN_ID}/schedule`, body: detail({ state: 'SCHEDULED' }) },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail() },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage may={ALL} />);
    // The preview and confirmation open from the page head, in a drawer.
    fireEvent.click(await screen.findByRole('button', { name: 'پیش‌نمایش و تأیید' }));

    await screen.findByText('تعهد مالی کل هدیهٔ کیف پول');
    expect(screen.queryByText(/^0$/)).toBeNull();
    fireEvent.change(screen.getByLabelText('برای تأیید، تعداد را تایپ کنید'), {
      target: { value: '3' },
    });
    fireEvent.click(screen.getByLabelText(/پیش‌نمایش را بررسی کردم/));
    const confirm = screen.getByRole('button', { name: 'تأیید و زمان‌بندی' });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(posts(api, '/schedule')).toHaveLength(0);
  });

  it('re-reads the campaign when its confirmation is refused as stale (409, review m5 X11)', async () => {
    const api = stubApi([
      { url: `/campaigns/${CAMPAIGN_ID}/preview`, body: preview },
      {
        url: `/campaigns/${CAMPAIGN_ID}/schedule`,
        status: 409,
        body: {
          error: {
            kind: 'CONFLICT',
            code: 'campaign.transition_invalid',
            message: 'The campaign moved.',
            correlationId: 'test',
          },
        },
      },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail() },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage may={ALL} />);
    // The preview and confirmation open from the page head, in a drawer.
    fireEvent.click(await screen.findByRole('button', { name: 'پیش‌نمایش و تأیید' }));
    const reads = () =>
      api.calls.filter(
        (call) => call.method === 'GET' && call.url.endsWith(`/campaigns/${CAMPAIGN_ID}`),
      ).length;
    await screen.findByText('تعهد مالی کل هدیهٔ کیف پول');
    fireEvent.change(screen.getByLabelText('برای تأیید، تعداد را تایپ کنید'), {
      target: { value: '3' },
    });
    fireEvent.click(screen.getByLabelText(/پیش‌نمایش را بررسی کردم/));
    const before = reads();
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و زمان‌بندی' }));
    await waitFor(() => expect(posts(api, '/schedule')).toHaveLength(1));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it('starts the confirmation over when the preview comes back different', async () => {
    const previewRoute = { url: `/campaigns/${CAMPAIGN_ID}/preview`, body: preview as unknown };
    stubApi([
      previewRoute,
      {
        url: `/campaigns/${CAMPAIGN_ID}/schedule`,
        status: 409,
        body: {
          error: {
            kind: 'conflict',
            code: 'audience.changed',
            message: 'moved',
            correlationId: 'test',
          },
        },
      },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail() },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage may={ALL} />);
    // The preview and confirmation open from the page head, in a drawer.
    fireEvent.click(await screen.findByRole('button', { name: 'پیش‌نمایش و تأیید' }));
    await screen.findByText('تعهد مالی کل هدیهٔ کیف پول');
    const typedBox = () =>
      screen.getByLabelText('برای تأیید، تعداد را تایپ کنید') as HTMLInputElement;
    const reviewedBox = () => screen.getByLabelText(/پیش‌نمایش را بررسی کردم/) as HTMLInputElement;
    fireEvent.change(typedBox(), { target: { value: '3' } });
    fireEvent.click(reviewedBox());
    expect(reviewedBox().checked).toBe(true);

    // The server refuses (the audience moved) and the refetched preview is a new set.
    previewRoute.body = {
      ...preview,
      audience: { ...preview.audience, customers: 4, fingerprint: 'd'.repeat(32) },
      walletGift: {
        ...preview.walletGift,
        count: 4,
        customers: 4,
        fingerprint: 'e'.repeat(32),
        totalLiability: { amountMinor: '200000', currency: 'IRT' },
      },
    };
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و زمان‌بندی' }));
    await screen.findByText('۲۰۰٬۰۰۰');
    // The tick and the typed count were for the old figures: both start over.
    expect(reviewedBox().checked).toBe(false);
    expect(typedBox().value).toBe('');
    expect(screen.getByRole('button', { name: 'تأیید و زمان‌بندی' })).toBeDisabled();
  });

  it('says in words why a gift was not handed over, and that nothing was given', async () => {
    const failed = detail({ state: 'SCHEDULED' });
    const gift = failed.campaign.actions[1] as Record<string, unknown>;
    gift['state'] = 'FAILED';
    gift['failureCode'] = 'audience.changed';
    stubApi([
      { url: `/campaigns/${CAMPAIGN_ID}/results`, body: results() },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: failed },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage may={ALL} />);
    expect(await screen.findByText(/هیچ مبلغ یا هدیه‌ای داده نشد/)).toBeInTheDocument();
  });

  it('asks before a cancel, and says a cancel undoes nothing already done', async () => {
    const api = stubApi([
      { url: `/campaigns/${CAMPAIGN_ID}/results`, body: results() },
      { url: `/campaigns/${CAMPAIGN_ID}/cancel`, body: detail({ state: 'CANCELLED' }) },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail({ state: 'ACTIVE' }) },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage may={ALL} />);
    fireEvent.click(await screen.findByRole('button', { name: 'لغو کمپین' }));
    expect(posts(api, '/cancel')).toHaveLength(0);
    expect(screen.getByText(/برگردانده نمی‌شود/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'بله، لغو شود' }));
    await waitFor(() => expect(posts(api, '/cancel')).toHaveLength(1));
  });

  it('reads the campaign again when a run command is refused as stale (409)', async () => {
    const api = stubApi([
      { url: `/campaigns/${CAMPAIGN_ID}/results`, body: results() },
      {
        url: `/campaigns/${CAMPAIGN_ID}/pause`,
        status: 409,
        body: {
          error: {
            kind: 'CONFLICT',
            code: 'campaign.transition_invalid',
            message: 'The campaign moved.',
            correlationId: 'test',
          },
        },
      },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail({ state: 'ACTIVE' }) },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage may={ALL} />);
    const reads = () =>
      api.calls.filter(
        (call) => call.method === 'GET' && call.url.endsWith(`/campaigns/${CAMPAIGN_ID}`),
      ).length;
    fireEvent.click(await screen.findByRole('button', { name: 'توقف موقت' }));
    const before = reads();
    await waitFor(() => expect(posts(api, '/pause')).toHaveLength(1));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it('takes a run command once: its buttons wait while one is in flight', async () => {
    const api = stubApi([
      { url: `/campaigns/${CAMPAIGN_ID}/results`, body: results() },
      { url: `/campaigns/${CAMPAIGN_ID}/pause`, body: detail({ state: 'PAUSED' }) },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail({ state: 'ACTIVE' }) },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage may={ALL} />);
    const pause = await screen.findByRole('button', { name: 'توقف موقت' });
    // A double click: the second lands while the first is pending and sends nothing.
    const held = holdRequests('/pause');
    fireEvent.click(pause);
    // While the first is in flight every command button waits; a second click sends nothing.
    await waitFor(() => expect(pause).toBeDisabled());
    fireEvent.click(pause);
    expect(screen.getByRole('button', { name: 'لغو کمپین' })).toBeDisabled();
    held.release();
    await waitFor(() => expect(posts(api, '/pause')).toHaveLength(1));
  });

  it('reports persisted facts only, with no revenue attributed to the campaign', async () => {
    stubApi([
      { url: `/campaigns/${CAMPAIGN_ID}/results`, body: results() },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail({ state: 'ACTIVE' }) },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage={false} may={ALL} />);
    const card = (await screen.findByText('نتایج')).closest('section') as HTMLElement;
    await waitFor(() => expect(card.textContent).toContain('سفارش‌های دارای تخفیف کمپین'));
    expect(card.textContent).toContain('پرداخت‌شده');
    expect(card.textContent).toContain('۴۰٬۰۰۰');
    expect(card.textContent).toContain('مبلغ واریزشده');
    expect(card.textContent).not.toMatch(/درآمد کمپین|نرخ تبدیل/);
    // Cashback in two currencies is two lines, never one added-up figure.
    expect(card.textContent).toContain('جمع کش‌بک به تفکیک ارز');
    expect(card.textContent).toContain('۸٬۰۰۰');
    expect(card.textContent).not.toContain('۹٬۲۰۰');
    // A gift's notice counts as told only once the lane DELIVERED it; the rest is queued.
    expect(card.textContent).toContain('اطلاع‌رسانی تحویل‌شده ۱');
    expect(card.textContent).toContain('اطلاع‌رسانی در صف ارسال ۲');
    // Without campaigns.manage there is nothing to press.
    expect(screen.queryByRole('button', { name: 'لغو کمپین' })).toBeNull();
  });
});

function results() {
  const bulk = {
    total: 3,
    pending: 0,
    credited: 3,
    planned: 0,
    awaitingReconciliation: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    // One notice delivered, two still in the lane: only the first is a told customer.
    notified: 1,
    notificationQueued: 2,
  };
  return {
    targeted: 3,
    discountRedemptions: [
      { state: 'PAID', count: 2, amount: { amountMinor: '40000', currency: 'IRT' } },
    ],
    cashback: {
      byState: [
        { state: 'EARNED', count: 1, amount: { amountMinor: '8000', currency: 'IRT' } },
        { state: 'PENDING', count: 1, amount: { amountMinor: '1200', currency: 'USD' } },
      ],
      totals: [
        {
          currency: 'IRT',
          earned: { amountMinor: '8000', currency: 'IRT' },
          reversedRecovered: { amountMinor: '0', currency: 'IRT' },
          reversedUnrecovered: { amountMinor: '0', currency: 'IRT' },
        },
        {
          currency: 'USD',
          earned: { amountMinor: '1200', currency: 'USD' },
          reversedRecovered: { amountMinor: '0', currency: 'USD' },
          reversedUnrecovered: { amountMinor: '0', currency: 'USD' },
        },
      ],
    },
    announcement: null,
    walletGift: { counts: bulk, creditedTotal: { amountMinor: '150000', currency: 'IRT' } },
    trafficGift: null,
    timeGift: null,
  };
}

describe('the campaign editor', () => {
  const pickers = [
    {
      url: '/audience/options',
      body: { currency: 'IRT', resellerTiers: [], products: [], panels: [], tags: [] },
    },
    { url: '/products', body: { products: [], nextCursor: null } },
    { url: '/product-categories', body: { categories: [] } },
  ];
  const go = (url: string) => act(() => navigate(url, { replace: true, force: true }));

  afterEach(() => {
    go('/');
  });

  it('closes an edit once it is saved, so the draft it saved is not called unsaved', async () => {
    const api = stubApi([
      ...pickers,
      { url: `/campaigns/${CAMPAIGN_ID}/draft`, body: detail() },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail() },
    ]);
    go(`/campaigns/${CAMPAIGN_ID}`);
    renderPage(
      <>
        <CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage may={ALL} />
        <LeaveGuardHost />
      </>,
    );
    fireEvent.click(await screen.findByRole('button', { name: t('web.campaign_edit') }));
    // A trailing space: the server stores the name trimmed, so the record the save
    // refetches differs from what was typed.
    fireEvent.change(await screen.findByLabelText(t('web.campaign_name')), {
      target: { value: 'جشنواره پاییز ' },
    });
    expect(screen.getByText(t('web.unsaved_changes'))).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: t('web.campaign_save_draft') }));
    await waitFor(() => expect(posts(api, '/draft')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByLabelText(t('web.campaign_name'))).toBeNull());
    expect(screen.queryByText(t('web.unsaved_changes'))).toBeNull();

    // Nothing is held: the page has nothing unsaved to ask about.
    act(() => navigate('/orders'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(window.location.pathname).toBe('/orders');
  });

  it('shows one section at a time, as tabs, and marks the ones holding unsaved edits', async () => {
    stubApi([...pickers, listWithPresentation]);
    renderPage(<CampaignNewPage denied={false} mayManage may={ALL} />);
    await screen.findByLabelText(t('web.campaign_name'));
    expect(screen.getAllByRole('tab')).toHaveLength(7);
    expect(screen.queryByPlaceholderText('1405-07-10')).toBeNull();
    const before = window.scrollY;
    fireEvent.change(screen.getByLabelText(t('web.campaign_name')), {
      target: { value: 'جشنواره' },
    });
    expect(screen.getByTestId('tab-dot-identity')).toBeInTheDocument();
    expect(screen.queryByTestId('tab-dot-window')).toBeNull();
    section(t('web.campaign_window'));
    expect(screen.getByPlaceholderText('1405-07-10')).toBeInTheDocument();
    expect(screen.queryByLabelText(t('web.campaign_name'))).toBeNull();
    expect(window.scrollY).toBe(before);
    // The draft survives the switch.
    section(t('web.campaign_section_identity'));
    expect(screen.getByLabelText(t('web.campaign_name'))).toHaveValue('جشنواره');
    // The save bar is under every tab.
    expect(screen.getByRole('button', { name: 'ذخیرهٔ پیش‌نویس' })).toBeInTheDocument();
  });

  it('brings a refused save to the section its problem is in, marked', async () => {
    stubApi([...pickers, listWithPresentation]);
    renderPage(<CampaignNewPage denied={false} mayManage may={ALL} />);
    fireEvent.change(await screen.findByLabelText(t('web.campaign_name')), {
      target: { value: 'جشنواره' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیرهٔ پیش‌نویس' }));
    // No dates yet: the window is the problem.
    await waitFor(() =>
      expect(
        screen.getByRole('tab', { name: new RegExp(t('web.campaign_window')) }),
      ).toHaveAttribute('aria-selected', 'true'),
    );
    expect(screen.getByTestId('tab-dot-window')).toHaveClass('danger');
  });
});

describe('a campaign’s commands, in the page head', () => {
  it('draws pause beside the head with its explanation, and nothing for a viewer', async () => {
    stubApi([{ url: `/campaigns/${CAMPAIGN_ID}`, body: detail({ state: 'ACTIVE' }) }]);
    const { unmount } = renderPage(
      <CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage may={ALL} />,
    );
    const pause = await screen.findByRole('button', { name: 'توقف موقت' });
    expect(pause).toHaveAttribute('title', t('web.campaign_cancel_hint'));
    expect(screen.getByTestId('campaign-commands-hint')).toHaveTextContent(
      t('web.campaign_frozen_note'),
    );
    // No card of its own any more.
    expect(screen.queryByRole('heading', { name: 'مدیریت اجرا' })).toBeNull();
    unmount();
    stubApi([{ url: `/campaigns/${CAMPAIGN_ID}`, body: detail({ state: 'ACTIVE' }) }]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage={false} may={ALL} />);
    await screen.findByText('جشنواره پاییز');
    expect(screen.queryByRole('button', { name: 'توقف موقت' })).toBeNull();
    expect(screen.queryByTestId('campaign-commands-hint')).toBeNull();
  });
});

describe('roadmap C3/C4 on the campaign page', () => {
  const pickers = [
    {
      url: '/audience/options',
      body: { currency: 'IRT', resellerTiers: [], products: [], panels: [], tags: [] },
    },
    { url: '/products', body: { products: [], nextCursor: null } },
    { url: '/product-categories', body: { categories: [] } },
    listWithPresentation,
  ];

  it('offers no service-announcement purpose: a campaign’s announcement is promotional, and says so', async () => {
    const api = stubApi([...pickers, { url: '/campaigns', body: detail() }]);
    renderPage(<CampaignNewPage denied={false} mayManage may={ALL} />);
    await screen.findByLabelText(t('web.campaign_name'));
    const inputs = screen.getAllByRole('textbox');
    fireEvent.change(inputs[0] as HTMLElement, { target: { value: 'جشنواره' } });
    section(t('web.campaign_window'));
    fireEvent.change(screen.getByPlaceholderText('1405-07-10'), {
      target: { value: '1405-07-10' },
    });
    fireEvent.change(screen.getByPlaceholderText('1405-07-20'), {
      target: { value: '1405-07-20' },
    });
    const announcement = section(t('web.campaign_action_announcement'));
    fireEvent.click(within(announcement).getByLabelText(t('web.campaign_action_on')));
    expect(within(announcement).queryByRole('combobox')).toBeNull();
    expect(within(announcement).queryByText(t('web.bc_purpose_service'))).toBeNull();
    expect(
      within(announcement).getByText(t('web.campaign_purpose_promotional_hint')),
    ).toBeInTheDocument();
    fireEvent.change(within(announcement).getByLabelText(t('web.campaign_announcement_body')), {
      target: { value: 'سلام' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیرهٔ پیش‌نویس' }));
    await waitFor(() => expect(posts(api, '/campaigns')).toHaveLength(1));
    const body = posts(api, '/campaigns')[0]?.body as { actions: Record<string, unknown> };
    expect(body.actions['announcement']).toMatchObject({ purpose: 'MARKETING' });
  });

  it('sets the redeemers against who was told, and says it is not a cause', async () => {
    stubApi([
      {
        url: `/campaigns/${CAMPAIGN_ID}/results`,
        body: {
          ...results(),
          audienceAttribution: {
            audience: 130,
            told: 120,
            delivered: 97,
            skipped: 6,
            redeemersTold: 14,
            redeemersDelivered: 11,
            redeemersNotTold: 3,
          },
        },
      },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail({ state: 'ACTIVE' }) },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage={false} may={ALL} />);
    const card = (await screen.findByText('نتایج')).closest('section') as HTMLElement;
    await waitFor(() => expect(card.textContent).toContain(t('web.campaign_attr_title')));
    expect(card.textContent).toContain(`${t('web.campaign_attr_audience')} ۱۳۰`);
    expect(card.textContent).toContain(`${t('web.campaign_attr_told')} ۱۲۰`);
    // Review m1: the opted-out and blocked are counted apart, never as told.
    expect(card.textContent).toContain(`${t('web.campaign_attr_skipped')} ۶`);
    expect(card.textContent).toContain(`${t('web.campaign_attr_redeemers_delivered')} ۱۱`);
    expect(card.textContent).toContain(`${t('web.campaign_attr_redeemers_not_told')} ۳`);
    expect(card.textContent).toContain(t('web.campaign_attr_note'));
    expect(card.textContent).not.toMatch(/درآمد کمپین|نرخ تبدیل/);
  });

  it('draws no attribution where the server gives none (an older server omits it)', async () => {
    const older: Record<string, unknown> = { ...results() };
    delete older['audienceAttribution'];
    stubApi([
      { url: `/campaigns/${CAMPAIGN_ID}/results`, body: older },
      { url: `/campaigns/${CAMPAIGN_ID}`, body: detail({ state: 'ACTIVE' }) },
    ]);
    renderPage(<CampaignDetailPage id={CAMPAIGN_ID} denied={false} mayManage={false} may={ALL} />);
    const card = (await screen.findByText('نتایج')).closest('section') as HTMLElement;
    await waitFor(() => expect(card.textContent).toContain('مبلغ واریزشده'));
    expect(card.textContent).not.toContain(t('web.campaign_attr_title'));
  });
});
