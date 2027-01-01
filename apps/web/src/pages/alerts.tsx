import { persianDigits } from '../digits';
import { Drawer } from '../ui/overlays';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { keepPageWhileTurning } from '../ui/paging';
import {
  isConditionRecoveryCode,
  isOneShotManagementCode,
  SECRET_READ_FAILED_CODE,
  type NotificationDetailResponse,
  type NotificationListResponse,
  type OperationalEventListResponse,
  type OperationalSeverity,
  type NotificationStatus,
} from '@nexa/contracts';
import { unreadableSecretAlertFa } from '@nexa/i18n';
import {
  fetchNotification,
  fetchNotifications,
  fetchOpsLog,
  sendTestNotification,
} from '../api/client';
import { formatNumber, formatTimestamp } from '../format';
import { useSubmissionKey } from '../submission-key';
import { t, type WebKey } from '../i18n/web.fa';
import { messageFor } from './settings';
import { severityTone } from './dashboard';
import { mayRequest, queryState, retryOf, staleAfterError } from '../view-state';
import {
  Badge,
  Banner,
  Card,
  CursorPager,
  DataTable,
  Empty,
  ErrorState,
  Num,
  StateSwitch,
  type Column,
  Quantity,
  LIST_PAGE_SIZE,
} from '../ui/kit';
import { ListFilterBar } from '../ui/filter-bar';
import { templateCopy } from '../template-copy';
import { Icon } from '../ui/icons';
import { pollUnlessFinal, pollUnlessFinalWhile } from '../polling';
import { CodeLabel, ErrorRef, TechnicalDetails } from '../ui/technical-details';
import {
  DELIVERY_OUTCOME_LABELS,
  errorCodeLabel,
  hasOpsCodeLabel,
  opsCodeLabel,
} from '../ops-code-labels';

const SEVERITIES: readonly OperationalSeverity[] = ['DEBUG', 'INFO', 'WARN', 'ERROR', 'CRITICAL'];

export function telegramObservationLines(
  code: string,
  context: Record<string, unknown> | null,
): string[] {
  if (
    !context ||
    !['channels.membership_unavailable', 'telegram.customer_send_failed'].includes(code)
  )
    return [];
  const observations = context['transportObservations'];
  const samples = Array.isArray(observations)
    ? observations.slice(0, 5)
    : [context['transportObservation']];
  // Only closed values and bounded timings can reach the technical details.
  return samples.flatMap((sample) => {
    if (!sample || typeof sample !== 'object') return [];
    const item = sample as Record<string, unknown>;
    const codes = item['networkCodes'];
    const safeCodes = Array.isArray(codes)
      ? codes
          .slice(0, 12)
          .filter((value) =>
            [
              'ECONNRESET',
              'EPIPE',
              'UND_ERR_SOCKET',
              'ETIMEDOUT',
              'UND_ERR_CONNECT_TIMEOUT',
              'UND_ERR_BODY_TIMEOUT',
              'UND_ERR_HEADERS_TIMEOUT',
              'ENETUNREACH',
              'EHOSTUNREACH',
              'ECONNREFUSED',
              'EAI_AGAIN',
              'ENOTFOUND',
            ].includes(value),
          )
      : [];
    const parts = [...safeCodes];
    const stage = item['stage'];
    if (stage === 'PREPARE' || stage === 'BEFORE_RESPONSE_HEADERS' || stage === 'RESPONSE_BODY')
      parts.push(stage);
    if (item['aborted'] === true) parts.push('ABORTED');
    for (const name of ['durationMs', 'retryAfterMs']) {
      const ms = item[name];
      if (typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 0 && ms <= 2147483647)
        parts.push(`${name}=${String(ms)}`);
    }
    return parts.length ? [parts.join(' · ')] : [];
  });
}

/**
 * The Persian sentence a row reads as. An unreadable stored secret (NEXA-FIX-RESTORE-SECRETS
 * §2.6) names its KIND and where it is re-entered, from the row's `context.kind`; every
 * other code reads as its label.
 */
export function alertMessage(code: string, context: Record<string, unknown> | null): string {
  return (
    unreadableSecretMessage(code, context) ??
    (hasOpsCodeLabel(code) ? opsCodeLabel(code) : t('web.alerts_message_unnamed'))
  );
}

