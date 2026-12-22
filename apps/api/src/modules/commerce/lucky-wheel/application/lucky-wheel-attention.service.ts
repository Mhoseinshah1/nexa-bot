import {
  COMMERCE_ERROR_CODES,
  errors,
  luckyWheelAttentionQuerySchema,
  resolveLuckyWheelAwardRequestSchema,
  retryLuckyWheelAwardRequestSchema,
  type ActorContext,
  type IdempotencyStore,
  type LuckyWheelAttentionItem,
  type LuckyWheelAttentionPage,
  type LuckyWheelAttentionResult,
  type PermissionKey,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import { isPlanPrize } from '../domain/draw.js';
import { reportAttention, type LuckyWheelService } from './lucky-wheel.service.js';
import type { LiveWheelAward, WheelStore } from './ports.js';

export const WHEEL_ATTENTION_VIEW: PermissionKey = 'services.view';
/** Giving a customer something free: the same authority as a free grant on one service. */
export const WHEEL_ATTENTION_ACT: PermissionKey = 'services.grant';

/** The panel may have done it. Everything else is known not to have been given. */
function outcomeUnknown(award: LiveWheelAward): boolean {
  return (
    award.reason === 'PLAN_OUTCOME_UNKNOWN' ||
    award.reason === 'OPERATION_FAILED' ||
    award.reason === 'OPERATION_UNAVAILABLE'
  );
}

interface AttentionDeps extends AuthorizedMutationDeps {
  readonly store: WheelStore;
  readonly wheel: Pick<LuckyWheelService, 'resume'>;
  readonly idempotency: IdempotencyStore;
  readonly outbox: Pick<OutboxWriter, 'write'>;
  readonly scopeActivity: ScopeActivityReader;
}

/**
 * F-04: the rewards that were won and not delivered.
 *
 * Nothing here draws, and nothing here gives anything directly. A retry puts the award back into
 * the ordinary delivery, whose own guards make a second reward impossible: a wallet credit is one
 * ledger reference per award, a plan is one order whose id IS the award's, and a service component
 * is asked for again only when the panel definitively refused it. A resolution only records what a
 * person did. Stopping the wheel stops spins; it does not touch this queue.
 */
export class LuckyWheelAttentionService {
  constructor(private readonly deps: AttentionDeps) {}

  async list(
    scope: TenantContext,
    actor: ActorContext,
    query: unknown,
  ): Promise<LuckyWheelAttentionPage> {
    await this.deps.guard.check(scope, actor, WHEEL_ATTENTION_VIEW);
    const { cursor, limit } = luckyWheelAttentionQuerySchema.parse(query);
    const rows = await this.deps.store.attention(scope, limit + 1, cursor);
    const items = rows.slice(0, limit).map((award): LuckyWheelAttentionItem => ({
      id: award.id,
      customerId: award.customerId,
      prize: award.prize,
      planTitle: award.planSnapshot?.title ?? null,
      serviceId: award.serviceId,
      reason: award.reason,
      outcomeUnknown: outcomeUnknown(award),
      wonAt: award.createdAt.toISOString(),
      checkedAt: award.checkedAt.toISOString(),
    }));
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  async retry(
    scope: TenantContext,
    actor: ActorContext,
    request: unknown,
  ): Promise<LuckyWheelAttentionResult> {
    const { award, blocked } = await this.mutate(
      scope,
      actor,
      'lucky_wheel.retry',
      retryLuckyWheelAwardRequestSchema.parse(request),
      async (current, tx) => {
        if (current.reason === 'QUOTA_EXHAUSTED' && !(await this.hasRoom(scope, current, tx))) {
          return null;
        }
        return { ...current, status: 'DELIVERING', reason: null, checkedAt: this.now() };
      },
    );
    if (blocked) return { outcome: 'BLOCKED', reason: award.reason };
    const after = await this.deps.wheel.resume(scope, award);
    return after.status === 'NEEDS_ATTENTION'
      ? { outcome: 'BLOCKED', reason: after.reason }
      : { outcome: after.status, reason: after.reason };
  }

  async resolve(
    scope: TenantContext,
    actor: ActorContext,
    request: unknown,
  ): Promise<LuckyWheelAttentionResult> {
    const input = resolveLuckyWheelAwardRequestSchema.parse(request);
    await this.mutate(scope, actor, 'lucky_wheel.resolve', input, async (current) => {
      if (outcomeUnknown(current) && !input.panelChecked) {
        throw errors.validation(
          COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
          'The panel may already have applied this reward. Check it, then confirm that you did.',
          { reason: 'PANEL_NOT_CHECKED' },
        );
      }
      return {
        ...current,
        resolution: input.resolution,
        resolutionNote: input.note,
        resolvedAt: this.now(),
        resolvedByAdminId: actor.id,
      };
    });
    return { outcome: 'RESOLVED', reason: null };
  }

  private now(): Date {
    return this.deps.clock.now();
  }

  /**
   * The quota the owner has published NOW for this prize row, since raising it is how an exhausted
   * one is put right. `allocated` leaves out the awards still waiting for room, this one included.
   */
  private async hasRoom(scope: TenantContext, award: LiveWheelAward, tx: TransactionScope) {
    if (!isPlanPrize(award.prize)) return true;
    const published = (await this.deps.store.config(scope, tx, 'share'))?.published.find(
      ({ id }) => id === award.prize.id,
    );
    const quota =
      published !== undefined && isPlanPrize(published) ? published.quota : award.prize.quota;
    return (await this.deps.store.allocated(scope, award.prize.id, tx)) < quota;
  }

  private mutate(
    scope: TenantContext,
    actor: ActorContext,
    action: 'lucky_wheel.retry' | 'lucky_wheel.resolve',
    { idempotencyKey, ...body }: { readonly idempotencyKey: string; readonly awardId: string },
    change: (current: LiveWheelAward, tx: TransactionScope) => Promise<LiveWheelAward | null>,
  ): Promise<{ award: LiveWheelAward; blocked: boolean }> {
    const key = `${action}:${actor.id}:${idempotencyKey}`;
    const hash = hashRequest(body);
    const { store, idempotency, audit, outbox } = this.deps;
    const missing = () =>
      errors.conflict(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This reward is not waiting for an operator.',
      );
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      WHEEL_ATTENTION_ACT,
      { action, entityType: 'LuckyWheelAward', entityId: body.awardId },
      async (tx) => {
        const replay = await idempotency.find<{ blocked: boolean }>(scope, 'WEB', key, hash, tx);
        if (replay !== null) {
          const award = await store.liveAwardOf(scope, body.awardId, tx);
          if (award === null) throw missing();
          return { award, blocked: replay.result.blocked };
        }
        if (actor.id === null || !(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw missing();
        }
        // The spin takes the quota lock before it writes an award; so does this.
        const seen = await store.liveAwardOf(scope, body.awardId);
        if (seen === null) throw missing();
        if (isPlanPrize(seen.prize)) await store.lock(scope, `quota:${seen.prize.id}`, tx);
        const before = await store.liveAwardOf(scope, body.awardId, tx);
        if (before?.status !== 'NEEDS_ATTENTION' || before.resolution !== null) throw missing();
        const after = await change(before, tx);
        if (after !== null) {
          if (!(await store.updateLive(scope, before, after, tx))) throw missing();
          await reportAttention(this.deps.opsLog, scope, before, after, tx);
          await outbox.write(tx, actor, {
            eventType: 'LuckyWheelAwardChanged',
            aggregateType: 'LuckyWheelAward',
            aggregateId: after.id,
            payload: { status: after.status },
          });
        }
        await audit.record(
          scope,
          actor,
          {
            action,
            entityType: 'LuckyWheelAward',
            entityId: before.id,
            before: { status: before.status, reason: before.reason },
            after:
              after === null
                ? { status: before.status, reason: before.reason, changed: false }
                : {
                    status: after.status,
                    reason: after.reason,
                    ...(after.resolution === null
                      ? {}
                      : { resolution: after.resolution, note: after.resolutionNote }),
                  },
            result: 'SUCCESS',
          },
          tx,
        );
        const blocked = after === null;
        await rememberOnce(idempotency, scope, 'WEB', key, hash, { blocked }, tx);
        return { award: after ?? before, blocked };
      },
    );
  }
}
