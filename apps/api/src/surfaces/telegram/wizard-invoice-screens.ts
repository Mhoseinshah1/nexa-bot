import {
  type ActorContext,
  type Clock,
  type BotInstanceId,
  type PaymentId,
  type TelegramWizardStep,
  type TemplateKey,
  type TemplateValues,
  paymentTrackingCode,
  type TenantContext,
} from '@nexa/contracts';
import type {
  CustomerButton,
  CustomerMessenger,
  CustomerSendResult,
  GatewayTerminalEdit,
} from '../../modules/commerce/messaging/application/ports.js';
import { CUSTOMER_NOTIFICATION_INTERVAL_MS } from '../../modules/commerce/messaging/application/customer-notification-loop.js';
import {
  orderScreenReadiness,
  type OrderScreenReadiness,
  type OrderScreenWait,
} from '../../modules/commerce/messaging/application/order-screen-answer.js';
import type { TelegramMessageStateService } from '../../modules/commerce/messaging/application/telegram-message-state.js';
import {
  gatewayInvoiceHasCardTransfer,
  type GatewayInvoiceRecord,
} from '../../modules/commerce/payments/application/gateway-invoice-ports.js';
import type { GatewayCardFacts } from '../../modules/commerce/payments/application/gateway-payment.service.js';
import type { PaymentRecord } from '../../modules/commerce/payments/application/ports.js';
import type { CustomerContactReader } from '../../modules/commerce/provisioning/application/ports.js';
import { editSent, gatewayAttemptScreen } from './bot-runtime.js';
import type { InvoiceScreensPort } from './wizard-state.js';

/**
 * R2 (v0.3.5 real-test item 4): the customer's invoice message, edited in place the moment
 * the attempt it shows has moved on — above all, the moment its provider invoice is READY,
 * so the payment link appears without a tap on «🔄 بررسی وضعیت پرداخت».
 *
 * Called by the gateway worker after it committed an outcome, and by the turn that has just
 * put the loading screen on the message. Both render through `gatewayAttemptScreen` — the
 * one screen function the turn uses too — from the COMMITTED attempt, and both reach the
 * message only through ONE conditional move (`moveAll`): exactly one caller wins each
 * message, and only the winner edits it. That is the whole race argument:
 *
 *   - the turn lands its loading screen at `INVOICE_LOADING`, which no move here names, and
 *     only once its loading edit has been asked for does it mark the message
 *     `INVOICE_PENDING` and call this. So a worker finishing BEFORE the mark — whether
 *     before the turn landed or between its landing and its edit — finds nothing to edit,
 *     and the turn's own call after the mark sees the committed outcome and edits it;
 *   - the worker finishing AFTER the mark wins the move and edits it — after the loading
 *     screen, because the mark follows the loading edit;
 *   - both at once: one move wins, the other moves nothing.
 *
 * A READY invoice replaces only the loading screen (`INVOICE_PENDING`); an END (confirmed,
 * failed, closed, unknown) replaces a showing invoice (`INVOICE`) too, so a message still
 * offering the pay button for an attempt that is over says so.
 *
 * An edit Telegram answers with a 429 was definitely NOT applied: the message still shows
 * the screen it was moved from. That one wizard is moved BACK — conditionally, on the version
 * this move left, so anything that touched it since wins — to the step it came from, whose
 * buttons are what the message still carries. The loading screen and the invoice both carry
 * «🔄 بررسی وضعیت پرداخت», gated from either step, and that tap renders the committed attempt
 * in place: the customer's next tap finishes what the rate limit stopped. Nothing here
 * retries on a timer. An UNKNOWN edit is left moved: Telegram may have applied it.
 *
 * It decides nothing about money and calls no provider. A payment is CONFIRMED only by the
 * inquiry, under the payment's lock, in `PaymentService.confirmGatewayPayment`; this only
 * shows what was committed. The three TonPays rules stay where they are.
 */