/** The per-kind sentence of a `secrets.read_failed` row, or null for every other row. */
export function unreadableSecretMessage(
  code: string,
  context: Record<string, unknown> | null,
): string | null {
  return code === SECRET_READ_FAILED_CODE ? unreadableSecretAlertFa(context?.['kind']) : null;
}

/** Each severity in the operator's words — the same names the settings page uses. */
export const SEVERITY_LABELS: Readonly<Record<OperationalSeverity, WebKey>> = {
  DEBUG: 'web.setting_severity_debug',
  INFO: 'web.setting_severity_info',
  WARN: 'web.setting_severity_warn',
  ERROR: 'web.setting_severity_error',
  CRITICAL: 'web.setting_severity_critical',
};

/** The operational event a management alert row draws (the `/ops-log` list's row). */
export type AlertEvent = OperationalEventListResponse['events'][number];

/**
 * A one-shot record is HISTORY, not outstanding work — see `AlertsPage`. THREE kinds, not
 * two: a recovery row closes the failure above it and nothing ever closes a recovery, so
 * treating every non-one-shot null as an open failure put a warning "unresolved" badge on the
 * row whose message announces the problem ended. Shared by the alerts table and by the
 * unified list's alert cards, so a row reads the same wherever it is drawn.
 */
export function AlertStatusBadge({ row }: { row: AlertEvent }) {
  return (
    // THREE kinds, not two. A recovery row is inserted with its own
    // `resolvedAt` null — it closes the failure above it and nothing ever
    // closes a recovery — so treating every non-one-shot null as an open
    // failure put a warning "unresolved" badge on the row whose message
    // announces the problem ended. That is the same defect as the one-shot
    // case, one classification along, and it is why the contract now names
    // the recoveries as their own list rather than leaving them inside the
    // lifecycle.
    isOneShotManagementCode(row.code) || isConditionRecoveryCode(row.code) ? (
      <Badge tone={isConditionRecoveryCode(row.code) ? 'ok' : 'neutral'} dot>
        {isConditionRecoveryCode(row.code) ? t('web.event_recovered') : t('web.event_recorded')}
      </Badge>
    ) : (
      <Badge tone={row.resolvedAt ? 'ok' : 'warn'} dot>
        {row.resolvedAt ? t('web.resolved') : t('web.unresolved')}
      </Badge>
    )
  );
}

/**
 * Management alerts.
 *
 * Owner revision 21: this page is NOT an operational history. It shows the
 * codes that want a person's attention — an administrator was added, a role
 * changed, a tenant ran out of monitoring budget, a stored setting stopped
 * parsing, somebody was locked out, somebody was refused.
 *
 * NOT the notification channel giving up. `notification.attempts_exhausted` is
 * a delivery-attempt `errorCode`, never an `operational_events.code`, and the
 * one real notification code — `notification.sweep_withdrawn` — is deliberately
 * excluded and pinned out by a test. This sentence said otherwise for one
 * commit longer than the contract did, and so did the Persian copy the operator
 * actually reads.
 * The routine stream — every probe, every health transition, every delivery
 * attempt — belongs in the Telegram report group, and revision 25 removes the
 * general log browser from the Web Admin entirely. Neither exists here.
 *
 * The narrowing is a SERVER-side scope (`scope=MANAGEMENT`), not a filter over
 * the answer. Filtering fifty fetched rows down to two in the browser would
 * leave the cursor having already walked past the other forty-eight, so paging
 * would drop rows — in a subsystem whose stated rule is that silence is the one
 * outcome it may not produce.
 */
/**
 * The page size, and the reason it is a constant here rather than the server's
 * default.
 *
 * Sent explicitly so the page size is the caller's decision rather than the
 * server default. Whether ANOTHER page exists is a separate question and only
 * the server can answer it, which is why the response carries `nextCursor`.
 */
const ALERTS_PAGE_SIZE = LIST_PAGE_SIZE;
/**
 * The newest page of the feed re-reads itself. A management event — a denial,
 * a lockout, an administrator change, a condition — is recorded with no
 * operator action, `refetchOnWindowFocus` is off globally, and this feed is
 * the only Web Admin history for several of those events; a tab left open on
 * it showed the page it was drawn with until a filter changed. First page only:
 * an older page is history and cannot gain a row.
 */
const ALERTS_REFRESH_MS = 30_000;

