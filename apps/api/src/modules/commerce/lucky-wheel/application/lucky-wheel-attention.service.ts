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
  type LuckyWheelResolution,
  type PermissionKey,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { OperationalConditionReader } from '../../../platform/opslog/application/ports.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import { reportAttention, type LuckyWheelService } from './lucky-wheel.service.js';
import {
  WHEEL_ECONOMICS_LOCK,
  type LuckyWheelEconomicsService,
} from './lucky-wheel-economics.service.js';
import type { LiveWheelAward, WheelFulfillment, WheelStore } from './ports.js';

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
  readonly wheel: Pick<LuckyWheelService, 'retryDelivery'>;
  readonly conditions: Pick<OperationalConditionReader, 'openConditions'>;
  readonly economics: Pick<LuckyWheelEconomicsService, 'hasRoom'>;
  readonly fulfillment: Pick<WheelFulfillment, 'releaseRefusal'>;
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
 * person did; closing one gives its quota and budget back only with a confirmed non-delivery. Stopping the wheel stops spins; it does not touch this queue.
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
    return this.mutate(
      scope,
      actor,
      'lucky_wheel.retry',
      retryLuckyWheelAwardRequestSchema.parse(request),
      async (current, tx) => {
        if (
          current.reason === 'QUOTA_EXHAUSTED' &&
          !(await this.deps.economics.hasRoom(scope, current, tx))
        ) {
          return null;
        }
        return this.deps.wheel.retryDelivery(scope, current, tx);
      },
    );
  }

  async resolve(
    scope: TenantContext,
    actor: ActorContext,
    request: unknown,
  ): Promise<LuckyWheelAttentionResult> {
    const input = resolveLuckyWheelAwardRequestSchema.parse(request);
    return this.mutate(scope, actor, 'lucky_wheel.resolve', input, async (current, tx) => {
      if (outcomeUnknown(current) && !input.panelChecked) {
        throw errors.validation(
          COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
          'The panel may already have applied this reward. Check it, then confirm that you did.',
          { reason: 'PANEL_NOT_CHECKED' },
        );
      }
      if (input.nonDeliveryConfirmed) await this.assertReleasable(scope, current, input, tx);
      return {
        ...current,
        nonDeliveryConfirmed: input.nonDeliveryConfirmed,
        resolution: input.resolution,
        resolutionNote: input.note,
        resolvedAt: this.now(),
        resolvedByAdminId: actor.id,
      };
    });
  }

  private now(): Date {
    return this.deps.clock.now();
  }

  /**
   * Giving quota and budget back takes more than closing the follow-up: the operator states that
   * nothing was given, and the records must agree and hold nothing that could still give it.
   */
  private async assertReleasable(
    scope: TenantContext,
    award: LiveWheelAward,
    { resolution }: { readonly resolution: LuckyWheelResolution },
    tx: TransactionScope,
  ) {
    const reason =
      resolution !== 'CLOSED'
        ? 'NOT_CLOSED'
        : await this.deps.fulfillment.releaseRefusal(scope, award, tx);
    if (reason !== null) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This reward was given, or may still be given, so its quota and budget stay taken.',
        { reason },
      );
    }
  }

  private mutate(
    scope: TenantContext,
    actor: ActorContext,
    action: 'lucky_wheel.retry' | 'lucky_wheel.resolve',
    { idempotencyKey, ...body }: { readonly idempotencyKey: string; readonly awardId: string },
    change: (current: LiveWheelAward, tx: TransactionScope) => Promise<LiveWheelAward | null>,
  ): Promise<LuckyWheelAttentionResult> {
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
        const replay = await idempotency.find<LuckyWheelAttentionResult>(
          scope,
          'WEB',
          key,
          hash,
          tx,
        );
        if (replay !== null) return replay.result;
        if (actor.id === null || !(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw missing();
        }
        // The spin's own order: the table, then what may be promised, then the award.
        await store.config(scope, tx, 'share');
        await store.lock(scope, WHEEL_ECONOMICS_LOCK, tx);
        const before = await store.liveAwardOf(scope, body.awardId, tx, 'update');
        const completed = await idempotency.find<LuckyWheelAttentionResult>(
          scope,
          'WEB',
          key,
          hash,
          tx,
        );
        if (completed !== null) return completed.result;
        if (before?.status !== 'NEEDS_ATTENTION' || before.resolution !== null) throw missing();
        const after = await change(before, tx);
        if (after !== null) {
          if (!(await store.updateLive(scope, before, after, tx))) throw missing();
          await reportAttention(this.deps.opsLog, this.deps.conditions, scope, before, after, tx);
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
                      : {
                          resolution: after.resolution,
                          nonDeliveryConfirmed: after.nonDeliveryConfirmed,
                          note: after.resolutionNote,
                        }),
                  },
            result: 'SUCCESS',
          },
          tx,
        );
        let result: LuckyWheelAttentionResult;
        if (after === null) {
          result = { outcome: 'BLOCKED', reason: before.reason };
        } else if (action === 'lucky_wheel.resolve') {
          result = { outcome: 'RESOLVED', reason: null };
        } else {
          result = {
            outcome:
              after.status === 'NEEDS_ATTENTION' || after.status === 'FORFEITED'
                ? 'BLOCKED'
                : after.status,
            reason: after.reason,
          };
        }
        await rememberOnce(idempotency, scope, 'WEB', key, hash, result, tx);
        return result;
      },
    );
  }
}
