import { z } from 'zod';
import { SUPPORT_OPS_SETTING_KEYS } from './support-ops.js';
import {
  FUTURE_COST_RULES_SETTING,
  futureCostRulesSchema,
  GATEWAY_COST_RATES_SETTING,
  gatewayCostRatesSchema,
} from './costs.js';
import {
  DIGITAL_MANUAL_DELIVERY_HOURS_DEFAULT,
  DIGITAL_MANUAL_DELIVERY_HOURS_MAX,
  DIGITAL_MANUAL_DELIVERY_HOURS_SETTING,
  DIGITAL_RESERVATION_MINUTES_DEFAULT,
  DIGITAL_RESERVATION_MINUTES_MAX,
  DIGITAL_RESERVATION_MINUTES_SETTING,
  DIGITAL_STORE_ACCESS_MODES,
  DIGITAL_STORE_ACCESS_MODE_SETTING,
  VIRTUAL_SERVICES_FLAG,
} from './virtual-services.js';
import { OPERATIONAL_SEVERITIES } from './ports.js';
import { PANEL_BALANCING_STRATEGIES } from './panels.js';
import { ORDER_EXPIRY_MINUTES_MAX, ORDER_EXPIRY_MINUTES_MIN } from './commerce.js';
import {
  LINK_ROTATION_COOLDOWN_HOURS_MAX,
  LINK_ROTATION_COOLDOWN_HOURS_MIN,
  USAGE_SYNC_MINUTES_MAX,
  USAGE_SYNC_MINUTES_MIN,
} from './provisioning.js';
import { digitalReminderDaysSchema } from './digital-subscriptions.js';
import { CUSTOMER_NOTICES_PAUSE_SETTING_KEY } from './customer-notifications.js';
import {
  RESELLER_BOT_GRACE_DAYS_DEFAULT,
  RESELLER_BOT_GRACE_DAYS_MAX,
  RESELLER_BOT_GRACE_DAYS_SETTING_KEY,
  RESELLER_BOT_MONTHLY_FEE_SETTING_KEY,
} from './reseller-hosted-bot-keys.js';
import {
  EXPIRY_EARLY_REMINDER_DAYS_MIN,
  EXPIRY_REMINDER_DAYS_MAX,
  EXPIRY_REMINDER_DAYS_MIN,
  USAGE_REMINDER_PERCENT_MAX,
  USAGE_REMINDER_PERCENT_MIN,
} from './service-reminders.js';
import {
  PENDING_PAYMENT_REMINDER_MINUTES_MAX,
  PENDING_PAYMENT_REMINDER_MINUTES_MIN,
  REMINDER_BURST_ALARM_PER_HOUR_DEFAULT,
  REMINDER_BURST_ALARM_PER_HOUR_MAX,
  REMINDER_RATE_PER_MINUTE_DEFAULT,
  REMINDER_RATE_PER_MINUTE_MAX,
  REMINDER_RATE_PER_MINUTE_MIN,
  REMINDER_RATE_SETTING_KEYS,
  quietHoursTimeSchema,
} from './customer-reminders.js';
import { moneySchema, salesCurrencyCodeSchema } from './money.js';
import { TELEGRAM_STARS_PRE_CHECKOUT_MARGIN_MS } from './telegram-stars.js';
import {
  MINIAPP_INIT_DATA_MAX_AGE_SECONDS_MAX,
  MINIAPP_INIT_DATA_MAX_AGE_SECONDS_MIN,
  MINIAPP_SESSION_TTL_MINUTES_MAX,
  MINIAPP_SESSION_TTL_MINUTES_MIN,
} from './miniapp.js';
import {
  BACKUP_ARCHIVE_KEEP_COUNT_DEFAULT,
  BACKUP_ARCHIVE_KEEP_COUNT_MAX,
  BACKUP_ARCHIVE_KEEP_COUNT_MIN,
  BACKUP_ARCHIVE_KEEP_DAYS_DEFAULT,
  BACKUP_ARCHIVE_KEEP_DAYS_MAX,
  BACKUP_ARCHIVE_KEEP_DAYS_MIN,
  BACKUP_ARCHIVE_KEEP_ON_HOST_DEFAULT,
  BACKUP_ARCHIVE_KEEP_ON_HOST_SETTING_KEY,
  BACKUP_ARCHIVE_RETENTION_SETTING_KEYS,
  BACKUP_DAILY_TIME_PATTERN,
  BACKUP_INTERVAL_MINUTES_MAX,
  BACKUP_INTERVAL_MINUTES_MIN,
  BACKUP_SCHEDULE_SETTING_KEYS,
  BACKUP_LOCAL_COPIES_DEFAULT,
  BACKUP_LOCAL_COPIES_MAX,
  BACKUP_LOCAL_COPIES_MIN,
  BACKUP_LOCAL_COPIES_SETTING_KEY,
  BACKUP_CPU_LIMIT_DEFAULT,
  BACKUP_CPU_LIMIT_MAX,
  BACKUP_CPU_LIMIT_MIN,
  BACKUP_CPU_LIMIT_SETTING_KEY,
  BACKUP_PART_SIZE_MIB_DEFAULT,
  BACKUP_PART_SIZE_MIB_MAX,
  BACKUP_PART_SIZE_MIB_MIN,
  BACKUP_PART_SIZE_SETTING_KEY,
} from './backup.js';
import {
  DATA_RETENTION_SETTING_KEYS,
  IDEMPOTENCY_INTERACTIVE_RETENTION_DAYS_DEFAULT,
  IDEMPOTENCY_INTERACTIVE_RETENTION_DAYS_MAX,
  IDEMPOTENCY_INTERACTIVE_RETENTION_DAYS_MIN,
  OUTBOX_PUBLISHED_RETENTION_DAYS_DEFAULT,
  OUTBOX_PUBLISHED_RETENTION_DAYS_MAX,
  OUTBOX_PUBLISHED_RETENTION_DAYS_MIN,
} from './data-retention.js';
import {
  CUSTOMER_NOTIFICATIONS_RETENTION_DAYS_DEFAULT,
  DATA_COMPACTION_DAYS_MAX,
  DATA_COMPACTION_DAYS_MIN,
  DATA_COMPACTION_MODES,
  DATA_COMPACTION_MODE_DEFAULT,
  DATA_COMPACTION_SETTING_KEYS,
  OPS_NOTIFICATIONS_RETENTION_DAYS_DEFAULT,
  RECEIPT_WINDOWS_RETENTION_DAYS_DEFAULT,
} from './data-compaction.js';
import { uuidV7Schema } from './ids.js';
import {
  AUTO_RENEW_LEAD_HOURS_DEFAULT,
  AUTO_RENEW_LEAD_HOURS_MAX,
  AUTO_RENEW_LEAD_HOURS_MIN,
} from './auto-renew.js';
import {
  AUTO_DELETE_DAYS_MAX,
  AUTO_DELETE_DAYS_MIN,
  AUTO_DELETE_MAX_PER_MINUTE_DEFAULT,
  AUTO_DELETE_MAX_PER_MINUTE_MAX,
  AUTO_DELETE_MAX_PER_MINUTE_MIN,
  AUTO_DELETE_WARN_HOURS_DEFAULT,
  AUTO_DELETE_WARN_HOURS_MAX,
  AUTO_DELETE_WARN_HOURS_MIN,
  SERVICE_AUTO_DELETE_SETTING_KEYS,
} from './auto-delete.js';
import {
  LATE_CREDIT_SETTING_KEYS,
  CARD_SWITCH_COOLDOWN_SECONDS_DEFAULT,
  CARD_SWITCH_COOLDOWN_SECONDS_MAX,
  CARD_SWITCH_DISTINCT_CARDS_DEFAULT,
  CARD_SWITCH_DISTINCT_CARDS_MAX,
  CARD_SWITCH_DISTINCT_CARDS_MIN,
  CARD_SWITCH_MAX_SWITCHES_DEFAULT,
  CARD_SWITCH_MAX_SWITCHES_MAX,
  CARD_SWITCH_SETTING_KEYS,
  LATE_CREDIT_WINDOW_HOURS_DEFAULT,
  LATE_CREDIT_WINDOW_HOURS_MAX,
  LATE_CREDIT_WINDOW_HOURS_MIN,
  LATE_CREDIT_WINDOW_SETTING_KEY,
  latePaymentPolicySchema,
} from './payment-gateways.js';
import { connectionFileCaptionTemplateIssues } from './templates.js';
import {
  TONPAYS_CALLS_PER_MINUTE_DEFAULT,
  TONPAYS_CALLS_PER_MINUTE_MAX,
  TONPAYS_CALLS_PER_MINUTE_MIN,
  TONPAYS_PACING_BURST_DEFAULT,
  TONPAYS_PACING_BURST_MAX,
  TONPAYS_PACING_BURST_MIN,
  TONPAYS_PACING_BURST_SETTING_KEY,
  TONPAYS_PACING_SETTING_KEYS,
  TONPAYS_TELEGRAM_CALLS_PER_MINUTE_DEFAULT,
} from './tonpays.js';
import {
  REFERRAL_COMMISSION_PERCENT_MAX,
  REFERRAL_COMMISSION_PERCENT_MIN,
  RESELLER_MINIMUM_REMINDER_DAYS_DEFAULT,
  RESELLER_MINIMUM_REMINDER_DAYS_MAX,
  RESELLER_MINIMUM_REMINDER_DAYS_MIN,
  TRIAL_LIMIT_MAX,
  TRIAL_LIMIT_MIN,
  referralCommissionScopeSchema,
} from './promotions.js';
import {
  PAYMENT_AMOUNT_MAX_MINOR,
  PAYMENT_WINDOW_MINUTES_MAX,
  PAYMENT_WINDOW_MINUTES_MIN,
  TOPUP_PRESETS_MAX,
} from './payment.js';
import { referralSignupGiftShareSchema } from './customer-ux.js';
import {
  START_CAPTCHA_COOLDOWN_SECONDS_MAX,
  START_CAPTCHA_KINDS,
  START_CAPTCHA_COOLDOWN_SECONDS_MIN,
  START_CAPTCHA_EXPIRY_SECONDS_MAX,
  START_CAPTCHA_EXPIRY_SECONDS_MIN,
  START_CAPTCHA_MAX_ATTEMPTS_MAX,
  START_CAPTCHA_MAX_ATTEMPTS_MIN,
  referralDailyCapSchema,
  referralGiftUnlockModeSchema,
} from './anti-abuse.js';
import { qrTemplateSettingSchema } from './delivery-qr.js';
import { DEFAULT_MAIN_MENU_LAYOUT, mainMenuLayoutSchema } from './bot-commands.js';
import { serviceCardLayoutSchema } from './service-card-layout.js';
import {
  BUTTON_EMOJI_APPEARANCE_SETTING_KEY,
  buttonEmojiAppearanceSchema,
  DEFAULT_BUTTON_EMOJI_APPEARANCE,
  categoryColorsSchema,
  categoryIconsSchema,
  inlineButtonIconsSchema,
  inlineButtonStylesSchema,
  PAYMENT_BUTTON_LAYOUT_SETTING,
  paymentButtonLayoutsSchema,
} from './inline-buttons.js';
import { paymentMethodAppearancesSchema } from './payment-method-appearance.js';
import { CUSTOM_EMOJI_LIBRARY_SETTING_KEY, customEmojiLibrarySchema } from './appearance.js';
import {
  FX_FRESH_TTL_SECONDS_DEFAULT,
  FX_FRESH_TTL_SECONDS_MAX,
  FX_FRESH_TTL_SECONDS_MIN,
  FX_MAX_STALE_SECONDS_DEFAULT,
  FX_MAX_STALE_SECONDS_MAX,
  FX_MAX_STALE_SECONDS_MIN,
  FX_MIN_AGREEING_SOURCES_DEFAULT,
  FX_SANITY_BAND_BPS_DEFAULT,
  FX_SANITY_BAND_BPS_MAX,
  FX_SANITY_BAND_BPS_MIN,
  FX_MIN_AGREEING_SOURCES_MAX,
  FX_MIN_AGREEING_SOURCES_MIN,
  fxFallbackSourceSchema,
  fxSourceSchema,
  starsPerUsdtSchema,
  starsPricingModeSchema,
} from './fx.js';

/**
 * The settings registry.
 *
 * Tenant-scoped operational configuration an administrator may change while the
 * process runs. Every key is declared here; a key that is not declared does not
 * exist, is not readable, is not writable and is not storable. There is no
 * `Map<string, unknown>` anywhere in this design, on purpose.
 *
 * Four legacy defects shape the fields below, and each is a documented
 * observation rather than a guess:
 *
 *   - **Settings are write-only.** Seven of twelve nested settings screens never
 *     print the value they are about to replace (BC-SB-003): "an admin cannot
 *     read the current configuration without overwriting it… it converts a read
 *     into a write". The forced-join channel list is worse — the only screen
 *     that lists the channels is the DELETE flow (GSR-006).
 *   - **A prompt swallows the next message, whatever it is** (CBR-012). That is
 *     the mechanism behind INCIDENT-FIN-001, where a typed menu label became the
 *     value and overwrote a production tutorial text that had never been read.
 *   - **`0` means whatever the screen decides.** Two settings in the entire
 *     product document their zero semantics; elsewhere `0` means unlimited, or
 *     disabled, or "this condition does not apply", or is simply unknown
 *     (`UNK-GS-004`, `UNK-GTL-006`).
 *   - **A success message does not mean a write happened** (SOURCE_BUG-002).
 *
 * See docs/adr/0017-settings-registry.md.
 */

/**
 * What zero, empty or absent means for a key.
 *
 * Mandatory. The two legacy settings whose zero semantics are documented are the
 * only two an operator can reason about; making this optional would reproduce
 * the defect for every author who forgot to think about it.
 */
export const ZERO_MEANINGS = [
  /** Zero or empty switches the behaviour off. */
  'DISABLES',
  /** Zero means no ceiling. */
  'UNLIMITED',
  /**
   * Zero, empty or absent is an ordinary permitted value. What it DOES is in
   * the key's own description — this says only that it is not a sentinel that
   * switches the feature off or removes a limit.
   */
  'LITERAL',
  /** Zero or empty cannot occur: the schema forbids it. */
  'NOT_APPLICABLE',
] as const;
export type ZeroMeaning = (typeof ZERO_MEANINGS)[number];

/**
 * Whether a change takes effect immediately.
 *
 * Declared only where it is genuinely true. A `RESTART_REQUIRED` marker on a
 * value that actually applies at once teaches operators to ignore the marker.
 */
export const SETTING_MUTABILITIES = ['RUNTIME', 'RESTART_REQUIRED'] as const;
export type SettingMutability = (typeof SETTING_MUTABILITIES)[number];

/**
 * How freely a value may be shown.
 *
 * There is deliberately no `SECRET`. A credential belongs in a table that is
 * envelope-encrypted, never returned by an API and never logged — the mechanism
 * `bot_instances.token_ciphertext` already uses. `SENSITIVE` marks a value that
 * is not a credential but should not be broadcast, such as an operations chat
 * id; it is still fully readable through the settings surface, because a
 * setting nobody can read is the defect this registry exists to prevent.
 */
export const SETTING_CLASSIFICATIONS = ['PUBLIC', 'SENSITIVE'] as const;
export type SettingClassification = (typeof SETTING_CLASSIFICATIONS)[number];

/**
 * Whether anything in THIS release reads the value.
 *
 * `ACTIVE` means a consumer exists and a change to the value changes what the
 * installation does. `PLANNED` means the key is stored, versioned, validated
 * and audited like any other, and nothing reads it yet.
 *
 * Declared rather than inferred, and required rather than optional, because
 * the alternative is the legacy failure in its purest form: a settings screen
 * that accepts a value, answers "saved", and changes nothing an operator can
 * observe (SOURCE_BUG-002). A surface can only warn about that if the registry
 * says so, and a surface that decides for itself which keys are inert holds a
 * second copy of this knowledge that goes stale on the release a consumer
 * lands.
 *
 * A key moves from PLANNED to ACTIVE in the commit that introduces its
 * consumer. That is a one-word contract change and it is meant to be one, so
 * that shipping the consumer and telling operators about it cannot come apart.
 */
export const SETTING_CONSUMERS = ['ACTIVE', 'PLANNED'] as const;
export type SettingConsumer = (typeof SETTING_CONSUMERS)[number];

/**
 * What one stored value of a key belongs to.
 *
 * `TENANT` is every key this registry held before Track 3: one value per tenant, in
 * `setting_values`. `PANEL` is a key whose value differs panel by panel — one value per
 * (tenant, panel), in `panel_setting_values` — such as how one panel's connection files
 * are captioned. The registry, the schema, the default, the zero meaning and the
 * consumer are the same machinery for both; only WHERE a value lives, and so which
 * surface reads and writes it, differs.
 *
 * Deliberately two different stores and two different surfaces rather than one table
 * with a nullable panel id: a tenant key read with a panel id, or a panel key read
 * without one, is a question with no answer, and a nullable column would let both be
 * asked. The tenant settings surface refuses a `PANEL` key as unknown, and the panel
 * settings surface refuses a `TENANT` key the same way.
 */
export const SETTING_SCOPES = ['TENANT', 'PANEL'] as const;
export type SettingScope = (typeof SETTING_SCOPES)[number];

export interface SettingDefinition<TSchema extends z.ZodType = z.ZodType> {
  readonly key: string;
  readonly description: string;
  readonly schema: TSchema;
  readonly defaultValue: z.infer<TSchema>;
  /** What `0`, empty or absent means for THIS key. */
  readonly zeroMeaning: ZeroMeaning;
  readonly mutability: SettingMutability;
  readonly classification: SettingClassification;
  /**
   * The feature flag this setting parameterises, if any.
   *
   * Declared so a surface can show the flag and its configuration together. The
   * legacy pair `⚠️ اعلان کاهش موجودی` (the flag) and `⚠️ مبلغ هشدار موجودی`
   * (the threshold) sit on different screens one menu apart, and the finding
   * records the result: the flag is off, "so the setting is inert until the
   * capability is enabled. A rebuild should either grey the field out or say so
   * on the screen" (GSR-008).
   */
  readonly configures: string | null;
  /** Whether anything in this release reads the value. */
  readonly consumer: SettingConsumer;
  /**
   * Where a value of this key lives (`SETTING_SCOPES`). Absent means `TENANT`, which
   * every key declared before panel-scoped keys existed is — so a key that does not say
   * keeps the meaning it always had, and only a key that is genuinely per panel says so.
   * Read it through `settingScope`, never by inspecting the field.
   */
  readonly scope?: SettingScope;
}

/** PR-5: `reseller.trial_daily_quota` is 0–20 (the reseller panel's «سرویس تست» per day). */
export const RESELLER_TRIAL_DAILY_QUOTA_MAX = 20;

