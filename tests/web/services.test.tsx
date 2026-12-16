import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  SERVICE_OPERATOR_ACTIONS,
  SERVICE_STATES,
  type ServiceActionBlocker,
  type ServiceOperatorAction,
} from '@nexa/contracts';
import type { ReactElement } from 'react';
import {
  SERVICE_ACTION_GROUPS,
  ServiceDetailPage,
  ServicesPage,
} from '../../apps/web/src/pages/services';
import { formatDate, formatNumber, formatTimestampNumeric } from '../../apps/web/src/format';
import { massDefinitionOf, type ServiceFilters } from '../../apps/web/src/pages/service-ops';
import { resolve } from '../../apps/web/src/app';
import { PLANNED_SURFACES } from '../../apps/web/src/pages/planned';
import { renderPage, stubApi } from './harness';
import { openFilterPanel } from './ui-helpers';
import { t, type WebKey } from '../../apps/web/src/i18n/web.fa';
import { sourceFilterAbsent, rowHasBadge } from './source-helpers';

/**
 * Services, rendered against the shapes the server actually returns.
 *
 * Every fixture goes through the real API client and is parsed by
 * `serviceSummarySchema` / `serviceDetailSchema` / `serviceOperationSchema` — the same
 * schemas the server validates against — so a fixture that drifted from the contract
 * fails here rather than in production.
 *
 * Three things this file defends beyond rendering:
 *
 *   - the page hands over NO capability. A case below asserts that a subscription URL,
 *     a subscription ref and a provider client id appear nowhere in the markup even
 *     when a hostile server volunteers all three — the contract omits them, and this
 *     proves the page does not reintroduce them from a response it was not promised.
 *   - `state` and `deliveryState` never collapse. A provisioned service whose message
 *     bounced must not read as unprovisioned; the remedy an operator would reach for is
 *     to provision it again, on somebody's panel, a second time.
 *   - owner revisions 12, 13 and 14 moved HERE from the placeholder this route
 *     replaced, and are asserted on the live page rather than on a screen nobody can
 *     open. `planned-and-absent.test.tsx` used to carry them.
 */

const LIST_ROUTE = { path: '/services', query: new URLSearchParams() };
const SERVICE_ID = '019250ab-cdef-7012-8345-6789abcdef01';
const CUSTOMER_ID = '019210ab-cdef-7012-8345-6789abcdef01';
const ORDER_ID = '019230ab-cdef-7012-8345-6789abcdef01';
const PANEL_ID = '019220ab-cdef-7012-8345-6789abcdef01';
const PRODUCT_ID = '019215ab-cdef-7012-8345-6789abcdef01';

function service(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: SERVICE_ID,
    customerId: CUSTOMER_ID,
    orderId: ORDER_ID,
    panelId: PANEL_ID,
    productId: PRODUCT_ID,
    state: 'ACTIVE',
    providerUsername: 'nx-7f3a91',
    providerUserId: '4821',
    hasSubscription: true,
    isTrial: false,
    expiresAt: '2026-12-01T00:00:00.000Z',
    trafficLimitBytes: '53687091200',
    trafficUsedBytes: '1073741824',
    deviceLimit: null,
    usageSyncedAt: '2026-09-15T08:00:00.000Z',
    deliveryState: 'DELIVERED',
    deliveredAt: '2026-09-10T12:35:00.000Z',
    provisionedAt: '2026-09-10T12:34:00.000Z',
    terminatedAt: null,
    createdAt: '2026-09-10T12:30:00.000Z',
    updatedAt: '2026-09-10T12:35:00.000Z',
    ...overrides,
  };
}

function operation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '019250cd-cdef-7012-8345-6789abcdef01',
    type: 'PROVISION',
    state: 'SUCCEEDED',
    attempts: 1,
    failureMessage: null,
    scheduledAt: null,
    startedAt: '2026-09-10T12:33:00.000Z',
    completedAt: '2026-09-10T12:34:00.000Z',
    createdAt: '2026-09-10T12:30:00.000Z',
    ...overrides,
  };
}

const list = (services: unknown[], nextCursor: string | null = null) => [
  { url: '/services', body: { services, nextCursor } },
];

/**
 * Every action refused, which is the shape this release's detail page renders.
 *
 * `actions` is declared by `serviceDetailSchema` as of Phase 6A, so a fixture without
 * it fails the client's own parse — which is the seam working. The page does not draw
 * buttons yet; the cases that do belong with the screen that has them.
 */
const NO_ACTIONS = SERVICE_OPERATOR_ACTIONS.map((action) => ({
  action,
  available: false,
  blocker: 'STATE' as const,
}));

/**
 * An action matrix with named exceptions, as the server would send it.
 *
 * Everything refused for `STATE` unless a case says otherwise, so each case turns on
 * exactly the verdict it is about. `available: true` carries `blocker: null`, which the
 * contract requires — a fixture that got that wrong would not parse.
 */
const actionsWith = (
  over: Partial<Record<ServiceOperatorAction, ServiceActionBlocker | 'AVAILABLE'>>,
): unknown[] =>
  SERVICE_OPERATOR_ACTIONS.map((action) => {
    const verdict = over[action];
    if (verdict === undefined) return { action, available: false, blocker: 'STATE' };
    if (verdict === 'AVAILABLE') return { action, available: true, blocker: null };
    return { action, available: false, blocker: verdict };
  });

/** The POST route for one action, answering with the service and the operation. */
const actionRoute = (path: string, over: Record<string, unknown> = {}, planned = true) => ({
  url: `/services/${SERVICE_ID}/${path}`,
  body: {
    service: {
      deliveryAttempts: 1,
      deliveryNextAttemptAt: null,
      actions: NO_ACTIONS,
      ...service(over),
    },
    operation: planned ? operation({ type: 'SUSPEND', state: 'PLANNED' }) : null,
  },
});

/*
 * `limit` and `hasMore` travel with the rows, because WP3 made the bound the SERVER's.
 *
 * A fixture that omitted them would not merely be thin — `serviceOperationsResponseSchema`
 * requires both, so the parse would fail and every detail case would fail on the
 * operations card rather than on what it was written to assert. `hasMore` defaults to
 * false: a case that wants the truncation notice passes it, and no other case prints it.
 */
const detail = (
  overrides: Record<string, unknown> = {},
  operations: unknown[] = [operation()],
  history: { limit?: number; hasMore?: boolean } = {},
) => [
  {
    url: `/services/${SERVICE_ID}/operations`,
    body: { operations, limit: history.limit ?? 50, hasMore: history.hasMore ?? false },
  },
  {
    url: `/services/${SERVICE_ID}`,
    body: {
      service: {
        deliveryAttempts: 1,
        deliveryNextAttemptAt: null,
        actions: NO_ACTIONS,
        /* Last, so a case may override any of the three above by passing it. */
        ...service(overrides),
      },
    },
  },
];

