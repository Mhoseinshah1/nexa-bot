import { z } from 'zod';
import type { StateMachineDefinition } from './state-machine.js';
import type { TemplateKey } from './templates.js';

/**
 * The lane that tells a customer something they did not ask for.
 *
 * Before Phase 4H this product could tell a customer exactly ONE such thing — the
 * subscription link, from `DeliveryService` — and Phases 4D–4G created several more:
 * a payment rejected or expired, an operation they asked for finishing or failing,
 * provisioning that has stalled. `docs/phase4h-audit.md` §1 measures that absence and
 * `ADR 0030` decides the shape; this file is the vocabulary both refer to.
 *
 * Why its own vocabulary rather than the Phase 2 `notifications` one: that lane's
 * destinations are OPERATOR channels and its `DELIVERY_OUTCOMES` enum is pinned by a
 * CHECK constraint. An operator alert that arrives late is still useful and a duplicate
 * is merely noise; for a customer both are different answers. ADR 0025 already records
 * what happens when one enum is made to serve two purposes.
 */

/**
 * What the lane can tell a customer.
 *
 * A closed set, and each member names a FACT rather than a screen — the template that
 * renders it is `CUSTOMER_NOTIFICATION_TEMPLATES` below, so a tenant rewording the
 * message does not change what the producer enqueued.
 *
 * Deliberately NOT a general "send this customer some text". A caller that could pass a
 * template key would be a caller that could bypass this list, and the list is what makes
 * `CUSTOMER_NOTIFICATION_PRECONDITIONS` exhaustive.
 */
