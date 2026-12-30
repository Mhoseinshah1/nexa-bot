import {
  adminIdSchema,
  COMMERCE_ERROR_CODES,
  errors,
  OWNER_ROLE_KEY,
  supplierRehearsalCommandSchema,
  supplierRehearsalQuerySchema,
  supplierRehearsalPageSchema,
  systemJobActor,
  type ActorContext,
  type CorrelationId,
  type IdGenerator,
  type IdempotencyStore,
  type SupplierRehearsalCommand,
  type SupplierRehearsalPage,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import type { AdminRepository } from '../../../platform/identity/application/ports.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { ReportAccess } from '../../reporting/application/report-access.js';

export const SUPPLIER_JOB = 'supplier-rehearsal';
const grants = [
  'digital.catalog.edit',
  'reports.view',
  'digital.fulfillment.manage',
  'digital.reconcile',
] as const;
type Change = {
  id: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
};
type Policy = SupplierRehearsalPage['policies'][number] & { adminId: string };
export type RehearsalPolicy = Omit<Policy, 'committedMinor'>;
export interface SupplierRehearsalStore {
  lock(scope: TenantContext, tx: TransactionScope): Promise<void>;
  list(
    scope: TenantContext,
    cursor: string | undefined,
    tx: TransactionScope,
  ): Promise<SupplierRehearsalPage>;
  change(
    scope: TenantContext,
    command: SupplierRehearsalCommand,
    adminId: string,
    id: string,
    at: Date,
    tx: TransactionScope,
  ): Promise<Change | null>;
  enabled(scope: TenantContext, tx: TransactionScope): Promise<RehearsalPolicy[]>;
  next(
    scope: TenantContext,
    active: RehearsalPolicy[],
    at: Date,
    tx: TransactionScope,
  ): Promise<{ stepId: string; intentId: string | null }[]>;
  reserve(
    scope: TenantContext,
    stepId: string,
    id: string,
    active: RehearsalPolicy[],
    at: Date,
    tx: TransactionScope,
  ): Promise<Change | null>;
  execute(
    scope: TenantContext,
    stepId: string,
    intentId: string,
    active: RehearsalPolicy[],
    at: Date,
    tx: TransactionScope,
  ): Promise<Change | null>;
}

interface Deps extends AuthorizedMutationDeps {
  repository: SupplierRehearsalStore;
  access: Pick<ReportAccess, 'authorize' | 'requireOwner'>;
  admins: Pick<AdminRepository, 'findById' | 'roleKeysFor'>;
  idempotency: IdempotencyStore;
  ids: IdGenerator;
  scopeActivity: ScopeActivityReader;
  shopEnabled: (scope: TenantContext, tx: TransactionScope) => Promise<boolean>;
}
const unavailable = () =>
  errors.conflict(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    'Supplier rehearsal is unavailable or changed.',
  );

export class SupplierRehearsalService {
  constructor(private readonly deps: Deps) {}
  async list(scope: TenantContext, actor: ActorContext, input: unknown) {
    await this.deps.access.authorize(scope, actor, 'reports.view');
    for (const grant of grants)
      if (grant !== 'reports.view') await this.deps.guard.check(scope, actor, grant);
    const { cursor } = supplierRehearsalQuerySchema.parse(input);
    return this.deps.uow.run(scope, async (tx) =>
      supplierRehearsalPageSchema.parse(await this.deps.repository.list(scope, cursor, tx)),
    );
  }

  async command(scope: TenantContext, actor: ActorContext, body: unknown) {
    const command = supplierRehearsalCommandSchema.parse(body);
    const action = 'digital.supplier.rehearsal.' + command.action.toLowerCase();
    const entityType = 'DigitalSupplier';
    const denial = {
      action,
      entityType,
      entityId: 'intentId' in command ? command.intentId : null,
      relatedPermissions: grants,
    };
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      'digital.reconcile',
      denial,
      async (tx) => {
        const { repository, guard, access, idempotency, ids, clock } = this.deps;
        await repository.lock(scope, tx);
        for (const grant of grants) await guard.check(scope, actor, grant, tx);
        await access.requireOwner(scope, actor, 'reports.view', tx);
        if (actor.impersonation !== undefined) throw unavailable();
        const adminId = adminIdSchema.parse(actor.id);
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw unavailable();
        const key = 'supplier-rehearsal:' + adminId + ':' + command.idempotencyKey;
        const hash = hashRequest(command);
        const previous = await idempotency.find<{ id: string }>(scope, 'WEB', key, hash, tx);
        if (previous) return previous.result;
        if (command.action === 'ENABLE' && !(await this.deps.shopEnabled(scope, tx)))
          throw unavailable();
        const change = await repository.change(
          scope,
          command,
          adminId,
          ids.uuid(),
          clock.now(),
          tx,
        );
        if (!change) throw unavailable();
        await this.audit(scope, actor, action, change, tx);
        const result = { id: change.id };
        await rememberOnce(idempotency, scope, 'WEB', key, hash, result, tx);
        return result;
      },
    );
  }

  private audit(
    scope: TenantContext,
    actor: ActorContext,
    action: string,
    { id, before, after }: Change,
    tx: TransactionScope,
  ) {
    return this.deps.audit.record(
      scope,
      actor,
      { action, entityType: 'DigitalSupplier', entityId: id, before, after, result: 'SUCCESS' },
      tx,
    );
  }

  private async active(scope: TenantContext, tx: TransactionScope) {
    const policies = await this.deps.repository.enabled(scope, tx);
    const active: RehearsalPolicy[] = [];
    if (!policies.length || !(await this.deps.shopEnabled(scope, tx))) return active;
    for (const policy of policies) {
      const id = adminIdSchema.parse(policy.adminId);
      const owner = await this.deps.admins.findById(scope, id, tx);
      if (owner?.status !== 'ACTIVE' || owner.kind === 'HOST') continue;
      if (!(await this.deps.admins.roleKeysFor(scope, id, tx)).includes(OWNER_ROLE_KEY)) continue;
      const permissions = await this.deps.guard.permissionsIfActive(scope, id, tx);
      if (grants.every((grant) => permissions.has(grant))) active.push(policy);
    }
    return active;
  }

  // The worker never borrows the owner's identity. Its only authority is to
  // advance isolated simulations while both the tenant and the grant are live.
  private async advance<T>(
    scope: TenantContext,
    correlation: CorrelationId,
    work: (actor: ActorContext, active: RehearsalPolicy[], tx: TransactionScope) => Promise<T>,
  ) {
    const actor = systemJobActor(SUPPLIER_JOB, correlation);
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      'maintenance.run',
      {
        action: 'digital.supplier.rehearsal.advance',
        entityType: 'DigitalSupplier',
        entityId: null,
      },
      async (tx) => {
        await this.deps.repository.lock(scope, tx);
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return null;
        return work(actor, await this.active(scope, tx), tx);
      },
    );
  }

  // A durable reservation survives termination between the two transactions.
  // Concurrent workers may pick the same intent. Only RESERVED can dispatch.
  async reserve(scope: TenantContext, correlation: CorrelationId) {
    return this.advance(scope, correlation, async (actor, active, tx) => {
      const { repository, clock, ids } = this.deps;
      const batch = await repository.next(scope, active, clock.now(), tx);
      for (const next of batch) {
        if (next.intentId !== null) return { stepId: next.stepId, intentId: next.intentId };
        const change = await repository.reserve(
          scope,
          next.stepId,
          ids.uuid(),
          active,
          clock.now(),
          tx,
        );
        if (!change) continue;
        await this.audit(scope, actor, 'digital.supplier.rehearsal.reserve', change, tx);
        return { stepId: next.stepId, intentId: change.id };
      }
      return null;
    });
  }

  async tick(scope: TenantContext, correlation: CorrelationId) {
    const pending = await this.reserve(scope, correlation);
    if (!pending) return false;
    return this.advance(scope, correlation, async (actor, active, tx) => {
      const change = await this.deps.repository.execute(
        scope,
        pending.stepId,
        pending.intentId,
        active,
        this.deps.clock.now(),
        tx,
      );
      if (!change) return false;
      await this.audit(scope, actor, 'digital.supplier.rehearsal.execute', change, tx);
      return true;
    });
  }
}