export class WizardInvoiceScreens implements InvoiceScreensPort {
  constructor(
    private readonly deps: {
      readonly state: Pick<
        TelegramMessageStateService,
        'moveAll' | 'moveBack' | 'latestForSubject' | 'register' | 'release'
      >;
      readonly payments: {
        findById(scope: TenantContext, id: PaymentId): Promise<PaymentRecord | null>;
      };
      readonly invoices: {
        invoiceForPayment(
          scope: TenantContext,
          paymentId: PaymentId,
        ): Promise<GatewayInvoiceRecord | null>;
        /** TonPays Telegram: the card-change and receipt facts the card screen draws from. */
        cardFactsFor?(
          scope: TenantContext,
          invoice: Pick<GatewayInvoiceRecord, 'paymentId' | 'provider'>,
        ): Promise<GatewayCardFacts | null>;
      };
      readonly messenger: CustomerMessenger;
      readonly clock: Clock;
      /** `SYSTEM_JOB`: this is background presentation work on the customer's behalf. */
      readonly actor: () => ActorContext;
      /**
       * R9 C1: where a NEW message to the customer goes — their chat, and only while they are
       * ACTIVE. Absent: `announce` is `refresh`.
       */
      readonly contacts?: CustomerContactReader;
    },
  ) {}

  /**
   * R9 C1 (the owner's real test: an underpayment produced NO message at all): the customer now
   * owes a NEXT STEP — the remainder of an underpaid invoice, or a refund card for an overpaid
   * one. `refresh` only EDITS the message that still shows the invoice, and an edit is silent;
   * a message the customer navigated away from, or whose wizard moved on, was not edited at all.
   * So the next step goes out as a NEW message (it notifies them), drawn by the same
   * `gatewayAttemptScreen` from the committed attempt, and becomes the payment's invoice screen:
   * the older invoice messages lose their buttons, so exactly
   * one message offers the next step, and later edits land on it.
   *
   * Called by the gateway worker once per new ask (the inquiry decided that under the facts row's
   * lock). Nothing about money is decided here, and the screen's figures are the provider's
   * instructions, never what Nexa settles. When there is nothing to announce (the attempt has
   * moved on, its deadline passed), nowhere to send it (no chat, a blocked customer), or the
   * send did not go out, it falls back to `refresh`: the old behaviour, never less.
   */
  async announce(scope: TenantContext, paymentId: string): Promise<void> {
    const payment = await this.deps.payments.findById(scope, paymentId as PaymentId);
    if (payment === null || payment.method !== 'GATEWAY' || this.deps.contacts === undefined) {
      return this.refresh(scope, paymentId);
    }
    const invoice = await this.deps.invoices.invoiceForPayment(scope, payment.id);
    if (invoice === null) return;
    const facts = (await this.deps.invoices.cardFactsFor?.(scope, invoice)) ?? null;
    const screen = gatewayAttemptScreen(
      { payment, invoice },
      payment.orderId,
      this.deps.clock.now(),
      facts,
    );
    if (screen.key === null || !NEXT_STEP_SCREEN_KEYS.has(screen.key)) {
      return this.refresh(scope, paymentId);
    }
    const lookup = await this.deps.contacts.contactFor(scope, payment.customerId);
    if (lookup.kind !== 'CONTACT') return this.refresh(scope, paymentId);
    const botInstanceId = (invoice.botInstanceId ?? lookup.contact.botInstanceId) as BotInstanceId;
    const sent = await this.deps.messenger.send(scope, {
      chatId: lookup.contact.chatId,
      botInstanceId,
      templateKey: screen.key,
      values: screen.values,
      buttons: screen.buttons,
    });
    if (sent.outcome !== 'DELIVERED' || sent.messageId === undefined) {
      // Not sent (a rate limit, a refusal, a lost answer): the invoice message is edited instead.
      return this.refresh(scope, paymentId);
    }
    // Only the new message offers the next step. Old V2 invoices also stop giving payment instructions.
    await this.retire(
      scope,
      payment.id,
      invoice.provider === 'TONPAYS_V2'
        ? { botInstanceId, reference: paymentTrackingCode(payment) }
        : undefined,
    );
    await this.deps.state.register(scope, this.deps.actor(), {
      ref: { chatId: lookup.contact.chatId, messageId: sent.messageId, botInstanceId },
      landing: {
        kind: payment.orderId === null ? 'TOPUP' : 'ORDER',
        step: 'INVOICE',
        subjectId: payment.orderId,
        paymentId: payment.id,
      },
    });
  }

