import type {
  PaymentId,
  TenantContext,
  TonPaysV2RefundProviderStatus,
  TonPaysV2RefundStatus,
  TonPaysV2RefundUncertainty,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { TonPaysV2PaymentMode } from './gateway-invoice-ports.js';

export {
  TONPAYS_V2_REFUND_PROVIDER_STATES,
  TONPAYS_V2_REFUND_STATES,
  TONPAYS_V2_REFUND_UNCERTAINTY,
  type TonPaysV2RefundProviderStatus,
  type TonPaysV2RefundStatus,
  type TonPaysV2RefundUncertainty,
} from '@nexa/contracts';

export interface TonPaysV2RefundIdentity {
  readonly paymentId: PaymentId;
  readonly providerAccountId: string;
  readonly invoiceId: string;
  readonly amount: bigint;
  readonly currency: 'IRR';
  readonly paymentMode: TonPaysV2PaymentMode;
}

export interface TonPaysV2RefundProjection {
  readonly paymentId: PaymentId;
  readonly status: TonPaysV2RefundStatus;
  readonly amount: bigint;
  readonly currency: 'IRR';
  readonly providerPublicId: bigint | null;
  readonly destinationRegistered: boolean;
  readonly lastCheckedAt: Date | null;
  readonly needsReview: boolean;
}

export interface TonPaysV2RefundClaim extends TonPaysV2RefundIdentity {
  readonly leaseUntil: Date;
  readonly attempts: number;
}

export type TonPaysV2RefundLookup =
  | {
      readonly kind: 'OBSERVED';
      readonly invoiceId: string;
      readonly amount: bigint;
      readonly publicId: bigint;
      readonly status: TonPaysV2RefundProviderStatus;
      readonly updatedAt: string;
      readonly destinationRegistered?: boolean;
    }
  | {
      readonly kind: 'UNKNOWN';
      readonly reason: TonPaysV2RefundUncertainty;
      readonly retryAfterMs?: number;
    };

export interface TonPaysV2RefundRepository {
  schedule(
    scope: TenantContext,
    identity: TonPaysV2RefundIdentity,
    at: Date,
    firstInquiryAt: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
  bindRegistered(
    scope: TenantContext,
    paymentId: PaymentId,
    publicId: bigint,
    tx: TransactionScope,
  ): Promise<boolean>;
  claimDue(
    scope: TenantContext,
    options: { readonly at: Date; readonly leaseUntil: Date; readonly limit: number },
    tx: TransactionScope,
  ): Promise<readonly TonPaysV2RefundClaim[]>;
  complete(
    scope: TenantContext,
    claim: TonPaysV2RefundClaim,
    result: TonPaysV2RefundLookup,
    options: { readonly at: Date; readonly nextInquiryAt: Date | null },
    tx: TransactionScope,
  ): Promise<boolean>;
  find(
    scope: TenantContext,
    paymentId: PaymentId,
    tx?: TransactionScope,
  ): Promise<TonPaysV2RefundProjection | null>;
}
