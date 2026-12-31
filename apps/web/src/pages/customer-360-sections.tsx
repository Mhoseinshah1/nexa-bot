import { titleText } from '../digits';
import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  COMMERCE_ERROR_CODES,
  CUSTOMER_CONTROL_REASON_MAX_LENGTH,
  CUSTOMER_PHONE_EXEMPTION_AUDIT_ACTIONS,
  PERSONAL_DISCOUNT_PERCENT_MAX,
  PERSONAL_DISCOUNT_PERCENT_MIN,
  WALLET_REPORT_GROUP_OF,
  typedDigitsAsAscii,
  type CurrencyCode,
  type CustomerOverviewResponse,
  type CustomerSummaryResponse,
  type CustomerTransferBlocker,
  type CustomerTransferPreviewResponse,
  type CustomerTransferWarning,
  type ServiceState,
  type WalletReportGroup,
} from '@nexa/contracts';
import {
  ApiError,
  fetchCustomerFinancialSummary,
  fetchCustomerOverview,
  fetchCustomerTimeline,
  fetchProducts,
  placeManualOrder,
  previewCustomerTransfer,
  setCustomerChannelExemption,
  setCustomerPhoneExemption,
  setCustomerLocationOverride,
  setCustomerNotifications,
  setCustomerPersonalDiscount,
  setCustomerPhone,
  setCustomerReminders,
  toggleCustomerServices,
  transferCustomer,
} from '../api/client';
import { formatTimestamp, formatNumber } from '../format';
import { useSubmissionKey } from '../submission-key';
import { t, type WebKey } from '../i18n/web.fa';
import { useLinkHandler } from '../router';
import { messageFor } from './settings';
import { WALLET_GROUP_LABELS } from './business';
import { STATE_LABELS as SERVICE_STATE_LABELS } from './services';
import { Dash } from './customer-parts';
import {
  Badge,
  Banner,
  Button,
  Card,
  Copyable,
  Disclosure,
  Empty,
  Field,
  Input,
  KV,
  Ltr,
  Modal,
  Money,
  Num,
  Select,
  StateSwitch,
  Timeline,
  ToggleRow,
  useToast,
  type Tone,
} from '../ui/kit';
import { ErrorCodeLabel, ErrorRef } from '../ui/technical-details';

/**
 * Customer 360 — the sections the redesigned customer page adds (spec §11).
 *
 * Every figure is the server's: the controls are read from `/users/:id/overview`, the
 * aggregates from `/users/:id/financial-summary` (exact sums of stored rows, null where the
 * reader may not see them), the timeline from the audit log. Every action sends an
 * idempotency key bound to its payload (`useSubmissionKey`) and a reason, and the server
 * charges its own permission — a control this page does not draw is a courtesy.
 */

/** The overview query, shared by the head, the general card and the controls. */
export function useCustomerOverview(customerId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['customer-overview', customerId],
    queryFn: () => fetchCustomerOverview(customerId),
    enabled,
  });
}

/** Persian for the refusals this page's own commands can meet; else the shared mapping. */
export function c360Message(error: unknown): string {
  if (error instanceof ApiError) {
    const known = C360_ERRORS[error.code];
    if (known !== undefined) return t(known);
  }
  return messageFor(error);
}

const C360_ERRORS: Readonly<Record<string, WebKey>> = {
  'commerce.customer_transfer_refused': 'web.c360_error_transfer_refused',
  'commerce.customer_transfer_preview_stale': 'web.c360_error_transfer_stale',
  'commerce.customer_transfer_confirmation_mismatch': 'web.c360_error_transfer_confirm',
  'commerce.customer_phone_invalid': 'web.c360_error_phone_invalid',
  'commerce.wallet_insufficient_funds': 'web.c360_error_wallet_insufficient',
  'commerce.service_username_required': 'web.c360_error_username_required',
};

// ---------------------------------------------------------------------------
// General information (§11.3)
// ---------------------------------------------------------------------------

export function GeneralInfoCard({
  row,
  overview,
  resellerLabel,
}: {
  row: CustomerSummaryResponse;
  overview: CustomerOverviewResponse | undefined;
  /** The group, when the reseller read is allowed and answered; undefined: not known. */
  resellerLabel: ReactNode | undefined;
}) {
  const name = [row.firstName, row.lastName].filter((part) => part !== null).join(' ');
  return (
    <Card title={t('web.c360_general_title')} id="c360-general">
      <KV
        items={[
          [t('web.user_telegram_id'), <Copyable key="tg" value={row.telegramUserId} />],
          [
            t('web.user_username'),
            row.username === null ? <Dash key="u" /> : <Ltr mono={false}>{`@${row.username}`}</Ltr>,
          ],
          [t('web.c360_display_name'), name === '' ? <Dash key="n" /> : name],
          [
            t('web.c360_phone'),
            overview === undefined ? (
              <Dash key="p" />
            ) : overview.phone === null ? (
              <Badge key="p" tone="neutral">
                {t('web.c360_phone_not_verified')}
              </Badge>
            ) : (
              <span key="p">
                {/* R11 B7: masked here; the full number only in the controls, to its editors. */}
                <Ltr>{overview.phone.masked}</Ltr>{' '}
                <Badge tone="ok">{t('web.c360_phone_verified')}</Badge>
              </span>
            ),
          ],
          [t('web.user_first_seen'), formatTimestamp(row.firstSeenAt)],
          [t('web.user_last_seen'), formatTimestamp(row.lastSeenAt)],
          [t('web.c360_terms'), <TermsStanding key="terms" overview={overview} />],
          [
            t('web.c360_notifications'),
            row.marketingOptOutAt === null
              ? t('web.user_marketing_in')
              : t('web.user_marketing_out'),
          ],
          [t('web.c360_group'), resellerLabel === undefined ? <Dash key="g" /> : resellerLabel],
          [
            t('web.user_language'),
            row.languageCode === null ? (
              <Dash key="l" />
            ) : (
              <Ltr mono={false}>{row.languageCode}</Ltr>
            ),
          ],
        ]}
      />
    </Card>
  );
}

/**
 * Program §6: the customer's terms standing, exactly as the Telegram gate decides it. A
 * server without the terms domain says so in words — never "not accepted".
 */
