import { useState, type ReactNode } from 'react';
import { OpsActionDrawer } from './ops-drawer';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  SUPPORT_AI_AUTO_MIN_CONFIDENCES,
  SUPPORT_AI_LIMITS,
  SUPPORT_AI_MODES,
  SUPPORT_AI_PROVIDERS,
  SUPPORT_AI_SAFE_TOPICS,
  supportAiConfigIsRestrictive,
  SUPPORT_AI_SETTLE_DELAY_MAX_SECONDS,
  SUPPORT_AI_SETTLE_DELAY_MIN_SECONDS,
  supportAiConfigSaveSchema,
  type SupportAiBreakerState,
  type SupportAiConfigRead,
  type SupportAiConfigSave,
  type SupportAiConfigResponse,
  type SupportAiCredentialView,
  type SupportAiMode,
  type SupportAiOperation,
  type SupportAiOutcomeKind,
  type SupportAiProvider,
  type SupportAiProviderStep,
  type SupportAiSafeTopic,
  type SupportAiTestResponse,
  type SupportAiUsageResponse,
} from '@nexa/contracts';
import {
  ApiError,
  deleteSupportAiCredential,
  fetchSupportAiConfig,
  fetchSupportAiUsage,
  saveSupportAiConfig,
  setSupportAiCredential,
  testSupportAiProvider,
} from '../api/client';
import { formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import {
  CardRows,
  SettingRow,
  SettingsSection,
  StickySaveBar,
  SwitchSettingRow,
} from '../ui/redesign';
import { useSubmissionKey } from '../submission-key';
import { messageFor } from './settings';
import {
  Badge,
  Banner,
  Card,
  ConfirmDialog,
  DataTable,
  Disclosure,
  Empty,
  Field,
  KV,
  Ltr,
  Num,
  PageHead,
  StateSwitch,
  useToast,
  useUnsavedChanges,
  type Column,
  type Tone,
  SecretInput,
} from '../ui/kit';
import { Icon } from '../ui/icons';
import { TicketAiSwitchCard } from './support-ai-tickets-card';
import {
  FAILURE_CLASS_ACTIONS,
  FAILURE_CLASS_LABELS,
  TEST_CHECK_LABELS,
  TEST_RESULT_LABELS,
  TEST_RESULT_TONES,
  failureParticulars,
} from './support-ai-failure';
import { ErrorRef } from '../ui/technical-details';
import { ReadinessCard } from './support-ai-readiness';
import {
  supportUsageEstimate,
  SUPPORT_AI_KNOWN_MODELS,
  SUPPORT_AI_OTHER_MODEL,
} from './support-ai-models';
import { TestConsoleCard } from './support-ai-console';
import { SupportAiPriceCard } from './support-ai-prices';

/**
 * TB4 — the support AI's settings (ADR-0034 §8): the mode, the provider chain, the bounds,
 * each provider's key and connection test, and thirty days of usage.
 *
 * Nothing here decides anything. The server charges `support_ai.configure` for every read
 * and write, and ENTERING automatic replies additionally `support_ai.auto_reply`; the
 * `mayAutoReply` prop only decides whether a hint is drawn, and the server's refusal is
 * what the operator is shown when it is missing.
 *
 * A key is SET, never read back (ADR-0023). The page holds a typed key only in a password
 * field until it is sent, clears it on success, and renders nothing about a stored key but
 * its set-at timestamp, its region and its test state. There is no masked stand-in: a
 * `********` could be resubmitted as the real key.
 */

export const SUPPORT_AI_MODE_LABELS: Readonly<Record<SupportAiMode, WebKey>> = {
  OFF: 'web.sai_mode_off',
  ASSIST_ONLY: 'web.sai_mode_assist_only',
  AUTO_REPLY_SAFE: 'web.sai_mode_auto_reply_safe',
};

const MODE_EXPLAINED: Readonly<Record<SupportAiMode, WebKey>> = {
  OFF: 'web.sai_mode_off_hint',
  ASSIST_ONLY: 'web.sai_mode_assist_only_hint',
  AUTO_REPLY_SAFE: 'web.sai_mode_auto_reply_safe_hint',
};

/**
 * Phase 4 PR-5: what choosing a mode MEANS - who answers the customer, what is spent, and what
 * the AI can never do - drawn under each radio so the owner reads it before choosing.
 */
const MODE_CONSEQUENCES: Readonly<Record<SupportAiMode, WebKey>> = {
  OFF: 'web.sai_mode_off_consequence',
  ASSIST_ONLY: 'web.sai_mode_assist_only_consequence',
  AUTO_REPLY_SAFE: 'web.sai_mode_auto_reply_safe_consequence',
};

const MODE_TONES: Readonly<Record<SupportAiMode, Tone>> = {
  OFF: 'neutral',
  ASSIST_ONLY: 'info',
  AUTO_REPLY_SAFE: 'warn',
};

export const SUPPORT_AI_PROVIDER_LABELS: Readonly<Record<SupportAiProvider, WebKey>> = {
  OPENAI: 'web.sai_provider_openai',
  ANTHROPIC: 'web.sai_provider_anthropic',
  ZAI: 'web.sai_provider_zai',
  GOOGLE: 'web.sai_provider_google',
};

export const OUTCOME_LABELS: Readonly<Record<SupportAiOutcomeKind, WebKey>> = {
  OK: 'web.sai_outcome_ok',
  RATE_LIMITED: 'web.sai_outcome_rate_limited',
  AUTH_FAILED: 'web.sai_outcome_auth_failed',
  TEMPORARY: 'web.sai_outcome_temporary',
  INVALID_OUTPUT: 'web.sai_outcome_invalid_output',
  REFUSED_BY_PROVIDER: 'web.sai_outcome_refused',
  TIMEOUT: 'web.sai_outcome_timeout',
};

export const OUTCOME_TONES: Readonly<Record<SupportAiOutcomeKind, Tone>> = {
  OK: 'ok',
  RATE_LIMITED: 'warn',
  AUTH_FAILED: 'danger',
  TEMPORARY: 'warn',
  INVALID_OUTPUT: 'danger',
  REFUSED_BY_PROVIDER: 'danger',
  TIMEOUT: 'warn',
};

export const OPERATION_LABELS: Readonly<Record<SupportAiOperation, WebKey>> = {
  CONNECTION_TEST: 'web.sai_operation_connection_test',
  ASSIST_DRAFT: 'web.sai_operation_assist_draft',
  AUTO_DECISION: 'web.sai_operation_auto_decision',
  SUMMARY: 'web.sai_operation_summary',
  LEARNING_EXTRACT: 'web.sai_operation_learning_extract',
  TEST_CONSOLE: 'web.sai_operation_test_console',
};

type Region = 'INTERNATIONAL' | 'CHINA';
/** TB10: the breaker as the server derived it at the read; the words say what it does. */
export const BREAKER_LABELS: Readonly<Record<SupportAiBreakerState, WebKey>> = {
  CLOSED: 'web.sai_breaker_closed',
  OPEN: 'web.sai_breaker_open',
  HALF_OPEN: 'web.sai_breaker_half_open',
};

const BREAKER_TONES: Readonly<Record<SupportAiBreakerState, Tone>> = {
  CLOSED: 'ok',
  OPEN: 'warn',
  HALF_OPEN: 'info',
};

const REGIONS: readonly Region[] = ['INTERNATIONAL', 'CHINA'];
const REGION_LABELS: Readonly<Record<Region, WebKey>> = {
  INTERNATIONAL: 'web.sai_region_international',
  CHINA: 'web.sai_region_china',
};

/** The refusals this page can name better than the server's English sentence. */
const FAULTS: Readonly<Record<string, WebKey>> = {
  'support_ai.version_conflict': 'web.sai_fault_conflict',
  'support_ai.credential_missing': 'web.sai_fault_credential_missing',
  'support_ai.unknown_provider': 'web.sai_fault_unknown_provider',
  'support_ai.region_not_applicable': 'web.sai_fault_region',
  'platform.idempotency_payload_mismatch': 'web.sai_fault_retry',
  'support_ai.test_too_soon': 'web.sai_fault_test_too_soon',
  'support_ai.test_price_unverified': 'web.sai_generation_budget_price',
  'support_ai.test_budget_unavailable': 'web.sai_generation_budget_limits',
  'support_ai.auto_topics_required': 'web.sai_fault_auto_topics_required',
  'support_ai.test_console_off': 'web.sai_fault_test_console_off',
  'support_ai.test_console_replay': 'web.sai_fault_test_console_replay',
  'users.not_found': 'web.sai_fault_customer_not_found',
};

/**
 * A refusal in Persian. The guard names the permission it lacked in `details`, so a save
 * refused for `support_ai.auto_reply` says THAT — the operator holds `configure` (or the
 * page would not have loaded) and a bare «no permission» would read as a broken page.
 */
export function supportAiFault(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403 && error.details?.['permission'] === 'support_ai.auto_reply') {
      return t('web.sai_fault_auto_reply');
    }
    const key = FAULTS[error.code];
    if (key !== undefined) return t(key);
  }
  return messageFor(error);
}

