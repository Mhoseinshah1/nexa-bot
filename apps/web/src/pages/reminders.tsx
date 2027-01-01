import { persianDigits } from '../digits';
import { PageMoreMenu } from '../ui/page-more-menu';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CONTROL_ERROR_CODES,
  PENDING_PAYMENT_REMINDER_MINUTES_MAX,
  PENDING_PAYMENT_REMINDER_MINUTES_MIN,
  QUIET_HOURS_TIME_PATTERN,
  USAGE_REMINDER_PERCENT_MAX,
  quietHoursMinuteOfDay,
  settingDefinition,
  usageRemainingPercent,
  type FeatureFlagResponse,
  type MoneyWire,
  type ResolvedSettingResponse,
  type SalesCurrencyCode,
  type TemplateViewResponse,
  DIGITAL_SUBSCRIPTION_DAYS_KEY,
  type SettingKey,
} from '@nexa/contracts';
import {
  ApiError,
  fetchFeatureFlags,
  fetchSettings,
  templatesQuery,
  saveFeatureFlag,
  saveSetting,
} from '../api/client';
import { currencyLabel, formatMoneyText, formatNumber } from '../format';
import { useSubmissionKey } from '../submission-key';
import { t } from '../i18n/web.fa';
import {
  Disclosure,
  Badge,
  Banner,
  Num,
  PageHead,
  StateSwitch,
  Switch,
  useToast,
  useUnsavedChanges,
} from '../ui/kit';
import { DirtyScope, UnsavedCount, useDirtySet, useReportDirty } from './ops-b-layout';
import { KeptSheet } from './editor-layout';
import { fill } from './bot-buttons/canvas';
import { Icon } from '../ui/icons';
import { TimeField24 } from '../ui/time-field24';
import { ListFreshness } from '../ui/list-search';
import { ErrorReport } from './settings';
import { TemplateCard } from './content';
import { featurePresentation } from './features-catalogue';
import { ConfirmDialog, confirmDialogOpen } from '../ui/confirm-dialog';
import { latinDigits } from '../ui/jalali';

/**
 * WP-A9: the reminders screen — every automated customer reminder on one page.
 *
 * Four families, each with its switch, its schedule as a human quantity (days, percent
 * REMAINING, an amount, minutes — never a cron expression) and the template it sends,
 * editable in place through the same template card the texts screen uses.
 *
 * Nothing here is a second source of truth. Every value is a registry setting or feature
 * flag read from and written to the SAME endpoints the settings and features screens use,
 * with the version it was read at, so a concurrent edit is a conflict and not a silent
 * overwrite; the server's own guard decides what is valid and its Persian refusal is shown
 * verbatim. The only conversion is presentation: the three usage thresholds are STORED as
 * percent used and shown and typed as percent remaining, through `usageRemainingPercent`.
 *
 * Quiet hours (HF-A9) are the last card: a switch and the window's start and end, in the
 * tenant's own time. They hold every reminder on this page — never a reply or a payment
 * outcome — and the server decides what they apply to; this card only edits the flag and
 * its two settings, like every other card here.
 */
/** The messages each family sends, and the settings the usage family edits. */
const EXPIRY_TEMPLATES = [
  'bot.service.expiry_early',
  'bot.service.expiry_first',
  'bot.service.expiry_second',
  'bot.service.expiry_day',
  'bot.service.expired',
] as const;
const USAGE_TEMPLATES = [
  'bot.service.usage_first',
  'bot.service.usage_second',
  'bot.service.usage_final',
] as const;
const WALLET_TEMPLATES = ['bot.wallet.low_balance'] as const;
const DIGITAL_TEMPLATES = [
  'bot.digital.subscription_ending',
  'bot.digital.subscription_ended',
] as const;
const PENDING_TEMPLATES = ['bot.payment.pending_reminder', 'bot.order.pending_reminder'] as const;
const USAGE_ROWS = [
  ['reminders.usage_first_percent', 'web.reminders_usage_first'],
  ['reminders.usage_second_percent', 'web.reminders_usage_second'],
  ['reminders.usage_final_percent', 'web.reminders_usage_final'],
] as const;
const ABSOLUTE_USAGE_SETTING = 'reminders.usage_remaining_gb';
const USAGE_SETTINGS = USAGE_ROWS.map(([key]) => key);

