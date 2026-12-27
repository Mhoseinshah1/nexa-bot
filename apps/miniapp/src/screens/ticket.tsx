import { useRef, useState, type FormEvent } from 'react';
import {
  MINIAPP_ROUTES,
  TICKET_MESSAGE_MAX_LENGTH,
  miniAppTicketCategoriesResponseSchema,
  miniAppTicketDetailSchema,
  type MiniAppTicketDetail,
} from '@nexa/contracts';
import { useApp } from '../app.js';
import { ApiError, newKey } from '../api.js';
import { t, type MiniAppKey } from '../i18n/t.js';
import { dateTime } from '../format.js';
import { Button, Card, Loading, errorText, useLoad } from '../ui.js';
import { statusBadge } from './support.js';
import '../styles/approved-account.css';

const TICKET_ERRORS: Readonly<Record<string, MiniAppKey>> = {
  'ticket.closed': 'miniapp.ticket_closed',
  'ticket.open_limit': 'miniapp.ticket_open_limit',
  'ticket.message_limit': 'miniapp.ticket_message_limit',
  'ticket.message_invalid': 'miniapp.ticket_invalid',
  'ticket.category_not_found': 'miniapp.ticket_category_gone',
};

function ticketErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const key = TICKET_ERRORS[error.code];
    if (key !== undefined) return t(key);
  }
  return errorText(error);
}

/** The new-ticket form: a category and the first message, as the bot's ticket flow asks for them. */
export function NewTicket({ previousTicketId }: { readonly previousTicketId?: string }) {
  const { api, replace } = useApp();
  const { loaded, reload } = useLoad(
    () => api.get(MINIAPP_ROUTES.ticketCategories, {}, miniAppTicketCategoriesResponseSchema),
    [api],
  );
  const [categoryId, setCategoryId] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const followUpKey = useRef<{ fingerprint: string; key: string } | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { categoryId, text };
      const fingerprint = JSON.stringify([previousTicketId, categoryId, text]);
      if (previousTicketId !== undefined && followUpKey.current?.fingerprint !== fingerprint) {
        followUpKey.current = { fingerprint, key: newKey() };
      }
      const opened =
        previousTicketId === undefined
          ? await api.post(MINIAPP_ROUTES.tickets, {}, miniAppTicketDetailSchema, body)
          : await api.post(
              MINIAPP_ROUTES.ticketFollowUp,
              { ticketId: previousTicketId },
              miniAppTicketDetailSchema,
              body,
              followUpKey.current?.key,
            );
      followUpKey.current = null;
      replace({ name: 'ticket', ticketId: opened.id });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status >= 400 && failure.status < 500) {
        followUpKey.current = null;
      }
      setError(ticketErrorText(failure));
      setBusy(false);
    }
  };

  return (
    <main className="page account-page ticket-compose-page">
      <h1 className="title">{t('miniapp.ticket_new_title')}</h1>
      <Loading loaded={loaded} reload={reload}>
        {(result) =>
          result.items.length === 0 ? (
            <p className="muted">{t('miniapp.ticket_category_none')}</p>
          ) : (
            <Card className="ticket-compose-card">
              <form
                className="compose ticket-compose-form"
                onSubmit={(event) => void submit(event)}
              >
                <label className="field">
                  {t('miniapp.ticket_category')}
                  <select
                    value={categoryId}
                    onChange={(event) => setCategoryId(event.target.value)}
                    required
                  >
                    <option value="" disabled />
                    {result.items.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  {t('miniapp.ticket_text')}
                  <textarea
                    value={text}
                    maxLength={TICKET_MESSAGE_MAX_LENGTH}
                    placeholder={t('miniapp.ticket_text_placeholder')}
                    onChange={(event) => setText(event.target.value)}
                    required
                  />
                </label>
                {error !== null && <p className="error">{error}</p>}
                <Button
                  type="submit"
                  primary
                  disabled={busy || categoryId === '' || text.trim() === ''}
                >
                  {t('miniapp.ticket_submit')}
                </Button>
              </form>
            </Card>
          )
        }
      </Loading>
    </main>
  );
}