const telegramChatIdSchema = z
  .string()
  // Empty means "not configured". A group id is negative and long; a channel or
  // user id is positive. Both forms are accepted because the legacy destination
  // accepted both, and neither is validated further here: whether the bot can
  // actually post to it is a question only a test-send can answer.
  .regex(/^$|^-?\d{1,32}$/, 'A Telegram chat id is a signed integer, or empty when not configured.')
  .max(32);

/**
 * A public Telegram @handle.
 *
 * Telegram usernames are 5-32 characters, letters, digits and underscore, and
 * begin with a letter. Validated HERE rather than at the surface because the
 * registry is the only place that gets to say what a valid value is — a
 * surface-side check is a second opinion that the API would not enforce.
 *
 * Whether the account exists, and whether the bot can reach it, is a question
 * only a live call can answer. This rejects what is definitely wrong; it does
 * not claim the rest is definitely right.
 */
const telegramHandleSchema = z
  .string()
  .trim()
  .regex(
    /^@[A-Za-z][A-Za-z0-9_]{4,31}$/,
    'A Telegram handle is @ followed by 5 to 32 letters, digits or underscores, starting with a letter.',
  );

/**
 * A private channel's invite link, or a public one's `t.me` address (Package B).
 *
 * `https://t.me/` only: the join button opens it, and a link anywhere else would let the
 * setting send customers to a page that is not Telegram.
 */
const telegramJoinUrlSchema = z
  .string()
  .trim()
  .max(256)
  .regex(/^https:\/\/t\.me\/[A-Za-z0-9_+\-/]{1,200}$/, 'A join link is an https://t.me/ address.');

/**
 * One configured channel (Package B, `docs/package-b-channel-membership-audit.md` §2.1).
 *
 * - `handle`: the public `@username`. Optional since Package B — a private channel has none.
 * - `chatId`: the numeric id Telegram is asked about when present (`-100…` for a channel).
 * - `joinUrl`: what the join button opens — a private channel's invite link.
 * - `mandatory`: required membership, or merely offered. Not optional and not defaulted:
 *   a missing flag would have to be read as one of the two, and reading it as "required"
 *   gates every customer out of the bot while reading it as "optional" silently drops a
 *   gate the operator meant to set.
 *
 * Every value stored before Package B — a handle and a flag — is still valid.
 */
export const telegramChannelSchema = z
  .object({
    handle: telegramHandleSchema.optional(),
    chatId: z
      .string()
      .trim()
      .regex(/^-?\d{5,20}$/, 'A channel id is a signed integer.')
      .optional(),
    joinUrl: telegramJoinUrlSchema.optional(),
    mandatory: z.boolean(),
  })
  .refine((channel) => channel.handle !== undefined || channel.chatId !== undefined, {
    message: 'A channel needs a handle or an id: there is nothing to ask Telegram about.',
  })
  .refine(
    (channel) =>
      !channel.mandatory || channel.handle !== undefined || channel.joinUrl !== undefined,
    {
      message:
        'A required channel needs a handle or a join link: a customer cannot join what they cannot open.',
    },
  );

export type TelegramChannel = z.infer<typeof telegramChannelSchema>;

/** The identity `getChatMember` is asked about: the id when there is one, else the handle. */
export function telegramChannelIdentity(channel: TelegramChannel): string {
  return channel.chatId ?? (channel.handle as string);
}

/** Where a customer joins it: the configured link, else the public handle's address. */
export function telegramChannelJoinUrl(channel: TelegramChannel): string | null {
  if (channel.joinUrl !== undefined) return channel.joinUrl;
  return channel.handle === undefined ? null : `https://t.me/${channel.handle.slice(1)}`;
}

/** No duplicates: the same destination twice is a mistake, never an intent. */
function unique<T>(of: (item: T) => string) {
  return (items: readonly T[]): boolean => new Set(items.map(of)).size === items.length;
}

/**
 * Track 3 §2: how one panel captions the connection files it hands a customer.
 *
 * - `PANEL_DEFAULT`: the panel's own ready-made caption per file (`bot.service.file_caption`,
 *   with the username line when the panel gave none) — the behaviour before Track 3.
 * - `CUSTOM`: the panel's template (`panel.connection_files.caption_template`), or the
 *   catalogue's `bot.service.connection_files_caption` when it stores none.
 * - `NONE`: no caption on any file.
 */
export const CONNECTION_FILE_CAPTION_MODES = ['PANEL_DEFAULT', 'CUSTOM', 'NONE'] as const;
export type ConnectionFileCaptionMode = (typeof CONNECTION_FILE_CAPTION_MODES)[number];

/**
 * NEXA v095 PR-4 B: which numbers a phone verification accepts. `ALL` (the default, so an
 * existing installation changes nothing) accepts any number Telegram reports for the
 * customer's own account; `IRAN_ONLY` accepts only +98 numbers. Applied to every
 * verification — the bot-wide gate, a payment route's verified-phone rule and the mini app —
 * and never to a number already verified.
 */
export const PHONE_ALLOWED_NUMBERS = ['ALL', 'IRAN_ONLY'] as const;
export type PhoneAllowedNumbers = (typeof PHONE_ALLOWED_NUMBERS)[number];
export const PHONE_ALLOWED_NUMBERS_SETTING_KEY = 'phone_verification.allowed_numbers' as const;

/** Track 3 §2: which of a delivery's files carry the caption. */
export const CONNECTION_FILE_CAPTION_PLACEMENTS = ['LAST_FILE', 'EVERY_FILE'] as const;
export type ConnectionFileCaptionPlacement = (typeof CONNECTION_FILE_CAPTION_PLACEMENTS)[number];

/**
 * R12 F2: one IPv4 or IPv6 address, or a CIDR, in the owner's outbound allow-list. Loose by
 * design for IPv6 — the URL policy parses each entry properly and an entry it cannot parse
 * opens nothing — but strict enough that a typo is refused at the form, not ignored later.
 */
function isOutboundTargetEntry(entry: string): boolean {
  const [address = '', prefix, extra] = entry.split('/');
  if (extra !== undefined) return false;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (v4 !== null) {
    if (v4.slice(1).some((octet) => Number(octet) > 255)) return false;
    return prefix === undefined || (/^\d{1,2}$/.test(prefix) && Number(prefix) <= 32);
  }
  if (address.includes(':') && /^[0-9A-Fa-f:]{2,39}$/.test(address)) {
    return prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= 128);
  }
  return false;
}

/**
 * NEXA v096 PR-1 — the import's demotion cap (`docs/legacy-migration/nxpkg-importer.md`
 * §Demotions at apply). Between an approved dry run and its apply a live panel can expire or
 * delete accounts on its own; an approved adoptable service that the apply's fresh read finds
 * gone (`PROVIDER_MISSING`) or unresolved (`INVENTORY_INCOMPLETE`) is DEMOTED and the import
 * continues. Above this many demotions the panel or the read is probably broken, not just
 * moving, and the apply refuses `DRY_RUN_MISMATCH` before any write. The cap is the larger of
 * `MIN_SERVICES` and `BASIS_POINTS` / 10 000 of the approved adoptable services, rounded down.
 */
export const LEGACY_IMPORT_DEMOTION_CAP_SETTING_KEYS = {
  minServices: 'legacy_import.apply_demotion_cap_min_services',
  basisPoints: 'legacy_import.apply_demotion_cap_basis_points',
} as const;
export const LEGACY_IMPORT_DEMOTION_CAP_MIN_SERVICES_DEFAULT = 50;
export const LEGACY_IMPORT_DEMOTION_CAP_MIN_SERVICES_MAX = 1_000_000;
/** 50 basis points = 0.5 %. */
export const LEGACY_IMPORT_DEMOTION_CAP_BASIS_POINTS_DEFAULT = 50;
export const LEGACY_IMPORT_DEMOTION_CAP_BASIS_POINTS_MAX = 10_000;

/**
 * NEXA v096 PR-2 — how many adoptions an `.nxpkg` apply runs at once on one panel
 * (`docs/legacy-migration/nxpkg-importer.md` §Speed). Each adoption stays its own transaction
 * with its own locks and idempotency key; the cap only lets them overlap. The importer also
 * keeps one connection of its pool free (`DATABASE_POOL_MAX - 1` overall). 1 is the importer's
 * behaviour before v0.9.6.
 */
export const LEGACY_IMPORT_ADOPTION_CONCURRENCY_SETTING_KEY =
  'legacy_import.adoption_concurrency_per_panel';
export const LEGACY_IMPORT_ADOPTION_CONCURRENCY_DEFAULT = 4;
export const LEGACY_IMPORT_ADOPTION_CONCURRENCY_MAX = 16;

/** The setting key of the owner's outbound private-target allow-list (R12 F2). */
export const OUTBOUND_PRIVATE_TARGETS_SETTING_KEY = 'security.outbound_private_targets';

/**
 * Phase 6A D0: when a read is large enough to alert the installation owner (`access.bulk_read`).
 * One admin call returning more than `perCall` rows, or one administrator reading more than
 * `perWindow` rows inside one fixed window of `windowMinutes` (half-open, counted per admin), is
 * announced in the owner's operations group. Read on the installation tenant only.
 */
export const BULK_READ_SETTING_KEYS = {
  perCall: 'security.bulk_read_rows',
  perWindow: 'security.bulk_read_window_rows',
  windowMinutes: 'security.bulk_read_window_minutes',
} as const;
export const BULK_READ_PER_CALL_DEFAULT = 500;
export const BULK_READ_PER_WINDOW_DEFAULT = 2_000;
export const BULK_READ_WINDOW_MINUTES_DEFAULT = 10;

export const TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY =
  'payment.tonpays_telegram.support_review_minutes';

/**
 * Settings whose edit is a security decision, not configuration: writing one also requires
 * `settings.destructive` (CRITICAL), which the owner role holds and an operator with only
 * `settings.edit` does not. A key here is one that widens what the installation will reach.
 */
export const SUPPORT_KNOWLEDGE_REVIEW_SIGNAL_SETTING_KEY =
  'support.knowledge.review_signal_threshold';
export const SUPPORT_KNOWLEDGE_STEPS_IMPORT_SETTING_KEY = 'support.knowledge.steps_import_enabled';
export const SUPPORT_AI_TROUBLESHOOTING_STATE_KEY = 'support.ai.troubleshooting_state';
export const SUPPORT_AI_TROUBLESHOOTING_USAGE_AGE_KEY =
  'support.ai.troubleshooting_usage_age_minutes';
export const SUPPORT_AI_SERVICE_DISPATCH_KEY = 'support.ai.service_dispatch_checks';
export const SUPPORT_AI_TROUBLESHOOTING_DISPATCH_KEY = 'support.ai.troubleshooting_dispatch_checks';
export const SUPPORT_AI_TROUBLESHOOTING_STATES = ['OFF', 'SHADOW', 'ON'] as const;
export type SupportAiTroubleshootingState = (typeof SUPPORT_AI_TROUBLESHOOTING_STATES)[number];

export const SUPPORT_AI_BUDGET_SETTING_KEYS = {
  required: 'support.ai.budget_required',
  day: 'support.ai.daily_budget_micros',
  month: 'support.ai.monthly_budget_micros',
  technicalDay: 'support.ai.technical_route_daily_budget_micros',
} as const;
export const SUPPORT_AI_TECHNICAL_ROUTE_KEY = 'support.ai.technical_route_enabled';

export const SUPPORT_AI_SCREENSHOT_TRANSFER_CONSENT_KEY = 'support.ai.screenshot_transfer_consent';

export const SUPPORT_AI_HANDOFF_QUALITY_KEY = 'support.ai.handoff_quality_enabled';

export const OWNER_ONLY_SETTING_KEYS: readonly string[] = [
  FUTURE_COST_RULES_SETTING,
  'support.ai.payment_selection_enabled',
  'support.ai.admin_chat_enabled',
  SUPPORT_OPS_SETTING_KEYS.adminAi,
  SUPPORT_OPS_SETTING_KEYS.adminAiShadow,
  SUPPORT_OPS_SETTING_KEYS.adminAiDaily,
  SUPPORT_OPS_SETTING_KEYS.adminAiMonthly,
  SUPPORT_OPS_SETTING_KEYS.followup,
  SUPPORT_AI_SERVICE_DISPATCH_KEY,
  SUPPORT_AI_TROUBLESHOOTING_DISPATCH_KEY,
  SUPPORT_AI_BUDGET_SETTING_KEYS.required,
  SUPPORT_AI_BUDGET_SETTING_KEYS.day,
  SUPPORT_AI_BUDGET_SETTING_KEYS.month,
  SUPPORT_AI_BUDGET_SETTING_KEYS.technicalDay,
  SUPPORT_AI_TECHNICAL_ROUTE_KEY,
  SUPPORT_AI_HANDOFF_QUALITY_KEY,
  SUPPORT_AI_SCREENSHOT_TRANSFER_CONSENT_KEY,
  TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY,
  SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
  SUPPORT_AI_TROUBLESHOOTING_USAGE_AGE_KEY,
  'support.ai.payment_dispatch_checks',
  'tickets.intent_routing',
  'tickets.auto_close_enabled',
  'tickets.auto_close_hours',
  'tickets.reopen_window_days',
  SUPPORT_KNOWLEDGE_STEPS_IMPORT_SETTING_KEY,
  SUPPORT_KNOWLEDGE_REVIEW_SIGNAL_SETTING_KEY,
  OUTBOUND_PRIVATE_TARGETS_SETTING_KEY,
  // NEXA v096 PR-1: how far an import may depart from the plan the owner approved.
  LEGACY_IMPORT_DEMOTION_CAP_SETTING_KEYS.minServices,
  LEGACY_IMPORT_DEMOTION_CAP_SETTING_KEYS.basisPoints,
  // NEXA v096 PR-2: how hard an import loads the database and the panel lock.
  LEGACY_IMPORT_ADOPTION_CONCURRENCY_SETTING_KEY,
  // Phase 6A D0: raising them silences the owner's bulk-read alert.
  BULK_READ_SETTING_KEYS.perCall,
  BULK_READ_SETTING_KEYS.perWindow,
  BULK_READ_SETTING_KEYS.windowMinutes,
  // Reseller-phase PR-6: what the installation charges resellers for a dedicated bot, and how
  // long a short wallet is carried before the bot stops — the owner's decision, money-bearing.
  RESELLER_BOT_MONTHLY_FEE_SETTING_KEY,
  RESELLER_BOT_GRACE_DAYS_SETTING_KEY,
];

/**
 * Phase 4 PR-4 (review of PR #371): settings whose TURNING ON widens what the support AI may send
 * to customers on its own, and so takes the permission that widening takes everywhere else — the
 * owner's decision, not an operator's with `settings.edit` alone. Enforced in the settings write
 * path, not only in a page: key → the extra permission charged when the value becomes `true`.
 */
export const SETTING_ENABLE_PERMISSIONS: Readonly<Record<string, string>> = {
  'support.ai.tickets_enabled': 'support_ai.auto_reply',
  'support.ai.followup_invite_enabled': 'support_ai.auto_reply',
  'support.knowledge.cache_enabled': 'support_knowledge.review',
  'support.ai.admin_chat_enabled': 'incidents.manage',
  [SUPPORT_OPS_SETTING_KEYS.adminAi]: 'support_ai.configure',
  [SUPPORT_OPS_SETTING_KEYS.adminAiShadow]: 'support_ai.configure',
  [SUPPORT_OPS_SETTING_KEYS.followup]: 'incidents.notify',
  'support.ai.ticket_payment_handoff_facts_enabled': 'support_ai.auto_reply',
  'support.ai.payment_selection_enabled': 'support_ai.auto_reply',
  'support.ai.payment_dispatch_checks': 'support_ai.auto_reply',
  [SUPPORT_AI_SERVICE_DISPATCH_KEY]: 'support_ai.auto_reply',
  [SUPPORT_AI_TROUBLESHOOTING_DISPATCH_KEY]: 'support_ai.auto_reply',
};