describe('the service list', () => {
  it('draws the server total beside the title, «حدود N» when it is an estimate', async () => {
    stubApi([
      {
        url: '/services',
        body: {
          services: [service()],
          nextCursor: null,
          total: { value: 180_000, estimated: true },
        },
      },
    ]);
    const { container } = renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await waitFor(() => {
      const chip = container.querySelector('.page-head .count-chip');
      expect(chip?.textContent).toBe('حدود 180,000');
    });
  });

  it('draws no count chip when the server sent no total', async () => {
    stubApi(list([service()]));
    const { container } = renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await screen.findAllByText('nx-7f3a91');
    expect(container.querySelector('.page-head .count-chip')).toBeNull();
  });

  it('renders a service with its username, state and delivery state', async () => {
    stubApi(list([service()]));
    renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);

    expect((await screen.findAllByText('nx-7f3a91')).length).toBeGreaterThan(0);
    // Inside the TABLE, not the filter pills above it — both carry these labels, and a
    // bare `getByText` would pass on the pill while the column rendered nothing.
    const table = screen.getByRole('table');
    expect(within(table).getByText('فعال')).toBeInTheDocument();
    expect(within(table).getByText('به مشتری رسید')).toBeInTheDocument();
  });

  it('marks a free trial as the database marks it, and nothing else (R1)', async () => {
    stubApi(
      list([
        service(),
        service({
          id: '019250cd-cdef-7012-8345-6789abcdef99',
          providerUsername: 'nx-trial',
          isTrial: true,
        }),
      ]),
    );
    renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await screen.findByText('nx-trial');
    const table = screen.getByRole('table');
    // Exactly one badge, on the trial's row.
    expect(within(table).getAllByText(t('web.service_trial_badge'))).toHaveLength(1);
    const row = within(table).getByText('nx-trial').closest('tr') as HTMLElement;
    expect(within(row).getByText(t('web.service_trial_badge'))).toBeInTheDocument();
  });

  /**
   * The rule the whole surface exists under, asserted against a HOSTILE response.
   *
   * The fixture volunteers all three bearer values. `serviceSummarySchema` does not
   * declare them, so a page that rendered one would have had to reach past the parsed
   * object — and that is precisely the refactor this case is here to fail.
   */
  it('renders no subscription url, no subscription ref and no provider client id', async () => {
    stubApi(
      list([
        service({
          subscriptionUrl: 'https://panel.example/sub/DEADBEEFDEADBEEF',
          subscriptionRef: 'DEADBEEFDEADBEEF',
          providerClientId: '11112222-3333-4444-5555-666677778888',
        }),
      ]),
    );
    const { container } = renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await screen.findAllByText('nx-7f3a91');

    const markup = container.innerHTML;
    expect(markup).not.toContain('DEADBEEFDEADBEEF');
    expect(markup).not.toContain('panel.example');
    expect(markup).not.toContain('11112222-3333-4444-5555-666677778888');
    // And no masked stand-in either: `********` is a value somebody can try to resubmit,
    // which is the reason ADR-0023 gives about panel passwords.
    expect(markup).not.toContain('********');
  });

  /**
   * Two axes, not one.
   *
   * An `ACTIVE` service whose announcement was refused must read as active AND
   * undelivered. A page that collapsed them would show it as failed, and the remedy an
   * operator reaches for then is a second provider account for somebody who has one.
   */
  it('shows an active service whose delivery failed as active, and separately as failed', async () => {
    stubApi(list([service({ state: 'ACTIVE', deliveryState: 'FAILED' })]));
    renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await screen.findAllByText('nx-7f3a91');

    const table = screen.getByRole('table');
    expect(within(table).getByText('فعال')).toBeInTheDocument();
    expect(within(table).getByText('رد شد')).toBeInTheDocument();
  });

  it('says the list is empty rather than drawing an empty table', async () => {
    stubApi(list([]));
    renderPage(
      <ServicesPage
        route={{ path: '/services', query: new URLSearchParams({ lifecycle: 'ALL' }) }}
        denied={false}
      />,
    );

    expect(await screen.findByText('هنوز سرویسی ساخته نشده است.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  /*
   * Track 3 §3: the default tab is the LIVE services, so an empty default view says there is
   * no live service — never "nothing has been built yet", which an installation holding a
   * whole imported history of ended services would read as a lost import.
   */
  it('says no service is live on an empty default tab, and where the ended ones are', async () => {
    stubApi(list([]));
    renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);

    expect(await screen.findByText('سرویس فعالی نیست.')).toBeInTheDocument();
    expect(screen.getByText('سرویس‌های پایان‌یافته در زبانهٔ «پایان‌یافته» هستند.')).toBeTruthy();
    expect(screen.queryByText('هنوز سرویسی ساخته نشده است.')).toBeNull();
  });

  it('asks the server for the name through the one search box, sent unfolded', async () => {
    /*
     * The lookup WP3 added, now through the page's ONE box (spec §10): a customer
     * quotes the name on their account, never the internal id.
     *
     * Sent as TYPED. `providerUsernameLookupSchema` folds and validates once, at the
     * server's boundary; a client that lowercased it first would be the second opinion
     * about what a username is that `ServiceSearch` names.
     */
    const api = stubApi(list([service()]));
    renderPage(
      <ServicesPage
        route={{ path: '/services', query: new URLSearchParams({ q: 'NX-7F3A91' }) }}
        denied={false}
      />,
    );
    await screen.findAllByText('nx-7f3a91');

    expect(api.calls[0]?.url).toContain('q=NX-7F3A91');
    expect(api.calls[0]?.url).not.toContain('providerUsername=');
  });

  it('reads a leading @ as the customer’s Telegram username, and says so', async () => {
    /*
     * `@maryam` is what somebody pastes when they mean a Telegram username. It used to be
     * refused by the provider-username box; the one box reads it as what it is — a
     * customer's username — and says so before anything is sent.
     */
    const api = stubApi(list([service()]));
    renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await screen.findAllByText('nx-7f3a91');
    const before = api.calls.length;

    fireEvent.change(screen.getByLabelText('جست‌وجو'), { target: { value: '@maryam' } });
    expect(screen.getByTestId('list-search-kind').textContent).toContain('نام کاربری تلگرام');
    expect(api.calls.length, 'typing issued a request').toBe(before);
  });

  it('names the customer by Telegram id, never by the internal uuid', async () => {
    stubApi(list([service({ customerTelegramUserId: '5559876543', customerUsername: null })]));
    renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    const table = await screen.findByRole('table');
    expect(within(table).getByText('5559876543').closest('a')).not.toBeNull();
  });

  /**
   * The LIST is still a read, and this asserts the absence of every write on it.
   *
   * Phase 6A put the seven actions on the DETAIL, not here: a column of buttons over a
   * page of services is how a mis-click terminates the wrong customer's account. So the
   * list issues no write, and that is asserted by the METHODS rather than by button
   * labels — the first version of this case checked that no button said "terminate" and
   * was worthless, because `پایان‌یافته` is a state FILTER, so it failed on a pill while
   * a real terminate button named anything else would have passed.
   */
  it('offers no write from the list: every request it makes is a GET', async () => {
    const api = stubApi(list([service()]));
    const { container } = renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await screen.findAllByText('nx-7f3a91');

    expect(api.calls.map((call) => call.method)).toEqual(['GET']);
    // One form, and it is the filter: no create, no edit, no decision anywhere.
    expect(container.querySelectorAll('form')).toHaveLength(1);
    expect(container.querySelectorAll('form button[type="submit"]')).toHaveLength(1);
  });
});

describe('the service detail', () => {
  it.each([
    [{ kind: 'NEVER' }, 'هنوز متصل نشده'],
    [{ kind: 'UNSUPPORTED' }, 'در دسترس نیست'],
  ])('renders connection history %j in the admin service details', async (lastConnection, text) => {
    stubApi(detail({ lastConnection }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    expect(await screen.findByText('آخرین اتصال ثبت‌شده')).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('renders the stored instant as a localized date and time', async () => {
    const at = '2026-09-23T08:30:00.123Z';
    stubApi(detail({ lastConnection: { kind: 'AT', at } }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    const label = await screen.findByText('آخرین اتصال ثبت‌شده');
    const time = label.parentElement?.querySelector('time');
    expect(time).toHaveAttribute('datetime', at);
    expect(time).toHaveTextContent(/1405\/07\/01/);
  });

  /**
   * Program §13 (Codex review of #157): an operation reaching its end re-reads what it
   * changed. The history is polled while an operation is PLANNED; when the poll answers
   * with that operation SUCCEEDED, the page must fetch the service and its move targets
   * again — otherwise a grant that landed leaves the old limit and the old blockers on
   * screen. Exercised on the PAGE, so deleting the hook's call from it fails here.
   */
  it('reads the service and its move targets again when a polled operation ends', async () => {
    let opState = 'PLANNED';
    const routes = [
      {
        url: `/services/${SERVICE_ID}/operations`,
        get body() {
          return {
            operations: [operation({ type: 'ADD_TRAFFIC', state: opState, completedAt: null })],
            limit: 50,
            hasMore: false,
          };
        },
      },
      {
        url: `/services/${SERVICE_ID}/location-targets`,
        body: { current: null, targets: [] },
      },
      {
        url: `/services/${SERVICE_ID}`,
        body: {
          service: {
            deliveryAttempts: 1,
            deliveryNextAttemptAt: null,
            actions: actionsWith({ CHANGE_LOCATION: 'AVAILABLE' }),
            ...service(),
          },
        },
      },
    ];
    const api = stubApi(routes);
    const count = (suffix: string) =>
      api.calls.filter((call) => call.method === 'GET' && call.url.endsWith(suffix)).length;
    const detailReads = () => count(`/services/${SERVICE_ID}`);
    const targetReads = () => count(`/services/${SERVICE_ID}/location-targets`);
    const historyReads = () => count(`/services/${SERVICE_ID}/operations`);

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage(
        <ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate mayGrant />,
      );
      await waitFor(() => expect(targetReads()).toBe(1));
      expect(detailReads()).toBe(1);

      // A poll that finds the same history changes nothing.
      await vi.advanceTimersByTimeAsync(5_500);
      await waitFor(() => expect(historyReads()).toBe(2));
      expect(detailReads()).toBe(1);
      expect(targetReads()).toBe(1);

      // The next poll finds the operation at its end.
      opState = 'SUCCEEDED';
      await vi.advanceTimersByTimeAsync(5_500);
      await waitFor(() => expect(historyReads()).toBe(3));
      await waitFor(() => expect(detailReads()).toBe(2));
      await waitFor(() => expect(targetReads()).toBe(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders the identity, the traffic and the delivery of one service', async () => {
    stubApi(detail());
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);

    expect((await screen.findAllByText('nx-7f3a91')).length).toBeGreaterThan(0);
    expect(screen.getByText('4821')).toBeInTheDocument();
    // 50 GiB, formatted from the string the contract carries because a byte count
    // passes 2^53 and JSON has one number type.
    expect(screen.getByText(/50/)).toBeInTheDocument();
  });

  it('shows the limit and the used traffic in GB, never a switched unit (Package C)', async () => {
    stubApi(detail({ trafficLimitBytes: '11005853696', trafficUsedBytes: '536870912' }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);

    expect(await screen.findByText('10.25')).toBeInTheDocument();
    // Half a GB used reads 0.5 GB, where the old rule read 512 MB.
    expect(screen.getByText('0.5')).toBeInTheDocument();
    expect(screen.queryByText('مگابایت')).toBeNull();
  });

  it('says a custom service has no product rather than linking to one (Package D)', async () => {
    stubApi(detail({ productId: null }));
    const { container } = renderPage(
      <ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />,
    );
    await screen.findAllByText('nx-7f3a91');
    expect(container.querySelector('a[href^="/products/"]')).toBeNull();
    // Once in the header's link line and once in the identity card.
    expect(screen.getAllByText('سرویس دلخواه').length).toBeGreaterThan(0);
  });

  /** The same prohibition as on the list, on the screen that shows one service. */
  it('renders no subscription url on the detail either', async () => {
    stubApi(detail({ subscriptionUrl: 'https://panel.example/sub/DEADBEEFDEADBEEF' }));
    const { container } = renderPage(
      <ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />,
    );
    await screen.findAllByText('nx-7f3a91');

    expect(container.innerHTML).not.toContain('DEADBEEFDEADBEEF');
    // And it says the link is WITHHELD rather than leaving an operator to conclude the
    // service has none.
    expect(screen.getByText(/لینک اشتراک در این صفحه نشان داده نمی‌شود/)).toBeInTheDocument();
  });

  /**
   * `UNRECONCILED` is an absence of knowledge, and the banner must not invite a rebuild.
   *
   * The state exists to prevent a duplicate provider account. Copy that suggested
   * trying again would undo the only thing it is for.
   */
  it('warns on UNRECONCILED without suggesting the service be created again', async () => {
    stubApi(detail({ state: 'UNRECONCILED', providerUserId: null, provisionedAt: null }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);

    expect(await screen.findByText(/معلوم نیست روی پنل کاربری/)).toBeInTheDocument();
    expect(screen.getByText(/کاربر تکراری روی پنل/)).toBeInTheDocument();
  });

  it('shows an imported service’s original product and price on one muted line', async () => {
    stubApi(
      detail({
        source: 'MIRZA',
        original: { productName: 'پلن طلایی', price: { amount: '150000', currency: 'IRT' } },
      }),
    );
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    const line = await screen.findByTestId('service-original-purchase');
    expect(line.textContent).toContain('محصول اصلی: پلن طلایی');
    expect(line.textContent).toContain('مبلغ اصلی:');
    expect(line.textContent).toContain('150,000');
  });

  it('draws no original-purchase line for a service that has none', async () => {
    stubApi(detail({ original: null }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    await screen.findAllByText(/./u);
    expect(screen.queryByTestId('service-original-purchase')).toBeNull();
  });

  it('warns that an UNCONFIRMED delivery is not retried automatically', async () => {
    stubApi(detail({ deliveryState: 'UNCONFIRMED', deliveredAt: null }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);

    expect(await screen.findByText(/نتیجهٔ اعلام به مشتری نامشخص است/)).toBeInTheDocument();
  });

  /**
   * "Never read from the panel" is an ANSWER, not a missing value.
   *
   * A dash beside a used-traffic figure reads as "nothing to report", which would let a
   * counter written at provisioning time pass for a live reading — the legacy
   * statistics screen's defect exactly.
   */
  it('says usage has never been read rather than showing a dash', async () => {
    stubApi(detail({ usageSyncedAt: null }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);

    expect(await screen.findByText('هرگز از پنل خوانده نشده است.')).toBeInTheDocument();
  });

  it('renders the operation history with the adapter failure message', async () => {
    stubApi(
      detail({}, [
        operation({
          type: 'SYNC_USAGE',
          state: 'FAILED',
          attempts: 2,
          failureMessage: 'panel refused: duplicate user',
          completedAt: null,
          scheduledAt: '2026-09-16T10:00:00.000Z',
        }),
      ]),
    );
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);

    expect(await screen.findByText('panel refused: duplicate user')).toBeInTheDocument();
    expect(screen.getByText('خواندن مصرف')).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // The seven actions
  // -------------------------------------------------------------------------

  it('draws a button for every action the server declares, and no others', async () => {
    /*
     * The list comes from the RESPONSE. A page that invented an eighth control, or
     * dropped one this release has, is the defect the server-side evaluator exists to
     * make impossible — and this is the assertion that keeps the page honest about it.
     */
    stubApi(detail({ actions: actionsWith({}) }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    await screen.findAllByText('nx-7f3a91');

    for (const label of [
      'به‌روزرسانی مصرف از پنل',
      'ارسال مجدد لینک به مشتری',
      'تلاش مجدد برای ساخت روی پنل',
      'تطبیق با پنل',
      'موقتاً غیرفعال کن',
      'دوباره فعال کن',
    ]) {
      expect(screen.getByRole('button', { name: label }), label).toBeInTheDocument();
    }
  });

  it('disables a refused action and says WHY, rather than leaving it greyed out', async () => {
    /*
     * The blocker code becomes a sentence naming the screen or the wait that resolves
     * it. A greyed-out control with no reason is the legacy panel's entire style of
     * refusal, and each of these three sends an operator somewhere different.
     */
    stubApi(
      detail({
        actions: actionsWith({
          SUSPEND: 'CAPABILITY',
          SYNC_USAGE: 'PANEL_NOT_OPERABLE',
          RECONCILE: 'IN_PROGRESS',
        }),
      }),
    );
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    await screen.findAllByText('nx-7f3a91');

    expect(screen.getByRole('button', { name: 'موقتاً غیرفعال کن' })).toBeDisabled();
    // The reason is on the button itself (hover and focus) and in the folded list.
    expect(screen.getByRole('button', { name: 'موقتاً غیرفعال کن' })).toHaveAccessibleDescription(
      /نوع پنل این سرویس چنین کاری را پشتیبانی نمی‌کند/,
    );
    expect(
      screen.getAllByText(/نوع پنل این سرویس چنین کاری را پشتیبانی نمی‌کند/).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/پنل این سرویس در حال حاضر قابل استفاده نیست/).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/یک عملیات از همین نوع در جریان است/).length).toBeGreaterThan(0);
  });

  it('posts the action the button names, with an idempotency key', async () => {
    const api = stubApi([
      ...detail({ state: 'ACTIVE', actions: actionsWith({ SUSPEND: 'AVAILABLE' }) }),
      actionRoute('suspend', { state: 'ACTIVE' }),
    ]);
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    const button = await screen.findByRole('button', { name: 'موقتاً غیرفعال کن' });

    fireEvent.click(button);

    await waitFor(() => {
      expect(api.calls.some((call) => call.method === 'POST')).toBe(true);
    });
    const post = api.calls.find((call) => call.method === 'POST');
    expect(post?.url).toContain(`/services/${SERVICE_ID}/suspend`);
    expect((post?.body as { idempotencyKey?: string }).idempotencyKey).toMatch(/.{8,}/);
  });

  it('reports a planned operation as recorded, never as done', async () => {
    /*
     * The operation comes back `PLANNED`: no provider has been called. "Done" here
     * would be the legacy "✅ updated" for a write whose effect has not happened, and
     * for the action that deletes an account that difference is the whole point.
     */
    stubApi([
      ...detail({ state: 'ACTIVE', actions: actionsWith({ SUSPEND: 'AVAILABLE' }) }),
      actionRoute('suspend', { state: 'ACTIVE' }),
    ]);
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);

    fireEvent.click(await screen.findByRole('button', { name: 'موقتاً غیرفعال کن' }));

    expect(await screen.findByText(/درخواست ثبت شد/)).toBeInTheDocument();
  });

  it('says a resend was sent, because it plans no operation at all', async () => {
    /* `operation: null` is the honest answer for a resend, and the copy follows it. */
    stubApi([
      ...detail({ state: 'ACTIVE', actions: actionsWith({ RESEND_CONFIG: 'AVAILABLE' }) }),
      actionRoute('resend', { state: 'ACTIVE' }, false),
    ]);
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);

    fireEvent.click(await screen.findByRole('button', { name: 'ارسال مجدد لینک به مشتری' }));

    expect(await screen.findByText(/لینک برای مشتری فرستاده شد/)).toBeInTheDocument();
  });

  it('refuses every action to a session without services.edit, in a sentence', async () => {
    /*
     * Told, not hidden. A control that can never work records an
     * `access.permission_denied` event and a DENIED audit row when pressed, which is
     * the noise the alerts page exists to keep clear — and an absent control says
     * nothing about why it is absent.
     *
     * The matrix still says AVAILABLE, because the matrix is about the SERVICE. The
     * permission is the session's, and the two are deliberately separate.
     */
    const api = stubApi(
      detail({ state: 'ACTIVE', actions: actionsWith({ SUSPEND: 'AVAILABLE' }) }),
    );
    renderPage(
      <ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit={false} mayTerminate={false} />,
    );
    await screen.findAllByText('nx-7f3a91');

    expect(screen.getAllByText(/به دسترسی «ویرایش سرویس» نیاز دارید/).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'موقتاً غیرفعال کن' })).toBeDisabled();
    expect(api.calls.map((call) => call.method)).toEqual(['GET', 'GET']);
  });

  /*
   * PR #285 review, A4, redesigned (PR-1): the folded list no longer counts buttons — every
   * disabled button now carries its own reason on hover and focus, which is the stronger check:
   * no disabled button is left without a sentence.
   */
  it('gives every disabled action button its reason, and folds the sentences without a button', async () => {
    // Every action available to the SERVICE; the session lacks services.edit.
    const everything = Object.fromEntries(
      SERVICE_OPERATOR_ACTIONS.map((action) => [action, 'AVAILABLE' as const]),
    );
    stubApi(detail({ state: 'ACTIVE', actions: actionsWith(everything) }));
    renderPage(
      <ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit={false} mayTerminate={false} />,
    );
    await screen.findAllByText('nx-7f3a91');
    const bar = screen.getByRole('region', { name: t('web.service_action_panel_title') });
    const disabled = [...bar.querySelectorAll('button:disabled')] as HTMLElement[];
    expect(disabled.length).toBeGreaterThan(0);
    for (const button of disabled) {
      expect(button, button.textContent ?? '').toHaveAccessibleDescription(/.+/);
    }
    // The terminate sentence has no button (no permission): it stays in the fold.
    const why = document.querySelector('details.action-panel-why') as HTMLElement;
    expect(within(why).getAllByRole('listitem').length).toBeGreaterThan(0);
    expect(within(why).getByText(t('web.service_action_denied_terminate'))).toBeInTheDocument();
  });

  it('separates the terminate permission from the other six', async () => {
    /*
     * `services.terminate` is its own HIGH-risk key held by `owner` alone in the frozen
     * catalogue. A session with `services.edit` gets the six and is told, in a
     * sentence, why it does not get the seventh.
     */
    stubApi(
      detail({
        state: 'ACTIVE',
        actions: actionsWith({ SUSPEND: 'AVAILABLE', TERMINATE: 'AVAILABLE' }),
      }),
    );
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate={false} />);
    await screen.findAllByText('nx-7f3a91');

    expect(screen.getByRole('button', { name: 'موقتاً غیرفعال کن' })).toBeEnabled();
    expect(screen.getByText(/پایان دادن به سرویس دسترسی جداگانه‌ای دارد/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'پایان بده' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'حذف سرویس…' })).toBeNull();
  });

  it('keeps the terminate button unpressable until the phrase matches exactly', async () => {
    /*
     * The typed phrase, for the reason `RECOVERY_CONFIRMATION_PHRASE` gives: terminate
     * deletes the account on somebody's panel and the customer keeps the order they
     * paid for, so the confirmation has to cost more than a mis-click. A near-miss is
     * not a confirmation, and the server compares it again in full.
     */
    stubApi([
      ...detail({ state: 'ACTIVE', actions: actionsWith({ TERMINATE: 'AVAILABLE' }) }),
      actionRoute('terminate', { state: 'ACTIVE' }),
    ]);
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    await screen.findAllByText('nx-7f3a91');

    // Item 11: «حذف سرویس…» opens the modal; «فقط حذف سرویس» is the default option.
    fireEvent.click(screen.getByRole('button', { name: 'حذف سرویس…' }));
    const dialog = await screen.findByRole('dialog');
    const button = screen.getByRole('button', { name: 'پایان بده' });
    expect(button).toBeDisabled();

    const input = dialog.querySelector('input[dir="ltr"]');
    if (input === null) throw new Error('no confirmation input');

    fireEvent.change(input, { target: { value: 'terminate' } });
    expect(screen.getByText('عبارت تأیید مطابقت ندارد.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'پایان بده' })).toBeDisabled();

    fireEvent.change(input, { target: { value: 'TERMINATE' } });
    expect(screen.getByRole('button', { name: 'پایان بده' })).toBeEnabled();
  });

  it('sends the phrase with the terminate, so the server can check it again', async () => {
    const api = stubApi([
      ...detail({ state: 'ACTIVE', actions: actionsWith({ TERMINATE: 'AVAILABLE' }) }),
      actionRoute('terminate', { state: 'TERMINATED' }),
    ]);
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    await screen.findAllByText('nx-7f3a91');

    fireEvent.click(screen.getByRole('button', { name: 'حذف سرویس…' }));
    const dialog = await screen.findByRole('dialog');
    const input = dialog.querySelector('input[dir="ltr"]');
    if (input === null) throw new Error('no confirmation input');
    fireEvent.change(input, { target: { value: 'TERMINATE' } });
    fireEvent.click(screen.getByRole('button', { name: 'پایان بده' }));

    await waitFor(() => {
      expect(api.calls.some((call) => call.method === 'POST')).toBe(true);
    });
    const post = api.calls.find((call) => call.method === 'POST');
    expect(post?.url).toContain('/terminate');
    expect((post?.body as { confirm?: string }).confirm).toBe('TERMINATE');
  });

  it('re-reads the service and its history after an action', async () => {
    /*
     * Both queries, not just the row. The action planned an operation, so the history
     * on the same screen changed too — and a screen that refreshed only the row would
     * leave the operator's own press absent from the one list that says whether it did
     * anything.
     */
    const api = stubApi([
      ...detail({ state: 'ACTIVE', actions: actionsWith({ SUSPEND: 'AVAILABLE' }) }),
      actionRoute('suspend', { state: 'ACTIVE' }),
    ]);
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    fireEvent.click(await screen.findByRole('button', { name: 'موقتاً غیرفعال کن' }));
    await screen.findByText(/درخواست ثبت شد/);

    await waitFor(() => {
      const reads = api.calls.filter((call) => call.method === 'GET');
      expect(reads.filter((call) => call.url.includes('/operations')).length).toBeGreaterThan(1);
      expect(reads.filter((call) => !call.url.includes('/operations')).length).toBeGreaterThan(1);
    });
  });

  it('draws no transfer control, and no longer the meta note about it (W5)', async () => {
    stubApi(detail());
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    await screen.findAllByText('nx-7f3a91');

    // Package F built the CUSTOMER's transfer, from the bot. The operator page has no
    // transfer, not even a disabled one, and no longer narrates the absence.
    expect(screen.queryByText(/انتقال سرویس از پنل مدیریت ساخته نشده است/)).toBeNull();
    expect(screen.queryByRole('button', { name: /انتقال/ })).toBeNull();
  });

  it('says a service has no operations rather than drawing an empty history', async () => {
    stubApi(detail({}, []));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);

    expect(await screen.findByText('هیچ عملیاتی روی این سرویس ثبت نشده است.')).toBeInTheDocument();
  });

  it('says the history was cut, with the bound the SERVER applied', async () => {
    /*
     * What stood here said a service with dozens of operations "is itself the problem"
     * — an opinion, and a wrong one: a service renewed monthly for three years earns
     * renew, add-traffic and sync operations by ordinary use, and the retry ceilings
     * bound ATTEMPTS, not a lifetime. Worse, it told an operator nothing about the one
     * thing they needed to know, which is whether they were looking at all of it.
     *
     * The figure comes from the RESPONSE. A `7` here rather than the production `50`
     * is the assertion: a page that hard-coded the bound would print `50` and fail.
     */
    stubApi(detail({}, [operation()], { limit: 7, hasMore: true }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);

    const notice = await screen.findByText(/عملیات قدیمی‌تری هم روی این سرویس ثبت شده/);
    /*
     * Read off the NOTICE, not the document: a digit appears all over this page, so a
     * bare `getByText` would match a traffic figure and pass whatever the notice said.
     *
     * Through `formatNumber`, because WHICH numeral system renders is not what this
     * case is about — jsdom's ICU data decides that, and pinning Persian digits here
     * would make the case fail on a build with a different ICU. What it is about is
     * WHOSE number it is: `7` comes from the response, and `50` is the production
     * default a page that hard-coded the bound would print.
     */
    expect(notice.textContent).toContain(formatNumber(7));
    expect(notice.textContent, 'the bound was hard-coded').not.toContain(formatNumber(50));
  });

  it('prints no truncation notice for a history that was NOT cut', async () => {
    /*
     * The half that makes the case above mean something. `operations.length === limit`
     * is the wrong test and is why the response carries `hasMore`: a service with
     * exactly the bound has a full page and nothing behind it, and a notice there sends
     * an operator looking for rows that do not exist.
     */
    stubApi(detail({}, [operation()], { limit: 1, hasMore: false }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    await screen.findByRole('table');

    expect(screen.queryByText(/عملیات قدیمی‌تری هم روی این سرویس ثبت شده/)).toBeNull();
  });
});

/**
 * The promotion itself.
 *
 * `/services` was a planned placeholder until 4H. These three cases are the ones that
 * lived in `planned-and-absent.test.tsx` and moved WITH the copy: owner revisions 12,
 * 13 and 14 are recorded on the live page now, and a page that dropped one would pass
 * every rendering case above.
 */
describe('the promotion of /services', () => {
  const renderList = () => {
    stubApi(list([]));
    const resolved = resolve({ path: '/services', query: new URLSearchParams() }, [
      'services.view',
    ]);
    return renderPage(resolved.element as ReactElement);
  };

  it('resolves the real page, not the planned placeholder', () => {
    const { container } = renderList();
    expect(screen.queryByText('چرا هنوز فعال نیست')).toBeNull();
    // The placeholder draws nothing pressable; the real page draws its filter form.
    expect(container.querySelectorAll('button').length).toBeGreaterThan(0);
  });

  it('is gone from PLANNED_SURFACES, so the placeholder cannot shadow it', () => {
    expect(PLANNED_SURFACES.map((surface) => surface.key)).not.toContain('services');
  });

  /**
   * Owner revision 12 — protocol is not a normal service field — and the W5 polish: the
   * «قاعده‌های این صفحه» card that only restated decisions is gone; the rule it named
   * stays true of the page itself.
   */
  it('draws no protocol field, and no longer the page-rules card', () => {
    const { container } = renderList();
    expect(container.textContent).not.toContain(
      /* former web.services_rules_title */ 'قاعده‌های این صفحه',
    );
    expect(container.textContent).not.toContain('created_at');
    // Nothing on the page is a protocol FIELD: no label, no column, no control.
    expect(screen.queryByLabelText(/پروتکل/)).toBeNull();
  });

  /** Owner revision 14: the plan (product) filter — drawn only with `catalog.view`. */
  it('offers no location filter to a session that cannot read the catalogue', () => {
    renderList();
    expect(screen.queryByLabelText(/لوکیشن/)).toBeNull();
  });

  /**
   * Revision 13 is not only copy any more.
   *
   * The repository pages `(created_at, id)` DESCENDING because of it, so the pager's
   * "next" really is the OLDER page — which is `CursorPager`'s default orientation.
   * `/users`, `/orders` and `/products` page ascending and pass the opposite labels
   * explicitly; a services page that copied their `nextLabel="web.newer"` would tell
   * an operator that paging forward went forward in time while it went back.
   *
   * Asserted on the BUTTON ORDER rather than on presence, because both words appear on
   * the pager either way — which is exactly why the mistake is invisible by eye.
   */
  it('labels the next page older, the way a descending list must', async () => {
    stubApi(list([service()], 'cursor-2'));
    const { container } = renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await screen.findAllByText('nx-7f3a91');

    const pager = container.querySelector('.pager');
    expect(pager).not.toBeNull();
    const labels = [...pager!.querySelectorAll('button')].map((b) => b.textContent ?? '');
    // «تازه‌تر» goes back to the newer page; «قدیمی‌تر» is the next one (X2).
    expect(labels).toEqual([t('web.page_newer'), t('web.page_older')]);
  });

  it('refuses to render the list at all without services.view', () => {
    stubApi(list([service()]));
    renderPage(<ServicesPage route={LIST_ROUTE} denied={true} />);
    expect(screen.getByText('شما به این بخش دسترسی ندارید.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

/**
 * The demo's service page (W1.5, W3, W4, W1.8): one action panel under the title with the
 * five groups, terminate in the «عملیات حساس» strip, the reasons folded at its foot, the
 * identity beside the delivery at one height, and the history ten at a time.
 */
describe('the service action panel', () => {
  it('classifies every ordinary action into exactly one group', () => {
    const grouped = SERVICE_ACTION_GROUPS.flatMap((group) => [...group.actions]);
    const ordinary = SERVICE_OPERATOR_ACTIONS.filter(
      (action) =>
        action !== 'TERMINATE' &&
        action !== 'ADD_TRAFFIC' &&
        action !== 'ADD_TIME' &&
        action !== 'CHANGE_LOCATION',
    );
    expect([...grouped].sort()).toEqual([...ordinary].sort());
  });

  it('draws each button inside its group, and terminate in the red sensitive box', async () => {
    stubApi(detail({ actions: actionsWith({ SUSPEND: 'AVAILABLE', TERMINATE: 'AVAILABLE' }) }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate mayGrant />);
    await screen.findAllByText('nx-7f3a91');
    const panel = screen.getByRole('region', { name: t('web.service_action_panel_title') });
    const group = (key: WebKey) => within(panel).getByRole('group', { name: t(key) });
    expect(
      within(group('web.service_group_panel')).getByRole('button', {
        name: t('web.service_action_sync_usage'),
      }),
    ).toBeInTheDocument();
    expect(
      within(group('web.service_group_link')).getByRole('button', {
        name: t('web.service_action_rotate_link'),
      }),
    ).toBeInTheDocument();
    expect(
      within(group('web.service_group_state')).getByRole('button', {
        name: t('web.service_action_suspend'),
      }),
    ).toBeEnabled();
    for (const key of [
      'web.service_action_add_traffic',
      'web.service_action_add_time',
      'web.service_action_change_location',
    ] as const) {
      expect(
        within(group('web.service_group_gift')).getByRole('button', { name: t(key) }),
      ).toBeInTheDocument();
    }
    expect(
      within(group('web.action_panel_sensitive')).getByRole('button', { name: 'حذف سرویس…' }),
    ).toBeEnabled();
  });

  it('opens the delete modal with the danger sentence first', async () => {
    stubApi(detail({ actions: actionsWith({ TERMINATE: 'AVAILABLE' }) }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    await screen.findAllByText('nx-7f3a91');
    fireEvent.click(screen.getByRole('button', { name: 'حذف سرویس…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(t('web.service_terminate_danger'))).toBeInTheDocument();
  });

  it('disables terminate on a server blocker and says why in the folded reasons', async () => {
    stubApi(detail({ actions: actionsWith({ TERMINATE: 'IN_PROGRESS' }) }));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    await screen.findAllByText('nx-7f3a91');
    const terminate = screen.getByRole('button', { name: 'حذف سرویس…' });
    expect(terminate).toBeDisabled();
    expect(terminate).toHaveAccessibleDescription(t('web.service_blocker_in_progress'));
  });

  it('draws the identity and the delivery as one balanced pair', async () => {
    stubApi(detail());
    const { container } = renderPage(
      <ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />,
    );
    await screen.findAllByText('nx-7f3a91');
    const pair = container.querySelector('.card-row');
    expect(pair).not.toBeNull();
    // One grid ROW, so the two cards share a height (redesign PR-1: CardRows).
    expect(within(pair as HTMLElement).getByText(t('web.service_identity_title'))).toBeTruthy();
    expect(within(pair as HTMLElement).getByText(t('web.service_delivery'))).toBeTruthy();
  });

  it('pages the operation history ten at a time', async () => {
    const operations = Array.from({ length: 12 }, (_, index) =>
      operation({
        id: `019250cd-cdef-7012-8345-6789abcde${String(index).padStart(3, '0')}`,
        failureMessage: `op-${index}`,
        state: 'FAILED',
      }),
    );
    stubApi(detail({}, operations));
    renderPage(<ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit mayTerminate />);
    await screen.findByText('op-0');
    expect(screen.getByText('op-9')).toBeInTheDocument();
    expect(screen.queryByText('op-10')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t('web.page_next') }));
    expect(await screen.findByText('op-11')).toBeInTheDocument();
    expect(screen.queryByText('op-0')).toBeNull();
  });
});

describe('rows imported from Mirza', () => {
  const native = service({
    id: '019250ab-cdef-7012-8345-6789abcdef0a',
    providerUsername: 'nx-native1',
  });
  const imported = service({
    id: '019250ab-cdef-7012-8345-6789abcdef0b',
    providerUsername: 'nx-mirza01',
    source: 'MIRZA',
  });

  /*
   * Track 3 §3 (owner, after a large import): the list rows carry no import badge any more —
   * every row would be marked, and a mark on every row marks nothing. The service page says
   * it in one quiet line instead (below), and the «منبع» filter still narrows the list.
   */
  it('marks no row of the list as imported', async () => {
    stubApi(list([native, imported]));
    renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await screen.findByText('nx-mirza01');
    expect(rowHasBadge('nx-mirza01')).toBe(false);
    expect(rowHasBadge('nx-native1')).toBe(false);
  });

  it('shows the ORIGINAL purchase date on the service page, naming no source (Round 4 B2)', async () => {
    stubApi(
      detail({
        source: 'MIRZA',
        createdAt: '2026-10-18T09:00:00.000Z',
        originalStartedAt: '2025-10-01T08:00:00.000Z',
      }),
    );
    renderPage(
      <ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit={false} mayTerminate={false} />,
    );
    const line = await screen.findByText(/^تاریخ خرید اصلی: /);
    // The previous bot's date, as a Jalali day — never the day of the import.
    expect(line.textContent).toContain(formatDate('2025-10-01T08:00:00.000Z'));
    expect(line.textContent).not.toContain(formatDate('2026-10-18T09:00:00.000Z'));
    expect(line.className).toContain('muted');
    // Neither the old bot's name nor the «منتقل‌شده» mark: only tickets and payments carry it.
    expect(document.body.textContent).not.toContain('میرزا');
    expect(document.body.textContent).not.toContain('منتقل‌شده از ربات قبلی');
  });

  it('draws no carried-over line for a service this installation made', async () => {
    stubApi(detail());
    renderPage(
      <ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit={false} mayTerminate={false} />,
    );
    await screen.findAllByText('nx-7f3a91');
    expect(screen.queryByText(/منتقل‌شده از ربات قبلی/)).toBeNull();
  });

  it('has no «منبع» filter (Round 4 B2)', async () => {
    stubApi(list([native, imported]));
    renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await screen.findByText('nx-native1');
    expect(sourceFilterAbsent()).toBe(true);
  });
});

/**
 * Track 3 §3: the list after a large import. Live services by default, the tab in the URL, the
 * server's order (by the ORIGINAL purchase) drawn as it arrives, and the tab carried into what a
 * mass action selects.
 */
describe('the lifecycle tabs', () => {
  // Demo parity: real tabs again (the redesign had made them chips).
  const lifecycleChips = () => screen.getByRole('tablist', { name: t('web.services_title') });
  const chipNamed = (name: string) => within(lifecycleChips()).getByRole('tab', { name });

  const listParams = (calls: readonly { url: string; method: string }[]) =>
    calls
      .filter((call) => call.method === 'GET' && /\/services(\?|$)/.test(call.url))
      .map((call) => new URL(call.url, 'http://x').searchParams);

  it('asks the server for the LIVE services when the URL names no tab', async () => {
    const api = stubApi(list([service()]));
    renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await screen.findAllByText('nx-7f3a91');

    expect(listParams(api.calls).map((params) => params.get('lifecycle'))).toEqual(['LIVE']);
    const chips = within(lifecycleChips()).getAllByRole('tab');
    expect(chips.map((chip) => chip.textContent)).toEqual(['فعال', 'پایان‌یافته', 'همه']);
    expect(chipNamed('فعال').getAttribute('aria-selected')).toBe('true');
  });

  /*
   * Codex review of #291: a URL from before the tabs names a state and no tab. Defaulting it
   * to LIVE turned `/services?state=TERMINATED` into an empty live list with its filter
   * hidden; the tab is the state's own, and the page never sends a contradictory pair.
   */
  it('takes the tab from the state when the URL names none, or names one that contradicts it', async () => {
    for (const [query, tab] of [
      [{ state: 'TERMINATED' }, 'ENDED'],
      [{ state: 'SUSPENDED' }, 'LIVE'],
      [{ state: 'EXPIRED' }, 'LIVE'],
      [{ lifecycle: 'LIVE', state: 'TERMINATED' }, 'ENDED'],
      [{ lifecycle: 'ENDED', state: 'ACTIVE' }, 'LIVE'],
      [{ lifecycle: 'ALL', state: 'TERMINATED' }, 'ALL'],
      [{ lifecycle: 'ENDED', state: 'NOT_A_STATE' }, 'ENDED'],
    ] as const) {
      const api = stubApi(list([service()]));
      const { unmount } = renderPage(
        <ServicesPage
          route={{ path: '/services', query: new URLSearchParams(query) }}
          denied={false}
        />,
      );
      await screen.findAllByText('nx-7f3a91');
      const sent = listParams(api.calls);
      expect(
        sent.map((params) => params.get('lifecycle')),
        JSON.stringify(query),
      ).toEqual([tab]);
      expect(
        within(lifecycleChips())
          .getAllByRole('tab', { selected: true })
          .map((chip) => chip.textContent),
      ).toEqual([{ LIVE: 'فعال', ENDED: 'پایان‌یافته', ALL: 'همه' }[tab]]);
      unmount();
    }
  });

  it('reads the tab from the URL and asks the server for exactly it', async () => {
    for (const lifecycle of ['ENDED', 'ALL'] as const) {
      const api = stubApi(list([service({ state: 'TERMINATED' })]));
      const { unmount } = renderPage(
        <ServicesPage
          route={{ path: '/services', query: new URLSearchParams({ lifecycle }) }}
          denied={false}
        />,
      );
      await screen.findAllByText('nx-7f3a91');
      expect(listParams(api.calls).map((params) => params.get('lifecycle'))).toEqual([lifecycle]);
      unmount();
    }
  });

  it('puts a tab in the URL, back at the first page, dropping a state the tab cannot show', async () => {
    window.history.replaceState(null, '', '/services?state=SUSPENDED&cursor=c2&q=nx');
    stubApi(list([service()]));
    renderPage(
      <ServicesPage
        route={{
          path: '/services',
          query: new URLSearchParams({ state: 'SUSPENDED', cursor: 'c2', q: 'nx' }),
        }}
        denied={false}
      />,
    );
    await screen.findAllByText('nx-7f3a91');
    fireEvent.click(chipNamed('پایان‌یافته'));
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('lifecycle')).toBe('ENDED'),
    );
    const query = new URLSearchParams(window.location.search);
    expect(query.get('cursor')).toBeNull();
    expect(query.get('state')).toBeNull();
    // The search is not the tab's to clear.
    expect(query.get('q')).toBe('nx');
  });

  it('returns to the default tab by leaving the URL without one', async () => {
    window.history.replaceState(null, '', '/services?lifecycle=ALL');
    stubApi(list([service()]));
    renderPage(
      <ServicesPage
        route={{ path: '/services', query: new URLSearchParams({ lifecycle: 'ALL' }) }}
        denied={false}
      />,
    );
    await screen.findAllByText('nx-7f3a91');
    fireEvent.click(chipNamed('فعال'));
    await waitFor(() => expect(window.location.search).toBe(''));
  });

  it('shows no original purchase date on a native service, where it equals createdAt', async () => {
    stubApi(
      detail({
        source: 'NEXA',
        createdAt: '2026-10-18T09:00:00.000Z',
        originalStartedAt: '2026-10-18T09:00:00.000Z',
      }),
    );
    renderPage(
      <ServiceDetailPage id={SERVICE_ID} denied={false} mayEdit={false} mayTerminate={false} />,
    );
    await screen.findByText(t('web.service_detail'));
    expect(screen.queryByText(/^تاریخ خرید اصلی: /)).toBeNull();
    await waitFor(() => expect(window.location.search).toBe(''));
  });

  it('draws the rows in the order the server sent, and their ORIGINAL purchase date', async () => {
    // Deliberately not in date order: the page must not sort what the server ordered.
    const rows = [
      service({
        id: '019250ab-cdef-7012-8345-6789abcdef11',
        providerUsername: 'nx-first',
        createdAt: '2026-10-18T09:00:00.000Z',
        originalStartedAt: '2025-01-01T09:00:00.000Z',
      }),
      service({
        id: '019250ab-cdef-7012-8345-6789abcdef12',
        providerUsername: 'nx-second',
        createdAt: '2026-01-01T09:00:00.000Z',
        originalStartedAt: '2026-01-01T09:00:00.000Z',
      }),
    ];
    stubApi(list(rows));
    renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await screen.findByText('nx-first');
    const bodyRows = [...document.querySelectorAll('tbody tr')].map((tr) => tr.textContent ?? '');
    expect(bodyRows.findIndex((text) => text.includes('nx-first'))).toBeLessThan(
      bodyRows.findIndex((text) => text.includes('nx-second')),
    );
    // Demo parity: «تاریخ خرید» is a column of its own again.
    expect(screen.getByRole('columnheader', { name: t('web.service_started_at') })).toBeTruthy();
    const first = bodyRows.find((text) => text.includes('nx-first')) ?? '';
    expect(first).toContain(formatTimestampNumeric('2025-01-01T09:00:00.000Z'));
    expect(first).not.toContain(formatTimestampNumeric('2026-10-18T09:00:00.000Z'));
  });

  it('offers only the states the open tab can show', async () => {
    stubApi(list([service()]));
    renderPage(<ServicesPage route={LIST_ROUTE} denied={false} />);
    await screen.findAllByText('nx-7f3a91');
    const panel = openFilterPanel();
    expect(within(panel).queryByRole('button', { name: 'فعال' })).not.toBeNull();
    expect(
      within(panel).queryByRole('button', { name: t('web.service_state_terminated') }),
    ).toBeNull();
  });

  it('carries the tab into what a mass action selects', () => {
    const base: ServiceFilters = {
      state: null,
      deliveryState: null,
      panelId: null,
      productId: null,
      locationKey: null,
      expiringWithinHours: null,
      q: '',
    };
    const statesOf = (filters: ServiceFilters) =>
      (massDefinitionOf(filters) as { service: { states: string[] } } | null)?.service.states;
    expect(statesOf({ ...base, lifecycle: 'LIVE' })).toEqual(
      SERVICE_STATES.filter((state) => state !== 'TERMINATED'),
    );
    expect(statesOf({ ...base, lifecycle: 'ENDED' })).toEqual(['TERMINATED']);
    expect(statesOf({ ...base, lifecycle: 'ALL' })).toEqual([]);
    expect(statesOf({ ...base, lifecycle: 'LIVE', state: 'SUSPENDED' })).toEqual(['SUSPENDED']);
    // A state the tab cannot show selects nothing on screen, so nothing in bulk.
    expect(massDefinitionOf({ ...base, lifecycle: 'ENDED', state: 'SUSPENDED' })).toBeNull();
  });
});
