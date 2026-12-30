import {
  COMMERCE_ERROR_CODES,
  TETRAPAY_CALL_BUDGET_PER_MINUTE,
  TETRAPAY_SANDBOX_RETENTION_MS,
  errors,
  systemJobActor,
  type ActorContext,
  type CorrelationId,
  type IdGenerator,
  type IdempotencyStore,
  type PaymentId,
  type TenantContext,
  type TetraPayConsole,
  type TetraPaySandboxAttemptView,
  type TetraPayEvidence,
  type TetraPayPartialDecision,
  type tetraPaySandboxCreateRequestSchema,
  type tetraPaySettingsRequestSchema,
} from '@nexa/contracts';
import type { z } from 'zod';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  tetraPayPartialPrincipal,
  tetraPayWebhook,
  type TetraPayWebhookHeaders,
} from '../domain/tetrapay-provider-data.js';
import type { TetraPayAdapter, TetraPayRead } from '../infrastructure/tetrapay-adapter.js';
import type {
  GatewayCallBudget,
  GatewayCredentialStore,
  GatewayInvoiceRepository,
} from './gateway-invoice-ports.js';
import type {
  SandboxAttempt,
  TetraPayPartialRequest,
  TetraPayProductionAttempt,
  TetraPayRepository,
} from './tetrapay-ports.js';
import { TETRAPAY_CLAIM_MS as CLAIM_MS } from './tetrapay-ports.js';
import { GATEWAY_WEBHOOK_PATH_PREFIX } from './gateway-payment.service.js';
import {
  PAYMENT_GATEWAY_EDIT_PERMISSION,
  PAYMENT_GATEWAY_VIEW_PERMISSION,
} from './payment-gateway.service.js';

const PERMISSION = PAYMENT_GATEWAY_EDIT_PERMISSION;
const RECONCILE = 'payments.reconcile';
const WORKER_PERMISSION = 'maintenance.run';
const POLL_MS = 60_000;
const TETRAPAY = 'TETRAPAY';
const PRODUCTION = 'PRODUCTION';
const SANDBOX = 'SANDBOX';
export const TETRAPAY_SANDBOX_WEBHOOK_SEGMENT = 'tetrapay-sandbox';

interface TetraPayServiceDeps extends AuthorizedMutationDeps {
  readonly idempotency: IdempotencyStore;
  readonly repository: TetraPayRepository;
  readonly invoices: Pick<GatewayInvoiceRepository, 'requestReconcileInquiry'>;
  readonly credentials: Pick<
    GatewayCredentialStore,
    'read' | 'readWebhookSecret' | 'webhookSecretSetAt'
  >;
  readonly production: Pick<TetraPayAdapter, 'readV1'>;
  readonly sandbox: Pick<TetraPayAdapter, 'createInvoice' | 'readV1' | 'verifyWebhook'>;
  readonly budget: GatewayCallBudget;
  readonly activity: ScopeActivityReader;
  readonly ids: IdGenerator;
  readonly originFor: (scope: TenantContext) => Promise<string | null>;
  readonly botLinkFor: (scope: TenantContext, id: string) => Promise<string | null>;
}

function unavailable(reason: string) {
  return errors.conflict(
    COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
    'TetraPay cannot perform this operation.',
    { reason },
  );
}

function unknownPayment() {
  return errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown TetraPay payment.');
}

function reserveOutcome(evidence: TetraPayEvidence): SandboxAttempt['state'] {
  if (evidence.status === 'expired') return 'EXPIRED';
  if (evidence.status !== 'paid') return 'OPEN';
  const figures = evidence.figures;
  if (figures?.receivedRial == null) return 'UNKNOWN';
  if (evidence.partial) return tetraPayPartialPrincipal(evidence) === null ? 'UNKNOWN' : 'PAID';
  return BigInt(figures.receivedRial) >= BigInt(figures.payableRial) ? 'PAID' : 'UNKNOWN';
}

