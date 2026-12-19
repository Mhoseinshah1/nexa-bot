import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import {
  SUPPORT_AI_SERVICE_DISPATCH_KEY,
  TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY,
  errors,
  isSystemContext,
  money,
  type CurrencyCode,
  type PaymentMethod,
  type PaymentState,
  type RefundState,
  type ProductId,
  type ScopeContext,
  type SettingKey,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import {
  PAYMENT_METHOD_NAMES_FA,
  SUPPORT_PAYMENT_STATE_LABELS_FA,
  SUPPORT_PAYMENT_UNDER_REVIEW_FA,
  SUPPORT_REFUND_STATE_LABELS_FA,
  formatDurationDays,
  formatMoney,
  formatTrafficLimit,
} from '@nexa/i18n';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  orders,
  paymentGateways,
  payments,
  refunds,
  services,
} from '../../../../infrastructure/persistence/schema.js';
import { underReviewCondition } from '../../../commerce/support-context/infrastructure/drizzle-support-context.reader.js';
import type { ProductRepository } from '../../../commerce/catalog/application/ports.js';
import type { PaymentCheckFact } from '../domain/actions.js';
import type {
  PaymentCheckLookup,
  SupportAiToolReader,
  SupportAiToolSettings,
} from '../application/support-ai-tools.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/** The services «سرویس‌های من» offers a link for (`ProvisioningService.isDeliverable`). */
const DELIVERABLE_STATES = ['ACTIVE', 'SUSPENDED', 'EXPIRED'] as const;
const CHECK_PAYMENTS = 5;

/**
 * Phase 4 PR-3 — the support AI's read-only tools, in PostgreSQL. Each statement names its
 * columns and puts the tenant AND the conversation's customer in its WHERE: a service or payment
 * of anybody else is unreachable from here by construction (cross-cutting item 1).
 */
@ScopeBound()
export class DrizzleSupportAiToolReader implements SupportAiToolReader {
  constructor(
    private readonly deps: {
      readonly db: Database;
      /** R11 A4: «فقط فایل، بدون لینک ساب» — the one reader every link-showing place asks. */
      readonly filesOnly: {
        isFilesOnly(
          scope: TenantContext,
          panelId: string,
          tx?: unknown,
          lock?: boolean,
        ): Promise<boolean>;
      };
      readonly trials: {
        eligibleForSupportOffer(scope: TenantContext, customerId: UserId): Promise<boolean>;
      };
      readonly products: Pick<ProductRepository, 'findById'>;
      readonly settings: {
        valueOf<T>(scope: ScopeContext, key: SettingKey, tx?: unknown): Promise<T>;
      };
    },
  ) {}

  async needsSubscriptionChoice(
    scope: ScopeContext,
    customerId: string,
    proposedServiceId: string,
    referenceDigest: string | null,
    tx?: unknown,
    lock = false,
  ): Promise<boolean> {
    if (lock && tx === undefined) return true;
    const visible = () =>
      this.executor(tx)
        .select({
          id: services.id,
          state: services.state,
          referenceMatches:
            referenceDigest === null
              ? sql<boolean>`false`
              : sql<boolean>`encode(sha256(convert_to(lower(${services.providerUsername}), 'UTF8')), 'hex') = ${referenceDigest}
                OR encode(sha256(convert_to(lower(${services.code}), 'UTF8')), 'hex') = ${referenceDigest}`,
        })
        .from(services)
        .where(
          and(eq(services.tenantId, requireTenantId(scope)), eq(services.customerId, customerId)),
        )
        .orderBy(services.id)
        .limit(17);
    const candidates = await visible();
    // Large owned lists are always picked in the bot, which already supports pagination.
    if (candidates.length > 16) return true;
    const current = lock ? await visible().for('share', { skipLocked: true }) : candidates;
    if (current.length !== candidates.length) return true;
    const matching = current.filter(
      ({ state, referenceMatches }) =>
        state !== 'TERMINATED' && (referenceDigest === null || referenceMatches),
    );
    return matching.length !== 1 || matching[0]?.id !== proposedServiceId;
  }

