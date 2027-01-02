import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  INCIDENT_SNOOZE_MINUTES,
  SUPPORT_INSTRUCTION_KINDS,
  SUPPORT_OPS_SETTING_KEYS,
  type FollowupView,
  type OpsOverview,
  type OpsSimulation,
  type SupportInstructionKind,
  type SupportAiTopic,
  type SupportTarget,
  type SupportThreadChannel,
} from '@nexa/contracts';
import {
  actOnIncident,
  approveFollowup,
  cancelFollowup,
  fetchAffected,
  fetchFollowup,
  fetchInstructions,
  fetchOpsReport,
  fetchSettings,
  fetchTargetAliases,
  fetchWhy,
  previewFollowup,
  removeTargetAlias,
  reviewIncident,
  saveSetting,
  saveTargetAlias,
  simulateReplies,
  withdrawInstruction,
} from '../api/client';
import { confirmedCount } from '../digits';
import { formatNumber, formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { navigate, useLinkHandler } from '../router';
import { useSubmissionKey } from '../submission-key';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { messageFor } from './settings';
import { ASSIST_TOPIC_LABELS } from './support-assist';
import {
  Badge,
  Banner,
  Button,
  Card,
  Empty,
  Field,
  Input,
  KV,
  Num,
  Select,
  StateSwitch,
  Stat,
  Textarea,
  ToggleRow,
  useToast,
  type Tone,
} from '../ui/kit';

/** A catalogue sentence with its values. Numbers are drawn in Persian digits. */
export function fill(key: WebKey, values: Readonly<Record<string, string | number>>): string {
  return Object.entries(values).reduce(
    (text, [name, value]) =>
      text.replace(`{${name}}`, typeof value === 'number' ? value.toLocaleString('fa-IR') : value),
    t(key),
  );
}
const SNOOZE_LABELS: Readonly<Record<30 | 60 | 180, WebKey>> = {
  30: 'web.ops_snooze_30',
  60: 'web.ops_snooze_60',
  180: 'web.ops_snooze_180',
};
const PERIOD_LABELS: Readonly<Record<1 | 7 | 30, WebKey>> = {
  1: 'web.ops_period_1',
  7: 'web.ops_period_7',
  30: 'web.ops_period_30',
};
const topicLabel = (topic: string) =>
  topic in ASSIST_TOPIC_LABELS
    ? t(ASSIST_TOPIC_LABELS[topic as SupportAiTopic])
    : t('web.ops_unknown');

/** One write with its toast, its refresh and no second press while it runs. */
function useAction(refresh: readonly string[]) {
  const queries = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (work: () => Promise<unknown>) => work(),
    retry: false,
    onSuccess: async () => {
      toast({ tone: 'ok', message: t('web.ops_done') });
      await Promise.all(refresh.map((key) => queries.invalidateQueries({ queryKey: [key] })));
    },
    onError: (error) => {
      toast({ tone: 'danger', message: messageFor(error), error });
      void Promise.all(refresh.map((key) => queries.invalidateQueries({ queryKey: [key] })));
    },
  });
}

// --- counters and the store's pause --------------------------------------------------------

