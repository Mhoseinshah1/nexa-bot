import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within, type RenderResult } from '@testing-library/react';
import { vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import {
  CAPABILITY_REGISTRY_ROWS,
  sessionResponseSchema,
  type SessionResponse,
} from '@nexa/contracts';
import { ToastProvider } from '../../apps/web/src/ui/kit';
import { DEFAULT_APPEARANCE, appearanceKey } from '../../apps/web/src/appearance/store';
import { NAV } from '../../apps/web/src/nav';
import { arrangeByTask, taskLabel } from '../../apps/web/src/task-nav-map';
import { t } from '../../apps/web/src/i18n/web.fa';

/**
 * The Web Admin test harness.
 *
 * It stubs `fetch` and NOTHING else. Every layer above it is the real one: the
 * real API client with the real zod parsing, the real query cache, the real
 * components. That matters because the risk this suite exists to cover is
 * production WIRING — a page that renders beautifully from a hand-made prop and
 * throws on the shape the server actually sends is the defect, and a test that
 * passes a prop directly cannot see it.
 */

export interface Route {
  /** Matched as a substring of the request URL. */
  readonly url: string;
  readonly body: unknown;
  readonly status?: number;
  /** When set, only a request of this method matches (one URL serving a GET and a POST). */
  readonly method?: string;
}

export interface Api {
  /** Every request the component made, in order. */
  readonly calls: { url: string; method: string; body: unknown }[];
}

export function stubApi(routes: readonly Route[]): Api {
  const calls: { url: string; method: string; body: unknown }[] = [];

  vi.stubGlobal(
    'fetch',
    vi.fn((input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({
        url,
        method,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      });

      // Longest match wins, so `/panels/abc` is not answered by the `/panels`
      // route that happens to be registered first.
      const matches = routes.filter(
        (route) =>
          url.includes(route.url) && (route.method === undefined || route.method === method),
      );
      const route = matches.sort((a, b) => b.url.length - a.url.length)[0];

      if (route === undefined) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                kind: 'not_found',
                code: 'test.unrouted',
                message: url,
                correlationId: 'test',
              },
            }),
            {
              status: 404,
              headers: { 'content-type': 'application/json' },
            },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify(route.body), {
          status: route.status ?? 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }),
  );

  return { calls };
}

/**
 * Renders inside the providers the real app mounts.
 *
 * `retry: false` because a test that retries a deliberate failure spends its
 * timeout proving the retry works rather than the thing under test.
 */
export function renderPage(element: ReactElement, session?: SessionResponse): RenderResult {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  if (session !== undefined) client.setQueryData(['session'], session);
  const wrap = (node: ReactNode) => (
    <QueryClientProvider client={client}>
      <ToastProvider>{node}</ToastProvider>
    </QueryClientProvider>
  );
  const result = render(wrap(element));
  return {
    ...result,
    // Re-wraps. Testing Library's own `rerender` replaces the WHOLE tree, so
    // calling it with a bare page drops the providers and the component throws
    // "No QueryClient set" — which looks like a defect in the page. Re-rendering
    // the same instance with new props is how a test reaches the state SPA
    // navigation produces, so it has to work.
    rerender: (node: ReactNode) => result.rerender(wrap(node)),
  };
}

// ---------------------------------------------------------------------------
// Fixtures, shaped exactly as the server's schemas describe them
// ---------------------------------------------------------------------------

export function appearanceReviewSessionFixture(): SessionResponse {
  return sessionResponseSchema.parse({
    admin: {
      id: 'admin-a',
      username: 'admin',
      displayName: 'مدیر',
      status: 'ACTIVE',
      telegramUserId: null,
      roleKeys: [],
      createdAt: '2026-01-01T00:00:00Z',
      lastLoginAt: null,
    },
    permissions: ['settings.view', 'settings.edit'],
    expiresAt: '2026-12-10T00:00:00Z',
    appearanceReviewSession: 'a'.repeat(64),
  });
}

/**
 * One customer, exactly as `customerSummarySchema` describes it.
 *
 * Parsed by that schema on the way through the real API client, so a fixture
 * that drifts from the contract fails here rather than in production. Nothing
 * here is a wallet balance, an order count or a service — the contract has no
 * such field, and a fixture that invented one would not parse.
 */