export function RemindersPage({
  mayEdit,
  denied,
  mayViewTemplates,
  mayEditTemplates,
}: {
  mayEdit: boolean;
  denied: boolean;
  mayViewTemplates: boolean;
  mayEditTemplates: boolean;
}) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings, enabled: !denied });
  const flags = useQuery({ queryKey: ['features'], queryFn: fetchFeatureFlags, enabled: !denied });
  const templates = useQuery({
    ...templatesQuery({
      keys: [
        ...EXPIRY_TEMPLATES,
        ...USAGE_TEMPLATES,
        ...DIGITAL_TEMPLATES,
        ...PENDING_TEMPLATES,
        ...WALLET_TEMPLATES,
      ],
    }),
    enabled: !denied && mayViewTemplates,
  });

  const settingOf = (key: string) => settings.data?.settings.find((one) => one.key === key);
  const flagOf = (key: string) => flags.data?.flags.find((one) => one.key === key);
  const templatesOf = (keys: readonly string[]) =>
    (templates.data?.templates ?? []).filter((one) => keys.includes(one.key));

  const ready = settings.data !== undefined && flags.data !== undefined;
  const early = settingOf('reminders.expiry_early_days');
  const first = settingOf('reminders.expiry_first_days');
  const earlyInert =
    typeof early?.value === 'number' &&
    typeof first?.value === 'number' &&
    early.value > 0 &&
    early.value <= first.value;
  const absoluteUsage = settingOf(ABSOLUTE_USAGE_SETTING);
  const absoluteThresholds = Array.isArray(absoluteUsage?.value) ? absoluteUsage.value : [];
  const digitalValue = settingOf(DIGITAL_SUBSCRIPTION_DAYS_KEY)?.value;
  const digitalDays = Array.isArray(digitalValue) ? digitalValue : [];
  const selling = (settingOf('sales.currency')?.value ?? 'IRT') as SalesCurrencyCode;

  const { dirty, report } = useDirtySet();
  useUnsavedChanges(dirty.size > 0);
  const unsavedIn = (keys: readonly string[]) => keys.some((key) => dirty.has(key));

  /** Which section's sheet is open, and whether it is the settings or the messages. */
  const summaries = {
    expiry: t('web.reminders_expiry_note'),
    usage: t('web.reminders_usage_note'),
    digital: t('web.reminders_digital_note'),
    wallet: t('web.reminders_wallet_note'),
    pending: t('web.reminders_pending_note'),
    quiet: t('web.reminders_quiet_note'),
  };
  const [sheet, setSheet] = useState<{ id: ReminderSection; part: 'config' | 'texts' } | null>(
    null,
  );
  const closeSheet = useCallback(() => setSheet(null), []);

  const value = (key: string) => settingOf(key)?.value;
  const days = (key: string) => {
    const shown = value(key);
    return typeof shown === 'number' ? formatNumber(shown) : '—';
  };
  const remaining = (key: string) => {
    const used = value(key);
    return typeof used === 'number' ? formatNumber(usageRemainingPercent(used)) : '—';
  };
  const time = (key: string) => {
    const shown = value(key);
    return typeof shown === 'string' ? shown : '—';
  };
  const threshold = asMoney(value('wallet.low_balance.threshold'));

  const sections: readonly ReminderSectionView[] = [
    {
      id: 'expiry',
      title: t('web.reminders_expiry_title'),
      hint: t('web.reminders_expiry_hint'),
      main: { key: 'service_expiry_reminders', label: t('web.reminders_flag_expiry') },
      flags: ['service_expiry_reminders', 'service_expiry_day_reminder', 'service_expired_notice'],
      keys: [
        'reminders.expiry_early_days',
        'reminders.expiry_first_days',
        'reminders.expiry_second_days',
      ],
      templates: EXPIRY_TEMPLATES,
      summary: (
        <>
          {/* Read right to left, as the demo reads the day sequence. */}
          <bdi dir="rtl">
            {persianDigits(
              [
                days('reminders.expiry_early_days'),
                days('reminders.expiry_first_days'),
                days('reminders.expiry_second_days'),
              ].join(' · '),
            )}
          </bdi>{' '}
          {t('web.reminders_unit_days')}
        </>
      ),
      body: (
        <>
          <FlagRow
            flag={flagOf('service_expiry_day_reminder')}
            label={t('web.reminders_flag_expiry_day')}
            hint={t('web.reminders_day_hint')}
            mayEdit={mayEdit}
          />
          <FlagRow
            flag={flagOf('service_expired_notice')}
            label={t('web.reminders_flag_expired')}
            mayEdit={mayEdit}
          />
          <NumberRow
            setting={early}
            label={t('web.reminders_early_days')}
            hint={t('web.reminders_early_days_hint')}
            unit={t('web.reminders_unit_days')}
            min={0}
            max={30}
            mayEdit={mayEdit}
          />
          {earlyInert && (
            <div className="rem-note">
              <Banner tone="warn">{t('web.reminders_early_inert')}</Banner>
            </div>
          )}
          <NumberRow
            setting={first}
            label={t('web.reminders_first_days')}
            hint={t('web.reminders_days_hint')}
            unit={t('web.reminders_unit_days')}
            min={1}
            max={30}
            mayEdit={mayEdit}
          />
          <NumberRow
            setting={settingOf('reminders.expiry_second_days')}
            label={t('web.reminders_second_days')}
            hint={t('web.reminders_days_hint')}
            unit={t('web.reminders_unit_days')}
            min={1}
            max={30}
            mayEdit={mayEdit}
          />
        </>
      ),
    },
    {
      id: 'usage',
      title: t('web.reminders_usage_title'),
      hint: t('web.reminders_usage_hint'),
      main: { key: 'service_usage_reminders', label: t('web.reminders_flag_usage') },
      flags: ['service_usage_reminders'],
      keys: [ABSOLUTE_USAGE_SETTING, ...USAGE_SETTINGS],
      templates: USAGE_TEMPLATES,
      summary:
        absoluteThresholds.length > 0 ? (
          <>
            {persianDigits(absoluteThresholds.join(' · '))} {t('web.reminders_absolute_gb_unit')}
          </>
        ) : (
          <>
            <bdi dir="rtl">{USAGE_SETTINGS.map(remaining).join(' · ')}</bdi>{' '}
            {t('web.reminders_unit_percent')}
          </>
        ),
      body: (
        <>
          <NumberListRow
            settingKey={ABSOLUTE_USAGE_SETTING}
            setting={absoluteUsage}
            label={t('web.reminders_absolute_gb')}
            hint={t('web.reminders_absolute_gb_hint')}
            invalid={t('web.reminders_absolute_gb_invalid')}
            mayEdit={mayEdit}
          />
          {absoluteThresholds.length === 0 &&
            USAGE_ROWS.map(([settingKey, label]) => (
              <NumberRow
                key={settingKey}
                setting={settingOf(settingKey)}
                label={t(label)}
                hint={t('web.reminders_usage_values_hint')}
                unit={t('web.reminders_unit_percent')}
                min={0}
                max={USAGE_REMINDER_PERCENT_MAX - 1}
                // Stored as percent USED; shown and typed as percent REMAINING.
                toShown={usageRemainingPercent}
                toStored={usageRemainingPercent}
                mayEdit={mayEdit}
              />
            ))}
        </>
      ),
    },
    {
      id: 'digital',
      title: t('web.reminders_digital_title'),
      hint: t('web.reminders_digital_hint'),
      main: {
        key: 'digital_subscription_reminders',
        label: t('web.flag_digital_subscription_reminders'),
      },
      flags: ['digital_subscription_reminders', 'digital_subscription_ended_notice'],
      keys: [DIGITAL_SUBSCRIPTION_DAYS_KEY],
      templates: DIGITAL_TEMPLATES,
      summary: (
        <>
          <bdi dir="rtl">
            {digitalDays.length === 0 ? '—' : persianDigits(digitalDays.join(' · '))}
          </bdi>{' '}
          {t('web.reminders_unit_days')}
        </>
      ),
      body: (
        <>
          <FlagRow
            flag={flagOf('digital_subscription_ended_notice')}
            label={t('web.flag_digital_subscription_ended_notice')}
            mayEdit={mayEdit}
          />
          <NumberListRow
            settingKey={DIGITAL_SUBSCRIPTION_DAYS_KEY}
            setting={settingOf(DIGITAL_SUBSCRIPTION_DAYS_KEY)}
            label={t('web.reminders_digital_days')}
            hint={t('web.reminders_digital_days_hint')}
            invalid={t('web.reminders_digital_days_invalid')}
            mayEdit={mayEdit}
          />
        </>
      ),
    },
    {
      id: 'wallet',
      title: t('web.reminders_wallet_title'),
      hint: t('web.reminders_wallet_hint'),
      main: { key: 'wallet_low_balance_reminders', label: t('web.reminders_flag_wallet') },
      flags: ['wallet_low_balance_reminders'],
      keys: ['wallet.low_balance.threshold'],
      templates: WALLET_TEMPLATES,
      summary:
        value('wallet.low_balance.threshold') === undefined ? '—' : formatMoneyText(threshold),
      body: (
        <MoneyRow
          setting={settingOf('wallet.low_balance.threshold')}
          selling={selling}
          mayEdit={mayEdit}
        />
      ),
    },
    {
      id: 'pending',
      title: t('web.reminders_pending_title'),
      hint: t('web.reminders_pending_hint'),
      main: { key: 'payment_pending_reminders', label: t('web.reminders_flag_pending') },
      flags: ['payment_pending_reminders'],
      keys: ['reminders.payment_pending_minutes'],
      templates: PENDING_TEMPLATES,
      summary: (
        <>
          {days('reminders.payment_pending_minutes')} {t('web.unit_minutes')}
        </>
      ),
      body: (
        <NumberRow
          setting={settingOf('reminders.payment_pending_minutes')}
          label={t('web.reminders_pending_minutes')}
          hint={t('web.reminders_pending_minutes_hint')}
          unit={t('web.unit_minutes')}
          min={PENDING_PAYMENT_REMINDER_MINUTES_MIN}
          max={PENDING_PAYMENT_REMINDER_MINUTES_MAX}
          mayEdit={mayEdit}
        />
      ),
    },
    {
      id: 'quiet',
      title: t('web.reminders_quiet_title'),
      hint: t('web.reminders_quiet_hint'),
      main: { key: 'reminder_quiet_hours', label: t('web.reminders_flag_quiet') },
      flags: ['reminder_quiet_hours'],
      keys: ['reminders.quiet_hours_start', 'reminders.quiet_hours_end'],
      templates: [],
      summary: (
        // Read right to left like the page: the start on the right, the end after the arrow.
        <span className="rem-window">
          <bdi dir="ltr">{persianDigits(time('reminders.quiet_hours_start'))}</bdi> ←{' '}
          <bdi dir="ltr">{persianDigits(time('reminders.quiet_hours_end'))}</bdi>
        </span>
      ),
      body: (
        <>
          <TimeRow
            setting={settingOf('reminders.quiet_hours_start')}
            label={t('web.reminders_quiet_start')}
            mayEdit={mayEdit}
          />
          <TimeRow
            setting={settingOf('reminders.quiet_hours_end')}
            label={t('web.reminders_quiet_end')}
            mayEdit={mayEdit}
          />
          <QuietWindowNote
            start={settingOf('reminders.quiet_hours_start')?.value}
            end={settingOf('reminders.quiet_hours_end')?.value}
          />
        </>
      ),
    },
  ];

  return (
    <>
      <PageHead
        title={t('web.reminders_title')}
        badge={<UnsavedCount count={dirty.size} />}
        actions={
          <>
            <ListFreshness
              query={{
                dataUpdatedAt: Math.min(settings.dataUpdatedAt, flags.dataUpdatedAt),
                isFetching: settings.isFetching || flags.isFetching,
                refetch: () => Promise.all([settings.refetch(), flags.refetch()]),
              }}
              hidden={denied}
            />
            {/* Demo parity: the page head's more-menu. Its one item is a plain re-read of the
                settings and flags; no switch, value or save moved into it. */}
            {!denied && (
              <PageMoreMenu
                items={[
                  {
                    key: 'reread',
                    label: t('web.nc_reread'),
                    icon: 'refresh' as const,
                    onSelect: () => {
                      void Promise.all([settings.refetch(), flags.refetch()]);
                    },
                  },
                ]}
              />
            )}
          </>
        }
      />

      <StateSwitch query={settings} denied={denied} isEmpty={false}>
        {ready && (
          <DirtyScope report={report}>
            <div className="bx-remgrid">
              {sections.map((section) => {
                const main = flagOf(section.main.key);
                const on = section.flags.filter((key) => flagOf(key)?.enabled === true).length;
                const invalid = section.keys.some(
                  (key) => settingOf(key)?.storedValueInvalid === true,
                );
                return (
                  <section
                    key={section.id}
                    className={main?.enabled === false ? 'card bx-rem off' : 'card bx-rem'}
                    aria-labelledby={`reminders-${section.id}-title`}
                    data-testid={`reminders-${section.id}`}
                  >
                    <div className="card-body">
                      <div className="bx-rem-h">
                        <div>
                          <h2 id={`reminders-${section.id}-title`}>
                            {section.title}
                            {unsavedIn([...section.keys, ...section.templates]) && (
                              <Badge tone="warn" dot>
                                {t('web.ob_unsaved_row')}
                              </Badge>
                            )}
                          </h2>
                          <p className="muted small">{summaries[section.id]}</p>
                        </div>
                        {/*
                         * The family's main switch sits in the header, opposite the title,
                         * as the demo draws it; its name is the switch's accessible label.
                         */}
                        <FlagRow
                          flag={main}
                          label={section.main.label}
                          mayEdit={mayEdit}
                          inHeader
                        />
                      </div>
                      <div className="bx-rem-s">
                        <span className="bx-big">{section.summary}</span>
                        {section.flags.length > 1 && (
                          <span className="muted small">
                            {fill(t('web.bx_rem_flags_on'), {
                              n: formatNumber(on),
                              m: formatNumber(section.flags.length),
                            })}
                          </span>
                        )}
                      </div>
                      {invalid && <Banner tone="danger">{t('web.stored_value_invalid')}</Banner>}
                      <div className="bx-acts">
                        <button
                          type="button"
                          className="btn sm"
                          aria-haspopup="dialog"
                          onClick={() => setSheet({ id: section.id, part: 'config' })}
                        >
                          <Icon name="sliders" />
                          {t('web.bx_rem_configure')}
                        </button>
                        {section.templates.length > 0 && (
                          <button
                            type="button"
                            className="btn sm ghost"
                            aria-haspopup="dialog"
                            onClick={() => setSheet({ id: section.id, part: 'texts' })}
                          >
                            <Icon name="content" />
                            {t('web.reminders_templates')}
                            {mayViewTemplates && (
                              <span className="num">
                                ({formatNumber(templatesOf(section.templates).length)})
                              </span>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </section>
                );
              })}
            </div>
            {/*
             * Each section's rows and its messages live in sheets that are hidden, never
             * unmounted: every row and template card keeps its own draft, and the page's
             * unsaved count is fed by them.
             */}
            {sections.map((section) => (
              <KeptSheet
                key={`config-${section.id}`}
                open={sheet?.id === section.id && sheet.part === 'config'}
                onClose={closeSheet}
                title={section.title}
                hint={section.hint}
              >
                {section.body}
              </KeptSheet>
            ))}
            {sections
              .filter((section) => section.templates.length > 0)
              .map((section) => (
                <KeptSheet
                  key={`texts-${section.id}`}
                  open={sheet?.id === section.id && sheet.part === 'texts'}
                  onClose={closeSheet}
                  title={`${section.title} — ${t('web.reminders_templates')}`}
                  wide
                >
                  <TemplateBlock
                    templates={templatesOf(section.templates)}
                    mayView={mayViewTemplates}
                    mayEdit={mayEditTemplates}
                  />
                </KeptSheet>
              ))}
          </DirtyScope>
        )}
      </StateSwitch>
    </>
  );
}

type ReminderSection = 'expiry' | 'usage' | 'digital' | 'wallet' | 'pending' | 'quiet';

/** One reminder family: its card on the page and what its sheets hold. */
interface ReminderSectionView {
  readonly id: ReminderSection;
  readonly title: string;
  readonly hint: string;
  /** The family's own switch, drawn on its card. */
  readonly main: { readonly key: string; readonly label: string };
  /** Every switch of the family, the main one first — for «n of m on». */
  readonly flags: readonly string[];
  readonly keys: readonly string[];
  readonly templates: readonly string[];
  /** The values in force, in words. */
  readonly summary: ReactNode;
  /** The sheet: the family's other switches and every value row with its own save. */
  readonly body: ReactNode;
}

/** Invalidates everything this screen reads, so the other screens agree with it too. */
function useRefresh(): () => Promise<void> {
  const client = useQueryClient();
  return async () => {
    await client.invalidateQueries({ queryKey: ['settings'] });
    await client.invalidateQueries({ queryKey: ['features'] });
  };
}

/**
 * One switch, with the Features page's own rule and dialog (WP-A2).
 *
 * The write carries the flag and the version it was drawn from and nothing else: no
 * confirmation key and no reason, which WP-A2 retired from every toggle, and never a
 * reason this screen made up — the audit row records who, when and what on its own.
 * Turning a switch OFF asks the same plain question the Features page asks, for exactly
 * the flags it asks it for (`FEATURE_PRESENTATION[key].disableEffect`), so the two screens
 * cannot disagree about which switch-offs deserve one. Turning one ON asks nothing.
 */
export function FlagRow({
  flag,
  label,
  hint,
  mayEdit,
  inHeader = false,
}: {
  flag: FeatureFlagResponse | undefined;
  label: string;
  hint?: string;
  mayEdit: boolean;
  /** Drawn in a card's header: the state pill and the switch, the name only as its label. */
  inHeader?: boolean;
}) {
  const refresh = useRefresh();
  const submission = useSubmissionKey();
  const [asking, setAsking] = useState(false);
  const switchSlot = useRef<HTMLSpanElement>(null);
  const toggle = useMutation({
    mutationFn: (command: {
      idempotencyKey: string;
      enabled: boolean;
      expectedVersion: number | null;
    }) => saveFeatureFlag({ key: flag?.key ?? '', ...command }),
    onSuccess: async () => {
      submission.settle();
      await refresh();
    },
    onError: (error: unknown) => {
      submission.settleOn(error);
      void refresh();
    },
  });
  const cancel = useCallback(() => setAsking(false), []);
  const returnFocus = useCallback(
    () => switchSlot.current?.querySelector<HTMLElement>('[role="switch"]') ?? null,
    [],
  );
  if (flag === undefined) return null;

  // The Features page's rule, including its conservative answer for a key it does not know.
  const presentation = featurePresentation(flag.key);
  const disableEffect =
    presentation === undefined ? 'web.feature_unknown_off_effect' : presentation.disableEffect;

  const send = (enabled: boolean) => {
    const command = { enabled, expectedVersion: flag.version };
    toggle.mutate({ ...command, idempotencyKey: submission.current(command) });
  };
  const onSwitch = (next: boolean) => {
    if (confirmDialogOpen()) return;
    if (!next && disableEffect !== null) {
      setAsking(true);
      return;
    }
    send(next);
  };

  return (
    <div className={inHeader ? 'rem-flag in-head' : 'rem-flag'}>
      <div className="rem-flag-main">
        {!inHeader && (
          <div className="rem-flag-text">
            <span className="strong">{label}</span>
            {hint !== undefined && <span className="muted small">{hint}</span>}
          </div>
        )}
        <Badge tone={flag.enabled ? 'ok' : 'neutral'} dot>
          {flag.enabled ? t('web.enabled') : t('web.disabled')}
        </Badge>
        <span ref={switchSlot} className="switch-slot">
          <Switch
            checked={flag.enabled}
            label={label}
            disabled={!mayEdit || toggle.isPending || asking}
            onChange={onSwitch}
          />
        </span>
      </div>
      {asking && disableEffect !== null && (
        <ConfirmDialog
          title={label}
          question={t('web.feature_confirm_disable')}
          detail={t(disableEffect)}
          confirmLabel={t('web.feature_confirm_disable_yes')}
          cancelLabel={t('web.feature_confirm_cancel')}
          onConfirm={() => {
            setAsking(false);
            send(false);
          }}
          onCancel={cancel}
          returnFocusTo={returnFocus}
        />
      )}
      {toggle.isError && <ErrorReport error={toggle.error} />}
    </div>
  );
}

/**
 * A row's draft, and the saved row it is a draft OF.
 *
 * The draft is compared with its BASIS — the value and version it was drawn from — never
 * with whatever the shared `['settings']` query holds now. That query refetches after any
 * write on this page (and a colleague's write reaches it too), and comparing a draft with
 * the live value made an untouched row dirty the moment its setting changed underneath it,
 * which held the leave guard over a page with nothing unsaved; and a save the server
 * normalised (`005` stored as `5`) stayed "unsaved" for ever, because the draft kept the
 * operator's spelling.
 *
 * So, `SettingRow`'s rule:
 *
 * - a successful save ADOPTS the returned row as the basis and its value as the draft;
 * - an untouched row FOLLOWS a newer live row — there is nothing typed to protect;
 * - a touched row keeps its draft and its basis, so a concurrent change comes back as a
 *   `VERSION_CONFLICT` instead of being overwritten unseen. After that conflict the
 *   refreshed row becomes the basis — the operator has now been told, and a retry is a
 *   deliberate write over the new row — while the draft they typed is left exactly as it
 *   is (Codex review #2 of PR #100).
 *
 * "Newer" is a higher version, so the stale cache between our own save and its refetch is
 * never mistaken for a change and the field does not flicker back to the old value.
 */
function useRowDraft(
  setting: ResolvedSettingResponse | undefined,
  project: (value: unknown) => string,
): {
  readonly draft: string;
  readonly setDraft: (next: string) => void;
  readonly unsaved: boolean;
  readonly discard: () => void;
  readonly expectedVersion: number | null;
  readonly adopt: (saved: ResolvedSettingResponse) => void;
  readonly followConflict: (error: unknown) => void;
} {
  const live = setting === undefined ? '' : project(setting.value);
  const liveVersion = setting?.version ?? null;
  const [basis, setBasis] = useState<{ value: string; version: number | null }>({
    value: live,
    version: liveVersion,
  });
  const [draft, setDraft] = useState(live);
  const [adopting, setAdopting] = useState(false);
  const unsaved = setting !== undefined && draft !== basis.value;
  const newer =
    setting !== undefined &&
    liveVersion !== null &&
    (basis.version === null || liveVersion > basis.version);

  useEffect(() => {
    if (!newer) return;
    if (!unsaved) {
      setBasis({ value: live, version: liveVersion });
      setDraft(live);
    } else if (adopting) {
      setBasis({ value: live, version: liveVersion });
      setAdopting(false);
    }
  }, [newer, unsaved, adopting, live, liveVersion]);

  return {
    draft,
    setDraft,
    unsaved,
    discard: () => setDraft(basis.value),
    expectedVersion: basis.version,
    adopt: (saved) => {
      const value = project(saved.value);
      setBasis({ value, version: saved.version });
      setDraft(value);
      setAdopting(false);
    },
    followConflict: (error: unknown) => {
      if (error instanceof ApiError && error.code === CONTROL_ERROR_CODES.VERSION_CONFLICT) {
        setAdopting(true);
      }
    },
  };
}

/**
 * The toasts a row's write ends with, named by the row. The inline banner under the row
 * stays the record; the toast is the acknowledgement an operator sees wherever they are.
 */
function useSaveToasts(label: string): {
  readonly saved: (changed: boolean) => void;
  readonly failed: (error: unknown) => void;
} {
  const notify = useToast();
  return {
    saved: (changed) =>
      notify({
        tone: changed ? 'ok' : 'info',
        message: `${t(changed ? 'web.ob_toast_saved' : 'web.ob_toast_unchanged')} — ${label}`,
      }),
    failed: (error) =>
      notify({ tone: 'danger', message: `${t('web.ob_toast_failed')} — ${label}`, error }),
  };
}

/**
 * One editable row: the label and its helper on the start side, the field, its inline
 * problem and its own Save on the end side. The outcome banners run across beneath.
 */
function RowShell({
  id,
  label,
  hint,
  problem,
  field,
  unsaved,
  onDiscard,
  mayEdit,
  canSave,
  saving,
  onSubmit,
  children,
}: {
  id: string;
  label: string;
  hint: string;
  /** Why the typed value cannot be saved, said under the field; null when it can. */
  problem: string | null;
  field: ReactNode;
  unsaved: boolean;
  onDiscard: () => void;
  mayEdit: boolean;
  canSave: boolean;
  saving: boolean;
  onSubmit: (event: FormEvent) => void;
  children?: ReactNode;
}) {
  return (
    <form className="set-row" onSubmit={onSubmit}>
      <div className="set-row-main">
        <div className="set-row-text">
          <label className="set-row-label" htmlFor={id}>
            {label}
          </label>
          <p className="muted small">{hint}</p>
        </div>
        <div className="set-row-control">
          {field}
          {problem !== null && (
            <span className="danger small" role="alert">
              {problem}
            </span>
          )}
          {mayEdit && (
            <div className="set-row-actions">
              {unsaved && (
                <>
                  <Badge tone="warn" dot>
                    {t('web.ob_unsaved_row')}
                  </Badge>
                  <button type="button" className="btn ghost sm" onClick={onDiscard}>
                    {t('web.discard')}
                  </button>
                </>
              )}
              <button
                type="submit"
                className={unsaved ? 'btn primary sm' : 'btn sm'}
                disabled={!canSave || saving}
              >
                {saving ? t('web.saving') : t('web.save')}
              </button>
            </div>
          )}
        </div>
      </div>
      {children}
    </form>
  );
}

/** The range a whole-number row accepts, in words. */
function rangeText(min: number, max: number): string {
  return `${t('web.settings_range_from')} ${formatNumber(min)} ${t('web.settings_range_to')} ${formatNumber(max)}`;
}

/**
 * One whole-number setting, as the quantity an operator thinks in.
 *
 * `toShown` and `toStored` are the presentation conversion and nothing else; the server's
 * schema and guard decide validity, and a refusal is shown in its own words.
 */
function NumberListRow({
  settingKey,
  setting,
  label,
  hint,
  invalid,
  mayEdit,
}: {
  settingKey: SettingKey;
  setting: ResolvedSettingResponse | undefined;
  label: string;
  hint: string;
  invalid: string;
  mayEdit: boolean;
}) {
  const { draft, setDraft, unsaved, discard, expectedVersion, adopt, followConflict } = useRowDraft(
    setting,
    (value) => (Array.isArray(value) ? value.join(', ') : ''),
  );
  const refresh = useRefresh();
  const submission = useSubmissionKey();
  const toasts = useSaveToasts(label);
  const save = useMutation({
    mutationFn: (command: {
      idempotencyKey: string;
      value: readonly number[];
      expectedVersion: number | null;
    }) => saveSetting({ key: settingKey, ...command }),
    onSuccess: async (result) => {
      submission.settle();
      adopt(result.setting);
      toasts.saved(result.changed);
      await refresh();
    },
    onError: (error: unknown) => {
      submission.settleOn(error);
      followConflict(error);
      toasts.failed(error);
      void refresh();
    },
  });
  useReportDirty(settingKey, unsaved);
  if (setting === undefined) return null;
  const text = latinDigits(draft).trim();
  const values =
    text === ''
      ? []
      : text
          .split(/[,\u060C]/u)
          .map((token) => (/^\d+$/u.test(token.trim()) ? Number(token) : NaN));
  const valid = settingDefinition(settingKey).schema.safeParse(values).success;
  const id = useId();
  return (
    <RowShell
      id={id}
      label={label}
      hint={hint}
      problem={valid ? null : invalid}
      unsaved={unsaved}
      onDiscard={discard}
      mayEdit={mayEdit}
      canSave={valid}
      saving={save.isPending}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        const command = { value: values, expectedVersion };
        save.mutate({ ...command, idempotencyKey: submission.current(command) });
      }}
      field={
        <input
          className="input"
          id={id}
          dir="ltr"
          value={draft}
          disabled={!mayEdit}
          aria-invalid={!valid}
          onChange={(event) => setDraft(event.target.value)}
        />
      }
    />
  );
}

function NumberRow({
  setting,
  label,
  hint,
  unit,
  min,
  max,
  toShown = (value: number) => value,
  toStored = (value: number) => value,
  mayEdit,
}: {
  setting: ResolvedSettingResponse | undefined;
  label: string;
  hint: string;
  unit: string;
  min: number;
  max: number;
  toShown?: (stored: number) => number;
  toStored?: (shown: number) => number;
  mayEdit: boolean;
}) {
  const { draft, setDraft, unsaved, discard, expectedVersion, adopt, followConflict } = useRowDraft(
    setting,
    (value) => (typeof value === 'number' ? String(toShown(value)) : ''),
  );
  const refresh = useRefresh();
  const submission = useSubmissionKey();
  const toasts = useSaveToasts(label);
  const save = useMutation({
    mutationFn: (command: {
      idempotencyKey: string;
      value: number;
      expectedVersion: number | null;
    }) => saveSetting({ key: setting?.key ?? '', ...command }),
    onSuccess: async (result) => {
      submission.settle();
      adopt(result.setting);
      toasts.saved(result.changed);
      await refresh();
    },
    onError: (error: unknown) => {
      submission.settleOn(error);
      followConflict(error);
      toasts.failed(error);
      void refresh();
    },
  });
  useReportDirty(setting?.key ?? '', unsaved);
  if (setting === undefined) return null;
  const id = `reminder-${setting.key}`;
  const parsed = Number(draft);
  const valid = draft.trim() !== '' && Number.isInteger(parsed) && parsed >= min && parsed <= max;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    const command = { value: toStored(parsed), expectedVersion };
    save.mutate({ ...command, idempotencyKey: submission.current(command) });
  };

  return (
    <RowShell
      id={id}
      label={label}
      hint={hint}
      // Said only once something was typed: an empty field is a prompt, not a mistake.
      problem={!valid && draft.trim() !== '' ? rangeText(min, max) : null}
      unsaved={unsaved}
      onDiscard={discard}
      mayEdit={mayEdit}
      canSave={valid}
      saving={save.isPending}
      onSubmit={onSubmit}
      field={
        <div className="input-group">
          <input
            id={id}
            className="input"
            dir="ltr"
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            value={draft}
            disabled={!mayEdit}
            aria-invalid={!valid && draft.trim() !== ''}
            onChange={(event) => setDraft(event.target.value)}
          />
          <span className="addon">{unit}</span>
        </div>
      }
    >
      {/* A stored value the registry no longer accepts (a bound was tightened): the
          default is in force, and saving a value repairs it. */}
      {setting.storedValueInvalid && <Banner tone="danger">{t('web.stored_value_invalid')}</Banner>}
      {save.isError && <ErrorReport error={save.error} />}
      {save.isSuccess && (
        <Banner tone={save.data.changed ? 'ok' : 'info'}>
          {save.data.changed ? t('web.saved') : t('web.unchanged')}
        </Banner>
      )}
    </RowShell>
  );
}

