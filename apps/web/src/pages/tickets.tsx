import { SupportImageReviewButton, useSupportImageReviewAvailable } from './support-image-review';
import { SupportTroubleshootingView } from './support-troubleshooting-view';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { keepPageWhileTurning } from '../ui/paging';
import { PAYMENT_STATE_LABELS } from '../payment-labels';
import {
  TICKET_CATEGORY_TITLE_MAX_LENGTH,
  businessHandoffReasonOf,
  TICKET_MESSAGE_MAX_LENGTH,
  TICKET_PRIORITIES,
  TICKET_REPLY_FILE_MIME_TYPES,
  TICKET_REPLY_FILE_TYPES,
  TICKET_STATUSES,
  isTicketTextWithinBound,
  normalizeTicketCategoryTitle,
  normalizeTicketText,
  ticketManualEvent,
  ticketReplyFileRefusal,
  ticketReplyFileTypeOf,
  type CustomerNotificationState,
  type SessionResponse,
  type TicketCategoryView,
  type TicketDetailResponse,
  type TicketMessageView,
  type TicketPriority,
  type TicketReplyAttachment,
  type TicketReplyFileRefusal,
  type TicketStatus,
  type TicketSummary,
} from '@nexa/contracts';
import {
  ApiError,
  assignTicket,
  createTicketCategory,
  fetchTicket,
  fetchTicketAssignees,
  fetchTicketAttachment,
  fetchTicketCategories,
  fetchTickets,
  replyToTicket,
  setTicketLinks,
  setTicketPriority,
  setTicketStatus,
  setTicketKeepOpen,
  updateTicketCategory,
  type TicketFilters,
} from '../api/client';
import { formatTimestamp, splitBytes } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { CodeText, CopyCodeButton, CopyIdButton, RecordLink, TechnicalIds } from '../ui/record-ref';
import { setQueries, setQuery, useLinkHandler, type Route } from '../router';
import { HandoffContextView } from './handoff-context';
import { SupportHandoffQuality } from './support-handoff-quality';
import { OpsActionDrawer } from './ops-drawer';
import { HANDOFF_LABELS } from './handoff-labels';
import { useSubmissionKey } from '../submission-key';
import { mayRequest } from '../view-state';
import { messageFor } from './settings';
// The FAQ's sort-order reader: the same bounds (0..100 000) and the same digit rules.
import { sortOrderOf } from './support';
import { SourceBadge } from '../ui/source-badge';
import {
  Badge,
  Banner,
  Card,
  CellMain,
  ChipDivider,
  DetailHead,
  Disclosure,
  CursorPager,
  DataTable,
  Empty,
  Field,
  FilterChip,
  FilterChips,
  IdentityCell,
  KV,
  Ltr,
  PageHead,
  StateSwitch,
  useToast,
  useUnsavedChanges,
  type Column,
  type Tone,
  LIST_PAGE_SIZE,
} from '../ui/kit';
import { ListFreshness, listRouteKey, useDebouncedApply } from '../ui/list-search';
import { Icon } from '../ui/icons';
import { AttentionStrip, CardRows, KpiRow, QuickAction } from '../ui/redesign';
import { DateField } from '../ui/date-field';
import { FilePicker } from '../ui/file-picker';
import { ListFilterBar } from '../ui/filter-bar';
import { ActionPanel } from '../ui/action-panel';
import { SavedViewsMenu } from '../ui/saved-views-menu';
import { routeViewRegistration, type SavedViewsRegistration } from '../ui/saved-views';
import { dayRangeLabel } from '../ops-list-filters';
// Review N8 (PR #240): the status vocabulary lives in its own module, shared with Customer 360.
import { TICKET_STATUS_LABELS, TICKET_STATUS_TONES as STATUS_TONES } from '../ticket-labels';
import { ErrorRef } from '../ui/technical-details';
// Kept importable from this page under the names it exported before the move.
export { TICKET_STATUS_LABELS, STATUS_TONES };

/**
 * Support tickets (WP-A7) — the inbox, one conversation, and the categories customers
 * choose from.
 *
 * Nothing here decides anything. The server charges `tickets.view` to read, `tickets.reply`
 * to answer, `tickets.assign` for the assignee, priority and linked context, `tickets.close`
 * for every status change, and `tickets.categories.edit` for the categories — inside its own
 * transactions. The `may*` props only decide what is DRAWN. No write here asks for a reason:
 * a reply or a status change is ordinary support work, and the server audits each one.
 *
 * A reply is a row the moment it is sent. Whether Telegram delivered it is shown beside it,
 * read from the customer notification lane, and a failed delivery never takes the reply
 * away: the customer reads it in the bot's ticket view either way.
 */

const PRIORITY_LABELS: Readonly<Record<TicketPriority, WebKey>> = {
  LOW: 'web.ticket_priority_low',
  NORMAL: 'web.ticket_priority_normal',
  HIGH: 'web.ticket_priority_high',
  URGENT: 'web.ticket_priority_urgent',
};

const PRIORITY_TONES: Readonly<Record<TicketPriority, Tone>> = {
  LOW: 'neutral',
  NORMAL: 'info',
  HIGH: 'warn',
  URGENT: 'danger',
};

const DELIVERY_LABELS: Readonly<Record<CustomerNotificationState, WebKey>> = {
  PENDING: 'web.ticket_delivery_pending',
  DELIVERED: 'web.ticket_delivery_delivered',
  UNCONFIRMED: 'web.ticket_delivery_unconfirmed',
  FAILED: 'web.ticket_delivery_failed',
  SUPERSEDED: 'web.ticket_delivery_superseded',
};

const DELIVERY_TONES: Readonly<Record<CustomerNotificationState, Tone>> = {
  PENDING: 'warn',
  DELIVERED: 'ok',
  UNCONFIRMED: 'warn',
  FAILED: 'danger',
  SUPERSEDED: 'neutral',
};

const SYSTEM_LABELS: Readonly<Record<string, WebKey | undefined>> = {
  CLOSED_BY_CUSTOMER: 'web.ticket_system_closed_by_customer',
  CLOSED_BY_SUPPORT: 'web.ticket_system_closed_by_support',
  REOPENED_BY_SUPPORT: 'web.ticket_system_reopened',
  ESCALATED_FROM_BUSINESS_CHAT: 'web.ticket_system_escalated',
};

/** The button each operator status change is drawn as. */
const STATUS_ACTIONS: Readonly<Record<TicketStatus, WebKey>> = {
  OPEN: 'web.ticket_status_open',
  WAITING_FOR_CUSTOMER: 'web.ticket_action_wait_customer',
  WAITING_FOR_SUPPORT: 'web.ticket_action_wait_support',
  CLOSED: 'web.ticket_action_close',
};

/** The refusals this page can name better than the server's English sentence. */
const FAULTS: Readonly<Record<string, WebKey>> = {
  'ticket.closed': 'web.ticket_fault_closed',
  'ticket.transition_invalid': 'web.ticket_fault_transition',
  'ticket.message_invalid': 'web.ticket_fault_message',
  'ticket.message_limit': 'web.ticket_fault_message_limit',
  'ticket.assignee_invalid': 'web.ticket_fault_assignee',
  'ticket.link_invalid': 'web.ticket_fault_link',
  'ticket.category_invalid': 'web.ticket_fault_category',
  'ticket.category_limit': 'web.ticket_fault_category_limit',
  'ticket.category_not_found': 'web.ticket_fault_category_missing',
  'ticket.not_found': 'web.ticket_fault_not_found',
  'ticket.attachment_unavailable': 'web.ticket_fault_attachment',
  'ticket.attachment_storage_full': 'web.ticket_fault_storage_full',
  'platform.idempotency_payload_mismatch': 'web.ticket_fault_retry',
};

/** HF-A7: why support's file was refused — by this page before upload, or by the server. */
export const REPLY_FILE_FAULTS: Readonly<Record<TicketReplyFileRefusal, WebKey>> = {
  EMPTY: 'web.ticket_reply_file_empty',
  TYPE_NOT_ALLOWED: 'web.ticket_reply_file_type',
  TOO_LARGE: 'web.ticket_reply_file_too_large',
  NAME_NOT_ALLOWED: 'web.ticket_reply_file_name',
  CONTENT_MISMATCH: 'web.ticket_reply_file_content',
};

export function ticketFault(error: unknown): string {
  if (error instanceof ApiError) {
    // The server's own judgement of support's file names which rule refused it.
    const refusal = error.details?.refusal;
    if (
      error.code === 'ticket.attachment_refused' &&
      typeof refusal === 'string' &&
      refusal in REPLY_FILE_FAULTS
    ) {
      return t(REPLY_FILE_FAULTS[refusal as TicketReplyFileRefusal]);
    }
    const key = FAULTS[error.code];
    if (key !== undefined) return t(key);
  }
  return messageFor(error);
}