export function customer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '019210ab-cdef-7012-8345-6789abcdef01',
    telegramUserId: '5551234567',
    username: 'ali_tehran',
    firstName: 'علی',
    lastName: 'محمدی',
    languageCode: 'fa',
    status: 'ACTIVE',
    firstSeenAt: '2026-02-01T08:00:00.000Z',
    lastSeenAt: '2026-09-10T12:30:00.000Z',
    blockedAt: null,
    blockedReason: null,
    blockedReasonShown: false,
    marketingOptOutAt: null,
    ...overrides,
  };
}

/**
 * One product, in the shape `productSummarySchema` declares.
 *
 * Parsed by that schema on the way through the real API client, so a fixture that
 * drifts from the contract fails here rather than in production. The defaults describe
 * a SELLABLE product — active, listed, priced, panel-bound — and each case spoils
 * exactly one of those, which is what makes the catalogue-gap assertions readable.
 */
export function product(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '019220ab-cdef-7012-8345-6789abcdef01',
    title: 'پلن یک‌ماهه',
    description: null,
    status: 'ACTIVE',
    audience: 'EVERYONE',
    sortOrder: 10,
    panelId: '01a05e35-c9ad-7e93-bef3-1ed9b55292c8',
    /*
     * A real category id by default, because the DEFAULT fixture is a sellable product
     * and an uncategorised one is not — it is refused at checkout by
     * `PRODUCT_NOT_CATEGORISED`. A case that wants the unsellable shape overrides this
     * to null and says so.
     */
    categoryId: '01a05e35-c9ad-7e93-bef3-1ed9b55292ca',
    durationDays: 30,
    trafficBytes: '53687091200',
    deviceLimit: 2,
    priceAmount: '250000',
    priceCurrency: 'IRT',
    // The display data (customer UX completion §C): empty by default, which is what
    // every product written before the fields existed carries.
    displayLocations: [],
    displayFeatures: [],
    serviceLocationLabel: null,
    createdAt: '2026-02-01T08:00:00.000Z',
    updatedAt: '2026-09-10T12:30:00.000Z',
    ...overrides,
  };
}

/**
 * One category as the operator list returns it, in `productCategoryListingSchema`'s shape.
 *
 * Its id is the one `product()` is filed under by default, so a products page given this
 * listing resolves the default product's category — which the catalogue badge now needs,
 * because a product is only sellable when its category is ACTIVE and VISIBLE too.
 */
export function categoryListing(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '01a05e35-c9ad-7e93-bef3-1ed9b55292ca',
    name: 'عمومی',
    description: null,
    emoji: null,
    status: 'ACTIVE',
    visibility: 'VISIBLE',
    sortOrder: 0,
    productCount: 1,
    createdAt: '2026-02-01T08:00:00.000Z',
    updatedAt: '2026-09-10T12:30:00.000Z',
    ...overrides,
  };
}

/** One order, in the shape `orderSummarySchema` declares. Every `line*` is a snapshot. */
export function order(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '019230ab-cdef-7012-8345-6789abcdef01',
    customerId: '019210ab-cdef-7012-8345-6789abcdef01',
    state: 'DRAFT',
    /*
     * A purchase from the catalogue. `CUSTOM_SERVICE` (Package D) is the one purpose whose
     * `productId` is null, and a case about it overrides both together.
     */
    purpose: 'NEW_SERVICE',
    productId: '019220ab-cdef-7012-8345-6789abcdef01',
    panelId: '01a05e35-c9ad-7e93-bef3-1ed9b55292c8',
    lineTitle: 'پلن یک‌ماهه',
    /*
     * The category SNAPSHOT, present by default and nullable together.
     *
     * A case covering an order that predates the columns — or a renewal, which is not
     * bought from a category at all — overrides all three to null, which is what the
     * screen must render as "not recorded" rather than filling from the live product.
     */
    lineCategoryId: '01a05e35-c9ad-7e93-bef3-1ed9b55292ca',
    lineCategoryName: 'عمومی',
    lineCategoryEmoji: null,
    lineDurationDays: 30,
    lineTrafficBytes: '53687091200',
    lineDeviceLimit: 2,
    lineUnitPriceAmount: '250000',
    lineQuantity: 1,
    subtotalAmount: '250000',
    discountAmount: '0',
    totalAmount: '250000',
    currency: 'IRT',
    expiresAt: '2026-09-10T13:30:00.000Z',
    confirmedAt: null,
    settledAt: null,
    createdAt: '2026-09-10T12:30:00.000Z',
    updatedAt: '2026-09-10T12:30:00.000Z',
    ...overrides,
  };
}

