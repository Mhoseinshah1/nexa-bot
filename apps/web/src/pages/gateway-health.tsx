import { Icon } from '../ui/icons';

import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PAYMENT_GATEWAY_PROVIDERS } from '@nexa/contracts';
import type {
  GatewayConfigurationGap,
  GatewayHealthState,
  GatewayHealthView,
  PaymentGatewayProvider,
  PaymentOpsQueue,
  ReportRange,
} from '@nexa/contracts';
import { fetchGatewayHealth, fetchPaymentGateways } from '../api/client';
import { PROVIDER_STATUS_LABELS, TONPAYS_V2_REFUND_LABELS } from '../payment-labels';
import { formatTimestamp, formatNumber } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import {
  CARD_TO_CARD_PATH,
  WALLET_PAYMENT_METHOD_PATH,
  paymentMethodPath,
} from '../payment-method-routes';
import { PageMoreMenu } from '../ui/page-more-menu';
import { setQueries, setQuery, useLinkHandler, type Route, navigate } from '../router';
import { ChipGroup } from './commerce-parts';
import { PaymentGatewaysPage } from './payment-gateways';
import {
  Badge,
  Banner,
  Card,
  Empty,
  KV,
  Ltr,
  Num,
  PageHead,
  StateSwitch,
  TabPanel,
  Tabs,
  type Tone,
  Disclosure,
} from '../ui/kit';
import { ErrorCodeLabel } from '../ui/technical-details';

/**
 * Gateway Health (program §11, `docs/gateway-health.md`): a tab beside the payment routes'
 * configuration, not a separate silo.
 *
 * READ-ONLY. Every line is something the server read from a record; a route with no record
 * says "not recorded", never a reassuring zero. There is no availability percentage and no
 * latency figure for routes without measurements. TonPays V2 reports sampled HTTP response times. The
 * credential check is the configuration tab's existing button; this tab says whether a route
 * has a safe check at all.
 */

type GatewaysTab = 'config' | 'health';

export const PROVIDER_LABELS: Readonly<Record<PaymentGatewayProvider, WebKey>> = {
  MANUAL_TRANSFER: 'web.payment_gateway_provider_manual_transfer',
  TONPAYS: 'web.payment_gateway_provider_tonpays',
  TONPAYS_TELEGRAM: 'web.payment_gateway_provider_tonpays_telegram',
  TONPAYS_V2: 'web.payment_gateway_provider_tonpays_v2',
  TELEGRAM_STARS: 'web.payment_gateway_provider_telegram_stars',
  NOWPAYMENTS: 'web.payment_gateway_provider_nowpayments',
  CENTRALPAY: 'web.payment_gateway_provider_centralpay',
  TETRAPAY: 'web.payment_gateway_provider_tetrapay',
  RIALIT: 'web.payment_gateway_provider_rialit',
  CUSTOM: 'web.payment_gateway_provider_custom',
};

const STATE_LABELS: Readonly<Record<GatewayHealthState, WebKey>> = {
  DISABLED: 'web.gateway_health_state_disabled',
  INCOMPLETE: 'web.gateway_health_state_incomplete',
  ATTENTION: 'web.gateway_health_state_attention',
  NO_ACTIVITY: 'web.gateway_health_state_no_activity',
  NO_ISSUES_RECORDED: 'web.gateway_health_state_no_issues',
};

const STATE_TONES: Readonly<Record<GatewayHealthState, Tone>> = {
  DISABLED: 'neutral',
  INCOMPLETE: 'warn',
  ATTENTION: 'danger',
  NO_ACTIVITY: 'info',
  NO_ISSUES_RECORDED: 'ok',
};

const GAP_LABELS: Readonly<Record<GatewayConfigurationGap, WebKey>> = {
  CREDENTIAL_MISSING: 'web.gateway_health_gap_credential_missing',
  WEBHOOK_SECRET_MISSING: 'web.gateway_health_gap_webhook_secret_missing',
  ENDPOINT_MISSING: 'web.gateway_health_gap_endpoint_missing',
  VERIFY_KEY_MISSING: 'web.gateway_health_gap_verify_key_missing',
  RATE_MISSING: 'web.gateway_health_gap_rate_missing',
  CENTRAL_FX_DISABLED: 'web.gateway_health_gap_central_fx_disabled',
  UNIT_RATIO_MISSING: 'web.gateway_health_gap_unit_ratio_missing',
  NO_RECEIVING_ACCOUNT: 'web.gateway_health_gap_no_receiving_account',
};

