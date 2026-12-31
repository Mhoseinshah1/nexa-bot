import { Goal } from './reseller-parts';
import { fetchResellerMinimums } from '../api/client';
import { ResellerPolicyCard } from './reseller-plans';

import { Fold } from '../workspace';
import { ResellerAddonPrices } from './reseller-addon-prices';
import { useState, type FormEvent } from 'react';
import { ListFilterBar } from '../ui/filter-bar';
import { Drawer, Menu, Modal } from '../ui/overlays';
import { PageMoreMenu } from '../ui/page-more-menu';
import { chipFilter } from './money-filters';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { keepPageWhileTurning } from '../ui/paging';
import {
  RESELLER_OVERRIDE_MODES,
  RESELLER_STATUSES,
  uuidV7Schema,
  type CurrencyCode,
  type MoneyWire,
  type PricingStep,
  type ResellerOverrideMode,
  type ResellerPriceLayer,
  type ResellerPricingMode,
  type ResellerRegisterRequest,
  type ResellerStatus,
  type ResellerSummaryResponse,
  type ResellerTierSummaryResponse,
  type ResellerUpdateRequest,
  type CustomerSummaryResponse,
  RESELLER_KINDS,
  type ResellerKind,
} from '@nexa/contracts';
import { fetchCustomer, fetchResellerTiers, fetchResellers, registerReseller } from '../api/client';
import { CustomerIdentity, CustomerPicker } from './customer-picker';
import { useSubmissionKey, type SubmissionKey } from '../submission-key';
import { mayRequest } from '../view-state';
import { t, type WebKey } from '../i18n/web.fa';
import { CopyIdButton } from '../ui/record-ref';
import { navigate, setQueries, useLinkHandler, type Route } from '../router';
import { ResellerTrialSettingsCard } from './reseller-trial-settings';
import { messageFor } from './settings';
import {
  LIST_PAGE_SIZE,
  Badge,
  Banner,
  Card,
  CursorPager,
  DataTable,
  Empty,
  Field,
  Ltr,
  PageHead,
  StateSwitch,
  Button,
  RowActions,
  useDiscardGuard,
  useReportDirty,
  useUnsavedChanges,
  useToast,
  type Column,
  type Tone,
  Num,
} from '../ui/kit';
import { formatTimestamp, formatNumber } from '../format';
import { Icon } from '../ui/icons';
import { ListFreshness, listRouteKey, useDebouncedApply } from '../ui/list-search';
import { SaveBar } from './editor-layout';
import { ResellerStandingView } from './reseller-edit';
import { usePolicyKeys } from './reseller-plans';
import { ErrorRef } from '../ui/technical-details';

/**
 * Resellers — who buys at a reseller's price, and on which tier
 * (WP9-B, `docs/wp9-reseller-audit.md` R1, R2, R3, R11, R12).
 *
 * A reseller is a CUSTOMER with a reseller row, addressed by the customer's id; there is
 * one row per customer and no self-service application, so registering one is an
 * operator's command here. The page draws on the permissions the server charges:
 * `resellers.view` for the list (and the tiers the filter and the form offer),
 * `resellers.edit` for registering and editing. A form the actor may not submit is
 * replaced by a sentence naming the key, the rule `products.tsx` states.
 *
 * What the page says because the server does it:
 *
 * - **There is no reseller credit** (owner decision, 2026-10-01: no reseller debt, no credit
 *   purchases). The form offers no limit and sends none; the server refuses a non-zero one.
 *   A reseller pays from the wallet like any customer. A balance below zero is a legacy
 *   debt from before the decision, drawn as it is by `ResellerBalanceCard`; nothing here
 *   settles or collects it (`OQ-WP9-04`).
 * - **Suspension withdraws the privileges and nothing else** (R1). Blocking the customer
 *   is the separate, existing lever on the customer's page.
 *
 * The browser computes no price. What a reseller paid is the order's own snapshot, on the
 * order's pricing card.
 */

// ---------------------------------------------------------------------------
// Vocabularies — each a `Record` over the frozen enum, so a value added to the
// contract without a label is a compile error rather than a blank cell.
// ---------------------------------------------------------------------------

export const RESELLER_KIND_LABELS: Readonly<Record<ResellerKind, WebKey>> = {
  DIRECT: 'web.reseller_kind_direct',
  OWN_BOT: 'web.reseller_kind_own_bot',
};
export const RESELLER_STATUS_LABELS: Readonly<Record<ResellerStatus, WebKey>> = {
  ACTIVE: 'web.reseller_status_active',
  SUSPENDED: 'web.reseller_status_suspended',
};

const RESELLER_STATUS_TONES: Readonly<Record<ResellerStatus, Tone>> = {
  ACTIVE: 'ok',
  SUSPENDED: 'warn',
};

/** A TIER's pricing: the list price, or a percentage off it. A tier has nothing above it. */
export const TIER_PRICING_LABELS: Readonly<Record<ResellerPricingMode, WebKey>> = {
  LIST_PRICE: 'web.reseller_pricing_list',
  PERCENTAGE_DISCOUNT: 'web.reseller_pricing_percentage',
  FIXED_PRICE_TABLE: 'web.reseller_pricing_fixed_table',
};

