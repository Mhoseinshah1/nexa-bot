import {
  COMMERCE_ERROR_CODES,
  CONTROL_ERROR_CODES,
  DIGITAL_SUBSCRIPTION_DAYS_KEY,
  digitalSubscriptionActivateSchema,
  digitalSubscriptionCorrectSchema,
  digitalSubscriptionListQuerySchema,
  digitalSubscriptionRemindersSchema,
  errors,
  type ActorContext,
  type DigitalShopSubscription,
  type DigitalSubscription,
  type DigitalSubscriptionDetail,
  type DigitalSubscriptionList,
  type FeatureFlagKey,
  type IdGenerator,
  type IdempotencyStore,
  type ScopeContext,
  type SettingKey,
  type TenantContext,
  type UserId,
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
import type { CustomerNotifier } from '../../messaging/application/customer-notifier.js';
import type {
  DigitalSubscriptionRepository,
  DigitalSubscriptionRow,
  HeldSubscription,
} from './ports.js';

const VIEW = 'digital.orders.view';
const MANAGE = 'digital.fulfillment.manage';
const CUSTOMERS = 'users.view';
const DAY_MS = 86_400_000;
/** No correction puts an end further away than this. */
const MAX_AHEAD_MS = 3650 * DAY_MS;
export const DIGITAL_SUBSCRIPTION_SWEEP_LIMIT = 200;

interface Deps extends AuthorizedMutationDeps {
  readonly repository: DigitalSubscriptionRepository;
  readonly notifier: Pick<CustomerNotifier, 'notify'>;
  readonly settings: {
    valueOf<T>(scope: ScopeContext, key: SettingKey, tx?: unknown): Promise<T>;
  };
  readonly features: {
    isEnabled(scope: ScopeContext, key: FeatureFlagKey, tx?: unknown): Promise<boolean>;
  };
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly ids: IdGenerator;
}

/**
 * The periods of timed digital products, and the reminders before they end.
 *
 * These are the shop's own dates. Confirming an activation or correcting an end changes what the
 * shop shows and when it reminds; it renews nothing at a supplier and moves no money.
 */
export class DigitalSubscriptionService {
  constructor(private readonly deps: Deps) {}

  async list(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<DigitalSubscriptionList> {
    await this.deps.guard.check(scope, actor, VIEW);
    const named = await this.deps.guard.has(scope, actor, CUSTOMERS);
    const query = digitalSubscriptionListQuerySchema.parse(input);
    if (!named && query.customerId !== undefined) {
      await this.deps.guard.check(scope, actor, CUSTOMERS);
    }
    const { rows, totals } = await this.deps.uow.run(scope, (tx) =>
      this.deps.repository.page(
        scope,
        { ...query, limit: query.limit + 1, searchCustomer: named },
        this.deps.clock.now(),
        tx,
      ),
    );
    const page = rows.slice(0, query.limit);
    return {
      items: page.map((row) => view(row, named)),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.cursor ?? null) : null,
      totals,
    };
  }

  /** Export the complete filtered result, subject to the same visibility rules as the list. */
  async exportRows(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<readonly DigitalSubscription[]> {
    const action = 'digital_subscription.export';
    const denial = {
      action,
      entityType: 'Order',
      entityId: null,
      relatedPermissions: [CUSTOMERS] as const,
    };
    return runAuthorizedMutation(this.deps, scope, actor, VIEW, denial, async (tx) => {
      const query = digitalSubscriptionListQuerySchema
        .omit({ cursor: true, limit: true })
        .parse(input);
      const named = await this.deps.guard.has(scope, actor, CUSTOMERS, tx);
      if (!named && query.customerId !== undefined) {
        await this.deps.guard.check(scope, actor, CUSTOMERS, tx);
      }
      const limit = 10_000;
      const now = this.deps.clock.now();
      const items: DigitalSubscription[] = [];
      let cursor: string | undefined;
      do {
        const result = await this.deps.repository.page(
          scope,
          {
            ...query,
            limit: 101,
            searchCustomer: named,
            ...(cursor === undefined ? {} : { cursor }),
          },
          now,
          tx,
        );
        const page = result.rows.slice(0, 100);
        items.push(...page.map((row) => view(row, named)));
        if (items.length > limit || (items.length === limit && result.rows.length > 100)) {
          throw errors.validation(
            CONTROL_ERROR_CODES.INVALID_VALUE,
            `This export has more than ${String(limit)} rows. Narrow the filters.`,
            { limit },
          );
        }
        cursor = result.rows.length > 100 ? page.at(-1)?.cursor : undefined;
      } while (cursor !== undefined);
      await this.deps.audit.record(
        scope,
        actor,
        {
          action,
          entityType: 'Order',
          entityId: null,
          before: null,
          after: { rows: items.length, filters: query },
          result: 'SUCCESS',
        },
        tx,
      );
      return items;
    });
  }

  async detail(
    scope: TenantContext,
    actor: ActorContext,
    orderId: string,
  ): Promise<DigitalSubscriptionDetail> {
    await this.deps.guard.check(scope, actor, VIEW);
    const named = await this.deps.guard.has(scope, actor, CUSTOMERS);
    const found = await this.deps.uow.run(scope, (tx) =>
      this.deps.repository.detail(scope, orderId, this.deps.clock.now(), tx),
    );
    if (found === null) throw notFound();
    return { ...found, subscription: view(found.subscription, named) };
  }

  /** What its own customer sees. The caller has checked whose order it is. */
  forOrder(scope: TenantContext, orderId: string): Promise<DigitalShopSubscription | null> {
    return this.deps.repository.forOrder(scope, orderId, this.deps.clock.now());
  }

  activate(scope: TenantContext, actor: ActorContext, input: unknown) {
    const { idempotencyKey, ...command } = digitalSubscriptionActivateSchema.parse(input);
    return this.once(
      scope,
      actor,
      'digital_subscription.activate',
      command,
      idempotencyKey,
      async (held, adminId, tx) => {
        if (held.startsAt !== null) throw refused('ALREADY_STARTED');
        const at = this.deps.clock.now();
        const startsAt = new Date(command.startsAt);
        if (startsAt < held.deliveredAt || startsAt > at) throw refused('START_OUT_OF_RANGE');
        const endsAt = new Date(startsAt.getTime() + held.durationDays * DAY_MS);
        const { orderId } = command;
        await this.deps.repository.activate(scope, { orderId, startsAt, endsAt, adminId, at }, tx);
        return { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() };
      },
    );
  }

  correctEnd(scope: TenantContext, actor: ActorContext, input: unknown) {
    const { idempotencyKey, ...command } = digitalSubscriptionCorrectSchema.parse(input);
    return this.once(
      scope,
      actor,
      'digital_subscription.correct_end',
      command,
      idempotencyKey,
      async (held, adminId, tx) => {
        if (held.startsAt === null || held.endsAt === null) throw refused('NOT_STARTED');
        if (held.endsAt.getTime() !== Date.parse(command.expectedEndsAt)) throw refused('CHANGED');
        const at = this.deps.clock.now();
        const endsAt = new Date(command.endsAt);
        if (endsAt <= held.startsAt || endsAt.getTime() > at.getTime() + MAX_AHEAD_MS) {
          throw refused('END_OUT_OF_RANGE');
        }
        const { orderId, reason } = command;
        await this.deps.repository.correct(scope, { orderId, endsAt, reason, adminId, at }, tx);
        return { endsAt: endsAt.toISOString(), reason };
      },
    );
  }

  setReminders(scope: TenantContext, actor: ActorContext, input: unknown) {
    const { idempotencyKey, ...command } = digitalSubscriptionRemindersSchema.parse(input);
    return this.once(
      scope,
      actor,
      'digital_subscription.reminders',
      command,
      idempotencyKey,
      async (_held, _adminId, tx) => {
        await this.deps.repository.setReminders(scope, command.orderId, command.enabled, tx);
        return { reminders: command.enabled };
      },
    );
  }

  /**
   * One pass: each period's latest due step, recorded and queued in one transaction. The step's row
   * is unique, so a restart, a retry or a second worker announces nothing twice; a step that was
   * already past when the period was set is never sent.
   */
  async runOnce(scope: TenantContext): Promise<number> {
    const now = this.deps.clock.now();
    return this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 0;
      const [before, ended, respectOptOut] = await Promise.all([
        this.deps.features.isEnabled(scope, 'digital_subscription_reminders', tx),
        this.deps.features.isEnabled(scope, 'digital_subscription_ended_notice', tx),
        this.deps.features.isEnabled(scope, 'customer_reminder_opt_out', tx),
      ]);
      if (!before && !ended) return 0;
      const days = before
        ? await this.deps.settings.valueOf<readonly number[]>(
            scope,
            DIGITAL_SUBSCRIPTION_DAYS_KEY,
            tx,
          )
        : [];
      const due = await this.deps.repository.due(
        scope,
        { before, days, ended, respectOptOut, now, limit: DIGITAL_SUBSCRIPTION_SWEEP_LIMIT },
        tx,
      );
      let told = 0;
      for (const step of due) {
        const id = this.deps.ids.uuid();
        if (!(await this.deps.repository.recordReminder(scope, { ...step, id, at: now }, tx))) {
          continue;
        }
        const kind = step.days === 0 ? 'DIGITAL_SUBSCRIPTION_ENDED' : 'DIGITAL_SUBSCRIPTION_ENDING';
        if (await this.deps.notifier.notify(scope, step.customerId as UserId, kind, id, now, tx)) {
          told += 1;
        }
      }
      return told;
    });
  }

  private async once(
    scope: TenantContext,
    actor: ActorContext,
    action: string,
    command: { readonly orderId: string },
    key: string,
    work: (
      held: HeldSubscription,
      adminId: string,
      tx: TransactionScope,
    ) => Promise<Record<string, unknown>>,
  ): Promise<DigitalSubscriptionDetail> {
    const { orderId } = command;
    const denial = { action, entityType: 'Order', entityId: orderId };
    try {
      await this.deps.guard.check(scope, actor, MANAGE);
      if (actor.type === 'SYSTEM_JOB' || actor.id === null) throw refused('OPERATOR_REQUIRED');
    } catch (error) {
      await recordMutationDenial(this.deps, scope, actor, MANAGE, denial, error);
      throw error;
    }
    const adminId = actor.id;
    const requestHash = hashRequest(command);
    const stored = `${action}:${key}`;
    await runAuthorizedMutation(this.deps, scope, actor, MANAGE, denial, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw refused('STOPPED');
      const held = await this.deps.repository.hold(scope, orderId, tx);
      if (held === null) throw notFound();
      const { idempotency } = this.deps;
      if ((await idempotency.find(scope, 'WEB', stored, requestHash, tx)) !== null) return;
      if (!held.standing) throw refused('ORDER_TAKEN_BACK');
      const after = await work(held, adminId, tx);
      await this.deps.audit.record(
        scope,
        actor,
        {
          action,
          entityType: 'Order',
          entityId: orderId,
          before: {
            startsAt: held.startsAt?.toISOString() ?? null,
            endsAt: held.endsAt?.toISOString() ?? null,
            reminders: held.reminders,
          },
          after,
          result: 'SUCCESS',
        },
        tx,
      );
      await rememberOnce(idempotency, scope, 'WEB', stored, requestHash, { done: true }, tx);
    });
    return this.detail(scope, actor, orderId);
  }
}

function view(
  { cursor: _cursor, ...row }: DigitalSubscriptionRow,
  named: boolean,
): DigitalSubscription {
  return named ? row : { ...row, customer: null };
}

const notFound = () =>
  errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'This order has no subscription.');
const refused = (reason: string) =>
  errors.conflict(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    'This subscription cannot be changed that way.',
    { reason },
  );
