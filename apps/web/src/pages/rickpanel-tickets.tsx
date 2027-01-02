import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  EMERGENCY_RECHARGE_MODES,
  PLATFORM_ERROR_CODES,
  RICKPANEL_TICKET_TEXT_MAX,
  SERVICE_DELIVERY_CHOICES,
  type RickpanelSupportConfigView,
  type RickpanelTicketDetail,
  type RickpanelTicketItem,
} from '@nexa/contracts';
import {
  ApiError,
  actOnRickpanelTicket,
  draftRickpanelReply,
  fetchRickpanelSupportPanels,
  fetchRickpanelTicket,
  fetchRickpanelTickets,
  linkRickpanelTicket,
  replyRickpanelTicket,
  requestEmergencyRecharge,
  rickpanelAttachmentUrl,
  saveRickpanelSupport,
} from '../api/client';
import { formatRelative, formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { setQuery, useLinkHandler, type Route } from '../router';
import { useSubmissionKey } from '../submission-key';
import { ConfirmDialog } from '../ui/confirm-dialog';
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  Empty,
  Field,
  FilterChip,
  FilterChips,
  Input,
  KV,
  Ltr,
  PageHead,
  Select,
  StateSwitch,
  Textarea,
  ToggleRow,
  useToast,
  type Tone,
} from '../ui/kit';
import { ErrorRef } from '../ui/technical-details';
import { Fold } from '../workspace';
import { messageFor } from './settings';
import { WhyPanel, fill } from './support-operations';
import '../styles/pages/support-assistant.css';

const STATUS_TONES: Readonly<Record<RickpanelTicketItem['status'], Tone>> = {
  open: 'info',
  closed: 'neutral',
  unavailable: 'danger',
};
const STATUS_LABELS: Readonly<Record<RickpanelTicketItem['status'], WebKey>> = {
  open: 'web.rick_s_open',
  closed: 'web.rick_s_closed',
  unavailable: 'web.rick_s_unavailable',
};
const IDENTITY_TONES: Readonly<Record<RickpanelTicketItem['identity'], Tone>> = {
  VERIFIED: 'ok',
  MISSING: 'warn',
  AMBIGUOUS: 'warn',
  STALE: 'danger',
  UNLINKED: 'neutral',
};
const SYNC_REASONS: readonly string[] = [
  'IDENTITY_UNAVAILABLE',
  'NO_BOT',
  'NO_CATEGORY',
  'OPEN_LIMIT',
  'NOT_MIRRORED',
];
const syncReason = (code: string) =>
  SYNC_REASONS.includes(code) ? t(`web.rick_e_${code as 'NO_BOT'}`) : t('web.ops_unknown');

/** The way between the bot's tickets and RickPanel's. Drawn only where such a panel exists. */
export function TicketSourceTabs({ current }: { current: 'native' | 'rickpanel' }) {
  const onLink = useLinkHandler();
  const panels = useQuery({
    queryKey: ['rickpanel-support-panels'],
    queryFn: fetchRickpanelSupportPanels,
    staleTime: 60_000,
  });
  if ((panels.data?.panels.length ?? 0) === 0) return null;
  const link = (id: 'native' | 'rickpanel', href: string, label: string) => (
    <a
      href={href}
      onClick={onLink}
      className={`btn sm${current === id ? ' primary' : ''}`}
      {...(current === id ? { 'aria-current': 'page' as const } : {})}
    >
      {label}
    </a>
  );
  return (
    <nav className="ops-actions" aria-label={t('web.tickets_title')}>
      {link('native', '/tickets', t('web.rick_tab_native'))}
      {link('rickpanel', '/tickets/rickpanel', t('web.rick_tab'))}
    </nav>
  );
}

