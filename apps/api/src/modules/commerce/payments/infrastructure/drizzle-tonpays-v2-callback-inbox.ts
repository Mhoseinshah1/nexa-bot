import { createHash } from 'node:crypto';
import { and, asc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import type { TenantContext } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  digitalTonPaysV2CallbackInbox,
  tonPaysV2CallbackInbox,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { PaymentLane } from './drizzle-payment.repository.js';
import type {
  TonPaysV2CallbackClaim,
  TonPaysV2CallbackEvidence,
  TonPaysV2CallbackInbox,
  TonPaysV2CallbackInvoiceIdentity,
  TonPaysV2InboxDisposition,
} from '../application/tonpays-v2-callback.ports.js';

/**
 * Compare the validated financial evidence rather than the delivery headers, JSON
 * whitespace or arrival time. Only fixed-shape, allow-listed information is fingerprinted.
 */
function digestOf(evidence: TonPaysV2CallbackEvidence): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        evidence.event,
        evidence.invoiceId,
        evidence.orderId,
        evidence.payer,
        evidence.currency,
        evidence.requestAmount.toString(),
        evidence.finalAmount.toString(),
        evidence.paidAmount.toString(),
        evidence.payerFeeAmount.toString(),
        evidence.merchantFeeAmount.toString(),
        evidence.providerCreatedAt,
        evidence.providerUpdatedAt,
      ]),
    )
    .digest('hex');
}

function evidenceOf(row: typeof tonPaysV2CallbackInbox.$inferSelect): TonPaysV2CallbackEvidence {
  return {
    providerAccountId: row.providerAccountId,
    deliveryId: row.deliveryId,
    event: row.event,
    invoiceId: row.invoiceId,
    orderId: row.orderId,
    payer: row.payer,
    currency: row.currency,
    requestAmount: row.requestAmount,
    finalAmount: row.finalAmount,
    paidAmount: row.paidAmount,
    payerFeeAmount: row.payerFeeAmount,
    merchantFeeAmount: row.merchantFeeAmount,
    providerCreatedAt: row.providerCreatedAt,
    providerUpdatedAt: row.providerUpdatedAt,
    receivedAt: row.receivedAt,
  };
}

@ScopeBound()
export class DrizzleTonPaysV2CallbackInbox implements TonPaysV2CallbackInbox {
  private readonly inbox: typeof tonPaysV2CallbackInbox;

  constructor(
    private readonly db: Database,
    lane: PaymentLane = 'ORDINARY',
  ) {
    this.inbox = lane === 'DIGITAL' ? digitalTonPaysV2CallbackInbox : tonPaysV2CallbackInbox;
  }

  async record(
    scope: TenantContext,
    evidence: TonPaysV2CallbackEvidence,
    transaction: TransactionScope,
  ): Promise<'STORED' | 'DUPLICATE' | 'CONFLICT'> {
    const tenantId = requireTenantId(scope);
    const { inbox } = this;
    const exec = transaction.tx;
    const evidenceDigest = digestOf(evidence);
    const [inserted] = await exec
      .insert(inbox)
      .values({ ...evidence, tenantId, evidenceDigest, nextAttemptAt: evidence.receivedAt })
      .onConflictDoNothing()
      .returning({ id: inbox.id });
    if (inserted !== undefined) return 'STORED';

    // At READ COMMITTED this statement sees the winning row even if the INSERT had to
    // wait for its transaction. A delivery id pointing at a different event, or an
    // event whose signed figures changed, must not replace the first observation.
    const matches = await exec
      .select({ evidenceDigest: inbox.evidenceDigest })
      .from(inbox)
      .where(
        and(
          eq(inbox.tenantId, tenantId),
          eq(inbox.providerAccountId, evidence.providerAccountId),
          or(
            eq(inbox.deliveryId, evidence.deliveryId),
            and(eq(inbox.invoiceId, evidence.invoiceId), eq(inbox.event, evidence.event)),
          ),
        ),
      )
      .limit(2);
    return matches.length === 1 && matches[0]?.evidenceDigest === evidenceDigest
      ? 'DUPLICATE'
      : 'CONFLICT';
  }