/**
 * One quiet-hours boundary, as a 24-hour time (HF-A9).
 *
 * The browser's time field hands back `HH:MM`, which is exactly what the registry stores, so
 * there is no conversion; a value the contract's own pattern refuses is not sent, and the
 * server's schema and guard decide the rest — a start equal to the end comes back as the
 * guard's Persian refusal, shown verbatim.
 */
function TimeRow({
  setting,
  label,
  mayEdit,
}: {
  setting: ResolvedSettingResponse | undefined;
  label: string;
  mayEdit: boolean;
}) {
  const { draft, setDraft, unsaved, discard, expectedVersion, adopt, followConflict } = useRowDraft(
    setting,
    (value) => (typeof value === 'string' ? value : ''),
  );
  const refresh = useRefresh();
  const submission = useSubmissionKey();
  const toasts = useSaveToasts(label);
  const save = useMutation({
    mutationFn: (command: {
      idempotencyKey: string;
      value: string;
      expectedVersion: number | null;
    }) => saveSetting({ key: setting?.key ?? '', ...command }),
    onSuccess: async (result) => {
      submission.settle();
      adopt(result.setting);
      toasts.saved(result.changed);
      await refresh();
    },
    onError: (error: unknown) => {
      submission.settleOn(error);
      followConflict(error);
      toasts.failed(error);
      void refresh();
    },
  });
  useReportDirty(setting?.key ?? '', unsaved);
  if (setting === undefined) return null;
  const id = `reminder-${setting.key}`;
  const valid = QUIET_HOURS_TIME_PATTERN.test(draft);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    const command = { value: draft, expectedVersion };
    save.mutate({ ...command, idempotencyKey: submission.current(command) });
  };

  return (
    <RowShell
      id={`${id}-h`}
      label={label}
      hint={t('web.reminders_quiet_time_hint')}
      problem={!valid && draft !== '' ? t('web.reminders_quiet_time_hint') : null}
      unsaved={unsaved}
      onDiscard={discard}
      mayEdit={mayEdit}
      canSave={valid}
      saving={save.isPending}
      onSubmit={onSubmit}
      field={
        <TimeField24 id={id} label={label} value={draft} disabled={!mayEdit} onChange={setDraft} />
      }
    >
      {setting.storedValueInvalid && <Banner tone="danger">{t('web.stored_value_invalid')}</Banner>}
      {save.isError && <ErrorReport error={save.error} />}
      {save.isSuccess && (
        <Banner tone={save.data.changed ? 'ok' : 'info'}>
          {save.data.changed ? t('web.saved') : t('web.unchanged')}
        </Banner>
      )}
    </RowShell>
  );
}

