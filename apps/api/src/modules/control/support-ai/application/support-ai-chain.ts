import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  SUPPORT_AI_AVAILABLE_CODE,
  SUPPORT_AI_CONFIG_INVALID_CODE,
  SUPPORT_AI_CONFIG_VALID_CODE,
  SUPPORT_AI_IMAGE_DECISION_JSON_SCHEMA,
  SUPPORT_AI_UNAVAILABLE_CODE,
  SUPPORT_AI_VISION_MAX_IMAGES,
  SUPPORT_AI_VISION_MAX_TOTAL_BYTES,
  isSystemContext,
  supportAiFailureDetailOf,
  supportAiOutcomeFallsBack,
  type SupportAiConfigInput,
  type SupportAiBudgetHandoffReason,
  type SupportAiFailureClass,
  type SupportAiImageSkipReason,
  type Clock,
  type IdGenerator,
  type OperationalEventRecorder,
  type ScopeContext,
  type SupportAiAutoOutcome,
  type SupportAiOperation,
  type SupportAiOutcome,
  type SupportAiProvider,
  type SupportAiProviderStep,
  type SupportKnowledgeRevisionRef,
} from '@nexa/contracts';
import type {
  SupportAiAdapter,
  SupportAiImage,
  SupportAiMessage,
  SupportAiRequest,
} from './ports.js';
import { prepareProviderAttempt, PROVIDER_EGRESS_BLOCKED } from './provider-text-attempt.js';
import { SupportAiCredentialAlert } from './credential-alert.js';
import { base64ByteLength } from '../domain/vision.js';
import {
  splitImageDecision,
  validateImageNotes,
  withImageNoteInstructions,
  type ValidatedImageNote,
  type ViewedImage,
} from '../domain/image-notes.js';
import {
  assistantDispatchEnded,
  type SupportAiAttemptCapacity,
} from './support-ai-attempt-capacity.js';
import {
  SUPPORT_AI_STANDARD_OPENAI_MODEL,
  SUPPORT_AI_TECHNICAL_OPENAI_MODEL,
  supportsReviewedImageBudget,
  type SupportAiRuntimeBudget,
} from './support-ai-runtime-budget.js';
import type { PricedReviewAttempt } from './support-ai-budget-attempt.service.js';
import type {
  ReviewedImageGrant,
  ReviewedImagePolicy,
  ReviewedImageSelection,
  ReviewedSupportMediaAuthority,
} from './reviewed-support-media.js';
import type { DecisionValidationFailure } from '../domain/decision.js';
import type { ProviderMoneyFormatter } from '../domain/provider-egress.js';
import type {
  DrizzleSupportAiConfigRepository,
  DrizzleSupportAiCredentialStore,
  DrizzleSupportAiRunRecorder,
} from '../infrastructure/drizzle-support-ai.repository.js';

export interface SupportAiChainDeps {
  readonly adapters: ReadonlyMap<SupportAiProvider, SupportAiAdapter>;
  readonly credentials: Pick<
    DrizzleSupportAiCredentialStore,
    | 'read'
    | 'states'
    | 'recordResult'
    | 'markRejected'
    | 'clearRejected'
    | 'rejection'
    | 'claimProbe'
    | 'releaseUnusedProbe'
  >;
  /**
   * Whether the chain-unavailable condition is open, so its recovery is recorded only then;
   * and whether a provider's credential alert is open, so it heals itself (`credential-alert`).
   */
  readonly conditions: {
    tenantConditionIsOpen(tenantId: string, code: string): Promise<boolean>;
    conditionIsOpen(scope: ScopeContext, dedupeKey: string): Promise<boolean>;
  };
  readonly configs: Pick<DrizzleSupportAiConfigRepository, 'get'>;
  readonly scopeActivity?: {
    scopeIsActive(scope: ScopeContext, tx?: TransactionScope): Promise<boolean>;
  };
  readonly runs: Pick<DrizzleSupportAiRunRecorder, 'record'>;
  readonly opsLog: OperationalEventRecorder;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly formatMoney?: ProviderMoneyFormatter;
  readonly screenshotTransferConsented?: (
    scope: ScopeContext,
    tx?: TransactionScope,
  ) => Promise<boolean>;
  readonly reviewedMedia?: {
    readonly available: () => boolean;
    readonly policy: (
      scope: ScopeContext,
      tx?: TransactionScope,
    ) => Promise<ReviewedImagePolicy | null>;
    readonly authority: Pick<ReviewedSupportMediaAuthority, 'authorize'>;
  };
  readonly capacity?: Pick<SupportAiAttemptCapacity, 'run'>;
  readonly budget?: Pick<SupportAiRuntimeBudget, 'run'> &
    Partial<Pick<SupportAiRuntimeBudget, 'technicalRoutingEnabled'>>;
  /** Wall time for latency; injectable so a test is not timing-dependent. */
  readonly nowMs?: () => number;
}

/**
 * OPS-05: one failed step as a word an operator can act on. A refused key and an empty balance
 * are one outcome to the chain (`AUTH_FAILED`) and two different jobs for a person, and so is a
 * wrong model beside a provider that is merely slow.
 */
export function failureReasonOf(outcome: SupportAiOutcome): string {
  if (outcome.outcome === 'AUTH_FAILED') return outcome.quota ? 'QUOTA' : 'KEY_REJECTED';
  if (supportAiConfigRejection(outcome)) return 'CONFIGURATION';
  return outcome.outcome;
}

/** The chain's one unavailability condition per tenant (TB4); TB10's health panel reads it. */
export const SUPPORT_AI_UNAVAILABLE_DEDUPE_KEY = `${SUPPORT_AI_UNAVAILABLE_CODE}:chain`;

/**
 * The operator's class for a chain result that is not a usable answer: the deciding call's
 * own class, or `no_provider` when no step could be called at all. Null for `OK`.
 */