export const CUSTOMER_NOTIFICATION_KINDS = [
  /** An operator rejected the manual transfer. `payments.id` is the subject. */
  'PAYMENT_REJECTED',
  /** The payment window closed with nothing confirmed. `payments.id` is the subject. */
  'PAYMENT_EXPIRED',
  /** The order's own window closed unpaid. `orders.id` is the subject. */
  'ORDER_EXPIRED',
  /** A customer-requested operation reached the panel. `services.id` is the subject. */
  'SERVICE_ACTION_SUCCEEDED',
  /** A customer-requested operation will not happen. `services.id` is the subject. */
  'SERVICE_ACTION_FAILED',
  /** Provisioning has not finished and is no longer prompt. `services.id` is the subject. */
  'SERVICE_PROVISION_DELAYED',
  /**
   * The customer's claim that they sent the transfer was recorded. `payments.id`
   * is the subject.
   *
   * ## Why an INTERACTIVE reply has a kind here at all
   *
   * `OQ-4H-01`: the durable write commits, the synchronous Telegram reply gets a
   * 429, and the customer is left believing nothing happened — so they send the
   * money twice, or they do not send it at all. Everything else in this lane is
   * something the customer did NOT ask for; these last two are the answer to
   * something they did.
   *
   * That does not make the lane a message queue, and this is the line that keeps
   * it from becoming one. The reply these stand in for carries `values: {}` and
   * `buttons: []` — it is a FACT about an entity with an id, which is exactly
   * what every other member of this list is. A reply that RENDERS state (a menu,
   * a catalogue, a service list) has no subject and no fact, and putting one here
   * would need a parameterised payload, which `ADR 0030` §1 refuses and which
   * would turn each of these into "send this customer some text".
   *
   * So the rule, stated once: a reply that is a fact about an entity the customer
   * just changed may fall back to this lane; a reply that renders state may not,
   * and is reproduced by the customer's next tap.
   */
  'PAYMENT_TRANSFER_RECORDED',
  /** The customer withdrew their own unpaid order. `orders.id` is the subject. */
  'ORDER_CANCELLED',
  /** Inventory-backed digital fulfillment committed. The subject is the paid order. */
  'DIGITAL_ORDER_DELIVERED',
  'DIGITAL_ORDER_PREPARING',
  'DIGITAL_ORDER_REFUNDED',
  /** Confirmed money movement through Telegram Stars. The subject is the refund case. */
  'DIGITAL_STARS_REFUND_COMPLETED',
  /**
   * A timed digital product is close to its end, or has ended. The subject is the
   * `dp_subscription_reminders` row, one per step of one period.
   */
  'DIGITAL_SUBSCRIPTION_ENDING',
  'DIGITAL_SUBSCRIPTION_ENDED',
  /**
   * An operator confirmed a wallet top-up and the credit is on the ledger.
   * `payments.id` is the subject.
   *
   * A fact about an entity, which is what this list admits — and the one outcome a
   * customer would otherwise learn about only by opening `/wallet` and comparing two
   * numbers. Every other confirmed payment announces itself through the thing it bought;
   * a top-up buys nothing, so without this the money arrives in silence.
   *
   * It carries no amount, because the lane carries no payload (ADR 0030 §1). The
   * sentence says the balance changed and tells them where to read it, which is the same
   * shape `PAYMENT_TRANSFER_RECORDED` has.
   */
  'WALLET_TOPUP_CREDITED',
  /**
   * The order's money went back to the wallet because it could not be delivered.
   * `orders.id` is the subject.
   *
   * The second of the product's two terminal outcomes for money that arrived, and
   * the one the customer would otherwise learn about by waiting for a service that
   * is never coming. `ORDER_MACHINE` has no state for "paid and undelivered", so
   * there is no later moment at which somebody decides what to tell them: the
   * refund and this row commit in the same transaction as the state change.
   *
   * A fact about an entity with an id, with no payload — the amount is the exact
   * one they paid and is on the wallet page. Terminal, so its precondition is
   * `false`: a refund cannot stop having happened.
   */
  'ORDER_REFUNDED_TO_WALLET',
  /*
   * ## The six reminders (Phase 6C)
   *
   * Every other member of this list is a fact that happens ONCE per subject for ever:
   * an order is rejected once, a refund credited once. A reminder is not. A service
   * renewed twice crosses "three days left" three times, and
   * `customer_notifications_subject_key` — unique on `(tenant, kind, subject)` with an
   * `ON CONFLICT DO NOTHING` enqueue — would deliver the first and silently swallow the
   * other two.
   *
   * So a reminder's SUBJECT is not the service. It is a row in `service_reminders`, one
   * per (service, kind, period), and each occurrence is therefore its own subject with
   * its own guaranteed single delivery. The rule that a kind determines the table holds
   * unchanged; for these six the table is `service_reminders`.
   *
   * SIX kinds rather than two carrying a threshold. Each is its own frozen sentence
   * with its own editable template, so an operator can word "one day left" differently
   * from "three days left" — and so the CLOSED SET stays closed, which is what makes
   * `CUSTOMER_NOTIFICATION_PRECONDITIONS` exhaustive.
   *
   * They are named for the SLOT, not the number. The owner confirmed Mirza's crons
   * were configurable (CBR-003, CBR-011), so three days is a tenant's setting and
   * `SERVICE_EXPIRING_3D` would be a kind that lies the moment an operator changes it.
   *
   * These six DO render values, and that is not the payload ADR 0030 §1 refuses. A
   * payload is data a producer attaches to a message; these are read by the dispatcher
   * from the SUBJECT — the `service_reminders` row, which snapshotted them when the
   * reminder was raised. The producer still passes nothing but a kind and an id, and no
   * caller can put arbitrary text in front of a customer.
   */
  /** The tenant's FIRST expiry threshold was crossed. `service_reminders.id` is the subject. */
  'SERVICE_EXPIRY_FIRST',
  /** Its second, more urgent one. `service_reminders.id` is the subject. */
  'SERVICE_EXPIRY_SECOND',
  /** The service's own deadline passed. `service_reminders.id` is the subject. */
  'SERVICE_EXPIRED',
  /** The tenant's first usage threshold. `service_reminders.id` is the subject. */
  'SERVICE_USAGE_FIRST',
  /** Its second. `service_reminders.id` is the subject. */
  'SERVICE_USAGE_SECOND',
  /** Its final one. `service_reminders.id` is the subject. */
  'SERVICE_USAGE_FINAL',
  /**
   * A trial could not be created on its panel, and the trial was given back: it does
   * not count against the customer's limit. `orders.id` is the subject.
   *
   * The trial's counterpart of `ORDER_REFUNDED_TO_WALLET`, and deliberately not that
   * kind: that sentence tells the customer money is in their wallet, and a trial moved
   * none. `docs/wp6-audit.md` A4.
   */
  'TRIAL_NOT_DELIVERED',
  /*
   * ## WP10 and Payment File 02: money facts (`docs/payments-file02-design.md`)
   *
   * Each about an entity with an id and none carrying a payload, which is what this
   * list admits.
   */
  /**
   * A reviewer credited an amount to the wallet as a receipt's final disposition (D2).
   * `payments.id` is the subject.
   *
   * Its own sentence rather than `WALLET_TOPUP_CREDITED`: the customer must learn that
   * the transfer was not taken as payment of anything, and that what the reviewer judged
   * arrived is in the wallet to spend. A top-up sentence would not tell them that the
   * ORDER, when there is one, is still unpaid.
   */
  'RECEIPT_CREDITED_TO_WALLET',
  /**
   * A top-up earned its gateway's gift, credited as its own ledger entry (D5).
   * `payments.id` is the subject — the top-up's payment, so one gift per top-up is also
   * one sentence per top-up, by `customer_notifications_subject_key`.
   *
   * Sent beside `WALLET_TOPUP_CREDITED`, never instead of it: the principal and the gift
   * are two facts and two entries, and Payment File 02 §18 asks for two messages. A top-up
   * at 0% earns nothing and is sent nothing here.
   */
  'WALLET_TOPUP_GIFT_CREDITED',
  /**
   * R5A item 4: a gateway approved a payment AFTER Nexa had told the customer it expired (or
   * it was UNKNOWN), the provider's own inquiry re-verified it, and the paid amount was
   * credited to the wallet. `payments.id` is the subject — one late credit per payment, so one
   * sentence per payment, by `customer_notifications_subject_key`.
   *
   * Its own sentence rather than `WALLET_TOPUP_CREDITED`: the customer was already told the
   * payment expired, and must learn that the money arrived late, is in the wallet, and that
   * the order (when there was one) was NOT paid by it. The amount and the balance are read
   * at send time from the payment's `GATEWAY_LATE_CREDIT` ledger entry — a reader, not a
   * payload (ADR 0030 §1).
   */
  'GATEWAY_LATE_PAYMENT_CREDITED',
  /**
   * An operator's refund is COMPLETE: the money is back on the wallet, or has been sent
   * back out of band. `refunds.id` is the subject — the one kind in this list whose
   * subject is a refund row, and the reason it is one row per refund: a payment refunded
   * in three parts is three facts, each told once.
   *
   * Not sent for `AWAITING_EXTERNAL`, which is a promise and not yet a fact, and not sent
   * by the automatic refund, which tells the customer `ORDER_REFUNDED_TO_WALLET` about
   * the ORDER in the same transaction. P3.
   */
  'REFUND_COMPLETED',
  /**
   * An external gateway definitively did NOT approve a payment attempt (WP11A): the
   * provider refused to create the invoice, or its inquiry answered rejected, expired or
   * canceled. `payments.id` is the subject.
   *
   * Its own sentence rather than `PAYMENT_REJECTED`, which reads an administrator's
   * reason back and tells the customer a person looked at their transfer — nobody did.
   * And not `PAYMENT_EXPIRED`, which is Nexa's own deadline. It says nothing was
   * charged through this attempt and that they may pay again; an order stays open.
   */
  'GATEWAY_PAYMENT_FAILED',
  /**
   * WP19. The customer's refund request for a service was recorded
   * (`service_refund_requests.id` is the subject). The interactive reply to their reason
   * message, and its fallback when that reply is lost to a rate limit — the
   * `PAYMENT_TRANSFER_RECORDED` shape: a customer who does not learn the request is on
   * record files it again, or gives up on it.
   */
  'SERVICE_REFUND_REQUEST_REGISTERED',
  /**
   * WP19. The request completed: the provider account was deleted and the approved amount
   * was credited to the wallet. Sent by the transaction that credits it, and by nothing
   * else — never on approval, which is a promise, and never on an ambiguous deletion. The
   * amount is read from the request's own completed refund.
   */
  'SERVICE_REFUND_REQUEST_APPROVED',
  /** WP19. An administrator refused the request; the reason is read from the request row. */
  'SERVICE_REFUND_REQUEST_REJECTED',
  /**
   * Package F. Another customer handed this customer one of their services.
   * `service_ownership_transfers.id` is the subject — one row per transfer, so a service
   * given, given away and given back is three facts, each told once.
   *
   * Its values (the account name, the location, what is left) are read at send time from
   * the transfer row and the service, and its ONE button — «مشخصات سرویس», opening the
   * service — is derived from the subject by kind, never stored: the lane still carries no
   * payload (ADR 0030 §1).
   */
  'SERVICE_TRANSFER_RECEIVED',
  /**
   * WP-A7. Support replied in one of the customer's tickets. `ticket_messages.id` is the
   * subject — ONE row per reply, so three replies are three facts, each told once.
   *
   * ## Why a reply's text is not a payload
   *
   * The text is variable, and ADR 0030 §1 refuses a producer-supplied payload: the lane must
   * not become "send this customer some text". It does not. The producer passes a kind and a
   * message id and nothing else, in the transaction that wrote the message; the dispatcher
   * reads the ticket's number, its category and the message's text from the MESSAGE ROW at
   * send time — the `SERVICE_REFUND_REQUEST_REJECTED` shape, whose reason is read from the
   * request row. The text a customer is sent is therefore exactly the text stored in their
   * ticket, and no caller can put anything else in front of them. Its one button —
   * «مشاهده تیکت» — is derived from the subject by kind, never stored.
   *
   * The message row is the source of truth, so a failed or lost send loses nothing: the
   * reply is in the ticket, which the customer opens from the bot.
   */
  'TICKET_REPLY',
  /*
   * ## WP-A9: reminders (`customer-reminders.ts`, `service-reminders.ts`)
   *
   * Two more service reminder SLOTS, whose subject is a `service_reminders` row exactly
   * like the six above; a wallet low-balance alert, whose subject is its crossing row; and
   * one reminder each for a pending payment and a pending order, whose subject is the
   * payment or the order — told at most once each, by `customer_notifications_subject_key`.
   */
  /** The tenant's week-out expiry threshold. `service_reminders.id` is the subject. */
  'SERVICE_EXPIRY_EARLY',
  /** The expiry's own calendar day has begun. `service_reminders.id` is the subject. */
  'SERVICE_EXPIRY_DAY',
  /**
   * The wallet fell below the tenant's threshold. `wallet_threshold_alerts.id` is the
   * subject — one row per crossing, so a wallet that recovers and falls again is a second
   * fact, told once.
   */
  'WALLET_LOW_BALANCE',
  /** A manual transfer's window is about to close unpaid. `payments.id` is the subject. */
  'PAYMENT_PENDING_REMINDER',
  /** An order's own window is about to close unpaid. `orders.id` is the subject. */
  'ORDER_PENDING_REMINDER',
  /**
   * HF-A7. The FILE support attached to a reply. `ticket_messages.id` is the subject — the
   * same message `TICKET_REPLY` names, so one reply with a file is two rows and two sends,
   * each with its own outcome: the text is never held hostage to a file Telegram refuses,
   * and a file is never re-sent because its text was.
   *
   * Not a payload either (ADR 0030 §1): the dispatcher reads the bytes, their type and their
   * name from `ticket_reply_files` by the message id at send time, and the caption's number
   * and category from the ticket. Once Telegram has the file, the delivery stamps Telegram's
   * `file_id` on that row and clears the bytes in the same transaction.
   */
  'TICKET_REPLY_ATTACHMENT',
  /**
   * R2 (v0.3.5 real-test item 11). A RENEWAL the customer paid for reached the panel.
   * `provisioning_operations.id` is the subject — the RENEW operation, exactly as
   * `SERVICE_ACTION_SUCCEEDED` names it — so a service renewed twice is two facts, each
   * told once.
   *
   * Its own kind rather than `SERVICE_ACTION_SUCCEEDED`, which stays the one sentence for
   * every OTHER customer-requested operation: a renewal ends with a dedicated result — the
   * account name, what was bought, the new expiry and the payment's tracking code — and a
   * button opening the renewed service. Not a payload either (ADR 0030 §1): the dispatcher
   * reads every value at send time from the operation, its order, the payment that paid for
   * it and the service; the producer passes a kind and the operation id and nothing else.
   */
  'SERVICE_RENEWED',
  /*
   * ## Round N, package D: the reseller monthly minimum (`docs/round-n-reseller-audit.md` §3.4)
   *
   * The subject of both is a `reseller_minimum_notices` row — one per (reseller, kind,
   * month) — so each is told at most once a month, the `wallet_threshold_alerts` shape.
   * Neither carries a payload: the minimum is read from the notice row and the sales figure
   * from the ledger of orders, at send time. Neither has any consequence beyond the
   * sentence: no debt, fee, debit, settlement, demotion or block exists behind them.
   */
  /**
   * The month ends in a few days and the reseller's sales are still below their minimum.
   * `reseller_minimum_notices.id` is the subject.
   */
  'RESELLER_MINIMUM_REMINDER',
  /** The reseller's sales this month reached their minimum. `reseller_minimum_notices.id`. */
  'RESELLER_MINIMUM_ACHIEVED',
  /*
   * Round N (B2): a mass wallet credit, told to the customer when the operator chose to
   * notify. The subject is the bulk item; the amount is read at send time from the
   * `MASS_CREDIT` wallet entry the item names — a reader, not a payload (ADR 0030 §1).
   * Enqueued in the transaction that writes the entry, so a credit that did not happen is
   * never announced.
   */
  'WALLET_MASS_CREDITED',
  /*
   * Round N (B2): a mass traffic or time grant that the provider AUTHORITATIVELY applied. The
   * subject is the bulk item; what was granted and to which service is read from it at send
   * time. Enqueued only when the item's operation is SUCCEEDED — never for a planned, unknown
   * or failed one.
   */
  'SERVICE_GIFT_APPLIED',
  /*
   * Phase A2 (`docs/direct-message-audit.md`): ONE message an operator wrote to ONE customer
   * from Customer 360. `customer_direct_messages.id` is the subject — the `TICKET_REPLY`
   * shape exactly: the operator's words are a ROW written in the transaction that queued
   * this, and the dispatcher reads them back by the id at send time. The lane still carries
   * a kind and an id and nothing else (ADR 0030 §1), and it is still not "send this
   * customer some text": nothing but `CustomerDirectMessageService.send` — guarded by
   * `users.message.send`, rate limited, audited — writes the row these name.
   *
   * Two kinds because a kind renders ONE frozen template: the text, and a photo or a
   * document with its optional caption. A message is exactly one of them.
   */
  /** A text message. `customer_direct_messages.id` is the subject. */
  'DIRECT_MESSAGE',
  /** A photo or a document with an optional caption. `customer_direct_messages.id`. */
  'DIRECT_MESSAGE_MEDIA',
  /*
   * Phase E3 (`docs/incidents.md`): an operator's notice about an incident or maintenance
   * window, to one customer the incident affects. `incident_notices.id` is the subject —
   * one row per customer per communication — and the words are read at send time from the
   * communication row it names, the `TICKET_REPLY` shape: a kind and an id, no payload
   * (ADR 0030 §1). Only `IncidentService.notify` writes them, under `incidents.notify`,
   * after a counted preview and a confirmation of that count.
   */
  'INCIDENT_NOTICE',
  /*
   * R4 A5: an administrator moved a customer's money by hand. `wallet_entries.id` is the
   * subject — the ADMIN_CREDIT or ADMIN_DEBIT entry itself, so each adjustment is one fact,
   * told once. The amount, the balance right after the entry and (only when the operator
   * ticked «نمایش دلیل به مشتری», stored on the entry) the note are read at send time from
   * that entry and the ledger before it: a reader, not a payload (ADR 0030 §1). Enqueued by
   * an outbox consumer of `WalletEntryRecorded`, which ignores every other ledger reason —
   * an imported opening balance (`MIGRATION_OPENING_BALANCE`) is never announced.
   */
  'WALLET_ADMIN_CREDITED',
  'WALLET_ADMIN_DEBITED',
  'REFERRAL_COMMISSION_CREDITED',
  /*
   * R4 A5: the customer's block was lifted. The subject is the `CustomerUnblocked` outbox
   * message — one per unblock, so a customer unblocked twice is told twice — and the
   * sentence carries no value at all.
   */
  'ACCOUNT_UNBLOCKED',
  /*
   * R5C-1 item 4: an extra-traffic or extra-time package the customer PAID for reached the
   * panel. `provisioning_operations.id` is the subject — the ADD_TRAFFIC / ADD_TIME operation,
   * as `SERVICE_ACTION_SUCCEEDED` names it — so a service topped up twice is two facts, each
   * told once. They replace that generic sentence for a package the operation's order BOUGHT
   * (`PURCHASED_AS`) and for nothing else.
   *
   * A receipt, and still not a payload (ADR 0030 §1), exactly as `SERVICE_RENEWED` is: the
   * producer passes a kind and the operation id; the dispatcher reads every value at send time
   * from the operation, its order, the wallet entries or the payment that paid for it, and the
   * service. No value is stored on the row and none is chosen by the producer.
   */
  'SERVICE_TRAFFIC_ADDED',
  'SERVICE_TIME_ADDED',
  /*
   * Round 10, D1: automatic renewal could not renew this period. The subject is the
   * `service_auto_renew_runs` row — one per (service, period) — so the customer is told at
   * most once per period whatever number of passes find the wallet short, and the run row
   * itself refuses a second notice of either kind for the same period. The values (the
   * service's account name, the quoted total, the deadline) are read at send time from that
   * row's own snapshot: a reader, not a payload (ADR 0030 §1).
   *
   * Two kinds because each renders ONE frozen template: the wallet does not cover the
   * renewal, or the renewal now costs more than the customer agreed to when switching it on.
   */
  'SERVICE_AUTO_RENEW_FUNDS_SHORT',
  'SERVICE_AUTO_RENEW_PRICE_CHANGED',
  /*
   * Round 11, C2: a reseller's expiry date passed and the expiry sweep suspended the
   * reseller: prices are the normal ones again, and nothing was charged or credited. The
   * subject is a fresh id minted by the sweep for this one suspension (a reseller may expire,
   * be extended and expire again, so the reseller's own id cannot be the subject). There are
   * no placeholders: the sentence carries no figure, so there is no reader and no payload.
   */
  'RESELLER_EXPIRED',
  /*
   * NEXA-OWNER-BATCH-1 PR-3: this service will be deleted automatically
   * (`service.auto_delete.warn_hours` before it may be). The subject is the
   * `service_auto_delete_runs` row — one per (service, due cycle) — so a cycle is warned at most
   * once; a renewal starts a new cycle. The account name and the deletion moment are read at
   * send time from that row: a reader, not a payload (ADR 0030 §1).
   */
  'SERVICE_AUTO_DELETE_WARNING',
  /*
   * PR-2, «درخواست نمایندگی»: an operator wrote to the applicant. `reseller_request_messages.id`
   * is the subject — the `TICKET_REPLY` shape: a kind and an id, the words read from the row
   * at send time (ADR 0030 §1). Its one button is «پاسخ».
   */
  'RESELLER_REQUEST_MESSAGE',
  /*
   * PR-2: the request was decided. `reseller_requests.id` is the subject; the outcome, the
   * tier's name and the reason are read from the request row at send time. Rendered as
   * `bot.reseller_request.rejected`, or `bot.reseller_request.approved` when the row says so.
   */
  'RESELLER_REQUEST_DECISION',
  /*
   * Reseller-phase PR-6: the reseller's dedicated bot is ready and the owner issued its one-time
   * activation link. `hosted_bot_activation_links.id` is the subject — one sentence per issued
   * link, so a newer link is told again. The address is read at send time from the request row
   * (sealed under `hosting.reseller_activation_link`); a link used, revoked or expired by then
   * sends nothing. A reader, not a payload (ADR 0030 §1).
   */
  'HOSTED_BOT_ACTIVATION_LINK',
  /*
   * PR-6: the wallet does not hold the dedicated bot's monthly fee during the grace days.
   * `reseller_bot_fee_notices.id` is the subject — one row per (request, period, day), so one
   * sentence a day. The fee, the shortfall and the deadline are read at send time; a period paid
   * by then sends nothing.
   */
  'HOSTED_BOT_FEE_SHORT',
  /*
   * PR-4, «اعلان ورود جدید»: a device or browser the reseller had not signed in from opened a
   * reseller web panel session. `reseller_web_sessions.id` is the subject; the sentence names
   * nothing from it (no address, no device string). Raised once per new fingerprint, only
   * while the reseller's own preference is on.
   */
  'RESELLER_WEB_NEW_DEVICE',
  /*
   * PR-5, «سرویس رو به اتمام»: once per tenant-local day, the reseller's own services that
   * have ≤ 7 days or ≤ 10 % of their traffic left. `reseller_web_daily_reports.id` is the
   * subject; its frozen list is what is rendered. Only while the reseller's preference is on.
   */
  'RESELLER_WEB_EXPIRING_DIGEST',
  /*
   * PR-5, «گزارش روزانهٔ فروش»: once per tenant-local day, yesterday's sales (count and sum)
   * from the monthly reseller sales tracking. `reseller_web_daily_reports.id` is the subject.
   * Only while the reseller's preference is on (off by default).
   */
  'RESELLER_WEB_DAILY_SALES',
  /*
   * W10: a purchase the customer began and did not finish, or a customer who stopped buying. An
   * `orders.id` is the subject of each — the draft, the unpaid order, the expired order, the last
   * paid one — so each is told about once. Marketing: every condition is asked again at send time.
   */
  'RECOVERY_SELECTION',
  'RECOVERY_CHECKOUT',
  'RECOVERY_EXPIRED',
  'RECOVERY_INACTIVE',
] as const;
export type CustomerNotificationKind = (typeof CUSTOMER_NOTIFICATION_KINDS)[number];
export const customerNotificationKindSchema = z.enum(CUSTOMER_NOTIFICATION_KINDS);