/** Support's chosen file, read and judged in the browser, or the reason it cannot be sent. */
export type PickedReplyFile =
  | { readonly kind: 'NONE' }
  /** A chosen file still being read: nothing may be sent until it is judged. */
  | { readonly kind: 'READING' }
  | { readonly kind: 'INVALID'; readonly reason: WebKey }
  | {
      readonly kind: 'READY';
      readonly attachment: TicketReplyAttachment;
      readonly byteLength: number;
    };

/** Bytes as base64, in chunks so a ten-megabyte file does not overflow the argument list. */
function base64Of(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.byteLength; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/**
 * Reads the chosen file and asks the SAME rule the server asks (`ticketReplyFileRefusal`):
 * the declared type, its size bound, the name, and the bytes' own signature. This only spares
 * the operator an upload the server would refuse; the server decodes the bytes and asks again.
 * A browser that declares no type is judged by the name's extension, and still by the bytes.
 */
export function readReplyFile(file: File): Promise<PickedReplyFile> {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  const declared =
    file.type !== ''
      ? file.type
      : (TICKET_REPLY_FILE_TYPES.find((type) =>
          (type.extensions as readonly string[]).includes(extension),
        )?.mimeType ?? '');
  const type = ticketReplyFileTypeOf(declared);
  const invalid = (reason: TicketReplyFileRefusal): Promise<PickedReplyFile> =>
    Promise.resolve({ kind: 'INVALID', reason: REPLY_FILE_FAULTS[reason] });
  // Refused before a byte is read: an unlisted type, an empty file, or one over its bound.
  if (type === undefined) return invalid('TYPE_NOT_ALLOWED');
  if (file.size === 0) return invalid('EMPTY');
  if (file.size > type.maxBytes) return invalid('TOO_LARGE');
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve({ kind: 'INVALID', reason: 'web.ticket_reply_file_unreadable' });
    reader.onload = () => {
      const result = reader.result;
      if (result === null || typeof result === 'string') {
        resolve({ kind: 'INVALID', reason: 'web.ticket_reply_file_unreadable' });
        return;
      }
      const bytes = new Uint8Array(result);
      const refusal = ticketReplyFileRefusal({ fileName: file.name, mimeType: declared, bytes });
      if (refusal !== null) {
        resolve({ kind: 'INVALID', reason: REPLY_FILE_FAULTS[refusal] });
        return;
      }
      resolve({
        kind: 'READY',
        attachment: {
          fileName: file.name,
          mimeType: type.mimeType,
          contentBase64: base64Of(bytes),
        },
        byteLength: bytes.byteLength,
      });
    };
    reader.readAsArrayBuffer(file);
  });
}