  async claimDue(
    scope: TenantContext,
    options: { readonly at: Date; readonly leaseUntil: Date; readonly limit: number },
    transaction: TransactionScope,
  ): Promise<readonly TonPaysV2CallbackClaim[]> {
    const tenantId = requireTenantId(scope);
    const { inbox } = this;
    const exec = transaction.tx;
    const { at, leaseUntil, limit } = options;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !(leaseUntil > at)) {
      throw new RangeError('Invalid TonPays V2 callback claim bounds');
    }

    const claimable = and(
      eq(inbox.tenantId, tenantId),
      lte(inbox.nextAttemptAt, at),
      isNull(inbox.scheduledAt),
      isNull(inbox.reviewAt),
      or(isNull(inbox.leaseUntil), lte(inbox.leaseUntil, at)),
    );
    const picked = exec
      .select({ id: inbox.id })
      .from(inbox)
      .where(claimable)
      .orderBy(asc(inbox.nextAttemptAt), asc(inbox.id))
      .limit(limit)
      .for('update', { skipLocked: true });

    const rows = await exec
      .update(inbox)
      .set({ leaseUntil, attempts: sql`${inbox.attempts} + 1` })
      .where(and(claimable, sql`${inbox.id} IN ${picked}`))
      .returning();
    return rows.map((row) => ({
      ...evidenceOf(row),
      id: row.id,
      attempts: row.attempts,
      leaseUntil,
    }));
  }

  async complete(
    scope: TenantContext,
    claim: TonPaysV2CallbackClaim,
    disposition: TonPaysV2InboxDisposition,
    transaction: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const { inbox } = this;
    const exec = transaction.tx;
    let update: Partial<typeof tonPaysV2CallbackInbox.$inferInsert>;
    switch (disposition.kind) {
      case 'SCHEDULED':
        update = { scheduledAt: disposition.at };
        break;
      case 'RETRY':
        if (!(disposition.nextAttemptAt > disposition.at)) {
          throw new RangeError('TonPays V2 callback retries must be scheduled in the future');
        }
        update = { nextAttemptAt: disposition.nextAttemptAt };
        break;
      case 'REVIEW':
        update = { reviewAt: disposition.at, reviewReason: disposition.reason };
        break;
    }
    const [row] = await exec
      .update(inbox)
      .set({ ...update, leaseUntil: null })
      .where(
        and(
          eq(inbox.tenantId, tenantId),
          eq(inbox.providerAccountId, claim.providerAccountId),
          eq(inbox.id, claim.id),
          eq(inbox.attempts, claim.attempts),
          eq(inbox.leaseUntil, claim.leaseUntil),
          gt(inbox.leaseUntil, disposition.at),
          isNull(inbox.scheduledAt),
          isNull(inbox.reviewAt),
        ),
      )
      .returning({ id: inbox.id });
    return row !== undefined;
  }

  async findApproved(
    scope: TenantContext,
    identity: TonPaysV2CallbackInvoiceIdentity,
    transaction?: TransactionScope,
  ): Promise<(TonPaysV2CallbackEvidence & { readonly event: 'invoice.approved' }) | null> {
    const tenantId = requireTenantId(scope);
    const { inbox } = this;
    const [row] = await (transaction?.tx ?? this.db)
      .select()
      .from(inbox)
      .where(
        and(
          eq(inbox.tenantId, tenantId),
          eq(inbox.providerAccountId, identity.providerAccountId),
          eq(inbox.orderId, identity.orderId),
          eq(inbox.invoiceId, identity.invoiceId),
          eq(inbox.event, 'invoice.approved'),
          isNull(inbox.reviewAt),
        ),
      )
      .limit(1);
    return row === undefined ? null : { ...evidenceOf(row), event: 'invoice.approved' };
  }
}
