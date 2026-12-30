import type { TetraPayEvidence } from '@nexa/contracts';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { TETRAPAY_CLAIM_MS } from '../application/tetrapay-ports.js';
import { STARS_REFUNDED_STATUS } from '../domain/telegram-stars.js';
import {
  TONPAYS_V2_RECEIPT_SEEN,
  TONPAYS_V2_RETRY_PENDING,
  tonPaysV2InvoiceBreakdown,
  type TonPaysV2InvoiceObservation,
} from '../domain/tonpays-v2.js';
import type { PaymentLane } from './drizzle-payment.repository.js';
import {
  lostV2CreateAudit,
  pendingPayout,
  receiptFiledCondition,
  receiptInFlight,
} from './payment-ops-queue-sql.js';
import type {
  FxBaseAsset,
  FxSource,
  GatewayCardSource,
  GatewayConversionPolicy,
  GatewayProviderUnit,
  Money,
  GatewayInvoiceCreationState,
  GatewayInvoiceOutcome,
  PaymentGatewayProvider,
  PaymentId,
  SalesCurrencyCode,
  TenantContext,
  TonPaysPaymentLink,
} from '@nexa/contracts';
import {
  DEFAULT_TONPAYS_PAYMENT_LINK,
  PAYMENT_GATEWAY_DESCRIPTORS,
  PAYMENT_GATEWAY_PROVIDERS,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  auditLogs,
  gatewayCustomerNumbers,
  gatewayInvoiceCards,
  gatewayInvoices,
  payments,
} from '../../../../infrastructure/persistence/schema.js';
import type {
  ClaimedGatewayInvoice,
  GatewayCardChangePolicy,
  GatewayCardInstructions,
  GatewayCardRecord,
  GatewayCryptoFigures,
  GatewayInvoiceFxSnapshot,
  GatewayInvoiceRecord,
  GatewayInvoiceRepository,
  TonPaysV2Attempt,
  TonPaysV2PaymentMode,
} from '../application/gateway-invoice-ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

type Row = typeof gatewayInvoices.$inferSelect;

function tonPaysV2Figures(observed: TonPaysV2InvoiceObservation | undefined) {
  if (observed === undefined) return {};
  const amounts = tonPaysV2InvoiceBreakdown(observed);
  return {
    tonPaysV2PaidAmount: observed.paidAmount,
    tonPaysV2RemainingAmount: observed.remainingAmount,
    tonPaysV2PayerFee: observed.payerFeeAmount,
    ...(observed.merchantFeeAmount === null
      ? {}
      : { tonPaysV2MerchantFee: observed.merchantFeeAmount }),
    tonPaysV2UniqueAmount: amounts.uniqueAmountAdjustment,
    tonPaysV2OverpaymentAmount: amounts.overpaymentAmount,
    ...(observed.verification === undefined
      ? {}
      : { tonPaysV2Verification: observed.verification }),
    // Omission is compatible with older responses. Explicit null withdraws the link.
    ...(observed.refundUrl === undefined ? {} : { tonPaysV2RefundUrl: observed.refundUrl }),
  };
}

/** Round 10 C1: the routes whose inquiry may be asked by Nexa's own order id. */
const ORDER_ID_INQUIRY_PROVIDERS: readonly PaymentGatewayProvider[] =
  PAYMENT_GATEWAY_PROVIDERS.filter(
    (provider) => PAYMENT_GATEWAY_DESCRIPTORS[provider].inquiresByOrderId,
  );

/** How many random draws a customer's provider number takes before giving up. */
const CUSTOMER_NUMBER_DRAWS = 5;

/**
 * The FX snapshot as the row holds it, whole or absent: `gateway_invoices_fx_snapshot_check`
 * makes every column present exactly when `fx_quote_id` is, so a partial row cannot exist.
 */
function fxSnapshotOf(row: Row): GatewayInvoiceFxSnapshot | null {
  if (
    row.fxQuoteId === null ||
    row.fxSource === null ||
    row.fxBaseAsset === null ||
    row.fxQuoteCurrency === null ||
    row.fxRateMantissa === null ||
    row.fxRateScale === null ||
    row.fxFetchedAt === null ||
    row.fxQuoteState === null ||
    row.fxPolicyVersion === null ||
    row.fxUnitRatioMantissa === null ||
    row.fxUnitRatioScale === null ||
    row.fxEffectiveRateNumerator === null ||
    row.fxEffectiveRateDenominator === null
  ) {
    return null;
  }
  return {
    quoteId: row.fxQuoteId,
    source: row.fxSource as FxSource,
    baseAsset: row.fxBaseAsset as FxBaseAsset,
    quoteCurrency: row.fxQuoteCurrency as SalesCurrencyCode,
    rate: { mantissa: row.fxRateMantissa, scale: row.fxRateScale },
    sourceAt: row.fxSourceAt,
    fetchedAt: row.fxFetchedAt,
    quoteState: row.fxQuoteState as 'FRESH' | 'STALE_ALLOWED',
    policyVersion: row.fxPolicyVersion,
    unitRatio: { mantissa: row.fxUnitRatioMantissa, scale: row.fxUnitRatioScale },
    effectiveRate: {
      numerator: row.fxEffectiveRateNumerator,
      denominator: row.fxEffectiveRateDenominator,
    },
  };
}

