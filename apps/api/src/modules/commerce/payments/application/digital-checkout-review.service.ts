import {
  closeUncertainDigitalPaymentRequestSchema,
  COMMERCE_ERROR_CODES,
  errors,
  type ActorContext,
  type IdempotencyStore,
  type PaymentId,
  type TenantContext,
} from '@nexa/contracts';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { DigitalStarsLifecycle } from './digital-stars-lifecycle.js';

/** The same authority that resolves any other `UNKNOWN` payment. */
export const DIGITAL_CHECKOUT_REVIEW_PERMISSION = 'payments.reconcile';

interface ReviewDeps extends AuthorizedMutationDeps {
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly stars: Pick<DigitalStarsLifecycle, 'closeUncertain'>;
}

/** F-03: the operator's half of an approved digital checkout nobody heard back about. */
export class DigitalCheckoutReviewService {
  constructor(private readonly deps: ReviewDeps) {}

  async close(
    scope: TenantContext,
    actor: ActorContext,
    request: unknown,
  ): Promise<{ closed: true }> {
    // Digital records are delegated apart from the VPN ones, so seeing them is required too.
    await this.deps.guard.check(scope, actor, 'digital.payments.view');
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      DIGITAL_CHECKOUT_REVIEW_PERMISSION,
      { action: 'digital_order.close_uncertain', entityType: 'Payment', entityId: null },
      async (tx) => {
        const { idempotencyKey, ...body } =
          closeUncertainDigitalPaymentRequestSchema.parse(request);
        const key = `digital-order.close-uncertain:${idempotencyKey}`;
        const hash = hashRequest(body);
        const replay = await this.deps.idempotency.find<{ closed: true }>(
          scope,
          'WEB',
          key,
          hash,
          tx,
        );
        if (replay !== null) return replay.result;
        if (
          actor.type !== 'WEB_ADMIN' ||
          actor.id === null ||
          !(await this.deps.scopeActivity.scopeIsActive(scope, tx)) ||
          !(await this.deps.stars.closeUncertain(
            scope,
            actor,
            body.paymentId as PaymentId,
            { adminId: actor.id, note: body.note },
            tx,
          ))
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This digital payment is not awaiting a review decision.',
          );
        }
        const result = { closed: true } as const;
        await rememberOnce(this.deps.idempotency, scope, 'WEB', key, hash, result, tx);
        return result;
      },
    );
  }
}