  /** Retire the payment's older messages once the new next step has been delivered. */
  private async retire(
    scope: TenantContext,
    paymentId: PaymentId,
    replacement?: { readonly botInstanceId: BotInstanceId; readonly reference: string },
  ): Promise<void> {
    const moved = await this.deps.state.moveAll(
      scope,
      this.deps.actor(),
      { paymentId },
      ['INVOICE_PENDING', 'INVOICE'],
      'CLOSED',
    );
    for (const wizard of moved) {
      const target = {
        chatId: wizard.chatId,
        messageId: wizard.messageId,
        botInstanceId: wizard.botInstanceId,
      };
      if (replacement !== undefined && wizard.botInstanceId === replacement.botInstanceId) {
        const edited = await editSent(
          this.deps.messenger,
          scope,
          {
            ...target,
            templateKey: 'bot.payment.tonpays_v2_invoice_replaced',
            values: { reference: replacement.reference },
            buttons: [],
          },
          false,
        ).catch(() => null);
        if (edited?.outcome === 'DELIVERED') continue;
      }
      try {
        await this.deps.messenger.clearButtons?.(scope, target);
      } catch {
        // A tap on an old keyboard still finds the wizard closed.
      }
    }
  }

  async refresh(scope: TenantContext, paymentId: string): Promise<void> {
    await this.refreshPayment(scope, paymentId, false);
  }

  refreshTerminal(scope: TenantContext, paymentId: string): Promise<GatewayTerminalEdit | null> {
    return this.refreshPayment(scope, paymentId, true);
  }

  private async refreshPayment(
    scope: TenantContext,
    paymentId: string,
    terminalOnly: boolean,
  ): Promise<GatewayTerminalEdit | null> {
    const payment = await this.deps.payments.findById(scope, paymentId as PaymentId);
    if (payment === null || payment.method !== 'GATEWAY') return null;
    const failedOrExpired = payment.state === 'FAILED' || payment.state === 'EXPIRED';
    if (terminalOnly && !failedOrExpired) return null;
    const invoice = await this.deps.invoices.invoiceForPayment(scope, payment.id);
    if (invoice === null) return null;
    const facts = (await this.deps.invoices.cardFactsFor?.(scope, invoice)) ?? null;
    const screen = gatewayAttemptScreen(
      { payment, invoice },
      payment.orderId,
      this.deps.clock.now(),
      facts,
    );
    // Still being created: the loading screen stays, and this is called again when it is not.
    if (screen.wizard?.invoicePending === true || screen.key === null) return null;
    const step = screen.wizard?.step ?? 'NOTICE';
    /*
     * A card-transfer attempt (TonPays Telegram, §8.1) changes while it is an INVOICE — a new
     * card, a receipt sent, a review opened — so its INVOICE replaces a showing INVOICE too:
     * the payment message is edited in place rather than left stale.
     */
    const refreshShowingInvoice =
      gatewayInvoiceHasCardTransfer(invoice) || invoice.provider === 'TONPAYS_V2';
    const invoiceSteps: readonly TelegramWizardStep[] =
      step === 'INVOICE' && !refreshShowingInvoice
        ? ['INVOICE_PENDING']
        : ['INVOICE_PENDING', 'INVOICE'];
    // An immediate refresh can die after advancing the wizard but before editing Telegram.
    // The durable notification can repeat that edit on the same message after restart.
    // Process NOTICE first so this pass never picks up a wizard it just advanced.
    const origins = terminalOnly ? (['NOTICE', ...invoiceSteps] as const) : invoiceSteps;
    let result: CustomerSendResult | null = null;
    for (const origin of origins) {
      const moved = await this.deps.state.moveAll(
        scope,
        this.deps.actor(),
        { paymentId: payment.id },
        [origin],
        step,
      );
      for (const wizard of moved) {
        if (
          invoice.provider === 'TONPAYS_V2' &&
          invoice.botInstanceId !== null &&
          wizard.botInstanceId !== invoice.botInstanceId
        )
          continue;
        const edited = await editSent(
          this.deps.messenger,
          scope,
          {
            chatId: wizard.chatId,
            messageId: wizard.messageId,
            botInstanceId: wizard.botInstanceId,
            templateKey: screen.key,
            values: screen.values,
            buttons: screen.buttons,
          },
          false,
        );
        if (failedOrExpired && step === 'NOTICE' && edited.outcome === 'REFUSED') {
          try {
            await this.deps.messenger.clearButtons?.(scope, {
              chatId: wizard.chatId,
              messageId: wizard.messageId,
              botInstanceId: wizard.botInstanceId,
            });
          } catch {
            // Callbacks on the old keyboard still check the attempt state.
          }
        }
        if (result?.outcome !== 'RATE_LIMITED') result = edited;
        if (edited.outcome === 'RATE_LIMITED') {
          await this.deps.state.moveBack(scope, this.deps.actor(), wizard, origin);
        }
      }
    }
    return result === null ? null : { result, templateKey: screen.key, values: screen.values };
  }

