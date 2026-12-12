import type { ScopeContext } from '@nexa/contracts';
import type { PaymentCheckFact } from '../domain/actions.js';

export type PaymentCheckLookup =
  | Date
  | { readonly code: string }
  | { readonly paymentId: string }
  | { readonly since: Date; readonly beforePaymentId?: string };

/**
 * Phase 4 PR-3 — the support AI's read-only tools: the ports the automatic-reply service reads
 * through. Every method is a READ that takes the customer id from the CONVERSATION row (never
 * from the model or the message), puts the tenant and that customer in its WHERE, and returns
 * only what the customer may be told. None performs a change.
 */
export interface SupportAiToolReader {
  /**
   * One of THIS customer's services, by the id the server resolved from a payload alias:
   * its panel username, and the subscription link «سرویس‌های من» would show — null when the
   * service is not deliverable (no link yet, terminated) — or `filesOnly` when its panel is set
   * to «فقط فایل، بدون لینک ساب» (then the link is never returned). Null when the service is
   * not this customer's.
   */
  subscriptionOf(
    scope: ScopeContext,
    customerId: string,
    serviceId: string,
    tx?: unknown,
    lock?: boolean,
  ): Promise<{
    readonly username: string;
    readonly link: string | null;
    readonly filesOnly: boolean;
  } | null>;

  /** Require the customer to pick a service when their link request does not name one uniquely. */
  needsSubscriptionChoice(
    scope: ScopeContext,
    customerId: string,
    proposedServiceId: string,
    referenceDigest: string | null,
    tx?: unknown,
    lock?: boolean,
  ): Promise<boolean>;

  /** Serialize final support-link enqueue with refund writers on this owned payment. */
  lockPaymentForDelivery(
    scope: ScopeContext,
    customerId: string,
    paymentId: string,
    tx: unknown,
  ): Promise<boolean>;

  /** An exact owned public code, or a bounded recent list starting at the supplied date. */
  paymentsForCheck(
    scope: ScopeContext,
    customerId: string,
    lookup: PaymentCheckLookup,
    tx?: unknown,
  ): Promise<readonly PaymentCheckFact[]>;

  /** Whether the trial's deep link may be offered to this customer (the claim's own rule). */
  trialEligible(scope: ScopeContext, customerId: string): Promise<boolean>;

  /** The category a catalogue plan is listed under; null for none. */
  categoryOfProduct(scope: ScopeContext, productId: string): Promise<string | null>;
}

/** The three owner switches PR-3 reads (Web Admin, settings page, support group). */
export interface SupportAiToolSettings {
  read(
    scope: ScopeContext,
    tx?: unknown,
    lockActions?: boolean,
  ): Promise<{
    /** `support.ai.actions_enabled` (default off). */
    readonly actions: boolean;
    /** `support.ai.label_enabled` (default off). */
    readonly label: boolean;
    /** `support.ai.feedback_enabled` (default on; read only with `actions`). */
    readonly feedback: boolean;
    /** A deterministic invitation on an existing eligible automatic support thread. */
    readonly followupInvite?: boolean;
    readonly paymentSelection?: boolean;
    /** Write and verify exact financial evidence only after the compatible reader release. */
    readonly paymentDispatchChecks?: boolean;
    /** Write and send the guarded service proof only after its reader rollout. */
    readonly serviceDispatchChecks?: boolean;
  }>;
}

/** Everything off: what a deployment without the PR-3 wiring behaves as. */
export const SUPPORT_AI_TOOLS_OFF = { actions: false, label: false, feedback: false } as const;