export function chainFailureClass(result: SupportAiChainResult): SupportAiFailureClass | null {
  if (result.outcome.outcome === 'OK' && result.step !== null) return null;
  if (result.exhausted === 'NOT_CONFIGURED' || result.exhausted === 'NO_USABLE_PROVIDER') {
    return 'no_provider';
  }
  return supportAiFailureDetailOf(result.outcome)?.failureClass ?? null;
}

export function budgetHandoffReason(
  result: SupportAiChainResult,
): SupportAiBudgetHandoffReason | null {
  if (result.budgetRefusal === 'EXHAUSTED') return 'LIMIT_REACHED';
  if (result.budgetRefusal === 'PRICE_MISSING') return 'PRICE_UNVERIFIED';
  return null;
}

export type AutoAttemptStop = SupportAiAutoOutcome | 'GONE' | 'INACTIVE';
export type AutoAttemptInterruption = AutoAttemptStop | 'KNOWLEDGE_CHANGED' | 'IMAGE_UNAVAILABLE';
export type FinalSupportAiAuthorization = (
  tx: TransactionScope,
) => Promise<AutoAttemptInterruption | null>;

/** What one call through the chain produced. */
export interface SupportAiChainResult {
  readonly outcome: SupportAiOutcome;
  /** The step that produced it; null when no step could be attempted at all. */
  readonly step: SupportAiProviderStep | null;
  readonly attempts: number;
  /** Why the chain stopped without an answer, when it did. */
  readonly exhausted:
    | 'NOT_CONFIGURED'
    | 'NO_USABLE_PROVIDER'
    | 'ALL_FAILED'
    /** TB6: an image was required and no usable step could see it; no step was called. */
    | 'NO_VISION_STEP'
    | 'LOCAL_EGRESS_REFUSED'
    | 'KNOWLEDGE_CHANGED'
    | 'AUTO_JOB_STOPPED'
    | 'AUTO_DEADLINE'
    | 'LOCAL_CAPACITY'
    | 'BUDGET_EXHAUSTED'
    | 'BUDGET_PRICE_MISSING'
    | null;
  readonly autoJobStop?: AutoAttemptStop;
  /** TB6: images the step that produced `outcome` was given (0 when it was text-only). */
  readonly imagesSent: number;
  /**
   * TB6: the vision variant's images as the step that produced `outcome` saw them — the ids it
   * was given, and why it was not given each of the others. Empty when no variant was passed or
   * no step was called.
   */
  readonly sight: StepSight;
  readonly imageNotes?: readonly ValidatedImageNote[];
  readonly budgetRefusal?: BudgetFailure;
}

/** One processed image of a vision variant, by the id of the message that carried it. */
export interface SupportAiVisionImage {
  readonly id: string;
  readonly image: SupportAiImage;
}

/**
 * TB6 — the image variant of a request. `images` are the processed images, oldest first; each
 * step is given exactly the ones it can see (`stepSight`), and `render` builds the
 * conversation with THOSE attached and every other image marked unseen. `requiredId`: the
 * customer's latest message is this image, so a step that cannot see IT is not called at all —
 * answering it blind is the pretence the program forbids (§28).
 */
export interface SupportAiVisionVariant {
  readonly images: readonly SupportAiVisionImage[];
  readonly requiredId: string | null;
  readonly noteSources?: readonly ViewedImage[];
  readonly reviewedSources?: readonly ReviewedImageSelection[];
  reserveTransfer?(seen: readonly string[], tx: TransactionScope): Promise<boolean>;
  render(seen: ReadonlySet<string>): readonly SupportAiMessage[];
}

/** Which of a variant's images one step is given, and why each other one is not. */
export interface StepSight {
  readonly seen: readonly string[];
  readonly unseen: ReadonlyMap<string, SupportAiImageSkipReason>;
}

const NO_SIGHT: StepSight = { seen: [], unseen: new Map() };

function stoppedAutoJob(
  interruption: AutoAttemptInterruption,
  attempts: number,
): SupportAiChainResult {
  if (interruption === 'IMAGE_UNAVAILABLE') {
    return {
      outcome: { outcome: 'TEMPORARY', code: 'support_ai.no_vision_step' },
      step: null,
      attempts,
      exhausted: 'NO_VISION_STEP',
      imagesSent: 0,
      sight: NO_SIGHT,
    };
  }
  if (interruption === 'KNOWLEDGE_CHANGED') {
    return {
      outcome: { outcome: 'TEMPORARY', code: 'support_ai.knowledge_changed' },
      step: null,
      attempts,
      exhausted: 'KNOWLEDGE_CHANGED',
      imagesSent: 0,
      sight: NO_SIGHT,
    };
  }
  return {
    outcome: { outcome: 'TEMPORARY', code: 'support_ai.auto_job_stopped' },
    step: null,
    attempts,
    exhausted: 'AUTO_JOB_STOPPED',
    autoJobStop: interruption,
    imagesSent: 0,
    sight: NO_SIGHT,
  };
}

type AttemptRefusal =
  | { readonly stop: AutoAttemptInterruption }
  | { readonly refused: 'LOCAL_CAPACITY' | 'AUTO_DEADLINE' };

type BudgetFailure = Exclude<
  Awaited<ReturnType<SupportAiRuntimeBudget['run']>>,
  { kind: 'COMPLETED' }
>['kind'];

type InvokedProvider =
  | AttemptRefusal
  | { readonly budget: BudgetFailure }
  | { readonly answer: SupportAiOutcome; readonly callStartedAt: Date; readonly latencyMs: number };

function localCapacity(attempts: number): SupportAiChainResult {
  return {
    outcome: { outcome: 'TEMPORARY', code: 'support_ai.local_capacity' },
    step: null,
    attempts,
    exhausted: 'LOCAL_CAPACITY',
    imagesSent: 0,
    sight: NO_SIGHT,
  };
}