/** A RESELLER's own pricing over its tier: `TIER` is "no override". */
export const OVERRIDE_LABELS: Readonly<Record<ResellerOverrideMode, WebKey>> = {
  TIER: 'web.reseller_override_tier',
  LIST_PRICE: 'web.reseller_override_list',
  PERCENTAGE_DISCOUNT: 'web.reseller_override_percentage',
};

/**
 * Which layer set a reseller's price, as the order's snapshot recorded it (R3, R9).
 *
 * Only one of `TIER_PRICE` and `USER_OVERRIDE` ever fires, because the override REPLACES
 * the tier; `LIST` is the case where neither changed anything and no step was added.
 */
export const PRICE_LAYER_LABELS: Readonly<Record<ResellerPriceLayer, WebKey>> = {
  LIST: 'web.reseller_layer_list',
  TIER: 'web.reseller_layer_tier',
  OVERRIDE: 'web.reseller_layer_override',
};

/**
 * The quote-trace step each layer is written as, so an operator reading a quote's trace
 * and this card is reading one vocabulary. `LIST` adds no step: a layer that changes
 * nothing is not recorded, for WP8's reason.
 */
export const PRICE_LAYER_STEPS: Readonly<Record<ResellerPriceLayer, PricingStep | null>> = {
  LIST: null,
  TIER: 'TIER_PRICE',
  OVERRIDE: 'USER_OVERRIDE',
};

export function ResellerStatusBadge({ value }: { value: ResellerStatus }) {
  return (
    <Badge tone={RESELLER_STATUS_TONES[value]} dot>
      {t(RESELLER_STATUS_LABELS[value])}
    </Badge>
  );
}

/** One or two letters for a reseller's avatar tile: the name's, else the Telegram id's. */
export function initialOf(reseller: ResellerSummaryResponse): string {
  const name = reseller.displayName?.trim() ?? '';
  return name === '' ? reseller.telegramUserId.slice(-2) : name.slice(0, 1);
}

/** A pricing mode and, when it carries one, its percentage. */
export function PricingText({ label, percent }: { label: WebKey; percent: number | null }) {
  return (
    <span className="nowrap">
      {t(label)}
      {percent !== null && (
        <>
          {' '}
          <Num value={formatNumber(percent)} /> {t('web.discount_percent_unit')}
        </>
      )}
    </span>
  );
}

/**
 * A reseller amount as `Money` draws it. The reseller contract spells the pair
 * `{ amount, currency }`; the renderer takes `{ amountMinor, currency }`. Same digits,
 * same currency, renamed once here rather than at every call site.
 */
export function limitWire(limit: { amount: string; currency: CurrencyCode }): MoneyWire {
  return { amountMinor: limit.amount, currency: limit.currency };
}