function isFinal(state: SandboxAttempt['state']): boolean {
  return state === 'PAID' || state === 'EXPIRED' || state === 'PURGED' || state === 'REFUSED';
}

function sandboxView(attempt: SandboxAttempt, now: Date): TetraPaySandboxAttemptView {
  const evidence = attempt.evidence;
  const verified = attempt.state === 'PAID' ? evidence : null;
  const linkIsOpen =
    (attempt.state === 'OPEN' || attempt.state === 'UNKNOWN') &&
    now.getTime() < attempt.retainedUntil.getTime() &&
    (evidence?.expiresAt == null || now.getTime() < Date.parse(evidence.expiresAt));
  return {
    id: attempt.id,
    environment: 'SANDBOX',
    purpose: attempt.purpose,
    state: attempt.state,
    amountRial: attempt.amountRial.toString(),
    paymentUrl: linkIsOpen ? attempt.paymentUrl : null,
    botPaymentUrl: linkIsOpen ? attempt.botPaymentUrl : null,
    evidence,
    errorCode: attempt.errorCode,
    createdAt: attempt.createdAt.toISOString(),
    retainedUntil: attempt.retainedUntil.toISOString(),
    testCreditRial:
      verified !== null && attempt.purpose === 'WALLET_TOPUP'
        ? verified.partial
          ? (tetraPayPartialPrincipal(verified)?.toString() ?? null)
          : attempt.amountRial.toString()
        : null,
    testEntitlement: verified !== null && attempt.purpose !== 'WALLET_TOPUP' && !verified.partial,
  };
}

function productionCanAccept(attempt: TetraPayProductionAttempt, now: Date): boolean {
  return (
    attempt.walletTopup &&
    attempt.pending &&
    attempt.expiresAt !== null &&
    now.getTime() < attempt.expiresAt.getTime()
  );
}

function isRejected(answer: TetraPayRead): boolean {
  return (
    answer.kind === 'OBSERVED' &&
    (answer.evidence.status === 'created' || answer.evidence.status === 'expired')
  );
}

/**
 * The operator console and Sandbox worker. Sandbox projection is a test result in an
 * isolated table. This service has no payment settlement, ledger, order, or panel port.
 * Production decisions only ask TetraPay and queue the ordinary authenticated inquiry.
 */
export class TetraPayService {
  constructor(private readonly deps: TetraPayServiceDeps) {}

  private async sandboxWebhookUrl(scope: TenantContext): Promise<string | null> {
    const origin = await this.deps.originFor(scope);
    return origin === null
      ? null
      : `${origin}${GATEWAY_WEBHOOK_PATH_PREFIX}/${TETRAPAY_SANDBOX_WEBHOOK_SEGMENT}/${scope.tenantId}`;
  }

  async console(scope: TenantContext, actor: ActorContext): Promise<TetraPayConsole> {
    await this.deps.guard.check(scope, actor, PAYMENT_GATEWAY_VIEW_PERMISSION);
    const canTest = await this.deps.guard.has(scope, actor, PERMISSION);
    const canReconcile = await this.deps.guard.has(scope, actor, RECONCILE);
    const [settings, bots, attempts, productionUnderpayments, sandboxWebhookUrl] =
      await Promise.all([
        this.deps.repository.settings(scope),
        canTest ? this.deps.repository.activeBots(scope) : [],
        canTest ? this.deps.repository.recentSandbox(scope) : [],
        canReconcile ? this.deps.repository.recentUnderpayments(scope) : [],
        this.sandboxWebhookUrl(scope),
      ]);
    const now = this.deps.clock.now();
    return {
      environment: settings?.environment ?? PRODUCTION,
      perPaymentWebhook: settings?.perPaymentWebhook ?? false,
      sandboxWebhookUrl,
      bots: [...bots],
      attempts: attempts.map((attempt) => sandboxView(attempt, now)),
      productionUnderpayments: productionUnderpayments.flatMap((attempt) =>
        attempt.evidence === null
          ? []
          : [
              {
                paymentId: attempt.paymentId,
                paymentCode: attempt.paymentCode,
                walletTopup: attempt.walletTopup,
                evidence: attempt.evidence,
                canAccept: productionCanAccept(attempt, now),
                decision: attempt.partialRequest?.decision ?? null,
                responseCode:
                  attempt.partialRequest?.responseCode === 'UNKNOWN' &&
                  attempt.partialRequest.retryAt !== undefined &&
                  Date.parse(attempt.partialRequest.retryAt) <= now.getTime()
                    ? 'RETRY_ALLOWED'
                    : (attempt.partialRequest?.responseCode ?? null),
              },
            ],
      ),
    };
  }