/**
 * R5A-2 item 5: the owner's emergency switch for AUTOMATED customer messages.
 *
 * One setting, default OFF. While it is ON the dispatcher does not send any kind marked
 * `true` in `CUSTOMER_NOTIFICATION_AUTOMATED`; the row is resolved SUPERSEDED (never
 * re-queued), so switching it off does not flood customers with a backlog.
 */
export const CUSTOMER_NOTICES_PAUSE_SETTING_KEY = 'customer_notices.pause_automated' as const;
/** The operational-event pair for the switch: opened when it is turned ON, closed when OFF. */
export const CUSTOMER_NOTICES_PAUSED_CODE = 'customer_notices.paused' as const;
export const CUSTOMER_NOTICES_RESUMED_CODE = 'customer_notices.resumed' as const;

/**
 * Whether a kind is AUTOMATED: raised by a timer, a sweep or a deadline, with no customer
 * action and no operator action behind it. Exactly these are held by the emergency switch.
 *
 * `false` is the broad class that always goes out: a reply to something the customer just
 * did (a recorded transfer, a cancelled order, the result of an operation, a renewal, a
 * refund request, a failed payment attempt, a refunded order), something an operator did on
 * purpose (a rejection, a credit, a direct message, a ticket reply, an incident notice, a
 * mass credit or gift, an unblock) and another customer's act (a transferred service).
 *
 * Total over the kinds on purpose: a kind added later has to choose.
 */
