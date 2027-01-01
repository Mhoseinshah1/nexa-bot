import { incidentMessageKey } from '../../../commerce/support-context/domain/incident-messages.js';
import {
  subscriptionReferenceDigest,
  subscriptionServiceProof,
  type SubscriptionServiceProof,
} from '../domain/payment-dispatch-proof.js';
import {
  SUPPORT_AI_PAYMENT_CHECK_WINDOW_DAYS,
  SUPPORT_AI_TEMPLATE_KEYS,
  type BusinessOutboundButton,
  type Clock,
  type ScopeContext,
  type SupportAiActionKind,
  type SupportAiDecision,
  type SupportTroubleshootingReplyKind,
} from '@nexa/contracts';
import { appearanceFallbackText } from '../../../commerce/messaging/application/appearance-render.js';
import type { TemplateResolver } from '../../templates/application/template-resolver.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  PAYMENT_CHECK_SUMMARY_WORDS,
  deepLinkUrl,
  paymentReferencesFrom,
  type ActionPlan,
  type PaymentCheckFact,
  type PaymentReferenceSelection,
  subscriptionRequestFrom,
} from '../domain/actions.js';
import { isReadOnlyRefundQuestion } from '../domain/auto-reply-guards.js';
import {
  asksForOlderPayments,
  newPaymentChoice,
  unexpiredPaymentChoice,
  type PaymentChoice,
} from '../domain/payment-choice.js';
import type { SupportAiToolReader } from './support-ai-tools.js';
import type {
  PaymentStatusProof,
  PaymentReviewAtDispatch,
} from '../domain/payment-dispatch-proof.js';
import { checkOutputPolicy, outputPolicyAllowanceFromContext } from '../domain/output-policy.js';

/** Phase 4 PR-3: what a tool adds to one reply, prepared before the enqueue. */
export interface PreparedTool {
  readonly toolAction: Exclude<SupportAiActionKind, 'NONE'>;
  /** Server text placed under the model's reply (a link, payment lines); never the model's. */
  readonly extra: string | null;
  /** Server-side evidence retained for the final transactional status read. */
  readonly paymentStatus?: {
    readonly customerId: string;
    readonly paymentId: string | null;
    readonly overdueSummary: string | null;
    readonly selectionChanged: boolean;
    readonly needsReference: boolean;
    readonly refundInquiry: boolean;
    readonly offer: PaymentChoice | null;
  };
  /** Whether `extra` goes through the output validator with the reply (a subscription link). */
  readonly validated: boolean;
  /** The authenticated Bot list is presented without any model text or selected service. */
  readonly serviceChoice?: true;
  /** The links the validator may let through for THIS reply: the customer's own link only. */
  readonly allowLinks: readonly string[];
  readonly button: BusinessOutboundButton | null;
  /** A subscription link or files button sent: re-read in the enqueue, and logged. */
  readonly linkSent: {
    readonly serviceId: string;
    readonly username: string;
    readonly link: string | null;
  } | null;
}

/** Phase 4 PR-3: the label of each deep link's button. */
const DEEP_LINK_LABELS: Readonly<Record<SupportAiActionKind, string>> = {
  NONE: SUPPORT_AI_TEMPLATE_KEYS.buttonOpenBot,
  SEND_SUBSCRIPTION_LINK: SUPPORT_AI_TEMPLATE_KEYS.buttonServiceInBot,
  PAYMENT_STATUS: SUPPORT_AI_TEMPLATE_KEYS.buttonOpenBot,
  BUY: SUPPORT_AI_TEMPLATE_KEYS.buttonBuy,
  RENEW: SUPPORT_AI_TEMPLATE_KEYS.buttonRenew,
  ADD_TRAFFIC: SUPPORT_AI_TEMPLATE_KEYS.buttonAddTraffic,
  ADD_TIME: SUPPORT_AI_TEMPLATE_KEYS.buttonAddTime,
  CHANGE_LOCATION: SUPPORT_AI_TEMPLATE_KEYS.buttonChangeLocation,
  TRIAL: SUPPORT_AI_TEMPLATE_KEYS.buttonTrial,
  ROTATE_LINK: SUPPORT_AI_TEMPLATE_KEYS.buttonRotate,
  WALLET_TOPUP: SUPPORT_AI_TEMPLATE_KEYS.buttonTopup,
};