/** A `YYYY-MM-DD` from a date input, as the operator's own midnight, or null. */
export function dayStart(day: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) return null;
  const at = new Date(`${day}T00:00:00`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The midnight AFTER a day, so `[from, to)` includes the whole of the last day chosen. */
export function dayEnd(day: string): string | null {
  const start = dayStart(day);
  if (start === null) return null;
  const at = new Date(`${day}T00:00:00`);
  at.setDate(at.getDate() + 1);
  return at.toISOString();
}

function statusOf(raw: string | null): TicketStatus | null {
  return raw !== null && (TICKET_STATUSES as readonly string[]).includes(raw)
    ? (raw as TicketStatus)
    : null;
}

function StatusBadge({ status }: { status: TicketStatus }) {
  return <Badge tone={STATUS_TONES[status]}>{t(TICKET_STATUS_LABELS[status])}</Badge>;
}

function PriorityBadge({ priority }: { priority: TicketPriority }) {
  return <Badge tone={PRIORITY_TONES[priority]}>{t(PRIORITY_LABELS[priority])}</Badge>;
}

function Dash() {
  return <span className="faint">—</span>;
}

/** The id of the administrator signed in, from the session the shell already holds. */
function useViewerId(): string | null {
  const queries = useQueryClient();
  return queries.getQueryData<SessionResponse | null>(['session'])?.admin.id ?? null;
}

// ---------------------------------------------------------------------------------------
// The inbox
// ---------------------------------------------------------------------------------------

/** The inbox's filter parameters: what a saved view holds and the clear button clears. */
const TICKET_VIEW_KEYS = [
  'status',
  'awaiting',
  'categoryId',
  'customer',
  'assigned',
  'from',
  'to',
] as const;

/**
 * Saved views (W1.4) over the inbox's URL filters, with the demo's three presets. Applying
 * one is the same navigation the page's own controls make; no count is offered (the server
 * has no total for a filter).
 */
export function ticketViews(route: Route): SavedViewsRegistration {
  return routeViewRegistration(route, 'tickets', TICKET_VIEW_KEYS, [
    { id: 'awaiting', name: 'web.tickets_view_awaiting', state: { awaiting: 'support' } },
    { id: 'mine', name: 'web.tickets_view_mine', state: { assigned: 'me', awaiting: 'support' } },
    { id: 'unassigned', name: 'web.tickets_view_unassigned', state: { assigned: 'none' } },
  ]);
}

export function TicketsPage({
  route,
  denied,
  mayAssign,
  mayEditCategories,
}: {
  route: Route;
  denied: boolean;
  mayAssign: boolean;
  mayEditCategories: boolean;
}) {
  const onLink = useLinkHandler();
  const status = statusOf(route.query.get('status'));
  const signalFilter = route.query.get('feedback');
  const feedback =
    signalFilter === 'feedback' || signalFilter === 'disagreement' ? signalFilter : null;
  // Review N1: the "awaiting support" facet the sidebar's and Customer 360's counts open.
  const awaiting = route.query.get('awaiting') === 'support' ? ('support' as const) : null;
  const categoryId = route.query.get('categoryId') ?? '';
  const customer = route.query.get('customer') ?? '';
  const assigned = route.query.get('assigned') ?? '';
  const fromDay = route.query.get('from') ?? '';
  const toDay = route.query.get('to') ?? '';

  // The typed fields FOLLOW the applied values; see `/orders` for why this is derived.
  const appliedSignature = [customer, fromDay, toDay].join('|');
  const [draft, setDraft] = useState({ signature: appliedSignature, customer, fromDay, toDay });
  const fresh = draft.signature === appliedSignature;
  const draftCustomer = fresh ? draft.customer : customer;
  const draftFrom = fresh ? draft.fromDay : fromDay;
  const draftTo = fresh ? draft.toDay : toDay;
  const edit = (patch: Partial<{ customer: string; fromDay: string; toDay: string }>) =>
    setDraft({
      signature: appliedSignature,
      customer: draftCustomer,
      fromDay: draftFrom,
      toDay: draftTo,
      ...patch,
    });

  const filters: TicketFilters = {
    ...(status === null ? {} : { status }),
    ...(feedback === null ? {} : { feedback }),
    ...(awaiting === null ? {} : { awaiting }),
    ...(categoryId === '' ? {} : { categoryId }),
    ...(customer === '' ? {} : { customer }),
    ...(assigned === '' ? {} : { assigned }),
    ...(dayStart(fromDay) === null ? {} : { from: dayStart(fromDay) as string }),
    ...(dayEnd(toDay) === null ? {} : { to: dayEnd(toDay) as string }),
  };
  // A cursor minted under one filter strands rows under another: the trail is keyed by it.
  const searchSignature = JSON.stringify(filters);
  const [trail, setTrail] = useState<{
    signature: string;
    cursors: readonly { at: string; id: string }[];
  }>({ signature: searchSignature, cursors: [] });
  const cursors = trail.signature === searchSignature ? trail.cursors : [];
  const cursor = cursors[cursors.length - 1];

  const tickets = useQuery(
    keepPageWhileTurning({
      queryKey: ['tickets', searchSignature, cursor ?? null],
      queryFn: () =>
        fetchTickets({
          ...filters,
          limit: LIST_PAGE_SIZE,
          ...(cursor === undefined ? {} : { cursor }),
        }),
      enabled: !denied,
    }),
  );
  const categories = useQuery({
    queryKey: ['ticket-categories'],
    queryFn: fetchTicketCategories,
    enabled: !denied,
  });
  const assignees = useQuery({
    queryKey: ['ticket-assignees'],
    queryFn: fetchTicketAssignees,
    enabled: !denied && mayAssign,
  });

  const rows = tickets.data?.tickets ?? [];
  const nextCursor = tickets.data?.nextCursor ?? null;
  const filtering = searchSignature !== '{}';
  const dateProblem =
    (draftFrom !== '' && dayStart(draftFrom) === null) ||
    (draftTo !== '' && dayEnd(draftTo) === null) ||
    (draftFrom !== '' && draftTo !== '' && draftFrom > draftTo);

  const apply = (event: FormEvent) => {
    event.preventDefault();
    if (dateProblem) return;
    setQueries(route, [
      ['customer', draftCustomer.trim() === '' ? null : draftCustomer.trim()],
      ['from', draftFrom === '' ? null : draftFrom],
      ['to', draftTo === '' ? null : draftTo],
    ]);
  };

  const columns: readonly Column<TicketSummary>[] = [
    {
      key: 'ticket',
      // The number is the row's link and the subject sits beneath it.
      header: `${t('web.ticket_number')}${t('web.list_separator')}${t('web.ticket_subject')}`,
      wrap: true,
      render: (row) => (
        <CellMain
          primary={
            <>
              <a
                href={`/tickets/${encodeURIComponent(row.id)}`}
                onClick={onLink}
                className="strong tickets-number"
              >
                <Ltr>#{row.number}</Ltr>
              </a>{' '}
              {/* PR-C: the ticket's short public code beside its number. */}
              <span className="muted small">
                <CodeText code={row.code} />
              </span>
              <SourceBadge source={row.source} />
              {row.resolutionSignal === 'POSITIVE_FEEDBACK' && (
                <Badge tone="info">{t('web.ticket_feedback')}</Badge>
              )}
              {row.resolutionSignal === 'CUSTOMER_CONFIRMED' && (
                <Badge tone="ok">{t('web.ticket_resolution_confirmed')}</Badge>
              )}
            </>
          }
          secondary={row.subject ?? <Dash />}
        />
      ),
    },
    { key: 'category', header: t('web.ticket_category'), render: (row) => row.categoryTitle },
    // Demo parity: «وضعیت» and «اولویت» are columns of their own again.
    {
      key: 'status',
      header: t('web.status'),
      render: (row) => <StatusBadge status={row.status} />,
    },
    {
      key: 'priority',
      header: t('web.ticket_priority'),
      render: (row) => <PriorityBadge priority={row.priority} />,
    },
    {
      key: 'customer',
      header: t('web.ticket_customer'),
      render: (row) => (
        <IdentityCell
          name={row.customerDisplayName ?? t('web.customer_identity_unknown')}
          username={row.customerUsername}
          id={row.customerTelegramUserId}
          href={`/users/${encodeURIComponent(row.customerId)}`}
        />
      ),
    },
    {
      key: 'assignee',
      header: t('web.ticket_assignee'),
      render: (row) =>
        row.assignedAdminUsername === null ? (
          <span className="muted">{t('web.ticket_unassigned')}</span>
        ) : (
          <Ltr>@{row.assignedAdminUsername}</Ltr>
        ),
    },
    {
      // Demo parity: «آخرین پیام» and «زمان ثبت» are columns of their own again.
      key: 'last',
      header: t('web.ticket_last_message'),
      render: (row) => <span className="nowrap">{formatTimestamp(row.lastMessageAt)}</span>,
    },
    {
      key: 'created',
      header: t('web.ticket_created_at'),
      render: (row) => <span className="nowrap">{formatTimestamp(row.createdAt)}</span>,
    },
  ];

  const requestable = mayRequest(tickets, denied);

  /*
   * FIX-01: the customer field and the two dates apply themselves, debounced, as the
   * /users search does — Enter and «اعمال» still apply at once. A reversed or invalid range
   * is never applied by itself; it waits, with its error under the field. The automatic
   * apply records the trimmed customer as the draft's own signature, so the URL catching up
   * keeps what the operator typed under the caret. The trail is keyed by the filters, so a
   * new search starts at the first page.
   */
  const wantedCustomer = draftCustomer.trim();
  const debounce = useDebouncedApply({
    wanted: [wantedCustomer, draftFrom, draftTo].join('|'),
    applied: appliedSignature,
    routeKey: listRouteKey(route),
    ready: requestable && !dateProblem,
    apply: () => {
      setDraft({
        signature: [wantedCustomer, draftFrom, draftTo].join('|'),
        customer: draftCustomer,
        fromDay: draftFrom,
        toDay: draftTo,
      });
      setQueries(route, [
        ['customer', wantedCustomer === '' ? null : wantedCustomer],
        ['from', draftFrom === '' ? null : draftFrom],
        ['to', draftTo === '' ? null : draftTo],
      ]);
    },
  });
  const editField = (patch: Partial<{ customer: string; fromDay: string; toDay: string }>) => {
    edit(patch);
    debounce.edited();
  };

  return (
    <>
      <PageHead
        title={t('web.tickets_title')}
        actions={<ListFreshness query={tickets} hidden={!requestable} labelled />}
      />

      <Card>
        {requestable && (
          <ListFilterBar
            label={t('web.tickets_title')}
            filters={[
              /*
               * Demo parity (DIFFS tickets #1): the customer search is a filter in the panel,
               * not a row of its own above the table — the toolbar is «فیلترها» and the saved
               * filters only. Same field, same debounce, same URL key; Enter still applies.
               */
              {
                key: 'customer',
                label: t('web.ticket_customer'),
                active: customer === '' ? null : customer,
                onClear: () => {
                  edit({ customer: '' });
                  setQuery(route, 'customer', null);
                },
                wide: true,
                control: (
                  <form className="ops-search" onSubmit={apply}>
                    <input
                      id="tickets-customer"
                      className="input sm"
                      dir="rtl"
                      aria-label={t('web.ticket_customer')}
                      placeholder={t('web.ticket_filter_customer_hint')}
                      title={t('web.ticket_filter_customer_hint')}
                      value={draftCustomer}
                      onChange={(event) => editField({ customer: event.target.value })}
                      {...debounce.composition}
                    />
                    <button type="submit" className="btn primary sm" disabled={dateProblem}>
                      {t('web.users_search_apply')}
                    </button>
                  </form>
                ),
              },
              {
                key: 'status',
                label: t('web.status'),
                active:
                  status !== null
                    ? t(TICKET_STATUS_LABELS[status])
                    : awaiting === 'support'
                      ? t('web.ticket_filter_awaiting_support')
                      : null,
                onClear: () =>
                  setQueries(route, [
                    ['status', null],
                    ['awaiting', null],
                  ]),
                control: (
                  <FilterChips label={t('web.status')}>
                    <FilterChip
                      pressed={status === null && awaiting === null}
                      onClick={() =>
                        setQueries(route, [
                          ['status', null],
                          ['awaiting', null],
                        ])
                      }
                    >
                      {t('web.ticket_filter_all')}
                    </FilterChip>
                    <FilterChip
                      pressed={status === null && awaiting === 'support'}
                      onClick={() =>
                        setQueries(route, [
                          ['status', null],
                          ['awaiting', 'support'],
                        ])
                      }
                    >
                      {t('web.ticket_filter_awaiting_support')}
                    </FilterChip>
                    <ChipDivider />
                    {TICKET_STATUSES.map((value) => (
                      <FilterChip
                        key={value}
                        pressed={status === value && awaiting === null}
                        onClick={() =>
                          setQueries(route, [
                            ['status', value],
                            ['awaiting', null],
                          ])
                        }
                      >
                        {t(TICKET_STATUS_LABELS[value])}
                      </FilterChip>
                    ))}
                  </FilterChips>
                ),
              },
              {
                key: 'category',
                label: t('web.ticket_category'),
                active:
                  categoryId === ''
                    ? null
                    : ((categories.data?.categories ?? []).find((one) => one.id === categoryId)
                        ?.title ?? categoryId),
                onClear: () => setQuery(route, 'categoryId', null),
                control: (
                  <select
                    id="tickets-category"
                    className="input sm"
                    aria-label={t('web.ticket_category')}
                    value={categoryId}
                    onChange={(event) => setQuery(route, 'categoryId', event.target.value || null)}
                  >
                    <option value="">{t('web.ticket_filter_all')}</option>
                    {(categories.data?.categories ?? []).map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.title}
                      </option>
                    ))}
                  </select>
                ),
              },
              {
                key: 'feedback',
                label: t('web.ticket_feedback'),
                active:
                  feedback === null
                    ? null
                    : t(
                        feedback === 'feedback'
                          ? 'web.ticket_feedback'
                          : 'web.ticket_records_disagree',
                      ),
                onClear: () => setQuery(route, 'feedback', null),
                control: (
                  <select
                    id="tickets-feedback"
                    className="input sm"
                    aria-label={t('web.ticket_feedback')}
                    value={feedback ?? ''}
                    onChange={(event) => setQuery(route, 'feedback', event.target.value || null)}
                  >
                    <option value="">{t('web.ticket_filter_all')}</option>
                    <option value="feedback">{t('web.ticket_feedback')}</option>
                    <option value="disagreement">{t('web.ticket_records_disagree')}</option>
                  </select>
                ),
              },
              {
                key: 'assigned',
                label: t('web.ticket_assignee'),
                active:
                  assigned === ''
                    ? null
                    : assigned === 'me'
                      ? t('web.ticket_filter_mine')
                      : assigned === 'none'
                        ? t('web.ticket_unassigned')
                        : (() => {
                            const admin = (assignees.data?.admins ?? []).find(
                              (one) => one.id === assigned,
                            );
                            return admin === undefined ? assigned : `@${admin.username}`;
                          })(),
                onClear: () => setQuery(route, 'assigned', null),
                control: (
                  <select
                    id="tickets-assigned"
                    className="input sm"
                    aria-label={t('web.ticket_assignee')}
                    value={assigned}
                    onChange={(event) => setQuery(route, 'assigned', event.target.value || null)}
                  >
                    <option value="">{t('web.ticket_filter_all')}</option>
                    <option value="me">{t('web.ticket_filter_mine')}</option>
                    <option value="none">{t('web.ticket_unassigned')}</option>
                    {(assignees.data?.admins ?? []).map((admin) => (
                      <option key={admin.id} value={admin.id}>
                        {admin.displayName} (@{admin.username})
                      </option>
                    ))}
                  </select>
                ),
              },
              {
                key: 'dates',
                label: t('web.ops_filter_dates'),
                active: dayRangeLabel(fromDay, toDay),
                onClear: () => {
                  edit({ fromDay: '', toDay: '' });
                  setQueries(route, [
                    ['from', null],
                    ['to', null],
                  ]);
                },
                control: (
                  <div className="ops-date-range">
                    <Field label={t('web.ticket_filter_from')} htmlFor="tickets-from" compact>
                      <DateField
                        id="tickets-from"
                        size="sm"
                        value={draftFrom}
                        onChange={(value) => editField({ fromDay: value })}
                      />
                    </Field>
                    <Field
                      label={t('web.ticket_filter_to')}
                      htmlFor="tickets-to"
                      compact
                      {...(dateProblem ? { error: t('web.ticket_filter_dates_invalid') } : {})}
                    >
                      <DateField
                        id="tickets-to"
                        size="sm"
                        value={draftTo}
                        onChange={(value) => editField({ toDay: value })}
                        invalid={dateProblem}
                      />
                    </Field>
                  </div>
                ),
              },
            ]}
            onClearAll={() => {
              setDraft({ signature: '||', customer: '', fromDay: '', toDay: '' });
              setQueries(
                route,
                TICKET_VIEW_KEYS.map((key) => [key, null] as const),
              );
            }}
            savedViews={<SavedViewsMenu registration={ticketViews(route)} />}
          />
        )}

        <StateSwitch
          query={tickets}
          denied={denied}
          isEmpty={rows.length === 0 && cursors.length === 0}
          empty={
            <Empty
              title={t(filtering ? 'web.tickets_filter_empty' : 'web.tickets_empty')}
              hint={t('web.tickets_empty_hint')}
              icon="inbox"
            />
          }
        >
          <DataTable
            caption={t('web.tickets_title')}
            columns={columns}
            rows={rows}
            rowKey={(row) => row.id}
            rowClassName={(row) => (row.status === 'CLOSED' ? 'tickets-row-closed' : undefined)}
          />
          <CursorPager
            order="newest-first"
            shown={rows.length}
            hasPrevious={cursors.length > 0}
            hasNext={nextCursor !== null}
            onPrevious={() =>
              setTrail({ signature: searchSignature, cursors: cursors.slice(0, -1) })
            }
            onNext={() =>
              nextCursor !== null &&
              setTrail({ signature: searchSignature, cursors: [...cursors, nextCursor] })
            }
          />
        </StateSwitch>
        <Disclosure size="sm" summary={t('web.tickets_about_fold')}>
          <p className="muted small">{t('web.tickets_intro')}</p>
        </Disclosure>
      </Card>

      {/* Demo parity: the categories table is part of the page, not behind a button. */}
      {!denied && (
        <TicketCategoriesCard
          categories={categories.data?.categories ?? []}
          query={categories}
          mayEdit={mayEditCategories}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------------------

function TicketCategoriesCard({
  categories,
  query,
  mayEdit,
}: {
  categories: readonly TicketCategoryView[];
  query: Parameters<typeof StateSwitch>[0]['query'];
  mayEdit: boolean;
}) {
  const notify = useToast();
  const queries = useQueryClient();
  const creation = useSubmissionKey();
  const [title, setTitle] = useState('');
  const [order, setOrder] = useState('');
  // W3: the create form and the two row editors open in drawers, one at a time.
  const [drawer, setDrawer] = useState<
    | { readonly kind: 'create' }
    | { readonly kind: 'rename'; readonly category: TicketCategoryView }
    | null
  >(null);
  // Demo parity: the display order is edited in the table and saved with ONE «ذخیرهٔ ترتیب».
  const [orders, setOrders] = useState<Readonly<Record<string, string>>>({});
  const refresh = () => void queries.invalidateQueries({ queryKey: ['ticket-categories'] });

  const create = useMutation({
    mutationFn: (input: { title: string; sortOrder: number }) =>
      createTicketCategory({ ...input, idempotencyKey: creation.current(input) }),
    onSuccess: () => {
      creation.settle();
      setTitle('');
      setOrder('');
      setDrawer(null);
      notify({ tone: 'ok', message: t('web.ticket_category_created') });
      refresh();
    },
    onError: (error) => creation.settleOn(error),
  });

  const update = useMutation({
    mutationFn: updateTicketCategory,
    onSuccess: ({ changed }) => {
      setDrawer(null);
      notify({
        tone: changed ? 'ok' : 'info',
        message: t(changed ? 'web.ticket_category_saved' : 'web.ticket_no_change'),
      });
      refresh();
    },
    onError: (error) => notify({ tone: 'danger', message: ticketFault(error), error }),
  });

  /*
   * The rows whose typed order differs from the stored one and is valid. Each goes through the
   * SAME `updateTicketCategory({ id, sortOrder })` the per-row order drawer sent; nothing else.
   */
  const orderChanges = categories.flatMap((category) => {
    const typed = orders[category.id];
    if (typed === undefined) return [];
    const next = sortOrderOf(typed === '' ? '0' : typed);
    return next === null || next === category.sortOrder
      ? []
      : [{ id: category.id, sortOrder: next }];
  });
  const orderInvalid = categories.some(
    (category) =>
      orders[category.id] !== undefined &&
      sortOrderOf(orders[category.id] === '' ? '0' : (orders[category.id] as string)) === null,
  );
  useUnsavedChanges(mayEdit && orderChanges.length > 0);
  const saveOrder = useMutation({
    mutationFn: async (changes: readonly { id: string; sortOrder: number }[]) => {
      for (const change of changes) await updateTicketCategory(change);
    },
    onSuccess: () => {
      setOrders({});
      notify({ tone: 'ok', message: t('web.ticket_category_saved') });
      refresh();
    },
    onError: (error) => {
      refresh();
      notify({ tone: 'danger', message: ticketFault(error), error });
    },
  });

  const normalized = normalizeTicketCategoryTitle(title);
  const sortOrder = sortOrderOf(order === '' ? '0' : order);

  const columns: readonly Column<TicketCategoryView>[] = [
    {
      key: 'title',
      header: t('web.ticket_category_title'),
      render: (row) => row.title,
    },
    {
      key: 'order',
      header: t('web.ticket_category_order'),
      render: (row) =>
        mayEdit ? (
          <input
            className="input sm tickets-order"
            inputMode="numeric"
            aria-label={`${t('web.ticket_category_order')} — ${row.title}`}
            value={orders[row.id] ?? String(row.sortOrder)}
            /* Locked while a save runs: its success clears every draft, so an edit made now would be lost. */
            disabled={saveOrder.isPending}
            onChange={(event) =>
              setOrders((current) => ({ ...current, [row.id]: event.target.value }))
            }
          />
        ) : (
          row.sortOrder
        ),
    },
    {
      key: 'active',
      header: t('web.status'),
      render: (row) => (
        <Badge tone={row.isActive ? 'ok' : 'neutral'}>
          {t(row.isActive ? 'web.ticket_category_active' : 'web.ticket_category_hidden')}
        </Badge>
      ),
    },
    ...(mayEdit
      ? [
          {
            key: 'toggle',
            header: '',
            render: (row: TicketCategoryView) => (
              <span className="ops-row-actions">
                <button
                  type="button"
                  className="btn sm ghost"
                  onClick={() => setDrawer({ kind: 'rename', category: row })}
                >
                  <Icon name="edit" size={13} />
                  {t('web.ticket_category_rename')}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={update.isPending}
                  onClick={() => update.mutate({ id: row.id, isActive: !row.isActive })}
                >
                  {t(row.isActive ? 'web.ticket_category_hide' : 'web.ticket_category_show')}
                </button>
              </span>
            ),
          },
        ]
      : []),
  ];

  return (
    <Card
      title={t('web.ticket_categories_title')}
      hint={t('web.ticket_categories_hint')}
      {...(mayEdit
        ? {
            actions: (
              <button
                type="button"
                className="btn sm primary"
                onClick={() => setDrawer({ kind: 'create' })}
              >
                <Icon name="plus" size={14} />
                {t('web.ticket_category_add')}
              </button>
            ),
          }
        : {})}
    >
      <StateSwitch query={query} isEmpty={categories.length === 0}>
        <DataTable
          caption={t('web.ticket_categories_title')}
          columns={columns}
          rows={categories}
          rowKey={(row) => row.id}
        />
        {mayEdit && categories.length > 0 && (
          <div className="form-actions">
            <button
              type="button"
              className="btn primary sm"
              disabled={saveOrder.isPending || orderChanges.length === 0 || orderInvalid}
              onClick={() => saveOrder.mutate(orderChanges)}
            >
              {t('web.ticket_category_reorder')}
            </button>
          </div>
        )}
      </StateSwitch>
      {mayEdit && (
        <OpsActionDrawer
          open={drawer?.kind === 'create'}
          title={t('web.ticket_category_add')}
          dirty={title !== '' || order !== ''}
          onClose={() => {
            setTitle('');
            setOrder('');
            create.reset();
            setDrawer(null);
          }}
        >
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              if (normalized === null || sortOrder === null) return;
              create.mutate({ title: normalized, sortOrder });
            }}
          >
            <Field
              label={t('web.ticket_category_title')}
              hint={t('web.ticket_category_title_hint')}
              htmlFor="ticket-category-title"
            >
              <input
                id="ticket-category-title"
                className="input"
                value={title}
                maxLength={TICKET_CATEGORY_TITLE_MAX_LENGTH * 2}
                onChange={(event) => setTitle(event.target.value)}
              />
            </Field>
            <Field label={t('web.ticket_category_order')} htmlFor="ticket-category-order">
              <input
                id="ticket-category-order"
                className="input tickets-order"
                inputMode="numeric"
                value={order}
                onChange={(event) => setOrder(event.target.value)}
              />
            </Field>
            {create.error !== null && (
              <Banner tone="danger">
                {ticketFault(create.error)}
                <ErrorRef error={create.error} />
              </Banner>
            )}
            <div className="ops-row-actions">
              <button
                type="submit"
                className="btn primary"
                disabled={create.isPending || normalized === null || sortOrder === null}
              >
                {t('web.ticket_category_add')}
              </button>
            </div>
          </form>
        </OpsActionDrawer>
      )}
      {mayEdit && drawer !== null && drawer.kind === 'rename' && (
        <CategoryTitleEditor
          category={drawer.category}
          pending={update.isPending}
          onSave={(input) => update.mutate(input)}
          onClose={() => setDrawer(null)}
        />
      )}
    </Card>
  );
}

