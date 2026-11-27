import { and, asc, desc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import {
  TETRAPAY_CALL_BUDGET_PER_MINUTE,
  type TenantContext,
  type TetraPayEnvironment,
} from '@nexa/contracts';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  botInstances,
  gatewayInvoices,
  paymentGateways,
  payments,
  tetraPaySandboxAttempts,
  tetraPaySandboxCallBudgets,
  tetraPayWebhookDeliveries,
} from '../../../../infrastructure/persistence/schema.js';
import type {
  SandboxAttempt,
  TetraPayPartialRequest,
  TetraPayProductionAttempt,
  TetraPayRepository,
} from '../application/tetrapay-ports.js';

type SandboxRow = typeof tetraPaySandboxAttempts.$inferSelect;

function sandboxRecord(row: SandboxRow): SandboxAttempt {
  return {
    ...row,
    // Checked by the table's constraints.
    environment: 'SANDBOX',
    purpose: row.purpose as SandboxAttempt['purpose'],
    state: row.state as SandboxAttempt['state'],
  };
}

const productionColumns = {
  paymentId: gatewayInvoices.paymentId,
  paymentCode: payments.code,
  token: gatewayInvoices.providerInvoiceId,
  orderId: gatewayInvoices.providerOrderId,
  amountRial: gatewayInvoices.sentAmount,
  evidence: gatewayInvoices.tetraPayEvidence,
  walletTopup: sql<boolean>`${payments.orderId} IS NULL`,
  pending: sql<boolean>`${payments.state} = 'PENDING'`,
  expiresAt: payments.expiresAt,
  partialRequest: gatewayInvoices.tetraPayPartialRequest,
};

