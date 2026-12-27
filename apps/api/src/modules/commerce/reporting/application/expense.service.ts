import {
  COMMERCE_ERROR_CODES,
  EXPENSE_MAX_AGE_DAYS,
  errors,
  expenseRecordSchema,
  expenseVoidSchema,
  type ActorContext,
  type IdGenerator,
  type IdempotencyStore,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { ExpenseRepository, ReportPeriodResolver, ReportPresentationReader } from './ports.js';
import type { ReportAccess } from './report-access.js';

const DAY_MS = 86_400_000;
const PERMISSION = 'settings.edit';

interface Deps extends AuthorizedMutationDeps {
  readonly repository: Pick<ExpenseRepository, 'insert' | 'void'>;
  readonly access: Pick<ReportAccess, 'requireOwner'>;
  readonly periods: ReportPeriodResolver;
  readonly presentation: ReportPresentationReader;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly ids: IdGenerator;
}

/**
 * The owner's running costs. Writing one takes the owner role on top of its permission, like every
 * other cost. Nothing here moves money: a row is what the owner says was spent outside the shop.
 */
export class ExpenseService {
  constructor(private readonly deps: Deps) {}

  async record(scope: TenantContext, actor: ActorContext, body: unknown): Promise<{ id: string }> {
    const { idempotencyKey, ...input } = expenseRecordSchema.parse(body);
    const { timezone } = await this.deps.presentation.presentationFor(scope);
    return this.once(scope, actor, 'expense.record', null, idempotencyKey, input, async (write) => {
      const { now, adminId, tx } = write;
      // Where that day begins in the shop's own time zone, by the rule its reports use.
      const incurredAt = this.deps.periods.resolve(
        { range: 'CUSTOM', from: input.day, to: input.day },
        now,
        { timezone, calendar: 'gregorian' },
      ).current.start;
      if (
        incurredAt > now ||
        now.getTime() - incurredAt.getTime() > EXPENSE_MAX_AGE_DAYS * DAY_MS
      ) {
        throw refused('This day is in the future or too long ago.', 'EXPENSE_DAY');
      }
      const id = this.deps.ids.uuid();
      const { amountMinor, day: _day, ...row } = input;
      await this.deps.repository.insert(
        scope,
        { ...row, id, amount: BigInt(amountMinor), incurredAt, adminId, at: now },
        tx,
      );
      return { id, after: { ...input, incurredAt: incurredAt.toISOString() } };
    });
  }

  void(scope: TenantContext, actor: ActorContext, body: unknown): Promise<{ id: string }> {
    const { idempotencyKey, ...input } = expenseVoidSchema.parse(body);
    return this.once(
      scope,
      actor,
      'expense.void',
      input.id,
      idempotencyKey,
      input,
      async ({ now, adminId, tx }) => {
        const done = await this.deps.repository.void(scope, { ...input, adminId, at: now }, tx);
        if (done === 'ABSENT') {
          throw errors.notFound(COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID, 'Unknown cost.');
        }
        if (done === 'ALREADY') throw refused('This cost is already voided.', 'EXPENSE_VOIDED');
        return { id: input.id, after: { voided: true, reason: input.reason } };
      },
    );
  }

  private once(
    scope: TenantContext,
    actor: ActorContext,
    action: string,
    entityId: string | null,
    idempotencyKey: string,
    request: object,
    work: (write: {
      readonly now: Date;
      readonly adminId: string;
      readonly tx: TransactionScope;
    }) => Promise<{ readonly id: string; readonly after: Record<string, unknown> }>,
  ): Promise<{ id: string }> {
    const { idempotency, audit, clock } = this.deps;
    const key = `${action}:${String(actor.id)}:${idempotencyKey}`;
    const hash = hashRequest(request);
    const entityType = 'OperatingExpense';
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      PERMISSION,
      { action, entityType, entityId },
      async (tx) => {
        await this.deps.access.requireOwner(scope, actor, PERMISSION, tx);
        if (actor.id === null || !(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw refused('This installation has stopped accepting work.', 'STOPPED');
        }
        const replay = await idempotency.find<{ id: string }>(scope, 'WEB', key, hash, tx);
        if (replay !== null) return replay.result;
        const { id, after } = await work({ now: clock.now(), adminId: actor.id, tx });
        await audit.record(
          scope,
          actor,
          { action, entityType, entityId: id, before: null, after, result: 'SUCCESS' },
          tx,
        );
        await rememberOnce(idempotency, scope, 'WEB', key, hash, { id }, tx);
        return { id };
      },
    );
  }
}

const refused = (message: string, reason: string) =>
  errors.conflict(COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID, message, { reason });