function CategoryTitleEditor({
  category,
  pending,
  onSave,
  onClose,
}: {
  category: TicketCategoryView;
  pending: boolean;
  onSave: (input: { id: string; title: string }) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(category.title);
  const normalized = normalizeTicketCategoryTitle(value);
  return (
    <OpsActionDrawer
      open
      title={`${t('web.ticket_category_rename')} — ${category.title}`}
      dirty={value !== category.title}
      onClose={onClose}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (normalized !== null && normalized !== category.title) {
            onSave({ id: category.id, title: normalized });
          }
        }}
      >
        <Field
          label={t('web.ticket_category_title')}
          hint={t('web.ticket_category_title_hint')}
          htmlFor="ticket-category-rename"
        >
          <input
            id="ticket-category-rename"
            className="input"
            value={value}
            maxLength={TICKET_CATEGORY_TITLE_MAX_LENGTH * 2}
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
        <div className="ops-row-actions">
          <button
            type="submit"
            className="btn primary"
            disabled={pending || normalized === null || normalized === category.title}
          >
            {t('web.ticket_category_rename')}
          </button>
        </div>
      </form>
    </OpsActionDrawer>
  );
}

// ---------------------------------------------------------------------------------------
// One ticket
// ---------------------------------------------------------------------------------------

export function TicketDetailPage({
  id,
  denied,
  mayReply,
  mayAssign,
  mayClose,
  mayAssist = false,
  mayReviewSupportImage = false,
}: {
  id: string;
  denied: boolean;
  mayAssist?: boolean;
  mayReply: boolean;
  mayAssign: boolean;
  mayClose: boolean;
  mayReviewSupportImage?: boolean;
}) {
  const ticket = useQuery({
    queryKey: ['ticket', id],
    queryFn: () => fetchTicket(id),
    enabled: !denied,
  });
  const data = ticket.data;
  const onLink = useLinkHandler();
  return (
    <>
      {/* The page keeps ONE level-one heading: loaded, the head card carries it. */}
      {data === undefined && <PageHead title={t('web.ticket_detail')} />}
      <StateSwitch query={ticket} denied={denied}>
        {data !== undefined && (
          <div className="ticket-detail">
            <DetailHead
              level={1}
              back={{ href: '/tickets', label: t('web.tickets_title') }}
              title={
                <>
                  {t('web.ticket_detail')} <Ltr mono={false}>#{data.ticket.number}</Ltr>{' '}
                  <span className="record-ref">
                    <CodeText code={data.ticket.code} />
                    {/* R5C-2 D1: the copy beside the code copies the code; the uuid only from the technical section. */}
                    {data.ticket.code === null ? (
                      <CopyIdButton id={data.ticket.id} />
                    ) : (
                      <CopyCodeButton code={data.ticket.code} />
                    )}
                  </span>
                </>
              }
              badge={
                <>
                  <StatusBadge status={data.ticket.status} />
                  <PriorityBadge priority={data.ticket.priority} />
                </>
              }
              meta={
                <>
                  {data.ticket.subject !== null && (
                    <span className="ca-meta strong">{data.ticket.subject}</span>
                  )}
                  <a
                    href={`/users/${encodeURIComponent(data.customer.id)}`}
                    onClick={onLink}
                    className="ca-meta"
                  >
                    {data.customer.displayName ?? <Ltr>{data.customer.telegramUserId}</Ltr>}
                  </a>
                  <span className="ca-meta">
                    <span className="faint">{t('web.ticket_category')}</span>
                    {data.ticket.categoryTitle}
                  </span>
                  <span className="ca-meta">
                    <span className="faint">{t('web.ticket_assignee')}</span>
                    {data.ticket.assignedAdminUsername === null ? (
                      <span className="muted">{t('web.ticket_unassigned')}</span>
                    ) : (
                      <Ltr mono={false}>@{data.ticket.assignedAdminUsername}</Ltr>
                    )}
                  </span>
                </>
              }
              actions={
                mayAssign || mayClose ? (
                  <TicketActionsBar
                    ticket={data.ticket}
                    mayAssign={mayAssign}
                    mayClose={mayClose}
                  />
                ) : undefined
              }
            />
            {data.ticket.code !== null && <TechnicalIds id={data.ticket.id} />}
            {data.troubleshooting !== undefined && (
              <SupportTroubleshootingView
                evidence={data.troubleshooting}
                account={data.troubleshootingAccount}
              />
            )}
            <AttentionStrip
              items={[
                ...(data.ticket.status === 'WAITING_FOR_SUPPORT'
                  ? [{ key: 'waiting', label: t('web.ticket_attn_waiting_support') }]
                  : []),
                ...(data.ticket.assignedAdminId === null && data.ticket.status !== 'CLOSED'
                  ? [{ key: 'unassigned', label: t('web.ticket_attn_unassigned') }]
                  : []),
              ]}
            />
            <KpiRow
              items={[
                {
                  key: 'created',
                  label: t('web.ticket_created_at'),
                  value: formatTimestamp(data.ticket.createdAt),
                },
                {
                  key: 'last',
                  label: t('web.ticket_last_message'),
                  value: formatTimestamp(data.ticket.lastMessageAt),
                },
                {
                  key: 'closed',
                  label: t('web.ticket_closed_at'),
                  value:
                    data.ticket.closedAt === null ? (
                      <Dash />
                    ) : (
                      formatTimestamp(data.ticket.closedAt)
                    ),
                },
              ]}
            />
            <CardRows
              rows={[
                {
                  key: 'thread',
                  main: (
                    <TicketConversationCard
                      messages={data.messages}
                      ticketId={data.ticket.id}
                      mayReviewSupportImage={mayReviewSupportImage}
                    />
                  ),
                  side: <TicketSummaryCard detail={data} />,
                },
                {
                  key: 'reply',
                  main: mayReply ? (
                    <TicketReplyCard ticket={data.ticket} />
                  ) : (
                    <TicketContextCard detail={data} mayAssign={mayAssign} />
                  ),
                  ...(mayReply
                    ? { side: <TicketContextCard detail={data} mayAssign={mayAssign} /> }
                    : {}),
                },
                ...((data.nativeHandoffs?.length ?? 0) > 0
                  ? [
                      {
                        key: 'native-handoffs',
                        main: <TicketNativeHandoffsCard detail={data} mayAssist={mayAssist} />,
                      },
                    ]
                  : []),
                ...(data.escalations.length > 0
                  ? [{ key: 'escalations', main: <TicketEscalationsCard detail={data} /> }]
                  : []),
              ]}
            />
          </div>
        )}
      </StateSwitch>
    </>
  );
}

