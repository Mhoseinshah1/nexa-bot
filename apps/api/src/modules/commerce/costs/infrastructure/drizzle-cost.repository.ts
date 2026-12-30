import { and, asc, desc, eq, inArray, lt, lte, sql } from 'drizzle-orm';
import {
  AUTOMATIC_REFUND_REASON,
  HISTORICAL_COST_BATCH,
  historicalCostHistorySchema,
  type HistoricalCostKind,
  SALE_ORDER_ORIGINS,
  SALE_ORDER_PURPOSES,
  PAYMENT_GATEWAY_PROVIDERS,
  ledgerReasonsIn,
  type CommercialOrderPurpose,
  type CostSubject,
  type CurrencyCode,
  type TenantContext,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  costRules,
  dpOrderLines,
  gatewayInvoices,
  orderCostLines,
  orderCostObservations,
  orderCostSnapshots,
  orders,
  panels,
  payments,
  products,
  refunds,
  trafficGiftCosts,
  trafficGiftEstimates,
  auditLogs,
  walletEntries,
} from '../../../../infrastructure/persistence/schema.js';
import { tonPaysMerchantFee } from './provider-fee.js';
import { incompleteSupplierCosts, procurementReferenceAvailable } from './supplier-cost.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  EstimateCandidate,
  CostObservationRecord,
  CostRepository,
  CostRuleRecord,
  CostSnapshotRecord,
  CostedOrder,
  OrderMoneyMovements,
} from '../application/ports.js';

const SOLD_PURPOSES: readonly CommercialOrderPurpose[] = [
  ...SALE_ORDER_PURPOSES,
  'DIGITAL_PRODUCT',
];
/** The newest statement first; of two from one moment, the one recorded last. */
const NEWEST = [desc(costRules.effectiveFrom), desc(costRules.recordedAt), desc(costRules.id)];

