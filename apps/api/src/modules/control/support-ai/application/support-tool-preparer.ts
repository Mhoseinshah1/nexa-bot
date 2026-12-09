import {
  SUPPORT_AI_PAYMENT_CHECK_WINDOW_DAYS,
  SUPPORT_AI_TEMPLATE_KEYS,
  type BusinessOutboundButton,
  type Clock,
  type ScopeContext,
  type SupportAiActionKind,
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
} from '../domain/actions.js';
import { isReadOnlyRefundQuestion } from '../domain/auto-reply-guards.js';
import {
  asksForOlderPayments,
  newPaymentChoice,
  type PaymentChoice,
} from '../domain/payment-choice.js';
import type { SupportAiToolReader } from './support-ai-tools.js';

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
  ): Promise<PreparedTool | null> {
    const reader = this.deps.reader;
    if (reader === undefined) return null;
    const keys = SUPPORT_AI_TEMPLATE_KEYS;
    switch (plan.kind) {
      case 'subscription_link': {
        if (customerId === null) return null;
        const subscription = await reader.subscriptionOf(scope, customerId, plan.serviceId, tx);
        if (subscription === null) return null;
        if (subscription.link !== null) {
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
        // R11 A4 «فقط فایل»: never the link — the bot's service card, where «فایل‌ها» sends them.
        if (!subscription.filesOnly || botUsername === null) return null;
        const extra = await this.render(
          scope,
          keys.filesInBot,
          { service: subscription.username },
          tx,
        );
        const button = await this.button(
          scope,
          keys.buttonServiceInBot,
          {
            url: deepLinkUrl(botUsername, 'service', plan.serviceId),
          },
          tx,
        );
        if (extra === null || button === null) return null;
        return {
          toolAction: 'SEND_SUBSCRIPTION_LINK',
          extra,
          validated: false,
          allowLinks: [],
          button,
          linkSent: { serviceId: plan.serviceId, username: subscription.username, link: null },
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
    let extra = needsReference
      ? await this.paymentReferencePrompt(scope, listChoices ? payments : [], tx)
      : payments.length === 0
        ? await this.render(scope, keys.paymentStatusNone, {}, tx)
        : await this.paymentLines(scope, payments, tx);
    if (extra === null) return null;
    if (listChoices && olderAfter !== null) {
      const older = await this.render(scope, keys.paymentOlderChoices, {}, tx);
      if (older === null) return null;
      extra = `${extra}\n${older}`;
    }
    if (refundInquiry && !selectionChanged && selected !== undefined && !selected.refunds?.length) {
      const noRefund = await this.render(scope, keys.paymentRefundNone, {}, tx);
      if (noRefund === null) return null;
      extra = `${extra}\n${noRefund}`;
    }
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
        offer: listChoices
          ? newPaymentChoice(
              customerId,
              payments.flatMap(({ code, paymentId }) => (code === null ? [] : [paymentId])),
              refundInquiry,
              this.deps.clock.now(),
              olderAfter,
              choice?.expiresAt,
            )
          : null,
      },
      validated: false,
      allowLinks: [],
      button: null,
      linkSent: null,
    };
  }

  /** An owned exact-match status only, rechecked under the finance reader's locks. */
  async prepareOwnedStatusForHandoff(
    scope: ScopeContext,
    customerId: string,
    statusQuestion: string,
    tx: TransactionScope,
  ): Promise<string | null> {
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
      !confirmed.paymentStatus.selectionChanged
      ? confirmed.extra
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