/** The remote conversation behind a NEXA ticket, where RickPanel's own messages and files are. */
export function RickpanelTicketLink({ id }: { id: string }) {
  const onLink = useLinkHandler();
  return (
    <a href={`/tickets/rickpanel/${id}`} onClick={onLink}>
      {t('web.rick_source')}
    </a>
  );
}

const FILTERS = ['open', 'waiting', 'attention', 'closed'] as const;
const FILTER_LABELS: Readonly<Record<(typeof FILTERS)[number], WebKey>> = {
  open: 'web.rick_filter_open',
  waiting: 'web.rick_filter_waiting',
  attention: 'web.rick_filter_attention',
  closed: 'web.rick_filter_closed',
};
export function RickpanelInboxPage({
  route,
  denied,
  mayConfigure,
}: {
  route: Route;
  denied: boolean;
  mayConfigure: boolean;
}) {
  const onLink = useLinkHandler();
  const raw = route.query.get('status');
  const status = FILTERS.find((one) => one === raw) ?? null;
  const search = route.query.get('search') ?? '';
  const [draft, setDraft] = useState(search);
  const [cursor, setCursor] = useState<string | null>(null);
  const panels = useQuery({
    queryKey: ['rickpanel-support-panels'],
    queryFn: fetchRickpanelSupportPanels,
    staleTime: 60_000,
    enabled: !denied,
  });
  const panel = panels.data?.panels.find((one) => one.panelId === route.query.get('panel'));
  const params = new URLSearchParams({
    ...(status === null ? {} : { status }),
    ...(panel === undefined ? {} : { panelId: panel.panelId }),
    ...(search === '' ? {} : { search }),
    ...(cursor === null ? {} : { cursor }),
  });
  const query = useQuery({
    queryKey: ['rickpanel-tickets', params.toString()],
    queryFn: ({ signal }) => fetchRickpanelTickets(params, signal),
    enabled: !denied,
    refetchInterval: 30_000,
  });
  const pick = (next: string | null) => {
    setCursor(null);
    setQuery(route, 'status', next);
  };
  const rows = query.data?.tickets ?? [];
  return (
    <>
      <PageHead title={t('web.rick_title')} />
      {!denied && (
        <div className="stack">
          <TicketSourceTabs current="rickpanel" />
          <Card>
            <div className="stack">
              <form
                className="ops-search"
                role="search"
                onSubmit={(event) => {
                  event.preventDefault();
                  setCursor(null);
                  setQuery(route, 'search', draft.trim() || null);
                }}
              >
                <Input
                  size="sm"
                  type="search"
                  dir="rtl"
                  aria-label={t('web.rick_search')}
                  placeholder={t('web.rick_search')}
                  value={draft}
                  maxLength={80}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <Button type="submit" size="sm" variant="primary">
                  {t('web.users_search_apply')}
                </Button>
              </form>
              {(panels.data?.panels.length ?? 0) > 1 && (
                <Field label={t('web.rick_filter_panel')} htmlFor="rick-panel">
                  <Select
                    id="rick-panel"
                    value={panel?.panelId ?? ''}
                    onChange={(event) => {
                      setCursor(null);
                      setQuery(route, 'panel', event.target.value || null);
                    }}
                  >
                    <option value="">{t('web.rick_filter_all')}</option>
                    {panels.data?.panels.map((one) => (
                      <option key={one.panelId} value={one.panelId}>
                        {one.panelName}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <FilterChips label={t('web.rick_status')}>
                <FilterChip pressed={status === null} onClick={() => pick(null)}>
                  {t('web.rick_filter_all')}
                </FilterChip>
                {FILTERS.map((value) => (
                  <FilterChip key={value} pressed={status === value} onClick={() => pick(value)}>
                    {t(FILTER_LABELS[value])}
                  </FilterChip>
                ))}
              </FilterChips>
              <StateSwitch
                query={query}
                isEmpty={rows.length === 0}
                empty={
                  <Empty title={t('web.rick_empty')} hint={t('web.rick_empty_hint')} icon="inbox" />
                }
              >
                <ul className="rick-list">
                  {rows.map((ticket) => (
                    <li key={ticket.id} className={ticket.unread ? 'unread' : undefined}>
                      <a href={`/tickets/rickpanel/${ticket.id}`} onClick={onLink}>
                        <span className="rick-head">
                          <strong>
                            <bdi>{ticket.subject || '—'}</bdi>
                          </strong>
                          {ticket.unread && <Badge tone="info">{t('web.rick_unread')}</Badge>}
                          {ticket.failedReplies > 0 && (
                            <Badge tone="danger">
                              {fill('web.rick_failed_replies', { count: ticket.failedReplies })}
                            </Badge>
                          )}
                        </span>
                        <span className="rick-meta">
                          <Badge tone="neutral" outline>
                            {t('web.rick_source')}
                          </Badge>
                          <bdi>{ticket.panelName}</bdi>
                          <Ltr>{ticket.username ?? '—'}</Ltr>
                          <Ltr>#{String(ticket.remoteId)}</Ltr>
                          <span>{formatRelative(ticket.lastActivityAt)}</span>
                        </span>
                        <span className="rick-meta">
                          <Badge tone={STATUS_TONES[ticket.status]}>
                            {t(STATUS_LABELS[ticket.status])}
                          </Badge>
                          <Badge tone={IDENTITY_TONES[ticket.identity]}>
                            {t(`web.rick_i_${ticket.identity}`)}
                          </Badge>
                          <span>
                            {t('web.rick_owner')}: {t(`web.rick_o_${ticket.owner}`)}
                          </span>
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
                {query.data?.nextCursor != null && (
                  <Button onClick={() => setCursor(query.data?.nextCursor ?? null)}>
                    {t('web.rick_more')}
                  </Button>
                )}
              </StateSwitch>
            </div>
          </Card>
          <RickpanelSettings mayConfigure={mayConfigure} />
        </div>
      )}
    </>
  );
}

// --- one conversation ---------------------------------------------------------------------------

export function RickpanelTicketPage({
  id,
  denied,
  mayReply,
  mayDraft,
  mayClose,
  mayLink,
  mayRecharge,
  mayExplain,
}: {
  id: string;
  denied: boolean;
  mayReply: boolean;
  mayDraft: boolean;
  mayClose: boolean;
  mayLink: boolean;
  mayRecharge: boolean;
  mayExplain: boolean;
}) {
  const query = useQuery({
    queryKey: ['rickpanel-ticket', id],
    queryFn: () => fetchRickpanelTicket(id),
    enabled: !denied,
    refetchInterval: (state) => (state.state.data?.draft?.state === 'QUEUED' ? 2_000 : 10_000),
  });
  const detail = query.data;
  return (
    <>
      <PageHead title={detail?.ticket.subject || t('web.ticket_detail')} />
      <StateSwitch query={query} denied={denied}>
        {detail && (
          <Conversation
            detail={detail}
            mayReply={mayReply}
            mayDraft={mayDraft}
            mayClose={mayClose}
            mayLink={mayLink}
            mayRecharge={mayRecharge}
            mayExplain={mayExplain}
          />
        )}
      </StateSwitch>
    </>
  );
}

const MESSAGE_TONES: Readonly<Record<string, Tone>> = {
  SENT: 'ok',
  PENDING: 'warn',
  SENDING: 'warn',
  FAILED: 'danger',
  UNKNOWN: 'danger',
  DROPPED: 'neutral',
};

function Conversation({
  detail,
  mayReply,
  mayDraft,
  mayClose,
  mayLink,
  mayRecharge,
  mayExplain,
}: {
  detail: RickpanelTicketDetail;
  mayReply: boolean;
  mayDraft: boolean;
  mayClose: boolean;
  mayLink: boolean;
  mayRecharge: boolean;
  mayExplain: boolean;
}) {
  const { ticket, draft } = detail;
  const queries = useQueryClient();
  const toast = useToast();
  const onLink = useLinkHandler();
  const key = useSubmissionKey();
  const actionKey = useSubmissionKey();
  const grantKey = useSubmissionKey();
  const [text, setText] = useState('');
  const [service, setService] = useState('');
  const [asking, setAsking] = useState(false);
  const [fault, setFault] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = () =>
    Promise.all([
      queries.invalidateQueries({ queryKey: ['rickpanel-ticket', ticket.id] }),
      queries.invalidateQueries({ queryKey: ['rickpanel-tickets'] }),
    ]);
  const run = useMutation({
    mutationFn: (work: () => Promise<unknown>) => work(),
    retry: false,
    onMutate: () => {
      setFault(null);
      setNotice(null);
    },
    onSuccess: refresh,
    onError: (error) => {
      setFault(messageFor(error));
      void refresh();
    },
  });
  const act = (action: Parameters<typeof actOnRickpanelTicket>[1]) =>
    run.mutate(async () => {
      const idempotencyKey = actionKey.current({ id: ticket.id, action });
      try {
        await actOnRickpanelTicket(ticket.id, action, idempotencyKey);
        actionKey.settle();
      } catch (error) {
        if (!(
          error instanceof ApiError && error.code === PLATFORM_ERROR_CODES.IDEMPOTENCY_IN_FLIGHT
        ))
          actionKey.settleOn(error);
        throw error;
      }
    });
  const send = () =>
    run.mutate(() =>
      replyRickpanelTicket(ticket.id, text.trim(), key.current({ id: ticket.id, text })).then(
        () => {
          key.settle();
          setText('');
        },
        (error: unknown) => {
          key.settleOn(error);
          throw error;
        },
      ),
    );
  const recharge = () =>
    run.mutate(async () => {
      const serviceId = ticket.serviceId as string;
      try {
        const result = await requestEmergencyRecharge(serviceId, grantKey.current({ serviceId }));
        grantKey.settle();
        setNotice(t(`web.rick_g_${result.code}`));
        if (result.customerText !== null) {
          setText((current) => (current.trim() === '' ? (result.customerText as string) : current));
          toast({ tone: 'info', message: t('web.rick_emergency_text') });
        }
      } catch (error) {
        grantKey.settleOn(error);
        throw error;
      }
    });
  const open = ticket.status === 'open';
  return (
    <div className="assistant-layout">
      <Card>
        <div className="stack">
          {fault !== null && (
            <Banner tone="danger" role="alert">
              {fault}
            </Banner>
          )}
          {notice !== null && (
            <Banner tone="info" role="status">
              {notice}
            </Banner>
          )}
          {ticket.status === 'unavailable' && (
            <Banner tone="warn">{t('web.rick_unavailable')}</Banner>
          )}
          {ticket.syncError !== null && (
            <Banner tone="warn">
              {fill('web.rick_sync_error', { reason: syncReason(ticket.syncError) })}
            </Banner>
          )}
          <div
            className="assistant-thread rick-thread"
            role="log"
            tabIndex={0}
            aria-label={t('web.rick_title')}
          >
            {detail.messages.map((message) => (
              <div
                key={message.id}
                className={`assistant-note${message.sender === 'CUSTOMER' ? '' : ' mine'}`}
              >
                <strong>
                  {t(`web.rick_from_${message.sender}`)}{' '}
                  <span className="muted small">{formatTimestamp(message.at)}</span>
                  {message.state !== null && (
                    <Badge tone={MESSAGE_TONES[message.state] ?? 'neutral'}>
                      {t(`web.rick_m_${message.state}`)}
                    </Badge>
                  )}
                </strong>
                {message.body !== '' && <p dir="auto">{message.body}</p>}
                {message.attachments.map((file) =>
                  file.allowed ? (
                    <a
                      key={file.id}
                      className="btn sm"
                      href={rickpanelAttachmentUrl(ticket.id, file.id)}
                      download
                    >
                      {fill('web.rick_attachment', { name: file.filename })}
                    </a>
                  ) : (
                    <span key={file.id} className="muted small">
                      {message.state === null
                        ? fill('web.rick_attachment_refused', { name: file.filename })
                        : file.filename}
                    </span>
                  ),
                )}
              </div>
            ))}
          </div>
          {draft !== null && (
            <div className="ops-unused" aria-live="polite">
              <strong>{t('web.rick_draft')}</strong>
              {draft.state === 'QUEUED' && <p>{t('web.rick_draft_wait')}</p>}
              {draft.state === 'FAILED' && <p>{t('web.rick_draft_failed')}</p>}
              {draft.state === 'READY' && (
                <>
                  {!draft.current && <Banner tone="warn">{t('web.rick_draft_old')}</Banner>}
                  <p dir="auto">{draft.body}</p>
                  {draft.current && mayReply && (
                    <Button size="sm" onClick={() => setText(draft.body ?? '')}>
                      {t('web.rick_draft_use')}
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
          {mayReply && open && (
            <form
              className="stack"
              onSubmit={(event) => {
                event.preventDefault();
                send();
              }}
            >
              <Field label={t('web.rick_reply')} htmlFor="rick-reply">
                <Textarea
                  id="rick-reply"
                  rows={4}
                  maxLength={RICKPANEL_TICKET_TEXT_MAX}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
              </Field>
              <div className="ops-actions">
                <Button
                  type="submit"
                  variant="primary"
                  icon="send"
                  disabled={run.isPending || text.trim() === ''}
                >
                  {t('web.rick_send')}
                </Button>
                {mayDraft && detail.assistEnabled && (
                  <Button
                    disabled={run.isPending || draft?.state === 'QUEUED'}
                    onClick={() => run.mutate(() => draftRickpanelReply(ticket.id))}
                  >
                    {t('web.rick_draft')}
                  </Button>
                )}
              </div>
            </form>
          )}
        </div>
      </Card>
      <div className="stack assistant-side">
        <Card>
          <div className="stack">
            <div className="ops-actions">
              <Badge tone={STATUS_TONES[ticket.status]}>{t(STATUS_LABELS[ticket.status])}</Badge>
              <Badge tone={IDENTITY_TONES[ticket.identity]}>
                {t(`web.rick_i_${ticket.identity}`)}
              </Badge>
              {ticket.unread && <Badge tone="info">{t('web.rick_unread')}</Badge>}
            </div>
            <KV
              items={[
                [t('web.rick_panel'), <bdi key="p">{ticket.panelName}</bdi>],
                [t('web.rick_source'), <Ltr key="r">#{String(ticket.remoteId)}</Ltr>],
                [t('web.rick_user'), <Ltr key="u">{ticket.username ?? '—'}</Ltr>],
                [t('web.rick_activity'), formatTimestamp(ticket.lastActivityAt)],
                [t('web.rick_owner'), t(`web.rick_o_${ticket.owner}`)],
                [
                  t('web.rick_service'),
                  ticket.serviceId === null ? (
                    '—'
                  ) : (
                    <a key="s" href={`/services/${ticket.serviceId}`} onClick={onLink}>
                      {t('web.rick_i_VERIFIED')}
                    </a>
                  ),
                ],
                [
                  t('web.rick_native'),
                  ticket.ticketId === null ? (
                    '—'
                  ) : (
                    <a key="t" href={`/tickets/${ticket.ticketId}`} onClick={onLink}>
                      <Ltr>#{ticket.ticketNumber ?? ''}</Ltr>
                    </a>
                  ),
                ],
              ]}
            />
          </div>
        </Card>
        <div className="ops-actions">
          {mayReply && ticket.unread && (
            <Button disabled={run.isPending} onClick={() => act('MARK_READ')}>
              {t('web.rick_read')}
            </Button>
          )}
          {mayReply && ticket.owner === 'AI' && (
            <Button disabled={run.isPending} onClick={() => act('TAKE_OVER')}>
              {t('web.rick_take')}
            </Button>
          )}
          {mayReply && ticket.owner === 'HUMAN' && detail.automatic && (
            <Button disabled={run.isPending} onClick={() => act('RETURN_TO_AI')}>
              {t('web.rick_return')}
            </Button>
          )}
          {mayClose && open && (
            <Button disabled={run.isPending} onClick={() => act('CLOSE')}>
              {t('web.rick_close')}
            </Button>
          )}
          {mayClose && ticket.status === 'closed' && (
            <Button disabled={run.isPending} onClick={() => act('REOPEN')}>
              {t('web.rick_reopen')}
            </Button>
          )}
          {mayRecharge && detail.emergency && (
            <Button disabled={run.isPending} onClick={() => setAsking(true)}>
              {t('web.rick_emergency')}
            </Button>
          )}
        </div>
        {mayLink && ticket.identity !== 'VERIFIED' && (
          <Card title={t('web.rick_link')}>
            <form
              className="stack"
              onSubmit={(event) => {
                event.preventDefault();
                run.mutate(() => linkRickpanelTicket(ticket.id, service.trim()));
              }}
            >
              <p className="muted small">{t('web.rick_link_hint')}</p>
              <Field label={t('web.rick_link_id')} htmlFor="rick-service">
                <Input
                  id="rick-service"
                  dir="ltr"
                  value={service}
                  onChange={(event) => setService(event.target.value)}
                />
              </Field>
              <Button
                type="submit"
                disabled={run.isPending || !/^[0-9a-f-]{36}$/iu.test(service.trim())}
              >
                {t('web.rick_link_do')}
              </Button>
            </form>
          </Card>
        )}
        {mayExplain && ticket.ticketId !== null && (
          <WhyPanel channel="TICKET" thread={ticket.ticketId} />
        )}
      </div>
      {asking && (
        <ConfirmDialog
          title={t('web.rick_emergency')}
          question={t('web.rick_emergency_confirm')}
          confirmLabel={t('web.rick_emergency')}
          cancelLabel={t('web.ap_cancel')}
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            recharge();
          }}
        />
      )}
    </div>
  );
}

// --- the per-panel switches -------------------------------------------------------------------------

export function RickpanelSettings({ mayConfigure }: { mayConfigure: boolean }) {
  const query = useQuery({
    queryKey: ['rickpanel-support-panels'],
    queryFn: fetchRickpanelSupportPanels,
  });
  return (
    <Fold name={t('web.rick_settings')}>
      <p className="muted small">{t('web.rick_settings_hint')}</p>
      <StateSwitch
        query={query}
        isEmpty={query.data?.panels.length === 0}
        empty={<Empty title={t('web.rick_none')} variant="compact" />}
      >
        <div className="stack">
          {query.data?.panels.map((panel) => (
            <PanelSettings
              key={`${panel.panelId}:${String(panel.version)}`}
              panel={panel}
              mayConfigure={mayConfigure}
            />
          ))}
        </div>
      </StateSwitch>
    </Fold>
  );
}

function PanelSettings({
  panel,
  mayConfigure,
}: {
  panel: RickpanelSupportConfigView;
  mayConfigure: boolean;
}) {
  const queries = useQueryClient();
  const toast = useToast();
  const [config, setConfig] = useState(panel.config);
  const [acknowledged, setAcknowledged] = useState(false);
  const starting = config.syncEnabled && !panel.config.syncEnabled;
  const save = useMutation({
    mutationFn: () =>
      saveRickpanelSupport(panel.panelId, {
        expectedVersion: panel.version,
        config,
        acknowledgeReadSideEffect: acknowledged,
      }),
    retry: false,
    onSuccess: async () => {
      toast({ tone: 'ok', message: t('web.rick_saved') });
      await queries.invalidateQueries({ queryKey: ['rickpanel-support-panels'] });
    },
  });
  const set = (patch: Partial<typeof config>) => setConfig({ ...config, ...patch });
  const disabled = !mayConfigure || save.isPending;
  return (
    <Card title={<bdi>{panel.panelName}</bdi>}>
      <div className="stack">
        <ToggleRow
          title={t('web.rick_set_sync')}
          description={t('web.rick_set_sync_hint')}
          checked={config.syncEnabled}
          disabled={disabled}
          onChange={(syncEnabled) => set({ syncEnabled })}
        />
        {starting && (
          <Banner tone="warn">
            <div className="stack">
              <span>{t('web.rick_set_ack')}</span>
              <Checkbox
                label={t('web.rick_set_ack_do')}
                checked={acknowledged}
                onChange={setAcknowledged}
              />
            </div>
          </Banner>
        )}
        <ToggleRow
          title={t('web.rick_set_assist')}
          description={t('web.rick_set_assist_hint')}
          checked={config.assistEnabled}
          disabled={disabled}
          onChange={(assistEnabled) => set({ assistEnabled })}
        />
        <ToggleRow
          title={t('web.rick_set_auto')}
          description={t('web.rick_set_auto_hint')}
          checked={config.autoReplyEnabled}
          disabled={disabled}
          danger
          onChange={(autoReplyEnabled) => set({ autoReplyEnabled })}
        />
        <ToggleRow
          title={t('web.rick_set_words')}
          description={t('web.rick_set_words_hint')}
          checked={config.wordsEnabled}
          disabled={disabled}
          onChange={(wordsEnabled) =>
            set({ wordsEnabled, deliveryChoice: wordsEnabled ? 'BOTH' : 'LINK' })
          }
        />
        {config.wordsEnabled && (
          <Field label={t('web.rick_set_choice')} htmlFor={`choice-${panel.panelId}`}>
            <Select
              id={`choice-${panel.panelId}`}
              disabled={disabled}
              value={config.deliveryChoice}
              onChange={(event) => set({ deliveryChoice: event.target.value as 'LINK' })}
            >
              {SERVICE_DELIVERY_CHOICES.map((value) => (
                <option key={value} value={value}>
                  {t(`web.rick_c_${value}`)}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field
          label={t('web.rick_set_emergency')}
          hint={t('web.rick_set_emergency_hint')}
          htmlFor={`emergency-${panel.panelId}`}
        >
          <Select
            id={`emergency-${panel.panelId}`}
            disabled={disabled}
            value={config.emergencyMode}
            onChange={(event) => set({ emergencyMode: event.target.value as 'OFF' })}
          >
            {EMERGENCY_RECHARGE_MODES.map((value) => (
              <option key={value} value={value}>
                {t(`web.rick_em_${value}`)}
              </option>
            ))}
          </Select>
        </Field>
        <p className="muted small">
          {t('web.rick_last_sync')}:{' '}
          {panel.lastSyncAt === null ? t('web.rick_never') : formatTimestamp(panel.lastSyncAt)}
        </p>
        {panel.lastError !== null && (
          <Banner tone="warn">{fill('web.rick_last_error', { reason: panel.lastError })}</Banner>
        )}
        {save.isError && (
          <Banner tone="danger" role="alert">
            {messageFor(save.error)}
            <ErrorRef error={save.error} />
          </Banner>
        )}
        {mayConfigure && (
          <Button
            variant="primary"
            disabled={
              disabled ||
              (starting && !acknowledged) ||
              JSON.stringify(config) === JSON.stringify(panel.config)
            }
            onClick={() => save.mutate()}
          >
            {t('web.rick_save')}
          </Button>
        )}
      </div>
    </Card>
  );
}