/**
 * What the saved window means, in words: overnight when the end is earlier than the start,
 * and inert when the two are the same (which the server refuses to store, so this appears
 * only for a value that reached the database some other way).
 */
function QuietWindowNote({ start, end }: { start: unknown; end: unknown }) {
  const from = typeof start === 'string' ? quietHoursMinuteOfDay(start) : null;
  const to = typeof end === 'string' ? quietHoursMinuteOfDay(end) : null;
  if (from === null || to === null) return null;
  if (from === to) {
    return (
      <div className="rem-note">
        <Banner tone="warn">{t('web.reminders_quiet_same')}</Banner>
      </div>
    );
  }
  if (from > to) {
    return (
      <div className="rem-note">
        <p className="muted small">{t('web.reminders_quiet_overnight')}</p>
      </div>
    );
  }
  return null;
}

/**
 * The wallet threshold, as an amount in the currency the installation sells in.
 *
 * The currency is not chosen here: a threshold in any other currency names no wallet the
 * product credits, so the field always saves in `sales.currency`. A stored value in another
 * currency — the sales currency changed after it was set — is said to be inert.
 */
function MoneyRow({
  setting,
  selling,
  mayEdit,
}: {
  setting: ResolvedSettingResponse | undefined;
  selling: SalesCurrencyCode;
  mayEdit: boolean;
}) {
  const stored = asMoney(setting?.value);
  const { draft, setDraft, unsaved, discard, expectedVersion, adopt, followConflict } = useRowDraft(
    setting,
    (value) => asMoney(value).amountMinor,
  );
  const refresh = useRefresh();
  const submission = useSubmissionKey();
  const label = t('web.reminders_wallet_threshold');
  const toasts = useSaveToasts(label);
  const save = useMutation({
    mutationFn: (command: {
      idempotencyKey: string;
      value: MoneyWire;
      expectedVersion: number | null;
    }) => saveSetting({ key: setting?.key ?? '', ...command }),
    onSuccess: async (result) => {
      submission.settle();
      adopt(result.setting);
      toasts.saved(result.changed);
      await refresh();
    },
    onError: (error: unknown) => {
      submission.settleOn(error);
      followConflict(error);
      toasts.failed(error);
      void refresh();
    },
  });
  useReportDirty(setting?.key ?? '', unsaved);
  if (setting === undefined) return null;
  const valid = /^\d{1,19}$/.test(draft.trim());
  const mismatch = stored.amountMinor !== '0' && stored.currency !== selling;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    const command = {
      value: { amountMinor: draft.trim().replace(/^0+(?=\d)/, ''), currency: selling },
      expectedVersion,
    };
    save.mutate({ ...command, idempotencyKey: submission.current(command) });
  };

  return (
    <RowShell
      id="reminder-wallet-threshold"
      label={label}
      hint={t('web.reminders_wallet_threshold_hint')}
      problem={!valid && draft.trim() !== '' ? t('web.reminders_wallet_threshold_invalid') : null}
      unsaved={unsaved}
      onDiscard={discard}
      mayEdit={mayEdit}
      canSave={valid}
      saving={save.isPending}
      onSubmit={onSubmit}
      field={
        <>
          <div className="input-group">
            <input
              id="reminder-wallet-threshold"
              className="input"
              dir="ltr"
              inputMode="numeric"
              value={draft}
              disabled={!mayEdit}
              aria-invalid={!valid && draft.trim() !== ''}
              onChange={(event) => setDraft(event.target.value)}
            />
            <span className="addon">{currencyLabel(selling)}</span>
          </div>
          {stored.amountMinor !== '0' && <p className="muted small">{formatMoneyText(stored)}</p>}
        </>
      }
    >
      {mismatch && <Banner tone="warn">{t('web.reminders_wallet_currency_mismatch')}</Banner>}
      {save.isError && <ErrorReport error={save.error} />}
      {save.isSuccess && (
        <Banner tone={save.data.changed ? 'ok' : 'info'}>
          {save.data.changed ? t('web.saved') : t('web.unchanged')}
        </Banner>
      )}
    </RowShell>
  );
}

