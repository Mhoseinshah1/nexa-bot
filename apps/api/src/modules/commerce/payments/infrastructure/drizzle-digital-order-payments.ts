import { and, eq, inArray, or, isNull, gt, sql } from 'drizzle-orm';
import type { OrderId, PaymentId, TenantContext } from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  dpPaymentDestinations,
  orders,
  payments,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { OrderRecord, OrderRepository } from '../../orders/application/ports.js';
import type {
  PaymentDestinationRecord,
  PaymentDestinationRepository,
} from '../application/account-ports.js';

/**
 * A digital order as the shared payment service needs it: who owns it, what it costs, whether it
 * still waits for money. Only `DIGITAL` rows are visible, so the shop's instance of that service
 * cannot be pointed at a VPN order.
 */
@ScopeBound()
export class DrizzleDigitalPayableOrders implements Pick<
  OrderRepository,
  'findById' | 'lock' | 'livePaymentOf'
> {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  private digital(scope: TenantContext, id: OrderId) {
    return and(
      eq(orders.tenantId, requireTenantId(scope)),
      eq(orders.id, id),
      eq(orders.businessDomain, 'DIGITAL'),
      eq(orders.purpose, 'DIGITAL_PRODUCT'),
    );
  }

  async findById(scope: TenantContext, id: OrderId, tx?: unknown): Promise<OrderRecord | null> {
    const [row] = await this.exec(tx).select().from(orders).where(this.digital(scope, id));
    if (row === undefined) return null;
    const total = { amountMinor: row.totalAmount, currency: row.currency };
    // The VPN line, its quote and its provenance do not exist for a digital order. The payment
    // service reads none of them for one: `settleDigital` takes over before they are asked for.
    return {
      id: row.id,
      code: row.code,
      customerId: row.customerId,
      state: row.state,
      purpose: row.purpose,
      totals: {
        subtotal: total,
        discount: { ...total, amountMinor: 0n },
        total,
        currency: row.currency,
      },
      expiresAt: row.expiresAt,
      confirmedAt: row.confirmedAt,
      settledAt: row.settledAt,
      createdAt: row.createdAt,
    } as unknown as OrderRecord;
  }

  async lock(scope: TenantContext, id: OrderId, tx: unknown): Promise<boolean> {
    const rows = await this.exec(tx)
      .select({ id: orders.id })
      .from(orders)
      .where(this.digital(scope, id))
      .for('update');
    return rows.length > 0;
  }

  async livePaymentOf(scope: TenantContext, orderId: OrderId, tx?: unknown) {
    const [row] = await this.exec(tx)
      .select({ paymentId: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, requireTenantId(scope)),
          eq(payments.orderId, orderId),
          eq(payments.businessDomain, 'DIGITAL'),
          inArray(payments.state, ['PENDING', 'UNKNOWN']),
          or(isNull(payments.expiresAt), gt(payments.expiresAt, sql`now()`)),
        ),
      )
      .limit(1);
    return row ?? null;
  }
}

/** The shop's own card, as each transfer was told it. */
@ScopeBound()
export class DrizzleDigitalDestinations implements Pick<
  PaymentDestinationRepository,
  'capture' | 'findByPayment'
> {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  async capture(
    scope: TenantContext,
    { paymentId, account, now }: Parameters<PaymentDestinationRepository['capture']>[1],
    tx: unknown,
  ): Promise<PaymentDestinationRecord> {
    await this.exec(tx)
      .insert(dpPaymentDestinations)
      .values({
        tenantId: requireTenantId(scope),
        paymentId,
        bankName: account.bankName,
        holderName: account.holderName,
        cardNumber: account.cardNumber,
        iban: account.iban,
        createdAt: now,
      });
    const captured = await this.findByPayment(scope, paymentId, tx);
    if (captured === null) throw new Error('A captured digital destination could not be read.');
    return captured;
  }

  async findByPayment(
    scope: TenantContext,
    paymentId: PaymentId,
    tx?: unknown,
  ): Promise<PaymentDestinationRecord | null> {
    const [row] = await this.exec(tx)
      .select()
      .from(dpPaymentDestinations)
      .where(
        and(
          eq(dpPaymentDestinations.tenantId, requireTenantId(scope)),
          eq(dpPaymentDestinations.paymentId, paymentId),
        ),
      );
    if (row === undefined) return null;
    return {
      // The shop's card is part of its settings and has no account row of its own.
      accountId: row.paymentId as unknown as PaymentDestinationRecord['accountId'],
      label: row.bankName,
      bankName: row.bankName,
      holderName: row.holderName,
      cardNumber: row.cardNumber,
      iban: row.iban,
    } as PaymentDestinationRecord;
  }
}