  /**
   * FIX-08: whether an order's outcome can be answered on its payment message now, later
   * (`WAIT`), or not at all (`NONE`) — `orderScreenReadiness` over the order's latest screen.
   * A read; nothing moves.
   */
  async orderReadiness(
    scope: TenantContext,
    orderId: string,
    destination: { readonly chatId: string; readonly botInstanceId: BotInstanceId },
    settleMs: number,
    /** R11 A11: `ORDER_END_ANSWER_STEPS` for an ended order; FIX-08's set otherwise. */
    steps?: readonly TelegramWizardStep[],
  ): Promise<OrderScreenReadiness> {
    const latest = await this.deps.state.latestForSubject(scope, orderId);
    const now = this.deps.clock.now();
    const pendingWalletEdit =
      latest?.step === 'CLOSED' &&
      latest.acknowledgedEditVersion === latest.version - 2 &&
      latest.busyUntil !== null &&
      latest.lastUpdateKey !== null;
    const ready = orderScreenReadiness(
      pendingWalletEdit ? { ...latest, busyUntil: null } : latest,
      destination,
      now,
      settleMs,
      steps,
    );
    if (
      ready.kind === 'READY' &&
      (pendingWalletEdit ||
        (latest?.step === 'CLOSED' &&
          latest.acknowledgedEditVersion != null &&
          latest.lastUpdateKey === null &&
          latest.busyUntil !== null))
    ) {
      // The guard elapsed but an issued edit was never acknowledged. Keep any
      // later outcome on a separate message so the earlier edit cannot bury it.
      return { kind: 'NONE' };
    }
    if (ready.kind === 'WAIT' && pendingWalletEdit) {
      // A claim and landing advanced the last acknowledged generation. Recheck
      // after one dispatcher interval so an acknowledgement racing this sweep
      // can make it eligible. Readiness still enforces the full uncertainty guard.
      return {
        kind: 'WAIT',
        until: new Date(
          Math.min(ready.until.getTime(), now.getTime() + CUSTOMER_NOTIFICATION_INTERVAL_MS),
        ),
      };
    }
    return ready;
  }

