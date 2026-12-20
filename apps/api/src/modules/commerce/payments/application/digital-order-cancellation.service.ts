import {
  COMMERCE_ERROR_CODES,
  errors,
  type ActorContext,
  type IdempotencyStore,
  type PaymentId,
  type TenantContext,
} from '@nexa/contracts';
import { z } from 'zod';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import { PAYMENT_PLACE_PERMISSION } from './payment.service.js';
import type { DigitalStarsLifecycle } from './digital-stars-lifecycle.js';

export const digitalOrderCancellationSchema = z.strictObject({
  paymentId: z.uuid(),
  orderId: z.uuid(),
});

interface CancellationDeps extends AuthorizedMutationDeps {
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly stars: Pick<DigitalStarsLifecycle, 'cancel'>;
}

export class DigitalOrderCancellationService {
  constructor(private readonly deps: CancellationDeps) {}

  async cancel(
    scope: TenantContext,
    actor: ActorContext,
    customerId: string,
    input: unknown,
    key: string,
  ) {
    const { botInstanceId } = scope;
    if (
      actor.type !== 'SYSTEM_JOB' ||
      botInstanceId === null ||
      (actor.surface !== 'MINI_APP' && actor.surface !== 'TELEGRAM')
    ) {
      throw errors.permissionDenied(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This digital cancellation is unavailable.',
      );
    }
    const namespace = actor.surface;
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      { action: 'digital_order.cancel', entityType: 'Order', entityId: null },
      async (tx) => {
        const parsed = digitalOrderCancellationSchema.safeParse(input);
        if (!parsed.success)
          throw errors.validation(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'The cancellation request is invalid.',
          );
        const { orderId, paymentId } = parsed.data;
        const idempotencyKey = `digital-order.cancel:${botInstanceId}:${customerId}:${key}`;
        const requestHash = hashRequest(parsed.data);
        const previous = await this.deps.idempotency.find<{ cancelled: true }>(
          scope,
          namespace,
          idempotencyKey,
          requestHash,
          tx,
        );
        if (previous !== null) return previous.result;
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This digital cancellation is unavailable.',
          );
        }
        await this.deps.stars.cancel(
          scope,
          actor,
          { orderId, paymentId: paymentId as PaymentId, customerId, botInstanceId },
          tx,
        );
        const result = { cancelled: true } as const;
        await rememberOnce(
          this.deps.idempotency,
          scope,
          namespace,
          idempotencyKey,
          requestHash,
          result,
          tx,
        );
        return result;
      },
    );
  }
}