  async subscriptionOf(
    scope: ScopeContext,
    customerId: string,
    serviceId: string,
    tx?: unknown,
    lock = false,
  ): ReturnType<SupportAiToolReader['subscriptionOf']> {
    const tenantId = requireTenantId(scope);
    const owned = (panelId?: string) =>
      this.executor(tx)
        .select({
          username: services.providerUsername,
          panelId: services.panelId,
          state: services.state,
          missingOnPanelAt: services.missingOnPanelAt,
          link: services.subscriptionUrl,
        })
        .from(services)
        .where(
          and(
            eq(services.tenantId, tenantId),
            eq(services.id, serviceId),
            eq(services.customerId, customerId),
            panelId === undefined ? undefined : eq(services.panelId, panelId),
          ),
        )
        .limit(1);
    const [initial] = await owned();
    if (initial === undefined || initial.missingOnPanelAt !== null) return null;
    // Provisioning holds the panel before the service row. Use that order at
    // the send stamp, and refuse a service that moved to another panel.
    const filesOnly = await this.deps.filesOnly.isFilesOnly(
      tenantOf(scope),
      initial.panelId,
      tx,
      lock,
    );
    const [row] = lock && tx !== undefined ? await owned(initial.panelId).for('share') : [initial];
    if (row === undefined || row.missingOnPanelAt !== null) return null;
    const deliverable =
      (DELIVERABLE_STATES as readonly string[]).includes(row.state) && row.link !== null;
    return {
      username: row.username,
      // A «فقط فایل» panel's link is never returned at all: nothing downstream can show it.
      link: deliverable && !filesOnly ? row.link : null,
      filesOnly: deliverable && filesOnly,
    };
  }

  async lockPaymentForDelivery(
    scope: ScopeContext,
    customerId: string,
    paymentId: string,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const transaction = (tx as TransactionScope | undefined)?.tx;
    if (transaction === undefined) return false;
    const ownedPayment = () =>
      transaction
        .select({ orderId: payments.orderId })
        .from(payments)
        .where(
          and(
            eq(payments.tenantId, tenantId),
            eq(payments.customerId, customerId),
            eq(payments.id, paymentId),
          ),
        );
    const [row] = await ownedPayment();
    if (row === undefined) return false;
    const ownedServices = (orderId: string) =>
      transaction
        .select({ id: services.id })
        .from(services)
        .where(
          and(
            eq(services.tenantId, tenantId),
            eq(services.customerId, customerId),
            eq(services.orderId, orderId),
          ),
        )
        .orderBy(services.id);
    // Use the service-then-payment order established by refund approval and provisioning.
    const heldServices = row.orderId === null ? [] : await ownedServices(row.orderId).for('share');
    // Conflicts with the refund writers' NO KEY UPDATE, and permits FK checks.
    const [locked] = await ownedPayment().for('share');
    if (locked === undefined || locked.orderId !== row.orderId) return false;
    if (locked.orderId === null) return true;
    const currentServices = await ownedServices(locked.orderId);
    return (
      currentServices.length === heldServices.length &&
      currentServices.every((service, index) => service.id === heldServices[index]?.id)
    );
  }

