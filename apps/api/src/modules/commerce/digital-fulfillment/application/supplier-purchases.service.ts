import {
  COMMERCE_ERROR_CODES,
  PLATFORM_ERROR_CODES,
  supplierReportSchema,
  supplierCostReviewSchema,
  type SupplierCostReview,
  supplierReportQuerySchema,
  digitalSupplierCommandSchema,
  digitalSupplierSimulationSchema,
  type DigitalSupplierSimulation,
  digitalSupplierPurchaseQuerySchema,
  digitalSupplierReconciliationSchema,
  errors,
  type ActorContext,
  type DigitalSupplierCommand,
  type DigitalSupplierPurchasePage,
  type DigitalSupplierStart,
  type IdGenerator,
  type IdempotencyStore,
  type TenantContext,
} from '@nexa/contracts';
import { z } from 'zod';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { isUniqueViolation } from '../../../../infrastructure/persistence/sqlstate.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { CostService } from '../../costs/application/cost.service.js';
import type { ReportAccess } from '../../reporting/application/report-access.js';
import type { SupplierRepository } from './supplier-purchases.ports.js';

import { supplierReport } from './supplier-report.js';

const CONFIGURE = 'digital.catalog.edit';
const MANAGE = 'digital.fulfillment.manage';
const RECONCILE = 'digital.reconcile';
type Recorded = { readonly id: string };
type AuditedWrite = Recorded & {
  readonly before: Record<string, unknown> | null;
  readonly after: Record<string, unknown>;
};

interface Deps extends AuthorizedMutationDeps {
  readonly repository: SupplierRepository;
  readonly costs: Pick<CostService, 'recordSupplierCharge'>;
  readonly access: Pick<ReportAccess, 'authorize' | 'requireOwner'>;
  readonly idempotency: IdempotencyStore;
  readonly ids: IdGenerator;
  readonly scopeActivity: ScopeActivityReader;
}

function conflict(message: string) {
  return errors.conflict(COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID, message);
}

export class SupplierPurchasesService {
  constructor(private readonly deps: Deps) {}

  async catalog(scope: TenantContext, actor: ActorContext) {
    await this.deps.access.authorize(scope, actor, 'reports.view');
    return this.deps.uow.run(scope, (tx) => this.deps.repository.catalog(scope, tx));
  }

  async configure(scope: TenantContext, actor: ActorContext, input: unknown): Promise<Recorded> {
    const command = digitalSupplierCommandSchema.parse(input);
    const id = 'id' in command ? command.id : this.deps.ids.uuid();
    try {
      return await this.write(
        scope,
        actor,
        CONFIGURE,
        'digital.supplier.configure',
        id,
        command,
        async (tx) => {
          const change = await this.deps.repository.configure(
            scope,
            command,
            id,
            this.deps.clock.now(),
            tx,
          );
          if (change === null) {
            throw conflict('The supplier, mapping, or digital variant is unavailable.');
          }
          if (change === 'UNCHANGED') {
            throw conflict('The supplier configuration is unchanged.');
          }
          return { id, ...change };
        },
      );
    } catch (error) {
      if (
        isUniqueViolation(error, 'dp_suppliers_name_key') ||
        isUniqueViolation(error, 'dp_supplier_mappings_sku_key')
      ) {
        throw conflict('The supplier name or mapping is already in use.');
      }
      throw error;
    }
  }

  async options(scope: TenantContext, actor: ActorContext, input: unknown) {
    await this.deps.guard.check(scope, actor, MANAGE);
    const stepId = z.uuid().parse(input);
    const operatorId = z.uuid().parse(actor.id);
    return this.deps.uow.run(scope, async (tx) => ({
      items: await this.deps.repository.options(
        scope,
        stepId,
        operatorId,
        this.deps.clock.now(),
        tx,
      ),
    }));
  }