  async configure(
    scope: TenantContext,
    actor: ActorContext,
    input: z.infer<typeof tetraPaySettingsRequestSchema>,
  ): Promise<void> {
    await this.mutate(scope, actor, PERMISSION, 'tetrapay.configure', null, async (tx) => {
      const before = await this.deps.repository.lockSettings(scope, tx);
      if (before === null) throw unavailable('TETRAPAY_ROUTE_MISSING');
      const after = { environment: input.environment, perPaymentWebhook: input.perPaymentWebhook };
      const requestHash = hashRequest({ operation: 'tetrapay.configure', ...after });
      if (await this.deps.idempotency.find(scope, 'WEB', input.idempotencyKey, requestHash, tx))
        return;
      const now = this.deps.clock.now();
      if (
        before.environment !== after.environment ||
        before.perPaymentWebhook !== after.perPaymentWebhook
      ) {
        await this.deps.repository.setSettings(scope, after, now, tx);
        await this.audit(scope, actor, 'tetrapay.configure', null, before, after, tx);
      }
      await rememberOnce(
        this.deps.idempotency,
        scope,
        'WEB',
        input.idempotencyKey,
        requestHash,
        after,
        tx,
      );
    });
  }

  async createSandbox(
    scope: TenantContext,
    actor: ActorContext,
    input: z.infer<typeof tetraPaySandboxCreateRequestSchema>,
  ): Promise<TetraPaySandboxAttemptView> {
    await this.deps.guard.check(scope, actor, PERMISSION);
    const { idempotencyKey, ...fields } = input;
    const requestHash = hashRequest({ operation: 'tetrapay.sandbox.create', ...fields });
    const reservation = await this.mutate(
      scope,
      actor,
      PERMISSION,
      'tetrapay.sandbox.create',
      null,
      async (tx) => {
        const settings = await this.deps.repository.lockSettings(scope, tx);
        const replay = await this.deps.idempotency.find<{ id: string }>(
          scope,
          'WEB',
          idempotencyKey,
          requestHash,
          tx,
        );
        if (replay !== null) return { id: replay.result.id, send: null };
        if (settings?.environment !== SANDBOX) throw unavailable('TETRAPAY_SANDBOX_NOT_SELECTED');
        const now = this.deps.clock.now();
        if (!(await this.deps.repository.takeSandboxCall(scope, now, tx)))
          throw unavailable('TETRAPAY_RATE_LIMITED');
        const id = this.deps.ids.uuid();
        const claim = new Date(now.getTime() + CLAIM_MS);
        const attempt: SandboxAttempt = {
          id,
          environment: SANDBOX,
          purpose: input.purpose,
          amountRial: BigInt(input.amountRial),
          botInstanceId: input.botInstanceId,
          state: 'CREATING',
          orderId: `SBX:${id}`,
          providerToken: null,
          paymentUrl: null,
          botPaymentUrl: null,
          allowPartial: input.allowPartial,
          evidence: null,
          errorCode: null,
          createdAt: now,
          retainedUntil: new Date(now.getTime() + TETRAPAY_SANDBOX_RETENTION_MS),
          nextCheckAt: claim,
          claimedUntil: claim,
          decisionId: null,
          decision: null,
        };
        await this.deps.repository.newSandbox(scope, attempt, tx);
        await rememberOnce(
          this.deps.idempotency,
          scope,
          'WEB',
          idempotencyKey,
          requestHash,
          { id },
          tx,
        );
        await this.audit(
          scope,
          actor,
          'tetrapay.sandbox.create',
          id,
          null,
          {
            purpose: attempt.purpose,
            amountRial: input.amountRial,
            environment: SANDBOX,
            allowPartial: input.allowPartial,
          },
          tx,
        );
        return { id, send: { attempt, webhookOverride: settings.perPaymentWebhook } };
      },
    );
    if (reservation.send !== null) {
      const { attempt, webhookOverride } = reservation.send;
      const [apiKey, botLink, secretAt, webhookUrl] = await Promise.all([
        this.deps.credentials.read(scope, TETRAPAY),
        this.deps.botLinkFor(scope, attempt.botInstanceId),
        this.deps.credentials.webhookSecretSetAt(scope, TETRAPAY),
        this.sandboxWebhookUrl(scope),
      ]);
      const outcome =
        apiKey === null || botLink === null
          ? {
              kind: 'REFUSED' as const,
              code: apiKey === null ? 'nexa.credential_missing' : 'nexa.no_return_url',
            }
          : await this.deps.sandbox.createInvoice(apiKey, {
              orderId: attempt.orderId,
              amount: attempt.amountRial,
              callbackUrl: `${botLink}?start=tps-${attempt.id}`,
              buyerChatId: null,
              presentation: null,
              tetraPay: {
                allowPartial: attempt.allowPartial,
                notifyUnderpaid: secretAt !== null,
                webhookUrl: webhookOverride && secretAt !== null ? webhookUrl : null,
              },
            });
      await this.deps.uow.run(scope, async (tx) => {
        const current = await this.deps.repository.sandbox(scope, attempt.id, tx);
        if (
          current?.state !== 'CREATING' ||
          current.claimedUntil?.getTime() !== attempt.claimedUntil?.getTime()
        )
          return;
        const now = this.deps.clock.now();
        if (outcome.kind === 'RATE_LIMITED') {
          await this.deps.repository.delaySandboxCalls(
            scope,
            new Date(now.getTime() + (outcome.retryAfterMs ?? POLL_MS)),
            tx,
          );
        }
        if (
          outcome.kind === 'CREATED' &&
          (current.providerToken === null || current.providerToken === outcome.invoiceId)
        ) {
          await this.deps.repository.updateSandbox(
            scope,
            attempt.id,
            {
              state: 'OPEN',
              providerToken: outcome.invoiceId,
              paymentUrl: outcome.invoiceUrl,
              botPaymentUrl: outcome.botPaymentUrl ?? null,
              evidence: outcome.tetraPay ?? null,
              nextCheckAt: new Date(now.getTime() + POLL_MS),
              claimedUntil: null,
            },
            tx,
          );
        } else {
          const refused = outcome.kind === 'REFUSED' || outcome.kind === 'RATE_LIMITED';
          await this.deps.repository.updateSandbox(
            scope,
            attempt.id,
            {
              state: refused ? 'REFUSED' : 'UNKNOWN',
              errorCode:
                outcome.kind === 'CREATED' ? 'nexa.tetrapay_identity_mismatch' : outcome.code,
              nextCheckAt: refused
                ? null
                : current.providerToken === null
                  ? current.retainedUntil
                  : now,
              claimedUntil: null,
            },
            tx,
          );
        }
      });
    }
    return sandboxView(await this.requireSandbox(scope, reservation.id), this.deps.clock.now());
  }

