import { and, asc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import type { PaymentId, TenantContext } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { tonPaysV2RefundReconciliations as refunds } from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { TonPaysV2PaymentMode } from '../application/gateway-invoice-ports.js';
import type {
  TonPaysV2RefundClaim,
  TonPaysV2RefundIdentity,
  TonPaysV2RefundLookup,
  TonPaysV2RefundProjection,
  TonPaysV2RefundRepository,
  TonPaysV2RefundUncertainty,
} from '../application/tonpays-v2-refund.ports.js';

type RefundRow = typeof refunds.$inferSelect;

function paymentModeOf(row: RefundRow): TonPaysV2PaymentMode {
  if (row.source === null) return { mode: 'hosted', returnUrl: null };
  if (row.source === 'telegram') return { mode: 'custom', source: 'telegram', returnUrl: null };
  if (row.webOrigin === null) throw new Error('TonPays V2 refund Web origin missing');
  return { mode: 'custom', source: 'web', webOrigin: row.webOrigin, returnUrl: null };
}

function unknown(
  reason: TonPaysV2RefundUncertainty,
  nextInquiryAt: Date | null,
): Partial<typeof refunds.$inferInsert> {
  return {
    status: 'unknown',
    uncertainty: reason,
    nextInquiryAt,
    needsReview: nextInquiryAt === null,
  };
}

@ScopeBound()
export class DrizzleTonPaysV2RefundReconciliationRepository implements TonPaysV2RefundRepository {
  constructor(private readonly db: Database) {}

  async schedule(
    scope: TenantContext,
    identity: TonPaysV2RefundIdentity,
    at: Date,
    firstInquiryAt: Date,
    transaction: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const { paymentMode, ...facts } = identity;
    const source = paymentMode.mode === 'custom' ? paymentMode.source : null;
    const webOrigin =
      paymentMode.mode === 'custom' && paymentMode.source === 'web' ? paymentMode.webOrigin : null;
    const [inserted] = await transaction.tx
      .insert(refunds)
      .values({
        ...facts,
        tenantId,
        source,
        webOrigin,
        createdAt: at,
        nextInquiryAt: firstInquiryAt,
      })
      .onConflictDoNothing()
      .returning({ id: refunds.paymentId });
    if (inserted !== undefined) return true;

    // The existing provider-request send fence owns eligibility to retry a definite refusal.
    // Never open a second tracker or allow a retry to change the frozen payout identity.
    const [existing] = await transaction.tx
      .select()
      .from(refunds)
      .where(and(eq(refunds.tenantId, tenantId), eq(refunds.paymentId, identity.paymentId)))
      .limit(1)
      .for('update');
    if (
      existing === undefined ||
      existing.providerAccountId !== identity.providerAccountId ||
      existing.invoiceId !== identity.invoiceId ||
      existing.amount !== identity.amount ||
      existing.currency !== identity.currency ||
      existing.source !== source ||
      existing.webOrigin !== webOrigin ||
      (existing.status !== 'unknown' && existing.status !== 'pending') ||
      existing.destinationRegistered ||
      existing.uncertainty === 'IDENTITY_MISMATCH'
    )
      return false;
    if (existing.nextInquiryAt === null) {
      // A fresh confirmed request can follow a definite refusal even after reconciliation ended.
      await transaction.tx
        .update(refunds)
        .set({ nextInquiryAt: firstInquiryAt, attempts: 0, needsReview: false })
        .where(and(eq(refunds.tenantId, tenantId), eq(refunds.paymentId, identity.paymentId)));
    }
    return true;
  }

  async bindRegistered(
    scope: TenantContext,
    paymentId: PaymentId,
    publicId: bigint,
    transaction: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const [row] = await transaction.tx
      .update(refunds)
      .set({ providerPublicId: publicId, destinationRegistered: true })
      .where(
        and(
          eq(refunds.tenantId, tenantId),
          eq(refunds.paymentId, paymentId),
          or(isNull(refunds.providerPublicId), eq(refunds.providerPublicId, publicId)),
        ),
      )
      .returning({ id: refunds.paymentId });
    return row !== undefined;
  }

  async claimDue(
    scope: TenantContext,
    options: { readonly at: Date; readonly leaseUntil: Date; readonly limit: number },
    transaction: TransactionScope,
  ): Promise<readonly TonPaysV2RefundClaim[]> {
    const tenantId = requireTenantId(scope);
    const { tx } = transaction;
    const { at, leaseUntil, limit } = options;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !(leaseUntil > at)) {
      throw new RangeError('Invalid TonPays V2 refund claim bounds');
    }

    const claimable = and(
      eq(refunds.tenantId, tenantId),
      lte(refunds.nextInquiryAt, at),
      or(isNull(refunds.leaseUntil), lte(refunds.leaseUntil, at)),
    );
    const picked = tx
      .select({ id: refunds.paymentId })
      .from(refunds)
      .where(claimable)
      .orderBy(asc(refunds.nextInquiryAt), asc(refunds.paymentId))
      .limit(limit)
      .for('update', { skipLocked: true });
    const rows = await tx
      .update(refunds)
      .set({ leaseUntil, attempts: sql`${refunds.attempts} + 1` })
      .where(and(claimable, sql`${refunds.paymentId} IN ${picked}`))
      .returning();
    return rows.map((row) => ({
      paymentId: row.paymentId as PaymentId,
      providerAccountId: row.providerAccountId,
      invoiceId: row.invoiceId,
      amount: row.amount,
      currency: row.currency,
      paymentMode: paymentModeOf(row),
      leaseUntil,
      attempts: row.attempts,
    }));
  }

  async complete(
    scope: TenantContext,
    claim: TonPaysV2RefundClaim,
    result: TonPaysV2RefundLookup,
    options: { readonly at: Date; readonly nextInquiryAt: Date | null },
    transaction: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const { tx } = transaction;
    const { at, nextInquiryAt } = options;
    const fence = and(
      eq(refunds.tenantId, tenantId),
      eq(refunds.paymentId, claim.paymentId),
      eq(refunds.providerAccountId, claim.providerAccountId),
      eq(refunds.invoiceId, claim.invoiceId),
      eq(refunds.amount, claim.amount),
      eq(refunds.attempts, claim.attempts),
      eq(refunds.leaseUntil, claim.leaseUntil),
      gt(refunds.leaseUntil, at),
    );
    let update: Partial<typeof refunds.$inferInsert>;
    if (result.kind === 'UNKNOWN') {
      update = unknown(result.reason, nextInquiryAt);
    } else {
      const observedAt = sql`${result.updatedAt}::timestamptz`;
      const [locked] = await tx
        .select({
          publicId: refunds.providerPublicId,
          providerStatus: refunds.providerStatus,
          older: sql<boolean>`coalesce(${refunds.providerUpdatedAt} > ${observedAt}, false)`,
          sameTime: sql<boolean>`coalesce(${refunds.providerUpdatedAt} = ${observedAt}, false)`,
        })
        .from(refunds)
        .where(fence)
        .for('update');
      if (locked === undefined) return false;
      if (
        result.invoiceId !== claim.invoiceId ||
        result.amount !== claim.amount ||
        result.publicId <= 0n ||
        (locked.publicId !== null && locked.publicId !== result.publicId)
      ) {
        update = unknown('IDENTITY_MISMATCH', null);
      } else if (
        locked.older ||
        (locked.sameTime && locked.providerStatus !== result.status) ||
        (locked.providerStatus === 'processing' && result.status === 'pending')
      ) {
        update = {
          uncertainty: 'STALE_OBSERVATION',
          nextInquiryAt,
          needsReview: nextInquiryAt === null,
        };
      } else {
        const terminal =
          result.status === 'paid' || result.status === 'rejected' || result.status === 'cancelled';
        update = {
          status: result.status,
          providerPublicId: result.publicId,
          providerStatus: result.status,
          providerUpdatedAt: result.updatedAt,
          ...(result.destinationRegistered === true ? { destinationRegistered: true } : {}),
          uncertainty: null,
          nextInquiryAt: terminal ? null : nextInquiryAt,
          needsReview: !terminal && nextInquiryAt === null,
        };
      }
    }
    const [written] = await tx
      .update(refunds)
      .set({ ...update, lastCheckedAt: at, leaseUntil: null })
      .where(fence)
      .returning({ id: refunds.paymentId });
    return written !== undefined;
  }

  async find(
    scope: TenantContext,
    paymentId: PaymentId,
    transaction?: TransactionScope,
  ): Promise<TonPaysV2RefundProjection | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await (transaction?.tx ?? this.db)
      .select({
        status: refunds.status,
        amount: refunds.amount,
        currency: refunds.currency,
        providerPublicId: refunds.providerPublicId,
        destinationRegistered: refunds.destinationRegistered,
        lastCheckedAt: refunds.lastCheckedAt,
        needsReview: refunds.needsReview,
      })
      .from(refunds)
      .where(and(eq(refunds.tenantId, tenantId), eq(refunds.paymentId, paymentId)))
      .limit(1);
    return row === undefined ? null : { paymentId, ...row };
  }
}