/**
 * The ONE place a planned tool becomes text and a button (Phase 4 PR-3, shared by PR-4): the
 * Business auto-reply service and the ticket service both call it, so a ticket reply can never
 * read a service or payment by any rule but the Business chat's. It reads only through the
 * tool reader (tenant and customer in every WHERE) with the customer id the CALLER took from its
 * own conversation or ticket row, never from the model.
 */
export class SupportToolPreparer {
  constructor(
    private readonly deps: {
      readonly reader?: SupportAiToolReader;
      readonly templates?: Pick<TemplateResolver, 'render'>;
      readonly clock: Clock;
    },
  ) {}

  async prepareIncidentReply(scope: ScopeContext, decision: SupportAiDecision) {
    // A public message entered and confirmed on the incident is itself the source.
    // Built-in notices, in contrast, must resolve through the tenant's catalogue.
    const key = incidentMessageKey(decision.replyText);
    if (!key) return decision;
    const rendered = await this.render(scope, key);
    // An override cannot replace approved evidence with an unreviewed live claim,
    // a payment assertion, or an instruction to disclose private information.
    if (rendered !== decision.replyText) return null;
    return { ...decision, replyText: rendered };
  }

  async prepareTroubleshootingReply(
    scope: ScopeContext,
    kind: SupportTroubleshootingReplyKind,
    botUsername: string | null,
    ticket: boolean,
  ): Promise<{
    readonly decision: SupportAiDecision;
    readonly button: BusinessOutboundButton | null;
  } | null> {
    const keys: Record<SupportTroubleshootingReplyKind, string> = {
      CHOOSE_SERVICE: 'bot.support.ai_diagnostic_choose',
      PLATFORM: 'bot.support.ai_diagnostic_platform',
      APP: 'bot.support.ai_diagnostic_app',
      SYMPTOM: 'bot.support.ai_diagnostic_symptom',
      ERROR_TEXT: 'bot.support.ai_diagnostic_error',
      EXPIRED: 'bot.support.ai_diagnostic_expired',
      EXHAUSTED: 'bot.support.ai_diagnostic_exhausted',
      PENDING: 'bot.support.ai_diagnostic_pending',
      ACCOUNT_UNVERIFIED: 'bot.support.ai_diagnostic_account_unverified',
    };
    const text = await this.render(scope, keys[kind]);
    if (text === null) return null;
    const needsList = kind === 'CHOOSE_SERVICE' || kind === 'EXPIRED' || kind === 'EXHAUSTED';
    const url =
      needsList && botUsername !== null ? deepLinkUrl(botUsername, 'services', null) : null;
    if (needsList && url === null) return null;
    const openInBot =
      ticket && url !== null
        ? await this.render(scope, 'bot.ticket.ai_open_in_bot', { link: url })
        : null;
    if (ticket && url !== null && openInBot === null) return null;
    const button =
      !ticket && url !== null
        ? await this.button(scope, SUPPORT_AI_TEMPLATE_KEYS.buttonOpenBot, { url })
        : null;
    if (!ticket && url !== null && button === null) return null;
    const replyText =
      openInBot === null
        ? text
        : `${text}

${openInBot}`;
    if (
      !checkOutputPolicy(
        replyText,
        outputPolicyAllowanceFromContext(null, {
          links: url === null ? [] : [url],
        }),
        this.deps.clock.now(),
      ).ok
    )
      return null;
    return {
      button,
      decision: {
        decision:
          kind === 'EXPIRED' || kind === 'EXHAUSTED' || kind === 'PENDING'
            ? 'REPLY'
            : 'ASK_CLARIFYING_QUESTION',
        topic: 'CONNECTION_TROUBLESHOOTING',
        replyText,
        confidence: 'HIGH',
        factRefs: [],
        knowledgeRefs: [],
        ticketAction: 'NONE',
        summary: '',
        intent: '',
      },
    };
  }

