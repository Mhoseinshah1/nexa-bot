import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ATTRIBUTION_WINDOW_MAX_HOURS,
  GROWTH_RETENTION_MAX_DAYS,
  RECOVERY_CAP_MAX_DAYS,
  RECOVERY_KINDS,
  type CampaignLink,
  type FunnelStage,
  type GrowthReport,
  type GrowthSettings,
  type RecoveryKind,
} from '@nexa/contracts';
import {
  createCampaignLink,
  fetchBots,
  fetchCampaignLinks,
  fetchGrowthReport,
  fetchGrowthSettings,
  saveGrowthSettings,
  setCampaignLink,
  type ReportRangeSelection,
} from '../api/client';
import { errorText } from '../error-text';
import { formatNumber, formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { rangeIsComplete } from '../report-view';
import { useSubmissionKey } from '../submission-key';
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  DataTable,
  Empty,
  Field,
  Input,
  Ltr,
  Money,
  Select,
  StateSwitch,
  useToast,
  useUnsavedChanges,
  type Column,
  Disclosure,
} from '../ui/kit';
import { ErrorRef } from '../ui/technical-details';

const STAGES: Readonly<Record<FunnelStage, WebKey>> = {
  ENTRY: 'web.growth_stage_entry',
  PRODUCT_VIEW: 'web.growth_stage_view',
  PLAN_SELECTED: 'web.growth_stage_selected',
  QUOTE_CREATED: 'web.growth_stage_quote',
  CHECKOUT_ENTERED: 'web.growth_stage_checkout',
  PAYMENT_STARTED: 'web.growth_stage_payment',
  PAYMENT_CONFIRMED: 'web.growth_stage_paid',
  FULFILLED: 'web.growth_stage_fulfilled',
  ABANDONED: 'web.growth_stage_abandoned',
};
const KINDS: Readonly<Record<RecoveryKind, WebKey>> = {
  SELECTION: 'web.growth_recovery_selection',
  CHECKOUT: 'web.growth_recovery_checkout',
  EXPIRED: 'web.growth_recovery_expired',
  INACTIVE: 'web.growth_recovery_inactive',
};

/** W09, W10, W11, for the owner: what happened, the campaign links, and what is switched on. */
export function GrowthTab({
  selection,
  mayEdit,
}: {
  selection: ReportRangeSelection;
  mayEdit: boolean;
}) {
  const report = useQuery({
    queryKey: ['growth', 'report', selection],
    queryFn: ({ signal }) => fetchGrowthReport(selection, signal),
    enabled: rangeIsComplete(selection),
  });
  const settings = useQuery({ queryKey: ['growth', 'settings'], queryFn: fetchGrowthSettings });
  return (
    <>
      <StateSwitch query={report}>
        {report.data !== undefined && (
          <>
            <Funnel funnel={report.data.funnel} />
            <Campaigns campaigns={report.data.campaigns} />
          </>
        )}
      </StateSwitch>
      <Links mayEdit={mayEdit} />
      <StateSwitch query={settings}>
        {settings.data !== undefined && (
          <Settings key={settings.data.version} saved={settings.data} mayEdit={mayEdit} />
        )}
      </StateSwitch>
    </>
  );
}

function Since({ at, off }: { at: string | null; off: string }) {
  return (
    <p className="muted small">
      {at === null ? off : t('web.growth_collecting_since').replace('{at}', formatTimestamp(at))}
    </p>
  );
}