export const CUSTOMER_NOTIFICATION_AUTOMATED: Readonly<Record<CustomerNotificationKind, boolean>> =
  {
    PAYMENT_REJECTED: false,
    PAYMENT_EXPIRED: true,
    ORDER_EXPIRED: true,
    SERVICE_ACTION_SUCCEEDED: false,
    SERVICE_ACTION_FAILED: false,
    SERVICE_PROVISION_DELAYED: true,
    PAYMENT_TRANSFER_RECORDED: false,
    ORDER_CANCELLED: false,
    DIGITAL_ORDER_DELIVERED: false,
    DIGITAL_ORDER_PREPARING: false,
    DIGITAL_ORDER_REFUNDED: false,
    DIGITAL_STARS_REFUND_COMPLETED: false,
    DIGITAL_SUBSCRIPTION_ENDING: true,
    DIGITAL_SUBSCRIPTION_ENDED: true,
    WALLET_TOPUP_CREDITED: false,
    ORDER_REFUNDED_TO_WALLET: false,
    SERVICE_EXPIRY_FIRST: true,
    SERVICE_EXPIRY_SECOND: true,
    SERVICE_EXPIRED: true,
    SERVICE_USAGE_FIRST: true,
    SERVICE_USAGE_SECOND: true,
    SERVICE_USAGE_FINAL: true,
    TRIAL_NOT_DELIVERED: false,
    RECEIPT_CREDITED_TO_WALLET: false,
    WALLET_TOPUP_GIFT_CREDITED: false,
    // Nobody asked for it: a late provider approval the reconciliation found and credited.
    GATEWAY_LATE_PAYMENT_CREDITED: true,
    REFUND_COMPLETED: false,
    GATEWAY_PAYMENT_FAILED: false,
    SERVICE_REFUND_REQUEST_REGISTERED: false,
    SERVICE_REFUND_REQUEST_APPROVED: false,
    SERVICE_REFUND_REQUEST_REJECTED: false,
    SERVICE_TRANSFER_RECEIVED: false,
    TICKET_REPLY: false,
    SERVICE_EXPIRY_EARLY: true,
    SERVICE_EXPIRY_DAY: true,
    WALLET_LOW_BALANCE: true,
    PAYMENT_PENDING_REMINDER: true,
    ORDER_PENDING_REMINDER: true,
    TICKET_REPLY_ATTACHMENT: false,
    SERVICE_RENEWED: false,
    RESELLER_MINIMUM_REMINDER: true,
    RESELLER_MINIMUM_ACHIEVED: true,
    WALLET_MASS_CREDITED: false,
    SERVICE_GIFT_APPLIED: false,
    DIRECT_MESSAGE: false,
    DIRECT_MESSAGE_MEDIA: false,
    INCIDENT_NOTICE: false,
    WALLET_ADMIN_CREDITED: false,
    WALLET_ADMIN_DEBITED: false,
    REFERRAL_COMMISSION_CREDITED: false,
    ACCOUNT_UNBLOCKED: false,
    SERVICE_TRAFFIC_ADDED: false,
    SERVICE_TIME_ADDED: false,
    // Round 10, D1: raised by the auto-renew sweep, not by anything the customer did then.
    SERVICE_AUTO_RENEW_FUNDS_SHORT: true,
    SERVICE_AUTO_RENEW_PRICE_CHANGED: true,
    // Round 11, C2: raised by the expiry sweep, not by anything the reseller did then.
    RESELLER_EXPIRED: true,
    // PR-3: raised by the auto-delete sweep, not by anything the customer did then.
    SERVICE_AUTO_DELETE_WARNING: true,
    // PR-2: an operator wrote, or decided, on purpose.
    RESELLER_REQUEST_MESSAGE: false,
    RESELLER_REQUEST_DECISION: false,
    // PR-6: the owner issued the link on purpose; the fee notice is the renewal job's.
    HOSTED_BOT_ACTIVATION_LINK: false,
    HOSTED_BOT_FEE_SHORT: true,
    // PR-4: the answer to a sign-in that just happened.
    RESELLER_WEB_NEW_DEVICE: false,
    // PR-5: the daily sweeps' own clock, nobody acted then.
    RESELLER_WEB_EXPIRING_DIGEST: true,
    RESELLER_WEB_DAILY_SALES: true,
    RECOVERY_SELECTION: true,
    RECOVERY_CHECKOUT: true,
    RECOVERY_EXPIRED: true,
    RECOVERY_INACTIVE: true,
  };

/**
 * Whether a kind's fact can stop being true between enqueue and send.
 *
 * ADR 0030 §3: staleness is per-kind and re-checked after the claim, NOT a TTL column.
 * Most of what the lane carries is a TERMINAL fact — rejected, expired, an operation
 * finished — and an hour-late one is still true and still actionable. One kind is a
 * claim about a transient state and is false the moment the state moves on: telling a
 * customer their service is delayed, a second after sending them the link, is worse than
 * not telling them at all.
 *
 * `true` here means the dispatcher MUST re-read the subject and confirm the fact still
 * holds before sending, and move the row to `SUPERSEDED` if it does not. `false` means
 * the producer's word is final. A kind added later has to choose, which is the friction
 * this table exists to create — the alternative is a "still working on it" message
 * arriving after the work finished, and nobody noticing until a customer says so.
 */
