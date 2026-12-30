import {
  COMMERCE_ERROR_CODES,
  PLATFORM_ERROR_CODES,
  HISTORICAL_COST_BATCH,
  historicalCostInputSchema,
  historicalCostApplySchema,
  type HistoricalCostInput,
  type HistoricalCostPreview,
  costRulesQuerySchema,
  errors,
  recordCostObservationRequestSchema,
  recordCostRuleRequestSchema,
  type ActorContext,
  type CostRule,
  type RecordCostObservationRequest,
  type CurrencyCode,
  type CostRulesPage,
  type IdGenerator,
  type IdempotencyStore,
  type OrderCost,
  type OrderCostObservation,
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
import type { FxService } from '../../fx/application/fx.service.js';
import type { ReportAccess } from '../../reporting/application/report-access.js';
import { amountFor, convert, effectiveCosts, netOrderProfit } from '../domain/cost.js';
import { costQuote } from './cost-capture.service.js';
import type { CostObservationRecord, CostRepository, CostRuleRow } from './ports.js';

interface CostDeps extends AuthorizedMutationDeps {
  readonly repository: CostRepository;
  readonly access: Pick<ReportAccess, 'authorize' | 'requireOwner'>;
  readonly fx: Pick<FxService, 'quoteFor'>;
  readonly ids: IdGenerator;
  readonly idempotency: IdempotencyStore;
  readonly outbox: Pick<OutboxWriter, 'write' | 'writeMany'>;
  readonly scopeActivity: ScopeActivityReader;
}

/**
 * The owner's cost statements and the evidence of what was really charged.
 *
 * The owner role on top of a permission, as every business figure here requires: what a shop pays
 * its suppliers is not its staff's to read. Both writes append; neither changes a row.
 */
export class CostService {
  constructor(private readonly deps: CostDeps) {}

  private async estimates(scope: TenantContext, input: HistoricalCostInput, tx?: TransactionScope) {
    const { start, end, kind = 'SALES' } = input;
    const rateToman = kind === 'TIME' ? 0 : input.rateToman;
    const from = new Date(start),
      to = new Date(end);
    if (from >= to) throw invalid('Invalid date range', 'RANGE');
    const rows = await this.deps.repository.estimateCandidates(scope, from, to, kind, tx);
    const lines = rows.slice(0, HISTORICAL_COST_BATCH).map((row) => {
      const factor = row.currency === 'IRR' ? 10n : 1n;
      const rate = BigInt(rateToman) * factor;
      const toman = amountFor(kind === 'TIME' ? 'PER_ORDER' : 'PER_GB', BigInt(rateToman), {
        trafficBytes: row.bytes,
        days: null,
      });
      if (toman === null || toman * factor > 9223372036854775807n)
        throw invalid('Invalid estimate', 'AMOUNT');
      const amount = toman * factor;
      return { ...row, rate, amount, toman };
    });
    const preview: HistoricalCostPreview = {
      count: lines.length,
      more: rows.length > lines.length,
      trafficBytes: lines.reduce((sum, line) => sum + line.bytes, 0n).toString(),
      costToman: lines.reduce((sum, line) => sum + line.toman, 0n).toString(),
      fingerprint: hashRequest({
        tenant: scope.tenantId,
        start,
        end,
        rateToman,
        kind,
        orders: lines.map((row) => [
          row.id,
          row.operationId ?? null,
          row.bytes.toString(),
          row.currency,
        ]),
      }),
    };
    return { preview, lines };
  }

  async estimateHistory(scope: TenantContext, actor: ActorContext) {
    await this.deps.access.authorize(scope, actor, 'settings.edit');
    await this.deps.access.authorize(scope, actor, 'reports.view');
    return this.deps.repository.estimateHistory(scope);
  }

  async previewEstimates(scope: TenantContext, actor: ActorContext, body: unknown) {
    await this.deps.access.authorize(scope, actor, 'settings.edit');
    await this.deps.access.authorize(scope, actor, 'reports.view');
    return (await this.estimates(scope, historicalCostInputSchema.parse(body))).preview;
  }

  async applyEstimates(scope: TenantContext, actor: ActorContext, body: unknown) {
    await this.deps.access.authorize(scope, actor, 'reports.view');
    const { idempotencyKey, ...input } = historicalCostApplySchema.parse(body);
    return this.append(
      scope,
      actor,
      'cost.estimate',
      'CostEstimateBatch',
      null,
      idempotencyKey,
      input,
      {
        write: async (batchId, _admin, now, tx) => {
          const { preview, lines } = await this.estimates(scope, input, tx);
          if (!lines.length || preview.fingerprint !== input.fingerprint)
            throw invalid('Refresh the estimate preview', 'STALE_PREVIEW');
          const kind = input.kind ?? 'SALES';
          await this.deps.repository.appendEstimates(scope, kind, batchId, lines, now, tx);
          await this.deps.outbox.writeMany(
            tx,
            actor,
            lines.map(({ id, operationId }) => ({
              eventType: 'OrderCostEstimated' as const,
              aggregateType: 'Order' as const,
              aggregateId: id,
              payload: operationId ? { batchId, operationId } : { batchId },
            })),
          );
          return {
            ...input,
            ...preview,
            kind,
            rateToman: kind === 'TIME' ? 0 : input.rateToman,
            orderIds: lines.map((line) => line.id),
            ...(kind === 'GIFT' ? { operationIds: lines.map((line) => line.operationId) } : {}),
          };
        },
      },
    );
  }

  async rules(scope: TenantContext, actor: ActorContext, query: unknown): Promise<CostRulesPage> {
    await this.deps.access.authorize(scope, actor, 'reports.view');
    const { limit, ...filter } = costRulesQuerySchema.parse(query);
    const rows = await this.deps.repository.rules(
      scope,
      { ...filter, limit: limit + 1 },
      this.deps.clock.now(),
    );
    const items = rows.slice(0, limit).map(ruleView);
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  recordRule(scope: TenantContext, actor: ActorContext, body: unknown): Promise<{ id: string }> {
    const { idempotencyKey, ...input } = recordCostRuleRequestSchema.parse(body);
    return this.append(scope, actor, 'cost.rule', 'CostRule', null, idempotencyKey, input, {
      write: async (id, adminId, now, tx) => {
        const effectiveFrom =
          input.effectiveFrom === undefined ? now : new Date(input.effectiveFrom);
        if (effectiveFrom < now) {
          throw invalid('A cost starts now or later: sales already made keep theirs.', 'PAST_DATE');
        }
        const { repository } = this.deps;
        if (!(await repository.subjectExists(scope, input.subject, input.subjectId, tx))) {
          throw errors.notFound(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'There is no such product or panel.',
          );
        }
        await repository.insertRule(
          scope,
          {
            id,
            subject: input.subject,
            subjectId: input.subjectId,
            component: input.component,
            basis: input.basis,
            amount: input.amountMinor === null ? null : BigInt(input.amountMinor),
            currency: input.currency,
            effectiveFrom,
            note: input.note ?? null,
            recordedAt: now,
            recordedByAdminId: adminId,
          },
          tx,
        );
        await this.deps.outbox.write(tx, actor, {
          eventType: 'CostRuleRecorded',
          aggregateType: 'CostRule',
          aggregateId: id,
          payload: {
            subject: input.subject,
            subjectId: input.subjectId,
            component: input.component,
          },
        });
        return { ...input, effectiveFrom: effectiveFrom.toISOString() };
      },
    });
  }

  async order(scope: TenantContext, actor: ActorContext, orderId: string): Promise<OrderCost> {
    await this.deps.access.authorize(scope, actor, 'reports.view');
    const { repository } = this.deps;
    const order = await repository.soldOrder(scope, orderId);
    if (order === null) throw noSale();
    const [snapshot, observations, movements, payment] = await Promise.all([
      repository.snapshot(scope, orderId),
      repository.observations(scope, orderId),
      repository.movements(scope, orderId),
      repository.feePayment(scope, orderId),
    ]);
    const supplierCurrencies =
      order.purpose === 'DIGITAL_PRODUCT' && observations.length > 0
        ? await repository.supplierCurrencies(scope, orderId)
        : undefined;
    const permissions = supplierCurrencies?.size
      ? await this.deps.guard.permissionsOf(scope, actor)
      : undefined;
    const mayCorrect =
      permissions?.has('settings.edit') === true &&
      permissions.has('digital.reconcile') &&
      permissions.has('reports.view');
    const replaced = new Set(observations.map(({ supersedesId }) => supersedesId));
    const lines = snapshot?.lines ?? [];
    const active = observations.filter(({ id }) => !replaced.has(id));
    const verifiedFee = payment?.verifiedFee ?? null;
    const hasRecordedFee = active.some(
      (row) => row.component === 'PAYMENT_FEE' && row.amount !== null,
    );
    // A refund after capture changes the projection, never the original statement.
    const effective = effectiveCosts(
      movements.supplyEstimateEligible
        ? lines
        : lines.filter((line) => line.component === 'PAYMENT_FEE'),
      verifiedFee === null || hasRecordedFee
        ? active
        : [...active, { component: 'PAYMENT_FEE', amount: verifiedFee, converted: verifiedFee }],
    ).map((line) =>
      order.incompleteSupplierCosts && line.component === 'PROCUREMENT' && line.basis === 'ACTUAL'
        ? { ...line, converted: null }
        : line,
    );
    const supply = effective.filter(
      ({ component }) => component !== 'PAYMENT_FEE' && component !== 'COMPENSATION',
    );
    const knownSupply = supply.length > 0 && supply.every(({ converted }) => converted !== null);
    const revenue = order.paid - movements.refunded;
    const gross =
      order.settledAt !== null && knownSupply
        ? revenue - supply.reduce((sum, line) => sum + (line.converted ?? 0n), 0n)
        : null;
    const fee = effective.find(({ component }) => component === 'PAYMENT_FEE');
    const compensation = effective.find(({ component }) => component === 'COMPENSATION');
    const net =
      gross === null ||
      fee?.converted === null ||
      compensation?.converted === null ||
      (payment?.requiresEvidence === true && fee === undefined)
        ? null
        : netOrderProfit(
            gross,
            movements.customerFee,
            fee?.converted ?? 0n,
            compensation?.converted ?? 0n,
            movements.cashback + movements.commission,
          );
    return {
      orderId,
      status: snapshot?.status ?? 'NOT_CAPTURED',
      capturedAt: snapshot?.capturedAt.toISOString() ?? null,
      currency: order.currency,
      lines: lines.map(({ unitAmount, amount, converted, ...line }) => ({
        ...line,
        unitMinor: unitAmount.toString(),
        amountMinor: amount?.toString() ?? null,
        convertedMinor: converted?.toString() ?? null,
      })),
      observations: observations.map((row) => {
        const currency = supplierCurrencies?.get(row.id);
        const view = observationView(row, !replaced.has(row.id));
        return currency === undefined ? view : { ...view, supplier: { currency, mayCorrect } };
      }),
      effective: effective.map(({ converted, ...row }) => ({
        ...row,
        convertedMinor: converted?.toString() ?? null,
      })),
      profit: { grossMinor: gross?.toString() ?? null, netMinor: net?.toString() ?? null },
      movements: {
        listedMinor: order.listed.toString(),
        discountMinor: order.discount.toString(),
        paidMinor: order.paid.toString(),
        refundedMinor: movements.refunded.toString(),
        cashbackMinor: movements.cashback.toString(),
        commissionMinor: movements.commission.toString(),
        customerFeeMinor: movements.customerFee.toString(),
      },
    };
  }

  observe(
    scope: TenantContext,
    actor: ActorContext,
    orderId: string,
    body: unknown,
  ): Promise<{ id: string }> {
    const { idempotencyKey, ...input } = recordCostObservationRequestSchema.parse(body);
    const request = { orderId, ...input };
    return this.append(
      scope,
      actor,
      'cost.observation',
      'Order',
      orderId,
      idempotencyKey,
      request,
      {
        beforeReplay: async (tx) => {
          const { repository, guard } = this.deps;
          // Serialize with the original charge before resolving the revision's authority.
          await repository.lockOrder(scope, orderId, tx);
          if (input.supersedesId === undefined || input.component !== 'PROCUREMENT') return;
          const currency = (await repository.supplierCurrencies(scope, orderId, tx)).get(
            input.supersedesId,
          );
          if (currency === undefined) return;
          await guard.check(scope, actor, 'reports.view', tx);
          await guard.check(scope, actor, 'digital.reconcile', tx);
          if (input.currency !== currency)
            throw invalid(
              'A supplier adjustment must retain the purchase currency.',
              'SUPPLIER_CURRENCY',
            );
        },
        write: (id, adminId, now, tx) =>
          this.recordObservation(scope, actor, orderId, input, id, adminId, now, tx),
      },
    );
  }

  /** Internal to the authorized supplier reconciliation transaction. The original observation
   * shares the immutable intent UUID. Subsequent adjustments use normal supersession. */
  async recordSupplierCharge(
    scope: TenantContext,
    actor: ActorContext,
    purchase: {
      orderId: string;
      currency: CurrencyCode;
      intentId: string;
      reference: string;
      actualTotalMinor: string;
    },
    now: Date,
    tx: TransactionScope,
  ) {
    await this.deps.guard.check(scope, actor, 'settings.edit', tx);
    await this.deps.access.requireOwner(scope, actor, 'settings.edit', tx);
    if (actor.id === null) throw noSale();
    await this.deps.repository.lockOrder(scope, purchase.orderId, tx);
    const after = await this.recordObservation(
      scope,
      actor,
      purchase.orderId,
      {
        component: 'PROCUREMENT',
        evidence: 'STATEMENT',
        reference: purchase.reference,
        amountMinor: purchase.actualTotalMinor,
        currency: purchase.currency,
        observedAt: now.toISOString(),
        note: `digital.supplier.reconcile/${purchase.intentId}`,
      },
      purchase.intentId,
      actor.id,
      now,
      tx,
      true,
    );
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: 'cost.observation',
        entityType: 'Order',
        entityId: purchase.orderId,
        before: null,
        after: { ...after, supplierIntentId: purchase.intentId },
        result: 'SUCCESS',
      },
      tx,
    );
  }

  private async recordObservation(
    scope: TenantContext,
    actor: ActorContext,
    orderId: string,
    input: Omit<RecordCostObservationRequest, 'idempotencyKey'>,
    id: string,
    adminId: string,
    now: Date,
    tx: TransactionScope,
    supplier = false,
  ) {
    const { repository } = this.deps;
    const order = await repository.soldOrder(scope, orderId, tx);
    if (order?.settledAt == null || (supplier && order.purpose !== 'DIGITAL_PRODUCT'))
      throw noSale();
    const observedAt = new Date(input.observedAt);
    if (observedAt > now) throw invalid('A charge is observed after it happened.', 'FUTURE_DATE');
    const procurement = order.purpose === 'DIGITAL_PRODUCT' && input.component === 'PROCUREMENT';
    const earlier =
      procurement || input.supersedesId !== undefined
        ? await repository.observations(scope, orderId, tx)
        : [];
    if (input.supersedesId !== undefined) {
      const target = earlier.find((row) => row.id === input.supersedesId);
      if (
        target?.component !== input.component ||
        earlier.some((row) => row.supersedesId === target.id)
      ) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
          'That charge was already corrected, or is of another kind.',
        );
      }
    }
    if (procurement) {
      if (/^mock-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(input.reference))
        throw invalid('A simulated purchase is not a supplier statement.', 'REFERENCE');
      const byId = new Map(earlier.map((row) => [row.id, row]));
      let root = input.supersedesId ?? id;
      while (byId.get(root)?.supersedesId) root = byId.get(root)!.supersedesId!;
      if (!(await repository.referenceAvailable(scope, orderId, root, input.reference, tx)))
        throw errors.conflict(
          COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
          'This procurement reference belongs to a different charge.',
        );
    }
    const amount = input.amountMinor === null ? null : BigInt(input.amountMinor);
    const converted =
      amount === null
        ? { amount: null, fx: null }
        : convert(
            amount,
            input.currency,
            order.currency,
            input.currency === 'USDT' ? await costQuote(this.deps.fx, scope, now, tx) : null,
          );
    const inserted = await repository.insertObservation(
      scope,
      {
        id,
        orderId,
        component: input.component,
        amount,
        currency: input.currency,
        converted: converted.amount,
        fx: converted.fx,
        evidence: input.evidence,
        reference: input.reference,
        note: input.note ?? null,
        observedAt,
        recordedAt: now,
        recordedByAdminId: adminId,
        supersedesId: input.supersedesId ?? null,
      },
      tx,
    );
    if (!inserted) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This charge is already recorded for the order. Correct it instead.',
      );
    }
    await this.deps.outbox.write(tx, actor, {
      eventType: 'OrderCostObserved',
      aggregateType: 'Order',
      aggregateId: orderId,
      payload: { observationId: id, component: input.component },
    });
    return { observationId: id, ...input };
  }

  /** One appended row: authority, one answer per key, the audit row, all in one transaction. */
  private async append(
    scope: TenantContext,
    actor: ActorContext,
    action: 'cost.rule' | 'cost.observation' | 'cost.estimate',
    entityType: 'CostRule' | 'Order' | 'CostEstimateBatch',
    entityId: string | null,
    idempotencyKey: string,
    request: object,
    {
      write,
      beforeReplay,
    }: {
      beforeReplay?: (tx: TransactionScope) => Promise<void>;
      write: (id: string, adminId: string, now: Date, tx: TransactionScope) => Promise<object>;
    },
  ): Promise<{ id: string }> {
    const key = `${action}:${actor.id}:${idempotencyKey}`;
    const hash = hashRequest(request);
    const { idempotency, audit, clock, ids } = this.deps;
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      'settings.edit',
      { action, entityType, entityId, relatedPermissions: ['reports.view', 'digital.reconcile'] },
      async (tx) => {
        await this.deps.access.requireOwner(scope, actor, 'settings.edit', tx);
        if (actor.id === null || !(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.notFound(
            PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
            'This scope is not accepting work.',
          );
        }
        await beforeReplay?.(tx);
        const replay = await idempotency.find<{ id: string }>(scope, 'WEB', key, hash, tx);
        if (replay !== null) return replay.result;
        const id = ids.uuid();
        const after = await write(id, actor.id, clock.now(), tx);
        await audit.record(
          scope,
          actor,
          {
            action,
            entityType,
            entityId: entityId ?? id,
            before: null,
            after: { ...after },
            result: 'SUCCESS',
          },
          tx,
        );
        await rememberOnce(idempotency, scope, 'WEB', key, hash, { id }, tx);
        return { id };
      },
    );
  }
}

function ruleView({ amount, recordedByAdminId, ...rule }: CostRuleRow): CostRule {
  return {
    ...rule,
    amountMinor: amount?.toString() ?? null,
    effectiveFrom: rule.effectiveFrom.toISOString(),
    recordedAt: rule.recordedAt.toISOString(),
    recordedBy: recordedByAdminId,
  };
}

function observationView(
  { amount, converted, orderId: _orderId, recordedByAdminId, ...row }: CostObservationRecord,
  current: boolean,
): OrderCostObservation {
  return {
    ...row,
    amountMinor: amount?.toString() ?? null,
    convertedMinor: converted?.toString() ?? null,
    observedAt: row.observedAt.toISOString(),
    recordedAt: row.recordedAt.toISOString(),
    recordedBy: recordedByAdminId,
    current,
  };
}

function invalid(message: string, reason: string) {
  return errors.validation(COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID, message, { reason });
}

function noSale() {
  return errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'There is no such sale.');
}