function TermsStanding({ overview }: { overview: CustomerOverviewResponse | undefined }) {
  if (overview === undefined) return <Dash />;
  const terms = overview.terms;
  // W5: a server without the terms domain shows a dash, not a «not built» note.
  if (!terms.available) return <Dash />;
  if (terms.current === null) {
    return <span className="muted">{t('web.c360_terms_none_published')}</span>;
  }
  return (
    <span>
      <Badge tone={terms.acceptedCurrent ? 'ok' : terms.reacceptanceRequired ? 'warn' : 'neutral'}>
        {t(
          terms.acceptedCurrent
            ? 'web.c360_terms_accepted_current'
            : terms.reacceptanceRequired
              ? 'web.c360_terms_required'
              : 'web.c360_terms_not_accepted',
        )}
      </Badge>{' '}
      <span className="muted small">
        {t('web.c360_terms_current')} {terms.current.versionNumber} ·{' '}
        {terms.lastAccepted === null
          ? t('web.c360_terms_never')
          : `${t('web.c360_terms_last')} ${String(terms.lastAccepted.versionNumber)} · ${formatTimestamp(terms.lastAccepted.acceptedAt)}`}
        {/* R4 A4: the import carried the previous bot's rules acceptance. */}
        {terms.acceptedInPreviousBotAt !== null && (
          <>
            {' · '}
            {t('web.c360_terms_previous_bot')}
          </>
        )}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Controls (§11.4)
// ---------------------------------------------------------------------------

type ControlKind =
  | 'EXEMPT'
  | 'UNEXEMPT'
  | 'PHONE_EXEMPT'
  | 'PHONE_UNEXEMPT'
  | 'PHONE'
  | 'UNPHONE'
  | 'LOCATION'
  | 'UNLOCATION'
  | 'MKT_OUT'
  | 'MKT_IN'
  | 'REMIND_OUT'
  | 'REMIND_IN'
  | 'DISCOUNT';

/**
 * R10 D3: the percent an operator typed, or null when it is not a whole number from 0 to 100.
 * Persian and Arabic-Indic digits are read as ASCII, as every typed number on this page is.
 * The server decides again (`customerPersonalDiscountRequestSchema`); this is the Persian
 * sentence before the request, not the rule.
 */
export function parsePersonalDiscountPercent(text: string): number | null {
  const ascii = typedDigitsAsAscii(text);
  if (!/^[0-9]{1,3}$/u.test(ascii)) return null;
  const value = Number(ascii);
  return value >= PERSONAL_DISCOUNT_PERCENT_MIN && value <= PERSONAL_DISCOUNT_PERCENT_MAX
    ? value
    : null;
}

export function CustomerControlsCard({
  customerId,
  overview,
  mayExemptChannel,
  mayExemptPhone = false,
  mayVerifyPhone,
  mayEditLocation,
  mayEditNotifications,
  mayEditPersonalDiscount = false,
  account,
}: {
  customerId: string;
  overview: CustomerOverviewResponse | undefined;
  /**
   * Block / unblock, owned by the page (its own confirm dialog and mandatory reason): the
   * access card only offers the button that opens it.
   */
  account?: {
    status: 'ACTIVE' | 'BLOCKED';
    mayBlock: boolean;
    busy: boolean;
    onToggle: () => void;
  };
  mayExemptChannel: boolean;
  /** `users.phone_verification.exempt` (NEXA v095 PR-4 D). */
  mayExemptPhone?: boolean;
  mayVerifyPhone: boolean;
  mayEditLocation: boolean;
  mayEditNotifications: boolean;
  /** `users.discount.edit` (R10 D3). */
  mayEditPersonalDiscount?: boolean;
}) {
  const notify = useToast();
  const queries = useQueryClient();
  const submission = useSubmissionKey();
  const [open, setOpen] = useState<ControlKind | null>(null);
  const [reason, setReason] = useState('');
  const [phone, setPhone] = useState('');
  const [cooldown, setCooldown] = useState('');
  const [maxChanges, setMaxChanges] = useState('');
  const [periodDays, setPeriodDays] = useState('');
  const [percentText, setPercentText] = useState('');

  const close = () => {
    setOpen(null);
    setReason('');
    setPhone('');
    setCooldown('');
    setMaxChanges('');
    setPeriodDays('');
    setPercentText('');
    write.reset();
  };

  const optionalInt = (text: string): number | null =>
    text.trim() === '' ? null : Number(text.trim());

  const write = useMutation({
    mutationFn: (kind: ControlKind) => {
      const note = reason.trim();
      switch (kind) {
        case 'EXEMPT':
        case 'UNEXEMPT': {
          const body = { exempt: kind === 'EXEMPT', reason: note };
          return setCustomerChannelExemption(customerId, {
            ...body,
            idempotencyKey: submission.current({ kind, ...body }),
          });
        }
        case 'PHONE_EXEMPT':
        case 'PHONE_UNEXEMPT': {
          const body = { exempt: kind === 'PHONE_EXEMPT', reason: note };
          return setCustomerPhoneExemption(customerId, {
            ...body,
            idempotencyKey: submission.current({ kind, ...body }),
          });
        }
        case 'PHONE':
        case 'UNPHONE': {
          const body = { phoneNumber: kind === 'PHONE' ? phone.trim() : null, reason: note };
          return setCustomerPhone(customerId, {
            ...body,
            idempotencyKey: submission.current({ kind, ...body }),
          });
        }
        case 'LOCATION':
        case 'UNLOCATION': {
          const body = {
            limits:
              kind === 'LOCATION'
                ? {
                    cooldownHours: optionalInt(cooldown),
                    maxChanges: optionalInt(maxChanges),
                    periodDays: optionalInt(periodDays),
                  }
                : null,
            reason: note,
          };
          return setCustomerLocationOverride(customerId, {
            ...body,
            idempotencyKey: submission.current({ kind, ...body }),
          });
        }
        case 'MKT_OUT':
        case 'MKT_IN': {
          const body = { marketingOptedOut: kind === 'MKT_OUT', reason: note };
          return setCustomerNotifications(customerId, {
            ...body,
            idempotencyKey: submission.current({ kind, ...body }),
          });
        }
        case 'REMIND_OUT':
        case 'REMIND_IN': {
          const body = { remindersOptedOut: kind === 'REMIND_OUT', reason: note };
          return setCustomerReminders(customerId, {
            ...body,
            idempotencyKey: submission.current({ kind, ...body }),
          });
        }
        case 'DISCOUNT': {
          // `ready` below refuses to send an invalid percent; the server decides again.
          const body = { percent: parsePersonalDiscountPercent(percentText) ?? -1, reason: note };
          return setCustomerPersonalDiscount(customerId, {
            ...body,
            idempotencyKey: submission.current({ kind, ...body }),
          });
        }
      }
    },
    onSuccess: (response) => {
      submission.settle();
      notify({
        tone: 'ok',
        message: response.changed ? t('web.c360_control_done') : t('web.c360_control_unchanged'),
      });
      queries.setQueryData(['customer-overview', customerId], { overview: response.overview });
      void queries.invalidateQueries({ queryKey: ['customer', customerId] });
      void queries.invalidateQueries({ queryKey: ['customer-timeline', customerId] });
      close();
    },
    onError: (error) => submission.settleOn(error),
  });

  const reasonTooLong = Array.from(reason.trim()).length > CUSTOMER_CONTROL_REASON_MAX_LENGTH;
  const percentInvalid =
    open === 'DISCOUNT' &&
    percentText.trim() !== '' &&
    parsePersonalDiscountPercent(percentText) === null;
  const ready =
    reason.trim() !== '' &&
    !reasonTooLong &&
    (open !== 'PHONE' || phone.trim() !== '') &&
    (open !== 'DISCOUNT' || parsePersonalDiscountPercent(percentText) !== null) &&
    !write.isPending;

  const row = (
    label: string,
    value: ReactNode,
    action: { label: string; kind: ControlKind } | null,
    allowed: boolean,
  ): [ReactNode, ReactNode] => [
    label,
    <span key={label} className="c360-control">
      <span>{value}</span>
      {allowed && action !== null && (
        <Button size="sm" variant="ghost" onClick={() => setOpen(action.kind)}>
          {action.label}
        </Button>
      )}
    </span>,
  ];

  const location = overview?.locationOverride ?? null;
  const exempt = overview?.channelMembershipExemptAt ?? null;
  const phoneExempt = overview?.phoneVerificationExemptAt ?? null;
  const verified = overview?.phone ?? null;
  const optedOut = overview?.marketingOptOutAt ?? null;
  const reminders = overview?.reminders ?? null;
  const personal = overview?.personalDiscount ?? null;
  const limitText =
    location === null
      ? t('web.c360_location_default')
      : [
          location.cooldownHours === null
            ? t('web.c360_location_no_cooldown')
            : `${t('web.c360_location_cooldown')}: ${formatNumber(location.cooldownHours)}`,
          location.maxChanges === null || location.periodDays === null
            ? t('web.c360_location_no_limit')
            : `${t('web.c360_location_limit')}: ${formatNumber(location.maxChanges)} / ${formatNumber(location.periodDays)}`,
        ].join(' — ');

  const phoneNotAccepted = overview?.phoneNotAccepted ?? null;

  return (
    <>
      {/*
        The access card: always drawn, whatever the bot-wide phone setting says — the owner
        could not find the exemption. Every change below opens the SAME confirm dialog with a
        mandatory reason and calls the SAME endpoint as before; only the control's shape changed.
      */}
      <Card
        title={t('web.c360_access_title')}
        hint={t('web.c360_controls_hint')}
        id="c360-controls"
      >
        {overview === undefined ? (
          <Dash />
        ) : (
          <div className="c360-access">
            <KV
              items={[
                [
                  t('web.c360_phone'),
                  <span key="ph" className="c360-control">
                    <span>
                      {verified !== null ? (
                        <>
                          <Ltr>{verified.number ?? verified.masked}</Ltr>{' '}
                          <Badge tone="ok">{t('web.c360_phone_verified')}</Badge>
                        </>
                      ) : phoneNotAccepted !== null ? (
                        <>
                          <Ltr>{phoneNotAccepted.number ?? phoneNotAccepted.masked}</Ltr>{' '}
                          {phoneNotAccepted.countsAsVerified ? (
                            <Badge tone="ok">{t('web.c360_phone_counts_verified')}</Badge>
                          ) : (
                            <Badge tone="warn">{t('web.c360_phone_not_accepted')}</Badge>
                          )}
                        </>
                      ) : (
                        t('web.c360_phone_none')
                      )}
                      {phoneExempt !== null && (
                        <>
                          {' '}
                          <Badge tone="violet">{t('web.c360_phone_admin_verified')}</Badge>
                        </>
                      )}
                    </span>
                    {mayVerifyPhone && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setOpen(verified === null ? 'PHONE' : 'UNPHONE')}
                      >
                        {verified === null
                          ? t('web.c360_phone_verify_action')
                          : t('web.c360_phone_revoke_action')}
                      </Button>
                    )}
                  </span>,
                ],
              ]}
            />
            <ToggleRow
              title={t('web.c360_phone_admin_verify_toggle')}
              description={t('web.c360_phone_admin_verify_hint')}
              checked={phoneExempt !== null}
              disabled={!mayExemptPhone}
              onChange={(next) => setOpen(next ? 'PHONE_EXEMPT' : 'PHONE_UNEXEMPT')}
            />
            <ToggleRow
              title={t('web.c360_channel_exemption')}
              description={
                exempt === null ? t('web.c360_channel_required') : t('web.c360_channel_exempt')
              }
              checked={exempt !== null}
              disabled={!mayExemptChannel}
              onChange={(next) => setOpen(next ? 'EXEMPT' : 'UNEXEMPT')}
            />
            {account !== undefined && (
              <div className="toggle-row">
                <div className="txt">
                  <b>{t('web.c360_account_status')}</b>
                  <span>
                    {account.status === 'ACTIVE'
                      ? t('web.user_status_active')
                      : t('web.user_status_blocked')}
                  </span>
                </div>
                {account.mayBlock ? (
                  <Button
                    size="sm"
                    variant={account.status === 'ACTIVE' ? 'danger' : 'primary'}
                    disabled={account.busy}
                    onClick={account.onToggle}
                  >
                    {account.status === 'ACTIVE' ? t('web.user_block') : t('web.user_unblock')}
                  </Button>
                ) : (
                  <span className="muted small">{t('web.user_block_denied')}</span>
                )}
              </div>
            )}
          </div>
        )}
        <p className="muted small">{t('web.c360_access_permission_hint')}</p>
      </Card>

      <Card title={t('web.c360_controls_title')} hint={t('web.c360_controls_hint')}>
        {overview === undefined ? (
          <Dash />
        ) : (
          <KV
            items={[
              row(
                t('web.c360_location_override'),
                limitText,
                { label: t('web.c360_location_set_action'), kind: 'LOCATION' },
                mayEditLocation,
              ),
              ...(location !== null && mayEditLocation
                ? [
                    row(
                      '',
                      '',
                      { label: t('web.c360_location_remove_action'), kind: 'UNLOCATION' },
                      true,
                    ),
                  ]
                : []),
              row(
                t('web.c360_notifications'),
                optedOut === null ? t('web.user_marketing_in') : t('web.user_marketing_out'),
                optedOut === null
                  ? { label: t('web.c360_notifications_off_action'), kind: 'MKT_OUT' }
                  : { label: t('web.c360_notifications_on_action'), kind: 'MKT_IN' },
                mayEditNotifications,
              ),
              row(
                t('web.c360_reminders'),
                reminders === null || reminders.optOutAt === null ? (
                  t('web.c360_reminders_on')
                ) : (
                  <span>
                    {t('web.c360_reminders_off')}{' '}
                    {!reminders.enabled && (
                      <Badge tone="warn">{t('web.c360_reminders_feature_off')}</Badge>
                    )}
                  </span>
                ),
                reminders === null || reminders.optOutAt === null
                  ? { label: t('web.c360_reminders_off_action'), kind: 'REMIND_OUT' }
                  : { label: t('web.c360_reminders_on_action'), kind: 'REMIND_IN' },
                mayEditNotifications,
              ),
              row(
                t('web.c360_personal_discount'),
                personal === null || personal.percent === 0 ? (
                  t('web.c360_personal_discount_none')
                ) : (
                  <span>
                    <Num value={formatNumber(personal.percent)} />
                    {t('web.c360_personal_discount_unit')}{' '}
                    {!personal.enabled && (
                      <Badge tone="warn">{t('web.c360_personal_discount_feature_off')}</Badge>
                    )}
                  </span>
                ),
                { label: t('web.c360_personal_discount_set_action'), kind: 'DISCOUNT' },
                mayEditPersonalDiscount,
              ),
            ]}
          />
        )}
        <p className="muted small">{t('web.c360_controls_permission_hint')}</p>

        <Modal
          open={open !== null}
          onClose={() => {
            if (!write.isPending) close();
          }}
          title={t('web.c360_control_confirm_title')}
          foot={
            <>
              <Button
                variant="primary"
                size="sm"
                disabled={!ready}
                onClick={() => open !== null && write.mutate(open)}
              >
                {t('web.c360_confirm')}
              </Button>
              <Button size="sm" disabled={write.isPending} onClick={close}>
                {t('web.user_action_cancel')}
              </Button>
            </>
          }
        >
          {open === 'PHONE' && (
            <Field
              label={t('web.c360_phone_label')}
              hint={t('web.c360_phone_hint')}
              htmlFor="c360-phone"
            >
              <Input
                id="c360-phone"
                dir="ltr"
                inputMode="tel"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
              />
            </Field>
          )}
          {open === 'LOCATION' && (
            <div className="form-grid">
              <Field label={t('web.c360_location_cooldown')} htmlFor="c360-cooldown">
                <Input
                  id="c360-cooldown"
                  dir="ltr"
                  inputMode="numeric"
                  value={cooldown}
                  onChange={(event) => setCooldown(event.target.value)}
                />
              </Field>
              <Field label={t('web.c360_location_max_changes')} htmlFor="c360-max">
                <Input
                  id="c360-max"
                  dir="ltr"
                  inputMode="numeric"
                  value={maxChanges}
                  onChange={(event) => setMaxChanges(event.target.value)}
                />
              </Field>
              <Field label={t('web.c360_location_period_days')} htmlFor="c360-period">
                <Input
                  id="c360-period"
                  dir="ltr"
                  inputMode="numeric"
                  value={periodDays}
                  onChange={(event) => setPeriodDays(event.target.value)}
                />
              </Field>
              <p className="muted small">{t('web.c360_location_hint')}</p>
            </div>
          )}
          {open === 'DISCOUNT' && (
            <Field
              label={t('web.c360_personal_discount_label')}
              hint={t('web.c360_personal_discount_hint')}
              htmlFor="c360-personal-discount"
              {...(percentInvalid ? { error: t('web.c360_personal_discount_invalid') } : {})}
            >
              <Input
                id="c360-personal-discount"
                dir="ltr"
                inputMode="numeric"
                value={percentText}
                onChange={(event) => setPercentText(event.target.value)}
              />
            </Field>
          )}
          <Field
            label={t('web.c360_reason_label')}
            htmlFor="c360-control-reason"
            {...(reasonTooLong ? { error: t('web.user_block_reason_too_long') } : {})}
          >
            <Input
              id="c360-control-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          {write.error !== null && (
            <Banner tone="danger">
              {c360Message(write.error)}
              <ErrorRef error={write.error} />
            </Banner>
          )}
        </Modal>
      </Card>
    </>
  );
}