function Dash() {
  return <span className="faint">—</span>;
}

// ---------------------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------------------

export function SupportAiPage({
  denied,
  mayAutoReply,
  mayManagePrices = false,
  maySearchCustomers = false,
}: {
  denied: boolean;
  mayAutoReply: boolean;
  mayManagePrices?: boolean;
  /** `users.view` and `users.search`: the test console may pick a real customer. */
  maySearchCustomers?: boolean;
}) {
  const config = useQuery({
    queryKey: ['support-ai-config'],
    queryFn: fetchSupportAiConfig,
    enabled: !denied,
  });
  const data = denied ? undefined : config.data;
  const blockedGeneration =
    data?.generationBudgetReadiness?.filter(({ status }) => status !== 'READY') ?? [];
  return (
    <>
      <PageHead
        title={t('web.sai_title')}
        // Demo parity (DIFFS support-ai #3): the mode is a pill on the controls' side — not a
        // chip beside the title. The intro that used to be a subtitle is a fold under the cards.
        actions={
          data === undefined ? undefined : (
            <Badge tone={MODE_TONES[data.config.mode]}>
              {t(SUPPORT_AI_MODE_LABELS[data.config.mode])}
            </Badge>
          )
        }
      />
      <StateSwitch query={config} denied={denied}>
        {data !== undefined && (
          <div className="stack">
            {data.chainUnavailable && (
              <Banner tone="danger" title={t('web.sai_chain_unavailable')}>
                <p>{t('web.sai_chain_unavailable_hint')}</p>
              </Banner>
            )}
            {blockedGeneration.length > 0 && (
              <Banner tone="warn" title={t('web.sai_generation_budget_preflight')}>
                <ul>
                  {blockedGeneration.map(({ provider, model, status }) => (
                    <li key={`${provider}/${model}`}>
                      <bdi>{`${provider} · ${model}`}</bdi>{' '}
                      {status === 'MODEL_UNVERIFIED'
                        ? t('web.sai_generation_budget_model')
                        : status === 'PRICE_UNVERIFIED'
                          ? t('web.sai_generation_budget_price')
                          : t('web.sai_generation_budget_limits')}
                    </li>
                  ))}
                </ul>
              </Banner>
            )}
            {/* Cards side by side at one height, row by row (the configuration beside what it
                needs to be ready; the credentials beside the ticket switch); the wide cards
                — the test console and the usage table — a row each. */}
            <CardRows
              rows={[
                {
                  key: 'config',
                  main: <ConfigCard response={data} mayAutoReply={mayAutoReply} />,
                  side: <ReadinessCard config={data} />,
                },
                {
                  key: 'credentials',
                  main: <CredentialsCard response={data} />,
                  side: (
                    <TicketAiSwitchCard
                      automatic={data.config.mode === 'AUTO_REPLY_SAFE'}
                      mayEdit={mayAutoReply}
                    />
                  ),
                },
                {
                  key: 'test',
                  main: (
                    <TestConsoleCard
                      mode={data.config.mode}
                      maySearchCustomers={maySearchCustomers}
                    />
                  ),
                },
                // The usage table needs the width: a row of its own.
                { key: 'usage', main: <UsageCard /> },
                ...(mayManagePrices
                  ? [
                      {
                        key: 'prices',
                        main: <SupportAiPriceCard providerLabels={SUPPORT_AI_PROVIDER_LABELS} />,
                      },
                    ]
                  : []),
              ]}
            />
            <Disclosure size="sm" summary={t('web.sai_about_fold')}>
              <p className="muted small">{t('web.sai_intro')}</p>
            </Disclosure>
          </div>
        )}
      </StateSwitch>
    </>
  );
}

// ---------------------------------------------------------------------------------------
// The configuration
// ---------------------------------------------------------------------------------------

interface StepDraft {
  readonly provider: SupportAiProvider | '';
  readonly model: string;
}

/** The form's state: numbers as the operator typed them, steps possibly half-filled. */
interface ConfigDraft {
  readonly mode: SupportAiMode;
  readonly primary: StepDraft;
  readonly fallbacks: readonly StepDraft[];
  readonly visionEnabled: boolean;
  readonly timeoutMs: string;
  readonly maxOutputChars: string;
  readonly sessionReplyBudget: string;
  readonly maxAutoRepliesPerHour: string;
  readonly maxConsecutiveClarifyingQuestions: string;
  readonly cooldownSeconds: string;
  readonly settleDelaySeconds: string;
  readonly toneInstructions: string;
  /**
   * The automatic-reply allowlist and confidence floor. Carried through the draft so a save
   * of ANY other field sends them back as they were: a form that omitted them let the
   * contract's defaults (none, HIGH) silently reset what the owner had configured.
   */
  readonly autoTopics: readonly SupportAiSafeTopic[];
  readonly autoMinConfidence: SupportAiAutoMinConfidence;
  /**
   * Review of PR #241 (rolling deploy): the A1 limits an OLDER replica did not send. Drawn
   * empty rather than as "undefined", and left out of the save while still empty, so the
   * server keeps what it stores. A newer replica always sends both.
   */
  readonly absent: readonly ('sessionReplyBudget' | 'maxAutoRepliesPerHour')[];
  /** The retired per-epoch limit an older replica requires on a save, echoed back unchanged. */
  readonly retiredMaxConsecutiveReplies: number | null;
}