function Funnel({ funnel }: { funnel: GrowthReport['funnel'] }) {
  type Row = GrowthReport['funnel']['stages'][number];
  const columns: readonly Column<Row>[] = [
    { key: 'stage', header: t('web.growth_col_stage'), render: (r) => t(STAGES[r.stage]) },
    {
      key: 'customers',
      header: t('web.growth_col_customers'),
      render: (r) => formatNumber(r.customers),
      align: 'end',
    },
    {
      key: 'orders',
      header: t('web.growth_col_orders'),
      render: (r) => (r.orders === null ? '—' : formatNumber(r.orders)),
      align: 'end',
    },
  ];
  return (
    <Card title={t('web.growth_funnel_title')} hint={t('web.growth_funnel_hint')}>
      <Since at={funnel.collectingSince} off={t('web.growth_funnel_off')} />
      {funnel.from === null || funnel.to === null ? (
        funnel.collectingSince !== null && <Empty title={t('web.growth_funnel_before')} />
      ) : (
        <>
          <p className="muted small">
            {t('web.growth_counted_range')
              .replace('{from}', formatTimestamp(funnel.from))
              .replace('{to}', formatTimestamp(funnel.to))}
          </p>
          <DataTable
            stack="labelled"
            columns={columns}
            rows={funnel.stages}
            rowKey={(r) => r.stage}
            caption={t('web.growth_funnel_title')}
          />
        </>
      )}
    </Card>
  );
}

function Campaigns({ campaigns }: { campaigns: GrowthReport['campaigns'] }) {
  type Row = GrowthReport['campaigns']['links'][number];
  const number = (key: string, header: WebKey, value: (r: Row) => number): Column<Row> => ({
    key,
    header: t(header),
    render: (r) => formatNumber(value(r)),
    align: 'end',
  });
  const columns: readonly Column<Row>[] = [
    { key: 'name', header: t('web.growth_col_link'), render: (r) => r.name },
    number('visitors', 'web.growth_col_visitors', (r) => r.visitors),
    number('buyers', 'web.growth_col_buyers', (r) => r.buyers),
    number('orders', 'web.growth_col_orders', (r) => r.orders),
    {
      key: 'revenue',
      header: t('web.growth_col_revenue'),
      render: (r) =>
        r.revenue.length === 0
          ? '—'
          : r.revenue.map((one) => (
              <div key={one.currency}>
                <Money value={one} />
              </div>
            )),
      align: 'end',
    },
    number('refunded', 'web.growth_col_refunded', (r) => r.refundedOrders),
  ];
  return (
    <Card
      title={t('web.growth_campaigns_title')}
      hint={t('web.growth_campaigns_hint')}
      actions={
        campaigns.windowHours !== null ? (
          <span className="gp-period">
            {t('web.growth_attribution_window').replace(
              '{hours}',
              formatNumber(campaigns.windowHours),
            )}
          </span>
        ) : undefined
      }
    >
      <Disclosure
        className="gp-attribution"
        size="sm"
        defaultOpen={campaigns.collectingSince === null}
        summary={t('web.growth_attribution_basis')}
      >
        <Since at={campaigns.collectingSince} off={t('web.growth_campaigns_off')} />
        <p className="muted small">{t('web.growth_not_incremental')}</p>
      </Disclosure>
      {campaigns.links.length === 0 ? (
        <Empty title={t('web.growth_links_empty')} />
      ) : (
        <DataTable
          stack="labelled"
          columns={columns}
          rows={campaigns.links}
          rowKey={(r) => r.linkId}
          caption={t('web.growth_campaigns_title')}
        />
      )}
    </Card>
  );
}