function budgetBlocked(attempts: number, budgetRefusal: BudgetFailure): SupportAiChainResult {
  const exhausted = budgetRefusal === 'PRICE_MISSING' ? 'BUDGET_PRICE_MISSING' : 'BUDGET_EXHAUSTED';
  return {
    outcome: {
      outcome: 'TEMPORARY',
      code:
        exhausted === 'BUDGET_EXHAUSTED'
          ? 'support_ai.budget_exhausted'
          : 'support_ai.budget_price_missing',
    },
    step: null,
    attempts,
    exhausted,
    budgetRefusal,
    imagesSent: 0,
    sight: NO_SIGHT,
  };
}

function autoDeadline(attempts: number): SupportAiChainResult {
  return {
    outcome: { outcome: 'TIMEOUT' },
    step: null,
    attempts,
    exhausted: 'AUTO_DEADLINE',
    imagesSent: 0,
    sight: NO_SIGHT,
  };
}

/**
 * Which images one adapter may be given: the tenant has vision on, the adapter declares it,
 * and the image is a type and a size the adapter declares. An image that does not fit is
 * dropped FOR THIS STEP ONLY (marked unseen, `NO_VISION_CAPABILITY`), so one oversized older
 * image never blinds a step to the latest one. At most `SUPPORT_AI_VISION_MAX_IMAGES` go, the
 * most recent; an older one is `OVER_LIMIT`, and so is an older one that would take the images
 * together past `SUPPORT_AI_VISION_MAX_TOTAL_BYTES` (A9). Core code branches on capabilities,
 * never on a provider name (ADR-0034 §2).
 */
export function stepSight(
  config: Pick<SupportAiConfigInput, 'visionEnabled'>,
  adapter: Pick<SupportAiAdapter, 'capabilities'>,
  images: readonly SupportAiVisionImage[],
): StepSight {
  const unseen = new Map<string, SupportAiImageSkipReason>();
  if (!config.visionEnabled || !adapter.capabilities.vision) {
    for (const { id } of images) unseen.set(id, 'NO_VISION_CAPABILITY');
    return { seen: [], unseen };
  }
  const fits = images.filter(({ id, image }) => {
    const fit =
      adapter.capabilities.imageMediaTypes.includes(image.mediaType) &&
      base64ByteLength(image.base64) <= adapter.capabilities.maxImageBytes;
    if (!fit) unseen.set(id, 'NO_VISION_CAPABILITY');
    return fit;
  });
  const over = Math.max(0, fits.length - SUPPORT_AI_VISION_MAX_IMAGES);
  for (const { id } of fits.slice(0, over)) unseen.set(id, 'OVER_LIMIT');
  // A9: the images together stay within `SUPPORT_AI_VISION_MAX_TOTAL_BYTES`, the most recent
  // kept first; an older one that would pass the total is OVER_LIMIT like an older fifth image,
  // and the walk goes ON (skip, not stop): a still older, smaller image may still fit, so the
  // seen set can have a gap (PR #244, NIT-1).
  const seen: string[] = [];
  let total = 0;
  for (const { id, image } of fits.slice(over).reverse()) {
    const bytes = base64ByteLength(image.base64);
    if (total + bytes > SUPPORT_AI_VISION_MAX_TOTAL_BYTES) {
      unseen.set(id, 'OVER_LIMIT');
      continue;
    }
    total += bytes;
    seen.unshift(id);
  }
  return { seen, unseen };
}

/** Bind the final render to the same ordered attachments the attempt reserves. */
export function renderedImagesMatch(
  expected: readonly SupportAiVisionImage['image'][],
  messages: SupportAiRequest['messages'],
): boolean {
  const rendered = messages.flatMap(({ images }) => images ?? []);
  return (
    rendered.length === expected.length &&
    rendered.every(
      (image, index) =>
        image.mediaType === expected[index]?.mediaType && image.base64 === expected[index]?.base64,
    )
  );
}

/**
 * TB4 — one support-AI call through the tenant's configured chain (ADR-0034 §3).
 *
 * The rules, each a way to send an unsafe or duplicate answer that this refuses:
 *
 *   - FALLBACK only on `RATE_LIMITED`, `AUTH_FAILED`, `TEMPORARY` and `TIMEOUT`
 *     (`supportAiOutcomeFallsBack`). `INVALID_OUTPUT` and `REFUSED_BY_PROVIDER` STOP the chain
 *     — asking another model until one agrees is laundering an unsafe answer.
 *   - Each step is an independently configured provider with its OWN credential row; a step
 *     with no key is skipped, never called keyless.
 *   - `AUTH_FAILED` raises `support.ai_provider.credential_rejected`, deduplicated per tenant and
 *     provider (TB0 amendment 4), and the chain moves on; a later success of that provider
 *     closes it. A fallback that succeeds never hides a dead credential.
 *   - The BREAKER: an open provider (`tripped_until` in the future) is skipped as if it had
 *     failed transiently; after the window ONE caller claims the half-open probe
 *     (`claimProbe`) and every other caller keeps skipping it. Its state is the credential
 *     row's, never `operational_events`, which only reports it.
 *   - Breaker and rejection writes carry the key's version (`api_key_set_at`): a call made with
 *     a key that has since been replaced counts for nothing.
 *   - Scope activity is NOT read here — a stated exception (`docs/conventions.md`): the chain
 *     writes only telemetry, breaker and alert state about a call already made.
 *   - Nothing here sends anything to a customer. The chain returns an outcome; deciding what
 *     to do with it is the caller's.
 *   - Telemetry per attempt (provider, model, position, latency, tokens, outcome), never the
 *     prompt or the response.
 */
export class SupportAiChain {
  private readonly alert: SupportAiCredentialAlert;