export function AlertsPage({
  denied,
  openOnly = false,
}: {
  denied: boolean;
  /**
   * The «هشدارهای باز» chip of the unified page (`/notification-center`) rather than the
   * «هشدارهای ثبت‌شده» one. It was this page's own status filter; the unified page owns the
   * chips now, and the scope still FOLLOWS the choice (see `scope` below).
   */
  openOnly?: boolean;
}) {
  const [severity, setSeverity] = useState<string>('');
  /**
   * The cursor stack.
   *
   * A stack rather than a single value, because keyset paging can go forward
   * on its own but can only go BACK to a cursor it has already seen. Pushing
   * each page's starting cursor is what makes "newer" work without inventing a
   * reverse query.
   */
  const [trail, setTrail] = useState<readonly { at: string; id: string }[]>([]);
  /*
   * A change of the chip starts again from the newest page, as a filter change does: the
   * trail belongs to the chip it was walked under.
   */
  const [walked, setWalked] = useState(openOnly);
  if (walked !== openOnly) {
    setWalked(openOnly);
    setTrail([]);
  }
  const cursor = walked === openOnly && trail.length > 0 ? trail[trail.length - 1] : undefined;

  const events = useQuery(
    keepPageWhileTurning(
      {
        queryKey: ['ops-log', 'management', severity, openOnly, cursor?.at, cursor?.id],
        queryFn: () =>
          fetchOpsLog({
            limit: ALERTS_PAGE_SIZE,
            // The scope FOLLOWS the filter. "Open" narrows to the conditions —
            // the codes something can actually close — because a one-shot record
            // has a permanently null `resolvedAt` by design, so asking the wide
            // scope for `open=true` returned every denial and every administrator
            // change ever recorded, framed as outstanding work. The badge already
            // said "recorded" on those rows, which made the page contradict itself
            // in that one state: half of the rule stated in `ports.ts` was
            // implemented and half was not.
            scope: openOnly ? 'MANAGEMENT_CONDITIONS' : 'MANAGEMENT',
            ...(severity ? { severity } : {}),
            ...(openOnly ? { open: true } : {}),
            ...(cursor ? { before: cursor.at, beforeId: cursor.id } : {}),
          }),
        enabled: !denied,
        refetchInterval: cursor === undefined ? pollUnlessFinal(ALERTS_REFRESH_MS) : false,
      },
      [-2, -1],
    ),
  );

  // A filter change starts again from the newest page: keeping the old cursor
  // would show the second page of a list the reader has never seen the first
  // page of.
  const filter = (change: () => void) => {
    setTrail([]);
    change();
  };

  const rows = events.data?.events ?? [];

  const columns: readonly Column<(typeof rows)[number]>[] = [
    {
      key: 'severity',
      header: t('web.severity'),
      render: (row) => (
        <Badge tone={severityTone(row.severity)} dot title={row.severity}>
          {t(SEVERITY_LABELS[row.severity])}
        </Badge>
      ),
    },
    {
      /*
       * Demo parity: «رویداد», the event's readable title. The machine code is its title
       * (tooltip) and stays the identifier; a code nothing names is shown as itself.
       */
      key: 'event',
      header: t('web.diagnostics_event'),
      wrap: true,
      render: (row) =>
        hasOpsCodeLabel(row.code) ? (
          <span className="alerts-event" title={row.code}>
            {opsCodeLabel(row.code)}
          </span>
        ) : (
          <span className="alerts-event">
            <CodeLabel label={null} code={row.code} />
          </span>
        ),
    },
    {
      key: 'message',
      header: t('web.message'),
      wrap: true,
      /*
       * The message is read in Persian, derived from the event's CODE through the one label
       * map; the server's own (English) log line stays only inside «جزئیات فنی».
       */
      render: (row) => (
        <>
          <span className="alerts-event" title={row.code}>
            {alertMessage(row.code, row.context)}
          </span>
          <TechnicalDetails
            lines={[row.code, row.message, ...telegramObservationLines(row.code, row.context)]}
          />
        </>
      ),
    },
    // One row per condition with a counter, not one row per occurrence: the
    // legacy log posted the same TLS error sixty times in a day.
    {
      key: 'count',
      header: t('web.occurrences'),
      align: 'end',
      render: (row) => <Num value={row.occurrenceCount} />,
    },
    // First and last seen are both shown: a condition that has been failing
    // since Tuesday reads differently from one that started ten minutes ago,
    // and a single timestamp hides it.
    {
      key: 'first',
      header: t('web.first_seen'),
      render: (row) => <span className="nowrap muted">{formatTimestamp(row.firstSeenAt)}</span>,
    },
    {
      key: 'last',
      header: t('web.last_seen'),
      render: (row) => <span className="nowrap">{formatTimestamp(row.lastSeenAt)}</span>,
    },
    {
      key: 'state',
      header: t('web.status'),
      /**
       * A one-shot record is HISTORY, not outstanding work.
       *
       * `resolvedAt` is permanently null for a denial, a lockout or an
       * administrator change, by design — there is no recovery and
       * deliberately no acknowledgement. Rendering the same
       * resolved/unresolved badge for those framed immutable facts as a
       * backlog, which is the reading this page exists to prevent.
       */
      render: (row) => <AlertStatusBadge row={row} />,
    },
  ];

  return (
    <>
      {/*
        Gone once the answer is final, for the same reason the error card's retry is: this
        row renders ABOVE `StateSwitch`, so the state never reached it, and after a revoked
        permission the card below correctly offered nothing while the most obvious control on
        the page went on firing the refused request — one `access.permission_denied` event
        and one DENIED audit row per press, two in production because `main.tsx` retries once.
      */}

      <Card>
        {/*
          The filters mint a NEW query key, which is a fresh request against a
          question the card below has just said cannot be answered — the same
          harm as the refresh button and the pager, in the controls nobody
          gated. Each change was one more refused request and one more
          `access.permission_denied` event, two in production.
        */}
        {mayRequest(events, denied) && (
          <ListFilterBar
            label={t('web.alerts_title')}
            filters={[
              {
                key: 'severity',
                label: t('web.severity'),
                active:
                  severity === ''
                    ? null
                    : SEVERITY_LABELS[severity as (typeof SEVERITIES)[number]] === undefined
                      ? severity
                      : t(SEVERITY_LABELS[severity as (typeof SEVERITIES)[number]]),
                onClear: () => filter(() => setSeverity('')),
                control: (
                  <select
                    id="alert-severity"
                    className="input sm alerts-severity"
                    aria-label={t('web.severity')}
                    value={severity}
                    onChange={(event) => filter(() => setSeverity(event.target.value))}
                  >
                    <option value="">{t('web.alerts_all_severities')}</option>
                    {SEVERITIES.map((value) => (
                      <option key={value} value={value}>
                        {t(SEVERITY_LABELS[value])}
                      </option>
                    ))}
                  </select>
                ),
              },
            ]}
          />
        )}

        <StateSwitch
          query={events}
          denied={denied}
          isEmpty={rows.length === 0}
          empty={
            /*
              Which emptiness this is. The page defaults to HISTORY and carries
              a severity select, so a zero-row result usually means "nothing
              matched these filters" — and printing "there is no open alert"
              over it is a false statement the operator has no way to check.
              Concretely: an open `settings.stored_value_invalid` is a WARN, so
              choosing ERROR emptied the table and the page then declared no
              open condition existed. Silence is the one outcome this subsystem
              may not produce, and that was silence with a reassurance on top.

              Only the unfiltered open-only view can claim the strong thing,
              because only it actually asked the question — and only on its
              FIRST page. An empty page three says nothing about pages one and
              two, which had rows; the pager only offers "older" when the
              server sent a cursor, but a condition resolved between the two
              requests makes an empty older page reachable, and "there is no
              open alert" would then be printed by a view that had just shown
              several.
            */
            openOnly && severity === '' && cursor === undefined ? (
              <Empty title={t('web.alerts_empty')} hint={t('web.alerts_empty_hint')} icon="check" />
            ) : (
              <Empty
                title={t('web.alerts_empty_filter')}
                hint={t('web.alerts_empty_filter_hint')}
                icon="inbox"
              />
            )
          }
        >
          <DataTable
            caption={t('web.alerts_title')}
            columns={columns.filter((c) => c.key !== 'event')}
            rows={rows}
            rowKey={(row) => row.id}
            dense
          />
        </StateSwitch>

        {/*
          The pager describes rows that are ON SCREEN.
          
          It is a sibling of `StateSwitch`, so the error card replaced the table
          while this went on reporting "showing N" for rows nobody could see and
          offering an enabled "older" that pushed a cursor — changing the query
          key and issuing a fresh request the server had just refused.
        */}
        {!denied && queryState(events) === 'ready' && (
          <CursorPager
            order="newest-first"
            shown={rows.length}
            hasPrevious={trail.length > 0}
            // The SERVER's cursor. A full page is not the same question as
            // "is there another page": with exactly `ALERTS_PAGE_SIZE` matching
            // rows the page is full and there is nothing behind it, so comparing
            // lengths offered an "older" page that did not exist and landed the
            // operator on "there are no open alerts" over alerts one page back.
            // The reader over-fetches one row to answer this properly.
            hasNext={events.data?.nextCursor != null}
            onPrevious={() => setTrail((current) => current.slice(0, -1))}
            onNext={() => {
              const next = events.data?.nextCursor;
              if (next) setTrail((current) => [...current, next]);
            }}
          />
        )}
        {/* What is NOT here, and where it is instead. */}
        <p className="muted small">{t('web.alerts_scope_body')}</p>
      </Card>
    </>
  );
}