/** The queues a health card shows, each a link into the Payment Operations Center. */
const CARD_QUEUES: readonly (readonly [PaymentOpsQueue, WebKey])[] = [
  ['PENDING', 'web.payment_ops_queue_pending'],
  ['UNKNOWN', 'web.payment_ops_queue_unknown'],
  ['NEEDS_RECONCILIATION', 'web.payment_ops_queue_needs_reconciliation'],
  ['MISMATCH', 'web.payment_ops_queue_mismatch'],
  ['PROVIDER_ERROR', 'web.payment_ops_queue_provider_error'],
];

const RANGES: readonly (readonly [ReportRange, WebKey])[] = [
  ['TODAY', 'web.payment_ops_range_today'],
  ['YESTERDAY', 'web.payment_ops_range_yesterday'],
  ['LAST_7_DAYS', 'web.payment_ops_range_7d'],
  ['LAST_30_DAYS', 'web.payment_ops_range_30d'],
  ['THIS_MONTH', 'web.payment_ops_range_month'],
];

/** The range in the URL; absent is the last seven days, `ALL` is no bound. */
export function healthRangeOf(value: string | null): ReportRange | null {
  if (value === 'ALL') return null;
  const found = RANGES.find(([range]) => range === value);
  return found === undefined ? 'LAST_7_DAYS' : found[0];
}

/**
 * The Payment Operations Center, filtered to one route, the SAME created-at range the card
 * counted over (Codex review of #160: an all-time list beside a seven-day count disagrees
 * with it), and a queue when given. A null range is no bound, which is the list's default.
 */
export function opsLinkFor(
  provider: PaymentGatewayProvider,
  range: ReportRange | null,
  queue?: PaymentOpsQueue,
): string {
  const params = new URLSearchParams({ gateway: provider });
  if (queue !== undefined) params.set('queue', queue);
  if (range !== null) params.set('range', range);
  return `/payments?${params.toString()}`;
}

function when(value: string | null): ReactNode {
  return value === null ? (
    <span className="muted small">{t('web.gateway_health_none_recorded')}</span>
  ) : (
    <span className="nowrap">{formatTimestamp(value)}</span>
  );
}

type HealthFact = [string, ReactNode];