  /**
   * FIX-08: edits the order's payment message into its outcome — the notification lane's
   * own content — and closes the order's other open screens. Null when it did not answer (no
   * message ready, another writer moved it first, or Telegram refused the edit outright): the
   * lane then sends the outcome as a new message, exactly as before.
   *
   * Decided again here, after the lane's stamp: the message is taken by ONE conditional move
   * from the step it was read at to `CLOSED`, which bumps its version — so a turn still holding
   * it loses its landing and drops its now-stale edit, and of two callers only one edits. The
   * edit is the last step that can fail: everything before it is a database step whose throw
   * leaves nothing sent, so the caller's fallback send can never be a second answer.
   *
   * `WAIT` when another writer took the message between the lane's own readiness check and
   * this one (a customer's tap landing on it): nothing was moved and nothing was sent, and the
   * lane puts the row back exactly as it does for its first check. Treating it as "did not
   * answer" would close the screens and send beside them — and the tap's late edit would then
   * put its buttons back over the close.
   *
   * A REFUSED edit leaves the message as it was, and it is already `CLOSED` here, so
   * `closeOrder` would pass it by: its buttons are taken off explicitly (best effort) before
   * the lane sends the outcome as a new message, so no stale payment button stays beside it.
   */
  async answerOrder(
    scope: TenantContext,
    orderId: string,
    destination: { readonly chatId: string; readonly botInstanceId: BotInstanceId },
    settleMs: number,
    content: {
      readonly templateKey: TemplateKey;
      readonly values: TemplateValues;
      readonly buttons: readonly CustomerButton[];
    },
    steps?: readonly TelegramWizardStep[],
  ): Promise<CustomerSendResult | OrderScreenWait | null> {
    const ready = await this.orderReadiness(scope, orderId, destination, settleMs, steps);
    if (ready.kind === 'WAIT') return ready;
    if (ready.kind !== 'READY') return null;
    const now = this.deps.clock.now();
    const [taken] = await this.deps.state.moveAll(
      scope,
      this.deps.actor(),
      {
        subjectId: orderId,
        id: ready.wizard.id,
        outcomeVersion: ready.wizard.version,
        outcomeHoldUntil: new Date(now.getTime() + settleMs),
      },
      [ready.wizard.step],
      'CLOSED',
    );
    if (taken === undefined) {
      const current = await this.orderReadiness(scope, orderId, destination, settleMs, steps);
      if (current.kind === 'NONE') return null;
      if (current.kind === 'WAIT') return current;
      // The generation changed, even if the competing writer has already finished.
      // Let the next sweep take a fresh snapshot instead of sending a second message.
      return { kind: 'WAIT', until: this.deps.clock.now() };
    }
    const edited = await editSent(
      this.deps.messenger,
      scope,
      {
        chatId: taken.chatId,
        messageId: taken.messageId,
        botInstanceId: taken.botInstanceId,
        templateKey: content.templateKey,
        values: content.values,
        buttons: content.buttons,
      },
      false,
    );
    // Refused: the message still shows what it showed. A screen that offered buttons loses
    // them (one already CLOSED carries an earlier answer's, which stay). Best effort: a clear
    // that fails holds nothing back, and the lane's one fallback send follows either way.
    if (edited.outcome === 'REFUSED' && ready.wizard.step !== 'CLOSED') {
      try {
        await this.deps.messenger.clearButtons?.(scope, {
          chatId: taken.chatId,
          messageId: taken.messageId,
          botInstanceId: taken.botInstanceId,
        });
      } catch {
        // The buttons stay; each re-checks the order on a tap, and the screen is CLOSED.
      }
    }
    // The order's OTHER open screens lose their buttons, as before. Best effort, and after
    // the edit: it decides nothing about the answer just given, and must not undo it.
    try {
      await this.closeOrder(scope, orderId);
    } catch {
      // A screen left open keeps buttons every one of which re-checks the order on a tap.
    }
    if (edited.outcome !== 'UNKNOWN') {
      // A completed or definite refused write can release the exact takeover lease.
      // An unknown write or a crashed worker leaves the conservative deadline in force.
      await this.deps.state.release(scope, this.deps.actor(), taken).catch(() => false);
    }
    return edited.outcome === 'REFUSED' ? null : edited;
  }

  /**
   * R2 (item 11): closes every open screen of one order's wizard — the pre-invoice, the
   * method chooser, the invoice — by taking their buttons off; the text stays as the record
   * of what was paid. The renewal lane calls it right before it sends the renewal's own
   * result, so the result is a new message after a closed payment message. One conditional
   * move decides which messages this call closes; a message already CLOSED is left alone.
   */
  async closeOrder(scope: TenantContext, orderId: string): Promise<void> {
    const moved = await this.deps.state.moveAll(
      scope,
      this.deps.actor(),
      { subjectId: orderId },
      OPEN_ORDER_STEPS,
      'CLOSED',
    );
    const clear = this.deps.messenger.clearButtons;
    if (clear === undefined) return;
    for (const wizard of moved) {
      await clear.call(this.deps.messenger, scope, {
        chatId: wizard.chatId,
        messageId: wizard.messageId,
        botInstanceId: wizard.botInstanceId,
      });
    }
  }
}

/**
 * R9 C1: the screens `gatewayAttemptScreen` draws for a next step the customer owes — what
 * `announce` sends as a new message. Any other screen is only ever an edit.
 */
const NEXT_STEP_SCREEN_KEYS: ReadonlySet<TemplateKey> = new Set<TemplateKey>([
  'bot.payment.gateway_card_underpaid',
  'bot.payment.gateway_card_underpaid_unavailable',
  'bot.payment.gateway_card_underpaid_receipt_sent',
  'bot.payment.gateway_card_overpaid',
  'bot.payment.gateway_card_overpaid_pending',
  'bot.payment.tonpays_v2_refund_destination_due',
]);

/** The screens of an order's wizard that still carry buttons. */
const OPEN_ORDER_STEPS: readonly TelegramWizardStep[] = [
  'USERNAME',
  'DISCOUNT',
  'PREINVOICE',
  'AWAITING_PAYMENT',
  'METHODS',
  'INVOICE_LOADING',
  'INVOICE_PENDING',
  'INVOICE',
  'NOTICE',
  // Owner spec §2.4: the receipt prompt still carries the withdrawal. The final receipt
  // screen (`RECEIPT_REVIEW`) carries nothing and is never edited again.
  'RECEIPT_WAIT',
];