  async prepareCustomerTool(
    scope: ScopeContext,
    customerId: string | null,
    plan: Exclude<ActionPlan, { kind: 'none' } | { kind: 'refused' }>,
    botUsername: string | null,
    customerText: string | null,
    delivery: 'INLINE' | 'BOT_SERVICE' = 'INLINE',
  ): Promise<PreparedTool | null> {
    return this.prepare(
      scope,
      customerId,
      plan,
      botUsername,
      customerText,
      undefined,
      delivery,
      true,
    );
  }

  private async prepareSubscriptionMenu(
    scope: ScopeContext,
    botUsername: string | null,
    tx?: TransactionScope,
  ): Promise<PreparedTool | null> {
    if (botUsername === null) return null;
    const extra = await this.render(scope, SUPPORT_AI_TEMPLATE_KEYS.chooseSubscription, {}, tx);
    const button = await this.button(
      scope,
      SUPPORT_AI_TEMPLATE_KEYS.buttonOpenBot,
      {
        url: deepLinkUrl(botUsername, 'services', null),
      },
      tx,
    );
    if (extra === null || button === null) return null;
    return {
      toolAction: 'SEND_SUBSCRIPTION_LINK',
      extra,
      button,
      serviceChoice: true,
      validated: true,
      allowLinks: [],
      linkSent: null,
    };
  }

  subscriptionDispatchProof(
    customerId: string | null,
    tool: PreparedTool | null | undefined,
    customerText: string | null,
  ): SubscriptionServiceProof | null {
    if (customerId === null || tool?.toolAction !== 'SEND_SUBSCRIPTION_LINK') return null;
    if (tool.serviceChoice === true)
      return { version: 1, kind: 'SUBSCRIPTION_OPTIONS', customerId };
    const request = subscriptionRequestFrom(customerText);
    return tool.linkSent === null || request === null
      ? null
      : subscriptionServiceProof(
          customerId,
          tool.linkSent,
          subscriptionReferenceDigest(request.reference),
        );
  }

  async subscriptionChoiceStillCurrent(
    scope: ScopeContext,
    proof: SubscriptionServiceProof,
    tx: TransactionScope,
  ): Promise<boolean> {
    return (
      proof.kind === 'SUBSCRIPTION_OPTIONS' ||
      (await this.deps.reader?.needsSubscriptionChoice(
        scope,
        proof.customerId,
        proof.serviceId,
        proof.referenceDigest,
        tx,
        true,
      )) === false
    );
  }

  async subscriptionStillCurrent(
    scope: ScopeContext,
    customerId: string | null,
    proof: SubscriptionServiceProof,
    tx: TransactionScope,
  ): Promise<boolean> {
    if (customerId === null || customerId !== proof.customerId) return false;
    if (proof.kind === 'SUBSCRIPTION_OPTIONS') return true;
    const subscription = await this.deps.reader?.subscriptionOf(
      scope,
      customerId,
      proof.serviceId,
      tx,
      true,
    );
    if (subscription == null || (subscription.link === null && !subscription.filesOnly))
      return false;
    const current = subscriptionServiceProof(
      customerId,
      {
        serviceId: proof.serviceId,
        username: subscription.username,
        link: subscription.link,
      },
      proof.referenceDigest,
    );
    return current.contentHash === proof.contentHash;
  }

  /** A template rendered for the customer, or null when it cannot render (or is empty). */
  async render(
    scope: ScopeContext,
    key: string,
    values: Readonly<Record<string, string>> = {},
    tx?: TransactionScope,
  ): Promise<string | null> {
    try {
      const text = await this.deps.templates?.render(
        scope,
        key as Parameters<TemplateResolver['render']>[1],
        values,
        undefined,
        tx,
      );
      if (text === undefined) return null;
      // A plain-text message: every Appearance marker ({icon:…}) as its emoji.
      const plain = appearanceFallbackText(text).trim();
      return plain === '' ? null : plain;
    } catch {
      return null;
    }
  }

