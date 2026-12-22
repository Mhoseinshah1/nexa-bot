import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { keepPageWhileTurning } from '../ui/paging';
import type {
  ActorType,
  AuditResult,
  OrderPurpose,
  ResellerCreditStanding,
  ResellerHistoryEntry,
  ResellerPurchase,
} from '@nexa/contracts';
import {
  fetchResellerCredit,
  fetchResellerHistory,
  fetchResellerPurchases,
  fetchResellerTierHistory,
} from '../api/client';
import { formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { RecordLink, recordHref } from '../ui/record-ref';
import {
  LIST_PAGE_SIZE,
  usePagedRows,
  Badge,
  Banner,
  Card,
  CursorPager,
  DataTable,
  Empty,
  KV,
  Ltr,
  Money,
  StateSwitch,
  type Column,
  type Tone,
  Num,
} from '../ui/kit';
import { STATE_LABELS as ORDER_STATE_LABELS, STATE_TONES as ORDER_STATE_TONES } from './orders';
import { PRICE_LAYER_LABELS, limitWire } from './resellers';

/**
 * A reseller's standing, as three read-only cards (WP14, `docs/wp14-reseller-phase2-audit.md`
 * D1–D4): the wallet balance and any legacy debt, the purchases as their confirmation
 * recorded them, and the audited changes to the reseller or its tier.
 *
 * Nothing here moves money or states a rule the server does not apply. Reseller credit was
 * removed (owner decision, 2026-10-01: no reseller debt, no credit purchases), so the
 * balance card offers no limit, allowance or "available on credit". It shows the balance
 * the SERVER derives from the ledger and, when that is below zero, says it is a debt from
 * before the decision — left as it is, never settled, collected or penalised
 * (`OQ-WP9-04`), and repaid by the same top-ups and credits as any balance.
 *
 * Each card is drawn only when the viewer holds the key its route charges beyond
 * `resellers.view`; otherwise it says which key, rather than asking for a 403.
 */

/** Every purpose, including the one a reseller never buys, so the map is total. */
const PURCHASE_PURPOSE_LABELS: Readonly<Record<OrderPurpose, WebKey>> = {
  NEW_SERVICE: 'web.purpose_new_service',
  RENEW: 'web.purpose_renew',
  ADD_TRAFFIC: 'web.purpose_add_traffic',
  ADD_TIME: 'web.purpose_add_time',
  ADD_TRAFFIC_TIME: 'web.purpose_add_traffic_time',
  ADD_DEVICES: 'web.purpose_add_devices',
  CHANGE_LOCATION: 'web.purpose_change_location',
  TRIAL: 'web.reseller_purchase_purpose_trial',
  WHEEL_PRIZE: 'web.reseller_purchase_purpose_wheel_prize',
  CUSTOM_SERVICE: 'web.purpose_custom_service',
};

export const ACTOR_TYPE_LABELS: Readonly<Record<ActorType, WebKey>> = {
  CUSTOMER: 'web.history_actor_customer',
  TELEGRAM_ADMIN: 'web.history_actor_telegram_admin',
  WEB_ADMIN: 'web.history_actor_web_admin',
  SYSTEM_JOB: 'web.history_actor_system',
  API: 'web.history_actor_api',
  PROVIDER_SYNC: 'web.history_actor_provider',
};

export const AUDIT_RESULT_LABELS: Readonly<Record<AuditResult, WebKey>> = {
  SUCCESS: 'web.history_result_success',
  DENIED: 'web.history_result_denied',
  FAILED: 'web.history_result_failed',
};

const RESULT_TONES: Readonly<Record<AuditResult, Tone>> = {
  SUCCESS: 'ok',
  DENIED: 'warn',
  FAILED: 'danger',
};

/** The actions the two history routes can return; anything else is shown as its code. */
const ACTION_LABELS: Readonly<Record<string, WebKey>> = {
  'reseller.register': 'web.history_action_reseller_register',
  'reseller.update': 'web.history_action_reseller_update',
  'reseller.tier_earned': 'web.history_action_reseller_tier_earned',
  'reseller.tier_month_evaluated': 'web.history_action_reseller_tier_evaluated',
  'reseller_tier.create': 'web.history_action_tier_create',
  'reseller_tier.update': 'web.history_action_tier_update',
  'reseller_tier.grants': 'web.history_action_tier_grants',
  // Round 4 PR-G.
  'reseller_tier.product_prices': 'web.history_action_tier_product_prices',
  // Round N, package D.
  'reseller_tier.monthly_minimum': 'web.history_action_tier_minimum',
  'reseller.grants_override': 'web.history_action_reseller_grants_override',
  'reseller.monthly_minimum': 'web.history_action_reseller_minimum',
};

/** The fields the reseller and tier writes audit (`serialisableReseller`, `serialisableTier`). */
const FIELD_LABELS: Readonly<Record<string, WebKey>> = {
  tierId: 'web.reseller_tier',
  progressionRank: 'web.reseller_tier_progression_rank',
  rank: 'web.reseller_tier_progression_rank',
  status: 'web.status',
  pricingMode: 'web.reseller_pricing',
  discountPercentage: 'web.reseller_percent',
  creditLimit: 'web.reseller_credit_limit',
  name: 'web.reseller_tier_name',
  grants: 'web.reseller_grants',
  // Round 4 PR-G.
  unpricedListFallback: 'web.reseller_tier_unpriced_fallback',
  prices: 'web.tier_prices_title',
};

// ---------------------------------------------------------------------------
// D1 — the wallet balance, and a legacy debt when there is one
// ---------------------------------------------------------------------------

/**
 * The wallet balance. The summary on top of the standing and the credit tab's card read the
 * same answer, so it stays fresh for a moment rather than being asked again when the tab
 * opens; a save refetches it explicitly.
 */
export function useResellerCredit(customerId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['reseller-credit', customerId],
    queryFn: () => fetchResellerCredit(customerId),
    enabled,
    staleTime: 30_000,
  });
}