export const CUSTOMER_NOTIFICATION_PRECONDITIONS: Readonly<
  Record<CustomerNotificationKind, boolean>
> = {
  PAYMENT_REJECTED: false,
  PAYMENT_EXPIRED: false,
  ORDER_EXPIRED: false,
  SERVICE_ACTION_SUCCEEDED: false,
  SERVICE_ACTION_FAILED: false,
  SERVICE_PROVISION_DELAYED: true,
  /*
   * Both `false`, and both TERMINAL facts rather than claims about a transient
   * state. A recorded transfer stays recorded; a cancelled order stays cancelled.
   * An hour-late copy of either is still true and still worth reading, which is
   * the whole test this column applies.
   *
   * `DrizzleNotificationSubjectReader.stillHolds` REFUSES any kind declaring no
   * precondition, so neither of these ever reaches it. It also refuses any kind it
   * cannot ANSWER — it reads the `services` table and nothing else, so without that
   * second refusal, marking either of these `true` would have read `services` with a
   * payment or order id, found no row, and SUPERSEDED the message: the customer never
   * told, silently. Both refusals are asserted in
   * `tests/integration/customer-notifications.test.ts`.
   */
  PAYMENT_TRANSFER_RECORDED: false,
  ORDER_CANCELLED: false,
  DIGITAL_ORDER_DELIVERED: false,
  DIGITAL_ORDER_PREPARING: false,
  DIGITAL_ORDER_REFUNDED: false,
  DIGITAL_STARS_REFUND_COMPLETED: false,
  DIGITAL_SUBSCRIPTION_ENDING: true,
  DIGITAL_SUBSCRIPTION_ENDED: true,
  /*
   * `false`, and it is the most terminal fact in this list: an append-only ledger entry.
   * A credit cannot stop having happened, and a late copy of the sentence is still true.
   */
  WALLET_TOPUP_CREDITED: false,
  /*
   * `false`, for the reason above it: the ledger entry is append-only and the
   * order is terminal. Nothing can make a refunded order un-refunded, so a late
   * copy of the sentence is still true.
   */
  ORDER_REFUNDED_TO_WALLET: false,
  /*
   * All six `true` since WP-A9, and the reader answers them from the reminder ROW.
   *
   * They were `false`, on the argument that the row asserts "the period ending at T had
   * three days left" and a renewal does not make that untrue. It does make it USELESS: a
   * "your service expires tomorrow" that leaves the queue after the customer renewed —
   * held back by a rate limit, a retry backoff or a stopped worker — tells them their
   * money did nothing. The owner's rule is that it must not be sent.
   *
   * So the reader reads the `service_reminders` row BY ITS OWN ID and the service it
   * names, never `services` by the subject id (which would find nothing and supersede
   * every reminder — the trap `PAYMENT_TRANSFER_RECORDED` documents above). A reminder
   * holds while the service still has the period it was raised against — the same
   * deadline, and for the usage kinds the same allowance — and is still in a state the
   * family speaks about; an advance expiry warning also needs the deadline still ahead.
   * A renewal, a top-up of traffic or a termination supersedes it; the next period's
   * reminder is a new row and a new subject.
   */
  SERVICE_EXPIRY_FIRST: true,
  SERVICE_EXPIRY_SECOND: true,
  SERVICE_EXPIRED: true,
  SERVICE_USAGE_FIRST: true,
  SERVICE_USAGE_SECOND: true,
  SERVICE_USAGE_FINAL: true,
  /*
   * `false`: the order is terminal and the grant is released in the same transaction
   * that enqueues this. Nothing makes an undelivered trial delivered after the fact —
   * a new trial is a new order.
   */
  TRIAL_NOT_DELIVERED: false,
  /*
   * All three `false`, and each for the reason every money fact above is: they are
   * terminal. A ledger entry is append-only, a FAILED payment is frozen, and a COMPLETED
   * refund cannot be failed. A late copy of any of these sentences is still true — and
   * `true` would send the dispatcher to a reader that reads `services` and nothing else,
   * which would SUPERSEDE the message unsent.
   */
  RECEIPT_CREDITED_TO_WALLET: false,
  WALLET_TOPUP_GIFT_CREDITED: false,
  /* `false`, like every ledger fact above: an append-only credit cannot stop having happened. */
  GATEWAY_LATE_PAYMENT_CREDITED: false,
  REFUND_COMPLETED: false,
  /*
   * `false`: a FAILED payment is frozen by 0052/0114, so "this attempt was not approved"
   * cannot stop being true. A later provider completion is recorded as an anomaly and
   * never reopens the payment.
   */
  GATEWAY_PAYMENT_FAILED: false,
  /*
   * All three `false`: a recorded request stays recorded, a COMPLETED request cannot be
   * uncompleted and a REJECTED one cannot be un-rejected. Each is terminal for the fact it
   * states, and a late copy is still true.
   */
  SERVICE_REFUND_REQUEST_REGISTERED: false,
  SERVICE_REFUND_REQUEST_APPROVED: false,
  SERVICE_REFUND_REQUEST_REJECTED: false,
  /*
   * `true`, and the second kind that is: "a service was given to you" is a claim about who
   * owns the service NOW. A service passed on again before the message left would announce
   * something the recipient no longer has, and its button would open a service that
   * answers «not found». The reader checks the transfer's service is still owned by the
   * transfer's recipient, and SUPERSEDES the message when it is not.
   */
  SERVICE_TRANSFER_RECEIVED: true,
  /*
   * `false`: a reply that was written stays written — messages are append-only. A ticket
   * closed after the reply does not make the reply untrue, and a late copy is still the
   * answer the customer is waiting for.
   */
  TICKET_REPLY: false,
  /* WP-A9. The two new service reminder slots, answered like the six above. */
  SERVICE_EXPIRY_EARLY: true,
  SERVICE_EXPIRY_DAY: true,
  /*
   * `true`: "your balance is low" is a claim about the wallet NOW. A top-up that lands
   * before the message leaves makes it false, and the reader re-derives the balance from
   * the ledger and compares it with the threshold the crossing was recorded against.
   */
  WALLET_LOW_BALANCE: true,
  /*
   * Both `true`, and they are the reason these kinds exist at all: a reminder to pay is
   * worse than silence once the attempt is settled, cancelled or expired. The reader
   * requires the payment still PENDING, before its deadline, with no receipt filed and no
   * "I have paid" signal; and the order still AWAITING_PAYMENT before its own deadline.
   */
  PAYMENT_PENDING_REMINDER: true,
  ORDER_PENDING_REMINDER: true,
  /*
   * HF-A7. `false`, for `TICKET_REPLY`'s reason: the file is part of a reply that was
   * written, and a late copy is still the answer. A file whose bytes were cleared before it
   * left is not "no longer true" — the dispatcher finds nothing to send and FAILS it.
   */
  TICKET_REPLY_ATTACHMENT: false,
  /*
   * R2. `false`: a renewal that reached the panel stays renewed — the operation is terminal
   * and SUCCEEDED — and a late copy of the result is still true. Its figures are the
   * operation's own frozen target and the order's frozen line, not today's service row.
   */
  SERVICE_RENEWED: false,
  /*
   * Round N, package D. The reminder is `true`: "your sales are still below your minimum" is
   * a claim about the month NOW. The reader re-reads the notice row, the reseller and the
   * month's sales, and holds only while the reseller is ACTIVE, the month has not ended, the
   * effective minimum is still the one recorded and the sales are still below it. The
   * achievement is `false`: a month that reached its minimum did reach it, and a late copy
   * of the sentence is still true.
   */
  RESELLER_MINIMUM_REMINDER: true,
  /*
   * Round 5A-2: `true` since an imported reseller's first month. The achievement is derived from
   * the reseller's sales for a month; one the previous bot sold into, before the import, is not
   * a state this installation observed, so the notice must be refusable at send time (the reader
   * answers it from the notice row and the reseller's import date, nothing else).
   */
  RESELLER_MINIMUM_ACHIEVED: true,
  // Round N: both are terminal facts about work already done.
  WALLET_MASS_CREDITED: false,
  SERVICE_GIFT_APPLIED: false,
  /*
   * Phase A2: both `true`. What an operator wrote is a sentence about NOW — "your payment is
   * fixed", "please try again" — and one that leaves the queue a day later, after a block
   * was lifted or a long outage, is a message nobody would have sent then. The reader holds
   * while the message is younger than `DIRECT_MESSAGE_STALE_AFTER_MS` and its customer is
   * still the tenant's; afterwards the row is SUPERSEDED, unsent, and the operator sees so.
   */
  DIRECT_MESSAGE: true,
  DIRECT_MESSAGE_MEDIA: true,
  /*
   * Phase E3: `true`. A notice is about a window: once the incident is cancelled, or the
   * notice is older than `INCIDENT_NOTICE_STALE_AFTER_MS`, it is superseded unsent.
   */
  INCIDENT_NOTICE: true,
  /*
   * R4 A5: all three `false`. A ledger entry is append-only, so an adjustment cannot stop
   * having happened. An unblock followed by a new block before the send is not superseded
   * here: the dispatcher's contact read answers BLOCKED for that customer and nothing goes.
   */
  WALLET_ADMIN_CREDITED: false,
  WALLET_ADMIN_DEBITED: false,
  REFERRAL_COMMISSION_CREDITED: false,
  ACCOUNT_UNBLOCKED: false,
  /*
   * R5C-1 item 4: `false`. A SUCCEEDED operation's frozen targets and the order's frozen line
   * cannot stop having happened, and a late copy of the receipt is still true.
   */
  SERVICE_TRAFFIC_ADDED: false,
  SERVICE_TIME_ADDED: false,
  /*
   * Round 10, D1: `true` both. "Your wallet does not cover the automatic renewal" stops being
   * true once the period is renewed (automatically or by hand), the customer switched it off,
   * the installation switched the feature off, or the wallet now covers the quote; "the price
   * rose" stops once the period is renewed or the consent is gone. The reader decides from the
   * run row, the service's current deadline, the preference and the ledger.
   */
  SERVICE_AUTO_RENEW_FUNDS_SHORT: true,
  SERVICE_AUTO_RENEW_PRICE_CHANGED: true,
  /*
   * Round 11, C2: `true`. "Your reseller standing was suspended" stops being true when an
   * administrator extends the date before the message leaves: the reader holds only while the
   * reseller is still SUSPENDED with the expiry's own mark; otherwise the row is SUPERSEDED
   * unsent. (Lead finding on the first version, which declared `false` and could send that
   * false message after a quick extension.)
   */
  RESELLER_EXPIRED: true,
  /*
   * PR-3: `true`. "This service will be deleted" stops being true once it is renewed or
   * resumed (a new cycle), terminated, or the feature is switched off: the reader holds only
   * while the run is still SCHEDULED, the service is still in the run's state since the run's
   * moment, and the flag is on.
   */
  SERVICE_AUTO_DELETE_WARNING: true,
  // PR-2: an operator's own message, and the answer to the customer's own request.
  RESELLER_REQUEST_MESSAGE: false,
  RESELLER_REQUEST_DECISION: false,
  /*
   * PR-6: both `false` here, and both re-judged by their facts reader instead: a link no longer
   * open, or a period paid by send time, answers null and nothing is sent.
   */
  HOSTED_BOT_ACTIVATION_LINK: false,
  HOSTED_BOT_FEE_SHORT: false,
  // PR-4: a sign-in happened; that stays true.
  RESELLER_WEB_NEW_DEVICE: false,
  // PR-5: a frozen daily snapshot; it stays the day's report.
  RESELLER_WEB_EXPIRING_DIGEST: false,
  RESELLER_WEB_DAILY_SALES: false,
  RECOVERY_SELECTION: true,
  RECOVERY_CHECKOUT: true,
  RECOVERY_EXPIRED: true,
  RECOVERY_INACTIVE: true,
};