/** What the ticket is and when: its state and priority stand beside the title above. */
function TicketSummaryCard({ detail }: { detail: TicketDetailResponse }) {
  const { ticket } = detail;
  const onLink = useLinkHandler();
  return (
    <Card title={t('web.ticket_summary')}>
      <KV
        items={[
          [t('web.ticket_category'), ticket.categoryTitle],
          [
            t('web.ticket_assignee'),
            ticket.assignedAdminUsername ?? (
              <span key="a" className="muted">
                {t('web.ticket_unassigned')}
              </span>
            ),
          ],
          [t('web.ticket_created_at'), formatTimestamp(ticket.createdAt)],
          [t('web.ticket_last_message'), formatTimestamp(ticket.lastMessageAt)],
          ...(ticket.previousTicketId === undefined
            ? []
            : [
                [
                  t('web.ticket_previous'),
                  <a
                    key="previous-ticket"
                    href={`/tickets/${encodeURIComponent(ticket.previousTicketId)}`}
                    onClick={onLink}
                  >
                    {t('web.ticket_previous_open')}
                  </a>,
                ] satisfies [ReactNode, ReactNode],
              ]),
          [
            t('web.ticket_closed_at'),
            ticket.closedAt === null ? <Dash key="c" /> : formatTimestamp(ticket.closedAt),
          ],
        ]}
      />
    </Card>
  );
}

