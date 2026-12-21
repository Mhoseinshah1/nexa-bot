import {
  DIGITAL_ADAPTER_CAPABILITIES,
  digitalPaymentMethodSchema,
  digitalPaymentViewSchema,
  digitalReceiptViewSchema,
  digitalRouteSettingsSchema,
  type DigitalPaymentMethod,
  type DigitalPaymentPage,
  type DigitalReceiptPage,
  type DigitalRouteSettings,
  type TenantContext,
} from '@nexa/contracts';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { paymentGatewayDomainSettings as settingsRows } from '../../../../infrastructure/persistence/schema/digital-payments.js';
import {
  paymentReceipts,
  payments,
} from '../../../../infrastructure/persistence/schema/payments.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  DigitalPaymentsRepository,
  FinancialPageRequest,
} from '../application/digital-payments.service.js';

const settingsDomain = (scope: TenantContext) =>
  and(
    eq(settingsRows.tenantId, requireTenantId(scope)),
    eq(settingsRows.businessDomain, 'DIGITAL'),
  );

function settingsView(row: typeof settingsRows.$inferSelect): DigitalRouteSettings {
  const pilot = row.rolloutAudience === 'AUTHORIZED_ADMINS';
  return digitalRouteSettingsSchema.parse({
    enabled: row.enabled || pilot,
    ...(pilot ? { rolloutAudience: 'AUTHORIZED_ADMINS' } : {}),
    minAmountMinor: row.minAmount.toString(),
    maxAmountMinor: row.maxAmount.toString(),
    boundsCurrency: row.boundsCurrency,
    customerFeeBps: row.customerFeeBps,
    sortOrder: row.sortOrder,
    pendingLifetimeMinutes: row.pendingLifetimeMinutes,
    receiptRequired: row.receiptRequired,
    activateAfterPayments: row.activateAfterPayments,
    deactivateAfterPayments: row.deactivateAfterPayments,
    activateAfterAccountDays: row.activateAfterAccountDays,
  });
}

function pageResult<T extends { id: string }>(items: T[], limit: number) {
  const hasMore = items.length > limit;
  const page = items.slice(0, limit);
  return {
    businessDomain: 'DIGITAL' as const,
    items: page,
    nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
  };
}

@ScopeBound()
export class DrizzleDigitalPaymentsRepository implements DigitalPaymentsRepository {
  constructor(private readonly db: Database) {}

  async settings(
    scope: TenantContext,
  ): Promise<ReadonlyMap<DigitalPaymentMethod, DigitalRouteSettings>> {
    const rows = await this.db.select().from(settingsRows).where(settingsDomain(scope));
    return new Map(
      rows.map((row) => [digitalPaymentMethodSchema.parse(row.provider), settingsView(row)]),
    );
  }

  async lockSettings(
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    tx: TransactionScope,
  ): Promise<void> {
    const key = `${requireTenantId(scope)}:${provider}`;
    // A row lock cannot serialize the first insert. Serialize that case and subsequent edits
    // alike so the before-image in the settings audit matches the overwritten row.
    await tx.tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('nexa:digital-payment-settings'), hashtext(${key}))`,
    );
  }

  async readSettings(
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    tx: TransactionScope,
  ): Promise<DigitalRouteSettings | null> {
    const [row] = await tx.tx
      .select()
      .from(settingsRows)
      .where(and(settingsDomain(scope), eq(settingsRows.provider, provider)));
    return row === undefined ? null : settingsView(row);
  }

  async writeSettings(
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    settings: DigitalRouteSettings,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    const { minAmountMinor, maxAmountMinor, rolloutAudience = 'ALL', ...rest } = settings;
    const values = {
      ...rest,
      enabled: rest.enabled && rolloutAudience === 'ALL',
      rolloutAudience,
      minAmount: BigInt(minAmountMinor),
      maxAmount: BigInt(maxAmountMinor),
      latePaymentPolicy: DIGITAL_ADAPTER_CAPABILITIES[provider].latePaymentPolicy,
      updatedAt: now,
    };
    await tx.tx
      .insert(settingsRows)
      .values({
        ...values,
        tenantId: requireTenantId(scope),
        provider,
        businessDomain: 'DIGITAL',
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: [settingsRows.tenantId, settingsRows.provider, settingsRows.businessDomain],
        set: values,
      });
  }

  async readPayments(
    scope: TenantContext,
    page: FinancialPageRequest,
  ): Promise<DigitalPaymentPage> {
    const rows = await this.db
      .select({
        id: payments.id,
        orderId: payments.orderId,
        method: payments.method,
        state: payments.state,
        provider: payments.gatewayProvider,
        amount: payments.amount,
        currency: payments.currency,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, requireTenantId(scope)),
          eq(payments.businessDomain, 'DIGITAL'),
          page.cursor === undefined ? undefined : lt(payments.id, page.cursor),
        ),
      )
      .orderBy(desc(payments.id))
      .limit(page.limit + 1);
    return pageResult(
      rows.map(({ amount, currency, createdAt, ...row }) =>
        digitalPaymentViewSchema.parse({
          ...row,
          provider: row.method === 'WALLET' ? 'WALLET' : row.provider,
          amount: { amountMinor: amount.toString(), currency },
          createdAt: createdAt.toISOString(),
        }),
      ),
      page.limit,
    );
  }

  async readReceipts(
    scope: TenantContext,
    page: FinancialPageRequest,
  ): Promise<DigitalReceiptPage> {
    const rows = await this.db
      .select({
        id: paymentReceipts.id,
        paymentId: paymentReceipts.paymentId,
        kind: paymentReceipts.kind,
        createdAt: paymentReceipts.createdAt,
      })
      .from(paymentReceipts)
      .innerJoin(
        payments,
        and(
          eq(payments.tenantId, paymentReceipts.tenantId),
          eq(payments.id, paymentReceipts.paymentId),
          eq(payments.customerId, paymentReceipts.customerId),
        ),
      )
      .where(
        and(
          eq(paymentReceipts.tenantId, requireTenantId(scope)),
          eq(payments.businessDomain, 'DIGITAL'),
          page.cursor === undefined ? undefined : lt(paymentReceipts.id, page.cursor),
        ),
      )
      .orderBy(desc(paymentReceipts.id))
      .limit(page.limit + 1);
    return pageResult(
      rows.map(({ createdAt, ...row }) =>
        digitalReceiptViewSchema.parse({ ...row, createdAt: createdAt.toISOString() }),
      ),
      page.limit,
    );
  }
}