export function panel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '01a05e35-c9ad-7e93-bef3-1ed9b55292c8',
    name: 'Frankfurt A',
    providerType: 'marzban',
    providerName: 'Marzban',
    baseUrl: 'https://panel.example/api',
    status: 'ACTIVE',
    capabilities: ['HEALTH_CHECK'],
    credentials: {
      username: { configured: true, lastReplacedAt: '2026-01-01T00:00:00.000Z' },
      password: { configured: true, lastReplacedAt: '2026-01-01T00:00:00.000Z' },
      apiToken: { configured: false, lastReplacedAt: null },
    },
    /*
     * Null is the honest default: a panel is connectable and probeable before anybody
     * has said which inbound to sell from, and most of these cases are about that
     * panel. A case that needs one overrides it.
     */
    activation: null,
    health: {
      state: 'HEALTHY',
      checkedAt: '2026-09-06T08:00:00.000Z',
      latencyMs: 42,
      failure: null,
      status: 200,
      providerVersion: '0.8.4',
      lastHealthyAt: '2026-09-06T08:00:00.000Z',
      unusableStreak: 0,
      stale: false,
    },
    /*
     * Uncapped and empty, which is what a panel nobody has sized looks like.
     *
     * The four numbers are the server's, computed together — see
     * `panelCapacitySchema`. A case about capacity overrides the whole object
     * rather than one field, so a fixture can never describe a `used` that its
     * own `services` and `reservations` do not add up to.
     */
    capacity: {
      maxServices: null,
      services: 0,
      reservations: 0,
      used: 0,
      available: null,
    },
    /*
     * NOT sellable, which is what this fixture's own fields say.
     *
     * `activation: null` above means nobody has chosen which inbound this panel
     * sells from, and that is precisely the state the hotfix stops being sold: the
     * production panel behind order `01a0c54b` was ACTIVE, HEALTHY, had free
     * capacity and looked ready on every screen. A default of `sellable: true`
     * here would be a fixture asserting the opposite of its own activation, and
     * every case about selling would rest on it.
     *
     * A case that means to sell overrides the whole object, the same rule
     * `capacity` follows, so no fixture can describe a sellable panel whose
     * activation it left empty.
     */
    sellability: {
      sellable: false,
      reason: 'ACTIVATION_INCOMPLETE',
      activationComplete: false,
      missingActivationFields: ['proxyProtocols', 'inboundTags'],
      connectionValidated: false,
    },
    /*
     * Both modes and the derived generator: what a panel that nobody has configured a
     * username policy for looks like, and what migration 0088 gave every panel that
     * existed before the policy did.
     */
    usernamePolicy: {
      allowCustom: true,
      allowAutomatic: true,
      strategy: 'PREFIX_RANDOM',
      prefix: 'nx',
      template: null,
    },
    // Taking new business: a drain is a decision a case states.
    drain: { draining: false, since: null, reason: null },
    // In no balancing group: the explicit route (Phase C3).
    balancingGroup: null,
    filesOnlyDelivery: false,
    qrKind: 'SUB_LINK',
    singboxIntervalMinutes: 360,
    singboxNameMode: 'DEFAULT',
    singboxNameCustom: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/**
 * WP-A8: a provider's capability registry, every row in the server's order, with the
 * named rows supported. The shape `deriveCapabilityRegistry` produces.
 */
export function capabilityRegistry(
  supported: readonly string[] = [],
): { row: string; supported: boolean; gap: string | null }[] {
  return CAPABILITY_REGISTRY_ROWS.map((row) =>
    supported.includes(row)
      ? { row, supported: true, gap: null }
      : {
          row,
          supported: false,
          gap: 'NOT_SUPPORTED',
        },
  );
}