// ---------------------------------------------------------------------------
// Financial summary (§11.6, §11.7)
// ---------------------------------------------------------------------------

const money = (amount: string, currency: CurrencyCode) => (
  <Money value={{ amountMinor: amount, currency }} />
);

function PerCurrency({
  rows,
}: {
  rows: readonly { currency: CurrencyCode; count: number; amount: string }[];
}) {
  if (rows.length === 0) return <Num value={0} />;
  return (
    <span className="c360-per-currency">
      {rows.map((row) => (
        <span key={row.currency}>
          {money(row.amount, row.currency)}{' '}
          <span className="faint">({formatNumber(row.count)})</span>
        </span>
      ))}
    </span>
  );
}

export function useFinancialSummary(customerId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['customer-financial', customerId],
    queryFn: () => fetchCustomerFinancialSummary(customerId),
    enabled,
  });
}

export function FinancialSummaryCard({ customerId }: { customerId: string }) {
  const summary = useFinancialSummary(customerId, true);
  const data = summary.data?.summary;

  // The ledger, grouped by what a reason MEANS — the same map the reports use.
  const groups = new Map<
    string,
    { group: WalletReportGroup; currency: CurrencyCode; credit: bigint; debit: bigint }
  >();
  for (const row of data?.ledger ?? []) {
    const group = WALLET_REPORT_GROUP_OF[row.reason];
    const keyed = `${group}:${row.currency}`;
    const held = groups.get(keyed) ?? { group, currency: row.currency, credit: 0n, debit: 0n };
    if (row.direction === 'CREDIT') held.credit += BigInt(row.amount);
    else held.debit += BigInt(row.amount);
    groups.set(keyed, held);
  }

  return (
    <Card
      title={t('web.c360_financial_title')}
      hint={t('web.c360_financial_hint')}
      id="c360-financial"
    >
      <StateSwitch query={summary}>
        {data === undefined ? null : (
          <>
            <KV
              items={[
                [
                  t('web.c360_purchases'),
                  data.orders === null ? (
                    <span className="muted">{t('web.c360_denied_orders')}</span>
                  ) : (
                    <PerCurrency rows={data.orders.purchases} />
                  ),
                ],
                [
                  t('web.c360_discounts'),
                  data.orders === null ? <Dash /> : <PerCurrency rows={data.orders.discounts} />,
                ],
                [
                  t('web.c360_refunded'),
                  data.orders === null ? <Dash /> : <PerCurrency rows={data.orders.refunded} />,
                ],
                [
                  t('web.c360_orders_pending'),
                  data.orders === null ? <Dash /> : <Num value={data.orders.awaitingPayment} />,
                ],
                [
                  t('web.c360_orders_total'),
                  data.orders === null ? <Dash /> : <Num value={data.orders.orderCount} />,
                ],
                [
                  t('web.c360_payments_confirmed'),
                  data.payments === null ? (
                    <span className="muted">{t('web.c360_denied_payments')}</span>
                  ) : (
                    <PerCurrency rows={data.payments.confirmed} />
                  ),
                ],
                [
                  t('web.c360_payments_total'),
                  data.payments === null ? <Dash /> : <Num value={data.payments.paymentCount} />,
                ],
              ]}
            />
            {groups.size > 0 && (
              <Disclosure summary={t('web.c360_ledger_groups')} size="sm">
                <KV
                  items={[...groups.values()].map((group) => [
                    t(WALLET_GROUP_LABELS[group.group]),
                    <span key={`${group.group}-${group.currency}`} className="c360-per-currency">
                      {group.credit > 0n && (
                        <span className="ca-amount credit">
                          + {money(group.credit.toString(), group.currency)}
                        </span>
                      )}
                      {group.debit > 0n && (
                        <span className="ca-amount debit">
                          − {money(group.debit.toString(), group.currency)}
                        </span>
                      )}
                    </span>,
                  ])}
                />
              </Disclosure>
            )}
            <p className="muted small">{t('web.c360_financial_exact')}</p>
          </>
        )}
      </StateSwitch>
    </Card>
  );
}