/** A stored money value, or zero in Toman when the stored value is not one. */
function asMoney(value: unknown): MoneyWire {
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    if (typeof record['amountMinor'] === 'string' && typeof record['currency'] === 'string') {
      return { amountMinor: record['amountMinor'], currency: record['currency'] } as MoneyWire;
    }
  }
  return { amountMinor: '0', currency: 'IRT' };
}

/**
 * The messages a family sends, each editable in place with the texts screen's own card —
 * the same validation, preview, history and revert, so this is integration rather than a
 * second editor.
 */
export function TemplateBlock({
  templates,
  mayView,
  mayEdit,
}: {
  templates: readonly TemplateViewResponse[];
  mayView: boolean;
  mayEdit: boolean;
}) {
  return (
    <Disclosure
      className="rem-templates"
      summary={
        <>
          {t('web.reminders_templates')}
          {mayView && (
            <span className="muted small">
              (<Num value={templates.length} />)
            </span>
          )}
        </>
      }
    >
      {!mayView ? (
        <p className="muted small">{t('web.reminders_templates_denied')}</p>
      ) : (
        <>
          <p className="muted small">{t('web.reminders_templates_hint')}</p>
          {templates.map((template) => (
            <TemplateCard key={template.key} template={template} mayEdit={mayEdit} />
          ))}
        </>
      )}
    </Disclosure>
  );
}