  /** A button whose label is a template; null when the label cannot render. */
  async button(
    scope: ScopeContext,
    labelKey: string,
    target: { readonly url: string } | { readonly callbackData: string },
    tx?: TransactionScope,
  ): Promise<BusinessOutboundButton | null> {
    const label = await this.render(scope, labelKey, {}, tx);
    if (label === null) return null;
    return {
      label: label.slice(0, 64),
      url: 'url' in target ? target.url : null,
      callbackData: 'callbackData' in target ? target.callbackData : null,
    };
  }

  /**
   * What one planned tool adds to the reply, read now — or null when it cannot be given (the
   * service has no link, the customer is not eligible for a trial, a label cannot render): the
   * caller treats that as a refused target (`tool_scope`).
   */
  async prepare(
    scope: ScopeContext,
    customerId: string | null,
    plan: Exclude<ActionPlan, { kind: 'none' } | { kind: 'refused' }>,
    botUsername: string | null,
    customerText: string | null = null,
    tx?: TransactionScope,
    subscriptionDelivery: 'INLINE' | 'BOT_SERVICE' = 'INLINE',
    requireCustomerChoice = false,
  ): Promise<PreparedTool | null> {
    const reader = this.deps.reader;
    if (reader === undefined) return null;
    const keys = SUPPORT_AI_TEMPLATE_KEYS;
    switch (plan.kind) {
      case 'subscription_link': {
        if (customerId === null) return null;
        const subscription = await reader.subscriptionOf(scope, customerId, plan.serviceId, tx);
        if (subscription === null) return null;
        if (requireCustomerChoice) {
          const request = subscriptionRequestFrom(customerText);
          if (
            request === null ||
            (await reader.needsSubscriptionChoice(
              scope,
              customerId,
              plan.serviceId,
              subscriptionReferenceDigest(request.reference),
              tx,
            ))
          )
            return this.prepareSubscriptionMenu(scope, botUsername, tx);
        }

        if (subscription.link !== null && subscriptionDelivery === 'INLINE') {
          const extra = await this.render(
            scope,
            keys.subscriptionLink,
            {
              service: subscription.username,
              link: subscription.link,
            },
            tx,
          );
          if (extra === null) return null;
          return {
            toolAction: 'SEND_SUBSCRIPTION_LINK',
            extra,
            validated: true,
            allowLinks: [subscription.link],
            button: null,
            linkSent: {
              serviceId: plan.serviceId,
              username: subscription.username,
              link: subscription.link,
            },
          };
        }
        // A ticket transcript is permanent. Its route can reauthorize the
        // customer in the bot without persisting the subscription credential.
        // Files-only panels use that same route in every channel.
        if ((subscription.link === null && !subscription.filesOnly) || botUsername === null)
          return null;
        const extra = subscription.filesOnly
          ? await this.render(scope, keys.filesInBot, { service: subscription.username }, tx)
          : null;
        const button = await this.button(
          scope,
          keys.buttonServiceInBot,
          {
            url: deepLinkUrl(botUsername, 'service', plan.serviceId),
          },
          tx,
        );
        if ((subscription.filesOnly && extra === null) || button === null) return null;
        return {
          toolAction: 'SEND_SUBSCRIPTION_LINK',
          extra,
          validated: false,
          allowLinks: [],
          button,
          linkSent: {
            serviceId: plan.serviceId,
            username: subscription.username,
            link: subscription.link,
          },
        };
      }
      case 'payment_status':
        return this.preparePaymentStatus(scope, customerId, customerText);
      case 'deep_link': {
        if (botUsername === null) return null;
        let flow = plan.flow;
        let id = plan.id;
        if (plan.trialCheck === true) {
          if (customerId === null || !(await reader.trialEligible(scope, customerId))) return null;
        }
        if (plan.productId !== undefined) {
          const category = await reader.categoryOfProduct(scope, plan.productId);
          if (category !== null) {
            flow = 'category';
            id = category;
          }
        }
        const button = await this.button(scope, DEEP_LINK_LABELS[plan.action], {
          url: deepLinkUrl(botUsername, flow, id),
        });
        if (button === null) return null;
        return {
          toolAction: plan.action as Exclude<SupportAiActionKind, 'NONE'>,
          extra: null,
          validated: false,
          allowLinks: [],
          button,
          linkSent: null,
        };
      }
      case 'open_bot': {
        if (botUsername === null) return null;
        const button = await this.button(scope, SUPPORT_AI_TEMPLATE_KEYS.buttonOpenBot, {
          url: deepLinkUrl(botUsername, null, null),
        });
        if (button === null) return null;
        return {
          toolAction: plan.action as Exclude<SupportAiActionKind, 'NONE'>,
          extra: null,
          validated: false,
          allowLinks: [],
          button,
          linkSent: null,
        };
      }
    }
  }