/** One ticket: its conversation and, while it is open, the reply box. */
export function Ticket({ ticketId }: { ticketId: string }) {
  const { api } = useApp();
  const { loaded, reload } = useLoad(
    () => api.get(MINIAPP_ROUTES.ticket, { ticketId }, miniAppTicketDetailSchema),
    [api, ticketId],
  );
  return (
    <main className="page account-page ticket-page">
      <Loading loaded={loaded} reload={reload}>
        {(ticket) => <Conversation initial={ticket} />}
      </Loading>
    </main>
  );
}

function Conversation({ initial }: { initial: MiniAppTicketDetail }) {
  const { api, replace } = useApp();
  const [ticket, setTicket] = useState(initial);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const updated = await api.post(
        MINIAPP_ROUTES.ticketReplies,
        { ticketId: ticket.id },
        miniAppTicketDetailSchema,
        { text },
      );
      setTicket(updated);
      setText('');
    } catch (failure) {
      setError(ticketErrorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const reopen = async () => {
    setBusy(true);
    setError(null);
    try {
      setTicket(
        await api.post(
          MINIAPP_ROUTES.ticketReopen,
          { ticketId: ticket.id },
          miniAppTicketDetailSchema,
          {},
        ),
      );
    } catch (failure) {
      setError(ticketErrorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const updates = new Map<number, string[]>();
  for (const update of ticket.systemUpdates ?? []) {
    const group = updates.get(update.beforeMessage) ?? [];
    group.push(update.createdAt);
    updates.set(update.beforeMessage, group);
  }
  const systemLines = (index: number) =>
    (updates.get(index) ?? []).map((at, offset) => (
      <p key={`system:${index}:${offset}`} className="muted">
        {t('miniapp.ticket_system_event')} · {dateTime(at)}
      </p>
    ));

  return (
    <section className="ticket-conversation">
      <div className="page-head">
        <h1 className="title">
          {ticket.subject ?? t('miniapp.support_ticket_untitled', { code: ticket.code ?? '' })}
        </h1>
        {statusBadge(ticket.status)}
      </div>
      <p className="muted">
        {[ticket.code, ticket.categoryTitle].filter((part) => part !== null).join(' · ')}
      </p>
      <Card className="ticket-thread-card">
        <div className="thread">
          {ticket.messages.flatMap((message, index) => [
            ...systemLines(index),
            <div
              key={`${message.createdAt}:${message.author}:${index}`}
              className={
                message.author === 'CUSTOMER' ? 'bubble bubble-mine' : 'bubble bubble-theirs'
              }
            >
              <small>
                {t(`miniapp.ticket_author_${message.author}`)} · {dateTime(message.createdAt)}
              </small>
              {message.text}
              {message.hasAttachment && <small>{t('miniapp.ticket_attachment')}</small>}
            </div>,
          ])}
          {systemLines(ticket.messages.length)}
        </div>
      </Card>
      {ticket.previousTicketId !== undefined && (
        <Button onClick={() => replace({ name: 'ticket', ticketId: ticket.previousTicketId! })}>
          {t('miniapp.ticket_previous')}
        </Button>
      )}
      {ticket.status === 'CLOSED' ? (
        <>
          <p className="muted">{t('miniapp.ticket_closed')}</p>
          {error !== null && <p className="error">{error}</p>}
          {ticket.canReopen === true ? (
            <Button primary disabled={busy} onClick={() => void reopen()}>
              {t('miniapp.ticket_reopen')}
            </Button>
          ) : (
            <Button
              primary
              onClick={() =>
                replace({
                  name: 'ticket-new',
                  ...(ticket.canFollowUp === true ? { previousTicketId: ticket.id } : {}),
                })
              }
            >
              {t('miniapp.support_new_ticket')}
            </Button>
          )}
        </>
      ) : (
        <form className="compose ticket-reply-form" onSubmit={(event) => void send(event)}>
          <label className="visually-hidden" htmlFor="ticket-reply">
            {t('miniapp.ticket_reply_label')}
          </label>
          <textarea
            id="ticket-reply"
            value={text}
            maxLength={TICKET_MESSAGE_MAX_LENGTH}
            placeholder={t('miniapp.ticket_reply_placeholder')}
            onChange={(event) => setText(event.target.value)}
          />
          {error !== null && <p className="error">{error}</p>}
          <Button type="submit" primary disabled={busy || text.trim() === ''}>
            {t('miniapp.ticket_reply_send')}
          </Button>
        </form>
      )}
    </section>
  );
}