@ScopeBound()
export class DrizzleTetraPayRepository implements TetraPayRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  private route(scope: TenantContext) {
    return and(
      eq(paymentGateways.tenantId, requireTenantId(scope)),
      eq(paymentGateways.provider, 'TETRAPAY'),
    );
  }

  private loadSettings(scope: TenantContext, tx: unknown, lock: boolean) {
    const query = this.exec(tx)
      .select({
        environment: paymentGateways.tetraPayEnvironment,
        perPaymentWebhook: paymentGateways.tetraPayWebhookOverride,
      })
      .from(paymentGateways)
      .where(this.route(scope))
      .limit(1);
    return lock ? query.for('update') : query;
  }

  async settings(scope: TenantContext, tx?: unknown) {
    const [row] = await this.loadSettings(scope, tx, false);
    return row ?? null;
  }

  async lockSettings(scope: TenantContext, tx: unknown) {
    const [row] = await this.loadSettings(scope, tx, true);
    return row ?? null;
  }

  async setSettings(
    scope: TenantContext,
    settings: { environment: TetraPayEnvironment; perPaymentWebhook: boolean },
    at: Date,
    tx: unknown,
  ): Promise<void> {
    await this.exec(tx)
      .update(paymentGateways)
      .set({
        tetraPayEnvironment: settings.environment,
        tetraPayWebhookOverride: settings.perPaymentWebhook,
        updatedAt: at,
      })
      .where(this.route(scope));
  }

  async activeBots(scope: TenantContext) {
    const rows = await this.db
      .select({ id: botInstances.id, username: botInstances.username })
      .from(botInstances)
      .where(
        and(eq(botInstances.tenantId, requireTenantId(scope)), eq(botInstances.status, 'ACTIVE')),
      )
      .orderBy(asc(botInstances.createdAt), asc(botInstances.id));
    return rows.flatMap(({ id, username }) => (username === null ? [] : [{ id, username }]));
  }

  private sandboxId(scope: TenantContext, id: string) {
    return and(
      eq(tetraPaySandboxAttempts.tenantId, requireTenantId(scope)),
      eq(tetraPaySandboxAttempts.id, id),
    );
  }

  async newSandbox(scope: TenantContext, attempt: SandboxAttempt, tx: unknown): Promise<void> {
    await this.exec(tx)
      .insert(tetraPaySandboxAttempts)
      .values({ ...attempt, tenantId: requireTenantId(scope) });
  }

  async sandbox(scope: TenantContext, id: string, tx?: unknown): Promise<SandboxAttempt | null> {
    const query = this.exec(tx)
      .select()
      .from(tetraPaySandboxAttempts)
      .where(this.sandboxId(scope, id))
      .limit(1);
    const [row] = await (tx === undefined ? query : query.for('update'));
    return row === undefined ? null : sandboxRecord(row);
  }

  async sandboxOfOrder(
    scope: TenantContext,
    orderId: string,
    tx: unknown,
  ): Promise<SandboxAttempt | null> {
    const [row] = await this.exec(tx)
      .select()
      .from(tetraPaySandboxAttempts)
      .where(
        and(
          eq(tetraPaySandboxAttempts.tenantId, requireTenantId(scope)),
          eq(tetraPaySandboxAttempts.orderId, orderId),
        ),
      )
      .limit(1)
      .for('update');
    return row === undefined ? null : sandboxRecord(row);
  }

  async recentSandbox(scope: TenantContext): Promise<readonly SandboxAttempt[]> {
    const rows = await this.db
      .select()
      .from(tetraPaySandboxAttempts)
      .where(eq(tetraPaySandboxAttempts.tenantId, requireTenantId(scope)))
      .orderBy(desc(tetraPaySandboxAttempts.createdAt), desc(tetraPaySandboxAttempts.id))
      .limit(25);
    return rows.map(sandboxRecord);
  }

  async dueSandbox(scope: TenantContext, now: Date): Promise<string | null> {
    const [row] = await this.db
      .select({ id: tetraPaySandboxAttempts.id })
      .from(tetraPaySandboxAttempts)
      .where(
        and(
          eq(tetraPaySandboxAttempts.tenantId, requireTenantId(scope)),
          lte(tetraPaySandboxAttempts.nextCheckAt, now),
          or(
            isNull(tetraPaySandboxAttempts.claimedUntil),
            lte(tetraPaySandboxAttempts.claimedUntil, now),
          ),
        ),
      )
      .orderBy(asc(tetraPaySandboxAttempts.nextCheckAt), asc(tetraPaySandboxAttempts.id))
      .limit(1);
    return row?.id ?? null;
  }

  async updateSandbox(
    scope: TenantContext,
    id: string,
    patch: Parameters<TetraPayRepository['updateSandbox']>[2],
    tx: unknown,
  ): Promise<void> {
    await this.exec(tx).update(tetraPaySandboxAttempts).set(patch).where(this.sandboxId(scope, id));
  }

  async takeSandboxCall(scope: TenantContext, now: Date, tx: unknown): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const expired = sql`${tetraPaySandboxCallBudgets.windowStartedAt} <= ${new Date(now.getTime() - 60_000)}::timestamptz`;
    const rows = await this.exec(tx)
      .insert(tetraPaySandboxCallBudgets)
      .values({
        tenantId,
        windowStartedAt: now,
        used: 1,
      })
      .onConflictDoUpdate({
        target: tetraPaySandboxCallBudgets.tenantId,
        set: {
          windowStartedAt: sql`CASE WHEN ${expired} THEN ${now}::timestamptz ELSE ${tetraPaySandboxCallBudgets.windowStartedAt} END`,
          used: sql`CASE WHEN ${expired} THEN 1 ELSE ${tetraPaySandboxCallBudgets.used} + 1 END`,
        },
        setWhere: sql`(${tetraPaySandboxCallBudgets.retryAt} IS NULL OR ${tetraPaySandboxCallBudgets.retryAt} <= ${now}::timestamptz)
        AND (${expired} OR ${tetraPaySandboxCallBudgets.used} < ${TETRAPAY_CALL_BUDGET_PER_MINUTE})`,
      })
      .returning({ used: tetraPaySandboxCallBudgets.used });
    return rows.length > 0;
  }

  async delaySandboxCalls(scope: TenantContext, retryAt: Date, tx: unknown): Promise<void> {
    await this.exec(tx)
      .update(tetraPaySandboxCallBudgets)
      .set({
        retryAt: sql`greatest(${tetraPaySandboxCallBudgets.retryAt}, ${retryAt}::timestamptz)`,
      })
      .where(eq(tetraPaySandboxCallBudgets.tenantId, requireTenantId(scope)));
  }

  async recordDelivery(
    scope: TenantContext,
    environment: TetraPayEnvironment,
    eventId: string,
    at: Date,
    tx: unknown,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .insert(tetraPayWebhookDeliveries)
      .values({ tenantId: requireTenantId(scope), environment, eventId, receivedAt: at })
      .onConflictDoNothing()
      .returning({ eventId: tetraPayWebhookDeliveries.eventId });
    return rows.length > 0;
  }

  private productionWhere(scope: TenantContext) {
    return and(
      eq(gatewayInvoices.tenantId, requireTenantId(scope)),
      eq(gatewayInvoices.provider, 'TETRAPAY'),
      or(
        isNull(gatewayInvoices.tetraPayEnvironment),
        eq(gatewayInvoices.tetraPayEnvironment, 'PRODUCTION'),
      ),
    );
  }

  private productionQuery(tx?: unknown) {
    return this.exec(tx)
      .select(productionColumns)
      .from(gatewayInvoices)
      .innerJoin(
        payments,
        and(
          eq(payments.id, gatewayInvoices.paymentId),
          eq(payments.tenantId, gatewayInvoices.tenantId),
        ),
      );
  }

  async production(
    scope: TenantContext,
    id: string,
    tx?: unknown,
  ): Promise<TetraPayProductionAttempt | null> {
    const query = this.productionQuery(tx)
      .where(and(this.productionWhere(scope), eq(gatewayInvoices.paymentId, id)))
      .limit(1);
    const [row] = await (tx === undefined ? query : query.for('update', { of: gatewayInvoices }));
    return row ?? null;
  }

  async recentUnderpayments(scope: TenantContext): Promise<readonly TetraPayProductionAttempt[]> {
    return this.productionQuery()
      .where(
        and(
          this.productionWhere(scope),
          sql`jsonb_typeof(${gatewayInvoices.tetraPayEvidence}->'underpaid') = 'object'`,
        ),
      )
      .orderBy(desc(gatewayInvoices.updatedAt))
      .limit(25);
  }

  async setProductionDecision(
    scope: TenantContext,
    id: string,
    request: TetraPayPartialRequest,
    tx: unknown,
  ): Promise<void> {
    await this.exec(tx)
      .update(gatewayInvoices)
      .set({ tetraPayPartialRequest: request })
      .where(and(this.productionWhere(scope), eq(gatewayInvoices.paymentId, id)));
  }
}
