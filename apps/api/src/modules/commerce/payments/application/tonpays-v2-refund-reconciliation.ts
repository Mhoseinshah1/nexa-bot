import type { Clock, Logger, PaymentId, TenantContext, UnitOfWork } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { GatewayInvoiceRecord } from './gateway-invoice-ports.js';
import type {
  TonPaysV2RefundClaim,
  TonPaysV2RefundLookup,
  TonPaysV2RefundProjection,
  TonPaysV2RefundRepository,
} from './tonpays-v2-refund.ports.js';

const BATCH_SIZE = 4;
const LEASE_MS = 60_000;
const FIRST_INQUIRY_MS = 60_000;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;
const MAX_ATTEMPTS = 24;

interface TonPaysV2RefundReconciliationDeps {
  readonly clock: Clock;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly scopeActivity: ScopeActivityReader;
  readonly refunds: TonPaysV2RefundRepository;
  readonly lookup: (
    scope: TenantContext,
    claim: TonPaysV2RefundClaim,
  ) => Promise<TonPaysV2RefundLookup>;
  readonly logger: Pick<Logger, 'warn'>;
}

/** Reconciles excess-payment payouts. The lane cannot register or move money. */
export class TonPaysV2RefundReconciliation {
  constructor(private readonly deps: TonPaysV2RefundReconciliationDeps) {}

  async schedule(
    scope: TenantContext,
    invoice: GatewayInvoiceRecord,
    tx: TransactionScope,
    finalEvidence?: 'underpaid' | 'overpaid',
  ): Promise<boolean> {
    const attempt = invoice.tonPaysV2;
    const amount =
      finalEvidence === 'underpaid'
        ? invoice.tonPaysV2PaidAmount
        : invoice.tonPaysV2OverpaymentAmount;
    if (
      invoice.provider !== 'TONPAYS_V2' ||
      invoice.providerUnit !== 'IRR' ||
      invoice.providerStatus !==
        (finalEvidence === 'underpaid'
          ? 'rejected'
          : finalEvidence === 'overpaid'
            ? 'approved'
            : 'need_action_more') ||
      invoice.providerInvoiceId === null ||
      attempt === undefined ||
      amount === undefined ||
      amount <= 0n ||
      !(await this.deps.scopeActivity.scopeIsActive(scope, tx))
    ) {
      return false;
    }

    const at = this.deps.clock.now();
    return this.deps.refunds.schedule(
      scope,
      {
        paymentId: invoice.paymentId,
        providerAccountId: attempt.accountId,
        invoiceId: invoice.providerInvoiceId,
        paymentMode: attempt.paymentMode,
        amount,
        currency: 'IRR',
      },
      at,
      new Date(at.getTime() + FIRST_INQUIRY_MS),
      tx,
    );
  }

  async bindRegistered(
    scope: TenantContext,
    paymentId: PaymentId,
    publicId: bigint,
    tx: TransactionScope,
  ): Promise<boolean> {
    if (publicId <= 0n || !(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return false;
    return this.deps.refunds.bindRegistered(scope, paymentId, publicId, tx);
  }

  find(
    scope: TenantContext,
    paymentId: PaymentId,
    tx?: TransactionScope,
  ): Promise<TonPaysV2RefundProjection | null> {
    return this.deps.refunds.find(scope, paymentId, tx);
  }

  async runOnce(scope: TenantContext): Promise<void> {
    const claims = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return [];
      const at = this.deps.clock.now();
      return this.deps.refunds.claimDue(
        scope,
        { at, leaseUntil: new Date(at.getTime() + LEASE_MS), limit: BATCH_SIZE },
        tx,
      );
    });
    for (const claim of claims) {
      if (claim.leaseUntil <= this.deps.clock.now()) continue;
      let result: TonPaysV2RefundLookup = { kind: 'UNKNOWN', reason: 'INQUIRY_FAILED' };
      try {
        // A crash cannot repeat a registration. The only outside call in this lane is GET.
        if (claim.attempts <= MAX_ATTEMPTS) result = await this.deps.lookup(scope, claim);
      } catch {
        // The default keeps provider data and transport errors out of logs.
      }

      try {
        await this.deps.uow.run(scope, async (tx) => {
          if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return;
          const at = this.deps.clock.now();
          const wait = result.kind === 'UNKNOWN' ? (result.retryAfterMs ?? 0) : 0;
          const delay = Math.max(
            wait,
            Math.min(MAX_BACKOFF_MS, FIRST_INQUIRY_MS * 2 ** claim.attempts),
          );
          const nextInquiryAt =
            claim.attempts >= MAX_ATTEMPTS ? null : new Date(at.getTime() + delay);
          await this.deps.refunds.complete(scope, claim, result, { at, nextInquiryAt }, tx);
        });
      } catch {
        // A failed commit leaves same read-only task reclaimable after its lease expires.
        this.deps.logger.warn(
          { attempts: claim.attempts },
          'TonPays V2 refund read could not be recorded',
        );
      }
    }
  }
}