function toRecord(row: Row): GatewayInvoiceRecord {
  const v2AccountId = row.tonPaysV2AccountId ?? row.digitalAccountId;
  const v2Mode = row.tonPaysV2Mode as (TonPaysV2PaymentMode & { credentialSetAt?: string }) | null;
  return {
    paymentId: row.paymentId as PaymentId,
    // Both constrained by CHECKs built from the contract enums.
    provider: row.provider as PaymentGatewayProvider,
    providerOrderId: row.providerOrderId,
    providerInvoiceId: row.providerInvoiceId,
    hintedInvoiceId: row.hintedInvoiceId,
    creationState: row.creationState as GatewayInvoiceCreationState,
    creationAttempts: row.creationAttempts,
    creationSentAt: row.creationSentAt,
    creationRetryAt: row.creationRetryAt,
    creationErrorCode: row.creationErrorCode,
    createdInvoiceAt: row.createdInvoiceAt,
    buyerChatIdSent: row.buyerChatIdSent,
    callbackUrlSent: row.callbackUrlSent,
    invoiceUrl: row.invoiceUrl,
    webInvoiceUrl: row.webInvoiceUrl,
    // Constrained by a CHECK built from the contract enum.
    paymentLink: row.paymentLink as TonPaysPaymentLink,
    ...(v2AccountId === null || v2Mode === null
      ? {}
      : {
          tonPaysV2: {
            accountId: v2AccountId,
            paymentMode: v2Mode,
            ...(v2Mode.credentialSetAt === undefined
              ? {}
              : { credentialSetAt: v2Mode.credentialSetAt }),
          },
        }),
    ...(row.tonPaysV2OverpaymentAmount === null
      ? {}
      : { tonPaysV2OverpaymentAmount: row.tonPaysV2OverpaymentAmount }),
    ...(row.tonPaysV2CardBankName === null
      ? {}
      : { tonPaysV2CardBankName: row.tonPaysV2CardBankName }),
    ...(row.tonPaysV2Verification === null
      ? {}
      : { tonPaysV2Verification: row.tonPaysV2Verification }),
    ...(row.tonPaysV2RefundUrl === null ? {} : { tonPaysV2RefundUrl: row.tonPaysV2RefundUrl }),
    ...(row.tonPaysV2PaidAmount === null ? {} : { tonPaysV2PaidAmount: row.tonPaysV2PaidAmount }),
    ...(row.tonPaysV2RemainingAmount === null
      ? {}
      : { tonPaysV2RemainingAmount: row.tonPaysV2RemainingAmount }),
    ...(row.tonPaysV2PayerFee === null ? {} : { tonPaysV2PayerFee: row.tonPaysV2PayerFee }),
    ...(row.tonPaysV2MerchantFee === null
      ? {}
      : { tonPaysV2MerchantFee: row.tonPaysV2MerchantFee }),
    providerUnit: row.providerUnit as GatewayProviderUnit,
    sentAmount: row.sentAmount,
    conversionRateMinor: row.conversionRateMinor,
    conversionPolicy: row.conversionPolicy as GatewayConversionPolicy,
    fx: fxSnapshotOf(row),
    botInstanceId: row.botInstanceId,
    providerChargeId: row.providerChargeId,
    providerChargeAt: row.providerChargeAt,
    digitalPolicyVersion: row.digitalPolicyVersion,
    requestAmount: row.requestAmount,
    finalAmount: row.finalAmount,
    creditAmount: row.creditAmount,
    providerStatus: row.providerStatus,
    providerPaid: row.providerPaid,
    lastSuccessfulInquiryAt: row.lastSuccessfulInquiryAt,
    lastInquiryAt: row.lastInquiryAt,
    lastInquiryErrorCode: row.lastInquiryErrorCode,
    rowFailures: row.rowFailures,
    inquiryAttempts: row.inquiryAttempts,
    nextInquiryAt: row.nextInquiryAt,
    postDeadlineInquiries: row.postDeadlineInquiries,
    webhookStatusHint: row.webhookStatusHint,
    lastWebhookAt: row.lastWebhookAt,
    lastWebhookDeliveryId: row.lastWebhookDeliveryId,
    webhookCount: row.webhookCount,
    outcome: row.outcome as GatewayInvoiceOutcome | null,
    outcomeAt: row.outcomeAt,
    lateCompletionObservedAt: row.lateCompletionObservedAt,
    cardNumber: row.cardNumber,
    cardName: row.cardName,
    cardSeq: row.cardSeq,
    cardReceivedAt: row.cardReceivedAt,
    cardChangeShown: row.cardChangeShown,
    cardChangeCooldownUntil: row.cardChangeCooldownUntil,
    cardChangeExhausted: row.cardChangeExhausted,
    reconcileInquiryRequestedAt: row.reconcileInquiryRequestedAt,
    hintedPaymentId: row.hintedPaymentId,
    cryptoPayCurrency: row.cryptoPayCurrency,
    cryptoRequested: row.cryptoRequested,
    cryptoPaid: row.cryptoPaid,
    cryptoReceived: row.cryptoReceived,
    cryptoReceivedCurrency: row.cryptoReceivedCurrency,
    cryptoPayAddress: row.cryptoPayAddress,
    providerUserId: row.providerUserId,
    endpointBaseUrl: row.endpointBaseUrl,
    providerMethod: row.providerMethod,
    tetraPay: row.tetraPayEvidence,
    tetraPayAppliedWallet: row.tetraPayAppliedWallet,
    tetraPayEnvironment: row.tetraPayEnvironment,
    tetraPayBotPaymentUrl: row.tetraPayBotPaymentUrl,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The provider's cooldown as a moment, or null when it said none. */
function cooldownUntil(policy: GatewayCardChangePolicy | null, now: Date): Date | null {
  if (policy === null || policy.cooldownSeconds === null) return null;
  return new Date(now.getTime() + policy.cooldownSeconds * 1000);
}

/**
 * The external gateway's side of each payment attempt (WP11A). Every statement names the
 * tenant; none resolves a provider identifier globally.
 */
@ScopeBound()
export class DrizzleGatewayInvoiceRepository implements GatewayInvoiceRepository {
  constructor(
    private readonly db: Database,
    /** The payments whose provider side this instance runs; see `PaymentLane`. */
    private readonly lane: PaymentLane = 'ORDINARY',
  ) {}

  private mine(tenantId: string) {
    return and(eq(gatewayInvoices.tenantId, tenantId), eq(gatewayInvoices.paymentLane, this.lane));
  }

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  async open(
    scope: TenantContext,
    input: {
      readonly paymentId: PaymentId;
      readonly provider: PaymentGatewayProvider;
      readonly providerOrderId: string;
      readonly providerUnit: GatewayProviderUnit;
      readonly sentAmount: bigint;
      readonly conversionRateMinor: bigint | null;
      readonly conversionPolicy: GatewayConversionPolicy;
      readonly digitalPolicyVersion?: number;
      readonly fx: GatewayInvoiceFxSnapshot | null;
      readonly botInstanceId: string | null;
      readonly providerUserId?: string | null;
      readonly endpointBaseUrl?: string | null;
      readonly paymentLink?: TonPaysPaymentLink;
      readonly tonPaysV2?: TonPaysV2Attempt;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<GatewayInvoiceRecord> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .insert(gatewayInvoices)
      .values({
        paymentId: input.paymentId,
        tenantId,
        paymentLane: this.lane,
        provider: input.provider,
        providerOrderId: input.providerOrderId,
        providerUserId: input.providerUserId ?? null,
        // Round 10 C1: the bridge this attempt is created against, frozen (written once).
        endpointBaseUrl: input.endpointBaseUrl ?? null,
        // The route's TonPays link choice, frozen with the attempt.
        paymentLink: input.paymentLink ?? DEFAULT_TONPAYS_PAYMENT_LINK,
        ...(this.lane === 'DIGITAL'
          ? { digitalAccountId: input.tonPaysV2?.accountId }
          : { tonPaysV2AccountId: input.tonPaysV2?.accountId }),
        tonPaysV2Mode:
          input.tonPaysV2 === undefined
            ? undefined
            : {
                ...input.tonPaysV2.paymentMode,
                credentialSetAt: input.tonPaysV2.credentialSetAt,
              },
        creationState: 'CREATING',
        providerUnit: input.providerUnit,
        sentAmount: input.sentAmount,
        conversionRateMinor: input.conversionRateMinor,
        conversionPolicy: input.conversionPolicy,
        digitalPolicyVersion: input.digitalPolicyVersion ?? null,
        ...(input.fx === null
          ? {}
          : {
              fxQuoteId: input.fx.quoteId,
              fxSource: input.fx.source,
              fxBaseAsset: input.fx.baseAsset,
              fxQuoteCurrency: input.fx.quoteCurrency,
              fxRateMantissa: input.fx.rate.mantissa,
              fxRateScale: input.fx.rate.scale,
              fxSourceAt: input.fx.sourceAt,
              fxFetchedAt: input.fx.fetchedAt,
              fxQuoteState: input.fx.quoteState,
              fxPolicyVersion: input.fx.policyVersion,
              fxUnitRatioMantissa: input.fx.unitRatio.mantissa,
              fxUnitRatioScale: input.fx.unitRatio.scale,
              fxEffectiveRateNumerator: input.fx.effectiveRate.numerator,
              fxEffectiveRateDenominator: input.fx.effectiveRate.denominator,
            }),
        botInstanceId: input.botInstanceId,
        tetraPayEnvironment: input.provider === 'TETRAPAY' ? 'PRODUCTION' : null,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .returning();
    if (row === undefined) throw new Error('gateway invoice insert returned no row');
    return toRecord(row);
  }

  async findByPayment(
    scope: TenantContext,
    paymentId: PaymentId,
    tx?: unknown,
  ): Promise<GatewayInvoiceRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select()
      .from(gatewayInvoices)
      .where(and(this.mine(tenantId), eq(gatewayInvoices.paymentId, paymentId)))
      .limit(1);
    return row === undefined ? null : toRecord(row);
  }

  async recordTetraPayWalletApplication(
    scope: TenantContext,
    paymentId: PaymentId,
    actual: NonNullable<GatewayInvoiceRecord['tetraPayAppliedWallet']>,
    tx: unknown,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({ tetraPayAppliedWallet: actual })
      .where(
        and(
          this.mine(requireTenantId(scope)),
          eq(gatewayInvoices.paymentId, paymentId),
          eq(gatewayInvoices.provider, 'TETRAPAY'),
          isNull(gatewayInvoices.tetraPayAppliedWallet),
        ),
      )
      .returning({ id: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async findByProviderOrderId(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    providerOrderId: string,
    tx?: unknown,
  ): Promise<GatewayInvoiceRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select()
      .from(gatewayInvoices)
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.provider, provider),
          eq(gatewayInvoices.providerOrderId, providerOrderId),
        ),
      )
      .limit(1);
    return row === undefined ? null : toRecord(row);
  }

  async lockByProviderOrderId(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    providerOrderId: string,
    tx: unknown,
  ): Promise<GatewayInvoiceRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select()
      .from(gatewayInvoices)
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.provider, provider),
          eq(gatewayInvoices.providerOrderId, providerOrderId),
        ),
      )
      .limit(1)
      .for('update');
    return row === undefined ? null : toRecord(row);
  }

  async findByChargeId(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    chargeId: string,
    tx?: unknown,
  ): Promise<GatewayInvoiceRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select()
      .from(gatewayInvoices)
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.provider, provider),
          eq(gatewayInvoices.providerChargeId, chargeId),
        ),
      )
      .limit(1);
    return row === undefined ? null : toRecord(row);
  }

  async providerOrderIdTaken(
    provider: PaymentGatewayProvider,
    providerOrderId: string,
    tx: unknown,
  ): Promise<boolean> {
    /*
     * Deliberately across EVERY tenant (CentralPay, `docs/centralpay-gateway-audit.md` §3):
     * tenants sharing one merchant account share its order namespace, and the partial unique
     * index `gateway_invoices_centralpay_order_id_key` is the same rule for a racing writer.
     * Existence only — nothing about the other attempt leaves this method.
     *
     * Through `nexa_gateway_order_id_taken` (0317), not a SELECT: this runs inside the
     * paying tenant's transaction, where row-level security would hide every other
     * tenant's invoice and the answer would quietly become "this tenant only"
     * (ADR-0037). The function answers the one existence question as the owner.
     */
    const result = await this.exec(tx).execute<{ taken: boolean }>(
      sql`SELECT nexa_gateway_order_id_taken(${provider}, ${providerOrderId}) AS taken`,
    );
    return result.rows[0]?.taken === true;
  }

  async customerNumberFor(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    customerId: string,
    draw: () => string,
    now: Date,
    tx: unknown,
  ): Promise<string | null> {
    const tenantId = requireTenantId(scope);
    const executor = this.exec(tx);
    const find = async (): Promise<string | null> => {
      const [row] = await executor
        .select({ number: gatewayCustomerNumbers.number })
        .from(gatewayCustomerNumbers)
        .where(
          and(
            eq(gatewayCustomerNumbers.tenantId, tenantId),
            eq(gatewayCustomerNumbers.provider, provider),
            eq(gatewayCustomerNumbers.customerId, customerId),
          ),
        )
        .limit(1);
      return row === undefined ? null : row.number.toString();
    };
    const existing = await find();
    if (existing !== null) return existing;
    /*
     * A fresh number, bounded retries: `ON CONFLICT DO NOTHING` covers BOTH keys — this
     * customer already numbered by a racing attempt (read back below), or the drawn number
     * already another customer's (draw again). A conflict never aborts the transaction.
     */
    for (let attempt = 0; attempt < CUSTOMER_NUMBER_DRAWS; attempt += 1) {
      await executor
        .insert(gatewayCustomerNumbers)
        .values({ tenantId, provider, customerId, number: BigInt(draw()), createdAt: now })
        .onConflictDoNothing();
      const found = await find();
      if (found !== null) return found;
    }
    return null;
  }

  async bindProviderReference(
    scope: TenantContext,
    paymentId: PaymentId,
    provider: PaymentGatewayProvider,
    reference: string,
    now: Date,
    tx: unknown,
  ): Promise<'BOUND' | 'TAKEN' | 'DIFFERENT'> {
    const tenantId = requireTenantId(scope);
    const holder = await this.findByChargeId(scope, provider, reference, tx);
    if (holder !== null) return holder.paymentId === paymentId ? 'BOUND' : 'TAKEN';
    // Write-once: only an attempt with no charge id takes one (the snapshot guard agrees).
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({ providerChargeId: reference, updatedAt: now })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          eq(gatewayInvoices.provider, provider),
          isNull(gatewayInvoices.providerChargeId),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0 ? 'BOUND' : 'DIFFERENT';
  }

  async recordCharge(
    scope: TenantContext,
    paymentId: PaymentId,
    charge: {
      readonly chargeId: string;
      readonly status: string;
      readonly dueAt: Date;
      readonly providerChargeAt?: Date;
    },
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        providerChargeId: charge.chargeId,
        providerChargeAt: charge.providerChargeAt ?? null,
        providerPaid: true,
        providerStatus: charge.status,
        // Due now: the settlement is attempted at once by the caller, and this row is what
        // the worker settles from if that attempt does not finish.
        nextInquiryAt: charge.dueAt,
        updatedAt: now,
      })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          isNull(gatewayInvoices.providerChargeId),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async markChargeRefunded(
    scope: TenantContext,
    paymentId: PaymentId,
    chargeId: string,
    now: Date,
    tx: unknown,
  ): Promise<{
    readonly marked: boolean;
    readonly before: {
      readonly providerStatus: string | null;
      readonly providerPaid: boolean | null;
      readonly outcome: string | null;
    } | null;
  }> {
    const tenantId = requireTenantId(scope);
    /*
     * This charge's row — or the attempt's row with NO charge recorded yet (Codex on #360): the
     * refund then records the charge itself, refunded, and the write-once charge id makes the
     * later `successful_payment` of the same charge a duplicate of a refunded charge.
     */
    const identity = and(
      this.mine(tenantId),
      eq(gatewayInvoices.paymentId, paymentId),
      or(eq(gatewayInvoices.providerChargeId, chargeId), isNull(gatewayInvoices.providerChargeId)),
    );
    // The row as it stood, locked: the evidence the audit row keeps.
    const [current] = await this.exec(tx)
      .select({
        providerStatus: gatewayInvoices.providerStatus,
        providerPaid: gatewayInvoices.providerPaid,
        outcome: gatewayInvoices.outcome,
      })
      .from(gatewayInvoices)
      .where(identity)
      .for('update');
    if (current === undefined) return { marked: false, before: null };
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        providerChargeId: chargeId,
        providerStatus: STARS_REFUNDED_STATUS,
        providerPaid: false,
        updatedAt: now,
      })
      .where(
        and(
          identity,
          or(
            isNull(gatewayInvoices.providerStatus),
            sql`${gatewayInvoices.providerStatus} <> ${STARS_REFUNDED_STATUS}`,
          ),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return {
      marked: rows.length > 0,
      before: {
        providerStatus: current.providerStatus,
        providerPaid: current.providerPaid,
        outcome: current.outcome,
      },
    };
  }

  async claimCreating(
    scope: TenantContext,
    now: Date,
    leaseMs: number,
    limit: number,
    tx?: unknown,
    excludeProvider?: PaymentGatewayProvider,
  ): Promise<readonly ClaimedGatewayInvoice[]> {
    const tenantId = requireTenantId(scope);
    const leaseUntil = new Date(now.getTime() + leaseMs);
    const claimable = and(
      this.mine(tenantId),
      // Only providers this binary has a descriptor for (Codex review of #141): after a
      // rollback, a newer provider's row must not stall the whole lane on every pass.
      inArray(gatewayInvoices.provider, [...PAYMENT_GATEWAY_PROVIDERS]),
      excludeProvider === undefined ? undefined : ne(gatewayInvoices.provider, excludeProvider),
      eq(gatewayInvoices.creationState, 'CREATING'),
      or(
        isNull(gatewayInvoices.creationClaimedUntil),
        lte(gatewayInvoices.creationClaimedUntil, now),
      ),
      or(isNull(gatewayInvoices.creationRetryAt), lte(gatewayInvoices.creationRetryAt, now)),
    );
    const due = this.exec(tx)
      .select({ paymentId: gatewayInvoices.paymentId })
      .from(gatewayInvoices)
      .where(claimable)
      .orderBy(asc(gatewayInvoices.createdAt), asc(gatewayInvoices.paymentId))
      .limit(limit)
      .for('update', { skipLocked: true });
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        creationClaimedUntil: leaseUntil,
        // A pre-upgrade worker could have left a lost send queued without a
        // stamp. Reconcile it by READ before considering another send.
        creationErrorCode: sql`CASE WHEN ${gatewayInvoices.provider}='TONPAYS_V2'
          AND ${gatewayInvoices.creationSentAt} IS NULL AND ${gatewayInvoices.creationAttempts}>0
          AND ${lostV2CreateAudit(gatewayInvoices.tenantId, gatewayInvoices.paymentId, gatewayInvoices.providerOrderId)}
          THEN ${TONPAYS_V2_RETRY_PENDING} ELSE ${gatewayInvoices.creationErrorCode} END`,
        updatedAt: now,
      })
      .where(and(claimable, sql`${gatewayInvoices.paymentId} IN ${due}`))
      .returning();
    return this.withPayments(scope, rows, tx);
  }

  // The token is the original lease before dispatch and the extended hold
  // afterwards. Merely seeing CREATING cannot distinguish successive workers.
  private creatingUnder(claimedUntil: Date) {
    return and(
      eq(gatewayInvoices.creationState, 'CREATING'),
      eq(gatewayInvoices.creationClaimedUntil, claimedUntil),
    );
  }

  async lockCreationForCancel(
    scope: TenantContext,
    paymentId: PaymentId,
    claimedUntil: Date,
    tx: unknown,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .select({ paymentId: gatewayInvoices.paymentId })
      .from(gatewayInvoices)
      .where(
        and(
          this.mine(requireTenantId(scope)),
          eq(gatewayInvoices.paymentId, paymentId),
          this.creatingUnder(claimedUntil),
        ),
      )
      .for('update');
    return rows.length > 0;
  }

  async markCreationSent(
    scope: TenantContext,
    paymentId: PaymentId,
    now: Date,
    fence: { readonly claimedUntil: Date; readonly holdUntil: Date },
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        // Consume the same-order retry permission with the lease. A crash
        // after this write leaves a stamp and no permission to send again.
        creationSentAt: sql`COALESCE(${gatewayInvoices.creationSentAt}, ${now.toISOString()}::timestamptz)`,
        creationErrorCode: sql`CASE WHEN ${gatewayInvoices.provider}='TONPAYS_V2'
          AND ${gatewayInvoices.creationErrorCode}=${TONPAYS_V2_RETRY_PENDING}
          THEN NULL ELSE ${gatewayInvoices.creationErrorCode} END`,
        creationAttempts: sql`${gatewayInvoices.creationAttempts} + 1`,
        creationClaimedUntil: fence.holdUntil,
        updatedAt: now,
      })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          this.creatingUnder(fence.claimedUntil),
          or(
            isNull(gatewayInvoices.creationSentAt),
            and(
              eq(gatewayInvoices.provider, 'TONPAYS_V2'),
              eq(gatewayInvoices.creationErrorCode, TONPAYS_V2_RETRY_PENDING),
              isNull(gatewayInvoices.providerInvoiceId),
              isNull(gatewayInvoices.hintedInvoiceId),
              isNull(gatewayInvoices.outcome),
            ),
          ),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async recordCreated(
    scope: TenantContext,
    paymentId: PaymentId,
    created: {
      readonly invoiceId: string;
      readonly invoiceUrl: string | null;
      readonly webInvoiceUrl: string | null;
      readonly status: string | null;
      readonly requestAmount: bigint | null;
      readonly finalAmount: bigint | null;
      readonly tetraPay?: TetraPayEvidence | null;
      readonly tonPaysV2?: TonPaysV2InvoiceObservation;
      /** A POST must still own its extended claim. Recovery is an independently fenced GET. */
      readonly source: { readonly holdUntil: Date } | 'V2_INQUIRY';
      readonly botPaymentUrl?: string | null;
      readonly buyerChatIdSent: boolean;
      readonly callbackUrlSent: boolean;
      readonly note?: string | null;
      readonly firstInquiryAt: Date | null;
      readonly card?: {
        readonly instructions: GatewayCardInstructions;
        readonly policy: GatewayCardChangePolicy | null;
      } | null;
    },
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const card = created.card ?? null;
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        ...(card === null
          ? {}
          : {
              cardNumber: card.instructions.cardNumber,
              cardName: card.instructions.cardName,
              tonPaysV2CardBankName: card.instructions.bankName,
              cardSeq: 1,
              cardReceivedAt: now,
              cardChangeShown: card.policy?.showChangeCard ?? null,
              cardChangeCooldownUntil: cooldownUntil(card.policy, now),
              cardChangeExhausted: card.policy?.exhausted ?? null,
            }),
        creationState: 'CREATED',
        providerInvoiceId: created.invoiceId,
        createdInvoiceAt: now,
        invoiceUrl: created.invoiceUrl,
        webInvoiceUrl: created.webInvoiceUrl,
        // The create's status is metadata; only an inquiry's is ever acted on.
        requestAmount: created.requestAmount,
        finalAmount: created.finalAmount,
        ...tonPaysV2Figures(created.tonPaysV2),
        tetraPayEvidence: created.tetraPay,
        tetraPayBotPaymentUrl: created.botPaymentUrl,
        buyerChatIdSent: created.buyerChatIdSent,
        callbackUrlSent: created.callbackUrlSent,
        creationClaimedUntil: null,
        creationErrorCode: created.note ?? null,
        // Null keeps the row's schedule: a Stars charge recorded before this commits is due.
        nextInquiryAt: created.firstInquiryAt ?? sql`${gatewayInvoices.nextInquiryAt}`,
        updatedAt: now,
      })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          created.source === 'V2_INQUIRY'
            ? and(
                eq(gatewayInvoices.provider, 'TONPAYS_V2'),
                eq(gatewayInvoices.creationState, 'CREATE_UNKNOWN'),
              )
            : this.creatingUnder(created.source.holdUntil),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    if (rows.length > 0 && card !== null) {
      // The first card a customer is shown is kept for ever beside every later one.
      await this.exec(tx).insert(gatewayInvoiceCards).values({
        tenantId,
        paymentId,
        seq: 1,
        cardNumber: card.instructions.cardNumber,
        cardName: card.instructions.cardName,
        source: 'CREATE',
        receivedAt: now,
      });
    }
    return rows.length > 0;
  }

  async applyCard(
    scope: TenantContext,
    paymentId: PaymentId,
    card: GatewayCardInstructions,
    source: GatewayCardSource,
    policy: GatewayCardChangePolicy | null,
    now: Date,
    tx: unknown,
    finalAmount: bigint | null = null,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    // The invoice row's lock first: two writers of one attempt's cards are serialised here.
    const [locked] = await this.exec(tx)
      .select({ paymentId: gatewayInvoices.paymentId })
      .from(gatewayInvoices)
      .where(and(this.mine(tenantId), eq(gatewayInvoices.paymentId, paymentId)))
      .for('update');
    if (locked === undefined) throw new Error('applyCard: no gateway invoice for this payment');
    const [last] = await this.exec(tx)
      .select({ seq: sql<number>`COALESCE(MAX(${gatewayInvoiceCards.seq}), 0)::int` })
      .from(gatewayInvoiceCards)
      .where(
        and(
          eq(gatewayInvoiceCards.tenantId, tenantId),
          eq(gatewayInvoiceCards.paymentId, paymentId),
        ),
      );
    const seq = (last?.seq ?? 0) + 1;
    await this.exec(tx).insert(gatewayInvoiceCards).values({
      tenantId,
      paymentId,
      seq,
      cardNumber: card.cardNumber,
      cardName: card.cardName,
      source,
      receivedAt: now,
    });
    await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        cardNumber: card.cardNumber,
        cardName: card.cardName,
        tonPaysV2CardBankName: card.bankName,
        // An invoice created without a card is payable from the moment it has one.
        creationErrorCode: null,
        cardSeq: seq,
        cardReceivedAt: now,
        // The provider is authoritative: what it said now replaces what it said before.
        cardChangeShown: policy?.showChangeCard ?? null,
        cardChangeCooldownUntil: cooldownUntil(policy, now),
        cardChangeExhausted: policy?.exhausted ?? null,
        // R6 item 2: the new exact amount, when the change answer carried one.
        ...(finalAmount === null ? {} : { finalAmount }),
        updatedAt: now,
      })
      .where(and(this.mine(tenantId), eq(gatewayInvoices.paymentId, paymentId)));
    return seq;
  }

  async restoreTonPaysV2Card(
    scope: TenantContext,
    paymentId: PaymentId,
    card: GatewayCardInstructions,
    previous: GatewayCardRecord,
    policy: GatewayCardChangePolicy | null,
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const [restored] = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        cardNumber: card.cardNumber,
        cardName: card.cardName,
        tonPaysV2CardBankName: card.bankName,
        cardSeq: previous.seq,
        cardReceivedAt: previous.receivedAt,
        cardChangeShown: policy?.showChangeCard ?? null,
        cardChangeCooldownUntil: sql`GREATEST(${gatewayInvoices.cardChangeCooldownUntil}, ${cooldownUntil(policy, now)?.toISOString() ?? null}::timestamptz)`,
        cardChangeExhausted: policy?.exhausted ?? null,
        updatedAt: now,
      })
      .where(
        and(
          this.mine(requireTenantId(scope)),
          eq(gatewayInvoices.paymentId, paymentId),
          eq(gatewayInvoices.provider, 'TONPAYS_V2'),
          isNull(gatewayInvoices.cardSeq),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return restored !== undefined;
  }

  async refreshTonPaysV2CardPolicy(
    scope: TenantContext,
    invoice: GatewayInvoiceRecord,
    policy: GatewayCardChangePolicy | null,
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    if (invoice.cardSeq === null || invoice.cardNumber === null) return false;
    const shown = policy?.showChangeCard ?? null;
    const exhausted = policy?.exhausted ?? null;
    const until = cooldownUntil(policy, now);
    // Keep an outstanding provider hold (including a 429) even if an earlier read
    // arrives late. An absent permission is never carried over as permission.
    const extend =
      until !== null &&
      until > now &&
      (invoice.cardChangeCooldownUntil === null || until > invoice.cardChangeCooldownUntil);
    if (!extend && invoice.cardChangeShown === shown && invoice.cardChangeExhausted === exhausted)
      return false;
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        cardChangeShown: shown,
        cardChangeExhausted: exhausted,
        ...(extend
          ? {
              cardChangeCooldownUntil: sql`GREATEST(${gatewayInvoices.cardChangeCooldownUntil}, ${until.toISOString()}::timestamptz)`,
            }
          : {}),
        updatedAt: now,
      })
      .where(
        and(
          this.mine(requireTenantId(scope)),
          eq(gatewayInvoices.paymentId, invoice.paymentId),
          eq(gatewayInvoices.provider, 'TONPAYS_V2'),
          eq(gatewayInvoices.cardSeq, invoice.cardSeq),
          eq(gatewayInvoices.cardNumber, invoice.cardNumber),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length !== 0;
  }

  async holdTonPaysV2CardChangeUntil(
    scope: TenantContext,
    paymentId: PaymentId,
    until: Date,
    now: Date,
    tx: unknown,
  ): Promise<void> {
    await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        cardChangeCooldownUntil: sql`GREATEST(${gatewayInvoices.cardChangeCooldownUntil}, ${until.toISOString()}::timestamptz)`,
        updatedAt: now,
      })
      .where(
        and(
          this.mine(requireTenantId(scope)),
          eq(gatewayInvoices.paymentId, paymentId),
          eq(gatewayInvoices.provider, 'TONPAYS_V2'),
        ),
      );
  }

  async hideCard(
    scope: TenantContext,
    paymentId: PaymentId,
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        cardNumber: null,
        cardName: null,
        cardSeq: null,
        cardReceivedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          isNotNull(gatewayInvoices.cardSeq),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async cardsFor(
    scope: TenantContext,
    paymentId: PaymentId,
    tx?: unknown,
  ): Promise<readonly GatewayCardRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(gatewayInvoiceCards)
      .where(
        and(
          eq(gatewayInvoiceCards.tenantId, tenantId),
          eq(gatewayInvoiceCards.paymentId, paymentId),
        ),
      )
      .orderBy(asc(gatewayInvoiceCards.seq));
    return rows.map((row) => ({
      seq: row.seq,
      cardNumber: row.cardNumber,
      cardName: row.cardName,
      source: row.source as GatewayCardSource,
      receivedAt: row.receivedAt,
    }));
  }

  async requestReconcileInquiry(
    scope: TenantContext,
    paymentId: PaymentId,
    at: Date,
    spacingMs: number,
    tx: unknown,
    deferIfRecent = false,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const spaced = new Date(at.getTime() - spacingMs);
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        reconcileInquiryRequestedAt: at,
        nextInquiryAt: sql`GREATEST(${at}::timestamptz, ${gatewayInvoices.inquiryNotBefore},
          ${gatewayInvoices.lastInquiryAt} + ${spacingMs} * interval '1 millisecond')`,
        updatedAt: at,
      })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          or(
            isNotNull(gatewayInvoices.providerInvoiceId),
            isNotNull(gatewayInvoices.hintedInvoiceId),
            /*
             * Round 10 C1: a route whose provider can be asked by Nexa's own order id (the
             * custom gateway) can be asked about a lost create, whose reference is unknown.
             */
            and(
              eq(gatewayInvoices.creationState, 'CREATE_UNKNOWN'),
              or(ne(gatewayInvoices.provider, 'TONPAYS_V2'), isNull(gatewayInvoices.outcome)),
              inArray(gatewayInvoices.provider, [...ORDER_ID_INQUIRY_PROVIDERS]),
            ),
          ),
          // Spaced: one operator request a minute, whatever the button does.
          deferIfRecent
            ? undefined
            : or(isNull(gatewayInvoices.lastInquiryAt), lte(gatewayInvoices.lastInquiryAt, spaced)),
          or(
            isNull(gatewayInvoices.reconcileInquiryRequestedAt),
            lte(gatewayInvoices.reconcileInquiryRequestedAt, spaced),
          ),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async recordCreationEnded(
    scope: TenantContext,
    paymentId: PaymentId,
    claimedUntil: Date,
    to: 'CREATE_FAILED' | 'CREATE_UNKNOWN',
    errorCode: string,
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        creationState: to,
        creationErrorCode: errorCode,
        creationClaimedUntil: null,
        /*
         * Nothing more to ask about an invoice whose create ended — unless the provider
         * already PUSHED a payment for it (Stars: the invoice reached the customer although
         * its create's answer was lost). That row stays due, so the recorded charge settles.
         */
        nextInquiryAt: sql`CASE
          WHEN ${gatewayInvoices.provider} = 'TONPAYS_V2' AND ${to} = 'CREATE_UNKNOWN'
            THEN CASE WHEN ${gatewayInvoices.nextInquiryAt} IS NULL
                   THEN ${now}::timestamptz ELSE LEAST(${gatewayInvoices.nextInquiryAt}, ${now}::timestamptz) END
          WHEN ${gatewayInvoices.providerChargeId} IS NOT NULL THEN ${gatewayInvoices.nextInquiryAt}
          ELSE NULL END`,
        updatedAt: now,
      })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          this.creatingUnder(claimedUntil),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async deferCreation(
    scope: TenantContext,
    paymentId: PaymentId,
    claimedUntil: Date,
    errorCode: string,
    retryAt: Date,
    now: Date,
    tx?: unknown,
    options?: { readonly notSent?: boolean },
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        // A deferral clears only this send. A prior unanswered V2 send
        // remains possible even when this particular retry was throttled.
        ...(errorCode === TONPAYS_V2_RETRY_PENDING ? {} : { creationSentAt: null }),
        // Round 11 A8: a send that never left gives back the attempt its stamp counted.
        ...(options?.notSent === true
          ? { creationAttempts: sql`GREATEST(${gatewayInvoices.creationAttempts} - 1, 0)` }
          : {}),
        creationClaimedUntil: null,
        creationRetryAt: retryAt,
        creationErrorCode: errorCode,
        updatedAt: now,
      })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          this.creatingUnder(claimedUntil),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async retryMissingTonPaysV2Create(
    scope: TenantContext,
    paymentId: PaymentId,
    leaseUntil: Date,
    retryAt: Date,
    at: Date,
    maxAttempts: number,
    tx: unknown,
  ): Promise<boolean> {
    const table = gatewayInvoices;
    const rows = await this.exec(tx)
      .update(table)
      .set({
        creationState: 'CREATING',
        creationErrorCode: TONPAYS_V2_RETRY_PENDING,
        creationRetryAt: retryAt,
        nextInquiryAt: null,
        inquiryClaimedUntil: null,
        updatedAt: at,
      })
      .where(
        and(
          eq(table.tenantId, requireTenantId(scope)),
          eq(table.paymentId, paymentId),
          eq(table.provider, 'TONPAYS_V2'),
          eq(table.creationState, 'CREATE_UNKNOWN'),
          eq(table.inquiryClaimedUntil, leaseUntil),
          isNull(table.outcome),
          isNotNull(table.creationSentAt),
          isNull(table.providerInvoiceId),
          isNull(table.hintedInvoiceId),
          sql`${table.creationErrorCode} IS DISTINCT FROM 'order_id_already_used'`,
          sql`${table.creationAttempts} < ${maxAttempts}`,
        ),
      )
      .returning({ id: table.paymentId });
    return rows.length !== 0;
  }

  /** What makes a row's inquiry claimable now: due, unleased, and something to ask about. */
  private inquiryClaimable(tenantId: string, now: Date) {
    return and(
      this.mine(tenantId),
      inArray(gatewayInvoices.provider, [...PAYMENT_GATEWAY_PROVIDERS]),
      isNotNull(gatewayInvoices.nextInquiryAt),
      lte(gatewayInvoices.nextInquiryAt, now),
      // The provider's backoff (`Retry-After`) holds the row whatever scheduled it.
      or(isNull(gatewayInvoices.inquiryNotBefore), lte(gatewayInvoices.inquiryNotBefore, now)),
      or(
        isNull(gatewayInvoices.inquiryClaimedUntil),
        lte(gatewayInvoices.inquiryClaimedUntil, now),
      ),
      // Something to ask about: a created invoice, or one a webhook named for a lost create
      // — or a payment the provider pushed and Nexa recorded (Stars), settled from the row.
      or(
        isNotNull(gatewayInvoices.providerInvoiceId),
        isNotNull(gatewayInvoices.hintedInvoiceId),
        isNotNull(gatewayInvoices.providerChargeId),
        /*
         * Round 10 C1: a lost create of a route asked by Nexa's own order id (the custom
         * gateway) — due only when a verified callback or an operator brought it forward, since
         * a create that ended clears `next_inquiry_at`. Read, never re-sent.
         */
        and(
          eq(gatewayInvoices.creationState, 'CREATE_UNKNOWN'),
          inArray(gatewayInvoices.provider, [...ORDER_ID_INQUIRY_PROVIDERS]),
        ),
      ),
    );
  }

  async claimInquiries(
    scope: TenantContext,
    now: Date,
    leaseMs: number,
    limit: number,
    tx?: unknown,
    excludeProvider?: PaymentGatewayProvider,
  ): Promise<readonly ClaimedGatewayInvoice[]> {
    const tenantId = requireTenantId(scope);
    const leaseUntil = new Date(now.getTime() + leaseMs);
    const claimable = and(
      this.inquiryClaimable(tenantId, now),
      excludeProvider === undefined ? undefined : ne(gatewayInvoices.provider, excludeProvider),
    );
    const due = this.exec(tx)
      .select({ paymentId: gatewayInvoices.paymentId })
      .from(gatewayInvoices)
      .where(claimable)
      .orderBy(asc(gatewayInvoices.nextInquiryAt), asc(gatewayInvoices.paymentId))
      .limit(limit)
      .for('update', { skipLocked: true });
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({ inquiryClaimedUntil: leaseUntil, updatedAt: now })
      .where(and(claimable, sql`${gatewayInvoices.paymentId} IN ${due}`))
      .returning();
    return this.withPayments(scope, rows, tx);
  }

  async findHintCandidates(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx?: unknown,
  ): Promise<readonly ClaimedGatewayInvoice[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(gatewayInvoices)
      .where(this.inquiryClaimable(tenantId, now))
      .orderBy(
        // The hints a column records outright: an operator's recheck, a webhook since the
        // last inquiry (or before the first). Whatever their due time.
        desc(sql`(${gatewayInvoices.reconcileInquiryRequestedAt} IS NOT NULL
          OR (${gatewayInvoices.lastWebhookAt} IS NOT NULL
              AND (${gatewayInvoices.lastInquiryAt} IS NULL
                   OR ${gatewayInvoices.lastWebhookAt} > ${gatewayInvoices.lastInquiryAt})))`),
        // Then the most recently due: every other hint brings `next_inquiry_at` FORWARD to
        // about when it arrived, so it is the newest due time, never the oldest.
        desc(gatewayInvoices.nextInquiryAt),
        asc(gatewayInvoices.paymentId),
      )
      .limit(limit);
    return this.withPayments(scope, rows, tx);
  }

  async claimInquiriesOf(
    scope: TenantContext,
    now: Date,
    leaseMs: number,
    paymentIds: readonly PaymentId[],
    tx?: unknown,
  ): Promise<readonly ClaimedGatewayInvoice[]> {
    if (paymentIds.length === 0) return [];
    const tenantId = requireTenantId(scope);
    const leaseUntil = new Date(now.getTime() + leaseMs);
    const claimable = and(
      this.inquiryClaimable(tenantId, now),
      inArray(gatewayInvoices.paymentId, [...paymentIds]),
    );
    // The same lock discipline as `claimInquiries`: a row another replica holds is skipped.
    const due = this.exec(tx)
      .select({ paymentId: gatewayInvoices.paymentId })
      .from(gatewayInvoices)
      .where(claimable)
      .for('update', { skipLocked: true });
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({ inquiryClaimedUntil: leaseUntil, updatedAt: now })
      .where(and(claimable, sql`${gatewayInvoices.paymentId} IN ${due}`))
      .returning();
    return this.withPayments(scope, rows, tx);
  }

  async releaseClaims(
    scope: TenantContext,
    lane: 'CREATION' | 'INQUIRY',
    paymentIds: readonly PaymentId[],
    leaseUntil: Date,
    now: Date,
    tx?: unknown,
  ): Promise<number> {
    if (paymentIds.length === 0) return 0;
    const tenantId = requireTenantId(scope);
    const column =
      lane === 'CREATION'
        ? gatewayInvoices.creationClaimedUntil
        : gatewayInvoices.inquiryClaimedUntil;
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set(
        lane === 'CREATION'
          ? { creationClaimedUntil: null, updatedAt: now }
          : { inquiryClaimedUntil: null, updatedAt: now },
      )
      .where(
        and(
          this.mine(tenantId),
          inArray(gatewayInvoices.paymentId, [...paymentIds]),
          eq(column, leaseUntil),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length;
  }

  async backOffClaim(
    scope: TenantContext,
    lane: 'CREATION' | 'INQUIRY',
    paymentId: PaymentId,
    leaseUntil: Date,
    claimedAt: Date,
    retryAt: Date,
    now: Date,
    tx?: unknown,
  ): Promise<number | null> {
    const tenantId = requireTenantId(scope);
    // FIX10 (audit P1-b on #268): counted in the same conditional write, so only the
    // replica holding this claim's lease counts this failure.
    const counted = sql`${gatewayInvoices.rowFailures} + 1`;
    const rows =
      lane === 'CREATION'
        ? await this.exec(tx)
            .update(gatewayInvoices)
            // `creation_sent_at` is deliberately untouched: a stamped send is still UNKNOWN.
            .set({
              creationClaimedUntil: null,
              creationRetryAt: retryAt,
              rowFailures: counted,
              updatedAt: now,
            })
            .where(
              and(
                this.mine(tenantId),
                eq(gatewayInvoices.paymentId, paymentId),
                eq(gatewayInvoices.creationState, 'CREATING'),
                eq(gatewayInvoices.creationClaimedUntil, leaseUntil),
              ),
            )
            .returning({ rowFailures: gatewayInvoices.rowFailures })
        : await this.exec(tx)
            .update(gatewayInvoices)
            .set({
              inquiryClaimedUntil: null,
              /*
               * Codex #268 B: pushed back only while nobody has written the row since the
               * claim stamped it. A hint that landed in between asked for an inquiry no later
               * than now; it keeps the earlier time. (`updated_at` here is the row's value
               * BEFORE this statement.)
               */
              nextInquiryAt: sql`CASE WHEN ${gatewayInvoices.updatedAt} = ${claimedAt}::timestamptz
                THEN ${retryAt}::timestamptz
                ELSE LEAST(${gatewayInvoices.nextInquiryAt}, ${retryAt}::timestamptz) END`,
              rowFailures: counted,
              updatedAt: now,
            })
            .where(
              and(
                this.mine(tenantId),
                eq(gatewayInvoices.paymentId, paymentId),
                eq(gatewayInvoices.inquiryClaimedUntil, leaseUntil),
                // Still scheduled and undecided: an unscheduled row is never re-scheduled here.
                isNotNull(gatewayInvoices.nextInquiryAt),
                isNull(gatewayInvoices.outcome),
              ),
            )
            .returning({ rowFailures: gatewayInvoices.rowFailures });
    return rows[0]?.rowFailures ?? null;
  }

  async clearRowFailures(
    scope: TenantContext,
    paymentId: PaymentId,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({ rowFailures: 0 })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          gt(gatewayInvoices.rowFailures, 0),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async holdsInquiryClaim(
    scope: TenantContext,
    paymentId: PaymentId,
    leaseUntil: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ paymentId: gatewayInvoices.paymentId })
      .from(gatewayInvoices)
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          eq(gatewayInvoices.inquiryClaimedUntil, leaseUntil),
        ),
      )
      .for('update');
    return rows.length > 0;
  }

  // The tenant's append-only audit history survives retention and tenant
  // archive restores (ADR 0007). Only the presence of a receipt is retained.
  async hasTonPaysV2ReceiptEvidence(scope: TenantContext, paymentId: PaymentId, tx: unknown) {
    const [row] = await this.exec(tx)
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, requireTenantId(scope)),
          eq(auditLogs.entityType, 'Payment'),
          eq(auditLogs.entityId, paymentId),
          eq(auditLogs.action, TONPAYS_V2_RECEIPT_SEEN),
          eq(auditLogs.result, 'SUCCESS'),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async recordInquiry(
    scope: TenantContext,
    paymentId: PaymentId,
    result: {
      readonly status: string | null;
      readonly paid: boolean | null;
      readonly requestAmount: bigint | null;
      readonly finalAmount: bigint | null;
      readonly tetraPay?: TetraPayEvidence | null;
      readonly tonPaysV2?: TonPaysV2InvoiceObservation;
      readonly errorCode: string | null;
      readonly tetraPayReadStartedAt?: Date;
      readonly tonPaysV2RefundPageOnly?: { readonly url: string | null | undefined };
      readonly tonPaysV2WebhookCountAtClaim?: number;
      readonly adoptInvoiceId: string | null;
      readonly nextInquiryAt: Date | null;
      readonly postDeadline: boolean;
      readonly hintedPaymentId?: string | null;
      readonly crypto?: GatewayCryptoFigures | null;
      readonly method?: string | null;
      readonly notBefore?: Date | null;
      readonly rateLimited?: boolean;
      /** A V2 expiry probe consumes its slot and any manual request even on a 429. */
      readonly expiryProbe?: boolean;
      readonly claimedUntil?: Date;
    },
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const pendingDecisionRead =
      result.tetraPayReadStartedAt === undefined
        ? null
        : sql`${gatewayInvoices.reconcileInquiryRequestedAt} > ${result.tetraPayReadStartedAt}::timestamptz`;
    const pendingTonPaysV2Callback =
      result.tonPaysV2WebhookCountAtClaim === undefined
        ? null
        : sql`${gatewayInvoices.webhookCount} > ${result.tonPaysV2WebhookCountAtClaim}`;
    const nextInquiryAt =
      pendingTonPaysV2Callback !== null
        ? sql`CASE WHEN ${pendingTonPaysV2Callback} THEN GREATEST(
            LEAST(${gatewayInvoices.nextInquiryAt}, ${result.nextInquiryAt}::timestamptz),
            ${result.notBefore ?? null}::timestamptz
          ) ELSE ${result.nextInquiryAt}::timestamptz END`
        : pendingDecisionRead === null
          ? result.nextInquiryAt
          : sql`CASE WHEN ${pendingDecisionRead} THEN GREATEST(
            LEAST(${gatewayInvoices.reconcileInquiryRequestedAt}, ${result.nextInquiryAt}::timestamptz),
            ${result.notBefore ?? null}::timestamptz
          ) ELSE ${result.nextInquiryAt}::timestamptz END`;

    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        // An error leaves the last OBSERVED status standing: a failed call says nothing new.
        ...(result.status === null
          ? {}
          : {
              providerStatus: result.status,
              providerPaid: result.paid,
              requestAmount: result.requestAmount,
              finalAmount: result.finalAmount,
            }),
        ...(result.adoptInvoiceId === null ? {} : { providerInvoiceId: result.adoptInvoiceId }),
        ...(result.tonPaysV2RefundPageOnly === undefined
          ? {}
          : {
              lastSuccessfulInquiryAt: now,
              ...(result.tonPaysV2RefundPageOnly.url === undefined
                ? {}
                : { tonPaysV2RefundUrl: result.tonPaysV2RefundPageOnly.url }),
            }),
        ...tonPaysV2Figures(result.tonPaysV2),
        // The payment an identity-checked answer described is the one the next read follows.
        ...(result.hintedPaymentId === undefined || result.hintedPaymentId === null
          ? {}
          : { hintedPaymentId: result.hintedPaymentId }),
        // R5C-2 C4: the coin side of the record the answer described. A part the record did
        // not carry leaves what an earlier answer recorded standing.
        ...(result.crypto === undefined || result.crypto === null
          ? {}
          : {
              ...(result.crypto.payCurrency === null
                ? {}
                : { cryptoPayCurrency: result.crypto.payCurrency }),
              ...(result.crypto.requested === null
                ? {}
                : { cryptoRequested: result.crypto.requested }),
              ...(result.crypto.paid === null ? {} : { cryptoPaid: result.crypto.paid }),
              ...(result.crypto.received === null
                ? {}
                : { cryptoReceived: result.crypto.received }),
              ...(result.crypto.receivedCurrency === null
                ? {}
                : { cryptoReceivedCurrency: result.crypto.receivedCurrency }),
              ...(result.crypto.payAddress === null
                ? {}
                : { cryptoPayAddress: result.crypto.payAddress }),
            }),
        // TetraPay's `method`: a verify that carries none leaves what an earlier one said.
        ...(result.method === undefined || result.method === null
          ? {}
          : { providerMethod: result.method }),
        ...(result.tetraPay == null
          ? {}
          : {
              tetraPayEvidence: result.tetraPay,
            }),
        // Any valid read sent after a confirmed rejection can describe the next transfer.
        // A read already in flight might still describe the rejected one.
        ...(result.tetraPay != null && pendingDecisionRead !== null
          ? {
              // A read already in flight at timeout cannot authorize a replay. Preserve
              // the original decision and permit it only for the same underpayment.
              tetraPayPartialRequest: sql`CASE
                WHEN (coalesce(${gatewayInvoices.tetraPayPartialRequest}->>'responseCode', 'UNKNOWN') = 'UNKNOWN'
                    OR ${gatewayInvoices.tetraPayPartialRequest}->>'responseCode' ~ '^http[.](timeout|network([.][A-Z0-9_]+)?|5[0-9][0-9])$')
                  AND coalesce(
                    (${gatewayInvoices.tetraPayPartialRequest}->>'unknownAt')::timestamptz,
                    (${gatewayInvoices.tetraPayPartialRequest}->>'sentAt')::timestamptz + ${TETRAPAY_CLAIM_MS} * interval '1 millisecond'
                  ) < ${result.tetraPayReadStartedAt}::timestamptz
                  AND ${result.tetraPay.status}::text = 'pending'
                  AND coalesce(${gatewayInvoices.tetraPayPartialRequest}->>'receivedRial',
                    ${gatewayInvoices.tetraPayEvidence}->'underpaid'->>'receivedRial')
                      = ${result.tetraPay.underpaid?.receivedRial ?? null}::text
                  THEN ${gatewayInvoices.tetraPayPartialRequest}
                    || jsonb_build_object('responseCode', 'UNKNOWN', 'retryAt', ${now.toISOString()}::text)
                WHEN ${gatewayInvoices.tetraPayPartialRequest}->>'decision' = 'reject'
                  AND (((${gatewayInvoices.tetraPayPartialRequest}->>'rejectedAt')::timestamptz
                      < ${result.tetraPayReadStartedAt}::timestamptz)
                    OR (${result.tetraPay.status}::text = 'created'
                      AND NOT coalesce(${pendingDecisionRead}, false))) THEN NULL
                ELSE ${gatewayInvoices.tetraPayPartialRequest} END`,
            }
          : {}),
        // The provider's backoff: set by a rate-limited answer, cleared by any other.
        inquiryNotBefore: result.notBefore ?? null,
        // A newly scheduled V2 callback needs its own read, including at the post-deadline
        // cap where a callback is identified by its arrival after the last inquiry.
        lastInquiryAt:
          pendingTonPaysV2Callback === null
            ? now
            : sql`CASE WHEN ${pendingTonPaysV2Callback} THEN ${gatewayInvoices.lastInquiryAt}
                ELSE ${now.toISOString()}::timestamptz END`,
        ...(result.tonPaysV2 !== undefined && result.status !== null && result.errorCode === null
          ? { lastSuccessfulInquiryAt: now }
          : {}),
        lastInquiryErrorCode: result.errorCode,
        inquiryAttempts: sql`${gatewayInvoices.inquiryAttempts} + 1`,
        // Round 11 A8: a rate-limited inquiry asked nothing, so it spends none of the
        // post-deadline allowance and leaves an operator's request standing.
        // V2 expiry probes have a hard cap, including manual reads on repeated 429s.
        ...(result.postDeadline && (result.rateLimited !== true || result.expiryProbe === true)
          ? { postDeadlineInquiries: sql`${gatewayInvoices.postDeadlineInquiries} + 1` }
          : {}),
        nextInquiryAt,
        inquiryClaimedUntil: null,
        // An operator's request is answered by the inquiry it let through.
        ...(result.rateLimited === true && !result.expiryProbe
          ? {}
          : {
              reconcileInquiryRequestedAt:
                pendingDecisionRead === null
                  ? null
                  : sql`CASE WHEN ${pendingDecisionRead} THEN ${gatewayInvoices.reconcileInquiryRequestedAt} ELSE NULL END`,
            }),
        updatedAt: now,
      })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          // FIX10 R1: fenced on the claim it was asked under, when the caller holds one.
          result.claimedUntil === undefined
            ? undefined
            : eq(gatewayInvoices.inquiryClaimedUntil, result.claimedUntil),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async closeTonPaysV2Rejection(
    scope: TenantContext,
    paymentId: PaymentId,
    readAt: Date,
    tx: unknown,
  ): Promise<boolean> {
    const gi = gatewayInvoices;
    const inbox =
      this.lane === 'DIGITAL'
        ? sql`digital_tonpays_v2_callback_inbox`
        : sql`tonpays_v2_callback_inbox`;
    const account = this.lane === 'DIGITAL' ? gi.digitalAccountId : gi.tonPaysV2AccountId;
    // The GET committed before this transaction. Fence a newer read, a callback
    // racing the decision, and an approval still waiting for its worker.
    const rows = await this.exec(tx)
      .update(gi)
      .set({ outcome: 'UNSUCCESSFUL', outcomeAt: readAt, nextInquiryAt: null, updatedAt: readAt })
      .where(
        and(
          this.mine(requireTenantId(scope)),
          eq(gi.paymentId, paymentId),
          eq(gi.provider, 'TONPAYS_V2'),
          eq(gi.creationState, 'CREATED'),
          eq(gi.providerStatus, 'rejected'),
          eq(gi.providerPaid, false),
          isNotNull(gi.providerInvoiceId),
          isNotNull(account),
          isNull(gi.outcome),
          isNull(gi.lateCompletionObservedAt),
          eq(gi.lastInquiryAt, readAt),
          eq(gi.lastSuccessfulInquiryAt, readAt),
          isNull(gi.lastInquiryErrorCode),
          or(isNull(gi.lastWebhookAt), lte(gi.lastWebhookAt, readAt)),
          sql`EXISTS (SELECT 1 FROM gateway_invoice_provider_facts f WHERE f.tenant_id=${gi.tenantId}
          AND f.payment_id=${gi.paymentId} AND f.reject_reasons='["other"]'::jsonb)`,
          sql`NOT EXISTS (SELECT 1 FROM ${inbox} c WHERE c.tenant_id=${gi.tenantId}
          AND c.provider_account_id=${account} AND c.invoice_id=${gi.providerInvoiceId}
          AND c.order_id=${gi.providerOrderId} AND c.event='invoice.approved')`,
        ),
      )
      .returning({ id: gi.paymentId });
    return rows.length === 1;
  }

  async recordOutcome(
    scope: TenantContext,
    paymentId: PaymentId,
    outcome: GatewayInvoiceOutcome,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({ outcome, outcomeAt: now, nextInquiryAt: null, updatedAt: now })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          isNull(gatewayInvoices.outcome),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async markLateCredited(
    scope: TenantContext,
    paymentId: PaymentId,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({ outcome: 'LATE_CREDITED', outcomeAt: now, nextInquiryAt: null, updatedAt: now })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          or(
            isNull(gatewayInvoices.outcome),
            inArray(gatewayInvoices.outcome, ['LATE_COMPLETION', 'UNSUCCESSFUL']),
          ),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async markLateCompletion(
    scope: TenantContext,
    paymentId: PaymentId,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({ lateCompletionObservedAt: now, nextInquiryAt: null, updatedAt: now })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          isNull(gatewayInvoices.lateCompletionObservedAt),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async creditAmountForUpdate(
    scope: TenantContext,
    paymentId: PaymentId,
    tx: unknown,
  ): Promise<bigint | null> {
    const [row] = await this.exec(tx)
      .select({ creditAmount: gatewayInvoices.creditAmount })
      .from(gatewayInvoices)
      .where(and(this.mine(requireTenantId(scope)), eq(gatewayInvoices.paymentId, paymentId)))
      .for('update')
      .limit(1);
    return row?.creditAmount ?? null;
  }

  async recordWebhook(
    scope: TenantContext,
    paymentId: PaymentId,
    hint: {
      readonly status: string | null;
      readonly deliveryId: string | null;
      readonly creditAmount: bigint | null;
      readonly hintedInvoiceId: string | null;
      readonly hintedPaymentId?: string | null;
      readonly inquireAt: Date | null;
    },
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        webhookStatusHint: hint.status,
        lastWebhookAt: now,
        lastWebhookDeliveryId: hint.deliveryId,
        webhookCount: sql`${gatewayInvoices.webhookCount} + 1`,
        ...(hint.creditAmount === null ? {} : { creditAmount: hint.creditAmount }),
        // A hint lands only where nothing better is known, and never replaces one.
        ...(hint.hintedInvoiceId === null
          ? {}
          : {
              hintedInvoiceId: sql`COALESCE(${gatewayInvoices.hintedInvoiceId}, ${hint.hintedInvoiceId})`,
            }),
        /*
         * A VERIFIED webhook's payment id under this invoice (NOWPayments): the latest one
         * the provider wrote about is the one the next inquiry reads. Still only a hint.
         */
        ...(hint.hintedPaymentId === undefined || hint.hintedPaymentId === null
          ? {}
          : { hintedPaymentId: hint.hintedPaymentId }),
        // Brought FORWARD only, never pushed back.
        ...(hint.inquireAt === null
          ? {}
          : {
              nextInquiryAt: sql`GREATEST(LEAST(COALESCE(${gatewayInvoices.nextInquiryAt}, ${hint.inquireAt}::timestamptz), ${hint.inquireAt}::timestamptz), COALESCE(${gatewayInvoices.inquiryNotBefore}, '-infinity'::timestamptz))`,
            }),
        updatedAt: now,
      })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          // A redelivery of the delivery already recorded is a duplicate and changes nothing.
          hint.deliveryId === null
            ? undefined
            : or(
                isNull(gatewayInvoices.lastWebhookDeliveryId),
                sql`${gatewayInvoices.lastWebhookDeliveryId} <> ${hint.deliveryId}`,
              ),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async requestInquiry(
    scope: TenantContext,
    paymentId: PaymentId,
    at: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(gatewayInvoices)
      .set({
        nextInquiryAt: sql`GREATEST(LEAST(COALESCE(${gatewayInvoices.nextInquiryAt}, ${at}::timestamptz), ${at}::timestamptz), COALESCE(${gatewayInvoices.inquiryNotBefore}, '-infinity'::timestamptz))`,
        updatedAt: at,
      })
      .where(
        and(
          this.mine(tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          eq(gatewayInvoices.creationState, 'CREATED'),
          isNull(gatewayInvoices.outcome),
        ),
      )
      .returning({ paymentId: gatewayInvoices.paymentId });
    return rows.length > 0;
  }

  async findOpenAttempt(
    scope: TenantContext,
    input: {
      readonly provider: PaymentGatewayProvider;
      readonly orderId: string | null;
      readonly customerId: string;
      readonly amount: Money;
      readonly botInstanceId: string | null;
      readonly now: Date;
      readonly payableForm: 'LINK' | 'CARD' | 'ANY';
    },
    tx: unknown,
  ): Promise<GatewayInvoiceRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ invoice: gatewayInvoices })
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
          this.mine(tenantId),
          eq(gatewayInvoices.provider, input.provider),
          inArray(
            gatewayInvoices.creationState,
            input.provider === 'TONPAYS_V2'
              ? ['CREATING', 'CREATED', 'CREATE_UNKNOWN']
              : ['CREATING', 'CREATED'],
          ),
          // F3: a created invoice with no link a customer can open is not an open attempt.
          input.payableForm === 'LINK'
            ? or(
                eq(gatewayInvoices.creationState, 'CREATING'),
                isNotNull(gatewayInvoices.webInvoiceUrl),
                isNotNull(gatewayInvoices.invoiceUrl),
              )
            : undefined,
          /*
           * A created CARD invoice is open unless its create answer carried no card (it is
           * then noted `nexa.no_payment_card` and could never be paid); a card hidden after a
           * lost card change keeps it open — the customer may already have transferred.
           */
          input.payableForm === 'CARD'
            ? or(
                eq(gatewayInvoices.creationState, 'CREATING'),
                isNull(gatewayInvoices.creationErrorCode),
              )
            : undefined,
          input.provider === 'TONPAYS_V2' ? isNull(gatewayInvoices.outcome) : undefined,
          input.botInstanceId === null
            ? isNull(gatewayInvoices.botInstanceId)
            : eq(gatewayInvoices.botInstanceId, input.botInstanceId),
          eq(payments.state, 'PENDING'),
          eq(payments.customerId, input.customerId),
          input.orderId === null ? isNull(payments.orderId) : eq(payments.orderId, input.orderId),
          eq(payments.amount, input.amount.amountMinor),
          eq(payments.currency, input.amount.currency),
          /*
           * The EFFECTIVE deadline (§9.6.3 d, f): the review deadline once a provider has
           * acknowledged the receipt, `expires_at` otherwise — so an attempt in review is
           * handed back, showing the review, instead of a second invoice being opened.
           */
          sql`COALESCE(${payments.providerReviewUntil}, ${payments.expiresAt}) > ${input.now}::timestamptz`,
        ),
      )
      .orderBy(sql`${gatewayInvoices.createdAt} DESC`)
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row.invoice);
  }

  async findOpenTonPaysCustomerInvoice(
    scope: TenantContext,
    input: { readonly customerId: string; readonly botInstanceId: string; readonly now: Date },
    tx?: unknown,
  ): Promise<PaymentId | null> {
    const [row] = await this.exec(tx)
      .select({ id: gatewayInvoices.paymentId })
      .from(payments)
      .innerJoin(
        gatewayInvoices,
        and(
          eq(gatewayInvoices.tenantId, payments.tenantId),
          eq(gatewayInvoices.paymentId, payments.id),
        ),
      )
      .where(
        and(
          this.mine(requireTenantId(scope)),
          eq(payments.customerId, input.customerId),
          eq(gatewayInvoices.provider, 'TONPAYS_V2'),
          eq(gatewayInvoices.botInstanceId, input.botInstanceId),
          inArray(gatewayInvoices.creationState, ['CREATING', 'CREATED', 'CREATE_UNKNOWN']),
          isNull(gatewayInvoices.outcome),
          inArray(payments.state, ['PENDING', 'EXPIRED', 'UNKNOWN']),
          // Pages 17, 34, 41. Only a successful bound read can release an undecided
          // invoice. A timeout, local deadline, receipt or pending payout keeps the lock.
          sql`NOT COALESCE((
            ${gatewayInvoices.creationState} = 'CREATED'
            AND ${gatewayInvoices.providerInvoiceId} IS NOT NULL
            AND ${gatewayInvoices.lastSuccessfulInquiryAt} = ${gatewayInvoices.lastInquiryAt}
            AND ${gatewayInvoices.lateCompletionObservedAt} IS NULL
            AND ${gatewayInvoices.providerStatus} = 'expired'
            AND ${gatewayInvoices.providerPaid} IS FALSE
            AND ${gatewayInvoices.tonPaysV2PaidAmount} = 0
            AND ${gatewayInvoices.tonPaysV2RefundUrl} IS NULL
            AND ${gatewayInvoices.lastInquiryAt} IS NOT NULL
            AND ${gatewayInvoices.lastInquiryErrorCode} IS NULL
            AND (${gatewayInvoices.lastWebhookAt} IS NULL OR ${gatewayInvoices.lastWebhookAt} <= ${gatewayInvoices.lastInquiryAt})
            AND ${payments.providerReviewUntil} IS NULL
            AND NOT ${receiptFiledCondition()} AND NOT ${pendingPayout()}
            AND NOT EXISTS (SELECT 1 FROM tonpays_v2_callback_inbox c
              WHERE c.tenant_id=${gatewayInvoices.tenantId}
              AND c.provider_account_id=${gatewayInvoices.tonPaysV2AccountId}
              AND c.order_id=${gatewayInvoices.providerOrderId}
              AND c.event='invoice.approved')
            AND NOT ${receiptInFlight()}), false)`,
        ),
      )
      .orderBy(asc(payments.createdAt), asc(payments.id))
      .limit(1);
    return (row?.id as PaymentId | undefined) ?? null;
  }

  private async withPayments(
    scope: TenantContext,
    rows: readonly Row[],
    tx?: unknown,
  ): Promise<readonly ClaimedGatewayInvoice[]> {
    if (rows.length === 0) return [];
    const tenantId = requireTenantId(scope);
    const facts = await this.exec(tx)
      .select({
        id: payments.id,
        customerId: payments.customerId,
        state: payments.state,
        businessDomain: payments.businessDomain,
        expiresAt: payments.expiresAt,
        providerReviewUntil: payments.providerReviewUntil,
      })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, tenantId),
          inArray(
            payments.id,
            rows.map((row) => row.paymentId),
          ),
        ),
      );
    const byId = new Map(facts.map((fact) => [fact.id, fact]));
    return rows
      .flatMap((row) => {
        const fact = byId.get(row.paymentId);
        return fact === undefined
          ? []
          : [
              {
                invoice: toRecord(row),
                customerId: fact.customerId,
                paymentState: fact.state,
                paymentBusinessDomain: fact.businessDomain,
                paymentExpiresAt: fact.expiresAt,
                paymentReviewUntil: fact.providerReviewUntil,
              },
            ];
      })
      .sort((a, b) => a.invoice.createdAt.getTime() - b.invoice.createdAt.getTime());
  }
}