/**
 * Whether a kind is a REMINDER that the tenant's quiet hours hold back (HF-A9).
 *
 * A reminder is something the product decided on its own clock to tell a customer — a
 * deadline approaching, an allowance running down, a balance gone low, an unpaid invoice.
 * The owner's rule is that one falling due inside the quiet window is not sent at night:
 * the dispatcher moves the queued row's `next_attempt_at` to the window's end, spends no
 * attempt and writes nothing else, so it is neither dropped nor duplicated.
 *
 * `false` is everything else, and on purpose: a reply to something the customer just did
 * (a recorded transfer, a cancelled order, a ticket reply) is expected NOW, and an outcome
 * about their money or their order (rejected, refunded, credited, delivered, failed) is a
 * fact they are waiting on. Holding either until morning would make the product look
 * broken to a customer who is awake and acting.
 *
 * A Record over every kind, like `CUSTOMER_NOTIFICATION_PRECONDITIONS`, so a kind added
 * later has to decide. And every `true` here MUST also be `true` there: a held reminder is
 * sent hours after it was raised, and it may only be sent if what it reminds about still
 * holds — the owner's "not sent without reason once it has expired or become invalid".
 * `tests/unit/reminder-quiet-hours.test.ts` pins that implication.
 */
export const CUSTOMER_NOTIFICATION_QUIET_HOURS: Readonly<
  Record<CustomerNotificationKind, boolean>
> = {
  PAYMENT_REJECTED: false,
  PAYMENT_EXPIRED: false,
  ORDER_EXPIRED: false,
  SERVICE_ACTION_SUCCEEDED: false,
  SERVICE_ACTION_FAILED: false,
  SERVICE_PROVISION_DELAYED: false,
  PAYMENT_TRANSFER_RECORDED: false,
  ORDER_CANCELLED: false,
  DIGITAL_ORDER_DELIVERED: false,
  DIGITAL_ORDER_PREPARING: false,
  DIGITAL_ORDER_REFUNDED: false,
  DIGITAL_STARS_REFUND_COMPLETED: false,
  DIGITAL_SUBSCRIPTION_ENDING: true,
  DIGITAL_SUBSCRIPTION_ENDED: true,
  WALLET_TOPUP_CREDITED: false,
  ORDER_REFUNDED_TO_WALLET: false,
  // The service reminders: every slot of both families, including the after-the-fact notice.
  SERVICE_EXPIRY_FIRST: true,
  SERVICE_EXPIRY_SECOND: true,
  SERVICE_EXPIRED: true,
  SERVICE_USAGE_FIRST: true,
  SERVICE_USAGE_SECOND: true,
  SERVICE_USAGE_FINAL: true,
  TRIAL_NOT_DELIVERED: false,
  RECEIPT_CREDITED_TO_WALLET: false,
  WALLET_TOPUP_GIFT_CREDITED: false,
  GATEWAY_LATE_PAYMENT_CREDITED: false,
  REFUND_COMPLETED: false,
  GATEWAY_PAYMENT_FAILED: false,
  SERVICE_REFUND_REQUEST_REGISTERED: false,
  SERVICE_REFUND_REQUEST_APPROVED: false,
  SERVICE_REFUND_REQUEST_REJECTED: false,
  SERVICE_TRANSFER_RECEIVED: false,
  TICKET_REPLY: false,
  SERVICE_EXPIRY_EARLY: true,
  SERVICE_EXPIRY_DAY: true,
  WALLET_LOW_BALANCE: true,
  /*
   * Both reminders, so both are held. A pending attempt's window is at most an hour, so a
   * reminder held past its deadline is SUPERSEDED at the window's end by its own
   * precondition — the attempt has lapsed, and the expiry sweep tells the customer that
   * instead. That is the owner's rule applied as written: held, not dropped, and not sent
   * once it has stopped being true.
   */
  PAYMENT_PENDING_REMINDER: true,
  ORDER_PENDING_REMINDER: true,
  // HF-A7: support's file on a ticket reply is part of the reply, sent with its text — never held.
  TICKET_REPLY_ATTACHMENT: false,
  // R2: the result of a renewal the customer just paid for is expected NOW.
  SERVICE_RENEWED: false,
  // Round N, package D: the month-end reminder is held like every reminder; the achievement is not.
  RESELLER_MINIMUM_REMINDER: true,
  RESELLER_MINIMUM_ACHIEVED: false,
  WALLET_MASS_CREDITED: false,
  SERVICE_GIFT_APPLIED: false,
  // Phase A2: an operator chose to write now; never held until morning.
  DIRECT_MESSAGE: false,
  DIRECT_MESSAGE_MEDIA: false,
  // Phase E3: an operator chose to tell customers now.
  INCIDENT_NOTICE: false,
  // R4 A5: an administrator acted now; the customer is told now.
  WALLET_ADMIN_CREDITED: false,
  WALLET_ADMIN_DEBITED: false,
  REFERRAL_COMMISSION_CREDITED: false,
  ACCOUNT_UNBLOCKED: false,
  // R5C-1: the receipt of a package the customer just paid for is expected NOW.
  SERVICE_TRAFFIC_ADDED: false,
  SERVICE_TIME_ADDED: false,
  // Round 10, D1: a sweep's notice, held like every reminder.
  SERVICE_AUTO_RENEW_FUNDS_SHORT: true,
  SERVICE_AUTO_RENEW_PRICE_CHANGED: true,
  // Round 11, C2: an account-standing fact, told when it happens (as ACCOUNT_UNBLOCKED is).
  RESELLER_EXPIRED: false,
  /*
   * PR-3: NOT held. The deletion is never planned sooner than `warn_hours` after the warning was
   * raised, so a warning held until morning would eat the customer's window to renew.
   */
  SERVICE_AUTO_DELETE_WARNING: false,
  // PR-2: an operator wrote, or decided, now; the applicant is told now.
  RESELLER_REQUEST_MESSAGE: false,
  RESELLER_REQUEST_DECISION: false,
  /*
   * PR-6: not held. The link is the owner's act, now; the fee notice is once a day during a
   * grace window only days long, and holding it until morning would eat into it.
   */
  HOSTED_BOT_ACTIVATION_LINK: false,
  HOSTED_BOT_FEE_SHORT: false,
  // PR-4: a sign-in happened; that stays true.
  RESELLER_WEB_NEW_DEVICE: false,
  // PR-5: a frozen daily snapshot; it stays the day's report.
  RESELLER_WEB_EXPIRING_DIGEST: false,
  RESELLER_WEB_DAILY_SALES: false,
  RECOVERY_SELECTION: true,
  RECOVERY_CHECKOUT: true,
  RECOVERY_EXPIRED: true,
  RECOVERY_INACTIVE: true,
};