  async preparePaymentStatus(
    scope: ScopeContext,
    customerId: string | null,
    customerText: string | null,
    tx?: TransactionScope,
    expectedPaymentId?: string | null,
    choice?: PaymentChoice,
    allowSelection = false,
    includeFulfillment = false,
  ): Promise<PreparedTool | null> {
    if (customerId === null || this.deps.reader === undefined) return null;
    if (choice !== undefined && (!allowSelection || choice.customerId !== customerId)) return null;
    if (
      choice === undefined &&
      paymentReferencesFrom(customerText, { referenceOnly: true }).codes.length > 0
    )
      return null;
    const paging = choice !== undefined && asksForOlderPayments(customerText);
    if (paging && choice.olderAfter == null) return null;
    const selection = paymentReferencesFrom(customerText, { referenceOnly: choice !== undefined });
    const pageRead = paging || (choice === undefined && !selection.supplied);
    const readPayments = async () => {
      if (pageRead) {
        return this.deps.reader!.paymentsForCheck(
          scope,
          customerId,
          {
            since: this.checkSince(),
            ...(paging && choice.olderAfter != null ? { beforePaymentId: choice.olderAfter } : {}),
          },
          tx,
        );
      }
      if (choice !== undefined && selection.codes.length !== 1) return [];
      const found = await this.paymentsForSelection(scope, customerId, selection, tx);
      return choice === undefined
        ? found
        : found.length === 1 && choice.paymentIds.includes(found[0]!.paymentId)
          ? found
          : [];
    };
    let payments = await readPayments();
    if (
      tx !== undefined &&
      expectedPaymentId != null &&
      payments[0]?.paymentId === expectedPaymentId &&
      payments.length === 1
    ) {
      payments = (await this.deps.reader.lockPaymentForDelivery(
        scope,
        customerId,
        expectedPaymentId,
        tx,
      ))
        ? await readPayments()
        : [];
    }
    const olderAfter = payments.length > 5 ? (payments[4]?.paymentId ?? null) : null;
    if (pageRead) payments = payments.slice(0, 5);
    const selected = !paging && payments.length === 1 ? payments[0] : undefined;
    const selectedId = selected?.paymentId ?? null;
    const selectionChanged = expectedPaymentId !== undefined && expectedPaymentId !== selectedId;
    const keys = SUPPORT_AI_TEMPLATE_KEYS;
    const refundInquiry = choice?.refundInquiry ?? isReadOnlyRefundQuestion(customerText);
    const ambiguous = paging || (!selection.supplied && payments.length > 1);
    const listChoices = allowSelection && !selectionChanged && ambiguous;
    const needsReference =
      selectionChanged ||
      ambiguous ||
      ((selection.supplied || refundInquiry) && payments.length !== 1);
    const options = includeFulfillment ? payments.filter(({ code }) => code !== null) : payments;
    const offer = listChoices
      ? newPaymentChoice(
          customerId,
          options.flatMap(({ code, paymentId }) => (code === null ? [] : [paymentId])),
          refundInquiry,
          this.deps.clock.now(),
          olderAfter,
          choice?.expiresAt,
        )
      : null;
    const extra = needsReference
      ? await this.paymentOptionsBody(
          scope,
          listChoices ? options : [],
          listChoices && (includeFulfillment ? offer?.olderAfter != null : olderAfter !== null),
          tx,
        )
      : payments.length === 0
        ? await this.render(scope, keys.paymentStatusNone, {}, tx)
        : await this.exactPaymentLines(scope, selected, refundInquiry, includeFulfillment, tx);
    if (extra === null) return null;
    const estimate = selected?.reviewEstimate;
    const waitedMs = this.reviewWaitMs(estimate?.startedAt);
    const lapsed = selected?.lapsedTonPaysReview;
    let overdueSummary: string | null = null;
    if (!selectionChanged) {
      if (estimate !== undefined && waitedMs !== null && waitedMs > estimate.minutes * 60_000) {
        overdueSummary = `${estimate.startedAt.toISOString()} · ${estimate.minutes} min · ${extra}`;
      } else if (lapsed !== undefined && lapsed.until <= this.deps.clock.now()) {
        overdueSummary = `${lapsed.startedAt.toISOString()} · ${lapsed.until.toISOString()} · ${extra}`;
      }
    }
    return {
      toolAction: 'PAYMENT_STATUS',
      extra,
      paymentStatus: {
        customerId,
        paymentId: selectedId,
        overdueSummary,
        selectionChanged,
        needsReference,
        refundInquiry,
        offer,
      },
      validated: false,
      allowLinks: [],
      button: null,
      linkSent: null,
    };
  }

