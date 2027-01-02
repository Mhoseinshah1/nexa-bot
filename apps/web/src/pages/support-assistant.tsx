import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { OpsOverview, OpsPreviewSection, OpsReply, OpsTurn } from '@nexa/contracts';
import { askAssistant, assistantStore, fetchAssistantRequest } from '../api/client';
import { confirmedCount } from '../digits';
import { t, type WebKey } from '../i18n/web.fa';
import {
  Badge,
  Banner,
  Button,
  Card,
  Field,
  Input,
  PageHead,
  StateSwitch,
  TabPanel,
  Tabs,
} from '../ui/kit';
import { Icon } from '../ui/icons';
import {
  BudgetCard,
  Counters,
  IncidentsPanel,
  InstructionsPanel,
  NamesPanel,
  PauseCard,
  ReportPanel,
  SimulatorPanel,
  fill,
} from './support-operations';
import '../styles/pages/support-assistant.css';

const TABS = ['chat', 'incidents', 'rules', 'names', 'report', 'simulator'] as const;
type TabId = (typeof TABS)[number];
const TAB_LABELS: Readonly<Record<TabId, WebKey>> = {
  chat: 'web.ops_tab_chat',
  incidents: 'web.ops_tab_incidents',
  rules: 'web.ops_tab_rules',
  names: 'web.ops_tab_names',
  report: 'web.ops_tab_report',
  simulator: 'web.ops_tab_simulator',
};

export function SupportAssistantPage({
  denied,
  canManage,
  mayNotify = false,
  mayRules = false,
  mayViewRules = false,
  mayConfigure = false,
  maySettings = false,
}: {
  denied: boolean;
  canManage: boolean;
  mayNotify?: boolean;
  mayRules?: boolean;
  mayViewRules?: boolean;
  mayConfigure?: boolean;
  maySettings?: boolean;
}) {
  const [tab, setTab] = useState<TabId>('chat');
  const query = useQuery({
    queryKey: ['incident-assistant'],
    queryFn: ({ signal }) => assistantStore(signal),
    enabled: !denied,
    refetchInterval: 60_000,
    staleTime: 0,
  });
  const info = denied ? undefined : query.data;
  const shown = TABS.filter(
    (id) =>
      id === 'chat' ||
      id === 'incidents' ||
      (id === 'simulator' ? mayConfigure : mayViewRules || mayRules),
  );
  return (
    <>
      <PageHead
        title={t('web.assistant_title')}
        actions={
          info ? (
            <Badge tone="info">
              {t('web.assistant_store')} · {info.store}
            </Badge>
          ) : null
        }
      />
      <StateSwitch query={query} denied={denied}>
        {info &&
          (info.enabled ? (
            <div className="stack">
              {info.automationPaused && <Banner tone="warn">{t('web.ops_paused')}</Banner>}
              <Tabs
                label={t('web.ops_tabs')}
                value={tab}
                onChange={setTab}
                panelId="assistant-panel"
                items={shown.map((id) => ({
                  id,
                  label: t(TAB_LABELS[id]),
                  ...(id === 'incidents' && info.counts.incidents > 0
                    ? { count: info.counts.incidents }
                    : {}),
                }))}
              />
              <TabPanel id="assistant-panel" labelledBy={`assistant-panel-tab-${tab}`}>
                {/* The chat stays mounted, so looking at a list never loses a preview. */}
                <div hidden={tab !== 'chat'}>
                  <Conversation
                    key={info.tenantId}
                    info={info}
                    canManage={canManage || mayRules}
                    maySettings={maySettings}
                    onOpen={setTab}
                    refresh={() => void query.refetch()}
                  />
                </div>
                {tab === 'incidents' && (
                  <IncidentsPanel
                    info={info}
                    mayManage={canManage}
                    mayNotify={mayNotify}
                    followIncident={null}
                  />
                )}
                {tab === 'rules' && <InstructionsPanel mayManage={mayRules} />}
                {tab === 'names' && <NamesPanel mayManage={mayRules} />}
                {tab === 'report' && <ReportPanel />}
                {tab === 'simulator' && <SimulatorPanel />}
              </TabPanel>
            </div>
          ) : (
            <Banner tone="info">{t('web.assistant_off')}</Banner>
          ))}
      </StateSwitch>
    </>
  );
}

interface Exchange {
  readonly text: string;
  readonly reply: OpsReply;
  /** When the model reading of this sentence was asked for. */
  readonly since: number;
}
const READING_LATE_MS = 60_000;