export function Counters({
  info,
  onOpen,
}: {
  info: OpsOverview;
  onOpen: (tab: 'incidents' | 'rules') => void;
}) {
  const { counts } = info;
  const rows: readonly [WebKey, number, Tone, 'incidents' | 'rules' | null][] = [
    [
      'web.ops_count_incidents',
      counts.incidents,
      counts.incidents ? 'danger' : 'neutral',
      'incidents',
    ],
    ['web.ops_count_review', counts.reviewDue, counts.reviewDue ? 'warn' : 'neutral', 'incidents'],
    ['web.ops_count_waiting', counts.waiting, counts.waiting ? 'warn' : 'neutral', 'incidents'],
    ['web.ops_count_rules', counts.instructions, 'neutral', 'rules'],
    ['web.ops_count_pending', counts.pending, counts.pending ? 'info' : 'neutral', null],
  ];
  return (
    <ul className="ops-counters" aria-label={t('web.ops_counts')}>
      {rows.map(([label, value, tone, tab]) => (
        <li key={label}>
          {tab === null ? (
            <span className="ops-counter">
              <span>{t(label)}</span>
              <Badge tone={tone}>
                <Num value={value} />
              </Badge>
            </span>
          ) : (
            <button type="button" className="ops-counter" onClick={() => onOpen(tab)}>
              <span>{t(label)}</span>
              <Badge tone={tone}>
                <Num value={value} />
              </Badge>
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function PauseCard({ paused, mayEdit }: { paused: boolean; mayEdit: boolean }) {
  const toast = useToast();
  const queries = useQueryClient();
  const submission = useSubmissionKey();
  const save = useMutation({
    mutationFn: async ({ value, idempotencyKey }: { value: boolean; idempotencyKey: string }) => {
      const key = SUPPORT_OPS_SETTING_KEYS.automationPaused;
      const current = (await fetchSettings()).settings.find((one) => one.key === key);
      await saveSetting({
        key,
        value,
        expectedVersion: current?.version ?? null,
        idempotencyKey,
      });
    },
    retry: false,
    onSuccess: () => {
      submission.settle();
      return queries.invalidateQueries({ queryKey: ['incident-assistant'] });
    },
    onError: (error) => {
      submission.settleOn(error);
      toast({ tone: 'danger', message: messageFor(error), error });
    },
  });
  if (!mayEdit) return paused ? <Banner tone="warn">{t('web.ops_paused')}</Banner> : null;
  return (
    <ToggleRow
      title={t('web.ops_pause')}
      description={t('web.ops_pause_hint')}
      checked={paused}
      danger
      disabled={save.isPending}
      onChange={(value) => save.mutate({ value, idempotencyKey: submission.current({ value }) })}
    />
  );
}

const dollars = (micros: string) => `$${(Number(micros) / 1_000_000).toFixed(2)}`;
export function BudgetCard({ budget }: { budget: OpsOverview['budget'] }) {
  if (budget === null) return <p className="muted small">{t('web.ops_rules_only')}</p>;
  return (
    <div className="stack">
      {budget.warning && <Banner tone="warn">{t('web.ops_budget_warning')}</Banner>}
      <KV
        items={[
          [
            t('web.ops_budget_day'),
            <bdi key="d" dir="ltr">
              {dollars(budget.dayMicros)} / {dollars(budget.dayLimitMicros)}
            </bdi>,
          ],
          [
            t('web.ops_budget_month'),
            <bdi key="m" dir="ltr">
              {dollars(budget.monthMicros)} / {dollars(budget.monthLimitMicros)}
            </bdi>,
          ],
          ...(budget.shadow === null
            ? []
            : [
                [
                  t('web.ops_shadow'),
                  <bdi key="s" dir="ltr">
                    {formatNumber(budget.shadow.agreed)} / {formatNumber(budget.shadow.compared)}
                  </bdi>,
                ] satisfies [ReactNode, ReactNode],
              ]),
        ]}
      />
    </div>
  );
}

// --- incidents, affected customers and follow-up ----------------------------------------------

type ReviewedIncident = Pick<OpsOverview['incidents'][number], 'id' | 'title' | 'version'>;

export function IncidentsPanel({
  info,
  mayManage,
  mayNotify,
}: {
  info: OpsOverview;
  mayManage: boolean;
  mayNotify: boolean;
}) {
  const [resolved, setResolved] = useState<ReviewedIncident | null>(null);
  if (info.incidents.length === 0 && resolved === null)
    return (
      <Empty
        title={t('web.ops_incidents_empty')}
        hint={t('web.ops_incidents_empty_hint')}
        icon="activity"
      />
    );
  return (
    <div className="stack">
      {resolved !== null && mayNotify && (
        <Followup key={resolved.id} incidentId={resolved.id} incidentTitle={resolved.title} />
      )}
      {info.incidents.map((incident) => (
        <IncidentCard
          key={incident.id}
          incident={incident}
          mayManage={mayManage}
          onResolved={setResolved}
        />
      ))}
    </div>
  );
}

function IncidentCard({
  incident,
  mayManage,
  onResolved,
}: {
  incident: OpsOverview['incidents'][number];
  mayManage: boolean;
  onResolved: (reviewed: ReviewedIncident) => void;
}) {
  const [minutes, setMinutes] = useState<30 | 60 | 180>(60);
  // The overview refreshes in the background. Only resolve the version the operator saw.
  const [asking, setAsking] = useState<ReviewedIncident | null>(null);
  const [open, setOpen] = useState(false);
  const act = useAction(['incident-assistant', 'incidents', 'affected']);
  const resolution = useSubmissionKey();
  const review = (action: 'STILL_ACTIVE' | 'SNOOZE') =>
    act.mutate(() =>
      reviewIncident(incident.id, { expectedVersion: incident.version, action, minutes }),
    );
  return (
    <Card
      title={<bdi>{incident.title}</bdi>}
      actions={incident.due ? <Badge tone="warn">{t('web.ops_review_due')}</Badge> : null}
    >
      <div className="stack">
        <KV
          items={[
            [
              t('web.ops_review_at'),
              incident.reviewAt === null ? '—' : formatTimestamp(incident.reviewAt),
            ],
            [
              t('web.ops_count_waiting'),
              fill('web.ops_waiting_people', { count: incident.waiting }),
            ],
          ]}
        />
        {mayManage && (
          <div className="ops-actions">
            <Button
              variant="primary"
              disabled={act.isPending}
              onClick={() => review('STILL_ACTIVE')}
            >
              {t('web.ops_still_active')}
            </Button>
            <Button disabled={act.isPending} onClick={() => setAsking(incident)}>
              {t('web.ops_resolved')}
            </Button>
            <Button onClick={() => navigate(`/incidents/${incident.id}`)}>
              {t('web.ops_edit_incident')}
            </Button>
            <span className="ops-snooze">
              <Button disabled={act.isPending} onClick={() => review('SNOOZE')}>
                {t('web.ops_snooze')}
              </Button>
              <Select
                size="sm"
                aria-label={t('web.ops_snooze_for')}
                value={String(minutes)}
                onChange={(event) => setMinutes(Number(event.target.value) as 30)}
              >
                {INCIDENT_SNOOZE_MINUTES.map((value) => (
                  <option key={value} value={value}>
                    {t(SNOOZE_LABELS[value])}
                  </option>
                ))}
              </Select>
            </span>
          </div>
        )}
        <Button size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t('web.ops_affected')}
        </Button>
        {open && <Affected incidentId={incident.id} />}
      </div>
      {asking && (
        <ConfirmDialog
          title={t('web.ops_resolved')}
          question={fill('web.ops_resolve_confirm', { title: asking.title })}
          confirmLabel={t('web.ops_resolved')}
          cancelLabel={t('web.assistant_cancel')}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null);
            const command = { id: asking.id, expectedVersion: asking.version };
            const idempotencyKey = resolution.current(command);
            act.mutate(async () => {
              try {
                await actOnIncident({ ...command, action: 'resolve', idempotencyKey });
              } catch (error) {
                resolution.settleOn(error);
                throw error;
              }
              resolution.settle();
              onResolved(asking);
            });
          }}
        />
      )}
    </Card>
  );
}

const AFFECTED_TONES: Readonly<Record<string, Tone>> = {
  WAITING: 'warn',
  NOTIFIED: 'ok',
  RECOVERED: 'ok',
  FAILED: 'danger',
  UNKNOWN: 'warn',
  HUMAN_OWNED: 'info',
};
function Affected({ incidentId }: { incidentId: string }) {
  const onLink = useLinkHandler();
  const query = useQuery({
    queryKey: ['affected', incidentId],
    queryFn: () => fetchAffected(incidentId),
  });
  return (
    <StateSwitch query={query} denied={false}>
      {query.data && (
        <div className="stack">
          <p className="muted small">{t('web.ops_affected_hint')}</p>
          {query.data.earlier > 0 && (
            <Banner tone="info">{fill('web.ops_earlier', { count: query.data.earlier })}</Banner>
          )}
          {query.data.customers.length === 0 ? (
            <p className="muted">{t('web.ops_affected_empty')}</p>
          ) : (
            <ul className="ops-list">
              {query.data.customers.map((person) => (
                <li key={person.customerId + person.channel}>
                  <a href={`/customers/${person.customerId}`} onClick={onLink}>
                    <bdi>{person.label}</bdi>
                  </a>
                  <span className="muted small">{t(`web.ops_channel_${person.channel}`)}</span>
                  <Badge tone={AFFECTED_TONES[person.state] ?? 'neutral'}>
                    {t(`web.ops_state_${person.state}`)}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </StateSwitch>
  );
}

/** The second, separate approval. What is approved is this list and this text, nothing wider. */
export function Followup({
  incidentId,
  incidentTitle,
}: {
  incidentId: string;
  incidentTitle: string;
}) {
  const [text, setText] = useState('');
  const [view, setView] = useState<FollowupView | null>(null);
  const [count, setCount] = useState('');
  const [fault, setFault] = useState<string | null>(null);
  const key = useSubmissionKey();
  const live = useQuery({
    queryKey: ['followup', view?.id],
    queryFn: () => fetchFollowup(view!.id),
    enabled: view?.state === 'RUNNING',
    refetchInterval: (query) =>
      (query.state.data?.state ?? view?.state) === 'RUNNING' ? 4_000 : false,
  });
  // A cancellation answers at once. The cached progress of a running batch is older than it.
  const shown = view !== null && view.state !== 'RUNNING' ? view : (live.data ?? view);
  const fail = (error: unknown) => {
    key.settleOn(error);
    setFault(messageFor(error));
  };
  const run = useMutation({
    mutationFn: (work: () => Promise<FollowupView>) => work(),
    retry: false,
    onMutate: () => setFault(null),
    onSuccess: (next) => {
      key.settle();
      setView(next);
    },
    onError: fail,
  });
  const needed = shown?.secondCount === true;
  return (
    <Card
      title={
        <>
          {t('web.ops_followup')} · <bdi>{incidentTitle}</bdi>
        </>
      }
    >
      <div className="stack">
        {fault !== null && (
          <Banner tone="danger" role="alert">
            {fault}
          </Banner>
        )}
        {shown === null || shown === undefined ? (
          <>
            <Field label={t('web.ops_followup_text')} htmlFor="followup-text">
              <Textarea
                id="followup-text"
                rows={3}
                maxLength={800}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </Field>
            <Button
              variant="primary"
              disabled={run.isPending}
              onClick={() => run.mutate(() => previewFollowup(incidentId, text))}
            >
              {t('web.ops_followup_prepare')}
            </Button>
          </>
        ) : (
          <>
            <blockquote className="ops-quote">{shown.text}</blockquote>
            <strong>{fill('web.ops_followup_people', { count: shown.recipients })}</strong>
            <div className="ops-actions">
              {Object.entries(shown.byChannel).map(([channel, people]) => (
                <Badge key={channel} tone="info">
                  {t(`web.ops_channel_${channel as SupportThreadChannel}`)} · <Num value={people} />
                </Badge>
              ))}
            </div>
            {shown.excluded.length > 0 && (
              <div>
                <strong>{t('web.ops_followup_excluded')}</strong>
                <ul className="ops-list">
                  {shown.excluded.map((row) => (
                    <li key={row.reason}>
                      <span>{t(`web.ops_x_${row.reason}`)}</span>
                      <Num value={row.count} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {shown.state === 'PREVIEW' ? (
              <>
                {needed && (
                  <Field label={t('web.ops_followup_count')} htmlFor="followup-count">
                    <Input
                      id="followup-count"
                      inputMode="numeric"
                      value={count}
                      onChange={(event) => setCount(event.target.value)}
                    />
                  </Field>
                )}
                <div className="ops-actions">
                  <Button
                    variant="primary"
                    disabled={
                      run.isPending ||
                      shown.recipients === 0 ||
                      (needed && confirmedCount(count, shown.recipients) === null)
                    }
                    onClick={() =>
                      run.mutate(() =>
                        approveFollowup(
                          shown.id,
                          key.current({
                            id: shown.id,
                            count: needed ? shown.recipients : undefined,
                          }),
                          needed ? shown.recipients : undefined,
                        ),
                      )
                    }
                  >
                    {t('web.ops_followup_approve')}
                  </Button>
                  <Button
                    disabled={run.isPending}
                    onClick={() => run.mutate(() => cancelFollowup(shown.id))}
                  >
                    {t('web.ops_followup_cancel')}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p role="status">{fill('web.ops_followup_results', shown.results)}</p>
                {shown.state === 'RUNNING' && (
                  <Button onClick={() => run.mutate(() => cancelFollowup(shown.id))}>
                    {t('web.ops_followup_cancel')}
                  </Button>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
// --- instructions and names ---------------------------------------------------------------------

export function InstructionsPanel({ mayManage }: { mayManage: boolean }) {
  const query = useQuery({ queryKey: ['instructions'], queryFn: fetchInstructions });
  const act = useAction(['instructions', 'incident-assistant']);
  const [asking, setAsking] = useState<{ id: string; text: string; version: number } | null>(null);
  const rules = query.data?.instructions ?? [];
  return (
    <StateSwitch query={query} denied={false}>
      {rules.length === 0 ? (
        <Empty title={t('web.ops_rules_empty')} hint={t('web.ops_rules_empty_hint')} icon="zap" />
      ) : (
        <div className="stack">
          {rules.map((rule) => (
            <Card key={rule.id} tight>
              <div className="ops-rule">
                <div className="stack">
                  <div className="ops-actions">
                    <Badge tone={rule.kind === 'AVOID' ? 'danger' : 'info'}>
                      {t(`web.ops_kind_${rule.kind}`)}
                    </Badge>
                    <Badge tone="neutral" outline>
                      {t(rule.hard ? 'web.ops_hard' : 'web.ops_soft')}
                    </Badge>
                    <Badge tone={rule.state === 'ACTIVE' ? 'ok' : 'neutral'}>
                      {t(`web.ops_state_${rule.state}`)}
                    </Badge>
                  </div>
                  <p>
                    <bdi>{rule.text}</bdi>
                  </p>
                  <span className="muted small">
                    {t('web.ops_scope')}: {rule.scope} · {rule.lifetimeText}
                  </span>
                </div>
                {mayManage && rule.state === 'ACTIVE' && (
                  <Button size="sm" disabled={act.isPending} onClick={() => setAsking(rule)}>
                    {t('web.ops_withdraw')}
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
      {asking !== null && (
        <ConfirmDialog
          title={t('web.ops_withdraw')}
          question={fill('web.ops_withdraw_confirm', { text: asking.text })}
          confirmLabel={t('web.ops_withdraw')}
          cancelLabel={t('web.assistant_cancel')}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            const rule = asking;
            setAsking(null);
            act.mutate(() => withdrawInstruction(rule.id, rule.version));
          }}
        />
      )}
    </StateSwitch>
  );
}

export function NamesPanel({ mayManage }: { mayManage: boolean }) {
  const query = useQuery({ queryKey: ['target-aliases'], queryFn: fetchTargetAliases });
  const act = useAction(['target-aliases']);
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [asking, setAsking] = useState<{ id: string; name: string; version: number } | null>(null);
  const options = query.data?.options ?? [];
  const value = (option: { kind: string; ref: string }) => `${option.kind}:${option.ref}`;
  const save = () =>
    act.mutate(
      () =>
        saveTargetAlias(
          name.trim(),
          options
            .filter((option) => chosen.includes(value(option)))
            .map(({ kind, ref }) => ({ kind, ref }) as SupportTarget),
        ),
      {
        onSuccess: () => {
          setName('');
          setChosen([]);
        },
      },
    );
  return (
    <StateSwitch query={query} denied={false}>
      <div className="stack">
        <p className="muted">{t('web.ops_names_hint')}</p>
        {(query.data?.aliases ?? []).length === 0 ? (
          <p className="muted">{t('web.ops_names_empty')}</p>
        ) : (
          <ul className="ops-list">
            {query.data?.aliases.map((alias) => (
              <li key={alias.id}>
                <strong>
                  <bdi>{alias.name}</bdi>
                </strong>
                <span className="muted small">{alias.targets.join(t('web.ops_separator'))}</span>
                {mayManage && (
                  <Button size="sm" disabled={act.isPending} onClick={() => setAsking(alias)}>
                    {t('web.ops_name_remove')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {mayManage && options.length > 0 && (
          <Card title={t('web.ops_name_add')}>
            <form
              className="stack"
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <Field label={t('web.ops_name')} htmlFor="alias-name">
                <Input
                  id="alias-name"
                  value={name}
                  maxLength={60}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <fieldset className="ops-options">
                <legend>{t('web.ops_name_targets')}</legend>
                {options.map((option) => (
                  <label key={value(option)}>
                    <input
                      type="checkbox"
                      checked={chosen.includes(value(option))}
                      onChange={(event) =>
                        setChosen(
                          event.target.checked
                            ? [...chosen, value(option)]
                            : chosen.filter((one) => one !== value(option)),
                        )
                      }
                    />
                    <bdi>{option.label}</bdi>
                  </label>
                ))}
              </fieldset>
              <Button
                type="submit"
                variant="primary"
                disabled={act.isPending || name.trim().length < 2 || chosen.length === 0}
              >
                {t('web.ops_name_add')}
              </Button>
            </form>
          </Card>
        )}
      </div>
      {asking !== null && (
        <ConfirmDialog
          title={t('web.ops_name_remove')}
          question={fill('web.ops_name_remove_confirm', { name: asking.name })}
          confirmLabel={t('web.ops_name_remove')}
          cancelLabel={t('web.assistant_cancel')}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            const alias = asking;
            setAsking(null);
            act.mutate(() => removeTargetAlias(alias.id, alias.version));
          }}
        />
      )}
    </StateSwitch>
  );
}

// --- report ----------------------------------------------------------------------------------------

export function ReportPanel() {
  const [days, setDays] = useState(1);
  const query = useQuery({
    queryKey: ['support-ops-report', days],
    queryFn: () => fetchOpsReport(days),
  });
  const report = query.data;
  return (
    <div className="stack">
      <Field label={t('web.ops_period')} htmlFor="ops-days" compact>
        <Select
          id="ops-days"
          value={String(days)}
          onChange={(event) => setDays(Number(event.target.value))}
        >
          {([1, 7, 30] as const).map((value) => (
            <option key={value} value={value}>
              {t(PERIOD_LABELS[value])}
            </option>
          ))}
        </Select>
      </Field>
      <StateSwitch query={query} denied={false}>
        {report && (
          <div className="stack">
            <p className="muted small">
              {fill('web.ops_report_sample', { count: report.sample })}.{' '}
              {t('web.ops_report_sources')}
            </p>
            <div className="ops-stats">
              <Stat label={t('web.ops_recovered')} value={<Num value={report.recovered} />} />
              <Stat label={t('web.ops_count_waiting')} value={<Num value={report.waiting} />} />
              <Stat label={t('web.ops_gaps')} value={<Num value={report.gaps} />} />
              <Stat
                label={t('web.ops_cost')}
                value={
                  report.costMicros === null ? (
                    t('web.ops_unknown')
                  ) : (
                    <bdi dir="ltr">{dollars(report.costMicros)}</bdi>
                  )
                }
                hint={fill('web.ops_cost_known', {
                  priced: report.pricedCalls,
                  calls: report.calls,
                })}
              />
            </div>
            <Card title={t('web.ops_topics')}>
              {report.topics.length === 0 ? (
                <p className="muted">{t('web.ops_topics_empty')}</p>
              ) : (
                <ul className="ops-list">
                  {report.topics.map((row) => (
                    <li key={row.topic}>
                      <span>{topicLabel(row.topic)}</span>
                      <Num value={row.count} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            {report.channels.map((row) => (
              <Card key={row.channel} title={t(`web.ops_channel_${row.channel as 'TICKET'}`)}>
                <KV
                  items={[
                    [t('web.ops_conversations'), <Num key="c" value={row.conversations} />],
                    [t('web.ops_replies'), <Num key="r" value={row.replies} />],
                    [t('web.ops_handoffs'), <Num key="h" value={row.handoffs} />],
                    [t('web.ops_repeated'), <Num key="p" value={row.repeated} />],
                    [t('web.ops_errors'), <Num key="e" value={row.errors} />],
                    [
                      t('web.ops_median'),
                      row.medianSeconds === null
                        ? t('web.ops_unknown')
                        : fill('web.ops_seconds', { count: Math.round(row.medianSeconds) }),
                    ],
                  ]}
                />
              </Card>
            ))}
          </div>
        )}
      </StateSwitch>
    </div>
  );
}

// --- the simulator -----------------------------------------------------------------------------------

const SIM_SERVICES = ['HEALTHY', 'EXPIRED', 'EXHAUSTED', 'STALE_USAGE', 'TWO_SERVICES'] as const;
const SIM_INCIDENTS = ['NONE', 'ACTIVE', 'OVERDUE', 'RESOLVED'] as const;
export function SimulatorPanel() {
  const [service, setService] = useState<OpsSimulation['service']>('HEALTHY');
  const [incident, setIncident] = useState<OpsSimulation['incident']>('ACTIVE');
  const [turns, setTurns] = useState('');
  const [kind, setKind] = useState<SupportInstructionKind | ''>('');
  const [rule, setRule] = useState('');
  const lines = turns
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(0, 10);
  const run = useMutation({
    mutationFn: () =>
      simulateReplies({
        service,
        incident,
        turns: lines,
        ...(kind === '' || rule.trim().length < 2
          ? {}
          : { instruction: { kind, text: rule.trim() } }),
      }).then((answers) => ({ answers, lines })),
    retry: false,
  });
  return (
    <div className="stack">
      <p className="muted">{t('web.ops_sim_intro')}</p>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          run.mutate();
        }}
      >
        <div className="ops-grid">
          <Field label={t('web.ops_sim_service')} htmlFor="sim-service">
            <Select
              id="sim-service"
              value={service}
              onChange={(event) => setService(event.target.value as OpsSimulation['service'])}
            >
              {SIM_SERVICES.map((value) => (
                <option key={value} value={value}>
                  {t(`web.ops_sim_s_${value}`)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('web.ops_sim_incident')} htmlFor="sim-incident">
            <Select
              id="sim-incident"
              value={incident}
              onChange={(event) => setIncident(event.target.value as OpsSimulation['incident'])}
            >
              {SIM_INCIDENTS.map((value) => (
                <option key={value} value={value}>
                  {t(`web.ops_sim_i_${value}`)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('web.ops_sim_rule')} htmlFor="sim-kind">
            <Select
              id="sim-kind"
              value={kind}
              onChange={(event) => setKind(event.target.value as SupportInstructionKind | '')}
            >
              <option value="">{t('web.ops_sim_rule_none')}</option>
              {SUPPORT_INSTRUCTION_KINDS.map((value) => (
                <option key={value} value={value}>
                  {t(`web.ops_kind_${value}`)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {kind !== '' && (
          <Field label={t('web.ops_sim_rule_text')} htmlFor="sim-rule">
            <Input
              id="sim-rule"
              maxLength={400}
              value={rule}
              onChange={(event) => setRule(event.target.value)}
            />
          </Field>
        )}
        <Field label={t('web.ops_sim_turns')} htmlFor="sim-turns">
          <Textarea
            id="sim-turns"
            rows={4}
            value={turns}
            onChange={(event) => setTurns(event.target.value)}
          />
        </Field>
        <Button type="submit" variant="primary" disabled={run.isPending || lines.length === 0}>
          {t('web.ops_sim_run')}
        </Button>
      </form>
      {run.isError && (
        <Banner tone="danger" role="alert">
          {t('web.ops_failed')}
        </Banner>
      )}
      <div aria-live="polite" className="stack">
        {run.data?.answers.map((turn, index) => (
          <Card key={index} tight>
            <div className="stack">
              <div className="assistant-note mine">
                <strong>{t('web.rick_from_CUSTOMER')}</strong>
                <p dir="auto">{run.data.lines[index]}</p>
              </div>
              <div className="ops-compare">
                <SimAnswer title={t('web.ops_sim_current')} answer={turn.current} />
                {turn.proposed !== null && (
                  <SimAnswer title={t('web.ops_sim_proposed')} answer={turn.proposed} />
                )}
              </div>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
function SimAnswer({
  title,
  answer,
}: {
  title: string;
  answer: { action: string; text: string; because: string[] };
}) {
  return (
    <div className="assistant-note">
      <strong>
        {title}{' '}
        <Badge tone={answer.action === 'HANDOFF' ? 'warn' : 'info'}>
          {t(`web.ops_sim_a_${answer.action as 'ANSWER'}`)}
        </Badge>
      </strong>
      {answer.text !== '' && <p dir="auto">{answer.text}</p>}
      {answer.because.length > 0 && (
        <p className="muted small">
          {t('web.ops_sim_because')}: {answer.because.join(' ')}
        </p>
      )}
    </div>
  );
}

// --- «چرا این جواب رو دادی؟» ----------------------------------------------------------------------------

export function WhyPanel({ channel, thread }: { channel: SupportThreadChannel; thread: string }) {
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: ['support-why', channel, thread],
    queryFn: () => fetchWhy(channel, thread),
    enabled: open,
  });
  useEffect(() => setOpen(false), [thread]);
  const why = query.data;
  const list = (values: readonly string[]) =>
    values.length === 0 ? t('web.ops_why_none') : values.join(t('web.ops_separator'));
  return (
    <div className="stack">
      <Button size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('web.ops_why')}
      </Button>
      {open && (
        <StateSwitch query={query} denied={false}>
          {why && (
            <Card tight>
              <p>{why.note}</p>
              {why.found && (
                <KV
                  items={[
                    [
                      t('web.ops_why_topic'),
                      why.topic === null ? t('web.ops_why_none') : topicLabel(why.topic),
                    ],
                    [t('web.ops_why_incidents'), list(why.incidents)],
                    [t('web.ops_why_rules'), list(why.instructions)],
                    [
                      t('web.ops_why_knowledge'),
                      list(
                        why.knowledge.map(
                          (source) =>
                            `${source.title} (${fill('web.ops_why_version', { version: source.version })})`,
                        ),
                      ),
                    ],
                  ]}
                />
              )}
            </Card>
          )}
        </StateSwitch>
      )}
    </div>
  );
}