  /** Reconstruct the owned facts under the payment/service lock at the actual send stamp. */
  async paymentStatusAtDispatch(
    scope: ScopeContext,
    customerId: string | null,
    proof: PaymentStatusProof,
    storedChoice: unknown,
    tx: TransactionScope,
  ): Promise<{ readonly text: string } | { readonly review: PaymentReviewAtDispatch } | null> {
    const reader = this.deps.reader;
    if (reader === undefined || customerId === null || customerId !== proof.customerId) return null;
    if (proof.kind === 'PAYMENT_OPTIONS') {
      const offer = unexpiredPaymentChoice(storedChoice, customerId, this.deps.clock.now());
      if (offer === null) return null;
      const ids = [
        ...new Set([...offer.paymentIds, ...(offer.olderAfter == null ? [] : [offer.olderAfter])]),
      ].sort();
      const facts: PaymentCheckFact[] = [];
      for (const paymentId of ids) {
        if (!(await reader.lockPaymentForDelivery(scope, customerId, paymentId, tx))) return null;
      }
      for (const paymentId of offer.paymentIds) {
        const [payment] = await reader.paymentsForCheck(scope, customerId, { paymentId }, tx);
        if (payment?.paymentId !== paymentId || payment.code === null) return null;
        facts.push(payment);
      }
      if (unexpiredPaymentChoice(offer, customerId, this.deps.clock.now()) === null) return null;
      const text = await this.paymentOptionsBody(scope, facts, offer.olderAfter != null, tx);
      return text === null ? null : { text };
    }
    if (!(await reader.lockPaymentForDelivery(scope, customerId, proof.paymentId, tx))) return null;
    const matches = await reader.paymentsForCheck(
      scope,
      customerId,
      { paymentId: proof.paymentId },
      tx,
    );
    const [payment] = matches;
    if (matches.length !== 1 || payment?.paymentId !== proof.paymentId) return null;
    const estimate = payment.reviewEstimate;
    const waitedMs = this.reviewWaitMs(estimate?.startedAt);
    const lapsed = payment.lapsedTonPaysReview;
    if (
      (estimate !== undefined && waitedMs !== null && waitedMs > estimate.minutes * 60_000) ||
      (lapsed !== undefined && lapsed.until <= this.deps.clock.now())
    ) {
      return {
        review: {
          reason: 'TONPAYS_REVIEW_OVERDUE',
          paymentCode: payment.code,
          reviewStartedAt: (estimate?.startedAt ?? lapsed?.startedAt)?.toISOString() ?? null,
          reviewExpectedMinutes: estimate?.minutes ?? null,
          reviewUntil: lapsed?.until.toISOString() ?? null,
        },
      };
    }
    if (payment.provisioningState === 'UNRECONCILED' && proof.kind === 'PAYMENT_STATUS') {
      return {
        review: {
          reason: 'PROVISIONING_UNRECONCILED',
          paymentCode: payment.code,
          reviewStartedAt: null,
          reviewExpectedMinutes: null,
          reviewUntil: null,
        },
      };
    }
    const text = await this.exactPaymentLines(
      scope,
      payment,
      proof.kind === 'REFUND_STATUS',
      true,
      tx,
    );
    return text === null ? null : { text };
  }