  async plan(
    scope: TenantContext,
    actor: ActorContext,
    stepId: string,
    intentId: string,
    input: DigitalSupplierStart,
    at: Date,
    tx: TransactionScope,
  ): Promise<void> {
    const supplierId = await this.deps.repository.plan(scope, stepId, intentId, input, at, tx);
    if (supplierId === null) {
      throw conflict('The supplier mapping is unavailable or the purchase exceeds its limit.');
    }
    // Neither the mapping nor the name identifies the historical supplier after an edit.
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: 'digital.supplier.plan',
        entityType: 'DigitalSupplier',
        entityId: intentId,
        before: null,
        after: { supplierId, mappingId: input.mappingId },
        result: 'SUCCESS',
      },
      tx,
    );
  }

  async simulate(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
    body: unknown,
  ): Promise<Recorded> {
    const intentId = z.uuid().parse(input);
    const command = digitalSupplierSimulationSchema.parse(body);
    return this.write(
      scope,
      actor,
      RECONCILE,
      'digital.supplier.simulate',
      intentId,
      command,
      async (tx) => {
        const change = await this.deps.repository.simulate(
          scope,
          intentId,
          z.uuid().parse(actor.id),
          command,
          this.deps.clock.now(),
          tx,
        );
        if (!change) throw conflict('This simulation is unavailable or the transition is unsafe.');
        return { id: intentId, ...change };
      },
    );
  }

  async report(scope: TenantContext, actor: ActorContext, input: unknown) {
    await this.deps.access.authorize(scope, actor, 'reports.view');
    const query = supplierReportQuerySchema.parse(input);
    const read = async (tx: TransactionScope) => {
      const evidence = await this.deps.repository.report(scope, query, tx);
      if (evidence.length > 1000)
        throw conflict('Narrow the supplier report range to 1000 purchases.');
      const orders = await this.deps.guard.has(scope, actor, 'digital.orders.view', tx);
      const payments = await this.deps.guard.has(scope, actor, 'digital.payments.view', tx);
      return supplierReportSchema.parse(
        supplierReport(
          evidence.map((row) => ({
            ...row,
            orderId: orders ? row.orderId : null,
            paymentId: payments ? row.paymentId : null,
          })),
        ),
      );
    };
    if (!query.export) return this.deps.uow.run(scope, read);
    const audit = {
      action: 'digital.supplier.report.export',
      entityType: 'DigitalSupplier',
      entityId: this.deps.ids.uuid(),
      relatedPermissions: ['reports.view'] as const,
    };
    return runAuthorizedMutation(this.deps, scope, actor, 'reports.export', audit, async (tx) => {
      await this.deps.guard.check(scope, actor, 'reports.view', tx);
      await this.deps.access.requireOwner(scope, actor, 'reports.export', tx);
      const result = await read(tx);
      await this.deps.audit.record(
        scope,
        actor,
        {
          action: audit.action,
          entityType: audit.entityType,
          entityId: audit.entityId,
          before: null,
          after: {
            format: query.export,
            from: query.from,
            to: query.to,
            count: result.rows.length,
          },
          result: 'SUCCESS',
        },
        tx,
      );
      return result;
    });
  }

  async purchases(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<DigitalSupplierPurchasePage> {
    await this.deps.access.authorize(scope, actor, 'reports.view');
    const query = digitalSupplierPurchaseQuerySchema.parse(input);
    const cursor = query.cursor === undefined ? undefined : z.uuid().parse(query.cursor);
    return this.deps.uow.run(scope, async (tx) => {
      const rows = await this.deps.repository.purchases(
        scope,
        {
          status: query.status,
          cursor,
          limit: query.limit + 1,
        },
        tx,
      );
      const orders = await this.deps.guard.has(scope, actor, 'digital.orders.view', tx);
      const items = rows
        .slice(0, query.limit)
        .map((row) => (orders ? row : { ...row, orderId: null }));
      return {
        items,
        nextCursor: rows.length > query.limit ? (items.at(-1)?.intentId ?? null) : null,
      };
    });
  }

  async review(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
    body: unknown,
  ): Promise<Recorded> {
    const intentId = z.uuid().parse(input);
    const review = supplierCostReviewSchema.parse(body);
    return this.write(
      scope,
      actor,
      RECONCILE,
      'digital.supplier.review',
      intentId,
      review,
      async (tx) => {
        if (!(await this.deps.repository.canReview(scope, intentId, review.observationId, tx)))
          throw conflict('This review is unavailable or the observation has changed.');
        return {
          id: intentId,
          before: null,
          after: { observationId: review.observationId, reference: review.reference },
        };
      },
    );
  }

  async reconcile(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
    body: unknown,
  ): Promise<Recorded> {
    const intentId = z.uuid().parse(input);
    const charge = digitalSupplierReconciliationSchema.parse(body);
    return this.write(
      scope,
      actor,
      RECONCILE,
      'digital.supplier.reconcile',
      intentId,
      charge,
      async (tx) => {
        if (actor.id === null) throw conflict('A reviewer is required.');
        const now = this.deps.clock.now();
        const purchase = await this.deps.repository.reconcile(
          scope,
          intentId,
          actor.id,
          BigInt(charge.actualTotalMinor),
          charge.reference,
          now,
          tx,
        );
        if (purchase === null)
          throw conflict(
            'The purchase is unresolved, already reconciled or the supplier reference is duplicated.',
          );
        await this.deps.costs.recordSupplierCharge(
          scope,
          actor,
          {
            orderId: purchase.orderId,
            currency: purchase.currency,
            intentId,
            reference: charge.reference,
            actualTotalMinor: charge.actualTotalMinor,
          },
          now,
          tx,
        );
        return {
          id: intentId,
          before: null,
          after: {
            id: intentId,
            ...purchase,
            actualTotalMinor: charge.actualTotalMinor,
            reference: charge.reference,
          },
        };
      },
    );
  }

  private async write(
    scope: TenantContext,
    actor: ActorContext,
    permission: typeof CONFIGURE | typeof RECONCILE,
    action: string,
    entityId: string,
    input:
      | DigitalSupplierCommand
      | DigitalSupplierSimulation
      | SupplierCostReview
      | z.infer<typeof digitalSupplierReconciliationSchema>,
    mutate: (tx: TransactionScope) => Promise<AuditedWrite>,
  ) {
    const { idempotencyKey, ...request } = input;
    const key = `${action}:${actor.id}:${idempotencyKey}`;
    const requestHash = hashRequest(
      'id' in request || action !== 'digital.supplier.configure' ? { request, entityId } : request,
    );
    const audit = {
      action,
      entityType: 'DigitalSupplier',
      entityId,
      relatedPermissions: ['reports.view', 'settings.edit', MANAGE] as const,
    };
    return runAuthorizedMutation(this.deps, scope, actor, permission, audit, async (tx) => {
      await this.deps.guard.check(scope, actor, 'reports.view', tx);
      if (action === 'digital.supplier.simulate')
        await this.deps.guard.check(scope, actor, MANAGE, tx);
      await this.deps.access.requireOwner(scope, actor, 'reports.view', tx);
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
        throw errors.notFound(
          PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
          'This scope is not accepting work.',
        );
      }
      if (action === 'digital.supplier.reconcile' || action === 'digital.supplier.review') {
        if (action === 'digital.supplier.reconcile')
          await this.deps.guard.check(scope, actor, 'settings.edit', tx);
        await this.deps.repository.lockPurchase(scope, entityId, tx);
      }
      const replay = await this.deps.idempotency.find<Recorded>(scope, 'WEB', key, requestHash, tx);
      if (replay !== null) return replay.result;
      const { id, before, after } = await mutate(tx);
      await this.deps.audit.record(
        scope,
        actor,
        {
          action,
          entityType: audit.entityType,
          entityId: id,
          before,
          after,
          result: 'SUCCESS',
        },
        tx,
      );
      const result = { id };
      await rememberOnce(this.deps.idempotency, scope, 'WEB', key, requestHash, result, tx);
      return result;
    });
  }
}
