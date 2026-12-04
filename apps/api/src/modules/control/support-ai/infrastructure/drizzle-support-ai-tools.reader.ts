import { and, desc, eq, gte, or, sql } from 'drizzle-orm';
import {
  errors,
  supportAiButtonPolicySchema,
  isSystemContext,
  money,
  publicCodeFromSearch,
  trackingCodeFromSearch,
  type CurrencyCode,
  operationStateSchema,
  refundStateSchema,
  serviceDeliveryStateSchema,
  type PaymentMethod,
  type PaymentState,
  type ProductId,
  type ScopeContext,
  type SettingKey,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import {
  PAYMENT_METHOD_NAMES_FA,
  SUPPORT_INVESTIGATION_FA,
  SUPPORT_ORDER_REFUNDED_FA,
  SUPPORT_PAYMENT_STATE_LABELS_FA,
  SUPPORT_PAYMENT_UNDER_REVIEW_FA,
  formatMoney,
} from '@nexa/i18n';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  gatewayInvoices,
  orders,
  payments,
  provisioningOperations,
  refunds,
  services,
  walletEntries,
} from '../../../../infrastructure/persistence/schema.js';
import { PURCHASED_AS } from '../../../commerce/provisioning/application/provisioner.service.js';
import { underReviewCondition } from '../../../commerce/support-context/infrastructure/drizzle-support-context.reader.js';
import type { ProductRepository } from '../../../commerce/catalog/application/ports.js';
import type { PaymentCheckFact } from '../domain/actions.js';
import type {
  SupportAiToolReader,
  SupportAiToolSettings,
} from '../application/support-ai-tools.js';
import { redactOperatorText } from '../../../../infrastructure/redaction.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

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
      readonly walletBalance?: SupportAiToolReader['walletBalance'];
      /** R11 A4: «فقط فایل، بدون لینک ساب» — the one reader every link-showing place asks. */
      readonly filesOnly: {
        isFilesOnly(scope: TenantContext, panelId: string, tx?: unknown): Promise<boolean>;
      };
      readonly trials: {
        eligibleForSupportOffer(scope: TenantContext, customerId: UserId): Promise<boolean>;
      };
      readonly products: Pick<ProductRepository, 'findById'>;
    },
  ) {}

  async subscriptionOf(
    scope: ScopeContext,
    customerId: string,
    serviceId: string,
    tx?: unknown,
  ): ReturnType<SupportAiToolReader['subscriptionOf']> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.executor(tx)
      .select({
        username: services.providerUsername,
        panelId: services.panelId,
        state: services.state,
        link: services.subscriptionUrl,
      })
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, serviceId),
          eq(services.customerId, customerId),
        ),
      )
      .limit(1);
    if (row === undefined) return null;
    const filesOnly = await this.deps.filesOnly.isFilesOnly(tenantOf(scope), row.panelId, tx);
    const deliverable = ['ACTIVE', 'SUSPENDED', 'EXPIRED'].includes(row.state) && row.link !== null;
    return {
      username: row.username,
      // A «فقط فایل» panel's link is never returned at all: nothing downstream can show it.
      link: deliverable && !filesOnly ? row.link : null,
      filesOnly: deliverable && filesOnly,
    };
  }

  async paymentsForCheck(
    scope: ScopeContext,
    customerId: string,
    since: Date,
    tx?: unknown,
    reference?: string,
  ): Promise<readonly PaymentCheckFact[]> {
    const tenantId = requireTenantId(scope);
    const publicCode = reference === undefined ? null : publicCodeFromSearch(reference);
    const legacy = reference === undefined ? null : trackingCodeFromSearch(reference);
    if (reference !== undefined && publicCode === null && legacy === null) return [];
    const matching =
      publicCode !== null
        ? or(
            eq(payments.code, publicCode),
            sql`${payments.orderId} IN (
            SELECT ${orders.id} FROM ${orders}
             WHERE ${orders.tenantId} = ${tenantId} AND ${orders.customerId} = ${customerId}
               AND ${orders.code} = ${publicCode}
          )`,
          )
        : legacy !== null
          ? sql`split_part(${payments.reference}, ':', 1) = ${legacy}`
          : gte(payments.createdAt, since);
    const rows = await this.executor(tx)
      .select({
        id: payments.id,
        code: payments.code,
        orderId: payments.orderId,
        orderCode: orders.code,
        product: orders.lineTitle,
        orderPurpose: orders.purpose,
        orderState: orders.state,
        amount: payments.amount,
        currency: payments.currency,
        method: payments.method,
        gatewayProvider: payments.gatewayProvider,
        invoiceCreation: gatewayInvoices.creationState,
        invoiceOutcome: gatewayInvoices.outcome,
        state: payments.state,
        createdAt: payments.createdAt,
        underReview: sql<boolean>`${underReviewCondition()}`,
      })
      .from(payments)
      .leftJoin(
        orders,
        and(
          eq(orders.tenantId, payments.tenantId),
          eq(orders.customerId, payments.customerId),
          eq(orders.id, payments.orderId),
        ),
      )
      .leftJoin(
        gatewayInvoices,
        and(
          eq(gatewayInvoices.tenantId, payments.tenantId),
          eq(gatewayInvoices.paymentId, payments.id),
          eq(gatewayInvoices.provider, payments.gatewayProvider),
        ),
      )
      .where(and(eq(payments.tenantId, tenantId), eq(payments.customerId, customerId), matching))
      .orderBy(desc(payments.createdAt), desc(payments.id))
      .limit(CHECK_PAYMENTS);
    if (rows.length === 0) return [];
    const db = this.executor(tx);
    // The services a CONFIRMED purchase created: the customer's own, live, with a link to give.
    const orderIds = rows
      .filter((row) => row.state === 'CONFIRMED' && row.orderId !== null)
      .map((row) => row.orderId as string);
    const paymentIds = rows.map((row) => row.id);
    // Each lateral read is limited per subject, so one busy order cannot hide
    // adjacent payments from the bounded diagnostic window.
    const [fulfilment, refundRows, movements] = await Promise.all([
      orderIds.length === 0
        ? []
        : db
            .execute<{
              order_id: string;
              operation: string | null;
              delivery: string | null;
              service_id: string | null;
              username: string | null;
            }>(
              sql`
        SELECT o.id AS order_id, op.state AS operation, service.delivery_state AS delivery,
               service.id AS service_id, service.provider_username AS username
          FROM ${orders} o
          LEFT JOIN LATERAL (
            SELECT p.state, p.service_id FROM ${provisioningOperations} p
             WHERE p.tenant_id = o.tenant_id AND p.order_id = o.id
               AND p.type = (CASE o.purpose ${sql.join(
                 Object.entries(PURCHASED_AS).map(
                   ([purpose, type]) => sql`WHEN ${purpose} THEN ${type}`,
                 ),
                 sql` `,
               )} END)
             ORDER BY p.created_at DESC, p.id DESC LIMIT 1
          ) op ON true
          LEFT JOIN LATERAL (
            SELECT s.delivery_state, s.id,
                   CASE WHEN s.state IN ('ACTIVE','SUSPENDED','EXPIRED')
                         AND s.subscription_url IS NOT NULL THEN s.provider_username END AS provider_username
              FROM ${services} s
             WHERE s.tenant_id = o.tenant_id AND s.customer_id = o.customer_id
               AND (s.id = op.service_id OR (op.service_id IS NULL AND s.order_id = o.id))
             ORDER BY s.created_at DESC, s.id DESC LIMIT 1
          ) service ON true
         WHERE o.tenant_id = ${tenantId} AND o.customer_id = ${customerId}
           AND o.id = ANY(${sql.param(orderIds)}::uuid[])
      `,
            )
            .then((result) => result.rows),
      db
        .execute<{ payment_id: string; state: string; amount: string; currency: CurrencyCode }>(
          sql`
        SELECT r.payment_id, r.state, r.amount::text, r.currency
          FROM unnest(${sql.param(paymentIds)}::uuid[]) AS payment(id)
          CROSS JOIN LATERAL (
            SELECT payment_id, state, amount, currency FROM ${refunds}
             WHERE tenant_id = ${tenantId} AND customer_id = ${customerId} AND payment_id = payment.id
             ORDER BY created_at DESC, id DESC LIMIT 3
          ) r
      `,
        )
        .then((result) => result.rows),
      db
        .execute<{
          payment_id: string;
          direction: string;
          amount: string;
          currency: CurrencyCode;
          late: boolean;
        }>(
          sql`
        SELECT w.payment_id, w.direction, w.amount::text, w.currency,
               w.reason = 'GATEWAY_LATE_CREDIT' AS late
          FROM unnest(${sql.param(paymentIds)}::uuid[]) AS payment(id)
          CROSS JOIN LATERAL (
            SELECT payment_id, direction, amount, currency, reason FROM ${walletEntries}
             WHERE tenant_id = ${tenantId} AND customer_id = ${customerId} AND payment_id = payment.id
               AND reason IN ('GATEWAY_LATE_CREDIT', 'TOPUP_GATEWAY', 'TOPUP_RECEIPT',
                 'TOPUP_STARS', 'TOPUP_CRYPTO', 'RECEIPT_CREDIT', 'PURCHASE', 'PURCHASE_REVERSAL', 'REFUND')
             ORDER BY created_at DESC, id DESC LIMIT 4
          ) w
      `,
        )
        .then((result) => result.rows),
    ]);
    return rows.map((row) => {
      const state = row.state as PaymentState;
      const underReview = row.underReview === true;
      const settlementOnly =
        row.orderId === null ||
        row.orderState === 'REFUNDED' ||
        (row.orderPurpose !== 'NEW_SERVICE' && row.orderPurpose !== 'CUSTOM_SERVICE');
      const service = fulfilment.find((candidate) => candidate.order_id === row.orderId);
      const wallet = movements
        .filter((entry) => entry.payment_id === row.id)
        .map((entry) => ({
          credit: entry.direction === 'CREDIT',
          amount: formatMoney(money(BigInt(entry.amount), entry.currency)),
          late: entry.late,
        }));
      const recordedRefunds = refundRows
        .filter((entry) => entry.payment_id === row.id)
        .flatMap((entry) => {
          const parsed = refundStateSchema.safeParse(entry.state);
          return parsed.success
            ? [
                {
                  state: parsed.data,
                  amount: formatMoney(money(BigInt(entry.amount), entry.currency)),
                },
              ]
            : [];
        });
      const investigation = {
        orderCode: row.orderCode,
        product: row.product,
        gateway:
          row.invoiceOutcome === 'LATE_COMPLETION'
            ? ('lateCompletion' as const)
            : row.invoiceOutcome === null && row.invoiceCreation === 'CREATE_UNKNOWN'
              ? ('creationUnknown' as const)
              : null,
        provisioning: operationStateSchema.safeParse(service?.operation).data ?? null,
        delivery: serviceDeliveryStateSchema.safeParse(service?.delivery).data ?? null,
        refunds: recordedRefunds,
        wallet,
      };
      return {
        code: row.code,
        amount: formatMoney(money(row.amount, row.currency as CurrencyCode)),
        route: PAYMENT_METHOD_NAMES_FA[row.method as PaymentMethod] ?? row.method,
        gateway: row.gatewayProvider,
        state,
        underReview,
        stateLabel:
          row.orderState === 'REFUNDED'
            ? SUPPORT_ORDER_REFUNDED_FA
            : underReview
              ? SUPPORT_PAYMENT_UNDER_REVIEW_FA
              : SUPPORT_PAYMENT_STATE_LABELS_FA[state],
        createdAt: row.createdAt,
        settlementOnly,
        investigation: { ...investigation, lines: investigationLines(investigation) },
        delivered:
          state === 'CONFIRMED' &&
          !settlementOnly &&
          service?.service_id != null &&
          service.username !== null
            ? { serviceId: service.service_id, username: service.username }
            : null,
      };
    });
  }

  async walletBalance(scope: ScopeContext, customerId: string, tx?: unknown) {
    if (this.deps.walletBalance === undefined) {
      throw errors.internal('support_ai.wallet_unavailable', 'Wallet facts are unavailable.');
    }
    return this.deps.walletBalance(scope, customerId, tx);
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

function investigationLines(
  fact: Omit<NonNullable<PaymentCheckFact['investigation']>, 'lines'>,
): string[] {
  const labels = SUPPORT_INVESTIGATION_FA;
  const lines: string[] = [];
  if (fact.orderCode !== null) lines.push(`${labels.order}: ${fact.orderCode}`);
  if (fact.product !== null)
    lines.push(`${labels.product}: ${redactOperatorText(fact.product).slice(0, 100)}`);
  if (fact.gateway !== null) lines.push(labels.gateway[fact.gateway]);
  if (fact.provisioning !== null) lines.push(labels.provisioning[fact.provisioning]);
  if (fact.delivery !== null) lines.push(labels.delivery[fact.delivery]);
  for (const refund of fact.refunds) lines.push(`${labels.refund[refund.state]}: ${refund.amount}`);
  for (const entry of fact.wallet) {
    const label = entry.late
      ? labels.walletLateCredit
      : entry.credit
        ? labels.walletCredit
        : labels.walletDebit;
    lines.push(`${label}: ${entry.amount}`);
  }
  return lines;
}

export const SUPPORT_AI_ACTIONS_ENABLED_KEY = 'support.ai.actions_enabled' satisfies SettingKey;
export const SUPPORT_AI_LABEL_ENABLED_KEY = 'support.ai.label_enabled' satisfies SettingKey;
export const SUPPORT_AI_FEEDBACK_ENABLED_KEY = 'support.ai.feedback_enabled' satisfies SettingKey;

/** The three PR-3 switches, read through the settings resolver (its defaults included). */
export class SettingsSupportAiToolSettings implements SupportAiToolSettings {
  constructor(
    private readonly settings: {
      valueOf<T>(scope: ScopeContext, key: SettingKey, tx?: unknown): Promise<T>;
    },
  ) {}

  async buttonPolicy(scope: ScopeContext, tx?: unknown) {
    return supportAiButtonPolicySchema.parse(
      await this.settings.valueOf(scope, 'support.ai.button_policy', tx),
    );
  }

  async read(scope: ScopeContext, tx?: unknown) {
    const [actions, label, feedback, walletInquiry] = await Promise.all([
      this.settings.valueOf<boolean>(scope, SUPPORT_AI_ACTIONS_ENABLED_KEY, tx),
      this.settings.valueOf<boolean>(scope, SUPPORT_AI_LABEL_ENABLED_KEY, tx),
      this.settings.valueOf<boolean>(scope, SUPPORT_AI_FEEDBACK_ENABLED_KEY, tx),
      this.settings.valueOf<boolean>(scope, 'support.ai.wallet_inquiry_enabled', tx),
    ]);
    return {
      actions: actions === true,
      label: label === true,
      feedback: feedback === true,
      ...(walletInquiry === true ? { walletInquiry: true } : {}),
    };
  }
}

function tenantOf(scope: ScopeContext): TenantContext {
  if (isSystemContext(scope)) {
    throw errors.internal('support_ai.scope', 'The support AI tools need a tenant scope.');
  }
  return scope;
}