  private async exactPaymentLines(
    scope: ScopeContext,
    payment: PaymentCheckFact | undefined,
    refundInquiry: boolean,
    includeFulfillment: boolean,
    tx?: TransactionScope,
  ): Promise<string | null> {
    if (payment === undefined) return null;
    const primary = await this.paymentLines(scope, [payment], tx);
    if (primary === null) return null;
    const lines = [primary];
    const keys = SUPPORT_AI_TEMPLATE_KEYS;
    if (refundInquiry && !payment.refunds?.length) {
      const noRefund = await this.render(scope, keys.paymentRefundNone, {}, tx);
      if (noRefund === null) return null;
      lines.push(noRefund);
    }
    if (!includeFulfillment) return lines.join('\n');
    const provisionKey =
      payment.provisioningState === 'PENDING_PROVISION'
        ? keys.paymentProvisioningPending
        : payment.provisioningState === 'UNRECONCILED'
          ? keys.paymentProvisioningUnreconciled
          : null;
    if (provisionKey !== null) {
      const state = await this.render(scope, provisionKey, {}, tx);
      if (state !== null) lines.push(state);
    }
    if (
      payment.delivered !== null &&
      !refundInquiry &&
      checkOutputPolicy(
        payment.delivered.username,
        outputPolicyAllowanceFromContext(null),
        this.deps.clock.now(),
      ).ok
    ) {
      const service = await this.render(
        scope,
        keys.paymentProvisionedStatus,
        {
          code: payment.code ?? PAYMENT_CHECK_SUMMARY_WORDS.noCode,
          service: payment.delivered.username,
        },
        tx,
      );
      if (service !== null) lines.push(service);
      if (
        payment.purchase !== undefined &&
        checkOutputPolicy(
          payment.purchase.plan,
          outputPolicyAllowanceFromContext(null),
          this.deps.clock.now(),
        ).ok
      ) {
        const details = await this.render(scope, keys.paymentPurchaseDetails, payment.purchase, tx);
        if (details !== null) lines.push(details);
      }
      if (payment.telegramDeliveryConfirmed) {
        const delivery = await this.render(scope, keys.paymentTelegramDeliveryConfirmed, {}, tx);
        if (delivery !== null) lines.push(delivery);
      }
    }
    return lines.join('\n');
  }

  /** An owned exact-match status only, rechecked under the finance reader's locks. */
  async prepareOwnedStatusForHandoff(
    scope: ScopeContext,
    customerId: string,
    statusQuestion: string,
    tx: TransactionScope,
  ): Promise<{ readonly body: string; readonly paymentId: string } | null> {
    const selection = paymentReferencesFrom(statusQuestion);
    if (selection.codes.length !== 1) return null;
    const [candidate] = await this.paymentsForSelection(scope, customerId, selection, tx);
    if (candidate === undefined) return null;
    const confirmed = await this.preparePaymentStatus(
      scope,
      customerId,
      statusQuestion,
      tx,
      candidate.paymentId,
    );
    return confirmed?.paymentStatus?.paymentId === candidate.paymentId &&
      !confirmed.paymentStatus.selectionChanged &&
      confirmed.extra !== null
      ? { body: confirmed.extra, paymentId: candidate.paymentId }
      : null;
  }

  /** A supplied reference never falls back to another payment or to a recent list. */
  async paymentsForSelection(
    scope: ScopeContext,
    customerId: string,
    selection: PaymentReferenceSelection,
    tx?: TransactionScope,
  ): Promise<readonly PaymentCheckFact[]> {
    const reader = this.deps.reader;
    if (reader === undefined) return [];
    if (!selection.supplied) {
      return reader.paymentsForCheck(scope, customerId, this.checkSince(), tx);
    }
    const [code] = selection.codes;
    if (selection.codes.length !== 1 || code === undefined) return [];
    return reader.paymentsForCheck(scope, customerId, { code }, tx);
  }