function TicketNativeHandoffsCard({
  detail,
  mayAssist,
}: {
  detail: TicketDetailResponse;
  mayAssist: boolean;
}) {
  return (
    <Card title={t('web.sa_handoff_ticket_title')}>
      <ol className="stack">
        {detail.nativeHandoffs?.map((handoff) => (
          <li key={handoff.id}>
            <strong>
              {t(HANDOFF_LABELS[businessHandoffReasonOf(handoff.reason, handoff.reasonDetail)])}
            </strong>{' '}
            <span className="muted small">{formatTimestamp(handoff.occurredAt)}</span>
            <SupportHandoffQuality
              id={handoff.id}
              channel="TICKET"
              view={handoff.quality}
              mayLabel={mayAssist && detail.handoffQualityEnabled === true}
              threadId={detail.ticket.id}
            />
          </li>
        ))}
      </ol>
    </Card>
  );
}

/** TB7: the business-chat handoffs behind this ticket, and the AI's note for the operator. */
function TicketEscalationsCard({ detail }: { detail: TicketDetailResponse }) {
  const onLink = useLinkHandler();
  return (
    <Card title={t('web.ticket_escalations')} hint={t('web.ticket_escalations_hint')}>
      <ol className="stack">
        {detail.escalations.map((escalation) => (
          <li key={`${escalation.conversationId}:${escalation.createdAt}`}>
            <strong>
              {t(
                HANDOFF_LABELS[businessHandoffReasonOf(escalation.reason, escalation.reasonDetail)],
              )}
            </strong>{' '}
            <span className="muted small">{formatTimestamp(escalation.createdAt)}</span>
            {escalation.summary !== null && <p className="muted small">{escalation.summary}</p>}
            <HandoffContextView
              topic={escalation.topic}
              intent={escalation.intent}
              stepsTried={escalation.stepsTried}
            />
            <a
              href={`/business-chats/${encodeURIComponent(escalation.conversationId)}`}
              onClick={onLink}
              className="small"
            >
              {t('web.ticket_escalation_open_chat')}
            </a>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function TicketContextCard({
  detail,
  mayAssign,
}: {
  detail: TicketDetailResponse;
  mayAssign: boolean;
}) {
  const onLink = useLinkHandler();
  const { ticket, customer, digitalOrder } = detail;
  // PR-C: a linked record by its short code, with «کپی شناسه»; never its uuid.
  const link = (path: string, value: string | null, code: string | null) =>
    value === null ? (
      <Dash />
    ) : (
      <RecordLink href={`/${path}/${encodeURIComponent(value)}`} id={value} code={code} />
    );
  const [editingLinks, setEditingLinks] = useState(false);
  return (
    <Card
      title={t('web.ticket_context')}
      hint={t('web.ticket_context_hint')}
      {...(mayAssign
        ? {
            actions: (
              <button type="button" className="btn sm" onClick={() => setEditingLinks(true)}>
                {t('web.ticket_links_save')}
              </button>
            ),
          }
        : {})}
    >
      <KV
        items={[
          [
            t('web.ticket_customer'),
            <a key="c" href={`/users/${encodeURIComponent(customer.id)}`} onClick={onLink}>
              {customer.displayName ?? <Ltr>{customer.telegramUserId}</Ltr>}
            </a>,
          ],
          [t('web.ticket_customer_telegram'), <Ltr key="t">{customer.telegramUserId}</Ltr>],
          [
            t('web.ticket_customer_username'),
            customer.username === null ? <Dash key="u" /> : <Ltr key="u">@{customer.username}</Ltr>,
          ],
          [
            t('web.ticket_customer_status'),
            <Badge key="s" tone={customer.status === 'ACTIVE' ? 'ok' : 'danger'}>
              {t(
                customer.status === 'ACTIVE'
                  ? 'web.ticket_customer_active'
                  : 'web.ticket_customer_blocked',
              )}
            </Badge>,
          ],
          [t('web.ticket_link_service'), link('services', ticket.serviceId, ticket.serviceCode)],
          [
            t('web.ticket_link_order'),
            digitalOrder === undefined ? (
              link('orders', ticket.orderId, ticket.orderCode)
            ) : (
              <Ltr>{ticket.orderCode}</Ltr>
            ),
          ],
          [t('web.ticket_link_payment'), link('payments', ticket.paymentId, ticket.paymentCode)],
        ]}
      />
      {digitalOrder !== undefined && (
        <KV
          items={[
            [t('web.digital_product'), digitalOrder.productTitle],
            [t('web.ticket_digital_variant'), digitalOrder.variantTitle],
            [
              t('web.ticket_digital_warranty_days'),
              digitalOrder.warrantyDays === undefined ? (
                <Dash />
              ) : (
                digitalOrder.warrantyDays.toLocaleString('fa-IR')
              ),
            ],
            [
              t('web.ticket_digital_payment_status'),
              digitalOrder.paymentStates.length === 0 ? (
                <Dash />
              ) : (
                new Intl.ListFormat('fa').format(
                  digitalOrder.paymentStates.map((state) => t(PAYMENT_STATE_LABELS[state])),
                )
              ),
            ],
            [
              t('web.ticket_digital_delivery_status'),
              digitalOrder.fulfillmentState === null ? (
                <Dash />
              ) : (
                t(
                  digitalOrder.fulfillmentState === 'DELIVERED'
                    ? 'web.ticket_digital_delivered'
                    : 'web.ticket_digital_refund_requested',
                )
              ),
            ],
          ]}
        />
      )}
      {mayAssign && editingLinks && (
        <TicketLinksForm ticket={ticket} onClose={() => setEditingLinks(false)} />
      )}
    </Card>
  );
}

function TicketLinksForm({ ticket, onClose }: { ticket: TicketSummary; onClose: () => void }) {
  const notify = useToast();
  const queries = useQueryClient();
  const [service, setService] = useState(ticket.serviceId ?? '');
  const [order, setOrder] = useState(ticket.orderId ?? '');
  const [payment, setPayment] = useState(ticket.paymentId ?? '');
  const orNull = (value: string) => (value.trim() === '' ? null : value.trim());
  const save = useMutation({
    mutationFn: () =>
      setTicketLinks({
        ticketId: ticket.id,
        serviceId: orNull(service),
        orderId: orNull(order),
        paymentId: orNull(payment),
      }),
    onSuccess: ({ changed }) => {
      notify({
        tone: changed ? 'ok' : 'info',
        message: t(changed ? 'web.ticket_links_saved' : 'web.ticket_no_change'),
      });
      void queries.invalidateQueries({ queryKey: ['ticket', ticket.id] });
      onClose();
    },
  });
  const dirty =
    service !== (ticket.serviceId ?? '') ||
    order !== (ticket.orderId ?? '') ||
    payment !== (ticket.paymentId ?? '');
  return (
    <OpsActionDrawer open title={t('web.ticket_links_save')} dirty={dirty} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t('web.ticket_link_service')} htmlFor="ticket-link-service">
          <input
            id="ticket-link-service"
            className="input"
            dir="ltr"
            value={service}
            onChange={(e) => setService(e.target.value)}
          />
        </Field>
        <Field label={t('web.ticket_link_order')} htmlFor="ticket-link-order">
          <input
            id="ticket-link-order"
            className="input"
            dir="ltr"
            value={order}
            onChange={(e) => setOrder(e.target.value)}
          />
        </Field>
        <Field label={t('web.ticket_link_payment')} htmlFor="ticket-link-payment">
          <input
            id="ticket-link-payment"
            className="input"
            dir="ltr"
            value={payment}
            onChange={(e) => setPayment(e.target.value)}
          />
        </Field>
        {save.error !== null && (
          <Banner tone="danger">
            {ticketFault(save.error)}
            <ErrorRef error={save.error} />
          </Banner>
        )}
        <div className="ops-row-actions">
          <button type="submit" className="btn primary" disabled={save.isPending}>
            {t('web.ticket_links_save')}
          </button>
        </div>
      </form>
    </OpsActionDrawer>
  );
}

function TicketActionsBar({
  ticket,
  mayAssign,
  mayClose,
}: {
  ticket: TicketSummary;
  mayAssign: boolean;
  mayClose: boolean;
}) {
  const notify = useToast();
  const queries = useQueryClient();
  const viewer = useViewerId();
  const [picking, setPicking] = useState<'assignee' | 'priority' | null>(null);
  const assignees = useQuery({
    queryKey: ['ticket-assignees'],
    queryFn: fetchTicketAssignees,
    enabled: mayAssign,
  });
  const refresh = () => {
    void queries.invalidateQueries({ queryKey: ['ticket', ticket.id] });
    void queries.invalidateQueries({ queryKey: ['tickets'] });
  };
  const done = ({ changed }: { changed: boolean }) => {
    notify({
      tone: changed ? 'ok' : 'info',
      message: t(changed ? 'web.ticket_saved' : 'web.ticket_no_change'),
    });
    refresh();
  };
  const failed = (error: unknown) => {
    notify({ tone: 'danger', message: ticketFault(error), error });
    refresh();
  };
  const status = useMutation({
    mutationFn: (to: TicketStatus) => setTicketStatus({ ticketId: ticket.id, status: to }),
    onSuccess: done,
    onError: failed,
  });
  const keepOpenSubmission = useSubmissionKey();
  const keepOpen = useMutation({
    mutationFn: (selected: boolean) => {
      const input = { ticketId: ticket.id, keepOpen: selected };
      return setTicketKeepOpen({ ...input, idempotencyKey: keepOpenSubmission.current(input) });
    },
    onSuccess: (result) => {
      keepOpenSubmission.settle();
      done(result);
    },
    onError: (error) => {
      keepOpenSubmission.settleOn(error);
      failed(error);
    },
  });
  const assign = useMutation({
    mutationFn: (adminId: string | null) => assignTicket({ ticketId: ticket.id, adminId }),
    onSuccess: done,
    onError: failed,
  });
  const priority = useMutation({
    mutationFn: (to: TicketPriority) => setTicketPriority({ ticketId: ticket.id, priority: to }),
    onSuccess: done,
    onError: failed,
  });

  // The edges the machine declares from where the ticket stands — the server decides again.
  const targets = TICKET_STATUSES.filter(
    (to) => to !== ticket.status && ticketManualEvent(ticket.status, to) !== null,
  );

  return (
    <>
      {/* Demo parity (A1): the ticket-management box is a framed box of titled groups, not a loose strip.
          The buttons, their handlers and the `mayClose` / `mayAssign` gates are unchanged. */}
      <ActionPanel
        title={t('web.ticket_actions')}
        groups={[
          {
            key: 'keep-open',
            title: t('web.ticket_keep_open'),
            actions:
              !mayClose || ticket.status === 'CLOSED'
                ? []
                : [
                    <QuickAction
                      key="keep-open"
                      label={t(
                        ticket.keepOpen === true
                          ? 'web.ticket_keep_open_remove'
                          : 'web.ticket_keep_open_set',
                      )}
                      disabled={keepOpen.isPending}
                      onClick={() => keepOpen.mutate(ticket.keepOpen !== true)}
                    />,
                  ],
          },
          {
            key: 'status',
            title: t('web.status'),
            actions: !mayClose
              ? []
              : targets.map((to) =>
                  // Closing keeps today's behaviour — one press, no confirm — so it is red but
                  // does not claim a «…» dialog it does not open.
                  to === 'CLOSED' ? (
                    <QuickAction
                      key={to}
                      danger
                      ellipsis={false}
                      label={t(STATUS_ACTIONS[to])}
                      disabled={status.isPending}
                      onClick={() => status.mutate(to)}
                    />
                  ) : (
                    <QuickAction
                      key={to}
                      label={
                        ticket.status === 'CLOSED'
                          ? t('web.ticket_action_reopen')
                          : t(STATUS_ACTIONS[to])
                      }
                      disabled={status.isPending}
                      onClick={() => status.mutate(to)}
                    />
                  ),
                ),
          },
          {
            key: 'manage',
            title: t('web.ticket_actions_group_assign'),
            actions: !mayAssign
              ? []
              : [
                  <QuickAction
                    key="assignee"
                    label={t('web.ticket_assignee_change')}
                    onClick={() => setPicking('assignee')}
                  />,
                  viewer !== null && viewer !== ticket.assignedAdminId ? (
                    <QuickAction
                      key="me"
                      label={t('web.ticket_assign_me')}
                      disabled={assign.isPending}
                      onClick={() => assign.mutate(viewer)}
                    />
                  ) : null,
                  <QuickAction
                    key="priority"
                    label={t('web.ticket_priority_change')}
                    onClick={() => setPicking('priority')}
                  />,
                ],
          },
        ]}
      />
      <p className="muted small ticket-actions-hint">{t('web.ticket_actions_hint')}</p>
      {mayAssign && (
        // W3: the two selects open in a drawer; a choice still applies at once, as before.
        <OpsActionDrawer
          open={picking === 'assignee'}
          title={t('web.ticket_assignee')}
          dirty={false}
          onClose={() => setPicking(null)}
        >
          <Field label={t('web.ticket_assignee')} htmlFor="ticket-assignee">
            <select
              id="ticket-assignee"
              className="input"
              value={ticket.assignedAdminId ?? ''}
              disabled={assign.isPending}
              onChange={(event) =>
                assign.mutate(event.target.value === '' ? null : event.target.value, {
                  onSuccess: () => setPicking(null),
                })
              }
            >
              <option value="">{t('web.ticket_unassigned')}</option>
              {(assignees.data?.admins ?? []).map((admin) => (
                <option key={admin.id} value={admin.id}>
                  {admin.displayName} (@{admin.username})
                </option>
              ))}
            </select>
          </Field>
        </OpsActionDrawer>
      )}
      {mayAssign && (
        <OpsActionDrawer
          open={picking === 'priority'}
          title={t('web.ticket_priority')}
          dirty={false}
          onClose={() => setPicking(null)}
        >
          <Field label={t('web.ticket_priority')} htmlFor="ticket-priority">
            <select
              id="ticket-priority"
              className="input"
              value={ticket.priority}
              disabled={priority.isPending}
              onChange={(event) =>
                priority.mutate(event.target.value as TicketPriority, {
                  onSuccess: () => setPicking(null),
                })
              }
            >
              {TICKET_PRIORITIES.map((value) => (
                <option key={value} value={value}>
                  {t(PRIORITY_LABELS[value])}
                </option>
              ))}
            </select>
          </Field>
        </OpsActionDrawer>
      )}
    </>
  );
}

function TicketConversationCard({
  messages,
  ticketId,
  mayReviewSupportImage,
}: {
  messages: readonly TicketMessageView[];
  ticketId: string;
  mayReviewSupportImage: boolean;
}) {
  const reviewAvailable = useSupportImageReviewAvailable(mayReviewSupportImage);
  return (
    <Card title={t('web.ticket_conversation')} hint={t('web.ticket_conversation_hint')}>
      <ol className="ticket-thread" aria-label={t('web.ticket_conversation')}>
        {messages.map((message) => (
          <TicketMessageItem
            key={message.id}
            message={message}
            ticketId={ticketId}
            reviewAvailable={reviewAvailable}
          />
        ))}
      </ol>
    </Card>
  );
}

function TicketMessageItem({
  message,
  ticketId,
  reviewAvailable,
}: {
  message: TicketMessageView;
  ticketId: string;
  reviewAvailable: boolean;
}) {
  if (message.senderType === 'SYSTEM') {
    return (
      <li className="ticket-message system">
        <span className="small">
          {t(SYSTEM_LABELS[message.systemEvent ?? ''] ?? 'web.ticket_system_generic')} ·{' '}
          {formatTimestamp(message.createdAt)}
        </span>
      </li>
    );
  }
  // Phase 4 PR-4: the support assistant's answer sits on support's side, but is labelled as the
  // assistant's and never carries an administrator's name.
  const ai = message.senderType === 'AI';
  const support = message.senderType === 'ADMIN' || ai;
  return (
    <li className={`ticket-message ${support ? 'support' : 'customer'}`}>
      <div className="ticket-message-head">
        <span
          className={support ? 'avatar ticket-avatar support' : 'avatar ticket-avatar'}
          aria-hidden="true"
        >
          <Icon name={support ? 'help' : 'user'} size={13} />
        </span>
        <strong>
          {ai
            ? t('web.ticket_sender_ai')
            : support
              ? `${t('web.ticket_sender_support')}${message.authorAdminUsername === null ? '' : ` (@${message.authorAdminUsername})`}`
              : t('web.ticket_sender_customer')}
        </strong>
        <span className="muted small">{formatTimestamp(message.createdAt)}</span>
        {support &&
          (message.delivery === null ? (
            <Badge tone="neutral">{t('web.ticket_delivery_none')}</Badge>
          ) : (
            <Badge tone={DELIVERY_TONES[message.delivery]}>
              {t(DELIVERY_LABELS[message.delivery])}
            </Badge>
          ))}
      </div>
      {message.body !== null && <p className="ticket-body">{message.body}</p>}
      {message.recordsDisagree === true ? (
        <Badge tone="warn">{t('web.ticket_records_disagree')}</Badge>
      ) : message.replyIntent === 'ACKNOWLEDGEMENT' ? (
        <Badge tone="info">{t('web.ticket_feedback')}</Badge>
      ) : message.replyIntent === 'CONFIRMED_RESOLUTION' ? (
        <Badge tone="ok">{t('web.ticket_resolution_confirmed')}</Badge>
      ) : null}
      {message.attachment !== null && <TicketAttachment message={message} />}
      {reviewAvailable &&
        message.senderType === 'CUSTOMER' &&
        message.attachment?.kind === 'PHOTO' && (
          <SupportImageReviewButton channel="TICKET" threadId={ticketId} messageId={message.id} />
        )}
    </li>
  );
}

/**
 * One attachment: what it is, and the control that fetches its bytes. The receipts' rule —
 * a PHOTO is shown as an image (the element decides; a script in an SVG does not run in an
 * `<img>`), and a DOCUMENT is a download whatever it claims to be.
 */
function TicketAttachment({ message }: { message: TicketMessageView }) {
  const attachment = message.attachment;
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(
    () => () => {
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    },
    [objectUrl],
  );
  const load = useMutation({
    mutationFn: () => fetchTicketAttachment(message.id),
    onSuccess: (blob) => {
      setFailed(false);
      setObjectUrl(
        URL.createObjectURL(
          new Blob([blob], {
            type: attachment?.kind === 'PHOTO' ? '' : 'application/octet-stream',
          }),
        ),
      );
    },
    onError: () => setFailed(true),
  });
  if (attachment === null) return null;
  const photo = attachment.kind === 'PHOTO';
  const size = attachment.fileSize === null ? null : splitBytes(BigInt(attachment.fileSize));
  // HF-A7: support's file is its own send, so it has its own delivery beside the text's.
  const delivery = message.attachmentDelivery;
  return (
    <div className="ticket-attachment">
      <KV
        items={[
          [
            t('web.ticket_attachment'),
            t(photo ? 'web.ticket_attachment_photo' : 'web.ticket_attachment_document'),
          ],
          [t('web.ticket_attachment_name'), attachment.fileName ?? <Dash key="n" />],
          [
            t('web.ticket_attachment_size'),
            size === null ? <Dash key="s" /> : `${size.value} ${t(size.unit)}`,
          ],
          ...(delivery === null
            ? []
            : [
                [
                  t('web.ticket_attachment_delivery'),
                  <Badge key="d" tone={DELIVERY_TONES[delivery]}>
                    {t(DELIVERY_LABELS[delivery])}
                  </Badge>,
                ] satisfies [ReactNode, ReactNode],
              ]),
        ]}
      />
      <div className="btn-group">
        <button
          type="button"
          className="btn sm"
          disabled={load.isPending}
          onClick={() => load.mutate()}
        >
          {t(photo ? 'web.ticket_attachment_view' : 'web.ticket_attachment_download')}
        </button>
      </div>
      {failed && <Banner tone="warn">{t('web.ticket_attachment_failed')}</Banner>}
      {objectUrl !== null &&
        (photo ? (
          <img
            className="ticket-attachment-image"
            src={objectUrl}
            alt={t(
              message.senderType === 'ADMIN'
                ? 'web.ticket_attachment_alt_support'
                : 'web.ticket_attachment_alt',
            )}
          />
        ) : (
          <div className="btn-group">
            <a className="btn sm" href={objectUrl} download={attachment.fileName ?? message.id}>
              {t('web.ticket_attachment_save')}
            </a>
          </div>
        ))}
    </div>
  );
}

function TicketReplyCard({ ticket }: { ticket: TicketSummary }) {
  const notify = useToast();
  const queries = useQueryClient();
  const submission = useSubmissionKey();
  const [text, setText] = useState('');
  // HF-A7: one optional file, judged in the browser before it is sent and again by the server.
  const [picked, setPicked] = useState<PickedReplyFile>({ kind: 'NONE' });
  // Remounts the file input, the one way to clear what a file input shows.
  const [fileInput, setFileInput] = useState(0);
  /*
   * The latest selection (Codex review of #108, the `client-apps.tsx` ticket). A read that
   * completes after a newer file was picked, or after the file was removed, is discarded,
   * so what is sent is always the file the input shows — never an earlier pick's bytes.
   */
  const selection = useRef(0);
  const body = normalizeTicketText(text);
  // A typed reply or a chosen file is work the operator would lose by leaving.
  useUnsavedChanges(text.trim() !== '' || picked.kind !== 'NONE');
  // Nothing is sendable while a chosen file is being read, or when it was refused.
  const valid =
    body !== null &&
    isTicketTextWithinBound(body) &&
    picked.kind !== 'INVALID' &&
    picked.kind !== 'READING';
  const clearFile = () => {
    selection.current += 1;
    setPicked({ kind: 'NONE' });
    setFileInput((value) => value + 1);
  };
  const onPick = (file: File | undefined) => {
    selection.current += 1;
    const ticketOfPick = selection.current;
    // The previous pick is gone the moment a new one is made, ready or not.
    if (file === undefined) {
      setPicked({ kind: 'NONE' });
      return;
    }
    setPicked({ kind: 'READING' });
    void readReplyFile(file).then((result) => {
      if (selection.current === ticketOfPick) setPicked(result);
    });
  };
  const reply = useMutation({
    // The file travels as the mutation's VARIABLE, for the reason the referral banner states.
    mutationFn: (value: { readonly text: string; readonly file: PickedReplyFile }) =>
      replyToTicket({
        ticketId: ticket.id,
        // A different file is a different command; retrying the same one is not.
        idempotencyKey: submission.current({
          ticket: ticket.id,
          text: value.text,
          /*
           * The CONTENT is part of the fingerprint, not only the name and size (Codex review
           * of #108, #104's rule): a key held across an ambiguous failure must not be reused
           * for a different file sharing both, which the server refuses as a payload
           * mismatch. The base64 itself, not a Web Crypto digest — `crypto.subtle` exists
           * only in a secure context.
           */
          file:
            value.file.kind === 'READY'
              ? {
                  name: value.file.attachment.fileName,
                  size: value.file.byteLength,
                  content: value.file.attachment.contentBase64,
                }
              : null,
        }),
        text: value.text,
        ...(value.file.kind === 'READY' ? { attachment: value.file.attachment } : {}),
      }),
    onSuccess: () => {
      submission.settle();
      setText('');
      clearFile();
      notify({ tone: 'ok', message: t('web.ticket_reply_sent') });
      void queries.invalidateQueries({ queryKey: ['ticket', ticket.id] });
      void queries.invalidateQueries({ queryKey: ['tickets'] });
    },
    // A 5xx may have committed: the retry keeps its key rather than replying twice.
    onError: (error) => submission.settleOn(error),
  });
  if (ticket.status === 'CLOSED') {
    return (
      <Card title={t('web.ticket_reply')}>
        <Banner tone="info">{t('web.ticket_reply_closed')}</Banner>
      </Card>
    );
  }
  return (
    <Card title={t('web.ticket_reply')} hint={t('web.ticket_reply_hint')}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (body !== null && valid) reply.mutate({ text: body, file: picked });
        }}
      >
        <Field
          label={t('web.ticket_reply_text')}
          hint={t('web.ticket_reply_limit')}
          htmlFor="ticket-reply-text"
        >
          <textarea
            id="ticket-reply-text"
            className="input"
            rows={5}
            value={text}
            maxLength={TICKET_MESSAGE_MAX_LENGTH * 2}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
        <Field
          label={t('web.ticket_reply_file')}
          hint={t('web.ticket_reply_file_hint')}
          htmlFor="ticket-reply-file"
          {...(picked.kind === 'INVALID' ? { error: t(picked.reason) } : {})}
        >
          <FilePicker
            key={fileInput}
            id="ticket-reply-file"
            kind="any"
            accept={[
              ...TICKET_REPLY_FILE_MIME_TYPES,
              ...TICKET_REPLY_FILE_TYPES.flatMap((type) =>
                type.extensions.map((extension) => `.${extension}`),
              ),
            ].join(',')}
            extensions={TICKET_REPLY_FILE_TYPES.flatMap((type) =>
              type.extensions.map((extension) => `.${extension}`),
            )}
            disabled={reply.isPending}
            onFiles={(files) => onPick(files[0])}
          />
        </Field>
        <div className="form-actions ticket-reply-actions">
          {picked.kind !== 'NONE' && (
            <button type="button" className="btn sm" disabled={reply.isPending} onClick={clearFile}>
              {t('web.ticket_reply_file_clear')}
            </button>
          )}
          <button type="submit" className="btn primary" disabled={!valid || reply.isPending}>
            <Icon name="send" />
            {t('web.ticket_reply_send')}
          </button>
        </div>
      </form>
      {reply.error !== null && (
        <Banner tone="danger">
          {ticketFault(reply.error)}
          <ErrorRef error={reply.error} />
        </Banner>
      )}
    </Card>
  );
}