export function setting(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: 'ops.notifications.max_per_minute',
    value: 5,
    source: 'DEFAULT',
    version: null,
    updatedAt: null,
    updatedByAdminId: null,
    description: 'The ceiling on outbound operational notifications per minute.',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
    storedValueInvalid: false,
    ...overrides,
  };
}

export function event(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '01a05e35-c9ad-7e93-bef3-1ed9b55292c9',
    // A code a production path actually writes. `admin.roles_change` was an
    // invention — the audit ACTION is `admin.roles_change`, the operational
    // event CODE is `admin.roles_changed` — so every assertion built on it was
    // about a row nothing inserts.
    code: 'admin.roles_changed',
    severity: 'WARN',
    message: 'Roles changed.',
    context: null,
    occurrenceCount: 1,
    firstSeenAt: '2026-09-06T08:00:00.000Z',
    lastSeenAt: '2026-09-06T08:00:00.000Z',
    correlationId: 'c1',
    recoversCode: null,
    resolvedAt: null,
    resolvedByEventId: null,
    ...overrides,
  };
}

/**
 * The open group's header button for a nav group, or null when the group is not drawn.
 * Matched on the header's own label, so a counter beside it does not change the lookup.
 */
export function navGroupHeader(group: string): HTMLButtonElement | null {
  const label = t(group as never);
  return (
    [...document.querySelectorAll<HTMLButtonElement>('.nav-group-head')].find(
      (head) => head.querySelector('.lbl')?.textContent === label,
    ) ?? null
  );
}

/** The classic menu, chosen by this administrator before the test (R11: tasks is the default). */
export function classicMenu(adminId = '01a05e35-c9ad-7e93-bef3-1ed9b55292c8'): void {
  localStorage.setItem(
    appearanceKey(`${window.location.host}:${adminId}`),
    JSON.stringify({ ...DEFAULT_APPEARANCE, menu: 'classic' }),
  );
}

/**
 * A sidebar link by its accessible name, as an operator reaches it: the sidebar is a
 * single-open accordion, so a link in a CLOSED group is first revealed by clicking that
 * group's header — never by reaching past it.
 */
export function sidebarLink(name: string): HTMLElement {
  const nav = screen.getByRole('navigation', { name: t('web.nav_label') });
  const drawn = within(nav).queryByRole('link', { name });
  if (drawn !== null) return drawn;
  const entry = NAV.find((candidate) => t(candidate.label) === name);
  // The task-based menu (R11, the default): the group's pages open in a panel beside the nav.
  if (entry !== undefined && nav.querySelector('.tn-categories') !== null) {
    const group = arrangeByTask(NAV)
      .flatMap((band) => band.groups)
      .find((one) => one.entries.includes(entry));
    const title = group === undefined ? '' : t(group.title);
    const link = { name: new RegExp(`^${taskLabel(entry)}`, 'u') };
    const direct = within(nav).queryByRole('link', link);
    if (direct !== null) return direct;
    if (screen.queryByRole('region', { name: title }) === null)
      fireEvent.click(within(nav).getByRole('button', { name: new RegExp(`^${title}`, 'u') }));
    return within(screen.getByRole('region', { name: title })).getByRole('link', link);
  }
  const header = entry === undefined ? null : navGroupHeader(entry.group);
  if (header !== null && header.getAttribute('aria-expanded') === 'false') fireEvent.click(header);
  return within(nav).getByRole('link', { name });
}

/**
 * The first bytes of each restore source the recovery page tells apart (Phase 7): a NEXA
 * backup archive begins `NEXABAK1`, a Mirza converter package `NXPKG\0`. Synthetic — a
 * magic and three filler bytes, never a real archive.
 */
const ascii = (text: string): number[] => Array.from(text, (char) => char.charCodeAt(0));
export const NEXA_ARCHIVE_BYTES = new Uint8Array([...ascii('NEXABAK1'), 1, 2, 3]);
export const MIRZA_PACKAGE_BYTES = new Uint8Array([...ascii('NXPKG'), 0, 1, 2, 3]);