/** W5: what kind of message a notification is, by its template's family. */
export type NotificationCategory = 'FINANCE' | 'SUPPORT' | 'NOTICE';

export const NOTIFICATION_CATEGORY_LABELS: Readonly<Record<NotificationCategory, WebKey>> = {
  FINANCE: 'web.notif_cat_finance',
  SUPPORT: 'web.notif_cat_support',
  NOTICE: 'web.notif_cat_notice',
};

export function notificationCategoryOf(templateKey: string): NotificationCategory {
  if (templateKey.startsWith('ops.financial.')) return 'FINANCE';
  // A customer's money notifications (`bot.payment.rejected`, wallet, refund…) are finance too.
  if (
    /(^|\.)(financial|payment|payments|wallet|refund|invoice|cashback|commission|topup)(\.|_|$)/u.test(
      templateKey,
    )
  )
    return 'FINANCE';
  if (/(^|\.)(support|ticket|tickets|business)(\.|_|$)/u.test(templateKey)) return 'SUPPORT';
  return 'NOTICE';
}

/** The template's Persian name (the template catalogue's), or the raw key when it has none. */
export function notificationTypeName(templateKey: string): string {
  return templateCopy(templateKey, '').name;
}

const STATUS_KEYS: Record<string, WebKey> = {
  PENDING: 'web.status_pending',
  SENT: 'web.status_sent',
  FAILED: 'web.status_failed',
};