  private reviewWaitMs(startedAt: Date | undefined): number | null {
    if (startedAt === undefined) return null;
    const elapsed = this.deps.clock.now().getTime() - startedAt.getTime();
    return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null;
  }

  /** Render the scoped estimate locally from the recorded acknowledgement. */
  async paymentReviewGuidance(
    scope: ScopeContext,
    payment: PaymentCheckFact,
    tx?: TransactionScope,
  ): Promise<string | null> {
    const estimate = payment.reviewEstimate;
    if (estimate === undefined) return null;
    const elapsed = this.reviewWaitMs(estimate.startedAt);
    if (elapsed === null) return null;
    if (elapsed > estimate.minutes * 60_000) {
      return this.render(scope, SUPPORT_AI_TEMPLATE_KEYS.paymentReviewExceeded, {}, tx);
    }
    return this.render(
      scope,
      SUPPORT_AI_TEMPLATE_KEYS.paymentReviewEstimate,
      {
        minutes: new Intl.NumberFormat('fa-IR').format(estimate.minutes),
      },
      tx,
    );
  }

  async paymentRefundLines(
    scope: ScopeContext,
    payment: PaymentCheckFact,
    tx?: TransactionScope,
  ): Promise<string[]> {
    const lines: string[] = [];
    for (const refund of payment.refunds ?? []) {
      const line = await this.render(
        scope,
        SUPPORT_AI_TEMPLATE_KEYS.paymentRefundStatus,
        refund,
        tx,
      );
      if (line !== null) lines.push(line);
    }
    return lines;
  }

  private async paymentOptionsBody(
    scope: ScopeContext,
    options: readonly PaymentCheckFact[],
    older: boolean,
    tx?: TransactionScope,
  ): Promise<string | null> {
    const prompt = await this.paymentReferencePrompt(scope, options, tx);
    if (prompt === null || !older) return prompt;
    const hint = await this.render(scope, SUPPORT_AI_TEMPLATE_KEYS.paymentOlderChoices, {}, tx);
    return hint === null ? null : `${prompt}\n${hint}`;
  }

  private async paymentReferencePrompt(
    scope: ScopeContext,
    choices: readonly PaymentCheckFact[],
    tx?: TransactionScope,
  ): Promise<string | null> {
    const prompt = await this.render(scope, SUPPORT_AI_TEMPLATE_KEYS.paymentNotFound, {}, tx);
    if (prompt === null || choices.length === 0) return prompt;
    const lines = await this.paymentLines(scope, choices, tx, false);
    return lines === null ? prompt : `${lines}\n${prompt}`;
  }

  /** The customer's payments as status lines (`bot.support.ai_payment_status_line`). */
  private async paymentLines(
    scope: ScopeContext,
    payments: readonly PaymentCheckFact[],
    tx?: TransactionScope,
    includeEvidence = true,
  ): Promise<string | null> {
    const lines: string[] = [];
    for (const payment of payments) {
      const line = await this.render(
        scope,
        SUPPORT_AI_TEMPLATE_KEYS.paymentStatusLine,
        {
          code: payment.code ?? PAYMENT_CHECK_SUMMARY_WORDS.noCode,
          amount: payment.amount,
          state: payment.stateLabel,
          route: payment.route,
        },
        tx,
      );
      if (line === null) return null;
      lines.push(line);
      if (includeEvidence) {
        const guidance = await this.paymentReviewGuidance(scope, payment, tx);
        if (guidance !== null) lines.push(guidance);
        lines.push(...(await this.paymentRefundLines(scope, payment, tx)));
      }
    }
    return lines.join('\n');
  }

  /** Where the payments a check reads begin: `SUPPORT_AI_PAYMENT_CHECK_WINDOW_DAYS` back. */
  checkSince(): Date {
    return new Date(
      this.deps.clock.now().getTime() - SUPPORT_AI_PAYMENT_CHECK_WINDOW_DAYS * 86_400_000,
    );
  }
}