function Conversation({
  info,
  canManage,
  maySettings,
  onOpen,
  refresh,
}: {
  info: OpsOverview;
  canManage: boolean;
  maySettings: boolean;
  onOpen: (tab: 'incidents' | 'rules') => void;
  refresh: () => void;
}) {
  const { tenantId } = info;
  // What was said in the last half hour, so a reload does not start from nothing.
  const [messages, update] = useState<Exchange[]>(() => restored(info));
  const [draft, setDraft] = useState('');
  const [active, setActive] = useState(false);
  const [expired, setExpired] = useState(false);
  const [count, setCount] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const latest = messages.at(-1);
  const pending = active ? latest?.reply.proposal : undefined;
  const reading = latest?.reply.pending;
  const busy = useRef(false);
  const answer = (reply: OpsReply) =>
    update((all) => [...all.slice(0, -1), { ...(all.at(-1) as Exchange), reply }]);

  const waiting = useQuery({
    queryKey: ['assistant-request', reading],
    queryFn: ({ signal }) => fetchAssistantRequest(reading!, signal),
    enabled: reading !== undefined,
    refetchInterval: (state) => (state.state.data?.done === true ? false : 1_500),
    gcTime: 0,
  });
  useEffect(() => {
    const result = waiting.data;
    if (reading === undefined || result?.done !== true || result.reply === null) return;
    answer(result.reply);
    setExpired(false);
    setCount('');
    setActive(true);
  }, [waiting.data, reading]);

  const send = useMutation({
    mutationFn: (turn: OpsTurn) => askAssistant(tenantId, turn),
    retry: false,
    onSuccess: (reply, turn) => {
      update((prev) => [
        ...prev.slice(-29),
        {
          text:
            turn.kind === 'CONFIRM'
              ? t('web.assistant_confirm')
              : turn.kind === 'CANCEL'
                ? t('web.assistant_cancel')
                : turn.text,
          reply,
          since: Date.now(),
        },
      ]);
      setExpired(false);
      setCount('');
      setActive(turn.kind !== 'CANCEL');
      if (turn.kind !== 'ASK') refresh();
    },
    onSettled: () => {
      busy.current = false;
    },
    onError: (_error, turn) => {
      if (turn.kind === 'ASK') setDraft(turn.text);
    },
  });
  useEffect(() => {
    const box = log.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages, send.isPending]);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(
      () => setExpired(true),
      Math.max(0, Date.parse(pending.expiresAt) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [pending]);
  const submit = (turn: OpsTurn) => {
    if (busy.current) return;
    busy.current = true;
    setActive(false);
    send.mutate(turn);
  };
  const ask = (text: string, choice?: string) => {
    if (!text.trim() || busy.current) return;
    submit({ kind: 'ASK', text: text.trim(), ...(choice ? { choice } : {}) });
    if (text === draft) setDraft('');
  };
  const late =
    reading !== undefined && latest !== undefined && Date.now() - latest.since > READING_LATE_MS;
  return (
    <div className="assistant-layout">
      <Card className="assistant-chat">
        <div className="stack">
          <div
            className="assistant-thread"
            role="log"
            aria-label={t('web.assistant_title')}
            aria-live="polite"
            tabIndex={0}
            ref={log}
          >
            <div className="assistant-note">
              <strong>
                <Icon name="zap" /> {t('web.assistant_agent')}
              </strong>
              <p>{t('web.assistant_intro')}</p>
            </div>
            {messages.map(({ text, reply }, i) => (
              <div className="assistant-exchange" key={i}>
                {text !== '' && (
                  <div className="assistant-note mine">
                    <strong>{t('web.assistant_me')}</strong>
                    <p dir="auto">{text}</p>
                  </div>
                )}
                <div className={`assistant-note${reply.preview?.length ? ' wide' : ''}`}>
                  <strong>
                    <Icon name="zap" /> {t('web.assistant_agent')}
                  </strong>
                  <p>{reply.text}</p>
                  {reply.pending !== undefined && late && (
                    <p role="status">{t('web.ops_reading_late')}</p>
                  )}
                  {reply.preview?.map((section, at) => (
                    <PreviewSection key={at} section={section} />
                  ))}
                  {(reply.unused?.length ?? 0) > 0 && (
                    <div className="ops-unused">
                      <strong>{t('web.ops_unused')}</strong>
                      <ul>
                        {reply.unused?.map((part) => (
                          <li key={part}>
                            <bdi>{part}</bdi>
                          </li>
                        ))}
                      </ul>
                      <p className="muted small">{t('web.ops_unused_hint')}</p>
                    </div>
                  )}
                  {active && i === messages.length - 1 && (
                    <div className="assistant-choices">
                      {reply.choices?.map((choice) => (
                        <Button
                          key={choice.id}
                          onClick={() => ask(text || choice.label, choice.id)}
                        >
                          {choice.label}
                        </Button>
                      ))}
                      {pending &&
                        canManage &&
                        (expired ? (
                          <Banner tone="warn">{t('web.assistant_expired')}</Banner>
                        ) : (
                          <>
                            {pending.needsCount !== undefined && (
                              <Field
                                label={t('web.ops_count_confirm')}
                                htmlFor="assistant-count"
                                compact
                              >
                                <Input
                                  id="assistant-count"
                                  size="sm"
                                  inputMode="numeric"
                                  value={count}
                                  onChange={(event) => setCount(event.target.value)}
                                />
                              </Field>
                            )}
                            <Button
                              variant="primary"
                              disabled={
                                pending.needsCount !== undefined &&
                                confirmedCount(count, pending.needsCount) === null
                              }
                              onClick={() =>
                                submit({
                                  kind: 'CONFIRM',
                                  token: pending.token,
                                  ...(pending.needsCount === undefined
                                    ? {}
                                    : { count: pending.needsCount }),
                                })
                              }
                            >
                              {t('web.assistant_confirm')}
                            </Button>
                            <Button
                              onClick={() => {
                                setActive(false);
                                setDraft(text);
                                editor.current?.focus();
                              }}
                            >
                              {t('web.ops_edit')}
                            </Button>
                            <Button
                              onClick={() => submit({ kind: 'CANCEL', token: pending.token })}
                            >
                              {t('web.assistant_cancel')}
                            </Button>
                          </>
                        ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {send.isPending && <div role="status">{t('web.loading')}</div>}
          </div>
          {send.isError && (
            <Banner role="alert" tone="danger">
              {t('web.assistant_error')}
            </Banner>
          )}
          {canManage ? (
            <form
              className="assistant-composer"
              onSubmit={(ev) => {
                ev.preventDefault();
                ask(draft);
              }}
            >
              <Field label={t('web.assistant_prompt')} htmlFor="assistant-text">
                <textarea
                  className="input"
                  ref={editor}
                  id="assistant-text"
                  disabled={send.isPending}
                  value={draft}
                  maxLength={1500}
                  rows={3}
                  placeholder={t('web.assistant_example')}
                  onChange={(ev) => setDraft(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
                      ev.preventDefault();
                      ask(draft);
                    }
                  }}
                />
              </Field>
              <Button
                type="submit"
                icon="send"
                variant="primary"
                disabled={!draft.trim() || send.isPending}
              >
                {t('web.assistant_send')}
              </Button>
            </form>
          ) : (
            <Banner tone="info">{t('web.assistant_readonly')}</Banner>
          )}
        </div>
      </Card>
      <div className="stack assistant-side">
        <Card title={t('web.ops_counts')} className="assistant-counts">
          <Counters info={info} onOpen={onOpen} />
          {info.counts.reviewDue > 0 && <Banner tone="warn">{t('web.assistant_due')}</Banner>}
        </Card>
        {info.suggestion !== null && <Banner tone="info">{info.suggestion}</Banner>}
        <Card title={t('web.assistant_history')}>
          <div className="stack">
            <Button
              icon="activity"
              disabled={send.isPending}
              onClick={() => ask(t('web.assistant_open'))}
            >
              {t('web.assistant_open')}
            </Button>
            <Button
              icon="clock"
              disabled={send.isPending}
              onClick={() => ask(t('web.assistant_recent'))}
            >
              {t('web.assistant_recent')}
            </Button>
          </div>
        </Card>
        <Card title={t('web.ops_budget')}>
          <BudgetCard budget={info.budget} />
        </Card>
        <PauseCard paused={info.automationPaused} mayEdit={maySettings} />
        <p className="muted small">{t('web.assistant_policy')}</p>
      </div>
    </div>
  );
}

function restored(info: OpsOverview): Exchange[] {
  const exchanges: Exchange[] = [];
  let text = '';
  for (const turn of info.turns ?? []) {
    if (turn.role === 'ADMIN') text = turn.text;
    else {
      exchanges.push({
        text,
        reply: { store: info.store, text: turn.text },
        since: Date.parse(turn.at),
      });
      text = '';
    }
  }
  return exchanges;
}

/** Everything that will change, in the server's words. Nothing is drawn that was not previewed. */
function PreviewSection({ section }: { section: OpsPreviewSection }) {
  const rows: [string, string | null][] = [
    [t('web.ops_included'), section.included.join(t('web.ops_separator')) || null],
    [t('web.ops_excluded'), section.excluded.join(t('web.ops_separator')) || null],
    [t('web.ops_customer_text'), section.customerText],
    [t('web.ops_lifetime'), section.lifetime],
    [t('web.ops_review_at'), section.reviewAt],
    [
      t('web.ops_reach'),
      section.services === null
        ? null
        : fill('web.ops_reach_value', {
            services: section.services,
            conversations: section.conversations ?? 0,
          }),
    ],
    [t('web.ops_before'), section.before],
    [t('web.ops_after'), section.after],
    [t('web.ops_sample'), section.sample],
    [t('web.ops_sends'), section.sends],
  ];
  return (
    <section className="ops-preview" aria-label={section.title}>
      <h3>{section.title}</h3>
      <p>{section.understood}</p>
      <dl>
        {rows.flatMap(([term, value]) =>
          value === null || value === ''
            ? []
            : [
                <div key={term}>
                  <dt>{term}</dt>
                  <dd dir="auto">{value}</dd>
                </div>,
              ],
        )}
      </dl>
      {section.conflicts.map((conflict) => (
        <Banner key={conflict} tone="warn">
          {conflict}
        </Banner>
      ))}
    </section>
  );
}