/**
 * The one template each kind renders as.
 *
 * Frozen here rather than chosen by the producer, and that is the whole reason the kinds
 * are a closed set. A producer that could pass a template key could send a customer any
 * string in the catalogue from a background loop, and the audit trail would say only
 * that "a notification" was sent.
 *
 * Two of the first six are keys that have existed with no producer since the phase that
 * declared them — `bot.order.expired` since 4B and `bot.service.provision_delayed`
 * since 4D. They were the right sentences all along and had no lane to travel on.
 */
export const CUSTOMER_NOTIFICATION_TEMPLATES: Readonly<
  Record<CustomerNotificationKind, TemplateKey>
> = {
  PAYMENT_REJECTED: 'bot.payment.rejected',
  PAYMENT_EXPIRED: 'bot.payment.expired',
  /*
   * R11 A11: the order's own payment message, edited into its expired state (summary kept,
   * nothing that pays). `bot.order.expired` stays the REFUSAL of a draft past its hold.
   */
  ORDER_EXPIRED: 'bot.order.expired_screen',
  SERVICE_ACTION_SUCCEEDED: 'bot.service.action_succeeded',
  SERVICE_ACTION_FAILED: 'bot.service.action_failed',
  SERVICE_PROVISION_DELAYED: 'bot.service.provision_delayed',
  /*
   * The SAME keys the interactive path already renders.
   *
   * No new template, and that is the point: this lane is not saying something new,
   * it is delivering the sentence a 429 stopped. A second wording would mean a
   * customer who hit the rate limit read different words from one who did not.
   */
  PAYMENT_TRANSFER_RECORDED: 'bot.payment.received_for_review',
  /*
   * R11 A11: the interactive answer is now the cancelled SCREEN edited onto the order's
   * message, so the fallback renders that same screen (the rule above: one wording).
   */
  ORDER_CANCELLED: 'bot.order.cancelled_screen',
  DIGITAL_ORDER_DELIVERED: 'bot.order.digital_delivered',
  DIGITAL_ORDER_PREPARING: 'bot.order.digital_preparing',
  DIGITAL_ORDER_REFUNDED: 'bot.order.digital_refunded',
  DIGITAL_STARS_REFUND_COMPLETED: 'bot.refund.digital_stars_completed',
  DIGITAL_SUBSCRIPTION_ENDING: 'bot.digital.subscription_ending',
  DIGITAL_SUBSCRIPTION_ENDED: 'bot.digital.subscription_ended',
  WALLET_TOPUP_CREDITED: 'bot.wallet.topup_credited',
  ORDER_REFUNDED_TO_WALLET: 'bot.order.refunded_to_wallet',
  /*
   * One frozen sentence per threshold. None carries a figure — the lane has no payload,
   * and «سه روز» inside the sentence is the same information a `{days}` placeholder
   * would carry with none of the machinery a placeholder needs.
   */
  SERVICE_EXPIRY_FIRST: 'bot.service.expiry_first',
  SERVICE_EXPIRY_SECOND: 'bot.service.expiry_second',
  SERVICE_EXPIRED: 'bot.service.expired',
  SERVICE_USAGE_FIRST: 'bot.service.usage_first',
  SERVICE_USAGE_SECOND: 'bot.service.usage_second',
  SERVICE_USAGE_FINAL: 'bot.service.usage_final',
  TRIAL_NOT_DELIVERED: 'bot.trial.not_delivered',
  /*
   * None with a placeholder: the lane carries no payload, and the figures are on the
   * wallet page, derived from the ledger.
   */
  RECEIPT_CREDITED_TO_WALLET: 'bot.payment.receipt_credited_to_wallet',
  WALLET_TOPUP_GIFT_CREDITED: 'bot.wallet.topup_gift_credited',
  GATEWAY_LATE_PAYMENT_CREDITED: 'bot.payment.gateway_late_credited',
  REFUND_COMPLETED: 'bot.refund.completed',
  GATEWAY_PAYMENT_FAILED: 'bot.payment.gateway_failed',
  SERVICE_REFUND_REQUEST_REGISTERED: 'bot.service.refund_request_registered',
  SERVICE_REFUND_REQUEST_APPROVED: 'bot.service.refund_request_approved',
  SERVICE_REFUND_REQUEST_REJECTED: 'bot.service.refund_request_rejected',
  SERVICE_TRANSFER_RECEIVED: 'bot.service.transfer_received',
  TICKET_REPLY: 'bot.ticket.support_replied',
  SERVICE_EXPIRY_EARLY: 'bot.service.expiry_early',
  SERVICE_EXPIRY_DAY: 'bot.service.expiry_day',
  WALLET_LOW_BALANCE: 'bot.wallet.low_balance',
  PAYMENT_PENDING_REMINDER: 'bot.payment.pending_reminder',
  ORDER_PENDING_REMINDER: 'bot.order.pending_reminder',
  // HF-A7: the file's caption. PLAIN_TEXT, so an over-long override is cut, never refused.
  TICKET_REPLY_ATTACHMENT: 'bot.ticket.support_attachment',
  // R2: the dedicated renewal result, its values read at send time from the operation.
  SERVICE_RENEWED: 'bot.service.renewed',
  // Round N, package D: values read at send time from the notice row and the month's sales.
  RESELLER_MINIMUM_REMINDER: 'bot.reseller.minimum_reminder',
  RESELLER_MINIMUM_ACHIEVED: 'bot.reseller.minimum_achieved',
  WALLET_MASS_CREDITED: 'bot.wallet.mass_credited',
  SERVICE_GIFT_APPLIED: 'bot.service.gift_applied',
  // Phase A2: the operator's text, or the caption, read at send time from the message row.
  DIRECT_MESSAGE: 'bot.direct_message.text',
  DIRECT_MESSAGE_MEDIA: 'bot.direct_message.media',
  // Phase E3: the notice's words, read at send time from the communication row.
  INCIDENT_NOTICE: 'bot.incident.notice',
  // R4 A5: values read at send time from the ledger entry the notification names.
  WALLET_ADMIN_CREDITED: 'bot.wallet.admin_credited',
  WALLET_ADMIN_DEBITED: 'bot.wallet.admin_debited',
  REFERRAL_COMMISSION_CREDITED: 'bot.wallet.referral_commission_credited',
  ACCOUNT_UNBLOCKED: 'bot.account.unblocked',
  // R5C-1 item 4: values read at send time from the operation the notification names.
  SERVICE_TRAFFIC_ADDED: 'bot.service.addon_traffic_added',
  SERVICE_TIME_ADDED: 'bot.service.addon_time_added',
  // Round 10, D1: values read at send time from the run row's snapshot.
  SERVICE_AUTO_RENEW_FUNDS_SHORT: 'bot.service.auto_renew_funds_short',
  SERVICE_AUTO_RENEW_PRICE_CHANGED: 'bot.service.auto_renew_price_changed',
  // Round 11, C2: no values; the sentence names nothing but the standing.
  RESELLER_EXPIRED: 'bot.reseller.expired',
  // PR-3: values read at send time from the auto-delete run row.
  SERVICE_AUTO_DELETE_WARNING: 'bot.service.auto_delete_warning',
  // PR-2: values read at send time from the message row / the request row.
  RESELLER_REQUEST_MESSAGE: 'bot.reseller_request.message_from_owner',
  RESELLER_REQUEST_DECISION: 'bot.reseller_request.rejected',
  // PR-6: values read at send time from the request row / the notice row.
  HOSTED_BOT_ACTIVATION_LINK: 'bot.hosted_bot.activation_link',
  HOSTED_BOT_FEE_SHORT: 'bot.hosted_bot.fee_short',
  // PR-4: no values; a sign-in from a new device.
  RESELLER_WEB_NEW_DEVICE: 'bot.reseller_web.new_device',
  // PR-5: values read at send time from the day's report row.
  RESELLER_WEB_EXPIRING_DIGEST: 'bot.reseller_web.expiring_digest',
  RESELLER_WEB_DAILY_SALES: 'bot.reseller_web.daily_sales',
  RECOVERY_SELECTION: 'bot.recovery.selection',
  RECOVERY_CHECKOUT: 'bot.recovery.checkout',
  RECOVERY_EXPIRED: 'bot.recovery.expired',
  RECOVERY_INACTIVE: 'bot.recovery.inactive',
};

