import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { AssistantTurn } from '@nexa/contracts';
import { askAssistant, assistantStore } from '../api/client';
import { t } from '../i18n/web.fa';
import { Badge, Banner, Button, Card, Field, Num, PageHead, StateSwitch } from '../ui/kit';
import { Icon } from '../ui/icons';
import '../styles/pages/support-assistant.css';

export function SupportAssistantPage({
  denied,
  canManage,
}: {
  denied: boolean;
  canManage: boolean;
}) {
  const query = useQuery({
    queryKey: ['incident-assistant'],
    queryFn: ({ signal }) => assistantStore(signal),
    enabled: !denied,
    refetchInterval: 60_000,
    staleTime: 0,
  });
  const info = denied ? undefined : query.data;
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
            <Conversation
              key={info.tenantId}
              tenantId={info.tenantId}
              canManage={canManage}
              due={info.reviewDue}
              refresh={() => void query.refetch()}
            />
          ) : (
            <Banner tone="info">{t('web.assistant_off')}</Banner>
          ))}
      </StateSwitch>
    </>
  );
}
interface Exchange {
  text: string;
  reply: Awaited<ReturnType<typeof askAssistant>>;
}
function Conversation({
  tenantId,
  canManage,
  due,
  refresh,
}: {
  tenantId: string;
  canManage: boolean;
  due: number;
  refresh: () => void;
}) {
  const [messages, update] = useState<Exchange[]>([]);
  const [draft, setDraft] = useState('');
  const [active, setActive] = useState(false);
  const [expired, setExpired] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const latest = messages.at(-1);
  const pending = active ? latest?.reply.proposal : undefined;
  const busy = useRef(false);
  const send = useMutation({
    mutationFn: (turn: AssistantTurn) => askAssistant(tenantId, turn),
    retry: false,
    onSuccess: (reply, turn) => {
      update((prev) => [
        ...prev.slice(-29),
        { text: turn.kind === 'CONFIRM' ? t('web.assistant_confirm') : turn.text, reply },
      ]);
      setExpired(false);
      setActive(true);
      if (turn.kind === 'CONFIRM') refresh();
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
  const submit = (turn: AssistantTurn) => {
    if (busy.current) return;
    busy.current = true;
    setActive(false);
    send.mutate(turn);
  };
  const ask = (text: string, selectedId?: string) => {
    if (!text.trim() || busy.current) return;
    submit({ kind: 'ASK', text: text.trim(), ...(selectedId ? { selectedId } : {}) });
    if (text === draft) setDraft('');
  };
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
                <div className="assistant-note mine">
                  <strong>{t('web.assistant_me')}</strong>
                  <p dir="auto">{text}</p>
                </div>
                <div className="assistant-note">
                  <strong>
                    <Icon name="zap" /> {t('web.assistant_agent')}
                  </strong>
                  <p>{reply.text}</p>
                  {active && i === messages.length - 1 && (
                    <div className="assistant-choices">
                      {reply.choices?.map((choice) => (
                        <Button key={choice.id} onClick={() => ask(text, choice.id)}>
                          {choice.label}
                        </Button>
                      ))}
                      {pending &&
                        canManage &&
                        (expired ? (
                          <Banner tone="warn">{t('web.assistant_expired')}</Banner>
                        ) : (
                          <>
                            <Button
                              variant="primary"
                              onClick={() => submit({ kind: 'CONFIRM', token: pending.token })}
                            >
                              {t('web.assistant_confirm')}
                            </Button>
                            <Button
                              onClick={() => {
                                setActive(false);
                                editor.current?.focus();
                              }}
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
                  maxLength={1000}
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
      <div className="stack">
        <Card title={t('web.assistant_history')}>
          <div className="stack">
            <div className="assistant-count">
              <span>{t('web.assistant_review')}</span>
              <Badge tone={due ? 'warn' : 'neutral'}>
                <Num value={due} />
              </Badge>
            </div>
            {due > 0 && <Banner tone="warn">{t('web.assistant_due')}</Banner>}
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
        <p className="muted small">{t('web.assistant_policy')}</p>
      </div>
    </div>
  );
}