  constructor(private readonly deps: SupportAiChainDeps) {
    this.alert = new SupportAiCredentialAlert(deps);
  }

  async generate(
    scope: ScopeContext,
    input: {
      readonly operation: SupportAiOperation;
      readonly conversationId: string | null;
      /** The AI job the call is for; its runs carry it, so a failed job can say why. */
      readonly jobId?: string | null;
      readonly ticketJobId?: string;
      readonly knowledgeArticleRevisions?: readonly SupportKnowledgeRevisionRef[];
      readonly request: Omit<SupportAiRequest, 'model' | 'timeoutMs'>;
      /** Local proof of a reported failure on verified native technical advice. */
      readonly technicalFollowup?: (tx?: TransactionScope) => Promise<boolean>;
      /** Server-owned redaction inputs, consumed locally on every outbound attempt. */
      readonly protectedValues?: () => readonly string[];
      /** TB6: the image variant, when the conversation has processed images. */
      readonly vision?: SupportAiVisionVariant;
      /** Local fact authorizer, called for each potential outbound request. */
      readonly knowledgeStillCurrent?: (tx?: TransactionScope) => Promise<boolean>;
      /** The caller's current scope, job claim and conversation controls, checked before each call. */
      readonly recheckAutoJob?: (
        authorize?: FinalSupportAiAuthorization,
      ) => Promise<AutoAttemptInterruption | null>;
      /** A single absolute cutoff carried through all attempts and regenerations for this job. */
      readonly autoDeadlineAt?: Date;
      /**
       * The caller's parse of an answer (`parseSupportDecision`), run on an `OK` so the RUN
       * records an answer that is not a decision as what it is — `INVALID_OUTPUT` with the
       * zod issue's path and code — instead of a success. The caller parses again and stays
       * the authority; an invalid answer still never falls back.
       */
      readonly validate?: (output: unknown) => DecisionValidationFailure | null;
    },
  ): Promise<SupportAiChainResult> {
    const { config, version } = await this.deps.configs.get(scope);
    if (config.mode === 'OFF' || config.primary === null) {
      return {
        outcome: { outcome: 'TEMPORARY', code: 'support_ai.off' },
        step: null,
        attempts: 0,
        exhausted: 'NOT_CONFIGURED',
        imagesSent: 0,
        sight: NO_SIGHT,
      };
    }
    const reviewedPolicy =
      input.vision?.reviewedSources !== undefined &&
      this.visionStepConfigured(config) &&
      (await this.screenshotConsent(scope))
        ? ((await this.deps.reviewedMedia?.policy(scope)) ?? null)
        : null;
    const canTransferScreenshots =
      reviewedPolicy !== null && reviewedPolicy.configVersion === version;
    if (input.vision?.requiredId != null && !canTransferScreenshots) {
      return {
        outcome: { outcome: 'TEMPORARY', code: 'support_ai.no_vision_step' },
        step: null,
        attempts: 0,
        exhausted: 'NO_VISION_STEP',
        imagesSent: 0,
        sight: NO_SIGHT,
      };
    }
    const standardSteps = [config.primary, ...config.fallbacks];
    const routeTechnical =
      input.operation === 'AUTO_DECISION' &&
      input.technicalFollowup !== undefined &&
      config.primary.provider === 'OPENAI' &&
      config.primary.model === SUPPORT_AI_STANDARD_OPENAI_MODEL &&
      !config.fallbacks.some(
        (step) => step.provider === 'OPENAI' && step.model === SUPPORT_AI_TECHNICAL_OPENAI_MODEL,
      ) &&
      (await this.deps.budget?.technicalRoutingEnabled?.(scope)) === true &&
      (await input.technicalFollowup());
    const steps = routeTechnical
      ? [{ ...config.primary, model: SUPPORT_AI_TECHNICAL_OPENAI_MODEL }, ...standardSteps]
      : standardSteps;
    const states = new Map(
      (await this.deps.credentials.states(scope)).map((state) => [state.provider, state]),
    );
    const now = this.deps.clock.now();
    let attempts = 0;
    let skippedBlind = 0;
    let skippedPrice = false;
    let last: SupportAiChainResult | null = null;
    // OPS-05: what became of each configured step, for the alert that none could answer.
    const steppedOver: string[] = [];
    const timeoutRemaining = () => {
      if (input.autoDeadlineAt === undefined) return config.timeoutMs;
      return Math.min(
        config.timeoutMs,
        input.autoDeadlineAt.getTime() - this.deps.clock.now().getTime(),
      );
    };

    const configuredProviders = [...new Set(steps.map(({ provider }) => provider))];
    const knownCredentialValues = new Set<string>();
    for (const [index, step] of steps.entries()) {
      const technical = routeTechnical && index === 0;
      if (!(timeoutRemaining() > 0)) return autoDeadline(attempts);
      const adapter = this.deps.adapters.get(step.provider);
      const state = states.get(step.provider);
      if (adapter === undefined || state === undefined) {
        steppedOver.push(`${step.provider}: NO_KEY`);
        continue;
      }
      if (state.trippedUntil !== null && state.trippedUntil.getTime() > now.getTime()) {
        steppedOver.push(`${step.provider}: COOLING_DOWN`);
        continue;
      }
      const sight =
        input.vision === undefined
          ? NO_SIGHT
          : stepSight(
              {
                visionEnabled:
                  canTransferScreenshots &&
                  reviewedPolicy?.step.provider === step.provider &&
                  reviewedPolicy.step.model === step.model,
              },
              adapter,
              input.vision.images,
            );
      const required = input.vision?.requiredId ?? null;
      if (required !== null && !sight.seen.includes(required)) {
        // The customer's latest message is an image this step cannot see: never call it blind.
        skippedBlind += 1;
        continue;
      }
      // Each request is assembled anew. Screen other configured provider keys too, keeping
      // earlier reads in scope when a credential rotates between a primary and fallback.
      const currentCredentials = await Promise.all(
        configuredProviders.map(
          async (provider) =>
            [provider, await this.deps.credentials.read(scope, provider)] as const,
        ),
      );
      for (const [, current] of currentCredentials) {
        if (current !== null) knownCredentialValues.add(current.apiKey);
      }
      const credential = currentCredentials.find(([provider]) => provider === step.provider)?.[1];
      if (credential == null) {
        steppedOver.push(`${step.provider}: NO_KEY`);
        continue;
      }
      const sights = new Set(sight.seen);
      const expectedImages = (input.vision?.images ?? [])
        .filter(({ id }) => sights.has(id))
        .map(({ image }) => ({ ...image }));
      const reviewedSources = (input.vision?.reviewedSources ?? []).filter(({ source }) =>
        sights.has(source.messageId),
      );
      const reviewMatches =
        sights.size === 0 ||
        (reviewedSources.length === sights.size &&
          reviewedSources.every(
            ({ source, image }, index) =>
              source.messageId === sight.seen[index] &&
              image.mediaType === expectedImages[index]?.mediaType &&
              image.base64 === expectedImages[index]?.base64,
          ));
      const messages =
        sight.seen.length > 0 && input.vision !== undefined
          ? input.vision.render(new Set(sight.seen))
          : input.request.messages;
      const noteSources =
        input.vision?.noteSources?.filter(({ messageId }) => sights.has(messageId)) ?? [];
      const requestNotes = noteSources.length > 0;
      const attempt =
        !reviewMatches ||
        sights.size !== expectedImages.length ||
        !renderedImagesMatch(expectedImages, messages)
          ? null
          : prepareProviderAttempt(
              adapter,
              credential,
              {
                ...input.request,
                ...(requestNotes
                  ? {
                      system: withImageNoteInstructions(input.request.system),
                      jsonSchema: SUPPORT_AI_IMAGE_DECISION_JSON_SCHEMA,
                      maxOutputTokens: input.request.maxOutputTokens + 320,
                    }
                  : {}),
                messages,
                model: step.model,
                timeoutMs: config.timeoutMs,
              },
              sight.seen.length > 0 ? 'reviewed-runtime' : 'runtime',
              this.deps.formatMoney,
              input.protectedValues?.(),
              [...knownCredentialValues],
            );
      if (attempt === null) {
        return {
          outcome: PROVIDER_EGRESS_BLOCKED,
          step: null,
          attempts,
          exhausted: 'LOCAL_EGRESS_REFUSED',
          imagesSent: 0,
          sight: NO_SIGHT,
        };
      }
      const autoJobStop = await input.recheckAutoJob?.();
      if (autoJobStop != null) return stoppedAutoJob(autoJobStop, attempts);
      if (input.knowledgeStillCurrent !== undefined && !(await input.knowledgeStillCurrent()))
        return stoppedAutoJob('KNOWLEDGE_CHANGED', attempts);
      if (!(timeoutRemaining() > 0)) return autoDeadline(attempts);
      // A half-open provider can be tested by one exact claimant. If the local
      // capacity or final authorization refuses the call, restore that unused claim.
      const claimedAt = this.deps.clock.now();
      const expected =
        state.trippedUntil === null
          ? null
          : {
              trip: state.trippedUntil,
              failures: state.consecutiveFailures,
            };
      if (
        expected !== null &&
        !(await this.deps.credentials.claimProbe(
          scope,
          step.provider,
          credential.keySetAt,
          claimedAt,
          expected,
        ))
      ) {
        steppedOver.push(`${step.provider}: COOLING_DOWN`);
        continue;
      }

      let began = false;
      const invoke = async (
        stillHeld: () => Promise<boolean>,
        signal?: AbortSignal,
      ): Promise<InvokedProvider> => {
        let reviewedImageGrant: ReviewedImageGrant | undefined;
        const checkAttempt = async (
          tx?: TransactionScope,
          pricedAttempt?: PricedReviewAttempt,
        ): Promise<AutoAttemptInterruption | null> => {
          if (input.knowledgeStillCurrent !== undefined && !(await input.knowledgeStillCurrent(tx)))
            return 'KNOWLEDGE_CHANGED';
          if (technical && (await input.technicalFollowup?.(tx)) !== true) return 'GONE';
          if (
            this.deps.capacity !== undefined ||
            this.deps.budget !== undefined ||
            sight.seen.length > 0
          ) {
            if ((await this.deps.scopeActivity?.scopeIsActive(scope, tx)) === false)
              return 'INACTIVE';
            if ((await this.deps.configs.get(scope, tx, true)).version !== version)
              return 'dropped_mode';
            const current = await this.deps.credentials.read(scope, step.provider, tx, true);
            if (
              current?.apiKey !== credential.apiKey ||
              current.region !== credential.region ||
              current.keySetAt.getTime() !== credential.keySetAt.getTime()
            )
              return 'GONE';
          }
          if (sight.seen.length === 0) return null;
          if (
            tx === undefined ||
            pricedAttempt === undefined ||
            this.deps.reviewedMedia === undefined ||
            isSystemContext(scope) ||
            signal?.aborted === true ||
            !(timeoutRemaining() > 0) ||
            !(await this.screenshotConsent(scope, tx))
          )
            return 'IMAGE_UNAVAILABLE';
          const currentPolicy = await this.deps.reviewedMedia.policy(scope, tx);
          const jobId = input.ticketJobId ?? input.jobId;
          const channel = input.ticketJobId === undefined ? 'BUSINESS' : 'TICKET';
          if (
            currentPolicy === null ||
            currentPolicy.configVersion !== version ||
            jobId == null ||
            currentPolicy.consentRevision !== reviewedPolicy?.consentRevision ||
            currentPolicy.step.provider !== step.provider ||
            currentPolicy.step.model !== step.model ||
            reviewedSources.some(
              ({ source }) =>
                source.channel !== channel ||
                (channel === 'BUSINESS' && source.threadId !== input.conversationId),
            )
          )
            return 'IMAGE_UNAVAILABLE';
          const grant = await this.deps.reviewedMedia.authority.authorize(
            scope,
            {
              ...currentPolicy,
              jobId,
              attempt: pricedAttempt,
              selections: reviewedSources,
            },
            tx,
          );
          if (grant === null) return 'IMAGE_UNAVAILABLE';
          reviewedImageGrant = grant;
          return null;
        };
        const authorize = async (
          pricedAttempt?: PricedReviewAttempt,
        ): Promise<AttemptRefusal | null> => {
          if (!(await stillHeld())) return { refused: 'LOCAL_CAPACITY' } as const;
          if (
            this.deps.capacity !== undefined ||
            this.deps.budget !== undefined ||
            sight.seen.length > 0 ||
            expected !== null
          ) {
            let checkedInJobTransaction = false;
            const interrupted = await input.recheckAutoJob?.((tx) => {
              checkedInJobTransaction = true;
              return checkAttempt(tx, pricedAttempt);
            });
            if (interrupted != null) return { stop: interrupted } as const;
            if (!checkedInJobTransaction) {
              const stop = await checkAttempt();
              if (stop !== null) return { stop } as const;
            }
          }
          if (signal?.aborted === true) return { refused: 'LOCAL_CAPACITY' } as const;
          if (!(timeoutRemaining() > 0)) return { refused: 'AUTO_DEADLINE' } as const;
          return null;
        };
        const permission: { interruption: AttemptRefusal | null } = { interruption: null };
        let callStartedAt = this.deps.clock.now();
        let started = this.wallMs();
        const call = () => {
          callStartedAt = this.deps.clock.now();
          started = this.wallMs();
          began = true;
          attempts += 1;
          return attempt(timeoutRemaining(), signal, reviewedImageGrant);
        };
        if (this.deps.budget === undefined) {
          const interruption = await authorize();
          if (interruption !== null) return interruption;
          const answer = await call();
          return { answer, callStartedAt, latencyMs: this.wallMs() - started } as const;
        }
        const deadline = new Date(this.deps.clock.now().getTime() + timeoutRemaining());
        const budgeted = await this.deps.budget.run(
          scope,
          step,
          deadline,
          async (pricedAttempt) => {
            permission.interruption = await authorize(pricedAttempt);
            return permission.interruption === null;
          },
          call,
          {
            automatic: input.operation === 'AUTO_DECISION',
            media: sight.seen.length > 0,
            ...(sight.seen.length > 0 ? { reviewedMedia: true } : {}),
            ...(technical ? { technical: true } : {}),
          },
        );
        if (permission.interruption !== null) return permission.interruption;
        if (budgeted.kind !== 'COMPLETED') return { budget: budgeted.kind } as const;
        return {
          answer: budgeted.outcome,
          callStartedAt,
          latencyMs: this.wallMs() - started,
        } as const;
      };
      let invocation;
      try {
        invocation =
          this.deps.capacity === undefined
            ? ({ kind: 'COMPLETED', value: await invoke(async () => true) } as const)
            : await this.deps.capacity.run(
                scope,
                step.provider,
                credential.apiKey,
                input.jobId ?? null,
                invoke,
              );
      } finally {
        if (!began && expected !== null) {
          await this.deps.credentials.releaseUnusedProbe(
            scope,
            step.provider,
            credential.keySetAt,
            claimedAt,
            expected,
          );
        }
      }
      if (invocation.kind === 'LOST' && assistantDispatchEnded())
        return stoppedAutoJob('GONE', attempts);
      // The parent still controls the job when only a provider-attempt slot was lost.
      // Return the local failure so the producer can resolve or defer its exact job claim.
      if (invocation.kind !== 'COMPLETED') return localCapacity(attempts);
      const resolution = invocation.value;
      if ('refused' in resolution) {
        return resolution.refused === 'AUTO_DEADLINE'
          ? autoDeadline(attempts)
          : localCapacity(attempts);
      }
      if ('stop' in resolution) return stoppedAutoJob(resolution.stop, attempts);
      if ('budget' in resolution) {
        if (technical && resolution.budget === 'EXHAUSTED') continue;
        if (resolution.budget !== 'PRICE_MISSING')
          return budgetBlocked(attempts, resolution.budget);
        skippedPrice = true;
        continue;
      }
      const { answer: rawAnswer, callStartedAt, latencyMs } = resolution;
      const imagesSent = sight.seen.length;
      const screened =
        rawAnswer.outcome === 'OK' && requestNotes ? splitImageDecision(rawAnswer.output) : null;
      const answer =
        rawAnswer.outcome === 'OK' && screened !== null
          ? { ...rawAnswer, output: screened.decision }
          : rawAnswer;
      const invalid =
        answer.outcome === 'OK' && input.validate !== undefined
          ? input.validate(answer.output)
          : null;
      const outcome: SupportAiOutcome =
        answer.outcome === 'OK' && invalid !== null
          ? {
              outcome: 'INVALID_OUTPUT',
              code: `decision.${invalid.failureClass}`,
              usage: answer.usage,
              detail: {
                failureClass: invalid.failureClass,
                httpStatus: null,
                providerErrorCode: null,
                providerErrorType: null,
                providerErrorParam: null,
              },
            }
          : answer;
      await this.recordRun(
        scope,
        input,
        step,
        routeTechnical ? Math.max(0, index - 1) : index,
        latencyMs,
        outcome,
        invalid,
        imagesSent,
        callStartedAt,
        rawAnswer.outcome === 'OK' && rawAnswer.billingModelUnverified !== true
          ? rawAnswer.model
          : null,
        technical,
      );
      // The breaker and the key's alert read what the PROVIDER did: an answer that is not a
      // decision still proves the key and the provider work.
      await this.observe(scope, step.provider, credential.keySetAt, answer);
      if (!(timeoutRemaining() > 0)) return autoDeadline(attempts);
      if (answer.outcome === 'OK' && invalid !== null) {
        await this.recoverUnavailable(scope);
        return { outcome, step, attempts, exhausted: null, imagesSent, sight };
      }

      const imageNotes =
        screened === null || outcome.outcome !== 'OK'
          ? []
          : validateImageNotes(screened.notes, noteSources, [
              ...knownCredentialValues,
              ...(input.protectedValues?.() ?? []),
            ]);
      last = {
        outcome,
        step,
        attempts,
        exhausted: null,
        imagesSent,
        sight,
        ...(imageNotes.length === 0 ? {} : { imageNotes }),
      };
      if (outcome.outcome === 'OK') {
        await this.recoverUnavailable(scope);
        await this.recoverConfig(scope, step.provider);
        return last;
      }
      // Phase 4 PR-1: the provider refused the REQUEST (a wrong model id, an unsupported
      // parameter or capability): configuration, not the model's answer. It falls back to the
      // next provider — the next one did not see this request, so nothing is laundered — and
      // raises one rolled-up condition per provider until that provider answers again.
      steppedOver.push(`${step.provider}: ${failureReasonOf(outcome)}`);
      if (supportAiConfigRejection(outcome)) {
        await this.reportConfigInvalid(scope, step, outcome);
        continue;
      }
      if (!supportAiOutcomeFallsBack(outcome.outcome)) return last;
    }

    if (skippedPrice) return budgetBlocked(attempts, 'PRICE_MISSING');
    if (last === null && skippedBlind > 0) {
      // Not a provider outage: nothing configured can see this image. No alert; the caller
      // hands off.
      return {
        outcome: { outcome: 'TEMPORARY', code: 'support_ai.no_vision_step' },
        step: null,
        attempts: 0,
        exhausted: 'NO_VISION_STEP',
        imagesSent: 0,
        sight: NO_SIGHT,
      };
    }
    await this.deps.opsLog.record(scope, {
      code: SUPPORT_AI_UNAVAILABLE_CODE,
      severity: 'WARN',
      message:
        'No configured AI provider could answer. Support conversations hand off to a person until one can.',
      dedupeKey: SUPPORT_AI_UNAVAILABLE_DEDUPE_KEY,
      context: {
        attempts,
        lastOutcome: last?.outcome.outcome ?? null,
        // Closed words only, one per step: a provider's own text never leaves its run row.
        ...(steppedOver.length === 0 ? {} : { reason: steppedOver.join(' | ') }),
      },
    });
    if (last === null) {
      return {
        outcome: { outcome: 'TEMPORARY', code: 'support_ai.no_usable_provider' },
        step: null,
        attempts: 0,
        exhausted: 'NO_USABLE_PROVIDER',
        imagesSent: 0,
        sight: NO_SIGHT,
      };
    }
    return { ...last, exhausted: 'ALL_FAILED' };
  }

