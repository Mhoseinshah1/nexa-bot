import {
  CONTROL_ERROR_CODES,
  OWNER_ROLE_KEY,
  PLATFORM_ERROR_CODES,
  SUPPORT_AI_SCREENSHOT_TRANSFER_CONSENT_KEY,
  errors,
  uuidV7Schema,
  type ActorContext,
  type AdminId,
  type IdGenerator,
  type IdempotencyStore,
  type SupportAiImageReviewApprove,
  type SupportAiImageReviewApproved,
  type SupportAiImageReviewPreview,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { DrizzleSupportImageReviewRepository } from '../infrastructure/drizzle-support-image-review.repository.js';
import type { TelegramSupportImageSource } from '../infrastructure/telegram-support-image-source.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import type { DrizzleSupportAiConfigRepository } from '../infrastructure/drizzle-support-ai.repository.js';
import { SUPPORT_AI_CONFIGURE_PERMISSION } from './support-ai-config.service.js';
import {
  normalizedImageDigest,
  sameReviewedImagePolicy,
  sameReviewedImageSource,
  type ReviewedImageLookup,
  type ReviewedImagePolicy,
  type ReviewedImageSelection,
  type ReviewedImageSource,
} from './reviewed-support-media.js';
import { supportsReviewedImageBudget } from './support-ai-runtime-budget.js';

const reviewWindowMs = 10 * 60_000;
const reviewWaitMs = 120_000;
const reviewPollMs = 5_000;
const maxActivePreviews = 2;
const reviewPermission = SUPPORT_AI_CONFIGURE_PERMISSION;
const entityType = 'SupportImageReview';

/** Local raster review and creation of a time-bound record. The service has no provider port. */
export class SupportImageReviewService {
  private readonly reviewingTenants = new Set<string>();

  constructor(
    private readonly deps: AuthorizedMutationDeps & {
      readonly enabled: () => boolean;
      readonly configs: Pick<DrizzleSupportAiConfigRepository, 'get'>;
      readonly settings: Pick<SettingsResolver, 'resolve'>;
      readonly store: Pick<
        DrizzleSupportImageReviewRepository,
        'source' | 'reviewFor' | 'byChallenge' | 'preview' | 'approve'
      >;
      readonly images: Pick<TelegramSupportImageSource, 'loadForReview'>;
      readonly scopeActivity: ScopeActivityReader;
      readonly ownerRoles: (
        scope: TenantContext,
        adminId: AdminId,
        tx?: TransactionScope,
      ) => Promise<readonly string[]>;
      readonly idempotency: IdempotencyStore;
      readonly ids: IdGenerator;
    },
  ) {}

  async policy(scope: TenantContext, tx?: TransactionScope): Promise<ReviewedImagePolicy | null> {
    if (!this.deps.enabled() || !(await this.deps.scopeActivity.scopeIsActive(scope, tx)))
      return null;
    const { config, version } = await this.deps.configs.get(scope, tx, tx !== undefined);
    if (
      !config.visionEnabled ||
      config.mode !== 'AUTO_REPLY_SAFE' ||
      config.primary === null ||
      !supportsReviewedImageBudget(config.primary)
    )
      return null;
    const consent = await this.deps.settings.resolve(
      scope,
      SUPPORT_AI_SCREENSHOT_TRANSFER_CONSENT_KEY,
      tx,
      tx !== undefined,
    );
    if (consent.value !== true || consent.version === null || consent.updatedAt === null)
      return null;
    return {
      configVersion: version,
      consentRevision: `${consent.version}:${consent.updatedAt.toISOString()}`,
      step: config.primary,
    };
  }

  async preview(scope: TenantContext, actor: ActorContext, input: SupportAiImageReviewPreview) {
    if (
      this.reviewingTenants.size >= maxActivePreviews ||
      this.reviewingTenants.has(scope.tenantId)
    )
      throw this.unavailable();
    this.reviewingTenants.add(scope.tenantId);
    try {
      return await this.previewScoped(scope, actor, input);
    } finally {
      this.reviewingTenants.delete(scope.tenantId);
    }
  }

  private async previewScoped(
    scope: TenantContext,
    actor: ActorContext,
    input: SupportAiImageReviewPreview,
  ) {
    const { idempotencyKey, ...lookup } = input;
    const action = 'support_ai.image.preview';
    const denial = { action, entityType, entityId: null };
    try {
      await this.checkOwner(scope, actor, lookup.channel);
    } catch (error) {
      await recordMutationDenial(this.deps, scope, actor, reviewPermission, denial, error);
      throw error;
    }
    const policy = await this.policy(scope);
    if (policy === null) throw this.unavailable();
    const reference = await this.deps.store.source(scope, lookup, this.deps.clock.now());
    if (reference === null) throw this.unavailable();
    const loaded = await this.deps.images.loadForReview(scope, reference);
    if (loaded.outcome !== 'LOADED') throw this.unavailable();
    const digest = normalizedImageDigest(loaded.image);
    if (digest === null) throw this.unavailable();
    const hash = hashRequest({ action, ...lookup });
    const identity = await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      reviewPermission,
      denial,
      async (tx) => {
        const owner = await this.checkOwner(scope, actor, lookup.channel, tx);
        const now = this.deps.clock.now();
        const currentPolicy = await this.policy(scope, tx);
        const current = await this.deps.store.source(scope, lookup, now, tx);
        if (
          current === null ||
          currentPolicy === null ||
          !sameReviewedImagePolicy(policy, currentPolicy) ||
          !sameReviewedImageSource(reference.source, current.source)
        )
          throw this.unavailable();
        const replay = await this.deps.idempotency.find<{ reviewId: string }>(
          scope,
          actor.surface,
          idempotencyKey,
          hash,
          tx,
        );
        if (replay !== null) {
          const row = await this.deps.store.byChallenge(scope, replay.result.reviewId, tx);
          if (
            row === null ||
            row.adminId !== owner.adminId ||
            row.sessionId !== owner.sessionId ||
            row.expiresAt <= now ||
            row.sha256 !== digest.sha256 ||
            !sameReviewedImageSource(row, current.source) ||
            !sameReviewedImagePolicy(row, currentPolicy)
          )
            throw this.unavailable();
          return replay.result;
        }
        const reviewId = this.deps.ids.uuid();
        if (
          !(await this.deps.store.preview(
            scope,
            {
              ...current.source,
              ...currentPolicy,
              ...digest,
              ...owner,
              reviewId,
              previewedAt: now,
              expiresAt: new Date(now.getTime() + reviewWindowMs),
            },
            tx,
          ))
        )
          throw this.unavailable();
        const result = { reviewId };
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          idempotencyKey,
          hash,
          result,
          tx,
        );
        await this.deps.audit.record(
          scope,
          actor,
          {
            action,
            entityType,
            entityId: reviewId,
            result: 'SUCCESS',
            before: null,
            after: { channel: lookup.channel },
          },
          tx,
        );
        return result;
      },
    );
    return {
      ...identity,
      sha256: digest.sha256,
      bytes: Buffer.from(loaded.image.base64, 'base64'),
    };
  }

  async approve(
    scope: TenantContext,
    actor: ActorContext,
    rawId: string,
    input: SupportAiImageReviewApprove,
  ): Promise<SupportAiImageReviewApproved> {
    const action = 'support_ai.image.approve';
    const parsed = uuidV7Schema.safeParse(rawId);
    const denial = { action, entityType, entityId: parsed.success ? parsed.data : null };
    const hash = hashRequest({ action, reviewId: denial.entityId, sha256: input.sha256 });
    return runAuthorizedMutation(this.deps, scope, actor, reviewPermission, denial, async (tx) => {
      if (!parsed.success || input.confirmed !== true) throw this.unavailable();
      const observed = await this.deps.store.byChallenge(scope, parsed.data, tx, false);
      if (observed === null) throw this.unavailable();
      const owner = await this.checkOwner(scope, actor, observed.channel, tx);
      const now = this.deps.clock.now();
      const currentPolicy = await this.policy(scope, tx);
      const current = await this.deps.store.source(scope, observed, now, tx);
      if (current === null || currentPolicy === null) throw this.unavailable();
      const row = await this.deps.store.byChallenge(scope, parsed.data, tx);
      if (
        row === null ||
        row.adminId !== owner.adminId ||
        row.sessionId !== owner.sessionId ||
        row.sha256 !== input.sha256 ||
        !sameReviewedImageSource(row, current.source) ||
        !sameReviewedImagePolicy(row, currentPolicy)
      )
        throw this.unavailable();
      const replay = await this.deps.idempotency.find<SupportAiImageReviewApproved>(
        scope,
        actor.surface,
        input.idempotencyKey,
        hash,
        tx,
      );
      if (replay !== null) return replay.result;
      if (
        row.approvedAt !== null ||
        row.expiresAt <= now ||
        !(await this.deps.store.approve(scope, row.reviewId, now, tx))
      )
        throw this.unavailable();
      const result = { approvedAt: now.toISOString(), expiresAt: row.expiresAt.toISOString() };
      await rememberOnce(
        this.deps.idempotency,
        scope,
        actor.surface,
        input.idempotencyKey,
        hash,
        result,
        tx,
      );
      await this.deps.audit.record(
        scope,
        actor,
        {
          ...denial,
          result: 'SUCCESS',
          before: null,
          after: { channel: row.channel, provider: row.step.provider, model: row.step.model },
        },
        tx,
      );
      return result;
    });
  }

  /** Skip even the Telegram download unless a current human-reviewed source exists. */
  async loadApproved(
    scope: TenantContext,
    lookup: ReviewedImageLookup,
  ): Promise<ReviewedImageSelection | null> {
    const policy = await this.policy(scope);
    if (policy === null) return null;
    const now = this.deps.clock.now();
    const approved = await this.deps.store.reviewFor(scope, lookup);
    if (
      approved === null ||
      approved.approvedAt === null ||
      approved.spentAt !== null ||
      approved.expiresAt <= now ||
      !sameReviewedImagePolicy(approved, policy)
    )
      return null;
    const reference = await this.deps.store.source(scope, lookup, now);
    if (reference === null || !sameReviewedImageSource(approved, reference.source)) return null;
    const result = await this.deps.images.loadForReview(scope, reference);
    if (result.outcome !== 'LOADED') return null;
    const digest = normalizedImageDigest(result.image);
    if (
      digest === null ||
      digest.sha256 !== approved.sha256 ||
      digest.byteSize !== approved.byteSize
    )
      return null;
    const current = await this.deps.store.source(scope, lookup, this.deps.clock.now());
    return current !== null && sameReviewedImageSource(current.source, reference.source)
      ? { source: reference.source, image: result.image }
      : null;
  }

  async retryAtForReview(
    scope: TenantContext,
    lookup: ReviewedImageLookup,
    dueAt: Date | null,
  ): Promise<Date | null> {
    const now = this.deps.clock.now();
    if (dueAt === null) return null;
    const deadline = dueAt.getTime() + reviewWaitMs;
    if (now.getTime() >= deadline || (await this.policy(scope)) === null) return null;
    if ((await this.deps.store.source(scope, lookup, now)) === null) return null;
    const current = this.deps.clock.now().getTime();
    return current < deadline ? new Date(Math.min(deadline, current + reviewPollMs)) : null;
  }

  async sourceStillCurrent(
    scope: TenantContext,
    source: ReviewedImageSource,
    tx: TransactionScope,
  ): Promise<boolean> {
    const policy = await this.policy(scope, tx);
    if (policy === null) return false;
    const current = await this.deps.store.source(scope, source, this.deps.clock.now(), tx);
    if (current === null || !sameReviewedImageSource(current.source, source)) return false;
    const review = await this.deps.store.reviewFor(scope, source, tx);
    return (
      review !== null &&
      review.spentAt !== null &&
      sameReviewedImageSource(review, source) &&
      sameReviewedImagePolicy(review, policy)
    );
  }

  async referenceForReuse(
    scope: TenantContext,
    lookup: ReviewedImageLookup,
    tx: TransactionScope,
  ): Promise<ReviewedImageSource | null> {
    const policy = await this.policy(scope, tx);
    if (policy === null) return null;
    const current = await this.deps.store.source(scope, lookup, this.deps.clock.now(), tx);
    if (current === null) return null;
    const review = await this.deps.store.reviewFor(scope, lookup, tx);
    return review !== null &&
      review.spentAt !== null &&
      sameReviewedImageSource(review, current.source) &&
      sameReviewedImagePolicy(review, policy)
      ? current.source
      : null;
  }

  private async checkOwner(
    scope: TenantContext,
    actor: ActorContext,
    channel: ReviewedImageLookup['channel'],
    tx?: TransactionScope,
  ): Promise<{ adminId: string; sessionId: string }> {
    const adminId = uuidV7Schema.safeParse(actor.id);
    const sessionId = uuidV7Schema.safeParse(actor.sessionId);
    if (
      actor.type !== 'WEB_ADMIN' ||
      actor.impersonation !== undefined ||
      !adminId.success ||
      !sessionId.success
    )
      throw this.denied();
    await this.deps.guard.check(scope, actor, reviewPermission, tx);
    await this.deps.guard.check(
      scope,
      actor,
      channel === 'BUSINESS' ? 'business_chats.view' : 'tickets.view',
      tx,
    );
    if (!(await this.deps.ownerRoles(scope, adminId.data as AdminId, tx)).includes(OWNER_ROLE_KEY))
      throw this.denied();
    return { adminId: adminId.data, sessionId: sessionId.data };
  }

  private unavailable() {
    return errors.conflict(
      CONTROL_ERROR_CODES.INVALID_VALUE,
      'This screenshot review is unavailable or has expired.',
    );
  }

  private denied() {
    return errors.permissionDenied(
      PLATFORM_ERROR_CODES.PERMISSION_DENIED,
      'This review requires the tenant owner.',
      { permission: reviewPermission },
    );
  }
}