/** The name an operator recognises, falling back to the Telegram id that always exists. */
export function ResellerCell({
  reseller,
  inList = false,
}: {
  reseller: ResellerSummaryResponse;
  /** On the list the row opens the standing and the name is plain text; elsewhere it links to the customer. */
  inList?: boolean;
}) {
  const onLink = useLinkHandler();
  const name = reseller.displayName ?? <Ltr>{reseller.telegramUserId}</Ltr>;
  return (
    <div className="resellers-who">
      <span className="avatar" aria-hidden="true">
        {initialOf(reseller)}
      </span>
      <div>
        {!inList ? (
          <a
            href={`/users/${encodeURIComponent(reseller.customerId)}`}
            onClick={onLink}
            className="strong"
          >
            {name}
          </a>
        ) : (
          // On the list the row opens the standing (DataTable onRowActivate): the name is text.
          <strong>{name}</strong>
        )}
        {reseller.displayName !== null && (
          <div className="muted small">
            <Ltr>{reseller.telegramUserId}</Ltr>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The cursor trail, reset when the filter changes — the shape `referrals.tsx` and
 * `discounts.tsx` use, for their reason: a cursor minted under one filter strands every
 * row before it under another.
 */
function useTrail(signature: string) {
  const [trail, setTrail] = useState<{ signature: string; cursors: readonly string[] }>({
    signature,
    cursors: [],
  });
  const cursors = trail.signature === signature ? trail.cursors : [];
  return {
    cursor: cursors.length > 0 ? cursors[cursors.length - 1] : undefined,
    depth: cursors.length,
    push: (next: string) => setTrail({ signature, cursors: [...cursors, next] }),
    pop: () => setTrail({ signature, cursors: cursors.slice(0, -1) }),
  };
}

/** A whole percentage in `[1, 99]`, the range the contract's `percentSchema` allows. */
export function percentOf(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,3}$/u.test(text)) return null;
  const value = Number(text);
  return value >= 1 && value <= 99 ? value : null;
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

type StatusFilter = 'ALL' | ResellerStatus;

export function ResellersPage({
  route,
  denied,
  mayEdit,
  mayViewWallet,
  mayViewOrders,
  mayViewAudit,
  mayViewCatalog = false,
  mayViewPanels = false,
  maySearchCustomers = false,
  maySettingsView = false,
  maySettingsEdit = false,
}: {
  route: Route;
  /** No `resellers.view`: no list, no tiers, and no edit (it opens from a row). */
  denied: boolean;
  /** `resellers.edit` — its own server permission, never derived from `denied`. */
  mayEdit: boolean;
  /** WP14: `users.view` for the credit card, which reads the customer's wallet. */
  mayViewWallet: boolean;
  /** WP14: `orders.view` for the purchase history, whose every row names an order. */
  mayViewOrders: boolean;
  /** WP14: `audit.view` for the change history. */
  mayViewAudit: boolean;
  /** Round N: `catalog.view` and `panels.view`, for names in the effective-policy card. */
  mayViewCatalog?: boolean;
  mayViewPanels?: boolean;
  /** PR-5: `settings.view` / `settings.edit`, for the reseller trial card's two settings. */
  maySettingsView?: boolean;
  maySettingsEdit?: boolean;
  /**
   * UX batch 01, item 9: `users.view` AND `users.search`, for the register form's
   * customer picker — the list charges both for a search. The
   * server charges it on the search; without it the picker says so and sends nothing.
   */
  maySearchCustomers?: boolean;
}) {
  const onLink = useLinkHandler();
  const applied = route.query.get('search') ?? '';
  /** A customer id handed over by the customer page's "register" link. */
  const registering = route.query.get('register') ?? '';

  /*
   * The draft is keyed to the APPLIED value, so navigation that drops the query clears
   * the box — the defect `users.tsx` and `referrals.tsx` record.
   */
  const [draft, setDraft] = useState({ applied, value: applied });
  if (draft.applied !== applied) setDraft({ applied, value: applied });

  const [status, setStatus] = useState<StatusFilter>('ALL');
  const [tierId, setTierId] = useState('');
  const [kind, setKind] = useState<ResellerKind | null>(null);
  const signature = `${applied}|${status}|${tierId}|${kind ?? ''}`;
  const trail = useTrail(signature);

  const tiers = useQuery({
    queryKey: ['reseller-tiers'],
    queryFn: () => fetchResellerTiers(),
    enabled: !denied,
  });
  const tierRows = tiers.data?.tiers ?? null;

  const resellers = useQuery(
    keepPageWhileTurning({
      queryKey: ['resellers', signature, trail.cursor ?? null],
      queryFn: () =>
        fetchResellers({
          limit: LIST_PAGE_SIZE,
          ...(trail.cursor === undefined ? {} : { cursor: trail.cursor }),
          ...(status === 'ALL' ? {} : { status }),
          ...(tierId === '' ? {} : { tierId }),
          ...(kind === null ? {} : { kind }),
          ...(applied === '' ? {} : { search: applied }),
        }),
      enabled: !denied,
    }),
  );
  const [policyId, setPolicyId] = useState<string | null>(null);
  const report = useQuery({
    queryKey: ['reseller-minimums', 'activation'],
    queryFn: () => fetchResellerMinimums(),
    enabled: !denied && mayViewOrders,
  });
  const rows = resellers.data?.resellers ?? [];
  const stats = (customerId: string) =>
    report.data?.rows.find((row) => row.customerId === customerId);
  const reset = () => {
    setStatus('ALL');
    setTierId('');
    setKind(null);
    setDraft({ applied: '', value: '' });
    if (applied !== '') setQueries(route, [['search', null]]);
  };

  const nextCursor = resellers.data?.nextCursor ?? null;
  const filtered = applied !== '' || status !== 'ALL' || tierId !== '' || kind !== null;

  /** The reseller whose edit form is open, as the server last described it. */
  const [editing, setEditing] = useState<ResellerSummaryResponse | null>(null);
  /*
   * One reseller form is mounted at a time — the register form, or one reseller's edit —
   * and opening another reseller, the register form, or closing the standing unmounts it.
   * Each of those asks first while the form holds unsaved edits.
   */
  const discard = useDiscardGuard();
  const addonPricesGuard = useDiscardGuard();
  /** The reseller whose standing (credit, purchases, history) is open — a READ. */
  const [viewing, setViewing] = useState<string | null>(null);
  /*
   * The dialog's and the drawer's submission keys, held here: both unmount on close, and a
   * retry after a 5xx must carry the key its first attempt used.
   */
  const registerKey = useSubmissionKey();
  const editKey = useSubmissionKey();
  const policyKeys = usePolicyKeys();
  /** W3: the register dialog; a handed-over customer opens it. */
  const [registerOpen, setRegisterOpen] = useState(registering !== '');
  const [handedOver, setHandedOver] = useState(registering);
  if (handedOver !== registering) {
    setHandedOver(registering);
    if (registering !== '') setRegisterOpen(true);
  }
  const closeRegister = () => {
    setRegisterOpen(false);
    if (registering !== '') setQueries(route, [['register', null]]);
  };
  const closeStanding = () => {
    const close = () => {
      setViewing(null);
      setEditing(null);
    };
    // The edit form, or the allowed-products draft, may hold unsaved changes.
    discard.confirmDiscard(() => addonPricesGuard.confirmDiscard(close));
  };

  const apply = (event: FormEvent) => {
    event.preventDefault();
    setQueries(route, [['search', draft.value.trim() === '' ? null : draft.value.trim()]]);
  };

  /*
   * FIX-01: typing or pasting searches by itself, debounced, as on /users. The automatic
   * apply records the trimmed value as the draft's own `applied`, so the URL catching up
   * keeps what the operator typed under the caret. The trail is keyed by the search, so a
   * new search starts at the first page.
   */
  const wanted = draft.value.trim();
  const debounce = useDebouncedApply({
    wanted,
    applied,
    routeKey: listRouteKey(route),
    ready: mayRequest(resellers, denied),
    apply: () => {
      setDraft({ applied: wanted, value: draft.value });
      setQueries(route, [['search', wanted === '' ? null : wanted]]);
    },
  });

  /** The name opens the standing; moving to another reseller asks about unsaved edits first. */
  const openStanding = (row: ResellerSummaryResponse) => {
    const open = () => {
      if (registerOpen) closeRegister();
      setViewing(row.customerId);
    };
    if (viewing !== null && viewing !== row.customerId) discard.confirmDiscard(open);
    else open();
  };

  const columns: readonly Column<ResellerSummaryResponse>[] = [
    {
      key: 'reseller',
      header: t('web.reseller_customer'),
      render: (row) => <ResellerCell reseller={row} inList />,
    },
    {
      key: 'tier',
      header: t('web.reseller_tier'),
      render: (row) => (
        <Badge tone="violet" outline>
          {row.tier.name}
        </Badge>
      ),
    },
    {
      key: 'kind',
      header: t('web.reseller_kind'),
      render: (row) => t(RESELLER_KIND_LABELS[row.kind]),
    },
    {
      key: 'status',
      header: t('web.status'),
      render: (row) => <ResellerStatusBadge value={row.status} />,
    },
    {
      key: 'pricing',
      header: t('web.reseller_pricing'),
      render: (row) => (
        <PricingText label={OVERRIDE_LABELS[row.pricingMode]} percent={row.discountPercentage} />
      ),
    },
    {
      key: 'expiry',
      header: t('web.rs_summary_expiry'),
      render: (row) =>
        row.expiresAt === null ? (
          <span className="muted">{t('web.reseller_expiry_none')}</span>
        ) : (
          formatTimestamp(row.expiresAt)
        ),
    },
    {
      key: 'actions',
      header: t('web.rule_actions'),
      align: 'end',
      // Nothing for a reader. The header stays, so two operators describe one table.
      render: (row) => (
        <RowActions>
          {mayEdit && (
            <Button
              size="sm"
              variant="ghost"
              icon="edit"
              onClick={() => {
                const open = () => {
                  if (registerOpen) closeRegister();
                  setEditing(row);
                  setViewing(row.customerId);
                };
                if (editing?.customerId === row.customerId || viewing === row.customerId) open();
                else discard.confirmDiscard(open);
              }}
            >
              {t('web.rule_edit')}
            </Button>
          )}
          {/* Owner ruling: the customer-page link lives in the row's more-menu. */}
          <Menu
            portal
            label={t('web.page_more_menu')}
            triggerClassName="btn sm ghost"
            trigger={
              <>
                {t('web.page_more_menu')}
                <Icon name="chevron" size={14} />
              </>
            }
            items={[
              ...[
                {
                  key: 'policy',
                  label: t('web.reseller_policy_open'),
                  icon: 'shield' as const,
                  onSelect: () => setPolicyId(row.customerId),
                },
              ],
              {
                key: 'customer',
                label: t('web.reseller_customer_page'),
                icon: 'user' as const,
                onSelect: () => navigate(`/users/${encodeURIComponent(row.customerId)}`),
              },
            ]}
          />
        </RowActions>
      ),
    },
  ];

  const listColumns: readonly Column<ResellerSummaryResponse>[] = [
    columns[0]!,
    columns[1]!,
    {
      key: 'status',
      header: t('web.reseller_status_and_expiry'),
      render: (r) => (
        <div>
          <ResellerStatusBadge value={r.status} />
          <span className="rgoal-expiry">
            {!r.expiresAt ? t('web.reseller_no_expiry') : formatTimestamp(r.expiresAt)}
          </span>
        </div>
      ),
    },
    {
      key: 'pricing',
      header: t('web.reseller_pricing_column'),
      render: (r) => (
        <span className="rgoal-pricing">
          {r.pricingMode === 'PERCENTAGE_DISCOUNT'
            ? `${t('web.reseller_own_discount')} ` +
              formatNumber(r.discountPercentage ?? 0) +
              t('web.percent_sign')
            : t(OVERRIDE_LABELS[r.pricingMode])}
        </span>
      ),
    },
    ...(mayViewOrders
      ? [
          {
            key: 'goal',
            header: t('web.reseller_sales_and_goal'),
            render: (r: ResellerSummaryResponse) => (
              <Goal item={stats(r.customerId)} show={() => setPolicyId(r.customerId)} />
            ),
          },
        ]
      : []),
    columns[columns.length - 1]!,
  ];
  return (
    <>
      <PageHead
        title={t('web.resellers_title')}
        actions={
          <>
            <ListFreshness query={resellers} hidden={denied} />
            {/* Demo parity: the page head's more-menu — what the page already does (clear its filters, re-read). */}
            {!denied && (
              <PageMoreMenu
                items={[
                  {
                    key: 'clear',
                    label: t('web.filters_clear_all'),
                    disabled: !filtered,
                    onSelect: () => {
                      setStatus('ALL');
                      setTierId('');
                      setDraft({ applied: '', value: '' });
                      if (applied !== '') setQueries(route, [['search', null]]);
                    },
                  },
                  {
                    key: 'reread',
                    label: t('web.nc_reread'),
                    icon: 'refresh' as const,
                    onSelect: () => {
                      void resellers.refetch();
                    },
                  },
                ]}
              />
            )}
            <a className="btn" href="/reseller-tiers" onClick={onLink}>
              <Icon name="layers" />
              {t('web.nav_reseller_tiers')}
            </a>
            <a className="btn" href="/reseller-plans" onClick={onLink}>
              <Icon name="target" />
              {t('web.nav_reseller_plans')}
            </a>
            {mayEdit && !denied && (
              <Button
                variant="primary"
                icon="userPlus"
                onClick={() => {
                  // One reseller form at a time: an open edit is asked about first.
                  const open = () => {
                    setEditing(null);
                    setViewing(null);
                    setRegisterOpen(true);
                  };
                  if (editing === null && viewing === null) open();
                  else discard.confirmDiscard(open);
                }}
              >
                {t('web.cb_reseller_new')}
              </Button>
            )}
          </>
        }
      />

      {/* Demo parity: the rules this page keeps are a section with a heading, not a collapsed fold. */}

      <Card className="rgoal-list">
        {/* Hidden while the list cannot answer: a filter mints a request the server has
            just refused. */}
        <div className="cb-filters" hidden={!mayRequest(resellers, denied)}>
          <ListFilterBar
            onClearAll={reset}
            label={t('web.resellers_list_title')}
            search={
              <form className="lc-input" onSubmit={apply}>
                <button className="lc-go" aria-label={t('web.list_search_submit')} type="submit">
                  <Icon name="search" size={16} />
                </button>
                <input
                  id="resellers-search"

                  type="search"
                  dir="rtl"
                  value={draft.value}
                  maxLength={64}
                  aria-label={t('web.resellers_search_label')}
                  placeholder={t('web.resellers_search_label')}
                  title={t('web.resellers_search_hint')}
                  onChange={(event) => {
                    setDraft({ applied, value: event.target.value });
                    debounce.edited();
                  }}
                  {...debounce.composition}
                />
                {(draft.value || applied) && (
                  <button
                    type="button"
                    className="lc-query-x"
                    onClick={() => {
                      setDraft({ applied: '', value: '' });
                      setQueries(route, [['search', null]]);
                    }}
                    aria-label={t('web.search_clear')}
                  >
                    <Icon name="x" size={14} />
                  </button>
                )}
              </form>
            }
            filters={[
              // Demo parity: the status filter lives in the «فیلترها» panel, not in a chip row.
              chipFilter<StatusFilter>({
                key: 'status',
                label: t('web.status'),
                value: status === 'ALL' ? null : status,
                allLabel: t('web.reseller_status_all'),
                onChange: (next) => setStatus(next ?? 'ALL'),
                items: RESELLER_STATUSES.map((one) => ({
                  id: one as StatusFilter,
                  label: t(RESELLER_STATUS_LABELS[one]),
                })),
              }),
              chipFilter<ResellerKind>({
                key: 'kind',
                label: t('web.reseller_kind'),
                value: kind,
                allLabel: t('web.all'),
                onChange: setKind,
                items: RESELLER_KINDS.map((one) => ({
                  id: one,
                  label: t(RESELLER_KIND_LABELS[one]),
                })),
              }),
              {
                key: 'tier',
                label: t('web.reseller_tier'),
                active:
                  tierId === ''
                    ? null
                    : ((tierRows ?? []).find((tier) => tier.id === tierId)?.name ?? tierId),
                onClear: () => setTierId(''),
                control: (
                  <select
                    id="resellers-tier"
                    aria-label={t('web.reseller_tier')}
                    value={tierId}
                    onChange={(event) => setTierId(event.target.value)}
                  >
                    <option value="">{t('web.reseller_tier_all')}</option>
                    {(tierRows ?? []).map((tier) => (
                      <option key={tier.id} value={tier.id}>
                        {tier.name}
                      </option>
                    ))}
                  </select>
                ),
              },
            ]}
          />
        </div>
        <StateSwitch
          query={resellers}
          denied={denied}
          isEmpty={rows.length === 0 && trail.depth === 0}
          empty={
            filtered ? (
              <Empty title={t('web.resellers_filter_empty')} icon="inbox" />
            ) : (
              <Empty
                title={t('web.resellers_empty')}
                hint={t('web.resellers_empty_hint')}
                icon="resellers"
              />
            )
          }
        >
          <DataTable
            stack="labelled"
            caption={t('web.resellers_list_title')}
            columns={listColumns}
            rows={rows}
            rowKey={(row) => row.customerId}
            rowClassName={(row) => (row.customerId === viewing ? 'selected' : undefined)}
            onRowActivate={openStanding}
          />
          {/* `GET /resellers` pages newest to oldest. */}
          <CursorPager
            order="newest-first"
            shown={rows.length}
            hasPrevious={trail.depth > 0}
            hasNext={nextCursor !== null}
            onPrevious={trail.pop}
            onNext={() => nextCursor !== null && trail.push(nextCursor)}
          />
        </StateSwitch>
      </Card>

      {!denied && maySettingsView && (
        <Fold name={t('web.rp_trial_settings_title')}>
          <ResellerTrialSettingsCard
            maySettingsView={maySettingsView}
            maySettingsEdit={maySettingsEdit}
            mayViewPanels={mayViewPanels}
          />
        </Fold>
      )}

      <Drawer
        open={!denied && policyId !== null}
        onClose={() => setPolicyId(null)}
        wide
        title={
          `${t('web.reseller_sales_detail')} · ` +
          (rows.find((r) => r.customerId === policyId)?.displayName ??
            rows.find((r) => r.customerId === policyId)?.telegramUserId ??
            t('web.word_reseller'))
        }
      >
        {policyId && (
          <div className="stack">
            {mayViewOrders && <Goal full item={stats(policyId)} />}
            <ResellerPolicyCard
              held={policyKeys}
              key={policyId}
              customerId={policyId}
              mayEdit={mayEdit}
              mayViewCatalog={mayViewCatalog}
              mayViewPanels={mayViewPanels}
            />
          </div>
        )}
      </Drawer>
      {/*
        W2: a reseller's standing opens in a wide drawer, never revealed under the list.
        ×, Esc and the backdrop close it exactly as its own "close" does — asking first while
        the edit form holds unsaved changes.
      */}
      <Drawer
        open={!denied && viewing !== null}
        onClose={closeStanding}
        title={
          rows.find((row) => row.customerId === viewing)?.displayName ??
          t('web.reseller_standing_open')
        }
        wide
      >
        {viewing !== null && (
          // Keyed by the customer, so a second reseller's cards never show the first's pages.
          <div
            key={`standing-${viewing}`}
            id="reseller-standing"
            className="stack resellers-standing"
          >
            {mayViewOrders && <Goal full item={stats(viewing)} />}
            <ResellerStandingView
              customerId={viewing}
              row={rows.find((row) => row.customerId === viewing)}
              editing={mayEdit && editing !== null && editing.customerId === viewing}
              tiers={tierRows}
              mayEdit={mayEdit}
              mayViewWallet={mayViewWallet}
              mayViewOrders={mayViewOrders}
              mayViewAudit={mayViewAudit}
              mayViewCatalog={mayViewCatalog}
              mayViewPanels={mayViewPanels}
              editKey={editKey}
              policyKeys={policyKeys}
              onStartEdit={() => {
                const row = rows.find((one) => one.customerId === viewing);
                if (row !== undefined) setEditing(row);
              }}
              onDone={() => setEditing(null)}
              onClose={closeStanding}
              onDirtyChange={discard.onDirtyChange}
            />
            {mayViewCatalog && (
              <ResellerAddonPrices
                target={{ kind: 'individual', id: viewing }}
                mayEdit={mayEdit}
                onDirtyChange={addonPricesGuard.onDirtyChange}
              />
            )}
          </div>
        )}
      </Drawer>

      {!denied && !mayEdit && (
        <Card title={t('web.reseller_register_title')}>
          <Banner tone="info">{t('web.reseller_edit_denied')}</Banner>
        </Card>
      )}

      {/*
        W3: "register a reseller" opens the register form in a dialog — the picker, tier,
        pricing, percent, problems, unsaved marker and the server's refusal, unchanged. A
        customer handed over by `?register=<id>` opens it with that customer. Closing it
        over a typed draft asks first; a registration closes it.
      */}
      <Modal
        open={!denied && mayEdit && registerOpen}
        onClose={() => discard.confirmDiscard(closeRegister)}
        title={t('web.reseller_register_title')}
        size="lg"
      >
        {/* Keyed by the handed-over customer, so following a second "register" link
            re-reads it rather than keeping the first one's draft. */}
        <ResellerForm
          held={registerKey}
          key={`register-${registering}`}
          initialCustomerId={registering}
          maySearchCustomers={maySearchCustomers}
          mayViewCustomers={mayViewWallet}
          tiers={tierRows}
          onDone={closeRegister}
          onDirtyChange={discard.onDirtyChange}
        />
      </Modal>

      {discard.dialog}
      {addonPricesGuard.dialog}
    </>
  );
}

// ---------------------------------------------------------------------------
// Register and edit
// ---------------------------------------------------------------------------

export interface ResellerFormState {
  customerId: string;
  tierId: string;
  status: ResellerStatus;
  pricingMode: ResellerOverrideMode;
  percent: string;
}

function blankState(customerId: string): ResellerFormState {
  return {
    customerId,
    tierId: '',
    status: 'ACTIVE',
    pricingMode: 'TIER',
    percent: '',
  };
}

export function stateOf(reseller: ResellerSummaryResponse): ResellerFormState {
  return {
    customerId: reseller.customerId,
    tierId: reseller.tier.id,
    status: reseller.status,
    pricingMode: reseller.pricingMode,
    percent: reseller.discountPercentage === null ? '' : String(reseller.discountPercentage),
  };
}

type TermsBody = Pick<
  ResellerRegisterRequest,
  'tierId' | 'pricingMode' | 'discountPercentage' | 'creditLimit'
>;

/**
 * The write body, or the field that is wrong.
 *
 * Checked with the same rules the contract refines — a percentage exactly when the mode
 * is a percentage — so the operator is told which field to fix rather than receiving a
 * 400. The server decides again. The credit limit is always null: reseller credit was
 * removed (owner decision, 2026-10-01), and null is "no limit of its own".
 */
export function resellerBodyFrom(
  state: ResellerFormState,
  mode: 'register',
): { body: Omit<ResellerRegisterRequest, 'idempotencyKey'> } | { problem: WebKey };
export function resellerBodyFrom(
  state: ResellerFormState,
  mode: 'update',
): { body: Omit<ResellerUpdateRequest, 'idempotencyKey'> } | { problem: WebKey };
export function resellerBodyFrom(
  state: ResellerFormState,
  mode: 'register' | 'update',
):
  | { body: Omit<ResellerRegisterRequest, 'idempotencyKey'> }
  | { body: Omit<ResellerUpdateRequest, 'idempotencyKey'> }
  | { problem: WebKey } {
  const customerId = state.customerId.trim();
  if (mode === 'register' && !uuidV7Schema.safeParse(customerId).success) {
    return { problem: 'web.reseller_problem_customer' };
  }
  if (!uuidV7Schema.safeParse(state.tierId).success) {
    return { problem: 'web.reseller_problem_tier' };
  }
  let discountPercentage: number | null = null;
  if (state.pricingMode === 'PERCENTAGE_DISCOUNT') {
    discountPercentage = percentOf(state.percent);
    if (discountPercentage === null) return { problem: 'web.reseller_problem_percent' };
  }
  const terms: TermsBody = {
    tierId: state.tierId,
    pricingMode: state.pricingMode,
    discountPercentage,
    creditLimit: null,
  };
  return mode === 'register'
    ? { body: { customerId, ...terms } }
    : { body: { status: state.status, ...terms } };
}

function ResellerForm({
  held,
  initialCustomerId = '',
  maySearchCustomers = false,
  mayViewCustomers = false,
  tiers,
  onDone,
  onDirtyChange,
}: {
  initialCustomerId?: string;
  /** `users.view` and `users.search`, for the picker. */
  maySearchCustomers?: boolean;
  /** `users.view`, to name a customer handed over by id from their own page. */
  mayViewCustomers?: boolean;
  /** Every tier, or null while the list has not answered. */
  tiers: readonly ResellerTierSummaryResponse[] | null;
  onDone: () => void;
  /** Told whether the form holds unsaved edits, so the page asks before replacing it. */
  onDirtyChange?: (dirty: boolean) => void;
  /**
   * The submission key, held by the always-mounted parent: this form lives in a dialog or
   * drawer that unmounts on close, and a retry after a 5xx must keep its key.
   */
  held?: SubmissionKey | undefined;
}) {
  const prefix = 'reseller-register';
  const onLink = useLinkHandler();
  const notify = useToast();
  const queries = useQueryClient();
  const own = useSubmissionKey();
  const submission = held ?? own;
  const [state, setState] = useState<ResellerFormState>(blankState(initialCustomerId));
  /*
   * What a registration is compared with: the handed-over customer until one is
   * registered, then the blank form it resets to. The `register` query outlives the
   * save, so comparing with it would call the just-cleared form unsaved.
   */
  const [registerBaseline, setRegisterBaseline] = useState<ResellerFormState>(() =>
    blankState(initialCustomerId),
  );
  const dirty = JSON.stringify(state) !== JSON.stringify(registerBaseline);
  useUnsavedChanges(dirty);
  useReportDirty(dirty, onDirtyChange);
  const set = <K extends keyof ResellerFormState>(key: K, value: ResellerFormState[K]) => {
    setState((current) => ({ ...current, [key]: value }));
  };
  /**
   * The customer the operator CHOSE from the picker, for drawing who they are. The id in
   * `state` is what is sent; this is only its face, and is null for a customer handed
   * over by id, whose face is read below.
   */
  const [picked, setPicked] = useState<CustomerSummaryResponse | null>(null);
  const handedOver =
    picked === null &&
    state.customerId !== '' &&
    state.customerId === initialCustomerId &&
    uuidV7Schema.safeParse(state.customerId).success;
  const handedOverCustomer = useQuery({
    queryKey: ['customer', state.customerId],
    queryFn: () => fetchCustomer(state.customerId),
    enabled: handedOver && mayViewCustomers,
  });
  const chosen = picked ?? (handedOver ? (handedOverCustomer.data?.customer ?? null) : null);
  const checked = resellerBodyFrom(state, 'register');
  const problem = 'problem' in checked ? checked.problem : null;
  const tier = tiers?.find((candidate) => candidate.id === state.tierId);

  const save = useMutation({
    mutationFn: () => {
      if ('problem' in checked) throw new Error('unreachable: guarded by the submit button');
      // Bound to the payload (the customer is in it), so a corrected field is a NEW command.
      const idempotencyKey = submission.current(checked.body);
      return registerReseller({ ...checked.body, idempotencyKey });
    },
    onSuccess: (response) => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.reseller_registered') });
      setState(blankState(''));
      setRegisterBaseline(blankState(''));
      setPicked(null);
      // The customer's card reads the same row, and a tier's count moves with it.
      queries.setQueryData(['customer-reseller', response.reseller.customerId], response);
      void queries.invalidateQueries({ queryKey: ['resellers'] });
      void queries.invalidateQueries({ queryKey: ['reseller-minimums'] });
      void queries.invalidateQueries({ queryKey: ['reseller-tiers'] });
      void queries.invalidateQueries({
        queryKey: ['reseller-credit', response.reseller.customerId],
      });
      void queries.invalidateQueries({
        queryKey: ['reseller-history', response.reseller.customerId],
      });
      onDone();
    },
    // A 5xx may have committed. A fresh key on the next press would be a second command.
    onError: (error) => submission.settleOn(error),
  });

  return (
    // The register form lives in a dialog that carries its title (W3).
    <Card hint={t('web.reseller_register_hint')}>
      {tiers !== null && tiers.length === 0 && (
        <Banner tone="warn">
          {t('web.reseller_no_tiers')}{' '}
          <a href="/reseller-tiers" onClick={onLink}>
            {t('web.resellers_tiers_link')}
          </a>
        </Banner>
      )}

      {state.customerId === '' ? (
        // UX batch 01, item 9: found by Telegram id, username or name, and CHOSEN —
        // never typed as an internal id, and never chosen for the operator.
        <CustomerPicker
          inputId={`${prefix}-customer`}
          maySearch={maySearchCustomers}
          onPick={(customer) => {
            setPicked(customer);
            set('customerId', customer.id);
          }}
        />
      ) : (
        <Field label={t('web.reseller_customer_id')}>
          <div
            id={`${prefix}-customer`}
            role="group"
            className="customer-picker-chosen"
            aria-label={t('web.customer_picker_selected')}
          >
            {chosen !== null ? (
              <CustomerIdentity customer={chosen} />
            ) : (
              // Handed over by id and not readable here (no `users.view`, or still
              // loading): the id is what the customer's own page sent.
              <span className="muted small">
                {t('web.customer_picker_handed_over')} <CopyIdButton id={state.customerId} />
              </span>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={save.isPending}
              onClick={() => {
                setPicked(null);
                set('customerId', '');
              }}
            >
              {t('web.customer_picker_change')}
            </Button>
          </div>
        </Field>
      )}

      <Field label={t('web.reseller_tier')} htmlFor={`${prefix}-tier`}>
        <select
          id={`${prefix}-tier`}
          value={state.tierId}
          onChange={(event) => set('tierId', event.target.value)}
        >
          <option value="" />
          {(tiers ?? []).map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </select>
      </Field>

      <Field
        label={t('web.reseller_pricing')}
        hint={t('web.reseller_pricing_hint')}
        htmlFor={`${prefix}-pricing`}
      >
        <select
          id={`${prefix}-pricing`}
          value={state.pricingMode}
          onChange={(event) => set('pricingMode', event.target.value as ResellerOverrideMode)}
        >
          {RESELLER_OVERRIDE_MODES.map((one) => (
            <option key={one} value={one}>
              {t(OVERRIDE_LABELS[one])}
            </option>
          ))}
        </select>
      </Field>

      {state.pricingMode === 'TIER' && tier !== undefined && (
        <p className="muted small">
          {t('web.reseller_tier_pricing_now')}{' '}
          <PricingText
            label={TIER_PRICING_LABELS[tier.pricingMode]}
            percent={tier.discountPercentage}
          />
        </p>
      )}

      {state.pricingMode === 'PERCENTAGE_DISCOUNT' && (
        <Field
          label={t('web.reseller_percent')}
          hint={t('web.reseller_percent_hint')}
          htmlFor={`${prefix}-percent`}
        >
          <input
            id={`${prefix}-percent`}
            dir="ltr"
            inputMode="numeric"
            value={state.percent}
            onChange={(event) => set('percent', event.target.value.trim())}
          />
        </Field>
      )}

      {problem !== null && <Banner tone="warn">{t(problem)}</Banner>}

      <SaveBar dirty={dirty}>
        <Button
          variant="primary"
          size="sm"
          icon="check"
          disabled={problem !== null || save.isPending}
          onClick={() => save.mutate()}
        >
          {t('web.reseller_register')}
        </Button>
      </SaveBar>
      {save.error !== null && (
        <Banner tone="danger">
          {messageFor(save.error)}
          <ErrorRef error={save.error} />
        </Banner>
      )}
    </Card>
  );
}