  async customerVisionStepConfigured(
    scope: ScopeContext,
    config: SupportAiConfigInput,
    tx?: TransactionScope,
  ): Promise<boolean> {
    return this.visionStepConfigured(config) && (await this.screenshotConsent(scope, tx));
  }

  private async screenshotConsent(scope: ScopeContext, tx?: TransactionScope): Promise<boolean> {
    return (
      !isSystemContext(scope) && (await this.deps.screenshotTransferConsented?.(scope, tx)) === true
    );
  }

  /**
   * TB6: whether ANY configured step could see an image at all (vision on, and an adapter that
   * declares it). False means no customer image is worth downloading for this tenant.
   */
  visionStepConfigured(config: SupportAiConfigInput): boolean {
    if (
      this.deps.reviewedMedia?.available() !== true ||
      !config.visionEnabled ||
      config.primary === null
    )
      return false;
    return (
      supportsReviewedImageBudget(config.primary) &&
      this.deps.adapters.get(config.primary.provider)?.capabilities.vision === true
    );
  }

  /**
   * The breaker and the credential alert, from one attempt's outcome. Every write names the
   * key version the call was made with, so a slow call holding a replaced key changes nothing.
   */
  private async observe(
    scope: ScopeContext,
    provider: SupportAiProvider,
    keySetAt: Date,
    outcome: SupportAiOutcome,
  ): Promise<void> {
    const now = this.deps.clock.now();
    if (outcome.outcome === 'AUTH_FAILED') {
      // Raised on the transition into rejected, and again if that raise was lost; the chain
      // moves on meanwhile.
      await this.alert.rejected(scope, {
        provider,
        keySetAt,
        quota: outcome.quota,
        code: outcome.code,
        message: outcome.quota
          ? 'An AI provider refused the key for lack of quota or balance. Other configured providers are used meanwhile.'
          : 'An AI provider rejected its key. Other configured providers are used meanwhile; replace the key.',
        now,
      });
      return;
    }
    if (
      outcome.outcome === 'OK' ||
      outcome.outcome === 'INVALID_OUTPUT' ||
      outcome.outcome === 'REFUSED_BY_PROVIDER'
    ) {
      // The provider answered: it is up, so the breaker closes.
      await this.deps.credentials.recordResult(scope, provider, keySetAt, 'SUCCESS', now);
      // Only a real answer proves the KEY works. An `INVALID_OUTPUT` can be an HTTP 4xx — and an
      // exhausted balance may arrive as one (`OQ-TB-20`) — so it never clears a rejection.
      if (outcome.outcome === 'OK') await this.alert.accepted(scope, { provider, keySetAt, now });
      return;
    }
    // RATE_LIMITED, TEMPORARY, TIMEOUT: transient — counted toward the breaker.
    await this.deps.credentials.recordResult(scope, provider, keySetAt, 'TRANSIENT_FAILURE', now);
  }

