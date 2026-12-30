import { and, asc, count, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import {
  PAYMENT_GATEWAY_DESCRIPTORS,
  PAYMENT_GATEWAY_PROVIDERS,
  type PaymentGatewayProvider,
  type PaymentGatewayRolloutAudience,
  type PaymentGatewayStatus,
  type SalesCurrencyCode,
  type TenantContext,
  type TonPaysPaymentLink,
  type UserId,
  takesFixedRate,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  customers,
  gatewayInvoices,
  paymentGatewayCredentials,
  paymentGateways,
  payments,
  tonPaysV2RefundReconciliations,
} from '../../../../infrastructure/persistence/schema.js';
import type {
  GatewayAudienceReader,
  PaymentGatewayRecord,
  PaymentGatewayRepository,
  StoredGatewayConfig,
} from '../application/gateway-ports.js';
import type {
  TonPaysV2CredentialWitness,
  TonPaysV2PaymentMode,
} from '../application/gateway-invoice-ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/** The columns the record is built from. Selected explicitly, in one place. */
const COLUMNS = {
  provider: paymentGateways.provider,
  status: paymentGateways.status,
  rolloutAudience: paymentGateways.rolloutAudience,
  tetraPayEnvironment: paymentGateways.tetraPayEnvironment,
  displayName: paymentGateways.displayName,
  instructions: paymentGateways.instructions,
  minAmountMinor: paymentGateways.minAmountMinor,
  maxAmountMinor: paymentGateways.maxAmountMinor,
  boundsCurrency: paymentGateways.boundsCurrency,
  activateAfterPayments: paymentGateways.activateAfterPayments,
  deactivateAfterPayments: paymentGateways.deactivateAfterPayments,
  activateAfterAccountDays: paymentGateways.activateAfterAccountDays,
  sortOrder: paymentGateways.sortOrder,
  topupCashbackPercent: paymentGateways.topupCashbackPercent,
  customerFeeBasisPoints: paymentGateways.customerFeeBasisPoints,
  providerUnitRateMinor: paymentGateways.providerUnitRateMinor,
  allowServicePurchase: paymentGateways.allowServicePurchase,
  allowWalletTopup: paymentGateways.allowWalletTopup,
  requiresVerifiedPhone: paymentGateways.requiresVerifiedPhone,
  tonpaysPaymentLink: paymentGateways.tonpaysPaymentLink,
  tonpaysV2Mode: paymentGateways.tonpaysV2Mode,
  tonpaysV2Source: paymentGateways.tonpaysV2Source,
  tonpaysV2WebOrigin: paymentGateways.tonpaysV2WebOrigin,
  tonpaysV2ReturnUrl: paymentGateways.tonpaysV2ReturnUrl,
  hiddenUntil: paymentGateways.hiddenUntil,
  endpointBaseUrl: paymentGateways.endpointBaseUrl,
  webhookIpAllowlist: paymentGateways.webhookIpAllowlist,
  createdAt: paymentGateways.createdAt,
  updatedAt: paymentGateways.updatedAt,
} as const;

/** What a `select(COLUMNS)` yields. Written out, because the column type carries no nullability. */
interface Row {
  readonly provider: string;
  readonly status: string;
  readonly rolloutAudience: PaymentGatewayRolloutAudience;
  readonly tetraPayEnvironment: 'PRODUCTION' | 'SANDBOX';
  readonly displayName: string | null;
  readonly instructions: string | null;
  readonly minAmountMinor: bigint;
  readonly maxAmountMinor: bigint;
  readonly boundsCurrency: string | null;
  readonly activateAfterPayments: number;
  readonly deactivateAfterPayments: number;
  readonly activateAfterAccountDays: number;
  readonly sortOrder: number;
  readonly topupCashbackPercent: number;
  readonly customerFeeBasisPoints: number;
  readonly providerUnitRateMinor: bigint | null;
  readonly allowServicePurchase: boolean;
  readonly allowWalletTopup: boolean;
  readonly requiresVerifiedPhone: boolean;
  readonly tonpaysPaymentLink: string;
  readonly tonpaysV2Mode: NonNullable<PaymentGatewayRecord['tonpaysV2Mode']>;
  readonly tonpaysV2Source: NonNullable<PaymentGatewayRecord['tonpaysV2Source']>;
  readonly tonpaysV2WebOrigin: string | null;
  readonly tonpaysV2ReturnUrl: string | null;
  readonly hiddenUntil: Date | null;
  readonly endpointBaseUrl: string | null;
  readonly webhookIpAllowlist: string[] | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function toRecord(row: Row): PaymentGatewayRecord {
  return {
    /*
     * Cast rather than re-validated, because `payment_gateways_provider_check` and
     * `payment_gateways_status_check` are built from these exact contract enums. The
     * database is the boundary that guarantees them, which is the rule
     * `docs/conventions.md` states for reading a column an enum CHECK constrains.
     */
    provider: row.provider as PaymentGatewayProvider,
    status:
      row.rolloutAudience === 'AUTHORIZED_ADMINS' ? 'ACTIVE' : (row.status as PaymentGatewayStatus),
    rolloutAudience: row.rolloutAudience,
    ...(row.provider === 'TETRAPAY' ? { tetraPayEnvironment: row.tetraPayEnvironment } : {}),
    displayName: row.displayName,
    instructions: row.instructions,
    minAmountMinor: row.minAmountMinor,
    maxAmountMinor: row.maxAmountMinor,
    // `payment_gateways_bounds_currency_check` constrains it, as the two casts above.
    boundsCurrency: row.boundsCurrency as SalesCurrencyCode | null,
    activateAfterPayments: row.activateAfterPayments,
    deactivateAfterPayments: row.deactivateAfterPayments,
    activateAfterAccountDays: row.activateAfterAccountDays,
    sortOrder: row.sortOrder,
    topupCashbackPercent: row.topupCashbackPercent,
    customerFeeBasisPoints: row.customerFeeBasisPoints,
    providerUnitRateMinor: row.providerUnitRateMinor,
    allowServicePurchase: row.allowServicePurchase,
    allowWalletTopup: row.allowWalletTopup,
    requiresVerifiedPhone: row.requiresVerifiedPhone,
    // Constrained by a CHECK built from the contract enum.
    tonpaysPaymentLink: row.tonpaysPaymentLink as TonPaysPaymentLink,
    ...(row.provider === 'TONPAYS_V2'
      ? {
          tonpaysV2Mode: row.tonpaysV2Mode,
          tonpaysV2Source: row.tonpaysV2Source,
          tonpaysV2WebOrigin: row.tonpaysV2WebOrigin,
          tonpaysV2ReturnUrl: row.tonpaysV2ReturnUrl,
        }
      : {}),
    hiddenUntil: row.hiddenUntil,
    endpointBaseUrl: row.endpointBaseUrl,
    webhookIpAllowlist: row.webhookIpAllowlist ?? [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Payment routes, in PostgreSQL.
 *
 * Every query carries `eq(paymentGateways.tenantId, …)`, the primary-key lookups
 * included. Here the tenant term is half of the primary key rather than an extra
 * predicate, so a query that forgot it would not compile to a row lookup at all — which
 * is a nicer failure than the accounts table's, where forgetting it returns somebody
 * else's card number.
 */
@ScopeBound()
export class DrizzlePaymentGatewayRepository implements PaymentGatewayRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  /** `(sort_order, provider)`, the one ordering, matching the index. */
  async list(scope: TenantContext, tx?: unknown): Promise<readonly PaymentGatewayRecord[]> {
    const tenantId = requireTenantId(scope);
    const query = this.exec(tx)
      .select(COLUMNS)
      .from(paymentGateways)
      /*
       * Only providers THIS binary knows (Codex review of #141). A rollback to a release
       * that predates a provider leaves that provider's row in the table, and every reader
       * of this list indexes `PAYMENT_GATEWAY_DESCRIPTORS` by the row's provider — the admin
       * list, the customer's route evaluator. A row this code has no descriptor for is not
       * a route it can offer or describe, so it is not listed; it is never deleted either.
       */
      .where(
        and(
          eq(paymentGateways.tenantId, tenantId),
          inArray(paymentGateways.provider, [...PAYMENT_GATEWAY_PROVIDERS]),
        ),
      )
      .orderBy(asc(paymentGateways.sortOrder), asc(paymentGateways.provider));
    /*
     * Inside a transaction, FOR SHARE. A caller that passes one is ISSUING a payment on
     * the strength of what this returns, and a plain read let an operator switch the
     * route off and commit between the read and the insert — the customer received a
     * new live transfer reference after the route was disabled. With the lock the
     * operator's `setStatus` UPDATE waits, or precedes this read and is seen. The Web
     * Admin's list passes no transaction and takes no lock; it decides nothing.
     */
    const rows = tx === undefined ? await query : await query.for('share');
    return rows.map(toRecord);
  }

  async find(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    tx?: unknown,
  ): Promise<PaymentGatewayRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select(COLUMNS)
      .from(paymentGateways)
      .where(and(eq(paymentGateways.tenantId, tenantId), eq(paymentGateways.provider, provider)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async lockForUpdate(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    tx: unknown,
  ): Promise<PaymentGatewayRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select(COLUMNS)
      .from(paymentGateways)
      .where(and(eq(paymentGateways.tenantId, tenantId), eq(paymentGateways.provider, provider)))
      .limit(1)
      .for('update');
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  /**
   * The zero row for every route this release can operate, for a tenant missing one.
   *
   * The SAME row migration 0071 writes, and deliberately so: a tenant provisioned after
   * this release and one upgraded into it must be indistinguishable, which is the claim
   * `recovery-permission-backfill.test.ts` reduces its own defect to. ACTIVE, because
   * the manual route IS how these installations take money; no bounds and no thresholds,
   * because that is "no additional condition".
   *
   * `ON CONFLICT DO NOTHING` rather than an upsert, so re-provisioning never resets a
   * route an operator has tuned. The count returned is rows WRITTEN, not rows wanted.
   */
  async ensureDefaults(
    scope: TenantContext,
    currency: SalesCurrencyCode,
    now: Date,
    tx?: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const inserted = await this.exec(tx)
      .insert(paymentGateways)
      .values(
        PAYMENT_GATEWAY_PROVIDERS.map((provider) => ({
          tenantId,
          provider,
          /*
           * A route that needs a credential starts DISABLED (WP11A): it cannot be operated
           * until an operator stores its key, and enabling it refuses until then. So does a
           * route priced by an operator's rate (Package A), which has none yet.
           */
          status:
            PAYMENT_GATEWAY_DESCRIPTORS[provider].requiresCredentials ||
            takesFixedRate(PAYMENT_GATEWAY_DESCRIPTORS[provider].conversion) ||
            // Spec §8: a central-rate route (Stars) needs its unit ratio and the feed first.
            PAYMENT_GATEWAY_DESCRIPTORS[provider].conversion.policies.includes('CENTRAL_FX')
              ? ('DISABLED' as const)
              : ('ACTIVE' as const),
          /*
           * No display name, which is the point. NULL means "the product's own name for
           * this route" — provisioning does not invent customer-facing copy, and the
           * surface renders it from a template key.
           */
          displayName: null,
          instructions: null,
          // The zero bounds mean "unbounded", and even an unbounded route records the
          // denomination it was provisioned under: the first real bound an operator
          // types will be in it.
          boundsCurrency: currency,
          // Offered for BOTH purposes, stated rather than left to the column defaults:
          // this is the state every route upgraded by 0119 is in, and a tenant
          // provisioned after it must be indistinguishable from one upgraded into it.
          allowServicePurchase: true,
          allowWalletTopup: true,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .onConflictDoNothing()
      .returning({ provider: paymentGateways.provider });
    return inserted.length;
  }

  async update(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    config: StoredGatewayConfig,
    currency: SalesCurrencyCode,
    now: Date,
    tx: unknown,
  ): Promise<PaymentGatewayRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(paymentGateways)
      .set({
        displayName: config.displayName,
        instructions: config.instructions,
        minAmountMinor: config.minAmountMinor,
        maxAmountMinor: config.maxAmountMinor,
        // Stamped with what the bounds MEAN at the moment they are written.
        boundsCurrency: currency,
        activateAfterPayments: config.eligibility.activateAfterPayments,
        deactivateAfterPayments: config.eligibility.deactivateAfterPayments,
        activateAfterAccountDays: config.eligibility.activateAfterAccountDays,
        sortOrder: config.sortOrder,
        topupCashbackPercent: config.topupCashbackPercent,
        customerFeeBasisPoints: config.customerFeeBasisPoints,
        providerUnitRateMinor: config.providerUnitRateMinor,
        allowServicePurchase: config.allowServicePurchase,
        allowWalletTopup: config.allowWalletTopup,
        requiresVerifiedPhone: config.requiresVerifiedPhone,
        tonpaysPaymentLink: config.tonpaysPaymentLink,
        ...(provider === 'TONPAYS_V2'
          ? {
              tonpaysV2Mode: config.tonpaysV2Mode,
              tonpaysV2Source: config.tonpaysV2Source,
              tonpaysV2WebOrigin: config.tonpaysV2WebOrigin,
              tonpaysV2ReturnUrl: config.tonpaysV2ReturnUrl,
            }
          : {}),
        updatedAt: now,
      })
      .where(and(eq(paymentGateways.tenantId, tenantId), eq(paymentGateways.provider, provider)))
      .returning(COLUMNS);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  /**
   * The conditional transition. `from` is in the WHERE, never checked and then written.
   *
   * A read-then-write would let two operators both see ACTIVE and both write DISABLED,
   * and the second would report a change it did not make — which for this column means
   * an audit row saying somebody switched a payment route off when they switched off
   * nothing. Naming `from` in the predicate makes the loser's UPDATE affect zero rows
   * and say so.
   */
  async setStatus(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    input: {
      readonly from: PaymentGatewayStatus;
      readonly to: PaymentGatewayStatus;
      readonly previousAudience: PaymentGatewayRolloutAudience;
      readonly rolloutAudience: PaymentGatewayRolloutAudience;
    },
    now: Date,
    tx: unknown,
  ): Promise<PaymentGatewayRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(paymentGateways)
      .set({
        status: input.rolloutAudience === 'AUTHORIZED_ADMINS' ? 'DISABLED' : input.to,
        rolloutAudience: input.rolloutAudience,
        updatedAt: now,
      })
      .where(
        and(
          eq(paymentGateways.tenantId, tenantId),
          eq(paymentGateways.provider, provider),
          eq(
            paymentGateways.status,
            input.previousAudience === 'AUTHORIZED_ADMINS' ? 'DISABLED' : input.from,
          ),
          eq(paymentGateways.rolloutAudience, input.previousAudience),
        ),
      )
      .returning(COLUMNS);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  /** Round 10 C1: only while DISABLED — the status is in the WHERE, never checked then written. */
  async setEndpoint(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    input: {
      readonly baseUrl: string;
      readonly ipAllowlist: readonly string[];
      readonly originChanged: boolean;
    },
    now: Date,
    tx: unknown,
  ): Promise<PaymentGatewayRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(paymentGateways)
      .set({
        endpointBaseUrl: input.baseUrl,
        webhookIpAllowlist: [...input.ipAllowlist],
        updatedAt: now,
      })
      .where(
        and(
          eq(paymentGateways.tenantId, tenantId),
          eq(paymentGateways.provider, provider),
          eq(paymentGateways.status, 'DISABLED'),
          eq(paymentGateways.rolloutAudience, 'ALL'),
        ),
      )
      .returning(COLUMNS);
    const row = rows[0];
    if (row !== undefined && provider === 'CUSTOM' && input.originChanged) {
      await this.exec(tx)
        .delete(paymentGatewayCredentials)
        .where(
          and(
            eq(paymentGatewayCredentials.tenantId, tenantId),
            eq(paymentGatewayCredentials.provider, provider),
          ),
        );
    }
    return row === undefined ? null : toRecord(row);
  }

  /** Codex on #336 (2): the open attempts a move to `baseUrl` would strand (see the port). */
  async openAttemptsElsewhere(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    baseUrl: string,
    tx: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ open: count() })
      .from(gatewayInvoices)
      .innerJoin(
        payments,
        and(
          eq(payments.tenantId, gatewayInvoices.tenantId),
          eq(payments.id, gatewayInvoices.paymentId),
        ),
      )
      .where(
        and(
          eq(gatewayInvoices.tenantId, tenantId),
          eq(gatewayInvoices.provider, provider),
          sql`${gatewayInvoices.endpointBaseUrl} IS DISTINCT FROM ${baseUrl}`,
          sql`${gatewayInvoices.outcome} IS NULL`,
          sql`(${payments.state} IN ('PENDING', 'UNKNOWN') OR ${gatewayInvoices.nextInquiryAt} IS NOT NULL)`,
        ),
      );
    return Number(rows[0]?.open ?? 0);
  }

  async hasTonPaysV2Obligation(
    scope: TenantContext,
    accountId: string,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select({ paymentId: gatewayInvoices.paymentId })
      .from(gatewayInvoices)
      .leftJoin(
        tonPaysV2RefundReconciliations,
        and(
          eq(tonPaysV2RefundReconciliations.tenantId, gatewayInvoices.tenantId),
          eq(tonPaysV2RefundReconciliations.paymentId, gatewayInvoices.paymentId),
        ),
      )
      .where(
        and(
          eq(gatewayInvoices.tenantId, tenantId),
          eq(gatewayInvoices.provider, 'TONPAYS_V2'),
          eq(gatewayInvoices.paymentLane, 'ORDINARY'),
          eq(gatewayInvoices.tonPaysV2AccountId, accountId),
          sql`((${gatewayInvoices.outcome} IS NULL AND ${gatewayInvoices.creationState} <> 'CREATE_FAILED')
          OR ${tonPaysV2RefundReconciliations.status} <> 'paid'
          OR (${gatewayInvoices.tonPaysV2OverpaymentAmount} > 0
            AND ${tonPaysV2RefundReconciliations.status} IS NULL))`,
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async findTonPaysV2CredentialWitness(
    scope: TenantContext,
    accountId: string,
  ): Promise<TonPaysV2CredentialWitness | null> {
    const [row] = await this.db
      .select({
        invoiceId: gatewayInvoices.providerInvoiceId,
        orderId: gatewayInvoices.providerOrderId,
        payer: gatewayInvoices.providerUserId,
        requestAmount: gatewayInvoices.sentAmount,
        finalAmount: gatewayInvoices.finalAmount,
        paymentMode: gatewayInvoices.tonPaysV2Mode,
      })
      .from(gatewayInvoices)
      .where(
        and(
          eq(gatewayInvoices.tenantId, requireTenantId(scope)),
          eq(gatewayInvoices.provider, 'TONPAYS_V2'),
          eq(gatewayInvoices.paymentLane, 'ORDINARY'),
          eq(gatewayInvoices.tonPaysV2AccountId, accountId),
          isNotNull(gatewayInvoices.providerInvoiceId),
          isNotNull(gatewayInvoices.providerUserId),
          isNotNull(gatewayInvoices.tonPaysV2Mode),
        ),
      )
      .orderBy(desc(gatewayInvoices.createdAt), desc(gatewayInvoices.paymentId))
      .limit(1);
    if (row === undefined || row.invoiceId === null || row.payer === null) return null;
    return {
      ...row,
      invoiceId: row.invoiceId,
      payer: row.payer,
      paymentMode: row.paymentMode as TonPaysV2PaymentMode,
    };
  }

  async requeueTonPaysV2AfterRotation(
    scope: TenantContext,
    accountId: string,
    now: Date,
    tx: unknown,
  ): Promise<void> {
    // Reopen the read schedule for known invoices without changing expiry, leases, or the
    // provider's existing backoff. An unanchored create is handled by operational review.
    await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        nextInquiryAt: sql`greatest(${now.toISOString()}::timestamptz, ${gatewayInvoices.inquiryNotBefore})`,
      })
      .where(
        and(
          eq(gatewayInvoices.tenantId, requireTenantId(scope)),
          eq(gatewayInvoices.provider, 'TONPAYS_V2'),
          eq(gatewayInvoices.paymentLane, 'ORDINARY'),
          eq(gatewayInvoices.tonPaysV2AccountId, accountId),
          eq(gatewayInvoices.creationState, 'CREATED'),
          isNotNull(gatewayInvoices.providerInvoiceId),
          sql`${gatewayInvoices.outcome} IS NULL AND ${gatewayInvoices.nextInquiryAt} IS NULL`,
        ),
      );
  }

  /** Only LATER: `hidden_until` never moves backwards. `updated_at` is deliberately not touched. */
  async hideUntil(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    until: Date,
    _now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(paymentGateways)
      .set({
        hiddenUntil: sql`GREATEST(${paymentGateways.hiddenUntil}, ${until.toISOString()}::timestamptz)`,
      })
      .where(and(eq(paymentGateways.tenantId, tenantId), eq(paymentGateways.provider, provider)))
      .returning({ provider: paymentGateways.provider });
    return rows.length > 0;
  }
}

/**
 * What the eligibility rules need to know about one customer, in PostgreSQL.
 *
 * Its own class rather than two methods bolted onto the payment repository, because the
 * counts come from two tables and only one of them is about payments.
 */
@ScopeBound()
export class DrizzleGatewayAudienceReader implements GatewayAudienceReader {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  /**
   * CONFIRMED payments only, and the list is written out rather than negated.
   *
   * `inArray(['CONFIRMED'])` instead of `ne('PENDING')`, so a state added to
   * `PAYMENT_STATES` later cannot silently start counting towards a customer's payment
   * history. A new state has to be added here deliberately, which is the whole point: an
   * eligibility rule that widened itself when an unrelated enum grew is a rule nobody
   * would notice changing.
   */
  async confirmedPaymentCount(
    scope: TenantContext,
    customerId: UserId,
    tx?: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ total: count() })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.customerId, customerId),
          inArray(payments.state, ['CONFIRMED']),
        ),
      );
    return Number(rows[0]?.total ?? 0);
  }

  async firstSeenAt(scope: TenantContext, customerId: UserId, tx?: unknown): Promise<Date | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ firstSeenAt: customers.firstSeenAt })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)))
      .limit(1);
    return rows[0]?.firstSeenAt ?? null;
  }

  async phoneVerified(scope: TenantContext, customerId: UserId, tx?: unknown): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ verifiedAt: customers.phoneVerifiedAt })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)))
      .limit(1);
    return (rows[0]?.verifiedAt ?? null) !== null;
  }

  async phoneNotAccepted(scope: TenantContext, customerId: UserId, tx?: unknown): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ notAcceptedAt: customers.phoneNotAcceptedAt })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)))
      .limit(1);
    return (rows[0]?.notAcceptedAt ?? null) !== null;
  }

  async phoneExempt(scope: TenantContext, customerId: UserId, tx?: unknown): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ exemptAt: customers.phoneVerificationExemptAt })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)))
      .limit(1);
    return (rows[0]?.exemptAt ?? null) !== null;
  }
}
