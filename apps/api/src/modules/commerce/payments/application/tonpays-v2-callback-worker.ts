import type { Clock, Logger, TenantContext, UnitOfWork } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { GatewayInvoiceRepository } from './gateway-invoice-ports.js';
import type {
  TonPaysV2CallbackClaim,
  TonPaysV2CallbackInbox,
  TonPaysV2InboxDisposition,
} from './tonpays-v2-callback.ports.js';

const BATCH_SIZE = 10;
const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 6;
const FIRST_RETRY_MS = 5_000;

interface TonPaysV2CallbackWorkerDeps {
  readonly clock: Clock;
  readonly uow: Pick<UnitOfWork<TransactionScope>, 'run'>;
  readonly scopeActivity: ScopeActivityReader;
  readonly inbox: Pick<TonPaysV2CallbackInbox, 'claimDue' | 'complete'>;
  readonly invoices: Pick<GatewayInvoiceRepository, 'lockByProviderOrderId' | 'recordWebhook'>;
  readonly logger: Pick<Logger, 'warn'>;
}

function retryOrReview(
  claim: TonPaysV2CallbackClaim,
  at: Date,
  reason: 'ATTEMPT_NOT_FOUND' | 'RETRY_EXHAUSTED',
): TonPaysV2InboxDisposition {
  if (claim.attempts >= MAX_ATTEMPTS) return { kind: 'REVIEW', at, reason };
  const delay = FIRST_RETRY_MS * 2 ** (claim.attempts - 1);
  return { kind: 'RETRY', at, nextAttemptAt: new Date(at.getTime() + delay) };
}

/** Durable callbacks schedule the ordinary authenticated inquiry. Settlement stays in that lane. */
export class TonPaysV2CallbackWorker {
  constructor(private readonly deps: TonPaysV2CallbackWorkerDeps) {}

  async runOnce(scope: TenantContext): Promise<void> {
    const claims = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return [];
      const at = this.deps.clock.now();
      return this.deps.inbox.claimDue(
        scope,
        { at, leaseUntil: new Date(at.getTime() + LEASE_MS), limit: BATCH_SIZE },
        tx,
      );
    });
    for (const claim of claims) {
      try {
        await this.handle(scope, claim);
      } catch {
        this.deps.logger.warn(
          { attempts: claim.attempts },
          'TonPays V2 callback scheduling failed',
        );
        try {
          await this.deps.uow.run(scope, async (tx) => {
            if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return;
            const at = this.deps.clock.now();
            await this.deps.inbox.complete(
              scope,
              claim,
              retryOrReview(claim, at, 'RETRY_EXHAUSTED'),
              tx,
            );
          });
        } catch {
          // A storage failure leaves the claim available for reclamation when its lease expires.
          this.deps.logger.warn(
            { attempts: claim.attempts },
            'TonPays V2 callback retry write failed',
          );
        }
      }
    }
  }

  private async handle(scope: TenantContext, claim: TonPaysV2CallbackClaim): Promise<void> {
    await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return;
      const invoice = await this.deps.invoices.lockByProviderOrderId(
        scope,
        'TONPAYS_V2',
        claim.orderId,
        tx,
      );
      const at = this.deps.clock.now();
      if (claim.leaseUntil <= at) return;
      if (claim.attempts > MAX_ATTEMPTS) {
        await this.deps.inbox.complete(
          scope,
          claim,
          { kind: 'REVIEW', at, reason: 'RETRY_EXHAUSTED' },
          tx,
        );
        return;
      }
      if (invoice === null) {
        await this.deps.inbox.complete(
          scope,
          claim,
          retryOrReview(claim, at, 'ATTEMPT_NOT_FOUND'),
          tx,
        );
        return;
      }

      const knownInvoiceId = invoice.providerInvoiceId ?? invoice.hintedInvoiceId;
      if (
        invoice.provider !== 'TONPAYS_V2' ||
        invoice.tonPaysV2?.accountId !== claim.providerAccountId ||
        invoice.providerOrderId !== claim.orderId ||
        invoice.providerUserId !== claim.payer ||
        invoice.providerUnit !== claim.currency ||
        invoice.sentAmount !== claim.requestAmount ||
        (invoice.finalAmount !== null && invoice.finalAmount !== claim.finalAmount) ||
        (knownInvoiceId !== null && knownInvoiceId !== claim.invoiceId)
      ) {
        await this.deps.inbox.complete(
          scope,
          claim,
          { kind: 'REVIEW', at, reason: 'IDENTITY_MISMATCH' },
          tx,
        );
        return;
      }

      const mayHaveReachedProvider =
        invoice.creationSentAt !== null &&
        (invoice.creationState === 'CREATING' || invoice.creationState === 'CREATE_UNKNOWN');
      if (invoice.creationState !== 'CREATED' && !mayHaveReachedProvider) {
        await this.deps.inbox.complete(
          scope,
          claim,
          retryOrReview(claim, at, 'ATTEMPT_NOT_FOUND'),
          tx,
        );
        return;
      }

      // The fenced write and the inquiry hint commit together, including after a worker crash.
      if (!(await this.deps.inbox.complete(scope, claim, { kind: 'SCHEDULED', at }, tx))) return;
      // pp. 34, 41: a receipt can reopen a cancelled invoice. Only a bound
      // signed event schedules a new read, and the ordinary late policy still decides.
      const reopened =
        invoice.outcome === 'UNSUCCESSFUL' &&
        (claim.event === 'invoice.approved' ||
          (claim.event === 'invoice.processing' && invoice.providerStatus !== 'rejected'));
      if (
        (invoice.outcome !== null && !reopened) ||
        invoice.lastWebhookDeliveryId === claim.deliveryId
      )
        return;
      const recorded = await this.deps.invoices.recordWebhook(
        scope,
        invoice.paymentId,
        {
          // Arrival order is irrelevant: retain prior status and persist no financial fields.
          status: invoice.webhookStatusHint,
          deliveryId: claim.deliveryId,
          creditAmount: null,
          hintedInvoiceId:
            mayHaveReachedProvider && knownInvoiceId === null ? claim.invoiceId : null,
          inquireAt: at,
        },
        at,
        tx,
      );
      if (!recorded) throw new Error('TonPays V2 callback inquiry hint was not recorded');
    });
  }
}
