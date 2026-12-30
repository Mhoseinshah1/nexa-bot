import type {
  TenantContext,
  TetraPayEnvironment,
  TetraPayEvidence,
  TetraPayPartialDecision,
  TetraPaySandboxAttemptView,
} from '@nexa/contracts';

export type SandboxAttempt = Omit<
  TetraPaySandboxAttemptView,
  'createdAt' | 'retainedUntil' | 'amountRial' | 'testCreditRial' | 'testEntitlement'
> & {
  readonly amountRial: bigint;
  readonly botInstanceId: string;
  readonly orderId: string;
  readonly providerToken: string | null;
  readonly allowPartial: boolean;
  readonly createdAt: Date;
  readonly retainedUntil: Date;
  readonly nextCheckAt: Date | null;
  readonly claimedUntil: Date | null;
  readonly decisionId: string | null;
  readonly decision: TetraPayPartialDecision | null;
};

export const TETRAPAY_CLAIM_MS = 30_000;

export interface TetraPayPartialRequest {
  readonly id: string;
  readonly decision: TetraPayPartialDecision;
  readonly sentAt: string;
  readonly responseCode: string | null;
  readonly rejectedAt?: string;
  readonly unknownAt?: string;
  readonly receivedRial?: string;
  readonly retryAt?: string;
}

export interface TetraPayProductionAttempt {
  readonly paymentId: string;
  readonly paymentCode: string | null;
  readonly token: string | null;
  readonly orderId: string;
  readonly amountRial: bigint;
  readonly evidence: TetraPayEvidence | null;
  readonly walletTopup: boolean;
  readonly pending: boolean;
  readonly expiresAt: Date | null;
  readonly partialRequest: TetraPayPartialRequest | null;
}

export interface TetraPayWebhookDeliveryStore {
  recordDelivery(
    scope: TenantContext,
    environment: TetraPayEnvironment,
    eventId: string,
    at: Date,
    tx: unknown,
  ): Promise<boolean>;
}

export interface TetraPayRepository extends TetraPayWebhookDeliveryStore {
  settings(
    scope: TenantContext,
    tx?: unknown,
  ): Promise<{ environment: TetraPayEnvironment; perPaymentWebhook: boolean } | null>;
  /** Serializes creates with an operator changing the mode, using the same row as checkout. */
  lockSettings(
    scope: TenantContext,
    tx: unknown,
  ): Promise<{ environment: TetraPayEnvironment; perPaymentWebhook: boolean } | null>;
  setSettings(
    scope: TenantContext,
    settings: { environment: TetraPayEnvironment; perPaymentWebhook: boolean },
    at: Date,
    tx: unknown,
  ): Promise<void>;
  activeBots(scope: TenantContext): Promise<readonly { id: string; username: string }[]>;
  newSandbox(scope: TenantContext, attempt: SandboxAttempt, tx: unknown): Promise<void>;
  sandbox(scope: TenantContext, id: string, tx?: unknown): Promise<SandboxAttempt | null>;
  sandboxOfOrder(
    scope: TenantContext,
    orderId: string,
    tx: unknown,
  ): Promise<SandboxAttempt | null>;
  recentSandbox(scope: TenantContext): Promise<readonly SandboxAttempt[]>;
  dueSandbox(scope: TenantContext, now: Date): Promise<string | null>;
  updateSandbox(
    scope: TenantContext,
    id: string,
    patch: Partial<
      Pick<
        SandboxAttempt,
        | 'state'
        | 'providerToken'
        | 'paymentUrl'
        | 'botPaymentUrl'
        | 'evidence'
        | 'errorCode'
        | 'nextCheckAt'
        | 'claimedUntil'
        | 'decisionId'
        | 'decision'
      >
    >,
    tx: unknown,
  ): Promise<void>;
  takeSandboxCall(scope: TenantContext, now: Date, tx: unknown): Promise<boolean>;
  delaySandboxCalls(scope: TenantContext, retryAt: Date, tx: unknown): Promise<void>;
  production(
    scope: TenantContext,
    id: string,
    tx?: unknown,
  ): Promise<TetraPayProductionAttempt | null>;
  recentUnderpayments(scope: TenantContext): Promise<readonly TetraPayProductionAttempt[]>;
  setProductionDecision(
    scope: TenantContext,
    id: string,
    request: TetraPayPartialRequest,
    tx: unknown,
  ): Promise<void>;
}