/**
 * Reseller-phase PR-6: the kinds whose words are NEVER stored after delivery.
 *
 * Round 11 B1 keeps a delivered message's rendered text on its row (`rendered_text`) for the
 * mini app's notification centre. A kind whose values carry a live credential cannot be kept
 * that way: `HOSTED_BOT_ACTIVATION_LINK` renders a one-time activation token into its link,
 * and a plaintext copy in the database is that token at rest — the activation keeps only its
 * hash on purpose. Such a message exists only in the Telegram message itself; its row records
 * the delivery with no text, and the centre does not list it.
 */
export const CUSTOMER_NOTIFICATION_TEXT_NOT_STORED: readonly CustomerNotificationKind[] = [
  'HOSTED_BOT_ACTIVATION_LINK',
];

/**
 * Where a queued message gets to.
 *
 * `SERVICE_DELIVERY_STATES` is the parent of this list and the first four mean exactly
 * what they mean there, including the rule that matters most: `UNCONFIRMED` is never
 * retried automatically, because a retried "your payment was rejected" is a customer
 * wondering which message is true.
 *
 * - `PENDING` — queued, or definitely refused and not yet out of attempts. The only
 *   state the dispatcher claims. A definite refusal changed nothing, so it stays here
 *   rather than earning a fifth value; `SERVICE_DELIVERY_STATES` makes the same choice.
 *   A RATE LIMIT also stays here and is not an attempt — see
 *   `CUSTOMER_NOTIFICATION_MAX_ATTEMPTS`.
 * - `DELIVERED` — Telegram accepted it.
 * - `UNCONFIRMED` — the outcome was `UNKNOWN`: a timeout, a 5xx, or a 2xx whose body
 *   would not parse. The customer MAY have it. **A 429 is NOT one of these** — ADR 0030
 *   §2 states why, and it is the one place this list deliberately departs from the
 *   docblock on `SERVICE_DELIVERY_STATES`.
 * - `FAILED` — definitely refused `CUSTOMER_NOTIFICATION_MAX_ATTEMPTS` times. Something
 *   is wrong that another attempt will not fix: the customer has blocked the bot, or the
 *   token is dead.
 * - `SUPERSEDED` — claimed, then the precondition said the fact had stopped being true.
 *   Its own state rather than `DELIVERED` or `FAILED`, because it is neither: nothing was
 *   sent and nothing went wrong. Folding it into either would make one of those two
 *   counts a lie, and the counts are what an operator reads.
 */
export const CUSTOMER_NOTIFICATION_STATES = [
  'PENDING',
  'DELIVERED',
  'UNCONFIRMED',
  'FAILED',
  'SUPERSEDED',
] as const;
export type CustomerNotificationState = (typeof CUSTOMER_NOTIFICATION_STATES)[number];
export const customerNotificationStateSchema = z.enum(CUSTOMER_NOTIFICATION_STATES);

/** The states a background pass may act on. Everything else is resolved. */
export const CUSTOMER_NOTIFICATION_CLAIMABLE_STATES: readonly CustomerNotificationState[] = [
  'PENDING',
];

export type CustomerNotificationEvent = 'DELIVER' | 'LOSE_TRACK' | 'EXHAUST' | 'SUPERSEDE';

/**
 * Every exit from `PENDING`, and there is no way back into it.
 *
 * A refusal below the ceiling is not an edge here for the same reason it is not a state:
 * it leaves the row exactly as it was. The edges are the four ways a queued message stops
 * being queued.
 */
export const CUSTOMER_NOTIFICATION_MACHINE: StateMachineDefinition<
  CustomerNotificationState,
  CustomerNotificationEvent
> = {
  name: 'CustomerNotification',
  initial: 'PENDING',
  states: CUSTOMER_NOTIFICATION_STATES,
  terminal: ['DELIVERED', 'UNCONFIRMED', 'FAILED', 'SUPERSEDED'],
  transitions: [
    { from: 'PENDING', to: 'DELIVERED', on: 'DELIVER' },
    { from: 'PENDING', to: 'UNCONFIRMED', on: 'LOSE_TRACK' },
    { from: 'PENDING', to: 'FAILED', on: 'EXHAUST' },
    { from: 'PENDING', to: 'SUPERSEDED', on: 'SUPERSEDE', guard: 'preconditionNoLongerHolds' },
  ],
};

/**
 * How many DEFINITE refusals before the lane gives up on a message.
 *
 * Three, matching `DELIVERY_MAX_ATTEMPTS`, and matching it on purpose: both are the same
 * judgement about the same transport — a Telegram send refused three times is being
 * refused for a reason a fourth attempt does not change.
 *
 * What counts as an attempt is the part worth stating. An attempt is an outcome SOMEBODY
 * OBSERVED about this message: Telegram accepted it, or Telegram rejected it. A rate
 * limit is neither — it is Telegram declining to look at it yet — so it does not spend
 * one. Spending attempts on rate limits would fail a message that was never rejected on
 * its merits, and it would do so in exactly the conditions that cause rate limits, which
 * is when the most customers are waiting.
 */
export const CUSTOMER_NOTIFICATION_MAX_ATTEMPTS = 3;

/**
 * How long after a definite refusal the lane tries again.
 *
 * Only for a refusal. A RATE LIMIT waits for Telegram's own `retry_after` instead, and
 * that preference is the rule the transport already states: a back-off we invented would
 * be ruder or slower than the number the server asked for.
 */
export const CUSTOMER_NOTIFICATION_BACKOFF_MS = 60_000;

/**
 * The bound on one pass.
 *
 * ADR 0030 §4: fairness is the loop's scope and this bound, not a second rate budget.
 * Oldest-first within the bound is what stops one customer's backlog monopolising a pass.
 */
export const CUSTOMER_NOTIFICATION_SWEEP_LIMIT = 200;