type SupportAiAutoMinConfidence = (typeof SUPPORT_AI_AUTO_MIN_CONFIDENCES)[number];

/** One `web.sai_auto_topic_*` label per safe topic: the page never draws the enum. */
export const SAI_AUTO_TOPIC_LABELS: Readonly<Record<SupportAiSafeTopic, WebKey>> = {
  CONNECTION_TROUBLESHOOTING: 'web.sai_auto_topic_connection_troubleshooting',
  APP_SETUP: 'web.sai_auto_topic_app_setup',
  SUBSCRIPTION_UPDATE: 'web.sai_auto_topic_subscription_update',
  SERVICE_INFO: 'web.sai_auto_topic_service_info',
  TRAFFIC_AND_EXPIRY: 'web.sai_auto_topic_traffic_and_expiry',
  PLAN_INFO: 'web.sai_auto_topic_plan_info',
  KNOWN_ERROR: 'web.sai_auto_topic_known_error',
  GREETING: 'web.sai_auto_topic_greeting',
  PURCHASE_INFO: 'web.sai_auto_topic_purchase_info',
  RENEWAL_INFO: 'web.sai_auto_topic_renewal_info',
  ADDON_INFO: 'web.sai_auto_topic_addon_info',
  TRIAL_INFO: 'web.sai_auto_topic_trial_info',
  LOCATION_INFO: 'web.sai_auto_topic_location_info',
  SPEED_QUALITY: 'web.sai_auto_topic_speed_quality',
  GET_SUBSCRIPTION_LINK: 'web.sai_auto_topic_get_subscription_link',
  PAYMENT_HOWTO: 'web.sai_auto_topic_payment_howto',
  POLICY_REFUSAL: 'web.sai_auto_topic_policy_refusal',
};

export const SAI_AUTO_MIN_CONFIDENCE_LABELS: Readonly<Record<SupportAiAutoMinConfidence, WebKey>> =
  {
    HIGH: 'web.assist_confidence_high',
    MEDIUM: 'web.assist_confidence_medium',
  };

type NumericField =
  | 'timeoutMs'
  | 'maxOutputChars'
  | 'sessionReplyBudget'
  | 'maxAutoRepliesPerHour'
  | 'maxConsecutiveClarifyingQuestions'
  | 'cooldownSeconds'
  | 'settleDelaySeconds';

const NUMERIC_FIELDS: readonly {
  field: NumericField;
  label: WebKey;
  /** What the field means, drawn before its range. */
  help?: WebKey;
  min: number;
  max: number;
}[] = [
  {
    field: 'timeoutMs',
    label: 'web.sai_timeout_ms',
    help: 'web.sai_timeout_ms_hint',
    min: SUPPORT_AI_LIMITS.timeoutMs.min,
    max: SUPPORT_AI_LIMITS.timeoutMs.max,
  },
  {
    field: 'maxOutputChars',
    label: 'web.sai_max_output_chars',
    help: 'web.sai_max_output_chars_hint',
    min: SUPPORT_AI_LIMITS.maxOutputChars.min,
    max: SUPPORT_AI_LIMITS.maxOutputChars.max,
  },
  {
    field: 'sessionReplyBudget',
    label: 'web.sai_session_reply_budget',
    help: 'web.sai_session_reply_budget_hint',
    min: SUPPORT_AI_LIMITS.sessionReplyBudget.min,
    max: SUPPORT_AI_LIMITS.sessionReplyBudget.max,
  },
  {
    field: 'maxAutoRepliesPerHour',
    label: 'web.sai_max_auto_replies_per_hour',
    help: 'web.sai_max_auto_replies_per_hour_hint',
    min: SUPPORT_AI_LIMITS.maxAutoRepliesPerHour.min,
    max: SUPPORT_AI_LIMITS.maxAutoRepliesPerHour.max,
  },
  {
    field: 'maxConsecutiveClarifyingQuestions',
    label: 'web.sai_max_consecutive_clarifying',
    help: 'web.sai_max_consecutive_clarifying_hint',
    min: SUPPORT_AI_LIMITS.maxConsecutiveClarifyingQuestions.min,
    max: SUPPORT_AI_LIMITS.maxConsecutiveClarifyingQuestions.max,
  },
  {
    field: 'cooldownSeconds',
    label: 'web.sai_cooldown_seconds',
    help: 'web.sai_cooldown_seconds_hint',
    min: SUPPORT_AI_LIMITS.cooldownSeconds.min,
    max: SUPPORT_AI_LIMITS.cooldownSeconds.max,
  },
  {
    field: 'settleDelaySeconds',
    label: 'web.sai_settle_delay_seconds',
    help: 'web.sai_settle_delay_seconds_hint',
    min: SUPPORT_AI_SETTLE_DELAY_MIN_SECONDS,
    max: SUPPORT_AI_SETTLE_DELAY_MAX_SECONDS,
  },
];

function toStepDraft(step: SupportAiProviderStep | null): StepDraft {
  return step === null ? { provider: '', model: '' } : { ...step };
}

function toDraft(config: SupportAiConfigRead): ConfigDraft {
  return {
    mode: config.mode,
    primary: toStepDraft(config.primary),
    fallbacks: config.fallbacks.map(toStepDraft),
    visionEnabled: config.visionEnabled,
    timeoutMs: String(config.timeoutMs),
    maxOutputChars: String(config.maxOutputChars),
    sessionReplyBudget:
      config.sessionReplyBudget === undefined ? '' : String(config.sessionReplyBudget),
    maxAutoRepliesPerHour:
      config.maxAutoRepliesPerHour === undefined ? '' : String(config.maxAutoRepliesPerHour),
    maxConsecutiveClarifyingQuestions: String(config.maxConsecutiveClarifyingQuestions),
    cooldownSeconds: String(config.cooldownSeconds),
    settleDelaySeconds: String(config.settleDelaySeconds),
    toneInstructions: config.toneInstructions,
    // In the contract's order, whatever order the server stored: the toggle rebuilds the list
    // in that order, and the dirty check compares arrays, so ticking a box off and on again
    // must land on exactly what was loaded.
    autoTopics: SUPPORT_AI_SAFE_TOPICS.filter((topic) => config.autoTopics.includes(topic)),
    autoMinConfidence: config.autoMinConfidence,
    absent: (['sessionReplyBudget', 'maxAutoRepliesPerHour'] as const).filter(
      (field) => config[field] === undefined,
    ),
    retiredMaxConsecutiveReplies: config.maxConsecutiveReplies ?? null,
  };
}

function toNumber(raw: string): number {
  return /^\d+$/u.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
}

/** An A1 limit the server did not send, still untouched, is not sent back (rolling deploy). */
function omitIfAbsent(draft: ConfigDraft, field: ConfigDraft['absent'][number]) {
  return draft.absent.includes(field) && draft[field].trim() === ''
    ? {}
    : { [field]: toNumber(draft[field]) };
}

