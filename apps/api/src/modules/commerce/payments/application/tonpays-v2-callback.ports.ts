import type { TenantContext, TonPaysV2CallbackEvent } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

export { TONPAYS_V2_CALLBACK_EVENTS, type TonPaysV2CallbackEvent } from '@nexa/contracts';

export interface TonPaysV2CallbackInvoiceIdentity {
  readonly providerAccountId: string;
  readonly orderId: string;
  readonly invoiceId: string;
}

/**
 * Allow-listed fields from the authenticated event. The provider echoes the opaque payer
 * reference NEXA sent. Raw bodies, headers, keys, receipt links and free-form rejection text
 * have no place in this record.
 */
export interface TonPaysV2CallbackEvidence extends TonPaysV2CallbackInvoiceIdentity {
  readonly deliveryId: string;
  readonly event: TonPaysV2CallbackEvent;
  readonly payer: string;
  readonly currency: 'IRR';
  readonly requestAmount: bigint;
  readonly finalAmount: bigint;
  readonly paidAmount: bigint;
  readonly payerFeeAmount: bigint;
  readonly merchantFeeAmount: bigint;
  readonly providerCreatedAt: string;
  readonly providerUpdatedAt: string;
  readonly receivedAt: Date;
}

export interface TonPaysV2CallbackClaim extends TonPaysV2CallbackEvidence {
  readonly id: string;
  readonly attempts: number;
  readonly leaseUntil: Date;
}

export type TonPaysV2InboxDisposition =
  | { readonly kind: 'SCHEDULED'; readonly at: Date }
  | { readonly kind: 'RETRY'; readonly at: Date; readonly nextAttemptAt: Date }
  | {
      readonly kind: 'REVIEW';
      readonly at: Date;
      readonly reason: 'ATTEMPT_NOT_FOUND' | 'IDENTITY_MISMATCH' | 'RETRY_EXHAUSTED';
    };

export interface TonPaysV2CallbackInbox {
  record(
    scope: TenantContext,
    evidence: TonPaysV2CallbackEvidence,
    tx: TransactionScope,
  ): Promise<'STORED' | 'DUPLICATE' | 'CONFLICT'>;
  claimDue(
    scope: TenantContext,
    options: { readonly at: Date; readonly leaseUntil: Date; readonly limit: number },
    tx: TransactionScope,
  ): Promise<readonly TonPaysV2CallbackClaim[]>;
  /**
   * A worker may schedule an authenticated inquiry in the same transaction. An expired or
   * reclaimed lease must fail this fence before that worker can advance the attempt.
   */
  complete(
    scope: TenantContext,
    claim: TonPaysV2CallbackClaim,
    disposition: TonPaysV2InboxDisposition,
    tx: TransactionScope,
  ): Promise<boolean>;
  /**
   * One piece of evidence for the existing inquiry settlement path. The caller must still
   * match this signed observation with the authenticated inquiry and the stored attempt.
   */
  findApproved(
    scope: TenantContext,
    identity: TonPaysV2CallbackInvoiceIdentity,
    tx?: TransactionScope,
  ): Promise<(TonPaysV2CallbackEvidence & { readonly event: 'invoice.approved' }) | null>;
}