  /** Phase 4 PR-1: «پیکربندی هوش مصنوعی نامعتبر است», one open condition per provider. */
  private async reportConfigInvalid(
    scope: ScopeContext,
    step: SupportAiProviderStep,
    outcome: SupportAiOutcome,
  ): Promise<void> {
    const detail = supportAiFailureDetailOf(outcome);
    await this.deps.opsLog.record(scope, {
      code: SUPPORT_AI_CONFIG_INVALID_CODE,
      severity: 'ERROR',
      message:
        'An AI provider refused the request itself (model id or parameter); the next configured provider is used. Check the model in the support AI settings.',
      dedupeKey: configDedupeKey(step.provider),
      context: {
        provider: step.provider,
        model: step.model,
        httpStatus: detail?.httpStatus ?? null,
        failureClass: detail?.failureClass ?? null,
        providerErrorCode: detail?.providerErrorCode ?? null,
        providerErrorParam: detail?.providerErrorParam ?? null,
      },
    });
  }

  private async recoverConfig(scope: ScopeContext, provider: SupportAiProvider): Promise<void> {
    const key = configDedupeKey(provider);
    if (!(await this.deps.conditions.conditionIsOpen(scope, key))) return;
    await this.deps.opsLog.record(scope, {
      code: SUPPORT_AI_CONFIG_VALID_CODE,
      severity: 'INFO',
      message: 'An AI provider accepted the request again.',
      dedupeKey: `${SUPPORT_AI_CONFIG_VALID_CODE}:${provider}`,
      recoversCode: SUPPORT_AI_CONFIG_INVALID_CODE,
      recoversDedupeKey: key,
    });
  }