/** What the form would send. The contract's own schema judges it before anything leaves. */
function fromDraft(draft: ConfigDraft): unknown {
  const step = (value: StepDraft) =>
    value.provider === '' ? null : { provider: value.provider, model: value.model };
  return {
    mode: draft.mode,
    primary: step(draft.primary),
    fallbacks: draft.fallbacks.map(step),
    visionEnabled: draft.visionEnabled,
    timeoutMs: toNumber(draft.timeoutMs),
    maxOutputChars: toNumber(draft.maxOutputChars),
    ...omitIfAbsent(draft, 'sessionReplyBudget'),
    ...omitIfAbsent(draft, 'maxAutoRepliesPerHour'),
    maxConsecutiveClarifyingQuestions: toNumber(draft.maxConsecutiveClarifyingQuestions),
    cooldownSeconds: toNumber(draft.cooldownSeconds),
    settleDelaySeconds: toNumber(draft.settleDelaySeconds),
    toneInstructions: draft.toneInstructions,
    autoTopics: draft.autoTopics,
    autoMinConfidence: draft.autoMinConfidence,
  };
}

/** The form's own fields (not its bookkeeping): each is one unsaved change when it differs. */
type DraftField = Exclude<keyof ConfigDraft, 'absent' | 'retiredMaxConsecutiveReplies'>;
const DRAFT_FIELDS: readonly DraftField[] = [
  'mode',
  'primary',
  'fallbacks',
  'visionEnabled',
  'autoTopics',
  'autoMinConfidence',
  'timeoutMs',
  'maxOutputChars',
  'sessionReplyBudget',
  'maxAutoRepliesPerHour',
  'maxConsecutiveClarifyingQuestions',
  'cooldownSeconds',
  'settleDelaySeconds',
  'toneInstructions',
];

/** One Persian sentence per invalid field, in the order the form draws them. */
const ISSUE_LABELS: Readonly<Record<string, WebKey>> = {
  primary: 'web.sai_invalid_primary',
  fallbacks: 'web.sai_invalid_fallbacks',
  timeoutMs: 'web.sai_invalid_bounds',
  maxOutputChars: 'web.sai_invalid_bounds',
  sessionReplyBudget: 'web.sai_invalid_bounds',
  maxAutoRepliesPerHour: 'web.sai_invalid_bounds',
  maxConsecutiveClarifyingQuestions: 'web.sai_invalid_bounds',
  cooldownSeconds: 'web.sai_invalid_bounds',
  settleDelaySeconds: 'web.sai_invalid_bounds',
  toneInstructions: 'web.sai_invalid_tone',
  autoTopics: 'web.sai_invalid_auto_topics',
};