  async readSandbox(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    operation: 'status' | 'verify',
  ): Promise<TetraPaySandboxAttemptView> {
    const claim = await this.mutate(scope, actor, PERMISSION, 'tetrapay.sandbox.read', id, (tx) =>
      this.claimSandbox(scope, id, tx, false),
    );
    if (claim !== null) {
      const answer = await this.callSandbox(scope, claim, operation);
      if (operation === 'status' && answer.kind === 'OBSERVED') {
        await this.finishSandboxRead(scope, claim, null);
        return { ...sandboxView(claim, this.deps.clock.now()), evidence: answer.evidence };
      }
      await this.finishSandboxRead(scope, claim, answer);
    }
    return sandboxView(await this.requireSandbox(scope, id), this.deps.clock.now());
  }

  async decideSandbox(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    decision: TetraPayPartialDecision,
    key: string,
  ): Promise<TetraPaySandboxAttemptView> {
    const claim = await this.mutate(
      scope,
      actor,
      PERMISSION,
      'tetrapay.sandbox.partial',
      id,
      async (tx) => {
        const hash = hashRequest({ operation: 'tetrapay.sandbox.partial', id, decision });
        if (await this.deps.idempotency.find(scope, 'WEB', key, hash, tx)) return null;
        const row = await this.claimSandbox(scope, id, tx, false);
        if (row === null) throw unavailable('TETRAPAY_ATTEMPT_NOT_AVAILABLE');
        const underpaid = row.evidence?.underpaid;
        if (
          row.decisionId !== null ||
          underpaid == null ||
          Date.parse(underpaid.decideBy) <= this.deps.clock.now().getTime()
        )
          throw unavailable('TETRAPAY_NOT_UNDERPAID');
        await this.deps.repository.updateSandbox(
          scope,
          id,
          { decision, decisionId: this.deps.ids.uuid() },
          tx,
        );
        await rememberOnce(this.deps.idempotency, scope, 'WEB', key, hash, { id }, tx);
        await this.audit(
          scope,
          actor,
          'tetrapay.sandbox.partial',
          id,
          null,
          { environment: SANDBOX, decision, receivedRial: underpaid.receivedRial },
          tx,
        );
        return row;
      },
    );
    if (claim !== null) {
      const answer = await this.callSandbox(scope, claim, decision);
      await this.finishSandboxRead(
        scope,
        claim,
        answer.kind === 'OBSERVED' && !(decision === 'reject' && isRejected(answer))
          ? null
          : answer,
        true,
      );
    }
    return sandboxView(await this.requireSandbox(scope, id), this.deps.clock.now());
  }