export function ResellerBalanceCard({
  customerId,
  mayViewWallet,
}: {
  customerId: string;
  /** `users.view`: the balance is the customer's wallet. */
  mayViewWallet: boolean;
}) {
  const credit = useResellerCredit(customerId, mayViewWallet);
  return (
    <Card title={t('web.reseller_credit_title')} hint={t('web.reseller_credit_hint')}>
      {!mayViewWallet ? (
        <Banner tone="info">{t('web.reseller_credit_denied')}</Banner>
      ) : (
        <StateSwitch query={credit}>
          {credit.data !== undefined && <BalanceStanding standing={credit.data.credit} />}
        </StateSwitch>
      )}
    </Card>
  );
}

/** The balance as the server derived it; a negative one is named as the legacy debt it is. */
function BalanceStanding({ standing }: { standing: ResellerCreditStanding }) {
  const inSelling = (amount: string) => limitWire({ amount, currency: standing.balance.currency });
  const debt = BigInt(standing.creditInUse.amount) > 0n;
  return (
    <>
      <KV
        items={[
          [
            t('web.reseller_credit_balance'),
            <Money key="b" value={inSelling(standing.balance.amount)} />,
          ],
          ...(debt
            ? [
                [
                  t('web.reseller_credit_in_use'),
                  <Money key="u" value={inSelling(standing.creditInUse.amount)} />,
                ] as [string, ReactNode],
              ]
            : []),
        ]}
      />
      {debt && <Banner tone="warn">{t('web.reseller_credit_legacy_banner')}</Banner>}
      <p className="muted small">{t('web.reseller_credit_rule_debt')}</p>
    </>
  );
}

// ---------------------------------------------------------------------------
// D2 — purchase history
// ---------------------------------------------------------------------------