  async paymentsForCheck(
    scope: ScopeContext,
    customerId: string,
    lookup: PaymentCheckLookup,
    tx?: unknown,
  ): Promise<readonly PaymentCheckFact[]> {
    const tenantId = requireTenantId(scope);
    const filter =
      lookup instanceof Date
        ? gte(payments.createdAt, lookup)
        : 'since' in lookup
          ? gte(payments.createdAt, lookup.since)
          : 'paymentId' in lookup
            ? eq(payments.id, lookup.paymentId)
            : eq(payments.code, lookup.code);
    const cursor =
      !(lookup instanceof Date) && 'since' in lookup ? lookup.beforePaymentId : undefined;
    const limit =
      lookup instanceof Date ? CHECK_PAYMENTS : 'since' in lookup ? CHECK_PAYMENTS + 1 : 2;
    const rows = await this.executor(tx)
      .select({
        id: payments.id,
        code: payments.code,
        orderId: payments.orderId,
        amount: payments.amount,
        currency: payments.currency,
        method: payments.method,
        gatewayProvider: payments.gatewayProvider,
        gatewayDisplayName: paymentGateways.displayName,
        state: payments.state,
        createdAt: payments.createdAt,
        reviewStartedAt: payments.providerReviewStartedAt,
        reviewUntil: payments.providerReviewUntil,
        orderState: orders.state,
        plan: orders.lineTitle,
        traffic: orders.lineTrafficBytes,
        duration: orders.lineDurationDays,
        underReview: sql<boolean>`${underReviewCondition()}`,
      })
      .from(payments)
      .leftJoin(
        paymentGateways,
        and(
          eq(paymentGateways.tenantId, payments.tenantId),
          eq(paymentGateways.provider, payments.gatewayProvider),
        ),
      )
      .leftJoin(
        orders,
        and(
          eq(orders.tenantId, payments.tenantId),
          eq(orders.customerId, payments.customerId),
          eq(orders.id, payments.orderId),
          eq(orders.businessDomain, 'VPN'),
        ),
      )
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.customerId, customerId),
          eq(payments.businessDomain, 'VPN'),
          filter,
          cursor !== undefined
            ? sql`(${payments.createdAt}, ${payments.id}) < (
                SELECT anchor.created_at, anchor.id FROM payments AS anchor
                WHERE anchor.tenant_id = ${tenantId}::uuid
                  AND anchor.customer_id = ${customerId}::uuid AND anchor.id = ${cursor}::uuid
                  AND anchor.business_domain = 'VPN'
              )`
            : undefined,
        ),
      )
      .orderBy(desc(payments.createdAt), desc(payments.id))
      .limit(limit);
    // Read the customer's own service for the settled order regardless of provisioning outcome.
    const orderIds = rows
      .filter((row) => row.state === 'CONFIRMED' && row.orderId !== null)
      .map((row) => row.orderId as string);
    const provisioned =
      orderIds.length === 0
        ? []
        : await this.executor(tx)
            .select({
              id: services.id,
              orderId: services.orderId,
              username: services.providerUsername,
              state: services.state,
              deliveryState: services.deliveryState,
              deliveredAt: services.deliveredAt,
              hasLink: sql<boolean>`${services.subscriptionUrl} IS NOT NULL`,
            })
            .from(services)
            .where(
              and(
                eq(services.tenantId, tenantId),
                eq(services.customerId, customerId),
                inArray(services.orderId, orderIds),
              ),
            );
    const paymentIds = rows.map((row) => row.id);
    // Aggregate strictly within owned payments. References, transfer mechanisms and notes
    // are intentionally absent from the projection.
    const refundTotals =
      paymentIds.length === 0
        ? []
        : await this.executor(tx)
            .select({
              paymentId: refunds.paymentId,
              state: refunds.state,
              currency: refunds.currency,
              amount: sql<string>`sum(${refunds.amount})`,
            })
            .from(refunds)
            .where(
              and(
                eq(refunds.tenantId, tenantId),
                eq(refunds.customerId, customerId),
                inArray(refunds.paymentId, paymentIds),
              ),
            )
            .groupBy(refunds.paymentId, refunds.state, refunds.currency)
            .orderBy(refunds.state, refunds.currency);
    const isTonPaysReceiptReview = (row: (typeof rows)[number]): boolean =>
      row.gatewayProvider === 'TONPAYS_TELEGRAM' &&
      row.state === 'PENDING' &&
      row.underReview === true &&
      row.reviewStartedAt !== null;
    const estimateMinutes = rows.some(isTonPaysReceiptReview)
      ? await this.deps.settings.valueOf<number>(
          scope,
          TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY,
          tx,
        )
      : 0;
    return rows.map((row) => {
      const state = row.state as PaymentState;
      const underReview = row.underReview === true;
      const servicesForOrder = provisioned.filter((candidate) => candidate.orderId === row.orderId);
      const service = servicesForOrder.length === 1 ? servicesForOrder[0] : undefined;
      const matchingRefunds = refundTotals.filter((refund) => refund.paymentId === row.id);
      const refundReview =
        row.orderState === 'REFUNDED' ||
        matchingRefunds.some((refund) => refund.state !== 'FAILED');
      return {
        paymentId: row.id,
        orderId: row.orderId,
        code: row.code,
        amount: formatMoney(money(row.amount, row.currency as CurrencyCode)),
        route:
          row.gatewayDisplayName?.trim() ||
          (PAYMENT_METHOD_NAMES_FA[row.method as PaymentMethod] ?? row.method),
        gateway: row.gatewayProvider,
        state,
        underReview,
        ...(row.gatewayProvider === 'TONPAYS_TELEGRAM' &&
        state === 'UNKNOWN' &&
        row.reviewStartedAt !== null &&
        row.reviewUntil !== null &&
        row.reviewStartedAt < row.reviewUntil
          ? { lapsedTonPaysReview: { startedAt: row.reviewStartedAt, until: row.reviewUntil } }
          : {}),
        ...(row.reviewStartedAt !== null &&
        isTonPaysReceiptReview(row) &&
        Number.isInteger(estimateMinutes) &&
        estimateMinutes >= 1 &&
        estimateMinutes <= 30
          ? { reviewEstimate: { startedAt: row.reviewStartedAt, minutes: estimateMinutes } }
          : {}),
        stateLabel:
          underReview && state !== 'UNKNOWN'
            ? SUPPORT_PAYMENT_UNDER_REVIEW_FA
            : SUPPORT_PAYMENT_STATE_LABELS_FA[state],
        createdAt: row.createdAt,
        refundReview,
        refunds: matchingRefunds.map((refund) => ({
          state: SUPPORT_REFUND_STATE_LABELS_FA[refund.state as RefundState],
          amount: formatMoney(money(BigInt(refund.amount), refund.currency as CurrencyCode)),
        })),
        ...(service?.state === 'PENDING_PROVISION' || service?.state === 'UNRECONCILED'
          ? { provisioningState: service.state }
          : {}),
        telegramDeliveryConfirmed:
          service?.deliveryState === 'DELIVERED' && service.deliveredAt !== null,
        ...(row.plan !== null && row.traffic !== null && row.duration !== null
          ? {
              purchase: {
                plan: row.plan,
                traffic: formatTrafficLimit(row.traffic),
                validity: formatDurationDays(row.duration),
              },
            }
          : {}),
        delivered:
          state === 'CONFIRMED' &&
          row.orderState === 'PAID' &&
          !refundReview &&
          service !== undefined &&
          service.hasLink &&
          (DELIVERABLE_STATES as readonly string[]).includes(service.state)
            ? { serviceId: service.id, username: service.username }
            : null,
      };
    });
  }

  async trialEligible(scope: ScopeContext, customerId: string): Promise<boolean> {
    return this.deps.trials.eligibleForSupportOffer(tenantOf(scope), customerId as UserId);
  }

  async categoryOfProduct(scope: ScopeContext, productId: string): Promise<string | null> {
    const product = await this.deps.products.findById(tenantOf(scope), productId as ProductId);
    return product?.categoryId ?? null;
  }

  private executor(tx: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.deps.db;
  }
}