  async statusProduction(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
  ): Promise<TetraPayRead> {
    await this.deps.guard.check(scope, actor, RECONCILE);
    const attempt = await this.deps.repository.production(scope, id);
    if (attempt?.token == null) throw unknownPayment();
    await this.takeProduction(scope);
    return this.deps.production.readV1(
      await this.key(scope),
      {
        token: attempt.token,
        orderId: attempt.orderId,
        amount: attempt.amountRial,
      },
      'status',
    );
  }

  async decideProduction(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    decision: TetraPayPartialDecision,
    key: string,
  ): Promise<void> {
    await this.deps.guard.check(scope, actor, RECONCILE);
    const apiKey = await this.key(scope);
    const reserved = await this.mutate(
      scope,
      actor,
      RECONCILE,
      'tetrapay.production.partial',
      id,
      async (tx) => {
        const hash = hashRequest({ operation: 'tetrapay.production.partial', id, decision });
        const row = await this.deps.repository.production(scope, id, tx);
        if (row?.token == null) throw unknownPayment();
        if (await this.deps.idempotency.find(scope, 'WEB', key, hash, tx)) return null;
        const now = this.deps.clock.now();
        const underpaid = row.evidence?.underpaid;
        const prior = row.partialRequest;
        if (
          underpaid == null ||
          Date.parse(underpaid.decideBy) <= now.getTime() ||
          (prior !== null &&
            (prior.retryAt === undefined ||
              Date.parse(prior.retryAt) > now.getTime() ||
              (prior.responseCode === 'UNKNOWN' &&
                (prior.decision !== decision ||
                  row.evidence?.status !== 'pending' ||
                  (prior.receivedRial !== undefined &&
                    prior.receivedRial !== underpaid.receivedRial)))))
        )
          throw unavailable('TETRAPAY_NOT_UNDERPAID');
        if (decision === 'accept' && !productionCanAccept(row, now))
          throw unavailable('TETRAPAY_PARTIAL_NOT_PAYABLE');
        await this.takeProduction(scope, now, tx);
        const request: TetraPayPartialRequest = {
          id: this.deps.ids.uuid(),
          decision,
          sentAt: now.toISOString(),
          receivedRial: underpaid.receivedRial,
          responseCode: null,
        };
        await this.deps.repository.setProductionDecision(scope, id, request, tx);
        // A crash after the provider receives the decision must still result in an inquiry.
        await this.deps.invoices.requestReconcileInquiry(
          scope,
          id as PaymentId,
          new Date(now.getTime() + CLAIM_MS),
          0,
          tx,
        );
        await rememberOnce(this.deps.idempotency, scope, 'WEB', key, hash, { id }, tx);
        await this.audit(
          scope,
          actor,
          'tetrapay.production.partial',
          id,
          null,
          { decision, receivedRial: underpaid.receivedRial },
          tx,
        );
        return { token: row.token, orderId: row.orderId, amount: row.amountRial, request };
      },
    );
    if (reserved === null) return;
    const answer = await this.deps.production.readV1(apiKey, reserved, decision);
    const rejected = decision === 'reject' && isRejected(answer);
    const recorded =
      rejected ||
      (decision === 'accept' &&
        answer.kind === 'OBSERVED' &&
        answer.evidence.status === 'paid' &&
        answer.evidence.partial);
    const responseCode =
      answer.kind === 'OBSERVED'
        ? recorded
          ? 'OK'
          : 'nexa.tetrapay_unexpected_decision_status'
        : answer.code;
    await this.deps.uow.run(scope, async (tx) => {
      const row = await this.deps.repository.production(scope, id, tx);
      if (row?.partialRequest?.id !== reserved.request.id) return;
      const now = this.deps.clock.now();
      await this.deps.repository.setProductionDecision(
        scope,
        id,
        {
          ...reserved.request,
          // A failed exchange says nothing about whether the decision took effect.
          // Only a subsequent authenticated invoice read can permit another send.
          responseCode: answer.kind === 'FAILED' ? 'UNKNOWN' : responseCode,
          ...(answer.kind === 'FAILED' ? { unknownAt: now.toISOString() } : {}),
          ...(rejected ? { rejectedAt: now.toISOString() } : {}),
          ...(answer.kind === 'RATE_LIMITED'
            ? { retryAt: new Date(now.getTime() + (answer.retryAfterMs ?? POLL_MS)).toISOString() }
            : {}),
        },
        tx,
      );
      await this.audit(
        scope,
        actor,
        'tetrapay.production.partial_result',
        id,
        null,
        {
          decision,
          responseCode,
        },
        tx,
        !recorded,
      );
    });
  }