function Links({ mayEdit }: { mayEdit: boolean }) {
  const queries = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const [name, setName] = useState('');
  const [botId, setBotId] = useState('');
  const links = useQuery({ queryKey: ['growth', 'links'], queryFn: fetchCampaignLinks });
  const bots = useQuery({ queryKey: ['bots'], queryFn: fetchBots, enabled: mayEdit, retry: false });
  const bot = botId === '' ? (bots.data?.bots[0]?.id ?? '') : botId;
  const done = () => {
    submission.settle();
    void queries.invalidateQueries({ queryKey: ['growth'] });
  };
  const create = useMutation({
    mutationFn: () => {
      const input = { botInstanceId: bot, name: name.trim() };
      return createCampaignLink({ ...input, idempotencyKey: submission.current(input) });
    },
    onSuccess: () => {
      done();
      setName('');
      notify({ tone: 'ok', message: t('web.growth_link_made') });
    },
    onError: (error) => submission.settleOn(error),
  });
  const toggle = useMutation({
    mutationFn: (link: CampaignLink) =>
      setCampaignLink(link.id, {
        active: !link.active,
        idempotencyKey: submission.current({ link: link.id, active: !link.active }),
      }),
    onSuccess: done,
    onError: (error) => submission.settleOn(error),
  });
  const failure = create.error ?? toggle.error;
  const url = (value: string | null) => (value === null ? '—' : <Ltr>{value}</Ltr>);
  const columns: readonly Column<CampaignLink>[] = [
    { key: 'name', header: t('web.growth_col_link'), render: (r) => r.name },
    { key: 'bot', header: t('web.growth_col_bot_url'), render: (r) => url(r.telegramUrl) },
    { key: 'app', header: t('web.growth_col_app_url'), render: (r) => url(r.miniAppUrl) },
    {
      key: 'status',
      header: t('web.addon_rate_status'),
      render: (r) => (
        <Badge tone={r.active ? 'ok' : 'neutral'}>
          {t(r.active ? 'web.addon_rate_on' : 'web.addon_rate_off')}
        </Badge>
      ),
    },
    {
      key: 'actions',
      header: '',
      render: (r) =>
        mayEdit && (
          <Button size="sm" disabled={toggle.isPending} onClick={() => toggle.mutate(r)}>
            {t(r.active ? 'web.growth_link_stop' : 'web.growth_link_start')}
          </Button>
        ),
    },
  ];
  return (
    <Card title={t('web.growth_links_title')} hint={t('web.growth_links_hint')}>
      <StateSwitch query={links}>
        {links.data !== undefined &&
          (links.data.links.length === 0 ? (
            <Empty title={t('web.growth_links_empty')} />
          ) : (
            <DataTable
              stack="labelled"
              columns={columns}
              rows={links.data.links}
              rowKey={(r) => r.id}
              caption={t('web.growth_links_title')}
            />
          ))}
      </StateSwitch>
      {mayEdit && (
        <div className="form-grid">
          <Field label={t('web.growth_link_name')} htmlFor="growth-link-name">
            <Input
              id="growth-link-name"
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label={t('web.growth_link_bot')} htmlFor="growth-link-bot">
            <Select
              id="growth-link-bot"
              value={bot}
              onChange={(event) => setBotId(event.target.value)}
            >
              {(bots.data?.bots ?? []).map((one) => (
                <option key={one.id} value={one.id}>
                  {one.username}
                </option>
              ))}
            </Select>
          </Field>
          <Button
            icon="plus"
            disabled={create.isPending || name.trim() === '' || bot === ''}
            onClick={() => create.mutate()}
          >
            {t('web.growth_link_new')}
          </Button>
        </div>
      )}
      {failure !== null && (
        <Banner tone="danger">
          {errorText(failure)}
          <ErrorRef error={failure} />
        </Banner>
      )}
    </Card>
  );
}

interface Form {
  readonly funnelEnabled: boolean;
  readonly attributionEnabled: boolean;
  readonly recoveryEnabled: boolean;
  readonly retentionDays: string;
  readonly attributionWindowHours: string;
  readonly recoveryMaxMessages: string;
  readonly recoveryPerDays: string;
  readonly rules: Readonly<
    Record<
      RecoveryKind,
      {
        readonly enabled: boolean;
        readonly digitalBot: boolean;
        readonly digitalMiniApp: boolean;
        readonly digitalWeb: boolean;
        readonly delay: string;
        readonly window: string;
      }
    >
  >;
}

const text = (value: number | null | undefined) => (value == null ? '' : String(value));
const formOf = (saved: GrowthSettings): Form => ({
  funnelEnabled: saved.funnelEnabled,
  attributionEnabled: saved.attributionEnabled,
  recoveryEnabled: saved.recoveryEnabled,
  retentionDays: text(saved.retentionDays),
  attributionWindowHours: text(saved.attributionWindowHours),
  recoveryMaxMessages: text(saved.recoveryMaxMessages),
  recoveryPerDays: text(saved.recoveryPerDays),
  rules: Object.fromEntries(
    RECOVERY_KINDS.map((kind) => {
      const rule = saved.rules.find((one) => one.kind === kind);
      return [
        kind,
        {
          enabled: rule?.enabled ?? false,
          digitalBot: rule?.digitalBot ?? false,
          digitalMiniApp: rule?.digitalMiniApp ?? false,
          digitalWeb: rule?.digitalWeb ?? false,
          delay: text(rule?.delayMinutes),
          window: text(rule?.windowMinutes),
        },
      ];
    }),
  ) as Form['rules'],
});