/** Service counts by state, from the same summary. Null when `services.view` is missing. */
export function ServiceCountsStrip({ customerId }: { customerId: string }) {
  const summary = useFinancialSummary(customerId, true);
  const services = summary.data?.summary.services;
  if (services === undefined || services === null || services.byState.length === 0) return null;
  return (
    <div className="c360-chips" aria-label={t('web.c360_service_counts')}>
      {services.byState.map((row) => (
        <Badge key={row.state} tone={row.state === 'ACTIVE' ? 'ok' : 'neutral'}>
          {t(SERVICE_STATE_LABELS[row.state as ServiceState])}: {formatNumber(row.count)}
        </Badge>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Timeline (§11.10)
// ---------------------------------------------------------------------------

const ACTION_LABELS: Readonly<Record<string, WebKey>> = {
  'customer.block': 'web.c360_action_block',
  'customer.unblock': 'web.c360_action_unblock',
  'wallet.credit': 'web.c360_action_wallet_credit',
  'wallet.debit': 'web.c360_action_wallet_debit',
  'wallet.transfer_out': 'web.c360_action_wallet_transfer_out',
  'wallet.transfer_in': 'web.c360_action_wallet_transfer_in',
  'trial.override.set': 'web.c360_action_trial_set',
  'trial.override.remove': 'web.c360_action_trial_remove',
  'customer.location_override.set': 'web.c360_action_location_set',
  'customer.location_override.remove': 'web.c360_action_location_remove',
  'customer.phone.verify': 'web.c360_action_phone_verify',
  // R11 B7: the customer verified their own number by sharing their Telegram contact.
  'customer.phone.self_verify': 'web.c360_action_phone_self_verify',
  'customer.phone.revoke': 'web.c360_action_phone_revoke',
  'customer.channel_exemption.grant': 'web.c360_action_exempt',
  'customer.channel_exemption.revoke': 'web.c360_action_unexempt',
  // NEXA v095 PR-4 D.
  [CUSTOMER_PHONE_EXEMPTION_AUDIT_ACTIONS.grant]: 'web.c360_action_phone_exempt',
  [CUSTOMER_PHONE_EXEMPTION_AUDIT_ACTIONS.revoke]: 'web.c360_action_phone_unexempt',
  'customer.marketing_opt_out': 'web.c360_action_marketing_out',
  'customer.marketing_opt_in': 'web.c360_action_marketing_in',
  'customer.reminders_opt_out': 'web.c360_action_reminders_out',
  'customer.reminders_opt_in': 'web.c360_action_reminders_in',
  'customer.personal_discount.set': 'web.c360_action_personal_discount_set',
  'customer.terms_accept': 'web.c360_action_terms_accept',
  'reseller.register': 'web.c360_action_reseller_register',
  'reseller.update': 'web.c360_action_reseller_update',
  'customer.account_transfer': 'web.c360_action_transfer_out',
  'customer.account_transfer.received': 'web.c360_action_transfer_in',
  'customer.manual_order': 'web.c360_action_manual_order',
  'service.attach': 'web.outbox_event_service_attached',
  'customer.services.suspend_all': 'web.c360_action_suspend_all',
  'customer.services.resume_all': 'web.c360_action_resume_all',
  'customer.registered': 'web.c360_action_registered',
  'trial.claim': 'web.c360_action_trial_claim',
  // Program §8. A note's text is never in the audit row, so the timeline names only the act.
  'customer.tag.assign': 'web.c360_action_tag_assign',
  'customer.tag.remove': 'web.c360_action_tag_remove',
  'customer.note.add': 'web.c360_action_note_add',
};

const RESULT_TONES: Readonly<Record<string, Tone>> = {
  SUCCESS: 'ok',
  DENIED: 'warn',
  FAILED: 'danger',
};

export function TimelineCard({ customerId, mayView }: { customerId: string; mayView: boolean }) {
  const onLink = useLinkHandler();
  const timeline = useQuery({
    queryKey: ['customer-timeline', customerId],
    queryFn: () => fetchCustomerTimeline(customerId),
    enabled: mayView,
  });
  const [filter, choose] = useState<'all' | 'ok' | 'problem'>('all');
  const [page, go] = useState(0);
  const items = (timeline.data?.entries ?? []).filter(
    (row) => filter === 'all' || (filter === 'ok') === (row.result === 'SUCCESS'),
  );
  const size = 5;
  const pages = Math.ceil(items.length / size);
  const active = Math.min(page, Math.max(0, pages - 1));
  const visible = items.slice(active * size, (active + 1) * size);
  if (!mayView) {
    return (
      <Card title={t('web.c360_timeline_title')} id="c360-timeline">
        <Banner tone="info">{t('web.c360_timeline_denied')}</Banner>
      </Card>
    );
  }
  return (
    <Card
      title={t('web.c360_timeline_title')}
      actions={
        timeline.data && (
          <a
            className="btn sm"
            href={`/audit-log?customerId=${encodeURIComponent(customerId)}`}
            onClick={onLink}
          >
            {t('web.c360_timeline_all')}
          </a>
        )
      }
      id="c360-timeline"
    >
      <StateSwitch query={timeline}>
        {timeline.data === undefined ? null : timeline.data.entries.length === 0 ? (
          <Empty variant="compact" title={t('web.c360_timeline_empty')} />
        ) : (
          <div className="db-audit">
            <div className="db-audit-bar">
              <div role="group" aria-label={t('web.c360_timeline_title')}>
                {(['all', 'ok', 'problem'] as const).map((x) => (
                  <button
                    key={x}
                    type="button"
                    className="btn ghost sm"
                    aria-pressed={filter === x}
                    onClick={() => {
                      choose(x);
                      go(0);
                    }}
                  >
                    {t(
                      x === 'all'
                        ? 'web.db_all_audit'
                        : x === 'ok'
                          ? 'web.db_done'
                          : 'web.db_problem',
                    )}
                  </button>
                ))}
              </div>
              <small aria-live="polite">
                {formatNumber(items.length)} {t('web.db_events')}
              </small>
            </div>
            {items.length === 0 ? (
              <Empty variant="compact" title={t('web.db_nothing')} />
            ) : (
              <Timeline
                items={visible.map((entry) => {
                  const label = ACTION_LABELS[entry.action];
                  return {
                    key: entry.id,
                    at: formatTimestamp(entry.occurredAt),
                    title: (
                      <span>
                        {label === undefined ? (
                          <Ltr>{entry.action}</Ltr>
                        ) : (
                          <span title={entry.action}>{t(label)}</span>
                        )}
                        {entry.result !== 'SUCCESS' && (
                          <>
                            {' '}
                            <Badge tone={RESULT_TONES[entry.result] ?? 'neutral'}>
                              {entry.result === 'DENIED'
                                ? t('web.c360_result_denied')
                                : t('web.c360_result_failed')}
                            </Badge>
                          </>
                        )}
                      </span>
                    ),
                    detail: (
                      <span className="muted small">
                        {entry.actorLabel === null
                          ? t('web.wallet_actor_system')
                          : entry.actorLabel}
                        {entry.reason === null ? '' : ` — ${entry.reason}`}
                      </span>
                    ),
                    tone: RESULT_TONES[entry.result] ?? 'neutral',
                  };
                })}
              />
            )}
            {pages > 1 && (
              <div className="db-audit-nav">
                <button
                  type="button"
                  className="btn sm"
                  disabled={active === 0}
                  onClick={() => go(active - 1)}
                >
                  {t('web.page_previous')}
                </button>
                <bdi dir="ltr" aria-live="polite">
                  {formatNumber(active + 1)} / {formatNumber(pages)}
                </bdi>
                <button
                  type="button"
                  className="btn sm"
                  disabled={active + 1 === pages}
                  onClick={() => go(active + 1)}
                >
                  {t('web.page_next')}
                </button>
              </div>
            )}
          </div>
        )}
      </StateSwitch>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Manual order (§11.6)
// ---------------------------------------------------------------------------

/** Every ACTIVE product, following the cursor to the end. */
export async function allActiveProducts(): Promise<{
  products: Awaited<ReturnType<typeof fetchProducts>>['products'];
}> {
  const products: Awaited<ReturnType<typeof fetchProducts>>['products'] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await fetchProducts({
      status: 'ACTIVE',
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    products.push(...page.products);
    if (page.nextCursor === null) return { products };
    cursor = page.nextCursor;
  }
}

export function ManualOrderModal({
  customerId,
  open,
  onClose,
}: {
  customerId: string;
  open: boolean;
  onClose: () => void;
}) {
  const notify = useToast();
  const queries = useQueryClient();
  const onLink = useLinkHandler();
  const submission = useSubmissionKey();
  const [productId, setProductId] = useState('');
  const [username, setUsername] = useState('');
  const [reason, setReason] = useState('');
  const products = useQuery({
    queryKey: ['manual-order-products'],
    // EVERY active product, page by page — a picker that showed the first hundred would
    // hide the rest without saying so (Codex review of #146).
    queryFn: () => allActiveProducts(),
    enabled: open,
  });

  const place = useMutation({
    mutationFn: () => {
      const body = {
        productId,
        username: username.trim() === '' ? null : username.trim(),
        reason: reason.trim(),
      };
      return placeManualOrder(customerId, {
        ...body,
        idempotencyKey: submission.current(body),
      });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.c360_manual_order_done') });
      for (const key of [
        'customer-orders',
        'wallet',
        'wallet-entries',
        'customer-financial',
        // Roadmap B5: the newest orders and payments.
        'customer-workspace',
      ]) {
        void queries.invalidateQueries({ queryKey: [key, customerId] });
      }
      void queries.invalidateQueries({ queryKey: ['customer-timeline', customerId] });
    },
    onError: (error) => submission.settleOn(error),
  });

  const close = () => {
    if (place.isPending) return;
    setProductId('');
    setUsername('');
    setReason('');
    place.reset();
    onClose();
  };

  const chosen = products.data?.products.find((product) => product.id === productId);
  return (
    <Modal
      open={open}
      onClose={close}
      title={t('web.c360_manual_order_title')}
      foot={
        place.isSuccess ? (
          <Button size="sm" onClick={close}>
            {t('web.c360_close')}
          </Button>
        ) : (
          <>
            <Button
              variant="primary"
              size="sm"
              disabled={productId === '' || reason.trim() === '' || place.isPending}
              onClick={() => place.mutate()}
            >
              {t('web.c360_manual_order_confirm')}
            </Button>
            <Button size="sm" disabled={place.isPending} onClick={close}>
              {t('web.user_action_cancel')}
            </Button>
          </>
        )
      }
    >
      {place.isSuccess ? (
        <Banner tone="ok" title={t('web.c360_manual_order_done')}>
          <a href={`/orders/${encodeURIComponent(place.data.orderId)}`} onClick={onLink}>
            {t('web.c360_manual_order_open')}
          </a>
        </Banner>
      ) : (
        <>
          <Banner tone="info">{t('web.c360_manual_order_hint')}</Banner>
          <StateSwitch query={products}>
            {products.data === undefined ? null : (
              <Field label={t('web.c360_manual_order_product')} htmlFor="c360-product">
                <Select
                  id="c360-product"
                  value={productId}
                  onChange={(event) => setProductId(event.target.value)}
                >
                  <option value="">{t('web.c360_manual_order_pick')}</option>
                  {products.data.products.map((product) => (
                    <option key={product.id} value={product.id}>
                      {titleText(product.title)}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </StateSwitch>
          {chosen !== undefined && chosen.priceAmount !== null && chosen.priceCurrency !== null && (
            <p className="muted small">
              {t('web.c360_manual_order_list_price')}{' '}
              {money(chosen.priceAmount, chosen.priceCurrency)}
            </p>
          )}
          <Field
            label={t('web.c360_manual_order_username')}
            hint={t('web.c360_manual_order_username_hint')}
            htmlFor="c360-username"
          >
            <Input
              id="c360-username"
              dir="ltr"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          </Field>
          <Field label={t('web.c360_reason_label')} htmlFor="c360-order-reason">
            <Input
              id="c360-order-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          {place.error !== null && (
            <Banner tone="danger">
              {c360Message(place.error)}
              <ErrorRef error={place.error} />
            </Banner>
          )}
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Dangerous operations: configurations and the account transfer (§11.4, §11.5)
// ---------------------------------------------------------------------------

const BLOCKER_LABELS: Readonly<Record<CustomerTransferBlocker, WebKey>> = {
  SAME_CUSTOMER: 'web.c360_blocker_same',
  DESTINATION_UNKNOWN: 'web.c360_blocker_unknown',
  DESTINATION_BLOCKED: 'web.c360_blocker_blocked',
  SOURCE_IS_RESELLER: 'web.c360_blocker_reseller',
  SOURCE_BALANCE_NEGATIVE: 'web.c360_blocker_negative',
  ORDER_IN_PROGRESS: 'web.c360_blocker_order',
  PAYMENT_PENDING: 'web.c360_blocker_payment',
  SERVICE_UNSETTLED: 'web.c360_blocker_service',
  REWARD_PENDING: 'web.c360_blocker_reward',
  BULK_OPERATION_PENDING: 'web.c360_blocker_bulk',
  NOTHING_TO_MOVE: 'web.c360_blocker_nothing',
};

const WARNING_LABELS: Readonly<Record<CustomerTransferWarning, WebKey>> = {
  DESTINATION_IS_RESELLER: 'web.c360_warning_dest_reseller',
  TRIAL_SERVICES_STAY: 'web.c360_warning_trials',
  SOURCE_OVERRIDES_STAY: 'web.c360_warning_overrides',
  OPEN_TICKETS_STAY: 'web.c360_warning_tickets',
  REFERRAL_CREDITS_STAY: 'web.c360_warning_referral_credits',
  REFUNDS_CREDIT_SOURCE: 'web.c360_warning_refunds',
};

/**
 * W1.5: the customer's sensitive actions — suspend every service, resume every service, the
 * account transfer — as openers for the quick-action bar, each under its own permission,
 * each opening its confirmation (which opens with the danger hint the old card showed above
 * them). `modals` is drawn beside the bar.
 */
export function useCustomerDangerActions({
  customerId,
  mayTransfer,
  mayEditServices,
}: {
  customerId: string;
  mayTransfer: boolean;
  mayEditServices: boolean;
}): {
  /** Each opener is `null` for an actor without the permission: the action is then not drawn. */
  readonly open: {
    readonly suspend: (() => void) | null;
    readonly resume: (() => void) | null;
    readonly transfer: (() => void) | null;
  };
  readonly modals: ReactNode;
} {
  const [toggle, setToggle] = useState<'SUSPEND' | 'RESUME' | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const open = {
    suspend: mayEditServices ? () => setToggle('SUSPEND') : null,
    resume: mayEditServices ? () => setToggle('RESUME') : null,
    transfer: mayTransfer ? () => setTransferOpen(true) : null,
  };
  const modals = (
    <>
      {mayEditServices && toggle !== null && (
        <ServicesToggleModal
          customerId={customerId}
          action={toggle}
          onClose={() => setToggle(null)}
        />
      )}
      {mayTransfer && transferOpen && (
        <TransferModal customerId={customerId} onClose={() => setTransferOpen(false)} />
      )}
    </>
  );
  return { open, modals };
}

/**
 * W5: why one service refused the suspend-all / resume-all, in Persian; the server's code
 * stays in `title`. A code this map does not know is shown raw, never blank.
 */
export const TOGGLE_REFUSAL_LABELS: Readonly<Record<string, WebKey>> = {
  [COMMERCE_ERROR_CODES.SERVICE_ACTION_NOT_ALLOWED]: 'web.c360_toggle_refused_not_allowed',
  [COMMERCE_ERROR_CODES.SERVICE_ACTION_IN_PROGRESS]: 'web.c360_toggle_refused_in_progress',
  [COMMERCE_ERROR_CODES.PANEL_NOT_OPERABLE]: 'web.c360_toggle_refused_panel',
  [COMMERCE_ERROR_CODES.ORDER_STATE_INVALID]: 'web.c360_toggle_refused_order_state',
};

function RefusalCode({ code }: { code: string | null }) {
  if (code === null) return null;
  const label = TOGGLE_REFUSAL_LABELS[code];
  // W6: a code without a toggle-specific sentence is named by the shared catalogue
  // (`ERROR_TEXT` and the ops/provider maps), the code small beside it; never bare.
  return label === undefined ? (
    <ErrorCodeLabel code={code} />
  ) : (
    <span title={code}>{t(label)}</span>
  );
}

function ServicesToggleModal({
  customerId,
  action,
  onClose,
}: {
  customerId: string;
  action: 'SUSPEND' | 'RESUME';
  onClose: () => void;
}) {
  const queries = useQueryClient();
  const submission = useSubmissionKey();
  const run = useMutation({
    mutationFn: () => {
      const body = { action };
      return toggleCustomerServices(customerId, {
        ...body,
        idempotencyKey: submission.current(body),
      });
    },
    onSuccess: () => {
      submission.settle();
      void queries.invalidateQueries({ queryKey: ['customer-services', customerId] });
      void queries.invalidateQueries({ queryKey: ['customer-financial', customerId] });
      void queries.invalidateQueries({ queryKey: ['customer-timeline', customerId] });
      void queries.invalidateQueries({ queryKey: ['customer-workspace', customerId] });
    },
    onError: (error) => submission.settleOn(error),
  });
  const results = run.data?.results;
  return (
    <Modal
      open
      danger={action === 'SUSPEND'}
      onClose={() => {
        if (!run.isPending) onClose();
      }}
      title={action === 'SUSPEND' ? t('web.c360_services_disable') : t('web.c360_services_enable')}
      foot={
        results !== undefined ? (
          <Button size="sm" onClick={onClose}>
            {t('web.c360_close')}
          </Button>
        ) : (
          <>
            <Button
              variant={action === 'SUSPEND' ? 'danger-solid' : 'primary'}
              size="sm"
              disabled={run.isPending}
              onClick={() => run.mutate()}
            >
              {t('web.c360_confirm')}
            </Button>
            <Button size="sm" disabled={run.isPending} onClick={onClose}>
              {t('web.user_action_cancel')}
            </Button>
          </>
        )
      }
    >
      {results === undefined && <p className="muted small">{t('web.c360_danger_hint')}</p>}
      {results === undefined ? (
        <Banner tone="warn">
          {action === 'SUSPEND'
            ? t('web.c360_services_disable_body')
            : t('web.c360_services_enable_body')}
        </Banner>
      ) : results.length === 0 ? (
        <Empty variant="compact" title={t('web.c360_services_none')} />
      ) : (
        <KV
          items={results.map((result) => [
            <Ltr key={result.serviceId}>{result.providerUsername}</Ltr>,
            result.outcome === 'PLANNED' ? (
              <Badge tone="ok">{t('web.c360_services_planned')}</Badge>
            ) : (
              <Badge tone="warn">
                {t('web.c360_services_refused')} <RefusalCode code={result.code} />
              </Badge>
            ),
          ])}
        />
      )}
      {run.error !== null && (
        <Banner tone="danger">
          {c360Message(run.error)}
          <ErrorRef error={run.error} />
        </Banner>
      )}
    </Modal>
  );
}

function TransferModal({ customerId, onClose }: { customerId: string; onClose: () => void }) {
  const queries = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const [destination, setDestination] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<CustomerTransferPreviewResponse | null>(null);

  const ask = useMutation({
    mutationFn: () =>
      previewCustomerTransfer(customerId, { destinationTelegramUserId: destination.trim() }),
    onSuccess: (response) => setPreview(response.preview),
  });
  const run = useMutation({
    mutationFn: () => {
      if (preview === null || preview.destination === null) {
        throw new Error('No destination was previewed.');
      }
      const body = {
        destinationTelegramUserId: preview.destination.telegramUserId,
        fingerprint: preview.fingerprint,
        confirmTelegramUserId: confirmation.trim(),
        reason: reason.trim(),
      };
      return transferCustomer(customerId, { ...body, idempotencyKey: submission.current(body) });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.c360_transfer_done') });
      for (const key of [
        'customer-services',
        'wallet',
        'wallet-entries',
        'customer-financial',
        'customer-timeline',
        'customer-workspace',
      ]) {
        void queries.invalidateQueries({ queryKey: [key, customerId] });
      }
    },
    onError: (error) => submission.settleOn(error),
  });

  const ready =
    preview !== null &&
    preview.blockers.length === 0 &&
    preview.destination !== null &&
    confirmation.trim() !== '' &&
    reason.trim() !== '' &&
    !run.isPending;

  return (
    <Modal
      open
      danger
      size="lg"
      onClose={() => {
        if (!run.isPending) onClose();
      }}
      title={t('web.c360_transfer')}
      foot={
        run.isSuccess ? (
          <Button size="sm" onClick={onClose}>
            {t('web.c360_close')}
          </Button>
        ) : (
          <>
            <Button variant="danger-solid" size="sm" disabled={!ready} onClick={() => run.mutate()}>
              {t('web.c360_transfer_confirm')}
            </Button>
            <Button size="sm" disabled={run.isPending} onClick={onClose}>
              {t('web.user_action_cancel')}
            </Button>
          </>
        )
      }
    >
      {run.isSuccess ? (
        <Banner tone="ok" title={t('web.c360_transfer_done')}>
          {t('web.c360_transfer_moved_services')}: {formatNumber(run.data.transfer.servicesMoved)} —{' '}
          {t('web.c360_transfer_moved_wallet')}:{' '}
          {money(run.data.transfer.walletMovedAmount, run.data.transfer.currency)}
        </Banner>
      ) : (
        <>
          <p className="muted small">{t('web.c360_danger_hint')}</p>
          <Banner tone="warn">{t('web.c360_transfer_body')}</Banner>
          <div className="form-grid">
            <Field label={t('web.c360_transfer_destination')} htmlFor="c360-dest">
              <Input
                id="c360-dest"
                dir="ltr"
                inputMode="numeric"
                value={destination}
                onChange={(event) => {
                  setDestination(event.target.value);
                  setPreview(null);
                }}
              />
            </Field>
          </div>
          <div className="form-actions">
            <Button
              size="sm"
              disabled={destination.trim() === '' || ask.isPending}
              onClick={() => ask.mutate()}
            >
              {t('web.c360_transfer_preview')}
            </Button>
          </div>
          {ask.error !== null && (
            <Banner tone="danger">
              {c360Message(ask.error)}
              <ErrorRef error={ask.error} />
            </Banner>
          )}
          {preview !== null && <TransferPreview preview={preview} />}
          {preview !== null && preview.blockers.length === 0 && (
            <>
              <Field
                label={t('web.c360_transfer_type_id')}
                hint={t('web.c360_transfer_type_id_hint')}
                htmlFor="c360-confirm-id"
              >
                <Input
                  id="c360-confirm-id"
                  dir="ltr"
                  inputMode="numeric"
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                />
              </Field>
              <Field label={t('web.c360_reason_label')} htmlFor="c360-transfer-reason">
                <Input
                  id="c360-transfer-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </Field>
            </>
          )}
          {run.error !== null && (
            <Banner tone="danger">
              {c360Message(run.error)}
              <ErrorRef error={run.error} />
            </Banner>
          )}
        </>
      )}
    </Modal>
  );
}

function TransferPreview({ preview }: { preview: CustomerTransferPreviewResponse }) {
  const destination = preview.destination;
  // NEXA v096 (OQ-V095-P4-03): the source's exemptions stay with it; each is named when held.
  const exemptionsStay: [ReactNode, ReactNode][] = [];
  if (preview.stays.channelExemption) {
    exemptionsStay.push([
      t('web.c360_transfer_stays_channel_exemption'),
      <span key="ce">{t('web.c360_transfer_stays_held')}</span>,
    ]);
  }
  if (preview.stays.phoneExemption) {
    exemptionsStay.push([
      t('web.c360_transfer_stays_phone_exemption'),
      <span key="pe">{t('web.c360_transfer_stays_held')}</span>,
    ]);
  }
  return (
    <div className="stack">
      <KV
        items={[
          [
            t('web.c360_transfer_to'),
            destination === null ? (
              <Dash key="d" />
            ) : (
              <span key="d">
                <Copyable value={destination.telegramUserId} />{' '}
                {[destination.firstName, destination.lastName].filter((p) => p !== null).join(' ')}
              </span>
            ),
          ],
          [
            t('web.c360_transfer_moves_services'),
            <Num key="s" value={preview.moves.services.length} />,
          ],
          [
            t('web.c360_transfer_moves_wallet'),
            money(preview.moves.walletAmount, preview.moves.currency),
          ],
          [
            t('web.c360_transfer_stays_closed'),
            <Num key="c" value={preview.stays.closedServices} />,
          ],
          [
            t('web.c360_transfer_stays_trials'),
            <Num key="t" value={preview.stays.trialServices} />,
          ],
          [t('web.c360_transfer_stays_orders'), <Num key="o" value={preview.stays.orders} />],
          [t('web.c360_transfer_stays_payments'), <Num key="p" value={preview.stays.payments} />],
          [
            t('web.c360_transfer_stays_referrals'),
            <Num key="r" value={preview.stays.referredCustomers} />,
          ],
          ...exemptionsStay,
        ]}
      />
      {preview.moves.services.length > 0 && (
        <Disclosure summary={t('web.c360_transfer_services_list')} size="sm">
          <ul className="c360-list">
            {preview.moves.services.map((service) => (
              <li key={service.id}>
                <Ltr>{service.providerUsername}</Ltr>
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      {preview.blockers.length > 0 && (
        <Banner tone="danger" title={t('web.c360_transfer_blocked')}>
          <ul className="c360-list">
            {preview.blockers.map((blocker) => (
              <li key={blocker}>{t(BLOCKER_LABELS[blocker])}</li>
            ))}
          </ul>
        </Banner>
      )}
      {preview.warnings.length > 0 && (
        <Banner tone="warn">
          <ul className="c360-list">
            {preview.warnings.map((warning) => (
              <li key={warning}>{t(WARNING_LABELS[warning])}</li>
            ))}
          </ul>
        </Banner>
      )}
      <p className="muted small">{t('web.c360_transfer_history_stays')}</p>
    </div>
  );
}