  async receiveSandboxWebhook(
    scope: TenantContext,
    body: unknown,
    headers: TetraPayWebhookHeaders,
    unsignedSignature: string | undefined,
    rawBody: Uint8Array | null,
  ): Promise<'OK' | 'INVALID' | 'UNVERIFIED'> {
    if (!(await this.deps.activity.scopeIsActive(scope))) return 'OK';
    const now = this.deps.clock.now();
    const secret = await this.deps.credentials.readWebhookSecret(scope, TETRAPAY);
    if (
      secret === null ||
      !this.deps.sandbox.verifyWebhook(secret, body, unsignedSignature, { rawBody, now })
    )
      return 'UNVERIFIED';
    const hint = tetraPayWebhook(body, headers, SANDBOX);
    if (hint === null) return 'INVALID';
    await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.activity.scopeIsActive(scope, tx))) return;
      const row = await this.deps.repository.sandboxOfOrder(scope, hint.orderId, tx);
      if (
        row === null ||
        row.environment !== SANDBOX ||
        isFinal(row.state) ||
        row.amountRial !== hint.amount ||
        (row.providerToken !== null && row.providerToken !== hint.token) ||
        now.getTime() >= row.retainedUntil.getTime()
      )
        return;
      if (!(await this.deps.repository.recordDelivery(scope, SANDBOX, hint.eventId, now, tx)))
        return;
      await this.deps.repository.updateSandbox(
        scope,
        row.id,
        { providerToken: hint.token, nextCheckAt: now },
        tx,
      );
    });
    return 'OK';
  }

  async runOnce(scope: TenantContext): Promise<void> {
    const id = await this.deps.repository.dueSandbox(scope, this.deps.clock.now());
    if (id === null) return;
    const actor = systemJobActor('gateway-payments', this.deps.ids.uuid() as CorrelationId);
    const claim = await this.mutate(
      scope,
      actor,
      WORKER_PERMISSION,
      'tetrapay.sandbox.verify',
      id,
      (tx) => this.claimSandbox(scope, id, tx, true),
    );
    if (claim !== null) {
      const answer = await this.callSandbox(scope, claim, 'verify');
      await this.finishSandboxRead(scope, claim, answer);
    }
  }

  private async claimSandbox(
    scope: TenantContext,
    id: string,
    tx: TransactionScope,
    worker: boolean,
  ): Promise<SandboxAttempt | null> {
    const row = await this.deps.repository.sandbox(scope, id, tx);
    if (row === null || row.environment !== SANDBOX) throw unknownPayment();
    const now = this.deps.clock.now();
    if (row.claimedUntil !== null && row.claimedUntil.getTime() > now.getTime()) return null;
    if (worker && (row.nextCheckAt === null || row.nextCheckAt.getTime() > now.getTime()))
      return null;
    if (now.getTime() >= row.retainedUntil.getTime()) {
      await this.deps.repository.updateSandbox(
        scope,
        id,
        {
          state: isFinal(row.state) ? row.state : 'PURGED',
          nextCheckAt: null,
          claimedUntil: null,
        },
        tx,
      );
      return null;
    }
    if (row.providerToken === null || isFinal(row.state)) {
      if (worker)
        await this.deps.repository.updateSandbox(
          scope,
          id,
          {
            state: row.state === 'CREATING' ? 'UNKNOWN' : row.state,
            nextCheckAt: isFinal(row.state) ? null : row.retainedUntil,
            claimedUntil: null,
          },
          tx,
        );
      return null;
    }
    if (!(await this.deps.repository.takeSandboxCall(scope, now, tx))) {
      if (!worker) throw unavailable('TETRAPAY_RATE_LIMITED');
      await this.deps.repository.updateSandbox(
        scope,
        id,
        { nextCheckAt: new Date(now.getTime() + POLL_MS) },
        tx,
      );
      return null;
    }
    const claimedUntil = new Date(now.getTime() + CLAIM_MS);
    await this.deps.repository.updateSandbox(scope, id, { claimedUntil }, tx);
    return { ...row, claimedUntil };
  }

  private async callSandbox(
    scope: TenantContext,
    attempt: SandboxAttempt,
    operation: 'status' | 'verify' | TetraPayPartialDecision,
  ): Promise<TetraPayRead> {
    const apiKey = await this.deps.credentials.read(scope, TETRAPAY);
    if (apiKey === null || attempt.providerToken === null)
      return { kind: 'CONFIGURATION', code: 'nexa.credential_missing' };
    return this.deps.sandbox.readV1(
      apiKey,
      { token: attempt.providerToken, orderId: attempt.orderId, amount: attempt.amountRial },
      operation,
    );
  }

  private async finishSandboxRead(
    scope: TenantContext,
    claimed: SandboxAttempt,
    answer: TetraPayRead | null,
    decision = false,
  ): Promise<void> {
    await this.deps.uow.run(scope, async (tx) => {
      const current = await this.deps.repository.sandbox(scope, claimed.id, tx);
      if (current === null || current.claimedUntil?.getTime() !== claimed.claimedUntil?.getTime())
        return;
      const now = this.deps.clock.now();
      const delay = answer?.kind === 'RATE_LIMITED' ? (answer.retryAfterMs ?? POLL_MS) : POLL_MS;
      if (answer?.kind === 'RATE_LIMITED')
        await this.deps.repository.delaySandboxCalls(scope, new Date(now.getTime() + delay), tx);
      const state =
        answer?.kind === 'OBSERVED'
          ? reserveOutcome(answer.evidence)
          : current.state === 'CREATING'
            ? 'UNKNOWN'
            : current.state;
      await this.deps.repository.updateSandbox(
        scope,
        claimed.id,
        {
          state,
          ...(answer?.kind === 'OBSERVED' ? { evidence: answer.evidence } : {}),
          ...(answer === null && !decision
            ? {}
            : { errorCode: answer === null || answer.kind === 'OBSERVED' ? null : answer.code }),
          ...((decision && answer?.kind === 'RATE_LIMITED') ||
          (answer?.kind === 'OBSERVED' &&
            answer.evidence.status === 'created' &&
            current.decision === 'reject')
            ? { decisionId: null, decision: null }
            : {}),
          nextCheckAt: isFinal(state)
            ? null
            : new Date(
                Math.min(
                  current.retainedUntil.getTime(),
                  now.getTime() + (decision && answer?.kind !== 'RATE_LIMITED' ? 0 : delay),
                ),
              ),
          claimedUntil: null,
        },
        tx,
      );
    });
  }

  private async requireSandbox(scope: TenantContext, id: string): Promise<SandboxAttempt> {
    const row = await this.deps.repository.sandbox(scope, id);
    if (row === null || row.environment !== SANDBOX) throw unknownPayment();
    return row;
  }

  private async key(scope: TenantContext): Promise<string> {
    const key = await this.deps.credentials.read(scope, TETRAPAY);
    if (key === null) throw unavailable('CREDENTIAL_MISSING');
    return key;
  }

  private async takeProduction(
    scope: TenantContext,
    now = this.deps.clock.now(),
    tx?: TransactionScope,
  ): Promise<void> {
    if (!(await this.deps.budget.take(scope, TETRAPAY, TETRAPAY_CALL_BUDGET_PER_MINUTE, now, tx)))
      throw unavailable('TETRAPAY_RATE_LIMITED');
  }

  private async mutate<T>(
    scope: TenantContext,
    actor: ActorContext,
    permission: typeof PERMISSION | typeof RECONCILE | typeof WORKER_PERMISSION,
    action: string,
    id: string | null,
    fn: (tx: TransactionScope) => Promise<T>,
  ): Promise<T> {
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      permission,
      { action, entityType: 'PaymentGateway', entityId: id ?? TETRAPAY },
      async (tx) => {
        if (!(await this.deps.activity.scopeIsActive(scope, tx)))
          throw unavailable('SCOPE_INACTIVE');
        return fn(tx);
      },
    );
  }

  private async audit(
    scope: TenantContext,
    actor: ActorContext,
    action: string,
    id: string | null,
    before: Record<string, unknown> | null,
    after: Record<string, unknown>,
    tx: TransactionScope,
    failed = false,
  ): Promise<void> {
    await this.deps.audit.record(
      scope,
      actor,
      {
        action,
        entityType: 'PaymentGateway',
        entityId: id ?? TETRAPAY,
        before,
        after,
        result: failed ? 'FAILED' : 'SUCCESS',
      },
      tx,
    );
  }
}