@ScopeBound()
export class DrizzleCostRepository implements CostRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: TransactionScope): Executor {
    return tx?.tx ?? this.db;
  }

  async estimateHistory(scope: TenantContext) {
    // Limit this projection to cost batch summaries. Never expose the audit payload or
    // individual order identifiers to a caller of the history endpoint.
    const rows = await this.db
      .select({
        id: auditLogs.entityId,
        recordedAt: auditLogs.occurredAt,
        recordedBy: auditLogs.actorId,
        kind: sql<string>`coalesce(${auditLogs.after}->>'kind','SALES')`,
        start: sql<string>`${auditLogs.after}->>'start'`,
        end: sql<string>`${auditLogs.after}->>'end'`,
        rateToman: sql<number>`(${auditLogs.after}->>'rateToman')::int`,
        count: sql<number>`(${auditLogs.after}->>'count')::int`,
        trafficBytes: sql<string>`${auditLogs.after}->>'trafficBytes'`,
        costToman: sql<string>`${auditLogs.after}->>'costToman'`,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, requireTenantId(scope)),
          eq(auditLogs.action, 'cost.estimate'),
          eq(auditLogs.entityType, 'CostEstimateBatch'),
          eq(auditLogs.result, 'SUCCESS'),
          sql`${auditLogs.actedInTenantId} IS NULL`,
        ),
      )
      .orderBy(desc(auditLogs.occurredAt), desc(auditLogs.id))
      .limit(50);
    return historicalCostHistorySchema.parse({
      items: rows.map((row) => ({ ...row, recordedAt: row.recordedAt.toISOString() })),
    });
  }

  private async giftCandidates(
    scope: TenantContext,
    start: Date,
    end: Date,
    tx?: TransactionScope,
  ): Promise<EstimateCandidate[]> {
    // A grant's target is cumulative. Only a frozen gift delta or a linked bulk grant
    // states the amount actually allocated. Never estimate from today's service limit.
    const query = async (lock: boolean) =>
      (
        await this.exec(tx).execute<{
          id: string;
          operation_id: string;
          bytes: string;
          currency: 'IRT' | 'IRR';
        }>(sql`
      SELECT o.id, p.id AS operation_id, coalesce(g.traffic_bytes, q.bytes)::text AS bytes, coalesce(g.currency,o.currency) AS currency
      FROM provisioning_operations p
      JOIN services s ON s.tenant_id=p.tenant_id AND s.id=p.service_id
      JOIN orders o ON o.tenant_id=s.tenant_id AND o.id=s.order_id
      LEFT JOIN traffic_gift_costs g ON g.tenant_id=p.tenant_id AND g.operation_id=p.id
      LEFT JOIN (
        SELECT i.tenant_id, i.provisioning_operation_id, i.service_id, min(b.traffic_bytes) AS bytes
        FROM bulk_operation_items i
        JOIN bulk_operations b ON b.tenant_id=i.tenant_id AND b.id=i.bulk_operation_id
        WHERE i.tenant_id=${requireTenantId(scope)} AND i.provisioning_operation_id IS NOT NULL
          AND b.kind='SERVICE_TRAFFIC'
        GROUP BY i.tenant_id, i.provisioning_operation_id, i.service_id
        HAVING count(*)=1
      ) q ON q.tenant_id=p.tenant_id AND q.provisioning_operation_id=p.id AND q.service_id=p.service_id
      WHERE p.tenant_id=${requireTenantId(scope)} AND s.source='NEXA'
        AND o.source='NEXA' AND o.origin='STANDARD' AND o.business_domain='VPN'
        AND p.type='ADD_TRAFFIC' AND p.state='SUCCEEDED'
        AND p.order_id IS NULL AND p.requested_by_customer_id IS NULL
        AND p.completed_at>=${start.toISOString()}::timestamptz AND p.completed_at<${end.toISOString()}::timestamptz
        AND coalesce(g.currency,o.currency) IN ('IRT','IRR')
        AND g.amount IS NULL AND (g.rule_ids IS NULL OR g.rule_ids='[]'::jsonb) AND coalesce(g.traffic_bytes,q.bytes)>0
        AND NOT EXISTS (SELECT 1 FROM traffic_gift_estimates e WHERE e.tenant_id=p.tenant_id AND e.operation_id=p.id)
      ORDER BY p.id LIMIT ${HISTORICAL_COST_BATCH + 1} ${lock ? sql`FOR UPDATE OF p` : sql``}
    `)
      ).rows;
    const locked = tx ? await query(true) : null;
    const rows = await query(false);
    if (locked && rows.some((row, index) => locked[index]?.operation_id !== row.operation_id))
      return [];
    return rows.map((row) => ({
      id: row.id,
      operationId: row.operation_id,
      bytes: BigInt(row.bytes),
      currency: row.currency,
    }));
  }

  async estimateCandidates(
    scope: TenantContext,
    start: Date,
    end: Date,
    kind: HistoricalCostKind,
    tx?: TransactionScope,
  ): Promise<EstimateCandidate[]> {
    const tenantId = requireTenantId(scope);
    if (kind === 'GIFT') return this.giftCandidates(scope, start, end, tx);
    const query = () =>
      this.exec(tx)
        .select({ id: orders.id, bytes: orders.lineTrafficBytes, currency: orders.currency })
        .from(orders)
        .where(
          and(
            eq(orders.tenantId, tenantId),
            eq(orders.source, 'NEXA'),
            eq(orders.origin, 'STANDARD'),
            eq(orders.businessDomain, 'VPN'),
            inArray(orders.state, ['PAID', 'REFUNDED']),
            // Failed zero-price add-ons move to REFUNDED without a monetary refund row.
            sql`NOT (${orders.state}='REFUNDED' AND ${orders.totalAmount}=0
              AND ${orders.purpose} IN ('ADD_TRAFFIC','ADD_TIME'))`,
            // Match the automatic refund lane. An operator can enter the same free-text reason.
            sql`NOT EXISTS (
              SELECT 1 FROM refunds r
                JOIN payments paid ON paid.tenant_id=r.tenant_id AND paid.id=r.payment_id
                  AND paid.order_id=r.order_id AND paid.state='CONFIRMED'
               WHERE r.tenant_id=${orders.tenantId} AND r.order_id=${orders.id}
                 AND r.state='COMPLETED' AND r.channel='WALLET_CREDIT'
                 AND r.requested_by_admin_id IS NULL AND r.reason=${AUTOMATIC_REFUND_REASON}
            )`,
            inArray(orders.currency, ['IRT', 'IRR']),
            kind === 'TIME'
              ? and(
                  eq(orders.purpose, 'ADD_TIME'),
                  eq(orders.lineTrafficBytes, 0n),
                  sql`${orders.lineDurationDays}>0`,
                )
              : kind === 'TRIAL'
                ? and(
                    eq(orders.purpose, 'TRIAL'),
                    eq(orders.totalAmount, 0n),
                    sql`EXISTS (
              SELECT 1 FROM services s JOIN provisioning_operations p ON p.tenant_id=s.tenant_id AND p.service_id=s.id
              WHERE s.tenant_id=${orders.tenantId} AND s.order_id=${orders.id} AND s.source='NEXA'
                AND p.type='PROVISION' AND p.state='SUCCEEDED')`,
                  )
                : inArray(orders.purpose, [
                    'NEW_SERVICE',
                    'CUSTOM_SERVICE',
                    'RENEW',
                    'ADD_TRAFFIC',
                    'ADD_TRAFFIC_TIME',
                  ]),
            kind === 'TIME' ? undefined : sql`${orders.lineTrafficBytes}>0`,
            sql`${orders.settledAt}>=${start.toISOString()}::timestamptz AND ${orders.settledAt}<${end.toISOString()}::timestamptz
        AND NOT EXISTS (SELECT 1 FROM order_cost_lines l WHERE l.tenant_id=${orders.tenantId} AND l.order_id=${orders.id} AND l.component NOT IN ('PAYMENT_FEE','COMPENSATION'))
        AND NOT EXISTS (SELECT 1 FROM order_cost_observations o WHERE o.tenant_id=${orders.tenantId} AND o.order_id=${orders.id} AND o.component NOT IN ('PAYMENT_FEE','COMPENSATION'))`,
          ),
        )
        .orderBy(asc(orders.id))
        .limit(HISTORICAL_COST_BATCH + 1);
    // Serialize with the owner's actual-cost path. Refresh the snapshot after any lock wait.
    const locked = tx ? await query().for('update') : null;
    const rows = await query();
    // A concurrent settlement can change the limited page while waiting. Never
    // write estimates for a newly visible order that we did not lock.
    if (locked && rows.some((row, index) => locked[index]?.id !== row.id)) return [];
    return rows.map(({ id, bytes, currency }) => ({
      id,
      bytes: bytes!,
      currency: currency as 'IRT' | 'IRR',
    }));
  }
  async appendEstimates(
    scope: TenantContext,
    kind: HistoricalCostKind,
    batchId: string,
    lines: readonly (EstimateCandidate & { rate: bigint; amount: bigint })[],
    now: Date,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    if (kind === 'GIFT') {
      await tx.tx.insert(trafficGiftEstimates).values(
        lines.map((line) => ({
          tenantId,
          batchId,
          recordedAt: now,
          operationId: line.operationId!,
          trafficBytes: line.bytes,
          unitAmount: line.rate,
          currency: line.currency,
          amount: line.amount,
        })),
      );
      return;
    }
    // Preserve the original settlement snapshot, including an UNKNOWN assessment.
    await tx.tx
      .insert(orderCostSnapshots)
      .values(
        lines.map(({ id }) => ({
          tenantId,
          orderId: id,
          status: 'RECORDED' as const,
          capturedAt: now,
        })),
      )
      .onConflictDoNothing();
    // Settlement uses positive line numbers. The primary key also fences duplicate estimates.
    await tx.tx.insert(orderCostLines).values(
      lines.map(({ id, rate, amount, currency }) => ({
        tenantId,
        orderId: id,
        lineNo: 0,
        component: 'PROVIDER' as const,
        source: 'HISTORICAL_ESTIMATE' as const,
        basis: kind === 'TIME' ? ('PER_ORDER' as const) : ('PER_GB' as const),
        unitAmount: rate,
        currency,
        amount,
        convertedAmount: amount,
      })),
    );
  }

  async subjectExists(
    scope: TenantContext,
    subject: CostSubject,
    subjectId: string,
    tx: TransactionScope,
  ) {
    const table = subject === 'PRODUCT' ? products : panels;
    const [row] = await tx.tx
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.tenantId, requireTenantId(scope)), eq(table.id, subjectId)));
    return row !== undefined;
  }

  async insertRule(scope: TenantContext, rule: CostRuleRecord, tx: TransactionScope) {
    await tx.tx.insert(costRules).values({ ...rule, tenantId: requireTenantId(scope) });
  }

  async rules(
    scope: TenantContext,
    query: Parameters<CostRepository['rules']>[1],
    now: Date,
  ): ReturnType<CostRepository['rules']> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select({
        rule: costRules,
        productTitle: products.title,
        panelName: panels.name,
        inForce: sql<boolean>`${costRules.id} = (
          SELECT r.id FROM cost_rules r
          WHERE r.tenant_id = ${costRules.tenantId} AND r.subject = ${costRules.subject}
            AND r.subject_id = ${costRules.subjectId} AND r.component = ${costRules.component}
            AND r.effective_from <= ${now.toISOString()}
          ORDER BY r.effective_from DESC, r.recorded_at DESC, r.id DESC LIMIT 1)`,
      })
      .from(costRules)
      .leftJoin(
        products,
        and(eq(products.tenantId, costRules.tenantId), eq(products.id, costRules.subjectId)),
      )
      .leftJoin(
        panels,
        and(eq(panels.tenantId, costRules.tenantId), eq(panels.id, costRules.subjectId)),
      )
      .where(
        and(
          eq(costRules.tenantId, tenantId),
          query.subject === undefined ? undefined : eq(costRules.subject, query.subject),
          query.subjectId === undefined ? undefined : eq(costRules.subjectId, query.subjectId),
          query.cursor === undefined ? undefined : lt(costRules.id, query.cursor),
        ),
      )
      .orderBy(desc(costRules.id))
      .limit(query.limit);
    return rows.map(
      ({ rule: { tenantId: _tenantId, ...rule }, productTitle, panelName, inForce }) => ({
        ...rule,
        subjectTitle: rule.subject === 'PRODUCT' ? productTitle : panelName,
        inForce: inForce ?? false,
      }),
    );
  }

  async rulesInForce(
    scope: TenantContext,
    { productId, panelId }: { readonly productId: string | null; readonly panelId: string | null },
    at: Date,
    tx: TransactionScope,
  ): Promise<CostRuleRecord[]> {
    const ids = [productId, panelId].filter((id) => id !== null);
    if (ids.length === 0) return [];
    const rows = await tx.tx
      .selectDistinctOn([costRules.subject, costRules.subjectId, costRules.component])
      .from(costRules)
      .where(
        and(
          eq(costRules.tenantId, requireTenantId(scope)),
          inArray(costRules.subjectId, ids),
          lte(costRules.effectiveFrom, at),
        ),
      )
      .orderBy(costRules.subject, costRules.subjectId, costRules.component, ...NEWEST);
    return rows.map(({ tenantId: _tenantId, ...rule }) => rule);
  }

  async nativeGiftOrder(scope: TenantContext, orderId: string, tx: TransactionScope) {
    const [order] = await tx.tx
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, requireTenantId(scope)),
          eq(orders.id, orderId),
          eq(orders.source, 'NEXA'),
          eq(orders.origin, 'STANDARD'),
          eq(orders.businessDomain, 'VPN'),
        ),
      );
    return order !== undefined;
  }

  orderForCapture(
    scope: TenantContext,
    orderId: string,
    kind: 'SALE' | 'TRIAL',
    tx: TransactionScope,
  ) {
    return this.readOrder(scope, orderId, tx, kind);
  }

  soldOrder(scope: TenantContext, orderId: string, tx?: TransactionScope) {
    return this.readOrder(scope, orderId, tx);
  }

  private async readOrder(
    scope: TenantContext,
    orderId: string,
    tx?: TransactionScope,
    capture?: 'SALE' | 'TRIAL',
  ): Promise<CostedOrder | null> {
    const tenantId = requireTenantId(scope);
    if (tx)
      await tx.tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
        .for('update');
    const [row] = await this.exec(tx)
      .select({
        id: orders.id,
        purpose: orders.purpose,
        incompleteSupplierCosts:
          capture === undefined
            ? incompleteSupplierCosts(sql`orders.tenant_id`, sql`orders.id`)
            : sql<boolean>`false`,
        currency: orders.currency,
        settledAt: orders.settledAt,
        productId: orders.productId,
        panelId: orders.panelId,
        trafficBytes: orders.lineTrafficBytes,
        days: orders.lineDurationDays,
        listed: orders.subtotalAmount,
        discount: orders.discountAmount,
        paid: orders.totalAmount,
      })
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.id, orderId),
          capture === 'TRIAL'
            ? and(
                eq(orders.purpose, 'TRIAL'),
                eq(orders.businessDomain, 'VPN'),
                eq(orders.totalAmount, 0n),
              )
            : inArray(orders.purpose, [...SOLD_PURPOSES]),
          eq(orders.source, 'NEXA'),
          capture === undefined ? undefined : eq(orders.state, 'PAID'),
          inArray(orders.origin, [...SALE_ORDER_ORIGINS]),
        ),
      );
    if (row === undefined) return null;
    const lines =
      row.purpose !== 'DIGITAL_PRODUCT'
        ? []
        : await this.exec(tx)
            .select({
              quantity: dpOrderLines.quantity,
              costAmount: dpOrderLines.costAmount,
              costCurrency: dpOrderLines.costCurrency,
            })
            .from(dpOrderLines)
            .where(and(eq(dpOrderLines.tenantId, tenantId), eq(dpOrderLines.orderId, orderId)))
            .orderBy(asc(dpOrderLines.id));
    return {
      ...row,
      purpose: row.purpose as CommercialOrderPurpose,
      currency: row.currency as CurrencyCode,
      digitalLines: lines.map(({ quantity, costAmount, costCurrency }) => ({
        quantity,
        unitCost:
          costAmount === null || costCurrency === null
            ? null
            : { amount: costAmount, currency: costCurrency as CurrencyCode },
      })),
    };
  }

  async feePayment(scope: TenantContext, orderId: string, tx?: TransactionScope) {
    const [row] = await this.exec(tx)
      .select({
        provider: payments.gatewayProvider,
        method: payments.method,
        initial: payments.amount,
        final: payments.payableAmount,
        currency: payments.currency,
        verifiedFee: tonPaysMerchantFee(
          gatewayInvoices.tonPaysV2MerchantFee,
          payments.currency,
        ).mapWith((value) => BigInt(String(value))),
      })
      .from(payments)
      .leftJoin(
        gatewayInvoices,
        and(
          eq(gatewayInvoices.tenantId, payments.tenantId),
          eq(gatewayInvoices.paymentId, payments.id),
          eq(gatewayInvoices.provider, 'TONPAYS_V2'),
          eq(gatewayInvoices.providerPaid, true),
        ),
      )
      .where(
        and(
          eq(payments.tenantId, requireTenantId(scope)),
          eq(payments.orderId, orderId),
          eq(payments.state, 'CONFIRMED'),
          inArray(payments.method, ['GATEWAY', 'MANUAL_TRANSFER']),
        ),
      )
      .limit(1);
    if (row === undefined) return null;
    const provider = row.provider ?? (row.method === 'MANUAL_TRANSFER' ? 'MANUAL_TRANSFER' : null);
    return {
      provider: PAYMENT_GATEWAY_PROVIDERS.find((candidate) => candidate === provider) ?? null,
      initial: row.initial,
      final: row.final ?? row.initial,
      currency: row.currency as CurrencyCode,
      requiresEvidence: row.method === 'GATEWAY' && provider !== 'MANUAL_TRANSFER',
      verifiedFee: row.verifiedFee,
    };
  }

  async insertTrafficGift(
    scope: TenantContext,
    gift: Parameters<CostRepository['insertTrafficGift']>[1],
    tx: TransactionScope,
  ): Promise<void> {
    await tx.tx
      .insert(trafficGiftCosts)
      .values({
        ...gift,
        tenantId: requireTenantId(scope),
        ruleIds: [...gift.ruleIds],
      })
      .onConflictDoNothing();
  }

  async insertSnapshot(
    scope: TenantContext,
    orderId: string,
    { status, capturedAt, lines }: CostSnapshotRecord,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const inserted = await tx.tx
      .insert(orderCostSnapshots)
      .values({ tenantId, orderId, status, capturedAt })
      .onConflictDoNothing()
      .returning({ orderId: orderCostSnapshots.orderId });
    if (inserted.length === 0) return false;
    if (lines.length > 0) {
      await tx.tx.insert(orderCostLines).values(
        lines.map(({ converted, ...line }, index) => ({
          ...line,
          tenantId,
          orderId,
          lineNo: index + 1,
          convertedAmount: converted,
        })),
      );
    }
    return true;
  }

  async snapshot(scope: TenantContext, orderId: string): Promise<CostSnapshotRecord | null> {
    const tenantId = requireTenantId(scope);
    const [head] = await this.db
      .select({ status: orderCostSnapshots.status, capturedAt: orderCostSnapshots.capturedAt })
      .from(orderCostSnapshots)
      .where(
        and(eq(orderCostSnapshots.tenantId, tenantId), eq(orderCostSnapshots.orderId, orderId)),
      );
    if (head === undefined) return null;
    const rows = await this.db
      .select()
      .from(orderCostLines)
      .where(and(eq(orderCostLines.tenantId, tenantId), eq(orderCostLines.orderId, orderId)))
      .orderBy(asc(orderCostLines.lineNo));
    return {
      ...head,
      lines: rows.map((row) => ({
        component: row.component,
        source: row.source,
        ruleId: row.ruleId,
        basis: row.basis,
        unitAmount: row.unitAmount,
        currency: row.currency,
        amount: row.amount,
        converted: row.convertedAmount,
        fx: row.fx,
      })),
    };
  }

  async lockOrder(scope: TenantContext, orderId: string, tx: TransactionScope) {
    await tx.tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`order-cost:${requireTenantId(scope)}:${orderId}`}, 0))`,
    );
  }

  async observations(scope: TenantContext, orderId: string, tx?: TransactionScope) {
    const rows = await this.exec(tx)
      .select()
      .from(orderCostObservations)
      .where(
        and(
          eq(orderCostObservations.tenantId, requireTenantId(scope)),
          eq(orderCostObservations.orderId, orderId),
        ),
      )
      .orderBy(asc(orderCostObservations.recordedAt), asc(orderCostObservations.id));
    return rows.map(({ tenantId: _tenantId, convertedAmount, ...row }): CostObservationRecord => ({
      ...row,
      converted: convertedAmount,
    }));
  }

  async supplierCurrencies(scope: TenantContext, orderId: string, tx?: TransactionScope) {
    const tenantId = requireTenantId(scope);
    // Follow the immutable purchase intent, never a note, a supplier name or the live mapping.
    // Include old revisions so an idempotent retry is subject to the same authority.
    const { rows } = await this.exec(tx).execute<{ id: string; currency: CurrencyCode }>(sql`
      WITH RECURSIVE linked AS (
        SELECT o.id,p.currency FROM order_cost_observations o
        JOIN dp_supplier_purchases p ON p.tenant_id=o.tenant_id AND p.intent_id=o.id
        WHERE o.tenant_id=${tenantId} AND o.order_id=${orderId}
          AND o.component='PROCUREMENT' AND o.supersedes_id IS NULL
        UNION ALL
        SELECT n.id,l.currency FROM linked l JOIN order_cost_observations n
          ON n.tenant_id=${tenantId} AND n.order_id=${orderId} AND n.supersedes_id=l.id
          AND n.component='PROCUREMENT'
      ) SELECT id,currency FROM linked`);
    return new Map(rows.map(({ id, currency }) => [id, currency]));
  }

  referenceAvailable(
    scope: TenantContext,
    orderId: string,
    rootId: string,
    reference: string,
    { tx }: TransactionScope,
  ) {
    return procurementReferenceAvailable(tx, requireTenantId(scope), orderId, rootId, reference);
  }

  async insertObservation(
    scope: TenantContext,
    { converted, ...row }: CostObservationRecord,
    tx: TransactionScope,
  ) {
    const inserted = await tx.tx
      .insert(orderCostObservations)
      .values({ ...row, tenantId: requireTenantId(scope), convertedAmount: converted })
      .onConflictDoNothing()
      .returning({ id: orderCostObservations.id });
    return inserted.length === 1;
  }

  async movements(scope: TenantContext, orderId: string): Promise<OrderMoneyMovements> {
    const tenantId = requireTenantId(scope);
    const cashback = [...ledgerReasonsIn('CASHBACK'), ...ledgerReasonsIn('CASHBACK_REVERSAL')];
    const commission = [
      ...ledgerReasonsIn('REFERRAL_COMMISSION'),
      ...ledgerReasonsIn('REFERRAL_COMMISSION_REVERSAL'),
    ];
    const signed = sql`CASE WHEN ${walletEntries.direction} = 'CREDIT'
      THEN ${walletEntries.amount} ELSE -${walletEntries.amount} END`;
    const of = (reasons: readonly string[]) =>
      sql<string>`coalesce(sum(${signed}) FILTER (WHERE ${inArray(walletEntries.reason, [...reasons])}), 0)::text`;
    const [ledger] = await this.db
      .select({ cashback: of(cashback), commission: of(commission) })
      .from(walletEntries)
      .where(and(eq(walletEntries.tenantId, tenantId), eq(walletEntries.orderId, orderId)));
    const [returned] = await this.db
      .select({ total: sql<string>`coalesce(sum(${refunds.amount}), 0)::text` })
      .from(refunds)
      .where(
        and(
          eq(refunds.tenantId, tenantId),
          eq(refunds.orderId, orderId),
          eq(refunds.state, 'COMPLETED'),
        ),
      );
    const [fee] = await this.db
      .select({ total: sql<string>`coalesce(sum(${payments.customerFeeAmount}), 0)::text` })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.orderId, orderId),
          eq(payments.state, 'CONFIRMED'),
        ),
      );
    return {
      refunded: BigInt(returned?.total ?? '0'),
      cashback: BigInt(ledger?.cashback ?? '0'),
      commission: BigInt(ledger?.commission ?? '0'),
      customerFee: BigInt(fee?.total ?? '0'),
    };
  }
}