/** Empty is "not decided", which is allowed; anything that is not a whole number is not. */
function whole(raw: string, max: number): number | null | undefined {
  if (raw.trim() === '') return null;
  const value = /^[1-9][0-9]{0,6}$/u.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
  return value <= max ? value : undefined;
}

function Settings({ saved, mayEdit }: { saved: GrowthSettings; mayEdit: boolean }) {
  const queries = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const [form, setForm] = useState<Form>(() => formOf(saved));
  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(saved));
  useUnsavedChanges(dirty);

  const retentionDays = whole(form.retentionDays, GROWTH_RETENTION_MAX_DAYS);
  const attributionWindowHours = whole(form.attributionWindowHours, ATTRIBUTION_WINDOW_MAX_HOURS);
  const recoveryMaxMessages = whole(form.recoveryMaxMessages, RECOVERY_CAP_MAX_DAYS);
  const recoveryPerDays = whole(form.recoveryPerDays, RECOVERY_CAP_MAX_DAYS);
  const rules = RECOVERY_KINDS.map((kind) => {
    const { enabled, digitalBot, digitalMiniApp, digitalWeb, delay, window } = form.rules[kind];
    return {
      kind,
      enabled,
      ...(digitalBot ? { digitalBot: true } : {}),
      ...(digitalMiniApp ? { digitalMiniApp: true } : {}),
      ...(digitalWeb ? { digitalWeb: true } : {}),
      delayMinutes: whole(delay, 525_600),
      windowMinutes: whole(window, 525_600),
    };
  });
  // A rule with neither time stated is simply not configured; half of one is a mistake.
  const stated = rules.flatMap(({ delayMinutes, windowMinutes, ...rule }) =>
    typeof delayMinutes === 'number' && typeof windowMinutes === 'number'
      ? [{ ...rule, delayMinutes, windowMinutes }]
      : [],
  );
  const problem: WebKey | null =
    [retentionDays, attributionWindowHours, recoveryMaxMessages, recoveryPerDays].includes(
      undefined,
    ) ||
    rules.some(
      (rule) =>
        !stated.some((one) => one.kind === rule.kind) &&
        (rule.enabled ||
          rule.digitalBot ||
          rule.digitalWeb ||
          rule.digitalMiniApp ||
          rule.delayMinutes !== null ||
          rule.windowMinutes !== null),
    )
      ? 'web.growth_problem_number'
      : (form.funnelEnabled || form.attributionEnabled) && retentionDays === null
        ? 'web.growth_problem_retention'
        : form.attributionEnabled && attributionWindowHours === null
          ? 'web.growth_problem_window'
          : form.recoveryEnabled && (recoveryMaxMessages === null || recoveryPerDays === null)
            ? 'web.growth_problem_cap'
            : form.recoveryEnabled &&
                !stated.some(
                  (rule) =>
                    rule.enabled || rule.digitalBot || rule.digitalMiniApp || rule.digitalWeb,
                )
              ? 'web.growth_problem_rules'
              : null;

  const save = useMutation({
    mutationFn: () => {
      const input = {
        funnelEnabled: form.funnelEnabled,
        attributionEnabled: form.attributionEnabled,
        recoveryEnabled: form.recoveryEnabled,
        retentionDays: retentionDays ?? null,
        attributionWindowHours: attributionWindowHours ?? null,
        recoveryMaxMessages: recoveryMaxMessages ?? null,
        recoveryPerDays: recoveryPerDays ?? null,
        rules: stated,
        version: saved.version,
      };
      return saveGrowthSettings({ ...input, idempotencyKey: submission.current(input) });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.growth_saved') });
      void queries.invalidateQueries({ queryKey: ['growth'] });
    },
    onError: (error) => submission.settleOn(error),
  });

  const figure = (
    id: 'retentionDays' | 'attributionWindowHours' | 'recoveryMaxMessages' | 'recoveryPerDays',
    label: WebKey,
  ) => (
    <Field label={t(label)} htmlFor={`growth-${id}`}>
      <Input
        id={`growth-${id}`}
        dir="ltr"
        inputMode="numeric"
        disabled={!mayEdit}
        value={form[id]}
        onChange={(event) => setForm({ ...form, [id]: event.target.value })}
      />
    </Field>
  );
  const toggle = (
    id: 'funnelEnabled' | 'attributionEnabled' | 'recoveryEnabled',
    label: WebKey,
  ): ReactNode => (
    <Checkbox
      label={t(label)}
      checked={form[id]}
      disabled={!mayEdit}
      onChange={(checked) => setForm({ ...form, [id]: checked })}
    />
  );
  return (
    <Card title={t('web.growth_settings_title')} hint={t('web.growth_settings_hint')}>
      {toggle('funnelEnabled', 'web.growth_funnel_enable')}
      {toggle('attributionEnabled', 'web.growth_attribution_enable')}
      <div className="form-grid">
        {figure('retentionDays', 'web.growth_retention_days')}
        {figure('attributionWindowHours', 'web.growth_window_hours')}
      </div>
      {toggle('recoveryEnabled', 'web.growth_recovery_enable')}
      <p className="muted small">{t('web.growth_recovery_hint')}</p>
      <div className="form-grid">
        {figure('recoveryMaxMessages', 'web.growth_cap_messages')}
        {figure('recoveryPerDays', 'web.growth_cap_days')}
      </div>
      {RECOVERY_KINDS.map((kind) => {
        const rule = form.rules[kind];
        const set = (change: Partial<typeof rule>) =>
          setForm({ ...form, rules: { ...form.rules, [kind]: { ...rule, ...change } } });
        return (
          <div className="form-grid" key={kind}>
            <strong>{t(KINDS[kind])}</strong>
            <Checkbox
              label={t('web.growth_vpn')}
              checked={rule.enabled}
              disabled={!mayEdit}
              onChange={(enabled) => set({ enabled })}
            />
            <Checkbox
              label={t('web.growth_digital_bot')}
              checked={rule.digitalBot}
              disabled={!mayEdit}
              onChange={(digitalBot) => set({ digitalBot })}
            />
            {kind !== 'SELECTION' && (
              <>
                <Checkbox
                  label={t('web.growth_digital_mini')}
                  checked={rule.digitalMiniApp}
                  disabled={!mayEdit}
                  onChange={(digitalMiniApp) => set({ digitalMiniApp })}
                />
                <Checkbox
                  label={t('web.growth_digital_web')}
                  checked={rule.digitalWeb}
                  disabled={!mayEdit}
                  onChange={(digitalWeb) => set({ digitalWeb })}
                />
              </>
            )}
            {(['delay', 'window'] as const).map((part) => (
              <Field
                key={part}
                label={t(part === 'delay' ? 'web.growth_rule_delay' : 'web.growth_rule_window')}
                htmlFor={`growth-${kind}-${part}`}
              >
                <Input
                  id={`growth-${kind}-${part}`}
                  dir="ltr"
                  inputMode="numeric"
                  disabled={!mayEdit}
                  value={rule[part]}
                  onChange={(event) => set({ [part]: event.target.value })}
                />
              </Field>
            ))}
          </div>
        );
      })}
      {problem !== null && <Banner tone="warn">{t(problem)}</Banner>}
      {save.error !== null && (
        <Banner tone="danger">
          {errorText(save.error)}
          <ErrorRef error={save.error} />
        </Banner>
      )}
      {mayEdit && (
        <Button
          variant="primary"
          disabled={!dirty || problem !== null || save.isPending}
          onClick={() => save.mutate()}
        >
          {t('web.growth_save')}
        </Button>
      )}
    </Card>
  );
}