export const SUPPORT_AI_ACTIONS_ENABLED_KEY = 'support.ai.actions_enabled' satisfies SettingKey;
export const SUPPORT_AI_LABEL_ENABLED_KEY = 'support.ai.label_enabled' satisfies SettingKey;
export const SUPPORT_AI_FEEDBACK_ENABLED_KEY = 'support.ai.feedback_enabled' satisfies SettingKey;

/** The three PR-3 switches, read through the settings resolver (its defaults included). */
export class SettingsSupportAiToolSettings implements SupportAiToolSettings {
  constructor(
    private readonly settings: {
      valueOf<T>(scope: ScopeContext, key: SettingKey, tx?: unknown, lock?: boolean): Promise<T>;
    },
  ) {}

  async read(scope: ScopeContext, tx?: unknown, lockActions = false) {
    const [
      actions,
      label,
      feedback,
      followupInvite,
      paymentSelection,
      paymentDispatchChecks,
      serviceDispatchChecks,
    ] = await Promise.all([
      this.settings.valueOf<boolean>(scope, SUPPORT_AI_ACTIONS_ENABLED_KEY, tx, lockActions),
      this.settings.valueOf<boolean>(scope, SUPPORT_AI_LABEL_ENABLED_KEY, tx),
      this.settings.valueOf<boolean>(scope, SUPPORT_AI_FEEDBACK_ENABLED_KEY, tx),
      this.settings.valueOf<boolean>(scope, 'support.ai.followup_invite_enabled', tx),
      this.settings.valueOf<boolean>(scope, 'support.ai.payment_selection_enabled', tx),
      this.settings.valueOf<boolean>(scope, 'support.ai.payment_dispatch_checks', tx),
      this.settings.valueOf<boolean>(scope, SUPPORT_AI_SERVICE_DISPATCH_KEY, tx, lockActions),
    ]);
    return {
      actions: actions === true,
      label: label === true,
      feedback: feedback === true,
      ...(followupInvite === true ? { followupInvite: true } : {}),
      ...(paymentSelection === true && paymentDispatchChecks === true
        ? { paymentSelection: true }
        : {}),
      ...(paymentDispatchChecks === true ? { paymentDispatchChecks: true } : {}),
      ...(serviceDispatchChecks === true ? { serviceDispatchChecks: true } : {}),
    };
  }
}

function tenantOf(scope: ScopeContext): TenantContext {
  if (isSystemContext(scope)) {
    throw errors.internal('support_ai.scope', 'The support AI tools need a tenant scope.');
  }
  return scope;
}