  private async recoverUnavailable(scope: ScopeContext): Promise<void> {
    const tenantId = 'tenantId' in scope ? scope.tenantId : null;
    if (
      tenantId === null ||
      !(await this.deps.conditions.tenantConditionIsOpen(tenantId, SUPPORT_AI_UNAVAILABLE_CODE))
    ) {
      return;
    }
    await this.deps.opsLog.record(scope, {
      code: SUPPORT_AI_AVAILABLE_CODE,
      severity: 'INFO',
      message: 'A configured AI provider answered again.',
      // Deduplicated: two successes that both saw the condition open collapse onto one row.
      dedupeKey: `${SUPPORT_AI_AVAILABLE_CODE}:chain`,
      recoversCode: SUPPORT_AI_UNAVAILABLE_CODE,
      recoversDedupeKey: SUPPORT_AI_UNAVAILABLE_DEDUPE_KEY,
    });
  }

  private async recordRun(
    scope: ScopeContext,
    input: {
      readonly operation: SupportAiOperation;
      readonly conversationId: string | null;
      readonly jobId?: string | null;
      readonly ticketJobId?: string;
      readonly knowledgeArticleRevisions?: readonly SupportKnowledgeRevisionRef[];
    },
    step: SupportAiProviderStep,
    attemptIndex: number,
    latencyMs: number,
    outcome: SupportAiOutcome,
    invalid: DecisionValidationFailure | null,
    imageCount: number,
    callStartedAt: Date,
    billingModel: string | null,
    technical: boolean,
  ): Promise<void> {
    const usage = 'usage' in outcome && outcome.usage !== undefined ? outcome.usage : null;
    await this.deps.runs.record(scope, {
      id: this.deps.ids.uuid(),
      conversationId: input.conversationId,
      jobId: input.jobId ?? null,
      ...(input.ticketJobId === undefined ? {} : { ticketJobId: input.ticketJobId }),
      ...(technical ? { technical: true } : {}),
      ...(input.knowledgeArticleRevisions === undefined
        ? {}
        : {
            knowledgeOffered: input.knowledgeArticleRevisions,
          }),
      operation: input.operation,
      provider: step.provider,
      model: outcome.outcome === 'OK' ? outcome.model : step.model,
      attemptIndex,
      latencyMs,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      usageDetail: usage,
      billingModel,
      imageCount,
      callStartedAt,
      channel:
        input.operation === 'TEST_CONSOLE'
          ? 'CONSOLE'
          : input.operation === 'LEARNING_EXTRACT'
            ? 'LEARNING'
            : input.operation === 'AUTO_DECISION' && input.conversationId === null
              ? 'TICKET'
              : 'CHAT',
      outcome: outcome.outcome,
      failureCode: outcome.outcome === 'OK' || outcome.outcome === 'TIMEOUT' ? null : outcome.code,
      failure: supportAiFailureDetailOf(outcome),
      schemaIssue: invalid === null ? null : { path: invalid.issuePath, code: invalid.issueCode },
      now: this.deps.clock.now(),
    });
  }

  private wallMs(): number {
    return this.deps.nowMs?.() ?? this.deps.clock.now().getTime();
  }
}

function configDedupeKey(provider: SupportAiProvider): string {
  return `${SUPPORT_AI_CONFIG_INVALID_CODE}:${provider}`;
}

/**
 * Phase 4 PR-1 — a CONFIG failure: the provider answered HTTP 400/404/422 about the request
 * itself (`request_rejected`, `unsupported_capability`). Only an adapter's own detail with that
 * status counts: an answer that failed NEXA's schema is `INVALID_OUTPUT` with no HTTP status and
 * never falls back.
 */
export function supportAiConfigRejection(outcome: SupportAiOutcome): boolean {
  if (outcome.outcome !== 'INVALID_OUTPUT' || outcome.detail === undefined) return false;
  const { failureClass, httpStatus } = outcome.detail;
  return (
    (failureClass === 'request_rejected' || failureClass === 'unsupported_capability') &&
    (httpStatus === 400 || httpStatus === 404 || httpStatus === 422)
  );
}