function ConfigCard({
  response,
  mayAutoReply,
}: {
  response: SupportAiConfigResponse;
  mayAutoReply: boolean;
}) {
  const queries = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const [draft, setDraft] = useState<ConfigDraft>(() => toDraft(response.config));
  // The version the FORM was built from — not the latest read. A poll that brings a newer
  // version must not silently become this save's `expectedVersion`.
  const [baseVersion, setBaseVersion] = useState(response.version);
  const set = <K extends keyof ConfigDraft>(key: K, value: ConfigDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const parsed = supportAiConfigSaveSchema.safeParse(fromDraft(draft));
  // Dirty state PER FIELD: the bar counts the fields that differ from what was loaded.
  const loaded = toDraft(response.config);
  const changedKeys = DRAFT_FIELDS.filter(
    (key) => JSON.stringify(draft[key]) !== JSON.stringify(loaded[key]),
  );
  const isChanged = (key: DraftField) => changedKeys.includes(key);
  const sectionChanged = (keys: readonly DraftField[]) => keys.filter(isChanged).length;
  useUnsavedChanges(changedKeys.length > 0);
  // Phase 4 PR-1: automatic replies with no topic answer nothing — refused here as the server does.
  const noTopics = draft.mode === 'AUTO_REPLY_SAFE' && draft.autoTopics.length === 0;
  const issues: WebKey[] = [
    ...(parsed.success
      ? []
      : [
          ...new Set(
            parsed.error.issues.map(
              (issue) => ISSUE_LABELS[String(issue.path[0])] ?? 'web.sai_invalid_bounds',
            ),
          ),
        ]),
    ...(noTopics ? (['web.sai_fault_auto_topics_required'] as const) : []),
  ];
  const imageTransferAvailable = response.customerImageTransferAvailable === true;
  const imageReviewStatus = !imageTransferAvailable
    ? t('web.sai_vision_unavailable')
    : draft.visionEnabled && response.customerImageReviewReady !== true
      ? t('web.sai_vision_review_not_ready')
      : undefined;
  // The text preset leaves the owner's separate image preference unchanged.
  const applyPreset = () =>
    setDraft((current) => ({
      ...current,
      autoTopics: [...SUPPORT_AI_SAFE_TOPICS],
      autoMinConfidence: 'MEDIUM',
    }));
  const restrictive = supportAiConfigIsRestrictive(response.config);

  const save = useMutation({
    mutationFn: (parsedConfig: SupportAiConfigSave) => {
      // An older replica requires the retired limit; echo what it sent. A newer one ignores it.
      const config =
        draft.retiredMaxConsecutiveReplies === null
          ? parsedConfig
          : { ...parsedConfig, maxConsecutiveReplies: draft.retiredMaxConsecutiveReplies };
      return saveSupportAiConfig({
        idempotencyKey: submission.current({ version: baseVersion, config }),
        expectedVersion: baseVersion,
        config,
      });
    },
    onSuccess: (result) => {
      submission.settle();
      setBaseVersion(result.version);
      notify({ tone: 'ok', message: t('web.sai_saved') });
      void queries.invalidateQueries({ queryKey: ['support-ai-config'] });
    },
    onError: (error) => {
      submission.settleOn(error);
      void queries.invalidateQueries({ queryKey: ['support-ai-config'] });
    },
  });
  // The server charges `support_ai.auto_reply` for either kind of widening; say so before
  // the save rather than only after the refusal.
  const widened =
    draft.autoTopics.some((topic) => !response.config.autoTopics.includes(topic)) ||
    (draft.autoMinConfidence === 'MEDIUM' && response.config.autoMinConfidence !== 'MEDIUM') ||
    // Hotfix: more clarifying questions in a row is a widening while AUTO_REPLY_SAFE; so is a
    // larger session reply budget or hourly limit (roadmap A1).
    (draft.mode === 'AUTO_REPLY_SAFE' &&
      (toNumber(draft.maxConsecutiveClarifyingQuestions) >
        response.config.maxConsecutiveClarifyingQuestions ||
        toNumber(draft.sessionReplyBudget) >
          (response.config.sessionReplyBudget ?? Number.POSITIVE_INFINITY) ||
        toNumber(draft.maxAutoRepliesPerHour) >
          (response.config.maxAutoRepliesPerHour ?? Number.POSITIVE_INFINITY)));
  const stale = response.version !== baseVersion;
  const submit = () => {
    if (parsed.success && !noTopics && !save.isPending) save.mutate(parsed.data);
  };
  // «لغو» and «بارگذاری دوباره»: back to the loaded values (and the loaded version).
  const reload = () => {
    setDraft(toDraft(response.config));
    setBaseVersion(response.version);
    save.reset();
  };

  const providerOptions = (
    <>
      <option value="">{t('web.sai_provider_none')}</option>
      {SUPPORT_AI_PROVIDERS.filter((provider) => response.capabilities[provider] !== undefined).map(
        (provider) => (
          <option key={provider} value={provider}>
            {t(SUPPORT_AI_PROVIDER_LABELS[provider])}
          </option>
        ),
      )}
    </>
  );

  return (
    <Card title={t('web.sai_config')} hint={t('web.sai_config_hint')}>
      {/*
        W2: out of scroll anchoring, so adding a fallback puts its row where the button was and
        the page stays put; anchored, the rows above were pushed up off the screen (390).
        PR-10: the kit settings pattern — collapsible sections of setting rows and ONE sticky
        save bar (unsaved count, save, cancel). The save is still the one whole-document PUT
        (the contract requires every field), built from the loaded values with the changed
        fields applied over them.
      */}
      <form
        className="stack no-scroll-anchor sai-config"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <SettingsSection title={t('web.sai_mode')} changed={sectionChanged(['mode'])}>
          <SettingRow
            title={t('web.sai_mode')}
            changed={isChanged('mode')}
            control={
              <div className="stack-sm" role="radiogroup" aria-label={t('web.sai_mode')}>
                {SUPPORT_AI_MODES.map((mode) => (
                  <label key={mode} className="check">
                    <input
                      type="radio"
                      name="support-ai-mode"
                      value={mode}
                      checked={draft.mode === mode}
                      onChange={() => {
                        set('mode', mode);
                        // Phase 4 PR-1: switching to automatic replies with no topic fills the
                        // recommended preset into the form (visible, unsaved).
                        if (mode === 'AUTO_REPLY_SAFE' && draft.autoTopics.length === 0)
                          applyPreset();
                      }}
                    />{' '}
                    <strong>{t(SUPPORT_AI_MODE_LABELS[mode])}</strong>
                    <span className="muted small"> — {t(MODE_EXPLAINED[mode])}</span>
                    <span className="muted small sai-mode-consequence">
                      {t(MODE_CONSEQUENCES[mode])}
                    </span>
                  </label>
                ))}
              </div>
            }
          />
          {draft.mode === 'AUTO_REPLY_SAFE' && response.config.mode !== 'AUTO_REPLY_SAFE' && (
            <Banner tone="warn">
              {t(mayAutoReply ? 'web.sai_mode_auto_entering' : 'web.sai_mode_auto_needs_owner')}
            </Banner>
          )}
        </SettingsSection>

        <SettingsSection
          title={t('web.sai_chain')}
          description={t('web.sai_chain_hint')}
          changed={sectionChanged(['primary', 'fallbacks', 'visionEnabled'])}
        >
          <SettingRow
            title={t('web.sai_chain')}
            changed={isChanged('primary') || isChanged('fallbacks')}
            control={
              <div className="stack-sm">
                <StepFields
                  id="sai-primary"
                  label={t('web.sai_primary')}
                  step={draft.primary}
                  options={providerOptions}
                  onChange={(next) => set('primary', next)}
                />
                {draft.fallbacks.map((step, index) => (
                  <StepFields
                    // Position IS the identity of a fallback: it is the order the chain tries.
                    key={index}
                    id={`sai-fallback-${index}`}
                    label={`${t('web.sai_fallback')} ${index + 1}`}
                    step={step}
                    options={providerOptions}
                    onChange={(next) =>
                      set(
                        'fallbacks',
                        draft.fallbacks.map((current, at) => (at === index ? next : current)),
                      )
                    }
                    onRemove={() =>
                      set(
                        'fallbacks',
                        draft.fallbacks.filter((_, at) => at !== index),
                      )
                    }
                  />
                ))}
                {draft.fallbacks.length < SUPPORT_AI_LIMITS.maxFallbacks && (
                  <button
                    type="button"
                    className="btn sm sai-fallback-add"
                    onClick={() =>
                      set('fallbacks', [...draft.fallbacks, { provider: '', model: '' }])
                    }
                  >
                    <Icon name="plus" />
                    {t('web.sai_fallback_add')}
                  </button>
                )}
              </div>
            }
          />
          <SwitchSettingRow
            title={t('web.sai_vision')}
            {...(imageReviewStatus ? { description: imageReviewStatus } : {})}
            checked={draft.visionEnabled}
            disabled={!imageTransferAvailable && !draft.visionEnabled}
            changed={isChanged('visionEnabled')}
            onChange={(next) => set('visionEnabled', next)}
          />
        </SettingsSection>

        <SettingsSection
          title={t('web.sai_auto_topics')}
          description={t('web.sai_auto_topics_hint')}
          changed={sectionChanged(['autoTopics', 'autoMinConfidence'])}
        >
          {restrictive && (
            <Banner
              tone="info"
              action={
                <button type="button" className="btn sm" onClick={applyPreset}>
                  {t('web.sai_preset_apply')}
                </button>
              }
            >
              {t('web.sai_preset_banner')}
            </Banner>
          )}
          <SettingRow
            title={t('web.sai_auto_topics')}
            changed={isChanged('autoTopics')}
            control={
              <div className="grid-2" role="group" aria-label={t('web.sai_auto_topics')}>
                {SUPPORT_AI_SAFE_TOPICS.map((topic) => (
                  <label key={topic} className="check">
                    <input
                      type="checkbox"
                      name="support-ai-auto-topic"
                      checked={draft.autoTopics.includes(topic)}
                      onChange={(event) =>
                        set(
                          'autoTopics',
                          event.target.checked
                            ? // Kept in the contract's order, so a toggle back and forth is not dirty.
                              SUPPORT_AI_SAFE_TOPICS.filter(
                                (each) => each === topic || draft.autoTopics.includes(each),
                              )
                            : draft.autoTopics.filter((each) => each !== topic),
                        )
                      }
                    />{' '}
                    {t(SAI_AUTO_TOPIC_LABELS[topic])}
                  </label>
                ))}
              </div>
            }
          />
          <SettingRow
            title={
              <label htmlFor="sai-auto-min-confidence">{t('web.sai_auto_min_confidence')}</label>
            }
            description={t('web.sai_auto_min_confidence_hint')}
            changed={isChanged('autoMinConfidence')}
            control={
              <select
                id="sai-auto-min-confidence"
                className="input"
                value={draft.autoMinConfidence}
                onChange={(event) =>
                  set('autoMinConfidence', event.target.value as SupportAiAutoMinConfidence)
                }
              >
                {SUPPORT_AI_AUTO_MIN_CONFIDENCES.map((confidence) => (
                  <option key={confidence} value={confidence}>
                    {t(SAI_AUTO_MIN_CONFIDENCE_LABELS[confidence])}
                  </option>
                ))}
              </select>
            }
          />
          {widened && (
            <Banner tone="warn">
              {t(mayAutoReply ? 'web.sai_auto_widen_entering' : 'web.sai_auto_widen_needs_owner')}
            </Banner>
          )}
        </SettingsSection>

        <SettingsSection
          title={t('web.sai_advanced')}
          description={t('web.sai_advanced_hint')}
          defaultOpen={false}
          changed={sectionChanged(NUMERIC_FIELDS.map(({ field }) => field))}
        >
          {NUMERIC_FIELDS.map(({ field, label, help, min, max }) => (
            <SettingRow
              key={field}
              title={<label htmlFor={`sai-${field}`}>{t(label)}</label>}
              description={`${help === undefined ? '' : `${t(help)} `}${t('web.sai_range')} ${min} – ${max}`}
              changed={isChanged(field)}
              control={
                <input
                  id={`sai-${field}`}
                  className="input"
                  dir="ltr"
                  inputMode="numeric"
                  value={draft[field]}
                  onChange={(event) => set(field, event.target.value)}
                />
              }
            />
          ))}
        </SettingsSection>

        <SettingsSection title={t('web.sai_tone')} changed={sectionChanged(['toneInstructions'])}>
          <SettingRow
            title={<label htmlFor="sai-tone">{t('web.sai_tone')}</label>}
            description={t('web.sai_tone_hint')}
            changed={isChanged('toneInstructions')}
            control={
              <textarea
                id="sai-tone"
                className="input"
                rows={4}
                maxLength={SUPPORT_AI_LIMITS.toneInstructionsChars}
                value={draft.toneInstructions}
                onChange={(event) => set('toneInstructions', event.target.value)}
              />
            }
          />
        </SettingsSection>

        {stale && (
          <Banner
            tone="warn"
            action={
              <button type="button" className="btn sm" onClick={reload}>
                {t('web.sai_reload')}
              </button>
            }
          >
            {t('web.sai_stale')}
          </Banner>
        )}
        <StickySaveBar
          changes={changedKeys.length}
          onSave={submit}
          onCancel={reload}
          saving={save.isPending}
          saveDisabled={!parsed.success || noTopics}
          error={
            issues.length > 0 || save.error !== null ? (
              <>
                {issues.length > 0 && (
                  <ul className="plain">
                    {issues.map((key) => (
                      <li key={key}>{t(key)}</li>
                    ))}
                  </ul>
                )}
                {save.error !== null && (
                  <span role="alert">
                    {supportAiFault(save.error)}
                    <ErrorRef error={save.error} />
                  </span>
                )}
              </>
            ) : undefined
          }
        />
      </form>
    </Card>
  );
}

function StepFields({
  id,
  label,
  step,
  options,
  onChange,
  onRemove,
}: {
  id: string;
  label: string;
  step: StepDraft;
  options: ReactNode;
  onChange: (next: StepDraft) => void;
  onRemove?: () => void;
}) {
  return (
    <div className="grid-2 sai-step">
      <Field label={label} htmlFor={`${id}-provider`}>
        <select
          id={`${id}-provider`}
          className="input"
          value={step.provider}
          onChange={(event) =>
            onChange({ ...step, provider: event.target.value as SupportAiProvider | '' })
          }
        >
          {options}
        </select>
      </Field>
      <Field label={`${label} — ${t('web.sai_model')}`} htmlFor={`${id}-model`}>
        <div className="row">
          <ModelPicker id={id} step={step} onChange={onChange} />
          {onRemove !== undefined && (
            <button
              type="button"
              className="btn sm ghost"
              aria-label={`${t('web.sai_fallback_remove')} — ${label}`}
              onClick={onRemove}
            >
              <Icon name="trash" />
            </button>
          )}
        </div>
      </Field>
    </div>
  );
}

/**
 * Phase 4 PR-5: the known models of the chosen provider as a dropdown, plus «سایر» which reveals
 * the free-text id (a model released after this list, or a private deployment). A stored model
 * that is not in the list opens as «سایر» with its id, so nothing saved is ever hidden or lost.
 */
function ModelPicker({
  id,
  step,
  onChange,
}: {
  id: string;
  step: StepDraft;
  onChange: (next: StepDraft) => void;
}) {
  const known = step.provider === '' ? [] : SUPPORT_AI_KNOWN_MODELS[step.provider];
  const [other, setOther] = useState(step.model !== '' && !known.includes(step.model));
  const isOther = other || (step.model !== '' && !known.includes(step.model));
  const selected = isOther ? SUPPORT_AI_OTHER_MODEL : step.model;
  return (
    <div className="stack-sm sai-model">
      <select
        id={`${id}-model`}
        className="input"
        dir="ltr"
        disabled={step.provider === ''}
        value={selected}
        onChange={(event) => {
          if (event.target.value === SUPPORT_AI_OTHER_MODEL) {
            setOther(true);
            return;
          }
          setOther(false);
          onChange({ ...step, model: event.target.value });
        }}
      >
        <option value="">{t('web.sai_model_choose')}</option>
        {known.map((model) => (
          <option key={model} value={model}>
            {model}
          </option>
        ))}
        <option value={SUPPORT_AI_OTHER_MODEL}>{t('web.sai_model_other')}</option>
      </select>
      {isOther && (
        <input
          id={`${id}-model-other`}
          className="input"
          dir="ltr"
          autoComplete="off"
          aria-label={t('web.sai_model_other_id')}
          placeholder={t('web.sai_model_other_id')}
          maxLength={SUPPORT_AI_LIMITS.modelIdChars}
          value={step.model}
          onChange={(event) => onChange({ ...step, model: event.target.value })}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------
// Keys and connection tests
// ---------------------------------------------------------------------------------------

/** The model a test should use by default: the one the chain names for this provider. */
function chainModelFor(
  config: Pick<SupportAiConfigRead, 'primary' | 'fallbacks'>,
  provider: SupportAiProvider,
): string {
  const steps = [config.primary, ...config.fallbacks];
  return steps.find((step) => step?.provider === provider)?.model ?? '';
}

function CredentialsCard({ response }: { response: SupportAiConfigResponse }) {
  return (
    <Card title={t('web.sai_credentials')} hint={t('web.sai_credentials_hint')}>
      <ul className="plain sai-keys" aria-label={t('web.sai_credentials')}>
        {response.credentials.map((credential) => (
          <li key={credential.provider} data-provider={credential.provider}>
            <CredentialRow
              credential={credential}
              defaultModel={chainModelFor(response.config, credential.provider)}
            />
          </li>
        ))}
      </ul>
    </Card>
  );
}

/**
 * The capability test's answer, check by check (program §11). The headline is `OK` only when
 * every check that ran passed; a listed-but-unusable model reads as the check that failed.
 */
function TestResult({ result }: { result: SupportAiTestResponse }) {
  return (
    <Banner tone={OUTCOME_TONES[result.outcome]} role="status">
      <p>
        {t('web.sai_test_result')} {t(OUTCOME_LABELS[result.outcome])}
        {result.failureClass !== null && (
          <> — {t(FAILURE_CLASS_LABELS[result.failureClass])}</>
        )} — <Num value={result.latencyMs} /> {t('web.sai_ms')}
      </p>
      {result.failureClass !== null && (
        <p className="small">
          <strong>{t('web.sai_failure_what_to_do')}:</strong>{' '}
          {t(FAILURE_CLASS_ACTIONS[result.failureClass])}
        </p>
      )}
      <ul className="stack-sm" aria-label={t('web.sai_test_check')}>
        {result.checks.map((check) => (
          <li key={check.check} data-check={check.check} data-result={check.result}>
            <strong>{t(TEST_CHECK_LABELS[check.check])}:</strong>{' '}
            <Badge tone={TEST_RESULT_TONES[check.result]}>
              {t(TEST_RESULT_LABELS[check.result])}
            </Badge>
            {check.failureClass !== null && check.result === 'FAIL' && (
              <>
                {' '}
                {t(FAILURE_CLASS_LABELS[check.failureClass])} —{' '}
                {t(FAILURE_CLASS_ACTIONS[check.failureClass])}
              </>
            )}
            {check.result === 'FAIL' && failureParticulars(check).length > 0 && (
              <KV inline items={failureParticulars(check)} />
            )}
          </li>
        ))}
      </ul>
    </Banner>
  );
}

function CredentialRow({
  credential,
  defaultModel,
}: {
  credential: SupportAiCredentialView;
  defaultModel: string;
}) {
  const { provider } = credential;
  const queries = useQueryClient();
  const notify = useToast();
  const setKey = useSubmissionKey();
  const deleteKey = useSubmissionKey();
  const testKey = useSubmissionKey();
  const [editing, setEditing] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [region, setRegion] = useState<Region>(credential.region ?? 'INTERNATIONAL');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [model, setModel] = useState(defaultModel);
  const [lastTest, setLastTest] = useState<SupportAiTestResponse | null>(null);
  const [testing, setTesting] = useState(false);
  // A settled test's next press is a NEW test (the fingerprint changes with the round).
  const [testRound, setTestRound] = useState(0);
  useUnsavedChanges(apiKey !== '');
  const refresh = () => void queries.invalidateQueries({ queryKey: ['support-ai-config'] });
  const keyValid = apiKey.trim().length >= 8 && apiKey.trim().length <= 512;

  const save = useMutation({
    // The key travels as the VARIABLE, so a retry sends what the idempotency key was minted
    // for. The fingerprint lives only in this component's memory, beside the field that
    // already holds the same value; it is never rendered and never stored.
    mutationFn: (value: { apiKey: string; region: Region | undefined }) =>
      setSupportAiCredential({
        provider,
        idempotencyKey: setKey.current({
          provider,
          region: value.region ?? null,
          apiKey: value.apiKey,
        }),
        apiKey: value.apiKey,
        ...(value.region === undefined ? {} : { region: value.region }),
      }),
    onSuccess: (result) => {
      setKey.settle();
      setApiKey('');
      setEditing(false);
      notify({
        tone: 'ok',
        message: t(result.replaced ? 'web.sai_key_replaced' : 'web.sai_key_set'),
      });
      refresh();
    },
    onError: (error) => {
      setKey.settleOn(error);
    },
  });
  const remove = useMutation({
    mutationFn: () =>
      deleteSupportAiCredential({
        provider,
        idempotencyKey: deleteKey.current({ provider, action: 'delete' }),
      }),
    onSuccess: () => {
      deleteKey.settle();
      notify({ tone: 'ok', message: t('web.sai_key_removed') });
      refresh();
    },
    onError: (error) => {
      deleteKey.settleOn(error);
      notify({ tone: 'danger', message: supportAiFault(error), error });
      refresh();
    },
  });
  const test = useMutation({
    // One key per submission: a lost answer re-asked is a replay, never a second paid test.
    mutationFn: (value: string) =>
      testSupportAiProvider({
        provider,
        model: value,
        idempotencyKey: testKey.current({ provider, model: value, at: testRound }),
      }),
    onSuccess: (result) => {
      testKey.settle();
      setTestRound((round) => round + 1);
      setLastTest(result);
      refresh();
    },
    onError: (error) => {
      testKey.settleOn(error);
    },
  });

  // TB10: the server's breaker, as of its read — never re-derived from the client's clock.
  const tripped = credential.breaker === 'OPEN';
  const name = t(SUPPORT_AI_PROVIDER_LABELS[provider]);

  return (
    <div className="stack-sm">
      <div className="row">
        <strong>
          <Ltr mono={false}>{name}</Ltr>
        </strong>
        <Badge tone={credential.configured ? 'ok' : 'neutral'}>
          {t(credential.configured ? 'web.sai_key_configured' : 'web.sai_key_missing')}
        </Badge>
        {credential.configured && (
          <Badge tone={BREAKER_TONES[credential.breaker]}>
            {t(BREAKER_LABELS[credential.breaker])}
          </Badge>
        )}
        {credential.rejectedAt !== null && <Badge tone="danger">{t('web.sai_key_rejected')}</Badge>}
      </div>
      {credential.rejectedAt !== null && (
        <Banner tone="danger" title={t('web.sai_key_rejected')}>
          <p>{t('web.sai_key_rejected_hint')}</p>
        </Banner>
      )}
      {/* Demo parity (DIFFS support-ai #1): a vertical label/value list, not one line. */}
      <KV
        items={[
          [
            t('web.sai_key_set_at'),
            credential.setAt === null ? <Dash key="s" /> : formatTimestamp(credential.setAt),
          ],
          ...(provider === 'ZAI'
            ? ([
                [
                  t('web.sai_region'),
                  credential.region === null ? (
                    <Dash key="r" />
                  ) : (
                    t(REGION_LABELS[credential.region])
                  ),
                ],
              ] as [ReactNode, ReactNode][])
            : []),
          [
            t('web.sai_last_test'),
            credential.lastTestOutcome === null ? (
              <Dash key="o" />
            ) : (
              <span key="o">
                <Badge tone={OUTCOME_TONES[credential.lastTestOutcome]}>
                  {t(OUTCOME_LABELS[credential.lastTestOutcome])}
                </Badge>{' '}
                {credential.lastTestFailureClass !== null && (
                  <span className="small">
                    {t(FAILURE_CLASS_LABELS[credential.lastTestFailureClass])}{' '}
                  </span>
                )}
                {credential.lastTestedAt === null ? null : (
                  <span className="muted small">{formatTimestamp(credential.lastTestedAt)}</span>
                )}
              </span>
            ),
          ],
          ...(tripped && credential.trippedUntil !== null
            ? ([[t('web.sai_breaker_until'), formatTimestamp(credential.trippedUntil)]] as [
                ReactNode,
                ReactNode,
              ][])
            : []),
          ...(credential.configured
            ? ([
                [
                  t('web.sai_failures_in_row'),
                  <Num key="f" value={credential.consecutiveFailures} />,
                ],
                [
                  t('web.sai_rejected_at'),
                  credential.rejectedAt === null ? (
                    <Dash key="j" />
                  ) : (
                    formatTimestamp(credential.rejectedAt)
                  ),
                ],
              ] as [ReactNode, ReactNode][])
            : []),
        ]}
      />

      <div className="btn-group">
        <button type="button" className="btn sm" onClick={() => setEditing((open) => !open)}>
          <Icon name="key" />
          {t(credential.configured ? 'web.sai_key_replace' : 'web.sai_key_add')}
        </button>
        {credential.configured && (
          <button
            type="button"
            className="btn sm danger"
            disabled={remove.isPending}
            onClick={() => setConfirmingDelete(true)}
          >
            <Icon name="trash" />
            {t('web.sai_key_delete')}
          </button>
        )}
      </div>

      {editing && (
        <form
          className="stack-sm"
          onSubmit={(event) => {
            event.preventDefault();
            if (keyValid) {
              save.mutate({
                apiKey: apiKey.trim(),
                region: provider === 'ZAI' ? region : undefined,
              });
            }
          }}
        >
          <Field
            label={`${t('web.sai_key_input')} — ${name}`}
            htmlFor={`sai-key-${provider}`}
            hint={t('web.sai_key_input_hint')}
          >
            <SecretInput
              id={`sai-key-${provider}`}
              maxLength={512}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </Field>
          {provider === 'ZAI' && (
            <Field label={t('web.sai_region')} htmlFor="sai-key-region">
              <select
                id="sai-key-region"
                className="input"
                value={region}
                onChange={(event) => setRegion(event.target.value as Region)}
              >
                {REGIONS.map((value) => (
                  <option key={value} value={value}>
                    {t(REGION_LABELS[value])}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {save.error !== null && (
            <Banner tone="danger">
              {supportAiFault(save.error)}
              <ErrorRef error={save.error} />
            </Banner>
          )}
          <div className="btn-group">
            <button type="submit" className="btn primary sm" disabled={!keyValid || save.isPending}>
              {t('web.sai_key_save')}
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setApiKey('');
                setEditing(false);
                save.reset();
              }}
            >
              {t('web.sai_cancel')}
            </button>
          </div>
        </form>
      )}

      {credential.configured && (
        // W3: the model box opens on the button, in a drawer; the outcome stays in the row.
        <div className="ops-row-actions">
          <button type="button" className="btn sm" onClick={() => setTesting(true)}>
            <Icon name="plug" />
            {t('web.sai_test')}
          </button>
          <span className="muted small">
            {t('web.sai_test_model')}: {model.trim() === '' ? <Dash /> : <Ltr>{model.trim()}</Ltr>}
          </span>
        </div>
      )}
      {credential.configured && (
        <OpsActionDrawer
          open={testing}
          title={`${t('web.sai_test')} — ${name}`}
          dirty={false}
          onClose={() => setTesting(false)}
        >
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              if (model.trim() !== '') {
                test.mutate(model.trim(), { onSettled: () => setTesting(false) });
              }
            }}
          >
            <Field
              label={`${t('web.sai_test_model')} — ${name}`}
              htmlFor={`sai-test-${provider}`}
              hint={t('web.sai_test_hint')}
            >
              <input
                id={`sai-test-${provider}`}
                className="input"
                dir="ltr"
                autoComplete="off"
                maxLength={SUPPORT_AI_LIMITS.modelIdChars}
                value={model}
                onChange={(event) => setModel(event.target.value)}
              />
            </Field>
            <div className="ops-row-actions">
              <button
                type="submit"
                className="btn primary"
                disabled={model.trim() === '' || test.isPending}
              >
                <Icon name="plug" />
                {t('web.sai_test')}
              </button>
            </div>
          </form>
        </OpsActionDrawer>
      )}
      {lastTest !== null && <TestResult result={lastTest} />}
      {test.error !== null && (
        <Banner tone="danger">
          {supportAiFault(test.error)}
          <ErrorRef error={test.error} />
        </Banner>
      )}

      {confirmingDelete && (
        <ConfirmDialog
          title={t('web.sai_key_delete_title')}
          question={t('web.sai_key_delete_body')}
          confirmLabel={t('web.sai_key_delete')}
          cancelLabel={t('web.sai_cancel')}
          onConfirm={() => {
            setConfirmingDelete(false);
            remove.mutate();
          }}
          onCancel={() => setConfirmingDelete(false)}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------------------

function UsageCard() {
  const usage = useQuery({ queryKey: ['support-ai-usage'], queryFn: fetchSupportAiUsage });
  type Row = SupportAiUsageResponse['rows'][number];
  const rows = usage.data?.rows ?? [];
  const channels = {
    CHAT: 'web.sai_usage_chat',
    TICKET: 'web.sai_usage_ticket',
    CONSOLE: 'web.sai_operation_test_console',
    LEARNING: 'web.sai_operation_learning_extract',
    PROBE: 'web.sai_operation_connection_test',
  } as const;
  const columns: readonly Column<Row>[] = [
    {
      key: 'provider',
      header: t('web.sai_provider'),
      render: (row) => t(SUPPORT_AI_PROVIDER_LABELS[row.provider]),
    },
    { key: 'model', header: t('web.sai_model'), render: (row) => <Ltr>{row.model}</Ltr> },
    {
      key: 'operation',
      header: t('web.sai_operation'),
      render: (row) => t(OPERATION_LABELS[row.operation]),
    },
    {
      key: 'channel',
      header: t('web.sai_usage_channel'),
      render: (row) => (row.channel == null ? '—' : t(channels[row.channel])),
    },
    { key: 'calls', header: t('web.sai_calls'), render: (row) => <Num value={row.calls} /> },
    {
      key: 'failures',
      header: t('web.sai_failures'),
      render: (row) => <Num value={row.failures} />,
    },
    {
      key: 'input',
      header: t('web.sai_input_tokens'),
      render: (row) => <Num value={row.inputTokens} />,
    },
    {
      key: 'output',
      header: t('web.sai_output_tokens'),
      render: (row) => <Num value={row.outputTokens} />,
    },
    {
      key: 'cost',
      header: t('web.sai_cost_estimate'),
      render: (row) => {
        const estimate = supportUsageEstimate(row.estimatedCostMicros);
        const unbilledCalls = row.unbilledCalls ?? 0;
        if (estimate === null && unbilledCalls === 0) return '—';
        const billableCalls = row.calls - unbilledCalls;
        return (
          <>
            {estimate === null ? '—' : <Ltr>{estimate}</Ltr>}
            {row.pricedCalls !== undefined && row.pricedCalls < billableCalls && (
              <span className="muted">
                {' '}
                · {t('web.sai_cost_partial')} <Num value={row.pricedCalls} /> /{' '}
                <Num value={billableCalls} />
              </span>
            )}
            {unbilledCalls > 0 && (
              <span className="muted">
                {' '}
                · {t('web.sai_cost_unbilled')} <Num value={unbilledCalls} />
              </span>
            )}
          </>
        );
      },
    },
    {
      key: 'latency',
      header: t('web.sai_avg_latency'),
      render: (row) => <Num value={row.avgLatencyMs} />,
    },
  ];
  return (
    <Card
      title={t('web.sai_usage')}
      hint={
        usage.data === undefined
          ? t('web.sai_usage_hint')
          : `${t('web.sai_usage_hint')} ${t('web.sai_usage_since')} ${formatTimestamp(usage.data.since)}`
      }
    >
      <StateSwitch
        query={usage}
        isEmpty={rows.length === 0}
        empty={<Empty title={t('web.sai_usage_empty')} icon="activity" />}
      >
        <DataTable
          caption={t('web.sai_usage')}
          columns={columns}
          rows={rows}
          rowKey={(row) => `${row.provider}:${row.model}:${row.operation}:${row.channel ?? ''}`}
          dense
        />
      </StateSwitch>
    </Card>
  );
}
