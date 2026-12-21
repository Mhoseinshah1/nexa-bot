import {
  COMMERCE_ERROR_CODES,
  MINIAPP_ERROR_CODES,
  PLATFORM_ERROR_CODES,
  errors,
  type ActorContext,
  type IdGenerator,
  type IdempotencyStore,
  type PermissionKey,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import { z } from 'zod';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { MiniAppContext } from '../../miniapp/application/miniapp-session.service.js';
import { warrantyClaimBlock, type WarrantyClaimFacts } from '../domain/warranty-eligibility.js';

const submitSchema = z.strictObject({
  lineId: z.uuid().toLowerCase(),
  idempotencyKey: z.string().min(8).max(256),
});

const namespace = 'MINI_APP';
const permission: PermissionKey = 'maintenance.run';
const action = 'digital_warranty.submit';
const entityType = 'DigitalWarrantyClaim';
const denial = { action, entityType, entityId: null };

interface WarrantyClaimReceipt {
  readonly claimId: string;
  readonly state: 'SUBMITTED';
}

interface SubmittedWarrantyClaim extends WarrantyClaimReceipt {
  readonly lineId: string;
  readonly customerId: UserId;
  readonly submittedAt: Date;
}

interface OwnedWarrantyLine extends WarrantyClaimFacts {
  readonly orderId: string;
}

export interface DigitalWarrantySubmissionRepository {
  /**
   * Holds the purchase lock through commit. Resolve by tenant, line, order owner and
   * original bot before returning any facts. Delivery and policy come from the
   * persisted purchase, and the delivery must be for that exact line. If the reader
   * needs a payment lock, acquire it before the order as settlement and refunds do.
   */
  lockOwnedLine(
    scope: TenantContext,
    customerId: UserId,
    lineId: string,
    tx: TransactionScope,
  ): Promise<OwnedWarrantyLine | null>;

  /**
   * Inserts a SUBMITTED claim for the locked line. Returns false if the tenant/line
   * uniqueness fence detects another open claim, without touching the purchase.
   */
  insertIfNoOpenClaim(
    scope: TenantContext,
    claim: SubmittedWarrantyClaim,
    tx: TransactionScope,
  ): Promise<boolean>;
}

interface DigitalWarrantySubmissionDeps extends AuthorizedMutationDeps {
  readonly repository: DigitalWarrantySubmissionRepository;
  readonly ids: IdGenerator;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly outbox: Pick<OutboxWriter, 'write'>;
}

type WarrantyCustomerContext = Pick<MiniAppContext, 'scope' | 'sessionId' | 'botInstanceId'> & {
  readonly customer: Pick<MiniAppContext['customer'], 'id'>;
};

class WarrantyScopeDenied extends Error {}

function submissionConflict() {
  return errors.conflict(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    'Warranty claim is unavailable.',
  );
}

export class DigitalWarrantySubmitService {
  constructor(private readonly deps: DigitalWarrantySubmissionDeps) {}

  /** The authenticated Mini App adapter supplies the verified context and its delegated actor. */
  async submit(
    context: WarrantyCustomerContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<WarrantyClaimReceipt> {
    const { scope, botInstanceId, sessionId, customer } = context;
    const customerId = customer.id;
    try {
      if (
        actor.type !== 'SYSTEM_JOB' ||
        actor.surface !== namespace ||
        sessionId.length === 0 ||
        actor.id !== `miniapp:${sessionId}` ||
        actor.impersonation !== undefined ||
        scope.botInstanceId !== botInstanceId ||
        !z.uuid().safeParse(botInstanceId).success ||
        !z.uuid().safeParse(customerId).success
      ) {
        throw new WarrantyScopeDenied();
      }

      return await runAuthorizedMutation(
        this.deps,
        scope,
        actor,
        permission,
        denial,
        async (tx) => {
          const parsed = submitSchema.safeParse(input);
          if (!parsed.success) {
            throw errors.validation(
              COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
              'Invalid warranty claim.',
            );
          }
          const { lineId, idempotencyKey } = parsed.data;
          if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw submissionConflict();
          const line = await this.deps.repository.lockOwnedLine(scope, customerId, lineId, tx);
          if (line === null) throw new WarrantyScopeDenied();

          const key = `digital-warranty.submit:${botInstanceId}:${customerId}:${idempotencyKey}`;
          const requestHash = hashRequest({ lineId });
          const replay = await this.deps.idempotency.find<WarrantyClaimReceipt>(
            scope,
            namespace,
            key,
            requestHash,
            tx,
          );
          if (replay !== null) return replay.result;

          const submittedAt = this.deps.clock.now();
          if (warrantyClaimBlock(line, submittedAt) !== null) throw submissionConflict();

          const result = { claimId: this.deps.ids.uuid(), state: 'SUBMITTED' } as const;
          const inserted = await this.deps.repository.insertIfNoOpenClaim(
            scope,
            { ...result, lineId, customerId, submittedAt },
            tx,
          );
          if (!inserted) throw submissionConflict();

          await this.deps.audit.record(
            scope,
            actor,
            {
              action,
              entityType,
              entityId: result.claimId,
              before: null,
              after: { state: result.state, lineId, customerId },
              result: 'SUCCESS',
            },
            tx,
          );
          await this.deps.outbox.write(tx, actor, {
            eventType: 'DigitalWarrantyClaimSubmitted',
            aggregateType: 'Order',
            aggregateId: line.orderId,
            payload: { claimId: result.claimId },
          });
          await rememberOnce(this.deps.idempotency, scope, namespace, key, requestHash, result, tx);
          return result;
        },
      );
    } catch (error) {
      if (!(error instanceof WarrantyScopeDenied)) throw error;
      await this.deps.audit.record(scope, actor, {
        ...denial,
        before: null,
        after: null,
        result: 'DENIED',
      });
      throw errors.notFound(
        MINIAPP_ERROR_CODES.MINIAPP_NOT_FOUND,
        'Warranty claim target was not found.',
      );
    }
  }
}
