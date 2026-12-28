import { digitalFormFieldsSchema, digitalVariantSchema, type TenantContext } from '@nexa/contracts';
import { and, count, eq, exists, gt, isNotNull, ne, notInArray, or, sql } from 'drizzle-orm';
import {
  ScopeBound,
  withSystemScopeIn,
} from '../../../../infrastructure/persistence/database-scope.js';
import {
  botInstances,
  customers,
  dpActivationRecords,
  dpInputSchemas,
  dpOrderLines,
  dpProducts,
  dpVariants,
  gatewayInvoices,
  orders,
  payments,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { DigitalOrderSettlementRepository } from '../application/digital-order-settlement.js';
import type {
  DigitalCheckoutOrder,
  DigitalOrderConfirmRepository,
} from '../application/digital-order-confirm.service.js';

@ScopeBound()
export class DrizzleDigitalOrderConfirmRepository
  implements DigitalOrderConfirmRepository, DigitalOrderSettlementRepository
{
  async buyer(
    scope: TenantContext,
    customerId: string,
    botInstanceId: string,
    { tx }: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    if (scope.botInstanceId !== botInstanceId) return null;
    const [buyer] = await tx
      .select({ firstSeenAt: customers.firstSeenAt })
      .from(customers)
      .where(
        and(
          eq(customers.tenantId, tenantId),
          eq(customers.id, customerId),
          eq(customers.status, 'ACTIVE'),
        ),
      )
      .for('update');
    if (buyer === undefined) return null;
    const [bot] = await tx
      .select({ id: botInstances.id })
      .from(botInstances)
      .where(
        and(
          eq(botInstances.tenantId, tenantId),
          eq(botInstances.id, botInstanceId),
          eq(botInstances.status, 'ACTIVE'),
        ),
      )
      .for('share');
    if (bot === undefined) return null;
    const [confirmed] = await tx
      .select({ value: count() })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.customerId, customerId),
          eq(payments.businessDomain, 'DIGITAL'),
          eq(payments.state, 'CONFIRMED'),
        ),
      );
    return { firstSeenAt: buyer.firstSeenAt, confirmedPayments: confirmed?.value ?? 0 };
  }

  async variant(scope: TenantContext, id: string, { tx }: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const [row] = await tx
      .select({ variant: dpVariants, productTitle: dpProducts.titleFa })
      .from(dpVariants)
      .innerJoin(
        dpProducts,
        and(eq(dpProducts.tenantId, dpVariants.tenantId), eq(dpProducts.id, dpVariants.productId)),
      )
      .where(
        and(
          eq(dpVariants.tenantId, tenantId),
          eq(dpVariants.id, id),
          eq(dpVariants.status, 'PUBLISHED'),
          eq(dpVariants.publishable, true),
          exists(
            tx
              .select({ id: dpActivationRecords.variantId })
              .from(dpActivationRecords)
              .where(
                and(
                  eq(dpActivationRecords.tenantId, tenantId),
                  eq(dpActivationRecords.variantId, dpVariants.id),
                  eq(dpActivationRecords.revision, dpVariants.revision),
                ),
              ),
          ),
        ),
      )
      .for('share', { of: dpVariants });
    if (row === undefined) return null;
    const data = row.variant;
    const result = digitalVariantSchema.safeParse({
      id: data.id,
      productId: data.productId,
      titleFa: data.titleFa,
      titleEn: data.titleEn,
      durationDays: data.durationDays,
      periodStart: data.periodStart,
      reminderDays: data.reminderDays,
      denomination: data.denomination,
      region: data.region,
      minQuantity: data.minQuantity,
      maxQuantity: data.maxQuantity,
      status: data.status,
      publishable: data.publishable,
      revision: data.revision,
      price: { amountMinor: data.priceAmount.toString(), currency: data.currency },
      fixedStars: data.fixedStars?.toString() ?? null,
      cost:
        data.costAmount === null
          ? null
          : { amountMinor: data.costAmount.toString(), currency: data.costCurrency },
      form: data.formId === null ? null : { id: data.formId, version: data.formVersion },
      availability: data.availability,
      purchaseLimits: data.purchaseLimits,
      policy: data.policy,
      fulfillmentPlan: data.fulfillmentPlan,
      createdAt: data.createdAt.toISOString(),
    });
    return result.success ? { variant: result.data, productTitle: row.productTitle } : null;
  }

  async form(
    scope: TenantContext,
    form: { id: string; version: number },
    { tx }: TransactionScope,
  ) {
    const [row] = await tx
      .select({ fields: dpInputSchemas.fields })
      .from(dpInputSchemas)
      .where(
        and(
          eq(dpInputSchemas.tenantId, requireTenantId(scope)),
          eq(dpInputSchemas.id, form.id),
          eq(dpInputSchemas.version, form.version),
        ),
      );
    const parsed = digitalFormFieldsSchema.safeParse(row?.fields);
    return parsed.success ? parsed.data : null;
  }

  async committedQuantity(
    scope: TenantContext,
    customerId: string,
    variantId: string,
    at: Date,
    { tx }: TransactionScope,
  ) {
    const [row] = await tx
      .select({ quantity: sql<number>`coalesce(sum(${dpOrderLines.quantity}), 0)`.mapWith(Number) })
      .from(dpOrderLines)
      .innerJoin(
        orders,
        and(
          eq(orders.tenantId, dpOrderLines.tenantId),
          eq(orders.id, dpOrderLines.orderId),
          eq(orders.businessDomain, 'DIGITAL'),
        ),
      )
      .where(
        and(
          eq(dpOrderLines.tenantId, requireTenantId(scope)),
          eq(dpOrderLines.variantId, variantId),
          eq(orders.customerId, customerId),
          notInArray(orders.state, ['CANCELLED', 'EXPIRED', 'REFUNDED']),
          // A granted pre-checkout can still produce a charge after its stock hold expires.
          or(
            ne(orders.state, 'AWAITING_PAYMENT'),
            gt(orders.expiresAt, at),
            exists(
              tx
                .select({ id: payments.id })
                .from(payments)
                .where(
                  and(
                    eq(payments.orderId, orders.id),
                    eq(payments.tenantId, orders.tenantId),
                    eq(payments.businessDomain, 'DIGITAL'),
                    eq(payments.state, 'PENDING'),
                    or(
                      isNotNull(payments.checkoutHeldUntil),
                      // An authenticated charge recorded before settlement is still an obligation.
                      exists(
                        tx
                          .select({ id: gatewayInvoices.paymentId })
                          .from(gatewayInvoices)
                          .where(
                            and(
                              eq(gatewayInvoices.tenantId, payments.tenantId),
                              eq(gatewayInvoices.paymentId, payments.id),
                              eq(gatewayInvoices.provider, 'TELEGRAM_STARS'),
                              eq(gatewayInvoices.conversionPolicy, 'FIXED_STARS'),
                              eq(gatewayInvoices.providerPaid, true),
                              isNotNull(gatewayInvoices.providerChargeId),
                            ),
                          ),
                      ),
                    ),
                  ),
                ),
            ),
          ),
        ),
      );
    return row?.quantity ?? 0;
  }

  async insert(scope: TenantContext, snapshot: DigitalCheckoutOrder, captured: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const { tx } = captured;
    if (
      requireTenantId(captured.scope) !== tenantId ||
      scope.botInstanceId !== snapshot.botInstanceId
    ) {
      throw new Error('Digital checkout snapshot scope mismatch.');
    }
    const { variant, total, unitPrice } = snapshot;
    await tx.insert(orders).values({
      id: snapshot.orderId,
      tenantId,
      customerId: snapshot.customerId,
      state: 'AWAITING_PAYMENT',
      businessDomain: 'DIGITAL',
      purpose: 'DIGITAL_PRODUCT',
      lineTitle: variant.titleFa,
      lineQuantity: snapshot.quantity,
      lineUnitPriceAmount: unitPrice.amountMinor,
      subtotalAmount: total.amountMinor,
      totalAmount: total.amountMinor,
      currency: total.currency,
      quote: {
        businessDomain: 'DIGITAL',
        amountMinor: total.amountMinor.toString(),
        currency: total.currency,
        variant: {
          id: variant.id,
          revision: variant.revision,
          durationDays: variant.durationDays,
          // When its period begins is a term of the sale: a later edit is not this order's.
          periodStart: variant.periodStart,
          denomination: variant.denomination,
        },
      },
      expiresAt: snapshot.expiresAt,
      confirmedAt: snapshot.createdAt,
      createdAt: snapshot.createdAt,
      updatedAt: snapshot.createdAt,
      sourceSurface: snapshot.channel === 'TELEGRAM_BOT' ? 'TELEGRAM' : 'MINI_APP',
    });
    // The existing custody policies reserve line insertion to the system path. The parent
    // order was inserted and ownership verified under this tenant's ordinary role.
    await withSystemScopeIn(tx, 'digital order: persist confirmed terms', () =>
      tx.insert(dpOrderLines).values({
        tenantId,
        id: snapshot.lineId,
        orderId: snapshot.orderId,
        variantId: variant.id,
        variantRevision: variant.revision,
        productTitle: snapshot.productTitle,
        variantTitle: variant.titleFa,
        region: variant.region,
        // W12: the variant's cost as it stood at the sale; a later edit is not this order's.
        costAmount: variant.cost === null ? null : BigInt(variant.cost.amountMinor),
        costCurrency: variant.cost?.currency ?? null,
        quantity: snapshot.quantity,
        unitPriceAmount: unitPrice.amountMinor,
        currency: unitPrice.currency,
        starsAmount: snapshot.starsAmount,
        fxSnapshot: snapshot.fxSnapshot,
        formId: variant.form?.id ?? null,
        formVersion: variant.form?.version ?? null,
        // Form inputs use a null-prototype dictionary. Drizzle expects an ordinary object.
        publicIdentifiers: { ...snapshot.publicIdentifiers },
        inputsCiphertext: snapshot.privateInputs?.ciphertext ?? null,
        inputsKeyId: snapshot.privateInputs?.keyId ?? null,
        policy: { termsFa: variant.policy.termsFa, warrantyDays: variant.policy.warrantyDays },
        resellerTierId: snapshot.resellerTierId,
        buyerResellerTier: snapshot.buyerResellerTier,
        fulfillmentPlan: variant.fulfillmentPlan,
        termsTextHash: snapshot.termsTextHash,
        botInstanceId: snapshot.botInstanceId,
        salesChannel: snapshot.channel,
        createdAt: snapshot.createdAt,
      }),
    );
  }

  async markPaid(scope: TenantContext, orderId: string, now: Date, { tx }: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const [paid] = await tx
      .update(orders)
      .set({ state: 'PAID', settledAt: now, updatedAt: now })
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.id, orderId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.purpose, 'DIGITAL_PRODUCT'),
          eq(orders.state, 'AWAITING_PAYMENT'),
        ),
      )
      .returning({ id: orders.id });
    if (paid === undefined) return null;
    const [line] = await tx
      .select({ botInstanceId: dpOrderLines.botInstanceId })
      .from(dpOrderLines)
      .where(and(eq(dpOrderLines.tenantId, tenantId), eq(dpOrderLines.orderId, orderId)))
      .limit(1);
    return line ?? null;
  }
}