/** The discovery lane for a settled first page of notifications. See `pollUnlessFinalWhile`. */
const NOTIFICATION_DISCOVERY_MS = 30_000;

export function NotificationsPage({ mayTest, denied }: { mayTest: boolean; denied: boolean }) {
  const [statusChoice, setStatus] = useState<'ALL' | NotificationStatus>('ALL');
  const client = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  /**
   * The cursor stack — the same shape the alerts page uses, and for the same
   * reason: keyset paging goes forward on its own but can only go BACK to a
   * cursor it has already seen.
   *
   * Before this, the page asked for the newest page and offered nothing else.
   * Past fifty intents the older ones were unreachable from the Web Admin
   * altogether, even though the repository had accepted a `before` all along
   * and the controller simply never parsed it.
   */
  const [trail, setTrail] = useState<readonly { at: string; id: string }[]>([]);
  const cursor = trail.length > 0 ? trail[trail.length - 1] : undefined;

  const notifications = useQuery(
    keepPageWhileTurning(
      {
        queryKey: ['notifications', statusChoice, cursor?.at, cursor?.id],
        queryFn: () =>
          fetchNotifications({
            limit: LIST_PAGE_SIZE,
            ...(statusChoice === 'ALL' ? {} : { status: statusChoice }),
            ...(cursor ? { before: cursor.at, beforeId: cursor.id } : {}),
          }),
        enabled: !denied,
        // Delivery is ASYNCHRONOUS: the worker claims and sends on its own poll,
        // so the list a test send refreshes almost always still says PENDING.
        // Without this the page never learned the outcome — no interval, no
        // refetch on focus — and an operator testing a destination sat looking at
        // "pending" until they reloaded, which is indistinguishable from a
        // destination that does not work.
        //
        // Fast only while something IS pending. A settled FIRST page still polls,
        // slowly: an operational event queues a new intent with no operator
        // action, `refetchOnWindowFocus` is off globally, and a tab opened on a
        // settled list never saw a later delivery until navigation. The cursor
        // pages behind it are history and do not poll once settled — a new row
        // appears on the first page, never on an older one.
        refetchInterval: pollUnlessFinalWhile<NotificationListResponse>(
          3_000,
          (data) => data.notifications.some((entry) => entry.status === 'PENDING'),
          cursor === undefined ? NOTIFICATION_DISCOVERY_MS : undefined,
        ),
      },
      [-2, -1],
    ),
  );

  const detail = useQuery({
    queryKey: ['notification', selected],
    queryFn: () => fetchNotification(selected as string),
    // And the list's DENIED state. The list switched to "no permission" when
    // the session refresh took `opslog.view` away; this card sat beside it
    // showing the attempts and released claims it had already fetched,
    // indefinitely — a settled notification no longer polls, so no 403 ever
    // arrived to replace the cached answer. Gated here and at every render
    // below, for the same reason the pager is.
    enabled: selected !== null && !denied,
    /*
     * The side column holds its height while another notification is read (390px: the
     * column swapped its card for a skeleton and back, and the page scroll jumped). The
     * previous answer is kept ONLY as a placeholder: it is drawn hidden, under a loading
     * line, never as the selected notification's attempts (`holding` below).
     */
    placeholderData: (previous) => previous,
    // The open panel follows the same rule as the list above.
    refetchInterval: pollUnlessFinalWhile<NotificationDetailResponse>(
      3_000,
      (data) => data.notification.status === 'PENDING',
    ),
  });
  /** The previous notification's answer, held while the selected one is read. */
  const holding = detail.isPlaceholderData;

  const submission = useSubmissionKey();

  const test = useMutation({
    // The key is HELD across a failure. A dropped response leaves the person
    // pressing the button again to ask whether it worked, and minting a fresh
    // key there would answer by queueing a second message. It is retired only
    // once a response has actually been seen.
    //
    // Two destinations can be tested (Codex review of #82): the operations topic, and
    // the topic the financial log goes to. The target is part of the key's payload, so
    // each is its own question.
    mutationFn: ({
      idempotencyKey,
      target,
    }: {
      idempotencyKey: string;
      target: 'OPERATIONS' | 'PAYMENTS';
    }) => sendTestNotification(idempotencyKey, target),
    onSuccess: async () => {
      submission.settle();

      setTrail([]);
      setStatus('ALL');

      await client.invalidateQueries({ queryKey: ['notifications'] });
      // The open detail panel too: a test send against an intent already on
      // screen adds an attempt, and a panel that does not refresh reports the
      // attempt list as it was before the button was pressed.
      await client.invalidateQueries({ queryKey: ['notification'] });
    },
    // A rejection the server SENT retires the key: the outcome is known and the
    // next press is a new question. A transport failure keeps it, because
    // nothing came back and the next press is the same question asked again.
    onError: (error: unknown) => submission.settleOn(error),
  });

  const rows = notifications.data?.notifications ?? [];
  // Kept while another status is read, so the switch does not change width under the pointer.
  const [totals, setTotals] = useState<NotificationListResponse['totals']>(null);
  const fresh = notifications.data?.totals ?? null;
  if (fresh !== null && fresh !== totals) setTotals(fresh);
  const totalOf = (key: 'ALL' | NotificationStatus) =>
    totals === null
      ? null
      : key === 'ALL'
        ? totals.PENDING + totals.SENT + totals.FAILED
        : totals[key];
  const deliveryColumn: Column<(typeof rows)[number]> = {
    key: 'detail',
    header: t('web.word_details'),
    align: 'end',
    render: (row) => (
      <button
        type="button"
        className="btn sm nt-history"
        aria-haspopup="dialog"
        aria-label={
          `${t('web.notification_attempts_open')} ` + notificationTypeName(row.templateKey)
        }
        onClick={() => setSelected(row.id)}
      >
        {t('web.notification_attempts_open')}
        <Icon name="chevronLeft" size={14} />
      </button>
    ),
  };

  const columns: readonly Column<(typeof rows)[number]>[] = [
    {
      key: 'status',
      header: t('web.status'),
      render: (row) => (
        <Badge
          tone={row.status === 'SENT' ? 'ok' : row.status === 'FAILED' ? 'danger' : 'warn'}
          dot
          pulse={row.status === 'PENDING'}
        >
          {t(STATUS_KEYS[row.status] ?? 'web.status_pending')}
        </Badge>
      ),
    },
    {
      key: 'template',
      header: t('web.notif_type'),
      wrap: true,
      render: (row) => (
        <span className="notifications-type">
          <button
            type="button"
            className="link notifications-key"
            aria-pressed={row.id === selected}
            title={row.templateKey}
            onClick={() => setSelected(row.id)}
          >
            {notificationTypeName(row.templateKey)}
          </button>
          {/* A filled pill, as the demo draws a notification's category. */}
          <Badge tone="neutral">
            {t(NOTIFICATION_CATEGORY_LABELS[notificationCategoryOf(row.templateKey)])}
          </Badge>
        </span>
      ),
    },
    {
      key: 'attempts',
      header: t('web.attempts'),
      align: 'end',
      render: (row) => (
        <Quantity>
          <Num value={row.attemptCount} /> / <Num value={row.maxAttempts} />
        </Quantity>
      ),
    },
    {
      key: 'at',
      header: t('web.updated_at'),
      render: (row) => (
        <span className="nowrap muted">{formatTimestamp(row.lastAttemptAt ?? row.createdAt)}</span>
      ),
    },
  ];

  return (
    <>
      {/* The delivery-log tab of the ops group: its title is the tab, so this is one muted
          line and the test sends, not a page head. */}
      <div className="nt-logbar">
        {!denied && (
          <div className="nt-switch" role="group" aria-label={t('web.notification_page_filter')}>
            {(
              [
                ['ALL', t('web.word_all')],
                ['SENT', t('web.word_sent')],
                ['FAILED', t('web.word_failed')],
                ['PENDING', t('web.word_waiting')],
              ] as const
            ).map(([key, title]) => (
              <button
                type="button"
                key={key}
                aria-pressed={statusChoice === key}
                onClick={() => {
                  // A cursor of one list is no position in another.
                  setTrail([]);
                  setStatus(key);
                }}
              >
                {title} {totalOf(key) !== null && <small>{formatNumber(totalOf(key) ?? 0)}</small>}
              </button>
            ))}
          </div>
        )}
        {mayTest ? (
          <div className="notifications-head-actions">
            <button
              type="button"
              className="btn sm"
              onClick={() =>
                test.mutate({
                  idempotencyKey: submission.current({
                    command: 'notifications.test',
                    target: 'PAYMENTS',
                  }),
                  target: 'PAYMENTS',
                })
              }
              disabled={test.isPending}
            >
              {t('web.send_test_payments')}
            </button>
            <button
              type="button"
              className="btn primary sm"
              onClick={() =>
                test.mutate({
                  idempotencyKey: submission.current({ command: 'notifications.test' }),
                  target: 'OPERATIONS',
                })
              }
              disabled={test.isPending}
            >
              <Icon name="send" />
              {test.isPending ? t('web.saving') : t('web.send_test')}
            </button>
          </div>
        ) : undefined}
      </div>

      {/* A replay says it replayed. Answering "queued" for a call that queued
          nothing is the legacy pattern this screen exists to end. */}
      {test.isSuccess && (
        <Banner tone={test.data.created ? 'ok' : 'info'}>
          {test.data.created ? t('web.test_sent') : t('web.test_replayed')}
        </Banner>
      )}
      {test.isError && (
        <Banner tone="danger">
          {messageFor(test.error)}
          <ErrorRef error={test.error} />
        </Banner>
      )}

      <div className="nt-log">
        <Card>
          <StateSwitch query={notifications} denied={denied} isEmpty={rows.length === 0}>
            <DataTable
              stack="labelled"
              caption={t('web.notifications_title')}
              columns={[...columns, deliveryColumn]}
              rows={rows}
              rowKey={(row) => row.id}
              rowClassName={(row) => (row.id === selected ? 'selected' : undefined)}
            />
          </StateSwitch>

          {/*
          The pager describes rows that are ON SCREEN.
          
          It is a sibling of `StateSwitch`, so the error card replaced the table
          while this went on reporting "showing N" for rows nobody could see and
          offering an enabled "older" that pushed a cursor — changing the query
          key and issuing a fresh request the server had just refused.
        */}
          {!denied && queryState(notifications) === 'ready' && (
            <CursorPager
              order="newest-first"
              shown={rows.length}
              hasPrevious={trail.length > 0}
              // The SERVER's cursor, not a guess from the page length. `null`
              // means the last page, so "older" is never offered where there is
              // nothing older.
              hasNext={notifications.data?.nextCursor != null}
              onPrevious={() => setTrail((current) => current.slice(0, -1))}
              onNext={() => {
                const next = notifications.data?.nextCursor;
                if (next) setTrail((current) => [...current, next]);
              }}
            />
          )}
        </Card>

        {!denied && selected !== null && (
          <Drawer
            open
            title={t('web.notification_attempts_open')}
            onClose={() => setSelected(null)}
          >
            {holding || detail.isPending ? (
              <p role="status">{t('web.loading')}</p>
            ) : queryState(detail) === 'error' ? (
              <ErrorState query={detail} />
            ) : (
              detail.data && (
                <div className="nt-delivery">
                  {/* A blip keeps what was read, and says that it is older than the server. */}
                  {staleAfterError(detail) && (
                    <Banner tone="danger">
                      {messageFor(detail.error)}
                      <ErrorRef error={detail.error} />{' '}
                      {retryOf(detail) !== undefined && (
                        <button type="button" className="btn ghost sm" onClick={retryOf(detail)}>
                          {t('web.retry')}
                        </button>
                      )}
                    </Banner>
                  )}
                  <div className="nt-delivery-title">
                    <strong>{notificationTypeName(detail.data.notification.templateKey)}</strong>
                    <div className="nt-line">
                      <Badge
                        dot
                        tone={
                          detail.data.notification.status === 'SENT'
                            ? 'ok'
                            : detail.data.notification.status === 'FAILED'
                              ? 'danger'
                              : 'warn'
                        }
                      >
                        {t(STATUS_KEYS[detail.data.notification.status] ?? 'web.status_pending')}
                      </Badge>
                      <span className="muted small">
                        <Num value={detail.data.notification.attemptCount} /> {t('web.progress_of')}{' '}
                        <Num value={detail.data.notification.maxAttempts} /> {t('web.attempt')}
                      </span>
                    </div>
                  </div>
                  {!detail.data.attempts.length ? (
                    <Empty title={t('web.notification_no_attempts')} />
                  ) : (
                    <ol className="nt-timeline">
                      {[...detail.data.attempts].reverse().map((attempt) => (
                        <li key={attempt.attemptNumber} data-outcome={attempt.outcome}>
                          <div className="nt-line">
                            <strong>
                              {t('web.attempt')} <Num value={attempt.attemptNumber} />
                            </strong>
                            <Badge
                              tone={
                                attempt.outcome === 'SUCCEEDED'
                                  ? 'ok'
                                  : attempt.outcome === 'FAILED_RETRYABLE'
                                    ? 'warn'
                                    : 'danger'
                              }
                            >
                              {t(DELIVERY_OUTCOME_LABELS[attempt.outcome])}
                            </Badge>
                          </div>
                          <bdi className="small muted" dir="ltr">
                            {formatTimestamp(attempt.finishedAt)}:
                            {persianDigits(
                              String(new Date(attempt.finishedAt).getSeconds()).padStart(2, '0'),
                            )}
                          </bdi>
                          {attempt.errorMessage !== null && (
                            <div className="nt-error-line">
                              <span className="small">
                                {errorCodeLabel(attempt.errorCode ?? '')}
                              </span>
                              <TechnicalDetails lines={[attempt.errorCode, attempt.errorMessage]} />
                            </div>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                  {!!detail.data.releasedClaims.length && (
                    <div className="stack">
                      <h3>{t('web.returned_claims')}</h3>
                      {detail.data.releasedClaims.map((r) => (
                        <div className="nt-line" key={r.attemptNumber}>
                          <span>
                            {t('web.attempt')} <Num value={r.attemptNumber} />
                          </span>
                          <CodeLabel label={errorCodeLabel(r.reason)} code={r.reason} />
                          <span className="small muted">{formatTimestamp(r.releasedAt)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            )}
          </Drawer>
        )}
      </div>
    </>
  );
}