function FactGroup({ title, items }: { title: string; items: HealthFact[] }) {
  return (
    <div className="gwh-facts">
      <h3>{title}</h3>
      <dl>
        {items.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function HealthCard({
  view,
  range,
  onLink,
  single,
}: {
  view: GatewayHealthView;
  /** The range the card's counts were read over; every link carries it. */
  range: ReportRange | null;
  onLink: ReturnType<typeof useLinkHandler>;
  /** Drawn on the route's own view, where a link back to that view would go nowhere. */
  single: boolean;
}) {
  const compact = !single;
  const methods = useQuery({
    queryKey: ['payment-gateways'],
    queryFn: () => fetchPaymentGateways(),
    enabled: compact,
  });
  const label = compact
    ? methods.data?.gateways.find((r) => r.provider === view.provider)?.displayName
    : null;
  const a = view.answers;
  const configuration: HealthFact[] = [
    [
      // A neutral label: the value says on or off (Codex review of #160).
      t('web.gateway_health_status'),
      t(
        view.status === 'ACTIVE'
          ? 'web.gateway_health_status_active'
          : 'web.gateway_health_status_disabled',
      ),
    ],
    [
      t('web.gateway_health_config'),
      view.configuration.complete ? (
        <Badge key="c" tone="ok">
          {t('web.gateway_health_config_complete')}
        </Badge>
      ) : (
        <span key="c">
          {view.configuration.gaps.map((gap) => (
            <Badge key={gap} tone="warn">
              {t(GAP_LABELS[gap])}
            </Badge>
          ))}
        </span>
      ),
    ],
    [
      t('web.gateway_health_check'),
      !view.check.supported ? (
        <span key="k" className="muted small">
          {t('web.gateway_health_check_unsupported')}
        </span>
      ) : view.check.lastAt === null ? (
        <span key="k" className="muted small">
          {t('web.gateway_health_check_never')}
        </span>
      ) : (
        <span key="k">
          {formatTimestamp(view.check.lastAt)} ·{' '}
          {view.check.lastResult === null ? '—' : <ErrorCodeLabel code={view.check.lastResult} />}
        </span>
      ),
    ],
  ];
  const events: HealthFact[] = [
    [t('web.gateway_health_last_created'), when(a.lastInvoiceCreatedAt)],
    [t('web.gateway_health_last_answered'), when(a.lastInquiryAnsweredAt)],
    [
      t('web.gateway_health_last_inquiry_failure'),
      a.lastInquiryFailure === null ? (
        when(null)
      ) : (
        <span key="f">
          {formatTimestamp(a.lastInquiryFailure.at)} ·{' '}
          <ErrorCodeLabel code={a.lastInquiryFailure.code} />
        </span>
      ),
    ],
    [
      t('web.gateway_health_last_create_failure'),
      a.lastCreateFailure === null ? (
        when(null)
      ) : (
        <span key="cf">
          {formatTimestamp(a.lastCreateFailure.at)} ·{' '}
          <ErrorCodeLabel code={a.lastCreateFailure.state} />
          {a.lastCreateFailure.code === null ? null : (
            <>
              {' · '}
              <ErrorCodeLabel code={a.lastCreateFailure.code} />
            </>
          )}
        </span>
      ),
    ],
  ];
  const totals: HealthFact[] = [
    [
      t('web.gateway_health_errors'),
      // Two recorded counts, never a percentage computed from them.
      <span key="e">
        <Num value={a.attemptsWithProviderError} /> {t('web.gateway_health_errors_of')}{' '}
        <Num value={a.attemptsInWindow} /> {t('web.gateway_health_errors_attempts')}
      </span>,
    ],
    [
      t('web.gateway_health_calls'),
      view.callBudget === null ? (
        when(null)
      ) : (
        <span key="b">
          <Num value={view.callBudget.used} /> {t('web.gateway_health_calls_since')}{' '}
          {formatTimestamp(view.callBudget.windowStartedAt)}
        </span>
      ),
    ],
  ];
  const extraFacts: HealthFact[] = [
    ...tonPaysV2CallbackFacts(view.tonPaysV2Callbacks, view.tonPaysV2Traffic),
    ...tonPaysV2StatusFacts(view.tonPaysV2StatusCounts),
  ];
  const operations: HealthFact[] = [
    [
      t('web.gateway_health_conditions'),
      view.openConditions.length === 0 ? (
        <span key="o" className="muted small">
          {t('web.gateway_health_conditions_none')}
        </span>
      ) : (
        <span key="o">
          {view.openConditions.map((condition) => (
            <Badge key={condition.code} tone={condition.severity === 'INFO' ? 'info' : 'danger'}>
              <ErrorCodeLabel code={condition.code} />{' '}
              <Ltr>{`×${formatNumber(condition.count)}`}</Ltr>
            </Badge>
          ))}
        </span>
      ),
    ],
    [
      t('web.gateway_health_last_reconciliation'),
      view.lastReconciliation === null ? (
        when(null)
      ) : (
        <span key="r">
          {formatTimestamp(view.lastReconciliation.at)} ·{' '}
          <ErrorCodeLabel code={view.lastReconciliation.action} />
        </span>
      ),
    ],
  ];
  // Keep the response-time field even where a gateway supplies no samples.
  const latency: HealthFact = [
    t('web.gateway_health_latency'),
    view.tonPaysV2ResponseTime === undefined ? (
      <span className="muted small">
        {t(
          view.provider === 'TONPAYS_V2'
            ? 'web.gateway_health_tonpays_v2_no_response_samples'
            : 'web.gateway_health_latency_not_measured',
        )}
      </span>
    ) : (
      <span>
        {t('web.gateway_health_tonpays_v2_response_average')}{' '}
        <Num value={view.tonPaysV2ResponseTime.averageMs} />{' '}
        {t('web.gateway_health_tonpays_v2_response_maximum')}{' '}
        <Num value={view.tonPaysV2ResponseTime.maximumMs} />{' '}
        {t('web.gateway_health_tonpays_v2_milliseconds')} ·{' '}
        <Num value={view.tonPaysV2ResponseTime.responses} />{' '}
        {t('web.gateway_health_tonpays_v2_responses_since')}{' '}
        {formatTimestamp(view.tonPaysV2ResponseTime.windowStartedAt)}
      </span>
    ),
  ];

  if (single) {
    return (
      <>
        <div
          className="gwh-counts"
          role="group"
          aria-label={t('web.gateway_health_attempts_and_queues')}
        >
          <div className="gwh-count">
            <span>{t('web.gateway_health_attempts')}</span>
            <strong>{formatNumber(a.attemptsInWindow)}</strong>
          </div>
          {view.queues === null ? (
            <div className="gwh-count">
              <span>{t('web.gateway_health_attempts_failed')}</span>
              <strong>{formatNumber(a.attemptsWithProviderError)}</strong>
            </div>
          ) : (
            CARD_QUEUES.map(([queue, title]) => (
              <a
                key={queue}
                href={opsLinkFor(view.provider, range, queue)}
                onClick={onLink}
                className="gwh-count"
                data-alert={view.queues?.[queue] ? queue : undefined}
              >
                <span>{t(title)}</span>
                <strong>{formatNumber(view.queues?.[queue] ?? 0)}</strong>
                <Icon name="chevronLeft" size={14} />
              </a>
            ))
          )}
        </div>
        <div className="gwh-bottom">
          <Disclosure
            className="gwh-drill"
            summary={
              <>
                {t('web.gateway_health_details_title')}
                {view.openConditions.length > 0 && (
                  <Badge tone="warn">
                    {formatNumber(view.openConditions.length)} {t('web.gateway_health_open_alerts')}
                  </Badge>
                )}
              </>
            }
          >
            <div className="gwh-fact-groups">
              <FactGroup
                title={t('web.gateway_health_connection')}
                items={[...configuration, latency]}
              />
              <FactGroup title={t('web.gateway_health_invoices')} items={events} />
              <FactGroup
                title={t('web.gateway_health_operations')}
                items={[...totals, ...operations]}
              />
              {extraFacts.length > 0 && (
                <FactGroup title={t('web.gateway_health_callbacks')} items={extraFacts} />
              )}
            </div>
          </Disclosure>
          {view.queues !== null && (
            <a href={opsLinkFor(view.provider, range)} className="btn sm" onClick={onLink}>
              {t('web.gateway_health_open_ops')}
              <Icon name="chevronLeft" size={14} />
            </a>
          )}
        </div>
      </>
    );
  }
  return (
    <Card
      title={single ? t('web.payment_method_health') : (label ?? t(PROVIDER_LABELS[view.provider]))}
      actions={<Badge tone={STATE_TONES[view.state]}>{t(STATE_LABELS[view.state])}</Badge>}
    >
      {compact && (
        <div className="pgw-pulse">
          <div>
            <small>{t('web.gateway_health_attempts_word')}</small>
            <strong>{formatNumber(a.attemptsInWindow)}</strong>
          </div>
          <div>
            <small>{t('web.gateway_health_provider_error')}</small>
            <strong>{formatNumber(a.attemptsWithProviderError)}</strong>
          </div>
          <div>
            <small>
              {view.queues ? t('web.word_waiting') : t('web.gateway_health_open_alerts')}
            </small>
            <strong>{formatNumber(view.queues?.PENDING ?? view.openConditions.length)}</strong>
          </div>
        </div>
      )}
      <HealthDetails compact={compact}>
        <KV
          items={[...configuration, ...events, ...totals, ...extraFacts, ...operations, latency]}
        />
        {view.queues !== null && (
          <div className="filter-row gh-links">
            <span className="muted small">{t('web.gateway_health_queues')}:</span>
            {CARD_QUEUES.map(([queue, label]) => (
              <a key={queue} href={opsLinkFor(view.provider, range, queue)} onClick={onLink}>
                {t(label)} <Num value={view.queues?.[queue] ?? 0} />
              </a>
            ))}
          </div>
        )}
      </HealthDetails>
      <div className="form-actions gh-links">
        {/* The route's OWN view (item 8), not the top of a page listing every route. */}
        {!single && (
          <a href={paymentMethodPath(view.provider)} onClick={onLink}>
            {t('web.gateway_health_open_config')}
          </a>
        )}
        {/* The route's payments only for a viewer who may read them (Codex review of #160). */}
        {view.queues !== null && (
          <a href={opsLinkFor(view.provider, range)} onClick={onLink}>
            {t('web.gateway_health_open_ops')}
          </a>
        )}
      </div>
    </Card>
  );
}

function tonPaysV2StatusFacts(
  counts: GatewayHealthView['tonPaysV2StatusCounts'],
): [string, ReactNode][] {
  if (counts === undefined) return [];
  const render = <Status extends string>(
    rows: readonly { status: Status; count: number }[],
    label: (status: Status) => WebKey,
  ) =>
    rows.length === 0 ? (
      t('web.gateway_health_tonpays_v2_no_status_rows')
    ) : (
      <span>
        {rows.map((row) => (
          <Badge key={row.status} tone="neutral">
            {t(label(row.status))} <Num value={row.count} />
          </Badge>
        ))}
      </span>
    );
  return [
    [
      t('web.gateway_health_tonpays_v2_invoice_counts'),
      render(
        counts.invoices,
        (status) =>
          PROVIDER_STATUS_LABELS[status] ?? 'web.gateway_health_tonpays_v2_status_unobserved',
      ),
    ],
    [
      t('web.gateway_health_tonpays_v2_payout_counts'),
      render(counts.payouts, (status) => TONPAYS_V2_REFUND_LABELS[status]),
    ],
  ];
}

function tonPaysV2CallbackFacts(
  callbacks: GatewayHealthView['tonPaysV2Callbacks'],
  traffic: GatewayHealthView['tonPaysV2Traffic'],
): [string, ReactNode][] {
  const facts: [string, ReactNode][] = [];
  if (callbacks !== undefined) {
    facts.push(
      [
        t('web.gateway_health_tonpays_v2_authenticated_callbacks'),
        <Num value={callbacks.authenticatedUnique} />,
      ],
      [t('web.gateway_health_tonpays_v2_last_callback'), when(callbacks.lastAcceptedAt)],
      [
        t('web.gateway_health_tonpays_v2_callbacks_waiting'),
        <Num value={callbacks.awaitingInquiry} />,
      ],
      [t('web.gateway_health_tonpays_v2_callbacks_review'), <Num value={callbacks.needsReview} />],
    );
  }
  if (traffic !== undefined) {
    facts.push(
      [t('web.gateway_health_tonpays_v2_traffic_hour'), when(traffic.windowStartedAt)],
      [t('web.gateway_health_tonpays_v2_traffic_accepted'), <Num value={traffic.accepted} />],
      [t('web.gateway_health_tonpays_v2_traffic_invalid'), <Num value={traffic.invalid} />],
      [t('web.gateway_health_tonpays_v2_traffic_duplicate'), <Num value={traffic.duplicate} />],
    );
  } else if (callbacks !== undefined) {
    facts.push([
      t('web.gateway_health_tonpays_v2_other_callbacks'),
      t('web.gateway_health_tonpays_v2_callbacks_not_counted'),
    ]);
  }
  return facts;
}

function HealthDetails({ compact, children }: { compact: boolean; children: ReactNode }) {
  return compact ? (
    <Disclosure className="pgw-health-detail" summary={t('web.gateway_health_details')}>
      {children}
    </Disclosure>
  ) : (
    <>{children}</>
  );
}

export function GatewayHealthPanel({
  route,
  denied,
  provider,
}: {
  route: Route;
  denied: boolean;
  /** One route's health, on that route's own view; every route's when unset. */
  provider?: PaymentGatewayProvider;
}) {
  const onLink = useLinkHandler();
  const range = healthRangeOf(route.query.get('range'));
  const health = useQuery({
    queryKey: ['gateway-health', range],
    queryFn: () => fetchGatewayHealth(range === null ? {} : { range }),
    enabled: !denied,
  });
  // The same one report for both, filtered here: no second endpoint to disagree with it.
  const shown =
    health.data === undefined
      ? []
      : provider === undefined
        ? health.data.gateways
        : health.data.gateways.filter((view) => view.provider === provider);
  const picker = (
    <ChipGroup
      label={t('web.gateway_health_range')}
      value={range ?? 'ALL'}
      onChange={(next) => setQuery(route, 'range', next === 'LAST_7_DAYS' ? null : next)}
      items={[
        ...RANGES.map(([id, label]) => ({ id, label: t(label) })),
        { id: 'ALL', label: t('web.gateway_health_range_all') },
      ]}
    />
  );
  if (provider !== undefined) {
    const row = shown[0];
    return (
      <Card
        className="gwh-health"
        title={
          <span className="gwh-title">
            {t('web.payment_method_health')}
            {row && (
              <Badge dot tone={STATE_TONES[row.state]}>
                {t(STATE_LABELS[row.state])}
              </Badge>
            )}
          </span>
        }
        actions={picker}
      >
        <StateSwitch query={health} denied={denied}>
          {row === undefined ? (
            <Empty title={t('web.gateway_health_empty')} />
          ) : (
            <>
              {health.data?.withheld.includes('PAYMENTS') && (
                <Banner tone="info">{t('web.gateway_health_queues_withheld')}</Banner>
              )}
              <HealthCard view={row} single range={range} onLink={onLink} />
            </>
          )}
        </StateSwitch>
      </Card>
    );
  }
  return (
    <>
      <div className="filter-row">{picker}</div>
      <StateSwitch query={health} denied={denied}>
        {health.data === undefined ? null : shown.length === 0 ? (
          <Empty title={t('web.gateway_health_empty')} />
        ) : (
          <>
            {health.data.withheld.includes('PAYMENTS') && (
              <Banner tone="info">{t('web.gateway_health_queues_withheld')}</Banner>
            )}
            <div className={!provider ? 'pgw-health' : 'pgw-health-original'}>
              {shown.map((view) => (
                <HealthCard
                  key={view.provider}
                  view={view}
                  range={range}
                  onLink={onLink}
                  single={provider !== undefined}
                />
              ))}
            </div>
          </>
        )}
      </StateSwitch>
    </>
  );
}

/**
 * The payment routes page with its two tabs: the existing configuration, and health. The tab
 * is in the URL (`?tab=health`), so a link and a reload land where the operator was.
 */
export function PaymentGatewaysTabbedPage({
  route,
  denied,
  mayEdit,
  maySettingsEdit = false,
  maySettingsView = false,
  mayViewCards = false,
}: {
  route: Route;
  denied: boolean;
  mayEdit: boolean;
  /** Round 6: the FX section's per-source switches are registry settings. */
  maySettingsEdit?: boolean;
  maySettingsView?: boolean;
  /**
   * Item 7: the card-to-card cards live on that method's own view, and an operator who may
   * read or manage the cards but not the routes (`payments.accounts.*` without
   * `payments.gateways.view`) is sent there from the list — never shown a refusal with no
   * way on to the part of the page they ARE allowed.
   */
  mayViewCards?: boolean;
}) {
  const onLink = useLinkHandler();
  // The wallet's button has no route of its own in the list, so its view is one menu away.
  const walletLink = maySettingsView ? (
    <PageMoreMenu
      items={[
        {
          key: 'wallet-appearance',
          label: `${t('web.payment_method_wallet')} · ${t('web.payment_appearance_title')}`,
          icon: 'wallet',
          onSelect: () => navigate(WALLET_PAYMENT_METHOD_PATH),
        },
      ]}
    />
  ) : null;
  if (denied && (mayViewCards || maySettingsView)) {
    return (
      <>
        <PageHead title={t('web.payment_gateways_title')} actions={walletLink} />
        <Card title={t('web.payment_gateway_provider_manual_transfer')}>
          <p className="muted small">{t('web.payment_method_cards_only_hint')}</p>
          <div className="form-actions">
            <a className="btn primary" href={CARD_TO_CARD_PATH} onClick={onLink}>
              {t('web.payment_method_open')}
            </a>
          </div>
        </Card>
        {maySettingsView && (
          <Card title={t('web.payment_appearance_title')}>
            <div className="form-actions">
              {PAYMENT_GATEWAY_PROVIDERS.filter((provider) => provider !== 'MANUAL_TRANSFER').map(
                (provider) => (
                  <a
                    key={provider}
                    className="btn sm"
                    href={paymentMethodPath(provider)}
                    onClick={onLink}
                  >
                    {t(PROVIDER_LABELS[provider])}
                  </a>
                ),
              )}
            </div>
          </Card>
        )}
      </>
    );
  }
  const tab: GatewaysTab = route.query.get('tab') === 'health' ? 'health' : 'config';
  const tabs = (
    <Tabs<GatewaysTab>
      panelId="gateways-panel"
      value={tab}
      onChange={(next) =>
        setQueries(route, [
          ['tab', next === 'config' ? null : next],
          ['range', null],
        ])
      }
      items={[
        { id: 'config', label: t('web.gateway_tab_config') },
        { id: 'health', label: t('web.gateway_tab_health') },
      ]}
    />
  );
  if (tab === 'config') {
    return (
      <>
        <PaymentGatewaysPage
          denied={denied}
          mayEdit={mayEdit}
          maySettingsEdit={maySettingsEdit}
          tabs={tabs}
          listActions={walletLink}
          panel={{ id: 'gateways-panel', labelledBy: 'gateways-panel-tab-config' }}
        />
      </>
    );
  }
  // The same head as the configuration tab, so the tab strip does not move between them.
  return (
    <>
      <PageHead title={t('web.payment_gateways_title')} actions={walletLink} />
      {tabs}
      <TabPanel id="gateways-panel" labelledBy="gateways-panel-tab-health">
        <GatewayHealthPanel route={route} denied={denied} />
      </TabPanel>
    </>
  );
}