export const SETTINGS = [
  {
    key: FUTURE_COST_RULES_SETTING,
    description:
      'Opt-in cost estimates for new native VPN sales, time-only extensions, trials and traffic gifts without a stated cost. Rates are in toman per GiB.',
    schema: futureCostRulesSchema,
    defaultValue: { sales: false, time: false, trial: false, gift: false, rateToman: 0 },
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: GATEWAY_COST_RATES_SETTING,
    description:
      'Estimates a provider fee on the settled payment’s principal or payable amount, for providers with a configured rate. Recorded provider charges take precedence.',
    schema: gatewayCostRatesSchema,
    defaultValue: {},
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: DIGITAL_STORE_ACCESS_MODE_SETTING,
    description:
      'Restricts access to new digital purchases while the tenant’s digital shop flag permits sales.',
    schema: z.enum(DIGITAL_STORE_ACCESS_MODES),
    defaultValue: 'PUBLIC',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: VIRTUAL_SERVICES_FLAG.key,
    consumer: 'ACTIVE',
  },
  {
    key: 'reseller.show_discount_breakdown',
    description:
      'Show the list price and savings alongside the reseller price in customer-facing quotes and product lists.',
    schema: z.boolean(),
    defaultValue: true,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: DIGITAL_MANUAL_DELIVERY_HOURS_SETTING,
    description:
      'How many hours an operator has to hand over the part of a paid digital order that is delivered by hand.',
    schema: z.number().int().min(1).max(DIGITAL_MANUAL_DELIVERY_HOURS_MAX),
    defaultValue: DIGITAL_MANUAL_DELIVERY_HOURS_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: VIRTUAL_SERVICES_FLAG.key,
    consumer: 'ACTIVE',
  },
  {
    key: DIGITAL_RESERVATION_MINUTES_SETTING,
    description: 'How many minutes stock and a new Stars payment are held for a digital order.',
    schema: z
      .number()
      .int()
      .min(Math.floor(TELEGRAM_STARS_PRE_CHECKOUT_MARGIN_MS / 60_000) + 1)
      .max(DIGITAL_RESERVATION_MINUTES_MAX),
    defaultValue: DIGITAL_RESERVATION_MINUTES_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: VIRTUAL_SERVICES_FLAG.key,
    consumer: 'ACTIVE',
  },
  {
    key: 'ops.notifications.telegram_chat_id',
    description:
      'The Telegram chat that receives operational notifications. Empty means no destination is ' +
      'configured and nothing is sent. Since WP-A4 this is the ADVANCED manual fallback: a ' +
      'connected operations log group is used instead whenever there is one.',
    schema: telegramChatIdSchema,
    defaultValue: '',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    // Not a credential — knowing it grants nothing without the bot token — but
    // it identifies an internal operations channel and is not broadcast.
    classification: 'SENSITIVE',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  {
    key: 'ops.notifications.telegram_topic_id',
    description:
      'The forum topic within that chat. Absent posts to the group itself. The legacy log group ' +
      'required forum topics and no topic id was ever captured anywhere (UNK-GS-002), which is ' +
      'why this is explicit configuration with a test-send rather than an assumption.',
    schema: z.number().int().positive().nullable(),
    defaultValue: null,
    // Absent is permitted, is the default, and means something — "post to the
    // group itself". It is therefore LITERAL and not NOT_APPLICABLE, which
    // claims the schema forbids it. This was the one key in the registry whose
    // absence carried a behaviour and it declared that its absence could not
    // happen; the registries test now checks null as well as 0 and '', which is
    // why it stopped passing against the mis-declaration.
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'SENSITIVE',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  {
    key: 'ops.notifications.payments_topic_id',
    description:
      'The forum topic, within the same operations chat, that the financial log is posted to ' +
      '(WP18): confirmed payments and top-ups, rejections and gateway failures, late gateway ' +
      'approvals, completed and failed refunds. Absent posts them to the operations topic above.',
    schema: z.number().int().positive().nullable(),
    defaultValue: null,
    // Absent carries a behaviour — "use the operations topic" — exactly like the key above.
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'SENSITIVE',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  {
    key: 'ops.notifications.min_severity',
    description:
      'RETIRED (WP-A4). This used to suppress operational events below a severity before they ' +
      'reached the operations group. The Telegram ops stream now follows explicit event-to-topic ' +
      'routing (`OPS_LOG_TOPIC_ROUTES`), and every meaningful event is eligible for delivery, so ' +
      'nothing reads this value. It stays declared so a stored value keeps parsing, and it is not ' +
      'shown on the normal settings page.',
    schema: z.enum(OPERATIONAL_SEVERITIES),
    defaultValue: 'ERROR',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    // It configures nothing now; saying otherwise would draw it beside the feature.
    configures: null,
    // Nothing reads it. `PLANNED` is the registry's only word for "stored and unread".
    consumer: 'PLANNED',
  },
  {
    key: 'ops.notifications.max_attempts',
    description:
      'How many times one notification may be attempted before it is preserved as unsent. ' +
      'Bounded on purpose: a permanently wrong destination retried forever is a slow version of ' +
      'the legacy log group posting the same error sixty times in a day (BUG-LGR-028). An ' +
      'internal default (WP-A4: ten), not shown on the normal settings page; a preserved message ' +
      'is never deleted and is retried from the ops group panel once the problem is fixed.',
    schema: z.number().int().min(1).max(10),
    defaultValue: 10,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  {
    key: 'ops.notifications.max_per_minute',
    description:
      'The ceiling on outbound operational notifications per minute. No phase of the ' +
      'investigation found any rate-limit handling in the legacy system — no 429, no queue, no ' +
      'back-off — and no phase had code access, so that is NOT_EXPOSED rather than absent. It is ' +
      'built here regardless.',
    schema: z.number().int().min(1).max(60),
    defaultValue: 20,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  /*
   * Round 4 PR-D — the operations log group's log types (`OPS_LOG_TYPES`). Read at the point a
   * message is queued, so a change applies to the next message and never to one already waiting.
   */
  {
    key: 'ops.log.disabled_types',
    description:
      'The log types switched OFF in the operations log group (`OPS_LOG_TYPES`): a type listed ' +
      'here is not posted at all. Empty — the default — posts every type. A name this release ' +
      'does not know is kept and ignored, so a setting written by a later release still parses. ' +
      'Edited on the operations log group page, one switch per type under its topic.',
    schema: z.array(z.string().min(1).max(48)).max(64),
    defaultValue: [] as string[],
    // An empty list is the default and means "every type is posted".
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  {
    key: 'ops.log.type_topics',
    description:
      'The topic an administrator chose for a digital commerce log type, by type. A type that is ' +
      'absent goes to its own topic; a name this release does not know is kept and ignored. ' +
      'Edited on the operations log group page, beside the type’s switch.',
    schema: z
      .record(z.string().min(1).max(48), z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/u))
      .refine((value) => Object.keys(value).length <= 64),
    defaultValue: {} as Record<string, string>,
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  {
    key: 'ops.log.auto_topics',
    description:
      'Whether a topic the operations log group lacks is created without being asked for, after ' +
      'an upgrade or once one was deleted. Off, topics are created only from the group page.',
    schema: z.boolean(),
    defaultValue: true,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  {
    key: 'ops.log.storm_rollup_enabled',
    description:
      'Whether identical error reports are merged during a storm. Off — the default — every ' +
      'error is its own message, always. On, more than `ops.log.storm_threshold` identical ' +
      'errors inside `ops.log.storm_window_minutes` are replaced by one roll-up message per ' +
      'window («۳۷ خطای دیگر — ۲۹ کاربر»); the individual events stay in the notification centre.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  {
    key: 'ops.log.storm_threshold',
    description:
      'How many identical error messages one window posts individually before the storm ' +
      'roll-up takes over. Read only when `ops.log.storm_rollup_enabled` is on.',
    schema: z.number().int().min(2).max(500),
    defaultValue: 20,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  {
    key: 'ops.log.storm_window_minutes',
    description:
      'The length, in minutes, of the window the storm roll-up counts identical errors in, and ' +
      'of the interval between two roll-up messages. Read only when ' +
      '`ops.log.storm_rollup_enabled` is on.',
    schema: z.number().int().min(1).max(60),
    defaultValue: 5,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  {
    key: 'ops.log.nightly_report_time',
    description:
      'The Tehran wall-clock time (HH:MM) the nightly reports are posted to the reports topic. ' +
      'They always report the PREVIOUS, completed Tehran day, half-open [00:00, next 00:00): ' +
      'at 00:05 on the 21st the report is the 20th, so a report never describes a day that ' +
      'has not ended. Default 00:05.',
    schema: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time of day written HH:MM.'),
    defaultValue: '00:05',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  /*
   * R12 F2 item 4: the owner's allow-list of private outbound targets. The panel, gateway
   * and custom-bridge URL policy refuses Docker's own networks by default — the edge network
   * (NEXA_EDGE_SUBNET, whose gateway is this host) and Docker's default bridge
   * 172.17.0.0/16 — because a panel URL pointed there reaches the host's own services. An
   * owner whose panel genuinely runs on this host behind one of those addresses lists that
   * address (or a CIDR) here. The installation's DATA network and its database and Redis
   * hosts are refused whatever this says. Read on the installation tenant by every role,
   * within a minute of a change. Writing it requires settings.destructive as well.
   */
  {
    key: OUTBOUND_PRIVATE_TARGETS_SETTING_KEY,
    description:
      'Comma-separated IPv4/IPv6 addresses or CIDRs that panels, payment gateways and custom ' +
      'bridges may call although they are inside the Docker networks this installation ' +
      'refuses by default (its edge network and the default bridge 172.17.0.0/16, both of ' +
      'which reach the host itself). Empty — the default — allows none. The data network, ' +
      'the database and Redis are never reachable, whatever this lists.',
    schema: z
      .string()
      .trim()
      .max(2000)
      .refine(
        (value) =>
          value === '' ||
          value
            .split(',')
            .map((entry) => entry.trim())
            .every((entry) => entry !== '' && isOutboundTargetEntry(entry)),
        'A comma-separated list of IP addresses or CIDRs, for example 172.17.0.1 or 172.29.0.0/24.',
      ),
    defaultValue: '',
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'SENSITIVE',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: BULK_READ_SETTING_KEYS.perCall,
    description:
      'Phase 6A D0: one Web Admin list, search or export that returns more than this many rows ' +
      'is announced to the installation owner (`access.bulk_read`). 0 switches the per-call ' +
      'alert off.',
    schema: z.number().int().min(0).max(1_000_000),
    defaultValue: BULK_READ_PER_CALL_DEFAULT,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: BULK_READ_SETTING_KEYS.perWindow,
    description:
      'Phase 6A D0: one administrator reading more than this many rows through the Web Admin ' +
      'within one window of `security.bulk_read_window_minutes` is announced to the ' +
      'installation owner once per window. 0 switches the window alert off.',
    schema: z.number().int().min(0).max(10_000_000),
    defaultValue: BULK_READ_PER_WINDOW_DEFAULT,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: BULK_READ_SETTING_KEYS.windowMinutes,
    description:
      'Phase 6A D0: the length, in minutes, of the fixed window `security.bulk_read_window_rows` ' +
      'counts an administrator’s reads in.',
    schema: z.number().int().min(1).max(1_440),
    defaultValue: BULK_READ_WINDOW_MINUTES_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'ops.log.admin_base_url',
    description:
      'The https address of the Web Admin, which the inline buttons of the operations log ' +
      'messages open (user, payment, service, panel). Empty — the default — uses the first ' +
      'address in WEB_ADMIN_ORIGINS; with neither, or with an address that is not https, the ' +
      'messages carry no buttons rather than a link Telegram would refuse.',
    schema: z.union([z.literal(''), z.url({ protocol: /^https$/ })]),
    defaultValue: '',
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'SENSITIVE',
    configures: 'ops_notifications',
    consumer: 'ACTIVE',
  },
  /*
   * The automatic backup schedule (spec §13.2). Read on the INSTALLATION tenant by the
   * worker's backup scheduler on every tick, so a change applies within one tick and
   * needs no restart. Null — the default — means the installation's environment value
   * (`BACKUP_SCHEDULE_ENABLED`, `BACKUP_INTERVAL_MS`), so an installation whose operator
   * never opens the backup page behaves exactly as it did before these keys existed.
   * Edited on the backup page («بکاپ و بازیابی»), not the generic settings page.
   */
  {
    key: BACKUP_SCHEDULE_SETTING_KEYS.enabled,
    description:
      'Whether the worker takes automatic backups. Null uses the installation environment ' +
      'value BACKUP_SCHEDULE_ENABLED. Read on the installation tenant on every scheduler tick.',
    schema: z.boolean().nullable(),
    defaultValue: null,
    // Null carries a behaviour — "use the environment default" — so it is LITERAL, exactly
    // like the ops topic ids above; `false` is an ordinary value meaning off.
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: BACKUP_SCHEDULE_SETTING_KEYS.intervalMinutes,
    description:
      'Minutes after the last VERIFIED backup until the next automatic one is due, between ' +
      `${String(BACKUP_INTERVAL_MINUTES_MIN)} minutes and 30 days. Null uses the installation ` +
      'environment value BACKUP_INTERVAL_MS. Measured from the last successful run, never from ' +
      'process start, so restarts do not multiply backups.',
    schema: z
      .number()
      .int()
      .min(BACKUP_INTERVAL_MINUTES_MIN)
      .max(BACKUP_INTERVAL_MINUTES_MAX)
      .nullable(),
    defaultValue: null,
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: BACKUP_SCHEDULE_SETTING_KEYS.dailyTime,
    description:
      'A time of day, HH:MM in Asia/Tehran, for a once-a-day automatic backup: the backup is ' +
      'due once the day reaches that time and no verified backup has been taken since. Null ' +
      'uses the installation environment value BACKUP_DAILY_TIME, and when that is empty too, ' +
      'the interval.',
    schema: z.string().regex(BACKUP_DAILY_TIME_PATTERN).nullable(),
    defaultValue: null,
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  /*
   * How many backup archive FILES stay on the host (E5). Read on the installation tenant
   * by the worker's backup housekeeping on every pass. An archive is pruned only when it
   * fails BOTH keys; the newest verified archive, a running run, an unknown delivery and
   * an archive an in-progress recovery names are never pruned whatever these say.
   */
  {
    key: BACKUP_ARCHIVE_RETENTION_SETTING_KEYS.keepCount,
    description:
      'How many of the newest VERIFIED backup archives are always kept on the server, ' +
      `between ${String(BACKUP_ARCHIVE_KEEP_COUNT_MIN)} and ${String(BACKUP_ARCHIVE_KEEP_COUNT_MAX)}. ` +
      'An archive is removed only when it is outside this count AND older than ' +
      'backup.archive_keep_days. The newest verified archive is never removed.',
    schema: z.number().int().min(BACKUP_ARCHIVE_KEEP_COUNT_MIN).max(BACKUP_ARCHIVE_KEEP_COUNT_MAX),
    defaultValue: BACKUP_ARCHIVE_KEEP_COUNT_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: BACKUP_ARCHIVE_RETENTION_SETTING_KEYS.keepDays,
    description:
      'How many days every backup archive is kept on the server after its run finished, ' +
      `between ${String(BACKUP_ARCHIVE_KEEP_DAYS_MIN)} and ${String(BACKUP_ARCHIVE_KEEP_DAYS_MAX)}. ` +
      'An archive is removed only when it is older than this AND outside ' +
      'backup.archive_keep_count.',
    schema: z.number().int().min(BACKUP_ARCHIVE_KEEP_DAYS_MIN).max(BACKUP_ARCHIVE_KEEP_DAYS_MAX),
    defaultValue: BACKUP_ARCHIVE_KEEP_DAYS_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  /**
   * Owner, 2026-11-11: «بدون نگهداری». Off, the host keeps no archive once Telegram holds it in
   * full; on (the default), the two keys above apply as before. See the constant's comment.
   */
  {
    key: BACKUP_ARCHIVE_KEEP_ON_HOST_SETTING_KEY,
    description:
      'Whether a backup archive stays on the server after it reached the Telegram backup ' +
      'destination. On (the default): the archive retention keys apply as before. Off: a ' +
      'verified backup whose delivery is confirmed (every part has a Telegram message id) is ' +
      'removed from the server at once, its working directory with it, and each removal is ' +
      'written to the operations log. A backup still running, unverified, or whose delivery ' +
      'failed, is partial or unknown, or that an unfinished recovery names, is never removed by ' +
      'this rule. Read on the installation tenant only.',
    schema: z.boolean(),
    defaultValue: BACKUP_ARCHIVE_KEEP_ON_HOST_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  /** Round 8 B5: the share of one core the backup's heavy tools may use together. */
  {
    key: BACKUP_CPU_LIMIT_SETTING_KEY,
    description:
      'The most CPU the backup may use while it compresses, encrypts and verifies, as a ' +
      `percentage of ONE core, between ${String(BACKUP_CPU_LIMIT_MIN)} and ` +
      `${String(BACKUP_CPU_LIMIT_MAX)}. The default 70 keeps a whole core of a 2-vCPU server ` +
      'free for the bot; a lower value makes the backup slower, not heavier. On a server ' +
      'installed with botctl the same share also caps the separate verification database ' +
      '(the backup-verify service), from the next botctl restart or update.',
    schema: z.number().int().min(BACKUP_CPU_LIMIT_MIN).max(BACKUP_CPU_LIMIT_MAX),
    defaultValue: BACKUP_CPU_LIMIT_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  /**
   * NEXA-BACKUP-DELIVERY: the size a backup archive is split at for Telegram, in MiB. Drawn
   * on «زمان‌بندی بکاپ خودکار» (`SETTINGS_MANAGED_ELSEWHERE`).
   */
  {
    key: BACKUP_PART_SIZE_SETTING_KEY,
    description:
      'The size, in MiB, a backup archive is split into for delivery to Telegram, between ' +
      `${String(BACKUP_PART_SIZE_MIB_MIN)} and ${String(BACKUP_PART_SIZE_MIB_MAX)}. ` +
      `${String(BACKUP_PART_SIZE_MIB_DEFAULT)} (the default) stays under Telegram's 50 MB bot ` +
      'limit with room to spare; a smaller part is a shorter upload and a cheaper resend on a ' +
      'slow or unreliable link. Applies from the next backup; one already split keeps its parts.',
    schema: z.number().int().min(BACKUP_PART_SIZE_MIB_MIN).max(BACKUP_PART_SIZE_MIB_MAX),
    defaultValue: BACKUP_PART_SIZE_MIB_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  /**
   * E4: how many DELIVERED local copies stay. A run's directory goes only once every part
   * has a recorded Telegram message id, and only outside the newest N such runs. Zero keeps
   * none: the Telegram parts are then the only copy.
   */
  {
    key: BACKUP_LOCAL_COPIES_SETTING_KEY,
    description:
      'How many backups that were delivered to Telegram in full (every part has a message id) ' +
      `also stay on the server, between ${String(BACKUP_LOCAL_COPIES_MIN)} and ` +
      `${String(BACKUP_LOCAL_COPIES_MAX)}. 0 keeps none. A backup whose delivery failed or is ` +
      'unknown is never removed by this rule.',
    schema: z.number().int().min(BACKUP_LOCAL_COPIES_MIN).max(BACKUP_LOCAL_COPIES_MAX),
    defaultValue: BACKUP_LOCAL_COPIES_DEFAULT,
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  /**
   * E3: how long a PUBLISHED outbox message is kept. Unpublished ones are kept whatever
   * their age (`data-retention.ts`).
   */
  {
    key: DATA_RETENTION_SETTING_KEYS.outboxPublishedDays,
    description:
      'How many days a PUBLISHED outbox event is kept before the worker removes it, between ' +
      `${String(OUTBOX_PUBLISHED_RETENTION_DAYS_MIN)} and ${String(OUTBOX_PUBLISHED_RETENTION_DAYS_MAX)}. ` +
      'An event that is not yet published is never removed, whatever its age.',
    schema: z
      .number()
      .int()
      .min(OUTBOX_PUBLISHED_RETENTION_DAYS_MIN)
      .max(OUTBOX_PUBLISHED_RETENTION_DAYS_MAX),
    defaultValue: OUTBOX_PUBLISHED_RETENTION_DAYS_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  /** E3: how long an interactive (Web Admin, Telegram) idempotency key is kept. */
  {
    key: DATA_RETENTION_SETTING_KEYS.idempotencyInteractiveDays,
    description:
      'How many days a Web Admin or Telegram idempotency key is kept, between ' +
      `${String(IDEMPOTENCY_INTERACTIVE_RETENTION_DAYS_MIN)} and ` +
      `${String(IDEMPOTENCY_INTERACTIVE_RETENTION_DAYS_MAX)}. Keys of background jobs and ` +
      'the importer are never removed: they are what makes a re-run safe.',
    schema: z
      .number()
      .int()
      .min(IDEMPOTENCY_INTERACTIVE_RETENTION_DAYS_MIN)
      .max(IDEMPOTENCY_INTERACTIVE_RETENTION_DAYS_MAX),
    defaultValue: IDEMPOTENCY_INTERACTIVE_RETENTION_DAYS_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  /*
   * Round 9 C3: data compaction (`data-compaction.ts`). The mode first: APPLY since v0.9.7
   * (the owner keeps operational history in the Telegram operations group); DRY_RUN remains
   * a choice that counts and removes nothing.
   */
  {
    key: DATA_COMPACTION_SETTING_KEYS.mode,
    description:
      'Whether the nightly data compaction only COUNTS what it would remove (DRY_RUN) or ' +
      'removes it (APPLY, the default). It removes only the closed allow-list of finished ' +
      'notifications and closed receipt windows older than their retention days, never a ' +
      'ledger entry, payment, order, service, receipt, refund or audit row.',
    schema: z.enum(DATA_COMPACTION_MODES),
    defaultValue: DATA_COMPACTION_MODE_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: DATA_COMPACTION_SETTING_KEYS.opsNotificationsDays,
    description:
      'How many days a SENT or FAILED operations-log notification, with its delivery attempts, is kept after it finished, before the data compaction removes it, ' +
      `between ${String(DATA_COMPACTION_DAYS_MIN)} and ${String(DATA_COMPACTION_DAYS_MAX)}. ` +
      'A notification still pending is never removed.',
    schema: z.number().int().min(DATA_COMPACTION_DAYS_MIN).max(DATA_COMPACTION_DAYS_MAX),
    defaultValue: OPS_NOTIFICATIONS_RETENTION_DAYS_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: DATA_COMPACTION_SETTING_KEYS.customerNotificationsDays,
    description:
      'How many days a resolved customer notification of a kind its producer can never raise again (service reminders, low balance, reseller minimums, operation outcomes already announced) is kept before the data compaction removes it, ' +
      `between ${String(DATA_COMPACTION_DAYS_MIN)} and ${String(DATA_COMPACTION_DAYS_MAX)}. ` +
      'A pending or unconfirmed one, and every kind about a payment, order, refund, wallet entry, ticket or direct message, is never removed.',
    schema: z.number().int().min(DATA_COMPACTION_DAYS_MIN).max(DATA_COMPACTION_DAYS_MAX),
    defaultValue: CUSTOMER_NOTIFICATIONS_RETENTION_DAYS_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: DATA_COMPACTION_SETTING_KEYS.receiptWindowsDays,
    description:
      'How many days a CLOSED receipt window of a payment (the bot waiting for a transfer photo) is kept before the data compaction removes it, ' +
      `between ${String(DATA_COMPACTION_DAYS_MIN)} and ${String(DATA_COMPACTION_DAYS_MAX)}. ` +
      'An open window, a receipt itself and a provider receipt submission are never removed.',
    schema: z.number().int().min(DATA_COMPACTION_DAYS_MIN).max(DATA_COMPACTION_DAYS_MAX),
    defaultValue: RECEIPT_WINDOWS_RETENTION_DAYS_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'sales.currency',
    description:
      'The currency this tenant sells in. Every amount the admin renders takes its unit from ' +
      'the value it belongs to, and this is what a new amount is denominated in. It exists ' +
      'because the alternative is a hardcoded Toman: an installation that prices in Rial would ' +
      'then be shown Toman labels over Rial figures, which is a factor of ten. A product ' +
      'priced in any other currency is refused when it is written.',
    // The same list the picker offers and the server refuses against, so the
    // three cannot drift. See SALES_CURRENCY_CODES for why it is narrower than
    // the money catalogue.
    schema: salesCurrencyCodeSchema,
    defaultValue: 'IRT',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    /*
     * ACTIVE since Phase 4B. `ProductService` reads it inside the write and refuses a
     * price in any other currency — the setting had been PLANNED, and a declared
     * setting nothing enforces is a setting an operator believes.
     *
     * Changing it does NOT re-price existing products, and that is deliberate rather
     * than an omission: every stored amount carries its own currency, so a product
     * priced before the change still renders in the unit it was priced in. The
     * alternative — reinterpreting stored amounts under a new unit — is the factor of
     * ten this setting exists to prevent.
     */
    consumer: 'ACTIVE',
  },
  {
    key: 'tickets.intent_routing',
    description:
      'Keep verified acknowledgement replies out of the active queue and record explicit customer confirmation. Off until the compatible reader release and owner acceptance.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'tickets.auto_close_enabled',
    description:
      'Close tickets only after explicit confirmed resolution and current evidence. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'tickets.auto_close_hours',
    description: 'Wait this many hours after the latest valid customer confirmation.',
    schema: z.number().int().min(1).max(720),
    defaultValue: 72,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'tickets.reopen_window_days',
    description:
      'Days after closure that a customer can reopen their own ticket. Zero disables customer reopening.',
    schema: z.number().int().min(0).max(30),
    defaultValue: 7,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.accounts',
    description:
      'The support accounts offered to customers, in the order they are offered. A list rather ' +
      'than one handle because support is more than one person; order is meaningful and is ' +
      'stored, not a rendering choice.',
    schema: z
      .array(telegramHandleSchema)
      .max(10)
      .refine(
        unique((handle: string) => handle.toLowerCase()),
        {
          message: 'The same support account is listed twice.',
        },
      ),
    defaultValue: [],
    // An empty list is not "no limit" and not a sentinel: it means no support
    // contact is offered at all.
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    // ACTIVE since the customer UX completion: the FAQ/support screen opens the FIRST
    // account as its contact button, and draws no button when the list is empty.
    consumer: 'ACTIVE',
  },
  {
    key: 'support.ai.resume_after_minutes',
    description:
      'Phase 4 PR-1: how many minutes after the last word of a person (an operator, the owner ' +
      'typing in the business account) a SOFT handoff returns the Telegram Business conversation ' +
      'to the support AI by itself; also how long a person\u2019s message pauses the AI. Between 0 ' +
      'and 1440. A HARD handoff (money dispute, refund, credentials, security, a request for a ' +
      'person, abuse) never returns by itself. Read when the customer next writes, and only while ' +
      'the support AI is in automatic-reply mode.',
    schema: z.number().int().min(0).max(1440),
    defaultValue: 30,
    // 0 = never: every handoff and every person's message is sticky, as before Phase 4.
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.ai.handoff_alert_pct',
    description:
      'Phase 4 PR-1: the share (percent) of SOFT handoffs among the last 50 automatic support-AI ' +
      'jobs above which the operations log is told «نرخ ارجاع به پشتیبان بالا است», at most once ' +
      'every six hours, with the top three reasons. Between 0 and 100.',
    schema: z.number().int().min(0).max(100),
    defaultValue: 30,
    // 0 = the alert is off.
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_OPS_SETTING_KEYS.adminAi,
    description:
      'Let an opted-in model interpret an authenticated administrator sentence in the support assistant. It proposes only. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_OPS_SETTING_KEYS.adminAiShadow,
    description:
      'Also let the opted-in model read sentences the fixed rules already understood, only to compare. It is never answered or acted on, and it spends the same ceilings. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_OPS_SETTING_KEYS.adminAiDaily,
    description:
      'The daily ceiling, in USD micros, for administrator interpretation in this store. 0 stops it.',
    schema: z.number().int().min(0).max(100_000_000),
    defaultValue: 1_000_000,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_OPS_SETTING_KEYS.adminAiMonthly,
    description:
      'The monthly ceiling, in USD micros, for administrator interpretation in this store. 0 stops it.',
    schema: z.number().int().min(0).max(1_000_000_000),
    defaultValue: 20_000_000,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_OPS_SETTING_KEYS.automationPaused,
    description:
      'Pause every automated support reply of this store. Customer messages stay queued for staff. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_OPS_SETTING_KEYS.followup,
    description:
      'Allow an administrator-approved follow-up to customers told about a resolved incident. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_OPS_SETTING_KEYS.followupWindow,
    description:
      'Minutes after approval in which a follow-up may start sending. Between 5 and 240.',
    schema: z.number().int().min(5).max(240),
    defaultValue: 30,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_OPS_SETTING_KEYS.followupSecondCount,
    description:
      'A follow-up to more recipients than this needs its count confirmed again. Between 1 and 1000.',
    schema: z.number().int().min(1).max(1000),
    defaultValue: 50,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_OPS_SETTING_KEYS.overdueDigest,
    description:
      'Record one daily operations-log digest of incidents past their review time. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_OPS_SETTING_KEYS.clusterHint,
    description:
      'Suggest checking for an incident when similar verified complaints cluster. It never opens one. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.ai.admin_chat_enabled',
    description:
      'Enable private incident proposals and confirmations in Web Admin and Telegram. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.knowledge.cache_enabled',
    description: 'Use the tenant-scoped knowledge index for support context. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_KNOWLEDGE_STEPS_IMPORT_SETTING_KEY,
    description:
      'Allow imports with structured troubleshooting steps after every reader and the rollback target support them. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_KNOWLEDGE_REVIEW_SIGNAL_SETTING_KEY,
    description:
      'Distinct conflicting staff sources in 14 days needed to suggest an article review.',
    schema: z.number().int().min(2).max(20),
    defaultValue: 3,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.knowledge.auto_refresh',
    description:
      'Phase 4 PR-2: whether the support knowledge built from NEXA\u2019s own content (plans, FAQ, ' +
      'connection guides, client apps, locations, terms, support accounts, payment-route ' +
      'instructions) refreshes by itself: two minutes after that content stops changing, and ' +
      'once a night. Only those owner-owned sources are applied automatically (new, changed and ' +
      'retired articles); an article a reviewer edited stays a conflict for a person, and a ' +
      'lesson learned from a chat still needs approval. Off by default: the build is run and ' +
      'applied by hand, as before.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.ai.followup_invite_enabled',
    description:
      'Invite a customer who has another question on a thread already eligible for automatic replies. A stated question goes through normal support checks. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_AI_BUDGET_SETTING_KEYS.required,
    description:
      'Require budget admission and a reviewed pricing ceiling before any configured provider call. The installation setting applies across all of its tenants.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  ...(
    [
      SUPPORT_AI_BUDGET_SETTING_KEYS.day,
      SUPPORT_AI_BUDGET_SETTING_KEYS.month,
      SUPPORT_AI_BUDGET_SETTING_KEYS.technicalDay,
    ] as const
  ).map((key) => ({
    key,
    description:
      'Maximum estimated AI expenditure in USD micros for the applicable local budget period. Zero denies provider calls when admission is required.',
    schema: z.number().int().min(0).max(1_000_000_000_000),
    defaultValue: 0,
    zeroMeaning: 'DISABLES' as const,
    mutability: 'RUNTIME' as const,
    classification: 'PUBLIC' as const,
    configures: null,
    consumer: 'ACTIVE' as const,
  })),
  {
    key: SUPPORT_AI_TECHNICAL_ROUTE_KEY,
    description:
      'Allow the reviewed stronger text model for verified technical follow-ups after owner evaluation. Its separate daily cap and all existing limits apply.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_AI_SCREENSHOT_TRANSFER_CONSENT_KEY,
    description:
      'Owner consent for eligible customer screenshots to be sent to a configured AI provider. ' +
      'Pixels can disclose personal information and the provider controls retention. ' +
      'Transfer requires all independent privacy, readiness and spending checks.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.ai.actions_enabled',
    description:
      'Phase 4 PR-3: whether the support AI\u2019s automatic Telegram Business replies may use its ' +
      'read-only tools and the bot\u2019s deep links: send the customer\u2019s own subscription link ' +
      '(as «سرویس‌های من» shows it), report the customer\u2019s own payment states, attach buttons ' +
      'into the bot\u2019s buy, renew, add-on, location, trial, link-rotation and wallet top-up ' +
      'flows, check the customer\u2019s payments before handing a «paid but not received» to a ' +
      'person, draw «👤 پشتیبان انسانی» under its replies, and answer a voice message, sticker or ' +
      'file with a request to type instead of handing off. The AI never performs any of those ' +
      'changes itself. Off by default: replies are text only, as before.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
    description:
      'Owner-controlled troubleshooting rollout. OFF is the default. SHADOW records only ' +
      'scoped observations. ON is reserved for the evaluated customer-facing rollout.',
    schema: z.enum(SUPPORT_AI_TROUBLESHOOTING_STATES),
    defaultValue: 'OFF',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_AI_TROUBLESHOOTING_DISPATCH_KEY,
    description:
      'Allow locally verified troubleshooting replies in ON mode after the compatible reader and owner acceptance. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_AI_TROUBLESHOOTING_USAGE_AGE_KEY,
    description:
      'Maximum age of a recorded usage sample during troubleshooting, in minutes. ' +
      'Zero leaves usage freshness unknown. No panel requests are made.',
    schema: z.number().int().min(0).max(1440),
    defaultValue: 0,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_AI_HANDOFF_QUALITY_KEY,
    description: 'Allow operators to label support handoffs after installing compatible readers.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.ai.label_enabled',
    description:
      'Phase 4 PR-3: whether every automatic support-AI reply on Telegram Business opens with a ' +
      'short line saying an assistant wrote it («🤖 پاسخ هوش مصنوعی»). Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.ai.feedback_enabled',
    description:
      'Phase 4 PR-3: whether an automatic support-AI answer on Telegram Business ends with ' +
      '«مشکل حل شد؟» and 👍 / 👎 buttons. 👎 hands the conversation to a person (soft) and records ' +
      'a knowledge gap. Read only while the tools are on (support.ai.actions_enabled). On by ' +
      'default (the owner\u2019s decision).',
    schema: z.boolean(),
    defaultValue: true,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.ai.payment_selection_enabled',
    description:
      'Allow a customer to choose from a short list of their own payments when guarded dispatch is enabled. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.ai.payment_dispatch_checks',
    description:
      'Recheck the exact owned payment and refund facts before sending a queued support reply. Enable after the compatible Support AI reader release and owner acceptance.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: SUPPORT_AI_SERVICE_DISPATCH_KEY,
    description:
      'Allow guarded service selection and link replies after the compatible Support AI reader release and owner acceptance. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.ai.ticket_payment_handoff_facts_enabled',
    description:
      'Allow an exact owned payment status in a ticket that remains assigned to human review. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'support.ai.tickets_enabled',
    description:
      'Phase 4 PR-4: whether the support AI also writes the first answers inside the bot\u2019s ' +
      'support tickets and the Mini App\u2019s support screen, by the same pipeline, guards, ' +
      'tools and output checks as its automatic Telegram Business replies (so it needs the ' +
      'support AI in the automatic mode). Its replies are recorded in the ticket as the ' +
      'assistant\u2019s, never as an administrator\u2019s, and never change the ticket\u2019s status. ' +
      'An administrator\u2019s reply pauses the AI in that ticket for ' +
      'support.ai.resume_after_minutes; a hard handoff stays with a person. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'telegram.channels',
    description:
      'The channels shown to customers, in order, each flagged as required membership or ' +
      'optional. A REQUIRED channel is enforced (Package B): a customer who Telegram says is ' +
      'not a member is shown the join buttons instead of the action they asked for. The legacy ' +
      'product could only LIST its forced-join channels from inside the delete flow (GSR-006), ' +
      'so reading the configuration meant starting to destroy it.',
    schema: z
      .array(telegramChannelSchema)
      .max(10)
      .refine(
        (channels) =>
          unique((handle: string) => handle.toLowerCase())(
            channels.flatMap((channel) => (channel.handle === undefined ? [] : [channel.handle])),
          ),
        {
          message: 'The same channel is listed twice.',
        },
      )
      .refine(
        (channels) =>
          unique((chatId: string) => chatId)(
            channels.flatMap((channel) => (channel.chatId === undefined ? [] : [channel.chatId])),
          ),
        {
          message: 'The same channel id is listed twice.',
        },
      ),
    defaultValue: [],
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    // ACTIVE since Package B: the bot runtime's membership guard reads the REQUIRED items.
    consumer: 'ACTIVE',
  },
  {
    key: 'sales.order_expiry_minutes',
    description:
      'How long an unpaid order is held before it may be expired. The window is an operator ' +
      'setting because a tenant selling to a different market wants a different one, and the ' +
      'research fixes no number: ORDER_EXPIRY_MINUTES_MIN and _MAX in commerce.ts are the ' +
      'bounds a configured value is checked against, so a misconfiguration cannot create an ' +
      'order that never expires or one that expires before a customer can open a payment page. ' +
      'A DRAFT carries the same deadline and cannot be confirmed past it, which is what stops a ' +
      'customer holding a stale price open indefinitely.',
    // Bounded by the CONTRACT's own constants rather than by numbers retyped here.
    // Two copies of a bound drift; `commerce.ts` owns these.
    schema: z.number().int().min(ORDER_EXPIRY_MINUTES_MIN).max(ORDER_EXPIRY_MINUTES_MAX),
    // Sixty minutes. Inside the bounds, and the one number the repository already
    // records an opinion about: `web.planned_payments_expiry` says the payment window
    // is at most an hour. That is a PAYMENT decision and this is the order's own
    // window, but a default longer than the payment deadline would be a default that
    // guarantees a stranded order.
    defaultValue: 60,
    // Zero is outside the schema entirely — the minimum is five — so it can never be
    // stored and does not need a meaning.
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'sales.payment_window_minutes',
    description:
      'How long a PENDING payment is held open before the sweep expires it, together with ' +
      'the order it was against. Separate from sales.order_expiry_minutes, which bounds a ' +
      'DRAFT\u2019s price hold: a customer holding a quote and a customer holding bank details ' +
      'and an amount are in different situations, and only the second one has been told to go ' +
      'and transfer money. PAYMENT_WINDOW_MINUTES_MIN and _MAX in payment.ts are the bounds a ' +
      'configured value is checked against, and the maximum is the owner\u2019s: at most one ' +
      'hour, after which the payment and the order must be expired or cancelled.',
    // Bounded by the CONTRACT's own constants rather than by numbers retyped here,
    // for the reason `sales.order_expiry_minutes` gives: two copies of a bound drift.
    schema: z.number().int().min(PAYMENT_WINDOW_MINUTES_MIN).max(PAYMENT_WINDOW_MINUTES_MAX),
    // The ceiling, as the default. The owner fixed an hour as the MAXIMUM, so a shorter
    // window is a tenant's choice to make and a longer one is not available to them;
    // defaulting below the ceiling would be this file inventing a policy under it.
    defaultValue: 60,
    // Zero is outside the schema entirely \u2014 the minimum is five \u2014 so it can never
    // be stored and does not need a meaning. Turning expiry OFF is deliberately not
    // expressible: a payment nothing closes is the defect this key exists to close, and
    // `payments.expires_at` is already carried onto every manual transfer.
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'sales.server_selection',
    description:
      'V099 owner decision «انتخاب سرور در خرید»: whether the customer picks a SERVER before the ' +
      'categories when buying. A server is a panel. On, the bot\u2019s buy flow becomes server ' +
      '\u2192 category \u2192 plan \u2192 the pre-invoice, and the mini app is told to draw the same ' +
      'step: only panels that are ACTIVE, not drained, not archived and carry at least one product ' +
      'the customer could buy are listed, by the panel\u2019s name, and with one such panel the step ' +
      'is skipped. A category is listed on a server only when one of its plans is sold there, and ' +
      'the plans are that server\u2019s. The chosen plan is the same product as without the step: ' +
      'nothing about pricing, the pre-invoice, payment or provisioning reads this key, and a renewal ' +
      'keeps its own panel and is never asked. Off by default: the flow is exactly as before.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: CARD_SWITCH_SETTING_KEYS.MAX_SWITCHES,
    description:
      'R4 A1, bounded by R5C-1: how many times a customer may press «🔄 تغییر شماره کارت» on ' +
      'ONE card-to-card invoice. Each press edits the invoice to show another enabled receiving ' +
      'card and is recorded on the payment; once a payment has used its presses the button is ' +
      'no longer drawn and a press is refused. Zero means the button is never offered. ' +
      'Decided on the server under the payment\u2019s row lock; the button is a courtesy. ' +
      'Never changes the payment, its amount or its tracking code.',
    schema: z.number().int().min(0).max(CARD_SWITCH_MAX_SWITCHES_MAX),
    defaultValue: CARD_SWITCH_MAX_SWITCHES_DEFAULT,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: CARD_SWITCH_SETTING_KEYS.COOLDOWN_SECONDS,
    description:
      'R5C-1: seconds a customer must wait after a «🔄 تغییر شماره کارت» switch before the ' +
      'next one on the same payment. Measured from the last switch recorded on that payment ' +
      '(the first press has no wait). Zero is no wait. A press that comes too early is ' +
      'answered with the seconds remaining and changes nothing.',
    schema: z.number().int().min(0).max(CARD_SWITCH_COOLDOWN_SECONDS_MAX),
    defaultValue: CARD_SWITCH_COOLDOWN_SECONDS_DEFAULT,
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: CARD_SWITCH_SETTING_KEYS.MAX_DISTINCT_CARDS,
    description:
      'R5C-1: how many DIFFERENT receiving cards one card-to-card payment may show a customer, ' +
      'counting the card first shown. Once that many have been shown, a press may only return ' +
      'to one of them (still bounded by the switch limit); a card never shown is not revealed. ' +
      'One means the customer only ever sees the first card.',
    schema: z
      .number()
      .int()
      .min(CARD_SWITCH_DISTINCT_CARDS_MIN)
      .max(CARD_SWITCH_DISTINCT_CARDS_MAX),
    defaultValue: CARD_SWITCH_DISTINCT_CARDS_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: CUSTOMER_NOTICES_PAUSE_SETTING_KEY,
    description:
      'R5A-2 item 5: the emergency switch. While on, every AUTOMATED customer and reseller ' +
      'notice (expiry, usage and wallet reminders, expired payments and orders, delayed ' +
      'provisioning, late-credit and reseller-minimum notices) is not sent; each is resolved ' +
      'as superseded and is never sent later, so turning the switch off sends no backlog. ' +
      'Broadcasts, an operator\u2019s direct replies and replies to a customer\u2019s own ' +
      'actions are unaffected. Off by default.',
    schema: z.boolean(),
    defaultValue: false,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: LATE_CREDIT_SETTING_KEYS.TONPAYS,
    description:
      'NEXA-OWNER-BATCH-1 PR-5: what happens to a TonPays (website) approval that arrives AFTER the ' +
      'payment closed (deadline passed, EXPIRED, or UNKNOWN), once the provider\u2019s own ' +
      're-verification confirms it for exactly the amount asked. WALLET: the payment\u2019s own ' +
      'amount is credited to the customer\u2019s wallet once and the order is not reopened. ' +
      'REVIEW: recorded as a late completion; an operator delivers the service or credits the ' +
      'wallet, once. DELIVER: the order\u2019s service is delivered as if paid on time, at the ' +
      'order\u2019s frozen total, when the product is still sellable, the payment covers it, the ' +
      'panel has room and the customer is not blocked; otherwise the WALLET path. R5A item 4 (default on, now WALLET); ' +
      'migration 0322 mapped a stored true to WALLET and false to REVIEW.',
    schema: latePaymentPolicySchema,
    defaultValue: 'WALLET',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: LATE_CREDIT_SETTING_KEYS.TONPAYS_TELEGRAM,
    description:
      'NEXA-OWNER-BATCH-1 PR-5: what happens to a TonPays Telegram (card-to-card through TonPays) approval that arrives AFTER the ' +
      'payment closed (deadline passed, EXPIRED, or UNKNOWN), once the provider\u2019s own ' +
      're-verification confirms it for exactly the amount asked. WALLET: the payment\u2019s own ' +
      'amount is credited to the customer\u2019s wallet once and the order is not reopened. ' +
      'REVIEW: recorded as a late completion; an operator delivers the service or credits the ' +
      'wallet, once. DELIVER: the order\u2019s service is delivered as if paid on time, at the ' +
      'order\u2019s frozen total, when the product is still sellable, the payment covers it, the ' +
      'panel has room and the customer is not blocked; otherwise the WALLET path. R5A item 4 (default on, now WALLET); ' +
      'migration 0322 mapped a stored true to WALLET and false to REVIEW.',
    schema: latePaymentPolicySchema,
    defaultValue: 'WALLET',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: LATE_CREDIT_SETTING_KEYS.TONPAYS_V2,
    description:
      'Policy for a TonPays V2 payment verified after its deadline. REVIEW retains it for an ' +
      'operator, WALLET credits the confirmed principal once, and DELIVER uses the shared late ' +
      'delivery policy. This setting is independent of the two legacy TonPays routes.',
    schema: latePaymentPolicySchema,
    defaultValue: 'REVIEW',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: LATE_CREDIT_SETTING_KEYS.TETRAPAY,
    description:
      'NEXA-OWNER-BATCH-1 PR-5: what happens to a TetraPay approval that arrives AFTER the ' +
      'payment closed (deadline passed, EXPIRED, or UNKNOWN), once the provider\u2019s own ' +
      're-verification confirms it for exactly the amount asked. WALLET: the payment\u2019s own ' +
      'amount is credited to the customer\u2019s wallet once and the order is not reopened. ' +
      'REVIEW: recorded as a late completion; an operator delivers the service or credits the ' +
      'wallet, once. DELIVER: the order\u2019s service is delivered as if paid on time, at the ' +
      'order\u2019s frozen total, when the product is still sellable, the payment covers it, the ' +
      'panel has room and the customer is not blocked; otherwise the WALLET path. Round 6 item 6 (default off, now REVIEW: a route moves no money its owner has not chosen to move); ' +
      'migration 0322 mapped a stored true to WALLET and false to REVIEW.',
    schema: latePaymentPolicySchema,
    defaultValue: 'REVIEW',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: LATE_CREDIT_SETTING_KEYS.RIALIT,
    description:
      'NEXA-OWNER-BATCH-1 PR-5: what happens to a Rialit approval that arrives AFTER the ' +
      'payment closed (deadline passed, EXPIRED, or UNKNOWN), once the provider\u2019s own ' +
      're-verification confirms it for exactly the amount asked. WALLET: the payment\u2019s own ' +
      'amount is credited to the customer\u2019s wallet once and the order is not reopened. ' +
      'REVIEW: recorded as a late completion; an operator delivers the service or credits the ' +
      'wallet, once. DELIVER: the order\u2019s service is delivered as if paid on time, at the ' +
      'order\u2019s frozen total, when the product is still sellable, the payment covers it, the ' +
      'panel has room and the customer is not blocked; otherwise the WALLET path. Round 9 item C4 (default off, now REVIEW: a route moves no money its owner has not chosen to move); ' +
      'migration 0322 mapped a stored true to WALLET and false to REVIEW.',
    schema: latePaymentPolicySchema,
    defaultValue: 'REVIEW',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: LATE_CREDIT_SETTING_KEYS.CUSTOM,
    description:
      'NEXA-OWNER-BATCH-1 PR-5: what happens to an approval of the custom gateway that arrives AFTER the ' +
      'payment closed (deadline passed, EXPIRED, or UNKNOWN), once the provider\u2019s own ' +
      're-verification confirms it for exactly the amount asked. WALLET: the payment\u2019s own ' +
      'amount is credited to the customer\u2019s wallet once and the order is not reopened. ' +
      'REVIEW: recorded as a late completion; an operator delivers the service or credits the ' +
      'wallet, once. DELIVER: the order\u2019s service is delivered as if paid on time, at the ' +
      'order\u2019s frozen total, when the product is still sellable, the payment covers it, the ' +
      'panel has room and the customer is not blocked; otherwise the WALLET path. Round 10 item C1 (default off, now REVIEW: a route moves no money its owner has not chosen to move); ' +
      'migration 0322 mapped a stored true to WALLET and false to REVIEW.',
    schema: latePaymentPolicySchema,
    defaultValue: 'REVIEW',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: LATE_CREDIT_WINDOW_SETTING_KEY,
    description:
      'R5A item 4: how long after a gateway payment closed its still-open invoice keeps being ' +
      'asked about, slowly (5 minutes, then 15, then hourly, inside the provider\u2019s inquiry ' +
      'budget), so a late approval is seen without a webhook. Hours. Only routes whose ' +
      'late-payment policy is WALLET or DELIVER are asked; under REVIEW nothing is asked after the ' +
      'deadline ' +
      'except what a webhook or an operator brings forward, as before.',
    schema: z.number().int().min(LATE_CREDIT_WINDOW_HOURS_MIN).max(LATE_CREDIT_WINDOW_HOURS_MAX),
    defaultValue: LATE_CREDIT_WINDOW_HOURS_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: TONPAYS_PACING_SETTING_KEYS.TONPAYS,
    description:
      'Round 11 A8: the most calls a minute this installation makes to TonPays (website) with ' +
      'one API key — invoice creates and status checks together — paced by a token bucket in ' +
      'the TonPays client itself, so a pass never fires a volley. A 429 from TonPays also ' +
      'pauses every call on that key for its Retry-After (else an exponential back-off). Never ' +
      'above the documented 60. Lower it if TonPays still answers 429.',
    schema: z.number().int().min(TONPAYS_CALLS_PER_MINUTE_MIN).max(TONPAYS_CALLS_PER_MINUTE_MAX),
    defaultValue: TONPAYS_CALLS_PER_MINUTE_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: TONPAYS_PACING_SETTING_KEYS.TONPAYS_TELEGRAM,
    description:
      'Round 11 A8: the same pace for TonPays Telegram (card-to-card): every create, check, ' +
      'card change, receipt upload, cancel and refund with its key. Kept below the website ' +
      'route so both together stay under 60 a minute even if TonPays counts them as one account.',
    schema: z.number().int().min(TONPAYS_CALLS_PER_MINUTE_MIN).max(TONPAYS_CALLS_PER_MINUTE_MAX),
    defaultValue: TONPAYS_TELEGRAM_CALLS_PER_MINUTE_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY,
    description:
      'Owner-configured support estimate for TonPays Telegram card-to-card receipt review. ' +
      'A value from 1 to 30 is an approximate number of minutes after provider acknowledgement. ' +
      'Zero leaves the estimate unset. Does not change payment deadlines or provider processing.',
    schema: z.number().int().min(0).max(30),
    defaultValue: 0,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: TONPAYS_PACING_BURST_SETTING_KEY,
    description:
      'Round 11 A8: how many TonPays calls may leave back to back before the pace above applies ' +
      '(the token bucket\u2019s size), for both TonPays routes. Small on purpose.',
    schema: z.number().int().min(TONPAYS_PACING_BURST_MIN).max(TONPAYS_PACING_BURST_MAX),
    defaultValue: TONPAYS_PACING_BURST_DEFAULT,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'provisioning.usage_sync_minutes',
    description:
      'How stale a service\u2019s traffic figure may get before this installation asks its panel ' +
      'for a fresh one. The figure is what a customer is told when they ask how much traffic ' +
      'they have left, and it is written once at provisioning and then never again unless ' +
      'something refreshes it. An operator setting rather than a constant because every sync ' +
      'is an outbound request against the tenant\u2019s ONE probe budget \u2014 the same bucket ' +
      'the panel monitor and provisioning spend from \u2014 so how often a tenant wants to poll ' +
      'depends on how many services sit on that panel and what the panel tolerates. ' +
      'USAGE_SYNC_MINUTES_MIN and _MAX in provisioning.ts are the bounds a configured value is ' +
      'checked against.',
    // Bounded by the CONTRACT's own constants rather than by numbers retyped here,
    // for the reason `sales.order_expiry_minutes` gives: two copies of a bound drift.
    schema: z.number().int().min(USAGE_SYNC_MINUTES_MIN).max(USAGE_SYNC_MINUTES_MAX),
    // Four hours. Six reads a day per service is a figure an operator can explain to a
    // customer without being a load an ordinary panel notices, and it is well inside
    // the floor that keeps these reads from crowding out an operator's own panel work.
    defaultValue: 240,
    // Zero is outside the schema entirely \u2014 the minimum is fifteen \u2014 so it can
    // never be stored and does not need a meaning. Turning the sweep OFF is not
    // expressible here on purpose: a usage figure nothing refreshes is the defect this
    // key exists to close, and a tenant that does not want the reads should not be
    // selling metered services.
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  {
    key: 'wallet.topup.minimum',
    description:
      'The smallest wallet top-up accepted, as an explicit amount and currency. A per-gateway ' +
      'override is intended to take precedence over this default, and cannot be expressed yet: ' +
      'no payment gateway is registered anywhere in this system, so there is nothing for an ' +
      'override to be keyed by. Zero means no minimum.',
    // Money, not a number. An amount without a currency is the defect that runs
    // through the whole legacy financial surface: no exchange rate exists on
    // any of its seven gateways and Toman is implicit everywhere.
    // NON-NEGATIVE, unlike the generic money type. `moneySchema` accepts a
    // signed integer because a balance or a debit legitimately goes below
    // zero; a smallest ACCEPTED top-up cannot, and this key's own description
    // defines zero as the only no-minimum sentinel. Without the refinement
    // `{ amountMinor: '-1' }` validated, stored and reported as a legitimate
    // minimum.
    schema: moneySchema.refine(
      (money) => BigInt(money.amountMinor) >= 0n,
      'A minimum top-up cannot be negative; zero means no minimum.',
    ),
    defaultValue: { amountMinor: '0', currency: 'IRT' },
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    // ACTIVE from 5B, which is where the consumer landed: `WalletTopupService.request`
    // reads it inside the transaction that would create the payment and refuses with
    // `TOPUP_BELOW_MINIMUM`. Until then this key was configurable and inert, which is
    // the shape `GSR-008` names — a field an operator fills in that nothing obeys.
    consumer: 'ACTIVE',
  },
  {
    key: 'wallet.topup.presets',
    description:
      'The top-up amounts a customer may choose, in the order they are offered. Each is an ' +
      'explicit amount and currency, and every one must be in the currency this installation ' +
      'sells in — an amount a wallet cannot be credited in is money that can never be spent. ' +
      'An empty list means top-up is not offered at all and the button is not drawn. There is ' +
      'no free-entry amount: a prompt that captures the next message is what swallowed an ' +
      'ordinary message and overwrote a production gateway setting in INCIDENT-FIN-001.',
    // A LIST of money, bounded at both ends of each element and in length.
    //
    // The length bound is not decoration: these render as Telegram buttons, and a
    // keyboard is the one place where "the operator may configure as many as they
    // like" becomes a message Telegram refuses to send. Eight is above every
    // top-up menu in `docs/research/`.
    //
    // Each amount must be POSITIVE. `moneySchema` accepts a signed integer because a
    // balance legitimately goes below zero; an amount a customer is asked to transfer
    // cannot, and zero would be a button that invoices nothing. The minimum key's own
    // refinement makes the same argument for the same reason.
    schema: z
      .array(
        moneySchema
          .refine(
            (money) => BigInt(money.amountMinor) > 0n,
            'A top-up preset must be a positive amount.',
          )
          /*
           * And bounded ABOVE by the same ceiling a payment is.
           *
           * A preset is not decoration: `requestWalletTopup` copies it verbatim into
           * `payments.amount`, a `bigint` column, and renders it as a real Telegram
           * button first. Without this, an operator can save a preset larger than
           * PostgreSQL can store, and the customer meets it as a button that 500s —
           * the defect landing on the person who did not configure it. Above
           * `PAYMENT_AMOUNT_MAX_MINOR` but inside the column, it is instead a payment
           * the product's own safety rail would refuse at the tap, which is the same
           * button that cannot work. Both are refused here, where the operator is
           * looking at the field.
           */
          .refine(
            (money) => BigInt(money.amountMinor) <= PAYMENT_AMOUNT_MAX_MINOR,
            `A top-up preset must be at most ${PAYMENT_AMOUNT_MAX_MINOR.toString()} minor units.`,
          ),
      )
      .max(TOPUP_PRESETS_MAX)
      // Duplicates are refused rather than de-duplicated: two identical buttons are a
      // mistake an operator wants told about, and silently collapsing them would make
      // the screen disagree with what was saved.
      .refine(
        (presets) =>
          new Set(presets.map((money) => `${money.amountMinor}:${money.currency}`)).size ===
          presets.length,
        'Each top-up preset must be distinct.',
      ),
    // Empty, so top-up is OFF until an operator chooses the amounts. A default list
    // would be this file inventing prices for every installation that upgrades.
    defaultValue: [],
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  /*
   * The five reminder thresholds.
   *
   * CBR-003 and CBR-011: six of Mirza's twelve configurable capabilities are crons, and
   * every one of them is «a flag plus a single scalar prompt». The owner confirmed the
   * shape, so these are settings and their on/off switches are feature flags — the split
   * `features.ts` already makes, applied to the case the research describes.
   *
   * BC-SB-003 is the defect this registry exists to prevent and these keys inherit the
   * cure for free: every settings surface in this product prints the current value
   * before it asks for a new one. Mirza's own کرون زمان
   * screen happens to be one of the five that DO echo (3روز); the volume
   * threshold beside it is one of the seven that do not, «so an admin cannot read the
   * current configuration without overwriting it».
   *
   * Each bound is the CONTRACT's own constant rather than a number retyped here, for the
   * reason the two window keys above give: two copies of a bound drift. What no per-key
   * schema can express is the RELATION between them — first further out than second,
   * usage strictly increasing — and that is `refuseReminderThresholds`, enforced by a
   * `SettingChangeGuard` on each of the five inside the write's own transaction.
   */
  {
    key: 'reminders.expiry_first_days',
    description:
      'How many days before a service expires the FIRST warning is sent. Must be greater ' +
      'than reminders.expiry_second_days; the pair is checked as a combination when either ' +
      'is written, so a value that would put the two warnings in the wrong order is refused ' +
      'rather than stored. Inert while the service_expiry_reminders flag is off, and ' +
      'preserved across turning it off and on again.',
    schema: z.number().int().min(EXPIRY_REMINDER_DAYS_MIN).max(EXPIRY_REMINDER_DAYS_MAX),
    defaultValue: 3,
    configures: 'service_expiry_reminders',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'reminders.expiry_second_days',
    description:
      'How many days before expiry the SECOND, more urgent warning is sent. Must be less ' +
      'than reminders.expiry_first_days. One day by default, which is the floor: a shorter ' +
      'warning is one a fifteen-minute sweep may deliver after the service has lapsed.',
    schema: z.number().int().min(EXPIRY_REMINDER_DAYS_MIN).max(EXPIRY_REMINDER_DAYS_MAX),
    defaultValue: 1,
    configures: 'service_expiry_reminders',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'reminders.usage_remaining_gb',
    description:
      'Up to three descending whole GiB thresholds for remaining traffic. An empty list retains the installation’s percentage settings.',
    schema: z
      .array(z.number().int().min(1).max(1_024_000))
      .max(3)
      .refine(
        (values) => values.every((value, index) => index === 0 || value < (values[index - 1] ?? 0)),
        'Thresholds must be distinct and in descending order.',
      ),
    defaultValue: [],
    configures: 'service_usage_reminders',
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'reminders.usage_first_percent',
    description:
      'The first traffic-usage threshold, as the percent of the allowance USED; the Web ' +
      'Admin shows and takes it as the percent REMAINING, a hundred minus this. 80 by ' +
      'default, which is 20% remaining. The three usage thresholds must be strictly ' +
      'increasing and distinct; the trio is checked as a combination when any one of them ' +
      'is written. A service with an unlimited allowance is never warned, whatever these say.',
    schema: z.number().int().min(USAGE_REMINDER_PERCENT_MIN).max(USAGE_REMINDER_PERCENT_MAX),
    defaultValue: 80,
    configures: 'service_usage_reminders',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'reminders.usage_second_percent',
    description:
      'The second traffic-usage threshold, as the percent USED (the Web Admin shows the ' +
      'percent remaining). Must be greater than reminders.usage_first_percent and less than ' +
      'reminders.usage_final_percent. 90 by default since WP-A9 (10% remaining); a stored ' +
      'value keeps its meaning.',
    schema: z.number().int().min(USAGE_REMINDER_PERCENT_MIN).max(USAGE_REMINDER_PERCENT_MAX),
    defaultValue: 90,
    configures: 'service_usage_reminders',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'reminders.usage_final_percent',
    description:
      'The last traffic-usage threshold, as the percent USED (the Web Admin shows the ' +
      'percent remaining). 95 by default since WP-A9 — 5% remaining; it was a hundred, the ' +
      'moment the allowance is gone, and a tenant that stored 100 keeps that. The message ' +
      'says how little is left and offers more; it does not claim the service stopped, ' +
      'because whether a panel cuts a customer off at the limit is the provider’s behaviour ' +
      'and not a fact this installation observed.',
    schema: z.number().int().min(USAGE_REMINDER_PERCENT_MIN).max(USAGE_REMINDER_PERCENT_MAX),
    defaultValue: 95,
    configures: 'service_usage_reminders',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * WP-A9: the week-out expiry slot, the pending-payment lead and the wallet threshold.
   *
   * Each is a PARAMETER of a flag, never a switch of its own, for the split `features.ts`
   * states — except where zero is declared to disable, and then it says so.
   */
  {
    key: 'reminders.expiry_early_days',
    description:
      'How many days before a service expires the week-out warning is sent, ahead of ' +
      'reminders.expiry_first_days. Seven by default; zero turns this one warning off. Must ' +
      'be greater than reminders.expiry_first_days when it is written; a value that is not ' +
      '(a tenant that configured a first warning of seven days or more before this key ' +
      'existed) is never sent on its own, and the Web Admin says so.',
    schema: z.number().int().min(EXPIRY_EARLY_REMINDER_DAYS_MIN).max(EXPIRY_REMINDER_DAYS_MAX),
    defaultValue: 7,
    configures: 'service_expiry_reminders',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * PR-5 §5.7: reseller trials from the web panel. The quota is per reseller per tenant-local
   * day; the trial is one of the tenant's trial configurations (since R1 a trial is a panel's
   * trial configuration, so the value names that PANEL), issued by the trial service.
   */
  {
    key: 'reseller.trial_daily_quota',
    description:
      'PR-5: how many free test services («سرویس تست») each active reseller may make from the ' +
      'reseller web panel per day (the tenant\u2019s calendar day). Zero, the default, is off. ' +
      'A reseller trial is the trial named by reseller.trial_product, owned by the reseller, ' +
      'costs nothing and earns no sales credit, referral or cashback. At most twenty.',
    schema: z.number().int().min(0).max(RESELLER_TRIAL_DAILY_QUOTA_MAX),
    defaultValue: 0,
    configures: null,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'reseller.trial_product',
    description:
      'PR-5: which of the tenant\u2019s trials a reseller\u2019s «سرویس تست» is \u2014 the panel whose ' +
      'trial configuration (enabled, traffic, hours) is issued. Empty, the default, means no ' +
      'reseller trial is offered whatever the daily quota says.',
    schema: z.string().uuid().nullable(),
    defaultValue: null,
    configures: null,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'reseller_request.cooldown_days',
    description:
      'How many days a customer whose reseller request was REJECTED must wait before sending a ' +
      'new one. Seven by default; zero means no wait. Counted from the moment of the ' +
      'rejection. Inert while the reseller_requests flag is off.',
    schema: z.number().int().min(0).max(365),
    defaultValue: 7,
    configures: 'reseller_requests',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'reminders.payment_pending_minutes',
    description:
      'How many minutes before its deadline a customer is reminded, once, about a ' +
      'card-to-card payment they have not paid or an order they have not started paying. ' +
      'Never sent for an attempt that is settled, cancelled, expired or already has a ' +
      'receipt, nor for one opened less than five minutes earlier, nor with fewer than ' +
      'three minutes left — a reminder that could not be delivered before the deadline. ' +
      'Five to thirty; ten by default. A value below five stored before the floor was ' +
      'raised no longer parses, and the default is in force until it is saved again.',
    schema: z
      .number()
      .int()
      .min(PENDING_PAYMENT_REMINDER_MINUTES_MIN)
      .max(PENDING_PAYMENT_REMINDER_MINUTES_MAX),
    defaultValue: 10,
    configures: 'payment_pending_reminders',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'reminders.digital_subscription_days',
    description:
      'How many days before a timed digital product ends its customer is told, up to five ' +
      'steps. A step not smaller than the product\u2019s own duration is skipped. A product may ' +
      'carry its own days instead. Empty sends nothing. Inert while ' +
      'digital_subscription_reminders is off.',
    schema: digitalReminderDaysSchema,
    defaultValue: [7, 3, 1],
    configures: 'digital_subscription_reminders',
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'wallet.low_balance.threshold',
    description:
      'The wallet balance below which a customer is told, once, that their balance is low; ' +
      'told again only after the balance has been back at or above it. An amount in the ' +
      'currency this installation sells in — a threshold in any other currency is compared ' +
      'with nothing and sends nothing. Zero sends nothing. Inert while the ' +
      'wallet_low_balance_reminders flag is off, which is the default.',
    schema: moneySchema
      .refine(
        (money) => BigInt(money.amountMinor) >= 0n,
        'A low-balance threshold cannot be negative; zero turns the alert off.',
      )
      // The same sanity rail a payment has: the value is bound into a bigint comparison.
      .refine(
        (money) => BigInt(money.amountMinor) <= PAYMENT_AMOUNT_MAX_MINOR,
        `A low-balance threshold must be at most ${PAYMENT_AMOUNT_MAX_MINOR.toString()} minor units.`,
      ),
    defaultValue: { amountMinor: '0', currency: 'IRT' },
    configures: 'wallet_low_balance_reminders',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  // Round N, package D: when the reseller monthly-minimum reminder goes out.
  {
    key: 'reminders.reseller_minimum_days',
    description:
      'How many local days before the calendar month ends (tenant timezone and calendar) an ' +
      'active reseller still below their monthly minimum is reminded, once. Three by default, ' +
      'Mirza\u2019s value; one to ten. Inert while reseller_minimum_reminders is off or no ' +
      'minimum is set.',
    schema: z
      .number()
      .int()
      .min(RESELLER_MINIMUM_REMINDER_DAYS_MIN)
      .max(RESELLER_MINIMUM_REMINDER_DAYS_MAX),
    defaultValue: RESELLER_MINIMUM_REMINDER_DAYS_DEFAULT,
    configures: 'reseller_minimum_reminders',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * HF-A9: the quiet window's two boundaries, the parameters of `reminder_quiet_hours`.
   *
   * Wall-clock `HH:MM` in the tenant's display timezone, not instants and not offsets: an
   * operator says "from eleven at night until eight in the morning", and a daylight-saving
   * change must not move that. Two keys rather than one range value, so each is shown,
   * edited and audited as the quantity an operator typed; the one rule that joins them —
   * they may not be equal — is `refuseQuietHours`, run by a guard inside the write.
   */
  {
    key: 'reminders.quiet_hours_start',
    description:
      'When the quiet window begins each day, HH:MM on a 24-hour clock in the tenant\u2019s ' +
      'display timezone. A reminder that falls due inside the window is held, not dropped, ' +
      'and sent when the window ends \u2014 unless what it reminds about has stopped being ' +
      'true by then. A start later than the end crosses midnight (23:00 to 08:00 by ' +
      'default). Must differ from reminders.quiet_hours_end. Applies only to reminders, ' +
      'never to replies or payment outcomes. Inert while the reminder_quiet_hours flag is off.',
    schema: quietHoursTimeSchema,
    defaultValue: '23:00',
    configures: 'reminder_quiet_hours',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'reminders.quiet_hours_end',
    description:
      'When the quiet window ends each day, HH:MM on a 24-hour clock in the tenant\u2019s ' +
      'display timezone; the window is quiet up to but not including this minute, and held ' +
      'reminders are sent from it. 08:00 by default. Must differ from ' +
      'reminders.quiet_hours_start. Inert while the reminder_quiet_hours flag is off.',
    schema: quietHoursTimeSchema,
    defaultValue: '08:00',
    configures: 'reminder_quiet_hours',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * Round 4 PR-H (post-import safety): the ceiling on automatic reminders and the burst
   * alarm beside it. A ceiling, not a switch — it applies whatever the reminder flags say,
   * so neither key configures a flag. Replies and payment or order outcomes never wait on
   * it: only the kinds quiet hours hold (`CUSTOMER_NOTIFICATION_QUIET_HOURS`) are counted.
   */
  {
    key: REMINDER_RATE_SETTING_KEYS.maxPerMinute,
    description:
      'The most automatic reminders (expiry, usage, wallet, pending payment and order, ' +
      'reseller minimum) the customer notification lane hands to Telegram in one minute. ' +
      'A backlog above it waits for the next minute instead of leaving at once; replies and ' +
      'payment or order outcomes are never held by it. Counted per installation in the ' +
      'database, so two worker replicas share one ceiling.',
    schema: z.number().int().min(REMINDER_RATE_PER_MINUTE_MIN).max(REMINDER_RATE_PER_MINUTE_MAX),
    defaultValue: REMINDER_RATE_PER_MINUTE_DEFAULT,
    configures: null,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: REMINDER_RATE_SETTING_KEYS.burstAlarmPerHour,
    description:
      'How many freshly raised automatic reminders in one hour count as a burst. Above ' +
      'it the operations log group\u2019s errors topic is told once, and told again when an ' +
      'hour ends below it. A reminder held overnight by quiet hours is not fresh and is not ' +
      'counted. Zero turns the alarm off; the ceiling above still applies.',
    schema: z.number().int().min(0).max(REMINDER_BURST_ALARM_PER_HOUR_MAX),
    defaultValue: REMINDER_BURST_ALARM_PER_HOUR_DEFAULT,
    configures: null,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * R1: the main menu's arrangement, edited on the Web Admin's «دکمه‌های ربات» page and
   * nowhere else (it is not drawn on the settings page). The labels are templates
   * (`bot.menu.*`), edited on the same page through the texts screen's own card.
   */
  {
    key: 'bot.main_menu',
    description:
      'The customer main-menu keyboard: its buttons in the order they are drawn, two to a ' +
      'row with the long ones on a row of their own, each switched on or off. The referral ' +
      'button is drawn only while the referral program is on, and the trial button only ' +
      'while at least one panel offers a trial, whatever this says. A button this value does ' +
      'not name is drawn in its default place. At least one button nothing else can hide ' +
      'must stay on.',
    schema: mainMenuLayoutSchema,
    defaultValue: [...DEFAULT_MAIN_MENU_LAYOUT],
    configures: null,
    // An empty list is not "no keyboard": every button is then drawn in its default place.
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * R8-C3: the order, rows and visibility of the buttons on a customer's service screen,
   * edited on the Web Admin's «دکمه‌های ربات» page and nowhere else. The labels are the
   * buttons' own templates. The layout only orders and groups: eligibility still decides at
   * render time which buttons exist, and «بازگشت» is always drawn, last.
   */
  {
    key: 'bot.service_card_layout',
    description:
      'The buttons of a customer\u2019s service screen: the rows they are drawn in (one to ' +
      'three buttons each, top to bottom) and a switch per button. It only orders, groups ' +
      'and hides: a button the service, the panel or the customer is not eligible for is ' +
      'never drawn, whatever this says, and the back button is always drawn last. A button ' +
      'this value does not name is drawn after the named rows, in its usual grouping. An ' +
      'empty list of rows draws the screen exactly as it always was.',
    schema: serviceCardLayoutSchema,
    defaultValue: { rows: [] },
    configures: null,
    // Empty is not "no buttons": the screen is then drawn in its default arrangement.
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: PAYMENT_BUTTON_LAYOUT_SETTING,
    description:
      'Optional rows and visual overrides for eligible payment buttons in each tenant bot.',
    schema: paymentButtonLayoutsSchema,
    defaultValue: { bots: {} },
    configures: null,
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * Owner spec §6: the style of each customer INLINE button, edited on the Web Admin's
   * «دکمه‌های ربات» page, section «دکمه‌های شیشه‌ای ربات», and nowhere else (it is not drawn
   * on the settings page). The labels are templates, edited on the same section through the
   * texts screen's own card. Separate from `bot.main_menu`: that is the reply keyboard.
   */
  {
    key: 'bot.inline_buttons',
    description:
      'The style of each inline (glass) button a customer is shown, by the button\u2019s ' +
      'registry key: default, primary (blue), success (green) or danger (red), the styles ' +
      'Telegram supports on an inline button. A button this value does not name keeps its ' +
      'registry default. The label is not here and nothing a customer taps depends on it: ' +
      'every button routes by its own callback data, whatever it reads or looks like.',
    schema: inlineButtonStylesSchema,
    defaultValue: {},
    configures: null,
    // Empty is not "no buttons": every button is then drawn with its registry default.
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * Phase 2 UX wave, Item 3: an optional premium icon per customer INLINE button, edited on
   * the Web Admin's «دکمه‌های ربات» page, section «دکمه‌های شیشه‌ای ربات», beside the style,
   * and nowhere else (it is not drawn on the settings page). Its own key, never a widening
   * of `bot.inline_buttons` (whose value an older release parses strictly).
   */
  {
    key: 'bot.inline_button_icons',
    description:
      'An optional premium (custom emoji) icon for each inline (glass) button a customer is ' +
      'shown, by the button\u2019s registry key: a Telegram custom emoji id, digits only. ' +
      'Telegram shows it before the button\u2019s text, one per button; the text itself is ' +
      'unchanged. It is sent only by a bot whose custom-emoji appearance test succeeded; any ' +
      'other bot draws the button without it, and a message Telegram refuses because of an ' +
      'icon is sent once more without the icons. A button this value does not name has no ' +
      'icon. Nothing a customer taps depends on it.',
    schema: inlineButtonIconsSchema,
    defaultValue: {},
    configures: null,
    // Empty is not "no buttons": every button is then drawn without an icon.
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: BUTTON_EMOJI_APPEARANCE_SETTING_KEY,
    description:
      'Independent premium text and keyboard modes plus explicit inline and category emoji overrides.',
    schema: buttonEmojiAppearanceSchema,
    defaultValue: DEFAULT_BUTTON_EMOJI_APPEARANCE,
    configures: null,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: CUSTOM_EMOJI_LIBRARY_SETTING_KEY,
    description: 'The tenant’s reusable Telegram custom emoji IDs, names and Unicode fallbacks.',
    schema: customEmojiLibrarySchema,
    defaultValue: [],
    configures: null,
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'bot.payment_method_appearance',
    description:
      'Per-method Telegram payment button style and premium icon, keyed by payment method. ' +
      'Omitted fields inherit the shared button configuration. A null icon hides it. ' +
      'This setting is independent of payment routing and gateway credentials.',
    schema: paymentMethodAppearancesSchema,
    defaultValue: {},
    configures: null,
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * UX Batch 01, item 2: each product category's own colour, edited on the Web Admin's
   * «🎨 ظاهر ربات» page, section «رنگ دسته‌بندی‌ها», and nowhere else (it is not drawn on the
   * settings page). Keyed by category id, so a category the operator creates appears there
   * with no change here, and a rename keeps its colour.
   */
  {
    key: 'bot.category_colors',
    description:
      'The colour of each product category’s button in the bot’s catalogue, by ' +
      'category id: default, primary (blue), success (green) or danger (red), the styles ' +
      'Telegram supports on an inline button. A category this value does not name is drawn ' +
      'with the style of the generic category button (bot.inline_buttons, catalog.category), ' +
      'and with no style when that has none. An id naming a deleted category is ignored. ' +
      'Only the look changes: a category button routes by its own callback data.',
    schema: categoryColorsSchema,
    defaultValue: {},
    configures: null,
    // Empty is not "no categories": every category is then drawn with the fallback.
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * Phase 2 UX wave, Item 2: each product category's optional decorations — a premium icon
   * BEFORE the name and an ordinary emoji AFTER it — edited on the Web Admin's «دسته‌بندی‌ها»
   * page and nowhere else (it is not drawn on the settings page). Keyed by category id, as
   * `bot.category_colors` is, so a rename keeps its icons and no table changes.
   */
  {
    key: 'bot.category_icons',
    description:
      'Optional decorations of each product category\u2019s button in the bot\u2019s catalogue, ' +
      'by category id. "before" is a Telegram custom emoji id (digits only), drawn as the ' +
      'button\u2019s premium icon: Telegram shows one, before the text, and only a bot whose ' +
      'custom-emoji appearance test succeeded sends it; it takes precedence over the generic ' +
      'category button\u2019s icon. "after" is an ordinary Unicode emoji appended to the ' +
      'name: Telegram cannot draw a premium emoji inside or after a button\u2019s text. A ' +
      'category this value does not name is drawn exactly as before; an id naming a deleted ' +
      'category is ignored. Only the look changes: a category button routes by its own ' +
      'callback data.',
    schema: categoryIconsSchema,
    defaultValue: {},
    configures: null,
    // Empty is not "no categories": every category is then drawn without decorations.
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * Phase 2 item 4: where the subscription QR is drawn on the tenant's QR background (the
   * `QR_BACKGROUND` media slot), edited on the Web Admin's «🎨 ظاهر ربات» page, section
   * «پس‌زمینهٔ QR», beside the background it places the code on, and nowhere else (it is not
   * drawn on the settings page). A write is refused while no background is stored, or when
   * the region does not lie inside it (`QrTemplateGuard`).
   */
  {
    key: 'delivery.qr_template',
    description:
      'Where the subscription QR is drawn on the tenant\u2019s QR background: the top-left ' +
      'corner (x, y) and side (size) of a square region in background pixels, and the white ' +
      'quiet zone around the code in whole modules (0 to 16; 0 is no margin, under 4 may scan ' +
      'less reliably). The code is drawn black on white, ' +
      'centred in the region at a whole number of pixels per module, never stretched; only ' +
      'its look changes, never what it encodes. Empty means no template: the plain QR. With ' +
      'no background stored, a region outside the background, or a link whose modules would ' +
      'be under 4 px in the region, the plain QR is sent instead.',
    schema: qrTemplateSettingSchema,
    defaultValue: null,
    configures: null,
    // Null is "no template": the plain QR, exactly as before this setting existed.
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * The trial's configuration. What a trial IS — whether it is offered, its traffic and its
   * hours — is each panel's own (`panel_trial_configs`, R1), and since F5 nothing else
   * switches it: the `trials` flag is retired, and a tenant is offered a trial exactly when
   * one of its panels has one enabled. What stays here is the customer's allowance, which
   * is not a property of any panel. The product key is retired and kept only so a stored
   * value keeps parsing.
   */
  {
    key: 'trial.product_id',
    description:
      'RETIRED (R1). This named the product a trial was issued as. A trial is now configured ' +
      'per panel — enabled, traffic and hours — on the panel\u2019s own screen, and is issued ' +
      'from no product at all. Migration 0142 copied a configured product\u2019s panel, ' +
      'traffic and duration onto that panel\u2019s trial configuration once; nothing reads ' +
      'this value since. It stays declared so a stored value keeps parsing, and it is not ' +
      'shown on the normal settings page.',
    schema: uuidV7Schema.nullable(),
    defaultValue: null,
    // It configures nothing now; saying otherwise would draw it beside the feature.
    configures: null,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    // Nothing reads it. `PLANNED` is the registry's only word for "stored and unread".
    consumer: 'PLANNED',
  },
  {
    key: 'trial.limit_per_customer',
    description:
      'How many trials each customer may take, across every panel. A trial whose service ' +
      'could not be created is given back and does not count. Zero means no trials — never ' +
      'unlimited (ADR-0015). Whether a trial is offered at all is decided per panel.',
    schema: z.number().int().min(TRIAL_LIMIT_MIN).max(TRIAL_LIMIT_MAX),
    // One. The number the research and the Phase 4 contract both assumed, and the only
    // default under which enabling a panel's trial cannot hand a customer more than a
    // tenant expected. Every panel's trial being off by default is what makes it safe.
    defaultValue: 1,
    // F5: the `trials` flag it configured is retired; a panel's own trial is the switch.
    configures: null,
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'miniapp.init_data_max_age_seconds',
    description:
      'Round 9, C5: how old a Telegram Mini App launch (its initData auth_date) may be when it ' +
      'is exchanged for a mini-app session, in seconds. Telegram signs initData once, when the ' +
      'customer opens the mini app; a signed launch older than this is refused and the ' +
      'customer reopens the mini app. Inert while the mini_app flag is off.',
    schema: z
      .number()
      .int()
      .min(MINIAPP_INIT_DATA_MAX_AGE_SECONDS_MIN)
      .max(MINIAPP_INIT_DATA_MAX_AGE_SECONDS_MAX),
    // An hour: long enough for a customer who opened the mini app and came back to it, short
    // enough that a copied launch is useless the same afternoon. At most a day.
    defaultValue: 3600,
    configures: 'mini_app',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'auto_renew.lead_hours',
    description:
      'Round 10, D1: how long before a service expires its automatic renewal is attempted, in ' +
      'hours. A customer who switched «تمدید خودکار» on for a service has it renewed from their ' +
      'wallet once the service is this close to its deadline; a wallet that does not cover it is ' +
      'told once, and a later pass before the deadline renews it if the wallet has been topped ' +
      'up. At least one hour (a sweep runs every fifteen minutes), at most a week. Inert while ' +
      'the service_auto_renew flag is off, which is the default.',
    schema: z.number().int().min(AUTO_RENEW_LEAD_HOURS_MIN).max(AUTO_RENEW_LEAD_HOURS_MAX),
    // A day: room for a customer told their wallet is short to top it up before the deadline.
    defaultValue: AUTO_RENEW_LEAD_HOURS_DEFAULT,
    configures: 'service_auto_renew',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * NEXA-OWNER-BATCH-1 PR-3: automatic deletion of finished services (`service_auto_delete`).
   * Each day count is measured from `services.state_since` (see `auto-delete.ts`); `0` switches
   * that cause off, and all three are `0` by default, so the flag alone deletes nothing.
   */
  {
    key: SERVICE_AUTO_DELETE_SETTING_KEYS.afterTrafficDays,
    description:
      'NEXA-OWNER-BATCH-1 PR-3: delete a service automatically this many days after it expired ' +
      'because its traffic ran out (traffic used reached its limit). 0 is off, the default. ' +
      'Counted from the moment this installation saw the service expire, never earlier. Inert ' +
      'while the service_auto_delete flag is off.',
    schema: z.number().int().min(AUTO_DELETE_DAYS_MIN).max(AUTO_DELETE_DAYS_MAX),
    defaultValue: 0,
    configures: 'service_auto_delete',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: SERVICE_AUTO_DELETE_SETTING_KEYS.afterTimeDays,
    description:
      'NEXA-OWNER-BATCH-1 PR-3: delete a service automatically this many days after it expired ' +
      'because its time ran out. 0 is off, the default. Counted from the moment this ' +
      'installation saw the service expire, never earlier. Inert while the service_auto_delete ' +
      'flag is off.',
    schema: z.number().int().min(AUTO_DELETE_DAYS_MIN).max(AUTO_DELETE_DAYS_MAX),
    defaultValue: 0,
    configures: 'service_auto_delete',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: SERVICE_AUTO_DELETE_SETTING_KEYS.afterSuspendDays,
    description:
      'NEXA-OWNER-BATCH-1 PR-3: delete a service automatically this many days after it became ' +
      'SUSPENDED. 0 is off, the default. Counted from the moment this installation saw it ' +
      'suspended, never earlier. Inert while the service_auto_delete flag is off.',
    schema: z.number().int().min(AUTO_DELETE_DAYS_MIN).max(AUTO_DELETE_DAYS_MAX),
    defaultValue: 0,
    configures: 'service_auto_delete',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: SERVICE_AUTO_DELETE_SETTING_KEYS.warnHours,
    description:
      'NEXA-OWNER-BATCH-1 PR-3: how long before an automatic deletion the customer is warned ' +
      'once, with a renew button, in hours. A service is never deleted sooner than this after ' +
      'its warning was raised. 0 sends no warning. Inert while the service_auto_delete flag is ' +
      'off.',
    schema: z.number().int().min(AUTO_DELETE_WARN_HOURS_MIN).max(AUTO_DELETE_WARN_HOURS_MAX),
    defaultValue: AUTO_DELETE_WARN_HOURS_DEFAULT,
    configures: 'service_auto_delete',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: SERVICE_AUTO_DELETE_SETTING_KEYS.maxPerMinute,
    description:
      'NEXA-OWNER-BATCH-1 PR-3: at most this many automatic deletions are planned per minute ' +
      'for one panel, through the provisioning queue, so a backlog drains slowly instead of in ' +
      'a burst. Inert while the service_auto_delete flag is off.',
    schema: z
      .number()
      .int()
      .min(AUTO_DELETE_MAX_PER_MINUTE_MIN)
      .max(AUTO_DELETE_MAX_PER_MINUTE_MAX),
    defaultValue: AUTO_DELETE_MAX_PER_MINUTE_DEFAULT,
    configures: 'service_auto_delete',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'miniapp.session_ttl_minutes',
    description:
      'Round 9, C5: how long one mini-app session lasts after it is minted, in minutes. One ' +
      'Telegram launch mints at most one session; when it lapses the customer reopens the mini ' +
      'app. Inert while the mini_app flag is off.',
    schema: z
      .number()
      .int()
      .min(MINIAPP_SESSION_TTL_MINUTES_MIN)
      .max(MINIAPP_SESSION_TTL_MINUTES_MAX),
    defaultValue: 60,
    configures: 'mini_app',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * R10 D5 (a): the `/start` captcha's three parameters. Read on every captcha turn; inert
   * while `start_captcha` is off.
   */
  {
    key: 'captcha.expiry_seconds',
    description:
      'How long one captcha question stays answerable, in seconds. An answer to an expired ' +
      'question is not counted: a new question is asked instead.',
    schema: z
      .number()
      .int()
      .min(START_CAPTCHA_EXPIRY_SECONDS_MIN)
      .max(START_CAPTCHA_EXPIRY_SECONDS_MAX),
    defaultValue: 300,
    configures: 'start_captcha',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'captcha.kind',
    description:
      'Which question a new customer is asked: MATH (a sum of two digits, the original), ' +
      'IMAGE_NUMBER (a picture with a 4-digit number to type), EMOJI (tap the named fruit or ' +
      'animal), WORD_NUMBER (a number written in words, four digit buttons) or RANDOM (one ' +
      'of those four for each new question). A question already pending keeps the kind it ' +
      'was asked with.',
    schema: z.enum(START_CAPTCHA_KINDS),
    defaultValue: 'MATH',
    configures: 'start_captcha',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'captcha.max_attempts',
    description:
      'How many wrong answers a new customer may give before a cooldown. The cooldown never ' +
      'blocks the customer: when it ends a new question is asked and the count starts again.',
    schema: z
      .number()
      .int()
      .min(START_CAPTCHA_MAX_ATTEMPTS_MIN)
      .max(START_CAPTCHA_MAX_ATTEMPTS_MAX),
    defaultValue: 3,
    configures: 'start_captcha',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'captcha.cooldown_seconds',
    description:
      'How long a new customer waits, in seconds, after using up their attempts, before a ' +
      'new question is asked.',
    schema: z
      .number()
      .int()
      .min(START_CAPTCHA_COOLDOWN_SECONDS_MIN)
      .max(START_CAPTCHA_COOLDOWN_SECONDS_MAX),
    defaultValue: 600,
    configures: 'start_captcha',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'services.link_rotation_cooldown_hours',
    description:
      'How long a customer must wait after rotating a service link before rotating it ' +
      "again, in hours. Counted from the customer's own rotations that succeeded. Inert " +
      'while the customer_link_rotation flag is off.',
    schema: z
      .number()
      .int()
      .min(LINK_ROTATION_COOLDOWN_HOURS_MIN)
      .max(LINK_ROTATION_COOLDOWN_HOURS_MAX),
    // A day. Long enough that a customer cannot drive panel calls at will, short enough
    // that a leaked link is replaced the same day it is noticed.
    defaultValue: 24,
    configures: 'customer_link_rotation',
    // Zero is refused by the schema: "no cooldown" is the abuse rule nobody decided
    // (docs/rickpanel-rotate-audit.md D1), not a value this key can hold.
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * The referral program's terms (`docs/wp9-referral-audit.md` F4, F5). All three are
   * inert while the `referrals` flag is off, which is the default, and the program is not
   * running until a rate is chosen as well: there is no default rate, because the only
   * number the research shows is a competitor's.
   */
  {
    key: 'referral.commission_percent',
    description:
      'The share of a referred customer\u2019s paid order credited to whoever referred them, ' +
      'in whole percent, rounded down. Empty means no rate has been chosen, and the program ' +
      'is not running: nobody is attributed and nothing is paid. A change applies to orders ' +
      'confirmed afterwards; a commission already promised keeps the rate it was promised at. ' +
      'Inert while the referrals flag is off.',
    schema: z
      .number()
      .int()
      .min(REFERRAL_COMMISSION_PERCENT_MIN)
      .max(REFERRAL_COMMISSION_PERCENT_MAX)
      .nullable(),
    defaultValue: null,
    configures: 'referrals',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'referral.commission_scope',
    description:
      'Which of a referred customer\u2019s paid orders earn their referrer a commission: only ' +
      'the first one, or every one. Recorded on each referral when it is made, so changing it ' +
      'governs people referred afterwards and never re-terms an existing referral. Inert ' +
      'while the referrals flag is off.',
    schema: referralCommissionScopeSchema,
    // The bounded one: a single commission per referral, whatever the customer does next.
    // A standing share of every order is a larger commitment and has to be chosen.
    defaultValue: 'FIRST_PAID_ORDER',
    configures: 'referrals',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'referral.minimum_order_amount',
    description:
      'The smallest order total that earns a referral commission, as an explicit amount and ' +
      'currency. An order below it earns nothing. Zero means no minimum. A minimum in a ' +
      'currency the order is not in earns nothing rather than being converted. Inert while ' +
      'the referrals flag is off.',
    // Non-negative for the reason `wallet.topup.minimum` is: zero is the only no-minimum
    // sentinel, and a negative floor would validate, store and read as a real one.
    schema: moneySchema.refine(
      (money) => BigInt(money.amountMinor) >= 0n,
      'A minimum order amount cannot be negative; zero means no minimum.',
    ),
    // Zero. `open-questions.md` O-9 wants a floor "on by default", and no evidence gives
    // an amount to put in it: the legacy installation's own floor is zero (CBR-016).
    // OQ-WP9-02.
    defaultValue: { amountMinor: '0', currency: 'IRT' },
    configures: 'referrals',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'wallet.topup.maximum',
    description:
      'The largest wallet top-up a customer may type, as an explicit amount and currency. ' +
      'Zero means no ceiling beyond the route\u2019s own maximum and the largest amount this ' +
      'system stores. A ceiling, because the amount is now TYPED rather than picked from ' +
      'presets, and a typed figure with a slipped digit is money a customer is asked to ' +
      'transfer.',
    schema: moneySchema.refine(
      (money) => BigInt(money.amountMinor) >= 0n,
      'A maximum top-up cannot be negative; zero means no ceiling.',
    ),
    defaultValue: { amountMinor: '0', currency: 'IRT' },
    // DISABLES, not UNLIMITED: the registry's UNLIMITED is a claim about the NUMBER zero,
    // and this key holds a Money whose zero amount switches the ceiling off.
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    configures: null,
    consumer: 'ACTIVE',
  },
  /*
   * The signup gift (docs/customer-ux-completion-audit.md §I). A flag with three
   * parameters, per the rule that a feature flag is a boolean and its parameters are
   * settings. The two shares must total 100 while the flag is on; the settings service's
   * change guard and the flag's own activation both refuse otherwise, so an operator
   * cannot store terms that pay out more or less than the total they typed.
   */
  {
    key: 'panels.balancing.strategy',
    description:
      'How automatic panel balancing ranks the eligible panels of a group once health has ' +
      'been compared: LEAST_USED puts the panel with the fewest occupied slots first; ' +
      'LOWEST_UTILISATION the smallest share of its cap (an uncapped panel after every ' +
      'capped one). Ties go to the product\u2019s own panel, then the lowest panel id.',
    schema: z.enum(PANEL_BALANCING_STRATEGIES),
    defaultValue: 'LEAST_USED',
    configures: 'panel_auto_balancing',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'referral.signup_gift.total',
    description:
      'The whole membership gift a valid referral produces, as an explicit amount and ' +
      'currency, split between the referrer and the new customer by the two share ' +
      'percents. Zero means no gift is paid even while the flag is on. Snapshotted on the ' +
      'gift row at the first claim, so both shares always come from one total.',
    schema: moneySchema.refine(
      (money) => BigInt(money.amountMinor) >= 0n,
      'A gift total cannot be negative; zero means no gift.',
    ),
    defaultValue: { amountMinor: '0', currency: 'IRT' },
    configures: 'referral_signup_gift',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'referral.signup_gift.referrer_percent',
    description:
      'The referrer\u2019s share of the membership gift, in whole percent. Must total 100 ' +
      'with referral.signup_gift.referred_percent while the flag is on.',
    schema: referralSignupGiftShareSchema,
    defaultValue: 50,
    configures: 'referral_signup_gift',
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'referral.signup_gift.referred_percent',
    description:
      'The new customer\u2019s share of the membership gift, in whole percent. Must total ' +
      '100 with referral.signup_gift.referrer_percent while the flag is on.',
    schema: referralSignupGiftShareSchema,
    defaultValue: 50,
    configures: 'referral_signup_gift',
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * R10 D5 (b): the referral-gift guard's three parameters. Read by the gift claim inside
   * its locked transaction and by the commission earner under the referrer's lock; inert
   * while `referral_abuse_guard` is off, which is today's behaviour byte for byte.
   */
  {
    key: 'referral.abuse.gift_unlock',
    description:
      'When a referral’s membership gift becomes claimable while the guard is on: at ' +
      'the attribution (as with the guard off), or only once the referred customer has a ' +
      'paid order that was delivered — the same delivery the purchase commission waits ' +
      'for. Both sides wait. Sides already paid stay paid; nothing is granted or taken back ' +
      'by a change.',
    schema: referralGiftUnlockModeSchema,
    defaultValue: 'ON_FIRST_PAID_PURCHASE',
    configures: 'referral_abuse_guard',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'referral.abuse.referrer_daily_gift_cap',
    description:
      'The most referrer shares of the membership gift one referrer is paid per local day ' +
      '(the tenant’s time zone and calendar). A share over the cap is not lost: it stays ' +
      'unclaimed and can be claimed the next day. The new customer’s own share is never ' +
      'capped. Empty means no cap.',
    schema: referralDailyCapSchema,
    defaultValue: null,
    configures: 'referral_abuse_guard',
    // Empty switches the cap off: there is no limit, and nothing waits for the next day.
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'referral.abuse.referrer_daily_commission_cap',
    description:
      'The most purchase commissions one referrer is credited per local day. A commission ' +
      'over the cap is never voided: it stays pending and is earned on a later day, by the ' +
      'same rule as any other. Empty means no cap.',
    schema: referralDailyCapSchema,
    defaultValue: null,
    configures: 'referral_abuse_guard',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * Package FX (round P): the central exchange-rate layer. Four keys parameterise the
   * `central_fx` flag; two more decide how the Stars route prices. All read by the FX
   * service and the payment core in the transaction that opens an attempt, so a change
   * touches only attempts opened after it — every attempt snapshots what it used.
   */
  {
    key: 'fx.primary_source',
    description:
      'The source whose figure is STORED when several enabled sources agree. Every enabled ' +
      'source is read (Round 6); this one only wins the tie. All sources quote the best BID ' +
      'of their USDT order book (the price a buyer pays the merchant), which is the side ' +
      'that never undercharges. Nobitex quotes Rial and the others Toman; the service converts ' +
      'to the sales currency exactly (one Toman is ten Rial).',
    schema: fxSourceSchema,
    defaultValue: 'NOBITEX',
    configures: 'central_fx',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'fx.fallback_source',
    description:
      'The source whose figure is stored when the primary is not among the agreeing ' +
      'sources. NONE, or the same source as the primary, means no second preference. It ' +
      'does NOT switch a source off: that is the per-source `fx.source_*_enabled` keys.',
    schema: fxFallbackSourceSchema,
    defaultValue: 'WALLEX',
    configures: 'central_fx',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'fx.source_nobitex_enabled',
    description:
      'Whether Nobitex is read at all. Off — the source is never called, whatever the ' +
      'primary and fallback say. For a source that answers 403 to this server’s address.',
    schema: z.boolean(),
    defaultValue: true,
    configures: 'central_fx',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'fx.source_wallex_enabled',
    description: 'Whether Wallex is read at all. Off — the source is never called.',
    schema: z.boolean(),
    defaultValue: true,
    configures: 'central_fx',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'fx.source_tabdeal_enabled',
    description:
      'Whether Tabdeal is read at all (mid of the best ask and best bid of USDT_IRT, Toman). Off — the source is never called.',
    schema: z.boolean(),
    defaultValue: true,
    configures: 'central_fx',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'fx.source_bitpin_enabled',
    description:
      'Whether Bitpin is read at all (last price of USDT_IRT, Toman). Off — the source is never called.',
    schema: z.boolean(),
    defaultValue: true,
    configures: 'central_fx',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'fx.source_ramzinex_enabled',
    description:
      'Whether Ramzinex is read at all (mid of buy and sell of pair 11, Rial, converted to Toman). Off by default: it is the fallback an operator switches on. Off — the source is never called.',
    schema: z.boolean(),
    defaultValue: false,
    configures: 'central_fx',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'fx.sanity_band_bps',
    description:
      'With three or more healthy sources, one further than this from the median of the ' +
      'others is left out of that refresh and logged once. Basis points: 200 is two percent. ' +
      'With only two healthy sources the three-percent agreement rule alone decides.',
    schema: z.number().int().min(FX_SANITY_BAND_BPS_MIN).max(FX_SANITY_BAND_BPS_MAX),
    defaultValue: FX_SANITY_BAND_BPS_DEFAULT,
    configures: 'central_fx',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'fx.min_agreeing_sources',
    description:
      'How many enabled, healthy sources must agree with each other (within three percent) ' +
      'before a rate is stored. Two by default: one source can be wrong, two independent ' +
      'ones rarely are in the same way. Fewer healthy sources than this store nothing unless ' +
      '`fx.accept_single_source` is on.',
    schema: z.number().int().min(FX_MIN_AGREEING_SOURCES_MIN).max(FX_MIN_AGREEING_SOURCES_MAX),
    defaultValue: FX_MIN_AGREEING_SOURCES_DEFAULT,
    configures: 'central_fx',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'fx.accept_single_source',
    description:
      'When exactly ONE source is healthy, store its rate anyway. Off — the default — the ' +
      'last stored rate keeps pricing until it is too old. On, a rate from one source is ' +
      'still refused when it is more than fifteen percent from the last good one, and an ' +
      'alert says only one source is active.',
    schema: z.boolean(),
    defaultValue: false,
    configures: 'central_fx',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'fx.fresh_ttl_seconds',
    description:
      'How long a fetched quote counts as FRESH. The worker refreshes a quote once it is ' +
      'older than this; a new attempt priced by a fresh quote records nothing unusual. ' +
      'FX_FRESH_TTL_SECONDS_MIN and _MAX in fx.ts bound it; the default is inside the ' +
      'brief’s 30–60 seconds.',
    schema: z.number().int().min(FX_FRESH_TTL_SECONDS_MIN).max(FX_FRESH_TTL_SECONDS_MAX),
    defaultValue: FX_FRESH_TTL_SECONDS_DEFAULT,
    configures: 'central_fx',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'fx.max_stale_seconds',
    description:
      'How old the last-known-good quote may be and still price a NEW foreign-denominated ' +
      'invoice while every source is down (recorded as stale use). Six hours by default. Past it, new invoices ' +
      'through a central-rate route are refused with a customer message; invoices already ' +
      'issued keep their own snapshot. Floored at fx.fresh_ttl_seconds at read time.',
    schema: z.number().int().min(FX_MAX_STALE_SECONDS_MIN).max(FX_MAX_STALE_SECONDS_MAX),
    defaultValue: FX_MAX_STALE_SECONDS_DEFAULT,
    configures: 'central_fx',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'stars.pricing_mode',
    description:
      'RETIRED (spec §8, Stars price from central FX only). This used to choose between the ' +
      'operator-set Toman per Star (FIXED_RATE) and the central USDT quote (CENTRAL_FX_RATIO). ' +
      'The Telegram Stars route is now priced by the central quote and stars.per_usdt only, ' +
      'so nothing reads this value. It stays declared so a stored value keeps parsing, it is ' +
      'not shown on the settings page, and a change to it is refused.',
    schema: starsPricingModeSchema,
    defaultValue: 'FIXED_RATE',
    // It configures nothing now; saying otherwise would draw it beside the feature.
    configures: null,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    // Nothing reads it. `PLANNED` is the registry's only word for "stored and unread".
    consumer: 'PLANNED',
  },
  {
    key: 'stars.per_usdt',
    description:
      'How many Telegram Stars one USDT buys, as a decimal with up to four fractional ' +
      'digits: the provider-side Star↔USD ratio, NOT an exchange rate. The Toman per Star ' +
      'is always derived from the central USDT quote divided by this ratio (spec §8); ' +
      'there is no manual Stars rate. Telegram publishes no canonical Star↔USDT merchant ' +
      'feed (OQ-FX-01), so this figure is entered once. Zero means not set: the Stars ' +
      'route cannot be switched on, and a new Stars invoice is refused. Cannot be cleared ' +
      'while the route is on. Snapshotted on every attempt; a change affects only attempts ' +
      'opened afterwards.',
    schema: starsPerUsdtSchema,
    defaultValue: '0',
    configures: 'central_fx',
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: 'panel.rickpanel.customer_blocks',
    description:
      'Allow customers with a service on this RickPanel to edit their own application restrictions.',
    schema: z.boolean(),
    defaultValue: false,
    configures: null,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
    scope: 'PANEL',
  },
  /*
   * Track 3 §2: a panel's connection-file caption («فایل‌های اتصال» on the panel's page).
   * PANEL-scoped: one value per panel, edited on that panel's page, never on Settings.
   */
  {
    key: 'panel.connection_files.caption_mode',
    description:
      'How this panel captions the connection files sent to a customer. PANEL_DEFAULT: the ' +
      "panel's own caption per file (bot.service.file_caption), the behaviour before this " +
      "key existed. CUSTOM: this panel's template (panel.connection_files.caption_template), " +
      'or the catalogue default bot.service.connection_files_caption when it stores none. ' +
      'NONE: no caption at all. Which files carry it is ' +
      'panel.connection_files.caption_placement.',
    schema: z.enum(CONNECTION_FILE_CAPTION_MODES),
    defaultValue: 'CUSTOM',
    configures: null,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
    scope: 'PANEL',
  },
  {
    key: 'panel.connection_files.caption_template',
    description:
      "This panel's own connection-file caption template, used when its caption mode is " +
      'CUSTOM. Stored RAW and rendered only at send time. It may name only ' +
      'CONNECTION_FILE_CAPTION_VARIABLES and is refused when blank, longer than Telegram\u2019s ' +
      '1024-unit caption bound, or naming any other variable ' +
      '(connectionFileCaptionTemplateIssues). Telegram formatting tags are allowed; every ' +
      'value is HTML-escaped as it is substituted and the result is read by the closed ' +
      'caption grammar, never by Telegram\u2019s HTML parser. Null means this panel stores no ' +
      'template and the catalogue default bot.service.connection_files_caption is used.',
    schema: z
      .string()
      .superRefine((body, context) => {
        for (const issue of connectionFileCaptionTemplateIssues(body)) {
          context.addIssue({
            code: 'custom',
            message:
              issue.kind === 'UNKNOWN_VARIABLE'
                ? `Unknown variable {${issue.token}}.`
                : issue.kind === 'TOO_LONG'
                  ? `At most ${issue.max} characters; this is ${issue.length}.`
                  : 'A caption template may not be blank.',
          });
        }
      })
      .nullable(),
    defaultValue: null,
    configures: null,
    // Null is an ordinary value: "no template of this panel's own, use the default".
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
    scope: 'PANEL',
  },
  {
    key: 'panel.connection_files.caption_placement',
    description:
      "Which of this panel's connection files carry the caption: LAST_FILE (the last file " +
      'of the delivery only, so an album shows one caption under it) or EVERY_FILE. Applies ' +
      'to every caption mode; NONE has nothing to place.',
    schema: z.enum(CONNECTION_FILE_CAPTION_PLACEMENTS),
    defaultValue: 'LAST_FILE',
    configures: null,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
    scope: 'PANEL',
  },
  /*
   * NEXA v095 PR-4 B: the numbers a phone verification accepts. Drawn beside the
   * phone_verification feature; read on every verification, whatever the feature's state,
   * because a payment route's verified-phone rule verifies numbers with the feature off too.
   */
  {
    key: PHONE_ALLOWED_NUMBERS_SETTING_KEY,
    description:
      'Which phone numbers a customer\u2019s own-contact verification accepts: ALL (any number ' +
      'Telegram reports for the customer\u2019s own account) or IRAN_ONLY (only +98 numbers; ' +
      'the number is normalised first, so 98\u2026 and 0098\u2026 are +98). Applies to every ' +
      'verification — the bot-wide phone_verification gate, a payment route\u2019s verified-phone ' +
      'rule and the mini app. A number verified before a change keeps its verification.',
    schema: z.enum(PHONE_ALLOWED_NUMBERS),
    // Nothing changes for an existing installation.
    defaultValue: 'ALL',
    configures: 'phone_verification',
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * NEXA v096 PR-1: the import's demotion cap. Read by the importer at an apply whose fresh
   * panel read demoted approved adoptable services; owner-only (`OWNER_ONLY_SETTING_KEYS`).
   */
  {
    key: LEGACY_IMPORT_DEMOTION_CAP_SETTING_KEYS.minServices,
    description:
      'Legacy import: the fewest approved adoptable services an apply may demote (an account ' +
      'the live panel deleted or expired since the approved dry run, imported as an ended ' +
      'service or held for review) and still continue. The cap is the larger of this and ' +
      'legacy_import.apply_demotion_cap_basis_points of the approved adoptable services; ' +
      'above it the apply refuses DRY_RUN_MISMATCH before any write. 0 leaves only the ' +
      `share. Between 0 and ${String(LEGACY_IMPORT_DEMOTION_CAP_MIN_SERVICES_MAX)}.`,
    schema: z.number().int().min(0).max(LEGACY_IMPORT_DEMOTION_CAP_MIN_SERVICES_MAX),
    defaultValue: LEGACY_IMPORT_DEMOTION_CAP_MIN_SERVICES_DEFAULT,
    configures: null,
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: LEGACY_IMPORT_DEMOTION_CAP_SETTING_KEYS.basisPoints,
    description:
      'Legacy import: the share of the approved adoptable services an apply may demote, in ' +
      'basis points (50 = 0.5 %), rounded down. The cap is the larger of this share and ' +
      'legacy_import.apply_demotion_cap_min_services. 0 leaves only the minimum. Between 0 ' +
      `and ${String(LEGACY_IMPORT_DEMOTION_CAP_BASIS_POINTS_MAX)}.`,
    schema: z.number().int().min(0).max(LEGACY_IMPORT_DEMOTION_CAP_BASIS_POINTS_MAX),
    defaultValue: LEGACY_IMPORT_DEMOTION_CAP_BASIS_POINTS_DEFAULT,
    configures: null,
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  /*
   * NEXA v096 PR-2: the apply's adoption concurrency per panel. Read by the importer once per
   * apply; owner-only (`OWNER_ONLY_SETTING_KEYS`).
   */
  {
    key: LEGACY_IMPORT_ADOPTION_CONCURRENCY_SETTING_KEY,
    description:
      'Legacy import: how many live-panel accounts an apply adopts at once on one panel. ' +
      'Each adoption is still its own transaction; the panel row lock still serialises their ' +
      'writes, so this only overlaps their reads. No panel is contacted by an adoption (the ' +
      'apply reads each panel once). 1 adopts one at a time. Between 1 and ' +
      `${String(LEGACY_IMPORT_ADOPTION_CONCURRENCY_MAX)}.`,
    schema: z.number().int().min(1).max(LEGACY_IMPORT_ADOPTION_CONCURRENCY_MAX),
    defaultValue: LEGACY_IMPORT_ADOPTION_CONCURRENCY_DEFAULT,
    configures: null,
    zeroMeaning: 'NOT_APPLICABLE',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  // Reseller-phase PR-6 (§5.9): a dedicated hosted bot for a reseller, paid monthly from the
  // wallet. Read on the INSTALLATION tenant only; owner-only to write (`OWNER_ONLY_SETTING_KEYS`).
  {
    key: RESELLER_BOT_MONTHLY_FEE_SETTING_KEY,
    description:
      'The monthly fee a reseller pays from their wallet for a dedicated hosted bot, as an ' +
      'explicit amount and currency. Zero (the default) means the dedicated bot is not offered: ' +
      'the reseller screen says so and no request can be filed. A request snapshots the fee when ' +
      'it is filed and is charged that figure, at approval and at every renewal. Read on the ' +
      'installation tenant only.',
    schema: moneySchema
      .refine(
        (money) => BigInt(money.amountMinor) >= 0n,
        'A monthly fee cannot be negative; zero means the dedicated bot is not offered.',
      )
      .refine(
        (money) => BigInt(money.amountMinor) <= PAYMENT_AMOUNT_MAX_MINOR,
        `A monthly fee must be at most ${PAYMENT_AMOUNT_MAX_MINOR.toString()} minor units.`,
      ),
    defaultValue: { amountMinor: '0', currency: 'IRT' },
    configures: null,
    zeroMeaning: 'DISABLES',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
  {
    key: RESELLER_BOT_GRACE_DAYS_SETTING_KEY,
    description:
      'How many days a dedicated bot keeps running after its monthly fee falls due while the ' +
      'reseller wallet cannot cover it. The reseller is told once a day; when the days end ' +
      'unpaid the hosted bot is stopped (its data is kept) and resumes when the fee is paid. ' +
      `Zero stops it on the first unpaid run. Between 0 and ${String(RESELLER_BOT_GRACE_DAYS_MAX)}.`,
    schema: z.number().int().min(0).max(RESELLER_BOT_GRACE_DAYS_MAX),
    defaultValue: RESELLER_BOT_GRACE_DAYS_DEFAULT,
    configures: null,
    zeroMeaning: 'LITERAL',
    mutability: 'RUNTIME',
    classification: 'PUBLIC',
    consumer: 'ACTIVE',
  },
] as const satisfies readonly SettingDefinition[];

export type SettingKey = (typeof SETTINGS)[number]['key'];

export const SETTING_KEYS: readonly SettingKey[] = SETTINGS.map((s) => s.key as SettingKey);

const SETTING_BY_KEY = new Map<string, SettingDefinition>(SETTINGS.map((s) => [s.key, s]));

export function settingDefinition(key: SettingKey): SettingDefinition {
  const found = SETTING_BY_KEY.get(key);
  if (!found) {
    throw new Error(`Unknown setting key: ${key}. Settings are a frozen contract.`);
  }
  return found;
}

/** Unknown keys fail closed: this is the only way to widen a string into a key. */
export function isSettingKey(value: string): value is SettingKey {
  return SETTING_BY_KEY.has(value);
}

/** Where a value of `key` lives: `TENANT` unless the key declares `PANEL`. */
export function settingScope(key: SettingKey): SettingScope {
  return settingDefinition(key).scope ?? 'TENANT';
}

/** The keys whose values are per tenant — what the tenant settings surface lists. */
export const TENANT_SETTING_KEYS: readonly SettingKey[] = SETTING_KEYS.filter(
  (key) => settingScope(key) === 'TENANT',
);

/** The keys whose values are per panel — what a panel's settings surface lists. */
export const PANEL_SETTING_KEYS: readonly SettingKey[] = SETTING_KEYS.filter(
  (key) => settingScope(key) === 'PANEL',
);

/**
 * Where a panel-scoped value came from: the registry default, or a row for THIS panel.
 * There is no tenant-wide layer between them — a panel key has no tenant value.
 */
export const PANEL_SETTING_SOURCES = ['DEFAULT', 'PANEL'] as const;
export type PanelSettingSource = (typeof PANEL_SETTING_SOURCES)[number];

/**
 * Where a resolved value came from.
 *
 * Returned with every read. `docs/conventions.md` requires that a settings
 * surface can state its value, its resolved source and what zero means; the
 * absence of a tenant row is the answer to the second, and it is not stored as a
 * flag beside the value where the two could disagree.
 */
export const SETTING_SOURCES = ['DEFAULT', 'TENANT'] as const;
export type SettingSource = (typeof SETTING_SOURCES)[number];

/**
 * Parses a stored or submitted value against its declaration.
 *
 * Returns the parsed value or the issue paths — never a coerced value, and never
 * a partial write. Exported from the frozen package so the web editor and the
 * service validate identically.
 */
export function parseSettingValue(
  key: SettingKey,
  value: unknown,
): { ok: true; value: unknown } | { ok: false; issues: string[] } {
  const result = settingDefinition(key).schema.safeParse(value);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) =>
      issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
    ),
  };
}

/**
 * The inclusive whole-number range a numeric setting accepts, read from its own schema.
 *
 * For the admin's numeric field, which states the range beside the input (WP-A1). Read
 * from the declaration rather than retyped in the web, for the reason
 * `sales.order_expiry_minutes` gives for using the contract's own constants: two copies of
 * a bound drift, and a field that tells an operator "5 to 60" while the server enforces
 * something else is the setting surface lying about what it will accept.
 *
 * A nullable number is unwrapped: null is its "not set" state, not a bound. An exclusive
 * bound (`.positive()`) is reported as the first integer the schema accepts, by asking the
 * schema rather than by reading how it spells the bound.
 *
 * `null` for a key whose value is not a number, and for one with no declared ceiling (a
 * topic id is bounded only by the safe-integer range, which is not a range an operator can
 * use). Presentation only: the server validates every write against the schema whatever
 * this returns.
 */
export function settingIntegerRange(
  key: SettingKey,
): { readonly min: number; readonly max: number } | null {
  let schema: z.ZodType = settingDefinition(key).schema;
  if (schema instanceof z.ZodNullable) schema = schema.unwrap() as z.ZodType;
  if (!(schema instanceof z.ZodNumber)) return null;
  const { minValue, maxValue } = schema;
  if (minValue === null || maxValue === null) return null;
  const min = schema.safeParse(minValue).success ? minValue : minValue + 1;
  const max = schema.safeParse(maxValue).success ? maxValue : maxValue - 1;
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) return null;
  if (min <= Number.MIN_SAFE_INTEGER + 1 || max >= Number.MAX_SAFE_INTEGER - 1) return null;
  return { min, max };
}