export function ResellerPurchasesCard({
  customerId,
  mayViewOrders,
}: {
  customerId: string;
  /** `orders.view`: every row names an order. */
  mayViewOrders: boolean;
}) {
  const [trail, setTrail] = useState<readonly string[]>([]);
  const cursor = trail[trail.length - 1];
  const purchases = useQuery(
    keepPageWhileTurning({
      queryKey: ['reseller-purchases', customerId, cursor ?? null],
      // W1.8: ten rows a page, on the same keyset.
      queryFn: () =>
        fetchResellerPurchases(customerId, {
          limit: LIST_PAGE_SIZE,
          ...(cursor === undefined ? {} : { cursor }),
        }),
      enabled: mayViewOrders,
    }),
  );
  const rows = purchases.data?.purchases ?? [];
  const next = purchases.data?.nextCursor ?? null;

  const money = (row: ResellerPurchase, amount: string) => (
    <Money value={limitWire({ amount, currency: row.currency })} />
  );
  const columns: readonly Column<ResellerPurchase>[] = [
    {
      key: 'confirmed',
      header: t('web.order_confirmed_at'),
      render: (row) => <span className="nowrap">{formatTimestamp(row.confirmedAt)}</span>,
    },
    {
      key: 'order',
      header: t('web.reseller_purchase_order'),
      render: (row) => (
        <span>
          <RecordLink href={recordHref.order(row.orderId)} id={row.orderId} code={null} />{' '}
          <Badge tone={ORDER_STATE_TONES[row.orderState]}>
            {t(ORDER_STATE_LABELS[row.orderState])}
          </Badge>
        </span>
      ),
    },
    {
      key: 'purpose',
      header: t('web.reseller_purchase_purpose'),
      render: (row) => t(PURCHASE_PURPOSE_LABELS[row.purpose]),
    },
    {
      key: 'terms',
      header: t('web.reseller_purchase_terms'),
      render: (row) => (
        <span>
          {row.tierName} · {t(PRICE_LAYER_LABELS[row.layer])}
          {row.percent === null ? null : (
            <>
              {' '}
              <Num value={`${row.percent}%`} />
            </>
          )}
        </span>
      ),
    },
    {
      key: 'list',
      header: t('web.reseller_purchase_list'),
      align: 'end',
      render: (row) => money(row, row.listAmount),
    },
    {
      key: 'cost',
      header: t('web.reseller_purchase_cost'),
      align: 'end',
      render: (row) => money(row, row.costAmount),
    },
    {
      key: 'promotion',
      header: t('web.reseller_purchase_promotion'),
      align: 'end',
      render: (row) => money(row, row.promotionAmount),
    },
    {
      key: 'sale',
      header: t('web.reseller_purchase_sale'),
      align: 'end',
      render: (row) => money(row, row.saleAmount),
    },
  ];

  return (
    <Card title={t('web.reseller_purchases_title')} hint={t('web.reseller_purchases_hint')}>
      {!mayViewOrders ? (
        <Banner tone="info">{t('web.reseller_purchases_denied')}</Banner>
      ) : (
        <StateSwitch
          query={purchases}
          isEmpty={rows.length === 0 && trail.length === 0}
          empty={<Empty title={t('web.reseller_purchases_empty')} icon="inbox" />}
        >
          <DataTable
            dense
            caption={t('web.reseller_purchases_title')}
            columns={columns}
            rows={rows}
            rowKey={(row) => row.orderId}
          />
          <CursorPager
            order="newest-first"
            shown={rows.length}
            hasPrevious={trail.length > 0}
            hasNext={next !== null}
            onPrevious={() => setTrail((current) => current.slice(0, -1))}
            onNext={() => next !== null && setTrail((current) => [...current, next])}
          />
        </StateSwitch>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// D3 — change history
// ---------------------------------------------------------------------------

export function ResellerHistoryCard({
  customerId,
  mayViewAudit,
}: {
  customerId: string;
  mayViewAudit: boolean;
}) {
  const history = useQuery({
    queryKey: ['reseller-history', customerId],
    queryFn: () => fetchResellerHistory(customerId),
    enabled: mayViewAudit,
  });
  return (
    <HistoryCard
      query={history}
      entries={history.data?.entries ?? []}
      mayViewAudit={mayViewAudit}
    />
  );
}

export function TierHistoryCard({
  tierId,
  mayViewAudit,
}: {
  tierId: string;
  mayViewAudit: boolean;
}) {
  const history = useQuery({
    queryKey: ['reseller-tier-history', tierId],
    queryFn: () => fetchResellerTierHistory(tierId),
    enabled: mayViewAudit,
  });
  return (
    <HistoryCard
      query={history}
      entries={history.data?.entries ?? []}
      mayViewAudit={mayViewAudit}
    />
  );
}

function HistoryCard({
  query,
  entries,
  mayViewAudit,
}: {
  query: Parameters<typeof StateSwitch>[0]['query'];
  entries: readonly ResellerHistoryEntry[];
  mayViewAudit: boolean;
}) {
  /** W1.8: the history is one answer, drawn ten entries a page. */
  const paged = usePagedRows(entries);
  const columns: readonly Column<ResellerHistoryEntry>[] = [
    {
      key: 'when',
      header: t('web.history_when'),
      render: (row) => <span className="nowrap">{formatTimestamp(row.occurredAt)}</span>,
    },
    {
      key: 'action',
      header: t('web.history_action'),
      render: (row) => {
        const label = ACTION_LABELS[row.action];
        return label === undefined ? <Ltr>{row.action}</Ltr> : t(label);
      },
    },
    {
      key: 'actor',
      header: t('web.history_actor'),
      render: (row) => (
        <span>
          {t(ACTOR_TYPE_LABELS[row.actorType])}
          {row.actorLabel === null ? null : (
            <>
              {' '}
              <Ltr>{row.actorLabel}</Ltr>
            </>
          )}
        </span>
      ),
    },
    {
      key: 'result',
      header: t('web.history_result'),
      render: (row) => (
        <Badge tone={RESULT_TONES[row.result]}>{t(AUDIT_RESULT_LABELS[row.result])}</Badge>
      ),
    },
    {
      key: 'changed',
      header: t('web.history_changed'),
      render: (row) => <ChangedFields entry={row} />,
    },
    {
      key: 'reason',
      header: t('web.history_reason'),
      render: (row) =>
        row.reason === null ? <span className="faint">—</span> : <span>{row.reason}</span>,
    },
  ];
  return (
    <Card title={t('web.history_title')} hint={t('web.history_hint')}>
      {!mayViewAudit ? (
        <Banner tone="info">{t('web.history_denied')}</Banner>
      ) : (
        <StateSwitch
          query={query}
          isEmpty={entries.length === 0}
          empty={<Empty title={t('web.history_empty')} icon="inbox" />}
        >
          <DataTable
            dense
            caption={t('web.history_title')}
            columns={columns}
            rows={paged.rows}
            rowKey={(row) => row.id}
          />
          {paged.pager}
        </StateSwitch>
      )}
    </Card>
  );
}

/**
 * The top-level fields whose stored value differs between before and after — the NAMES,
 * not the values. The values are the reseller's terms, which the form above already shows
 * as they are now; a row that says "credit limit changed" answers "who changed this, and
 * when", which is the question an audit trail exists for.
 */
export function changedFieldsOf(entry: ResellerHistoryEntry): readonly string[] {
  if (entry.after === null) return [];
  const before = entry.before ?? {};
  return Object.keys(entry.after).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(entry.after?.[key]),
  );
}

function ChangedFields({ entry }: { entry: ResellerHistoryEntry }): ReactNode {
  const fields = changedFieldsOf(entry);
  if (fields.length === 0) return <span className="faint">—</span>;
  return (
    <span>
      {fields.map((field, index) => {
        const label = FIELD_LABELS[field];
        return (
          <span key={field}>
            {index === 0 ? null : ' · '}
            {label === undefined ? <Ltr>{field}</Ltr> : t(label)}
          </span>
        );
      })}
    </span>
  );
}
