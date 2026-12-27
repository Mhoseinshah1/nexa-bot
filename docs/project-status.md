# Project status and standing decisions

This file was moved verbatim out of `CLAUDE.md` on 2026-10-24. It holds project history and the per-feature standing decisions; the rules here are binding exactly as they were in `CLAUDE.md`. The coding rules are also repeated in `.claude/skills/nexa-conventions` under "Domain invariants".

## Contents

- [Phases and status](#phases-and-status)
- [Owner-defined main-menu buttons (R10 D2)](#owner-defined-main-menu-buttons-r10-d2)
- [Authentication and authorization](#authentication-and-authorization)
- [Payments and gateways (TonPays)](#payments-and-gateways-tonpays)
- [Phone verification (R11 B7, NEXA v095 PR-4)](#phone-verification-r11-b7-nexa-v095-pr-4)
- [Providers and panels (Phase 3)](#providers-and-panels-phase-3)
- [Pricing, referral and resellers](#pricing-referral-and-resellers)
- [Virtual Services decisions](#virtual-services-decisions)
- [Money rules](#money-rules)
- [Phase 4 product rules](#phase-4-product-rules)
- [Automatic renewal (Round 10, D1)](#automatic-renewal-round-10-d1)
- [Default customer copy (R12 F3)](#default-customer-copy-r12-f3)
- [Phase 2 control plane](#phase-2-control-plane)
- [Phase 6 capacity and usernames](#phase-6-capacity-and-usernames)
- [Phase 6A creator panel](#phase-6a-creator-panel-میزبانیها-pr-3)
- [Phase 6B tenant backup, move, export and enter](#phase-6b-tenant-backup-move-export-and-enter)
- [Reseller web panel](#reseller-web-panel)
- [Deployment](#deployment)
- [Backup](#backup)
- [Cleanup after a Mirza import (v0.9.7)](#cleanup-after-a-mirza-import-v097)
- [Recovery](#recovery)
- [Real-panel acceptance](#real-panel-acceptance)
- [Operational events](#operational-events)
- [Post-v1.11.0 production acceptance](#post-v1110-production-acceptance-owner-brief-fixes-ai)

## Phases and status

Tenant-aware Telegram service-sales platform. TypeScript, NestJS, PostgreSQL 16,
Redis, React. One codebase, several process roles. (No queue library and no
Telegram framework are installed yet — the webhook is parsed at the boundary
and the notification dispatcher polls Postgres.)

**Phases 0, 1 and 2 are done: foundation, identity and RBAC, then the control
plane** — templates, settings, feature flags, notifications and the operational
log. **Phase 3 is done**: 3A gave providers, panels, credentials and health; 3B
added the MHSanaei/3x-ui v3.7.0 adapter; 3C a dedicated `monitor` process role
that keeps panel health up to date on a schedule; 3D the Web Admin. **Telegram
Backup V1 is done** — the disaster-recovery pipeline, ADR-0025 and
`docs/backup.md`. **Web Admin Disaster Recovery is done** — one operational
section, a fourth `recovery` process role, and a real cutover by database rename
(ADR-0028).

**Phase 4 is the product, and it is done.** 4A customers; 4B catalogue and
orders; 4C wallet, payments and settlement; 4D the `provisioner` process role
that turns a paid order into an account on a panel; 4E suspend, resume,
terminate and usage; 4F renew, add traffic and add time; 4G the payment
outcomes an operator or a deadline produces; 4H the customer notification lane
(ADR-0030) and the two actions a customer can take on their own order; 4I the
Telegram bootstrap surface; 4J the final hardening pass
(`docs/phase4j-audit.md`).

**An order the installation cannot deliver is refunded, not queued.** The owner
removed `PAID_UNFULFILLED` and everything built on it — the operator retry, the
reassignment, `orders.fulfil` — in favour of one automatic outcome. See the four
money rules below.

## Owner-defined main-menu buttons (R10 D2)

Owner-defined buttons on the customer main menu, added from the Web Admin: a **link** (opens
a URL) or **content** (a stored text, photo or document the bot sends). Binding rules; the
reasoning is ADR-0036.

- **Off by default** (`custom_menu_buttons`, switched from the Web Admin's features page). Off, no
  custom button is drawn on any keyboard and a tap on a stale one is answered
  `bot.custom_button.unavailable`; the registry buttons are exactly as before.
- **Placed through the builder**, never in `bot.main_menu`. A layout that places a custom button is
  stored as `v: 2` (`custom:<uuid>` rows); one that places none is **always `v: 1`**, so a tenant
  that never uses the feature is untouched by a rollback. A `v: 2` head read by an older release
  falls back to the projection (the recorded `bot_menu.published_unreadable` degrade).
- **A custom button is always gated** (flag, archive, sending bot), so it never keeps a keyboard
  non-empty. "Per bot" means which bots show it.
- **A route is not authority.** The tap re-decides from state (flag, archive, bot, the PUBLISHED
  layout). A custom label routes to the map VALUE `mb:<uuid>`; typed `mb:<uuid>` routes nothing; a
  registry label always wins a collision.
- **Content is bytes, never a `file_id`**, under the ticket-file allow-list; a link must pass the
  https-only grammar; the operator's text is a value of a plain-text template. Limits: 20 buttons,
  label 64, text 4096, caption 1024, 50 MB per tenant. A button is archived, never deleted.
- **Owner's real-bot acceptance** (not done by the tests): an inline URL button opens, a multipart
  photo and document arrive, the reply keyboard shows the custom label and its style.

## Authentication and authorization

Authentication and authorization are real. Every new write path takes a
`ScopeContext` and an `ActorContext` and checks a permission through the guard —
never by inspecting an actor's type, and never by not drawing a button.

**What the lucky wheel may promise** (owner, 2026-12-22, W04 and W05). A won award is its own
reservation: from the spin on it holds its prize's quota and its value, in the shop's day and month
of the spin. It is spent when delivered or settled by hand, and given back only by an operator's
confirmed non-delivery that the records do not contradict; closing the follow-up releases nothing.
When any prize that could be drawn has no room, the wheel answers "paused" before the draw: no
award, no cooldown, odds unchanged. Budgets, quotas and accounting values are the owner's, empty by
default, and an unstated value is shown as unknown, never as zero. The test card in the Web Admin
tries one published prize and one outcome without reading or writing anything real.

**What a sale cost** (owner, 2026-12-22, W12 first part). The owner states procurement, supplier and
provider costs per product or panel, from a moment on; both settlement paths copy the ones in force
onto the order once, and what was really charged is appended later with its evidence. Unknown is
never zero, nothing is backfilled, and no profit is computed. `docs/order-costs.md`.

**Traffic and time by the amount** (owner, 2026-12-22, W01 and W02). Beside the packages, the owner
may price one GB and one day, with a minimum, maximum and step per panel or product. Off and
unpriced until the owner says otherwise. Both together are one order, one charge and one panel
write, behind `combined_service_addon`, on Marzban and RickPanel only; a half-applied or unanswered
write stays UNKNOWN for a person. `docs/custom-addons.md`.

**Funnel, campaign links and purchase recovery** (owner, 2026-12-22, W09 to W11). Off, with no figure
chosen, until the owner states retention, the attribution window and how often a customer may be
written to. Orders and payments are read, never recorded twice. A paid order counts for at most one
campaign link, by last touch; the report says attributed, never caused. A recovery message is asked
about again before every send. `docs/growth.md`.

**Step-up before a sensitive write** (owner, 2026-12-22, W16). The acting administrator proves
who they are before: a payment route's key, webhook secret, verify key or bridge address; a
manual wallet adjustment, and a mass wallet credit; creating an administrator, changing their
roles, and creating, editing or deleting a role; a permission override. The password always,
and a code or backup code when THEIR two-step sign-in is on. Two-step sign-in stays optional.
The check is the server's (`requireStepUp`, `surfaces/web/step-up.ts`): without a proof the
answer is `auth.step_up_required` and nothing is done. An entered session is checked against
the installation owner's own account. No other surface reaches these writes
(`tests/unit/step-up-routes.test.ts`); Telegram's `/role` only says where to go.

**Permission overrides** (W16). One exception per permission and administrator, GRANT or DENY,
with a written reason and an optional expiry that needs no job to take effect. Never on oneself
and never on an owner. The actor must hold everything the target gains, including what comes
back when a DENY is lifted or will lapse. A CRITICAL permission needs the target's username
typed. Audited as `admin.permission_override_set` and `_removed`.

## Payments and gateways (TonPays)

**TonPays (WP11A) is the first external payment gateway, built and NOT yet accepted
against the real provider** (`docs/tonpays-gateway-audit.md`, `OQ-WP10-01`). Three rules,
each a way to credit money nobody approved:

- **Only the inquiry decides.** `completed` AND `paid === true`, read from TonPays' own
  check endpoint, is the one approval. A webhook is a hint that brings an inquiry forward;
  its signature is undocumented and never read. The provider's amounts are metadata.
- **The attempt's 70-minute deadline is checked under the payment's lock**, in
  `PaymentService.confirmGatewayPayment`, whatever its caller believes. A later approval is
  recorded as `LATE_COMPLETION` and settles nothing.
- **A create whose answer was lost is never retried and never re-keyed.** The send is
  stamped before the call; only the provider's own `RATE_LIMIT_EXCEEDED` clears it.

**Card-to-card receipt review happens in BOTH places** (owner, R12 F3 item 8, reversing Payment File
02 §10). The Web Admin approves, rejects or credits to the wallet through the SAME application
methods Telegram uses (`confirmManualTransfer`, `rejectManualTransfer`,
`ReceiptDispositionService.creditToWallet`): no second settlement path; `receipts.review` (the
credit also `users.wallet.credit`); approve asks first. A decision in one place excludes a decision
in the other.

**A TonPays Telegram cancel whose answer was lost is not a cancellation** (owner, Round 11 A8).
While the invoice is open as far as Nexa knows, «❌ لغو فاکتور» stays and the customer may ask
again — a new request row, one in flight at a time, spaced from the lost one; Nexa never repeats
it by itself. A tap once Nexa knows it was cancelled says «فاکتور قبلاً لغو شده»; a paid invoice
is never cancelled (`docs/tonpays-telegram-gateway-audit.md` §21).

**The custom gateway (Round 10 C1) is built and NOT yet accepted against a real bridge**
(`docs/protocols/custom-gateway.md`, `docs/custom-gateway-audit.md`, `OQ-CG-01`). It is Nexa's
OWN protocol — one code-backed type, `CUSTOM`, that a third-party bridge implements; an operator
points the route at a bridge and never defines a provider. The same three rules hold, plus: a
callback NEVER credits by itself (only the bridge's SIGNED inquiry answer, `PAID` with this
attempt's invoice id, reference and exact amount, approves); one per-route secret signs every
direction with its own prefix; the base URL is https-only through the installation's URL policy,
frozen on each attempt, and changed only while the route is DISABLED. The route ships DISABLED.

**Payment button appearance (v1.1.1 candidate).** Web Admin → Payment methods →
a gateway or Wallet → Button appearance. Reading requires `settings.view` and saving
requires `settings.edit` in that tenant. Style and icon inherit independently from the
shared Telegram button settings. Inheritance follows the button's role, including
bonus top-ups. “No icon” hides the shared icon for that method. Mini App checkout
and reseller web top-ups display explicit method colors. Telegram's verified
keyboard capability controls the display of native emoji icons.

The additive `bot.payment_method_appearance` registry entry uses existing tenant
settings storage and needs no migration. Upgrading keeps the shared settings.
Rolling back to v1.1.0 leaves the new values stored and uses its shared appearance.
The retired `addon_time_in_renew_menu` key no longer controls the renewal menu.
Existing rows and renewal template overrides remain in the database. Rolling back
to v1.1.0 restores its interpretation of the saved flag.

## Phone verification (R11 B7, NEXA v095 PR-4)

A customer verifies their OWN phone number by sharing their Telegram contact («📞 Share
Contact»). Two independent rules can ask for it (owner, NEXA v095 PR-4):

- **The bot-wide switch `phone_verification` is off or MANDATORY (A).** On, a customer with
  neither a verified number nor an exemption can do nothing in the bot or the mini app — `/start`,
  any button, message, command, deep link — until they verify. It is the last link of the one
  central guard (captcha → channels → terms → phone); exempt are the verification's own steps and
  exactly what the channel and terms gates let through — «پشتیبانی», `/help` (and `/paysupport`)
  and the promotional opt-out/in (owner, NEXA v096, closes `OQ-V095-P4-01`); a bound
  administrator is never stopped. Only turns pass it: payment
  webhooks and inquiries, provisioning, reminders and the outbox never do. The held action is
  remembered (`customers.phone_resume`) and resumed through the whole guard after verification
  (at least `/start` → the main menu). A verified customer is never asked again; off asks nobody.
- **A route's «برای پرداخت با این درگاه، تأیید شماره لازم است» (C)** works whatever the switch says.
  The route is SHOWN to everybody; an unverified, non-exempt customer who picks it is asked for the
  contact (`bot.phone.gateway_required`, «↩️ انتخاب درگاه دیگر») and, once verified, goes straight to
  that route's payment for the same order or top-up. **No payment row exists before the phone is
  verified:** `phoneRuleRefuses` is asked inside the payment's transaction (every gateway attempt,
  every transfer, order and top-up) and by the checkout before a draft is confirmed; price hold and
  expiry are unchanged. Card-to-card obeys it too.
- **Allowed numbers (B):** `phone_verification.allowed_numbers`, ALL (default) or IRAN_ONLY (+98,
  after normalising `98…` / `0098…`), applied to every verification; a number verified earlier
  keeps its verification, whatever its country.
  **Owner, NEXA v099:** under IRAN_ONLY a customer's OWN non-+98 contact (same ownership rule
  E) is STORED in `customers.phone_number` with `phone_not_accepted_at`, never
  `phone_verified_at`; audited as `customer.phone.self_verify` with `accepted: false`, no
  event. It satisfies no gate and no route rule (C): the gates stop showing «📞 Share Contact»
  and answer `bot.phone.not_accepted` instead (bot, gateway pick, mini app gate
  `PHONE_NOT_ACCEPTED` and `/me.phoneNotAccepted`); nobody is blocked; support and `/help`
  stay reachable. The exemption (D) and an operator's verification open everything as usual.
  Switched to ALL, the stored number counts as verified, decided at READ time
  (`notAcceptedPhoneCounts`): no data migration, reversible. A customer who already has a
  verified number and shares a foreign one under IRAN_ONLY keeps the verified number and
  gets `bot.phone.iran_only` (nothing stored). Customer 360 API: `phoneNotAccepted`
  (read-only; the page is PR-5's).
- **Exemption (D):** Customer 360 «معاف از تأیید شماره» (`users.phone_verification.exempt`, reason
  required, `customer.phone_exemption.grant/revoke`) — an exempt customer is asked by neither A
  nor C. Beside it, «معاف از عضویت اجباری کانال» (the channel exemption) skips the join check in the
  bot and the mini app. On an account transfer the phone exemption does exactly what the channel
  exemption does (owner, NEXA v096, closes `OQ-V095-P4-03`): it stays with the source, the
  preview reports it and both transfer audit rows record it (`sourceKeeps`).
- **Own number only (E).** The contact's `user_id` must be the Telegram id of the customer the
  signed update resolved to; a contact naming nobody or somebody else, and ANY forwarded contact,
  is refused (`commerce.phone_contact_not_own`) and nothing is stored. Stored as E.164 in
  `customers.phone_number` with `phone_verified_at` from the Clock; the main menu keyboard
  replaces the contact keyboard after success. The audit row says how
  (`customer.phone.self_verify` vs an operator's `customer.phone.verify`).
- **The number is never logged in full.** Audit rows, the operations log facts and the Customer
  360 page (for an administrator without `users.phone.verify`) carry `maskPhoneNumber` (`…1234`).
- **The bot's account page (F)** carries neither «📱 تأیید شماره تلفن» nor «📜 تراکنش‌ها»; the wallet
  history itself stays (its `wh:` pages), with no entry from the bot's screens.
  **Closed (owner, NEXA-FIX-V096):** wallet history in the bot is NOT needed; nothing is to be
  added, and the page stays as it is.
  Open: `OQ-R11-B7-03`. `OQ-V095-P4-01..03` closed by the owner in NEXA v096; `P4-04` and
  `P4-05` closed, owner: keep (built as described above).

**A late Telegram Stars charge is credited, once (owner, NEXA v095 PR-4 G, closes
`OQ-R11-B5-04`).** A charge recorded after its attempt's deadline goes to the same late-credit
path TonPays uses (`creditLateGatewayApproval`: `GATEWAY_LATE_CREDIT` under
`<paymentId>:late-credit`, the late-credit notice and ops log) — no switch, no refund, no second
credit however often Telegram delivers it (one charge id per attempt, the ledger's unique
reference). **Money for an attempt that can no longer pay its order is returned too (owner, NEXA
v096, closes `OQ-V095-P4-02`):** a charge recorded for a CANCELLED attempt, or for an order
another payment already settled, goes to the wallet once through the same credit on the R12 F1
`RETURNED` basis — the same notice and `ops.financial.late_credit_returned` as every other
route's returned money; a second charge for one attempt stays the operator's identity mismatch.

**A late approval follows its route's late-payment policy (NEXA-OWNER-BATCH-1 PR-5).** Each
online gateway with a late-credit setting (TonPays, TonPays Telegram, TetraPay, Rialit, custom)
names one of `WALLET` (the old switch on: the payment's own amount to the wallet once), `REVIEW`
(the old switch off: a late completion an operator decides with «تحویل سرویس» or «به کیف پول»
under `payments.reconcile`) or `DELIVER` (the order's service as if paid on time, at its frozen
total, when the product sells, the payment covers it, the panel has room and the customer is not
blocked; otherwise the `WALLET` path with the reason in the operations group). Migration 0322
mapped stored `true`/`false` to `WALLET`/`REVIEW`. A delivery is the late credit plus the
customer's own wallet purchase in ONE transaction; an EXPIRED order is delivered through a
fulfilment order tied to the payment (`lateDeliveryOrderId`), never by reopening a frozen payment
or order. One late credit per payment (`<paymentId>:late-credit`) is the exactly-once guard for
all three. Stars and card-to-card name no policy and keep their rules; an UNKNOWN payment is never
delivered (reconciliation decides it).

## Providers and panels (Phase 3)

**Marzban is the supported mutable provider.** 3X-UI keeps the five
capabilities it has — of which only `CREATE_USER` mutates anything — and gains
no new mutable scope: the owner's correction, recorded in
`docs/phase4e-audit.md`.

Four Phase 3 rules that are easy to break by accident (ADR-0023):

- A panel credential travels **one way**. The repository projection selects the
  three set-at timestamps and never a ciphertext, so no response builder can
  acquire a value. Never add a masked stand-in either — `********` can be
  resubmitted as the real password.
- A provider type is **code**, not a row, and the adapter is resolved before the
  panel row is written. A panel that cannot be operated must not become a row.
- Health is **latest state only**, and `DISABLED` and `UNCHECKED` are projected
  rather than stored. A probe result changes health and nothing else — never a
  status, never a credential.
- Private addresses are **deliberately reachable**; only destinations that are
  never a panel are refused. Redirects are never followed and the socket is
  pinned to a pre-validated address, which is why that code is on `node:http`
  rather than `fetch`.

Four more from Phase 3C:

- There is **one probe implementation**, `panels/application/probe-core.ts`.
  The operator's connection test and the background monitor are two wrappers
  over it. Never copy it; the copy that would silently keep the old behaviour
  is the unattended one that dials panels on a timer.
- The monitor probes **ACTIVE panels only**, and the rule is enforced in the
  discovery query and again in the core. `DISABLED` means the operator said
  stop using this for now.
- Background work takes the SAME tenant probe budget with a **reserve floor**,
  never a second bucket. A second bucket would raise a tenant's total outbound
  rate, which is the bound's whole purpose.
- Nothing about a probe is decided in a process. The per-panel claim and the
  budget are conditional writes; **two monitor replicas are the normal case**,
  briefly, on every rolling update.

### RickPanel last connection (Issue #608)

The 2026-12-15 controlled owner diagnostic settles the single-account UTC
interpretation for the tested installation. Existing grouped usage reads
accept optional timestamps and keep the last known fact when telemetry is
unavailable. The real grouped response contract is open. Telegram, Mini App,
Web Admin and scoped support context use the same stored service history.
Formal RickPanel A9 remains a release gate. See OQ-LC-02 and
[real-panel acceptance](real-panel-acceptance.md#c1--last-connection-online_at-not-run).

### The custom panel — Nexa's own bridge protocol (R10 C2)

**Built, always offered (its feature flag was removed in v0.9.5; the operator reads it as
«پنل کاستوم»), and NOT accepted against a real bridge.** The specification is `docs/protocols/custom-panel.md` (v1); the adapter is
`providers/infrastructure/custom-panel.adapter.ts`. Owner's spec: Nexa's OWN protocol (not
MirzaBot-compatible), JSON over HTTPS, requests signed with a per-panel secret and a
timestamp; create, get (traffic used/limit, expiry, status, last connection), renew / add
traffic / add time, change link, enable / disable / delete, connection links, health; a
`custom` member of `PROVIDER_TYPES` wired into provisioning, the live check, the monitor and
the capacity and health views like the other three; Web Admin to add one (base URL, secret,
timeout) and test it; Persian errors only; the existing service-created logs.

Lead decisions (R10 C2), binding:

- **Only a signed answer can say yes, absent or refused.** Every bridge response is signed
  over its status, the request's nonce and its body hash. An unsigned or wrongly signed 404 is
  a malformed answer, never "account not found" — a wrong base URL must not license a second
  create. An unknown error code, or a known one under the wrong status, is `PROVIDER_ERROR`
  (UNKNOWN for a create), never `PROVIDER_REFUSED` (which refunds).
- **Idempotency on Nexa's operation id, binding on `nexaRef`.** Every write carries
  `operationId` (the provisioning operation's id, the same on every attempt) and `nexaRef`
  (the service's stored `clientId`); the bridge refuses a write on an account bound to
  another ref. A write without an operation id is refused before it is sent. A lookup whose
  `nexaRef` is not this service's is a refusal — neither found nor absent.
- **Absolute allowance targets.** Renew, add traffic and add time are one call carrying the
  targets; an omitted field is unchanged.
- **Descriptor-gated, no provider-type branches.** Https-only and the 32-character
  minimum secret are declared on the descriptor (`transport`,
  `minimumApiTokenLength`) and enforced generically by the panel service. The secret lives in
  the existing encrypted API-token column, one way. A per-panel timeout may only LOWER the
  installation's `PANEL_HTTP_TIMEOUT_MS` (`SafeHttpClient.forBase` takes the minimum).
- **No auto-adoption after a lost create (C2-b not built).** A create whose answer was lost
  and whose account a read then finds bound to the service waits for an operator
  (`provisioning.stalled`, `FOUND_WITHOUT_PROVENANCE`), exactly as on RickPanel. Adopting it
  by its binding is `OQ-C2-01`, the owner's call.
- **Turning the flag off blocks creating NEW custom panels only** (and hides the type from
  the form). Existing custom panels keep being edited, tested, re-keyed, sold onto and
  operated: their services were paid for.
- **Declared without a real-bridge acceptance** — the second recorded deviation from
  declare-after-acceptance (RickPanel's is the first): the capabilities rest on Nexa's own
  specification and a contract test of every operation and failure mode against a mock
  bridge that enforces it. The protocol document's §12 is the acceptance run the first real
  bridge must pass before the flag is turned on in production (`OQ-C2-02`).

## Pricing, referral and resellers

**Discounts and cashback are built (WP8, `docs/wp8-pricing-audit.md`), and so
are the referral program (WP9-A, `docs/wp9-referral-audit.md`) and resellers
(WP9-B, `docs/wp9-reseller-audit.md`).** What remains unbuilt is affiliate,
reseller sub-bots and any other promotion. Do not add them without an explicit
instruction.

Four pricing rules, each a way to charge a customer a number they did not see
or give away money twice:

- There is **one pricing boundary**, `PricingService.price` over the pure
  `pricing-engine.ts`. Checkout, a typed code, the commercial actions and the
  operator's preview all go through it; a second calculation is a second
  answer to "what does this cost".
- A quote is **honoured, never re-priced**. Confirmation re-decides only what
  can make the quote unfulfillable — status, window, limits, first purchase —
  under the rules' row locks in id order, and refuses with
  `DISCOUNT_NO_LONGER_VALID` rather than charging a different figure. A code
  re-quotes a draft from its OWN snapshot, never from today's price.
- A limit counts **live redemptions** (order `AWAITING_PAYMENT` or `PAID`),
  asked of the order at read time; there is no counter. A customer is told one
  sentence for every code refusal — the reason is an oracle for guessing codes.
- Cashback is **earned once, at delivery** (an op of the order's `PURCHASED_AS`
  type `SUCCEEDED`), by the provisioner loop's sweep, never by hooks at each
  success site. A refund reverses it by the cumulative target, so partial
  refunds sum to one full one; what the balance cannot cover is recorded as
  unrecovered and never collected. The reversal judges the promise's state
  only under the customer's wallet lock.

Three referral rules, each a way to pay a commission that was never owed:

- An attribution is made **only at registration**, from the new customer's own
  `/start ref-…`, and is never changed afterwards. A refused one is audited as
  DENIED and the customer is told nothing different — the greeting is not an
  oracle for which codes exist. Because a referrer always registered first, the
  lock order referee-then-referrer has no cycle.
- A commission is **promised at confirmation** by `PricingService.redeem` and
  **earned at delivery** by the provisioner sweep, into the REFERRER's wallet
  under the referrer's lock. First-order scope is decided under that lock, at
  earn time, and the partial unique index is the same rule for a writer that
  forgets it. A trial is never promised.
- The reversal runs **inside the refund's transaction**, after the cashback
  one, by the same cumulative target, never below zero; the shortfall is
  recorded, never collected.

The membership (signup) gift and its R10 D5 amendment:

- The recorded owner rule (`docs/customer-ux-completion-audit.md` §I) is
  "eligibility is the accepted attribution, and nothing else": both sides may
  claim from the attribution on, with no purchase. **R10 D5 (b) amends it,
  behind `referral_abuse_guard` (default OFF)**: with the guard on and
  `referral.abuse.gift_unlock = ON_FIRST_PAID_PURCHASE`, neither side is payable
  before the referee's first paid, DELIVERED order (the commission earner's own
  "delivered"; never a trial, never a Mirza referral), read both by the claim
  button and inside the claim's locked set. `referral.abuse.referrer_daily_gift_cap`
  pays a referrer at most that many shares per local day (the rest waits for the
  next day; the referee's share is never capped), and
  `referral.abuse.referrer_daily_commission_cap` DEFERS a commission over the
  cap to the next local day (`not_before`, migration 0283), never voids it. No
  new grant path: the claim is still the only payer. Turning the guard on or off
  never changes a stamped side or a balance — no clawback, no retroactive grant;
  off is the old rule with nothing to undo. Open points: `open-questions.md`
  OQ-D5-01..04.

The invited-friends list (R11 B3, `referral_friends_list`, default OFF): the mini app's referral
screen lists the customer's OWN referees, newest first, in pages of 20 (the cursor is the only
input; the referrer is the session's customer), with summary counts over all of them. Read-only —
no money moves, nothing is sent, nothing is locked. A friend is a first name or a masked username
(`@ab***`) or nothing, a join date and ONE status read from the purchase commission: joined, first
purchase done (a delivered paid purchase), reward pending (a commission still PENDING, with the
R10 D5 `not_before` shown while its day is ahead) or reward paid (EARNED for more than nothing).
Imported (MIRZA) attributions are listed, because the screen's «دعوت‌شده» figure counts them. Never
a Telegram id, phone or last name — they are not even read. Open points: `open-questions.md`
OQ-R11-B3-01..04.

The `/start` captcha (R10 D5 (a), `start_captcha`, default OFF): only a
customer CREATED while it is on is asked (the row is written in the
registration transaction); existing and imported customers never are,
administrators never are, and turning it off frees everybody waiting. A wrong
answer costs an attempt and, at the limit, a cooldown — never a block, never a
status change. It is the first check of the bot's gate chain and a mini-app
gate (`CAPTCHA`). Open points: OQ-D5-05..07.

The question's kind is the setting `captcha.kind` (owner decision, reseller-panel
phase): `MATH` (default, exactly the old sum), `IMAGE_NUMBER` (a server-drawn PNG,
about 320x120, of a 4-digit number the customer TYPES; pure-JS rasteriser and
`pngjs`, never on disk), `EMOJI` (named in the text, four of twenty fixed
emoji), `WORD_NUMBER` (10-99 in Persian words, four Latin-digit buttons) or
`RANDOM` (one of the four per new question). A PENDING question keeps the kind it
was asked with. The picture's answer lives only in the row's `answer_text`; callback
data is `hc:<question>:<0-3|r>` and never holds it. «🔄 تصویر جدید» is a new question,
not a spent attempt, three per question. Attempts, expiry, cooldown, who is asked and
the gate order are unchanged. The mini app answers `IMAGE_NUMBER` itself (image
endpoint, digit input, refresh); the other kinds are answered in the chat.

Four reseller rules, each a way to sell below cost or on credit nobody granted:

- A reseller is a customer with an **ACTIVE** reseller row; SUSPENDED is an
  ordinary customer, with no discount and no reseller-only product.
  Margin, discount, commission and cashback are four things: the
  reseller layer is a `TIER_PRICE` or `USER_OVERRIDE` step that REPLACES the
  subtotal, so a margin is never recorded as a discount.
- Entitlement is **one evaluator**, `decideEntitlement`, deny-by-default per
  dimension (operation, catalogue, panel, bot). The catalogue is a courtesy
  held to it by a unit test over every grant subset; confirmation decides
  again, authoritatively, in `ResellerService.recordPurchase`.
- A quote is **honoured, never re-priced**: confirmation compares the quoted
  layer with the layer the live terms produce and refuses
  `RESELLER_TERMS_CHANGED` when the cost, step or rule differs. A change that
  leaves the price as quoted (a list-priced reseller suspended, a customer
  registered onto a list-priced tier) confirms under the standing in force at
  confirmation, audience and entitlement included. `order_reseller_terms` is
  written once; history reads that row, never live settings.
- **There is no reseller credit** — removed by owner decision (2026-10-01): no
  reseller debt, no negative balances, no credit purchases. `creditAllowanceOf`
  is zero for everyone, so `settleFromWallet` never takes a wallet below zero;
  every reseller write refuses a non-zero limit (after its idempotent replay),
  and migration `0155_reseller_credit_removed` zeroed every stored limit so an
  old replica grants none either. A balance already negative (a legacy debt from
  the removed credit line, or a negative Mirza balance the import carried) is a
  negative wallet like any customer's: no entry rewrites or ages it, and it
  **blocks every purchase, on every rail, until a top-up brings it to zero**
  (owner decision 2026-10-18, replacing 2026-10-01's "never collected";
  `assertWalletNotNegative`, the same gate for customers and resellers). A
  top-up is never refused. An operator's manual debit never
  overdraws; a clawback never goes below zero. Never reintroduce a credit
  line, a debt, or a monthly-minimum consequence without an explicit owner
  instruction (`docs/reseller-phase3-closure.md`).
- **Three reseller changes need a written reason, 3 to 500 characters** (owner, NEXA-FIX-V096,
  closes `OQ-V095-01`): suspending an ACTIVE reseller, manually changing a tier, and a
  credit limit other than zero. `ResellerAdminService.update` refuses
  `commerce.reseller_reason_required` before writing, against the locked row, after the replay
  lookup; the reason is the audit row's `reason`, shown in the reseller history and the customer
  timeline. Reactivating and a pricing-only change need none.
- **Automatic tier movement** (owner, 2026-12-20) applies to ACTIVE resellers on
  explicitly ranked tiers. Each rank uses its tier's positive monthly minimum in the
  configured currency. The operator can prefill 1, 5 or 10 million toman for ranks 1,
  2 or 3. A qualifying paid purchase earns the highest applicable tier in its currency.
  The worker evaluates the most recently closed tenant-calendared month once per reseller
  and lowers the tier by at most one configured rank if its threshold was missed. The
  lowest rank retains ACTIVE standing. Tier progression and the reseller report share
  the sales definition, including the treatment of full and partial refunds. A manual
  change applies prospectively, and each automatic decision records its reason and
  leaves orders on their original terms.
- **Catch-up promotion** (owner, 2026-12-22, W03). Sales already made in the running month
  count when a rank or threshold is saved later in that month: the worker's
  `reseller-tier-progression` pass promotes without waiting for another order. Closed months
  are never reopened. A manual assignment is prospective on every path: only sales made after
  it (or after a reactivation) earn a promotion, so neither the pass nor the next small order
  undoes an administrator's decision. `GET /resellers/:id/promotion` (`resellers.view` and
  `orders.view`) says why a reseller has not moved. The dashboard shows the real threshold
  apart from the optional monthly goal, which moves nobody.

## Virtual Services decisions

The owner approved M-2 and M-1 independently. The policy decisions are closed. Implementation, review, same-head CI, compatibility, rollback and separate release and production approvals remain required. Public digital sales stay disabled by default. Paid orders remain recoverable.

### M-2 — Telegram Stars refunds (logical PR 8)

- A positive result can finalize only when a successful `True` response from `refundStarPayment` is durably bound to the exact original attempt, or the original bot's authoritative history shows an outgoing refund for the original customer, charge ID and full `XTR` amount.
- An unknown outcome leaves the order `PAID` and fulfillment `REFUND_REQUESTED`. Block duplicate refunds, replacement fulfillment and automatic wallet compensation.
- Permit at most three external executions including the original. Every additional execution requires authoritative proof that the preceding attempt did not execute and that retry is safe. Wait at least 15 minutes before the second execution and 60 minutes before the third. Respect longer provider delays.
- Timeout, transport interruption, a lost response, incomplete inquiry or absent matching transaction cannot independently authorize another execution. For unknown outcomes perform read-only checks after approximately 5, 15 and 60 minutes, followed by bounded periodic checks. Escalate unresolved cases for authorized human review after 24 hours and preserve their unresolved status.
- A complete inquiry uses the original bot, validates customer and charge, and reads all pages covering the relevant interval. Failed, truncated, inconsistent or unstable pagination invalidates the inquiry. An empty or no-match result does not prove non-execution.
- Manual wallet compensation requires definitive refund failure, no unresolved or in-flight external refund, explicit recorded customer consent, `digital.refunds.manage`, approved currency and valuation, transactional duplicate-compensation protection and a complete audit trail. The same payment can be compensated only once.

Acceptance exercises a successful exact-attempt response, correct and mismatched outgoing evidence, loss of a response after external execution, crash after committing intent, paging errors and no-match inquiries, the time and attempt bounds, the 24-hour escalation, and consent, permission, tenant isolation and races between finalization and compensation. Use masked synthetic records and mocked providers. [Owner decision record](https://github.com/Mhoseinshah1/nexa-bot/issues/623#issuecomment-7908958603)

#### M-2 — Independent manual wallet valuation decision

The owner approved credit for the authoritative, immutable original NEXA payment amount and currency recorded at purchase. The customer's wallet must support that exact currency. An unavailable original amount or currency, or an unsupported wallet currency, makes compensation unavailable. The amount is the original principal. New conversion, current or invented FX rates, markup and additional fees are prohibited. XTR requires a separately approved valuation rule before any conversion to another wallet currency.

This decision applies only after definitive external refund failure and confirmation that no external refund remains unresolved or in flight. Require explicit recorded customer consent, `digital.refunds.manage`, audit, and transactional duplicate-compensation protection. An unknown outcome never becomes automatic wallet credit.

Acceptance exercises a successful exact original principal credit, unsupported wallet and missing snapshot refusal, no XTR conversion or fee override, unresolved and in-flight refund refusal, bound consent and cross-tenant refusal, and concurrent duplicate prevention on synthetic data. [Owner decision record](https://github.com/Mhoseinshah1/nexa-bot/issues/623#issuecomment-7910027120)

### M-1 — Manual and hybrid digital fulfillment (logical PR 10)

- Before an external action, commit a durable execution intent after checking payment, eligibility, the valid operator claim and the authoritative deadline. Intent at or after the deadline is invalid. Claims must be tenant-scoped, time-bounded, auditable and protected against concurrent ownership, stale execution and duplicate fulfillment.
- Automatic refund initiation is allowed only for an eligible paid order with no active or unresolved claim and no possible external fulfillment, or when all prior claims were explicitly released with reliable documented evidence that no irreversible external action occurred. Refund execution follows the independent M-2 rule.
- An expired claim, lost connection, interrupted process, worker restart or missing completion record is insufficient to establish non-execution. Uncertain execution, unresolved claims and conflicting evidence enter `RECONCILING`. During reconciliation block automatic reassignment, duplicate purchases, duplicate deliveries, replacement fulfillment, automatic refunds and substitute wallet credit.
- Resolution requires `digital.reconcile`, reliable documented evidence, an explicit recorded decision and a complete audit trail. Confirmed external success completes the original fulfillment once. Definitive non-execution or safe failure permits only the next authorized action under the applicable policies.
- Persist operator and claim identities, intent, timestamps and deadlines, the reason for release, reconciliation evidence and decisions. Validate authoritative state transactionally before any irreversible action, including races with expiry, cancellation, refund, replacement and operator reconciliation. Show clear Persian status to customers and administrators. Keep credentials, inventory secrets and private order information out of those statuses.

Acceptance covers concurrent, stale and cross-tenant claims, deadline expiration, process interruption, ambiguous external success, safe claim release, duplicate delivery prevention and races with refund or operator reconciliation. Use synthetic orders and mocked external actions. [Owner decision record](https://github.com/Mhoseinshah1/nexa-bot/issues/623#issuecomment-7908959756)

## Money rules

Four rules about money the owner decided, and each one is a way to lose some:

- An order has **two terminal outcomes and no third**: FULFILLED, or REFUNDED
  for the exact amount to the customer's wallet, automatically, in the
  transaction that discovers it cannot be delivered. `PAID_UNFULFILLED`, the
  operator retry and the reassignment are gone. Never add a state, a queue or a
  button for "paid, undelivered, somebody will decide later" — what that
  produced was a list that only grew and a customer with neither an answer nor
  their money.
- There is **one credit path**, `RefundService.refundUndeliverable`, and the
  settlement lane and the provisioner both call it. It locks the payment, sums
  what is already committed and writes at most one ledger entry. A second writer
  would be a second answer to "how much did we give back", and the point of a
  ledger is that there is one.
- A **wallet purchase is refused, never refunded**. The debit is written in the
  settling transaction and dies with it, so crediting it back would be a credit
  for money that never left. The asymmetry with a bank transfer is deliberate:
  that money has already moved, so it is confirmed and then returned.
- **UNKNOWN is never refunded.** A create whose answer was lost may have taken
  effect, so the service goes to `UNRECONCILED` and a READ decides first.
  Refunding an ambiguous timeout gives money back for an account the customer is
  holding. `PURCHASED_AS` is the other half of that care: an operation carries
  `order_id` whenever its service has one, so a failed SUSPEND names the order
  that created the service, and only an operation matching what the order BOUGHT
  may refund it.

## Phase 4 product rules

Four Phase 4 rules that are easy to break by accident:

- A customer is told a fact through the **notification lane**, never a string.
  `CUSTOMER_NOTIFICATION_KINDS` is a closed set pinned by a CHECK constraint,
  each kind renders one frozen template, and none of them carries a payload. A
  reply that RENDERS state does not belong there — it would need the
  parameterised payload ADR-0030 §1 refuses, and the lane would become "send
  this customer some text".
- A terminal operation is **answered exactly once**, and `announced_at` is what
  says so. NULL means unanswered, never "no answer was owed", so four of the
  five exits from `announce` stamp — including the three that decide nothing is
  owed. The fifth, a state that is not terminal, must not.
- An outcome that is **UNKNOWN is never retried and never queued again**. A
  429 is not an unknown outcome and a timeout is not a rate limit; the three
  are kept apart at every layer, because every collapse of them costs a
  customer either a duplicate charge or a message they cannot reconcile.
- The announcer is **the one write path that does not check scope activity**,
  and that is a stated exception with a bound and a test — see
  `docs/conventions.md`. Everything else reads `ScopeActivityReader` inside its
  transaction.

## An ended order is answered on its own message (Round 11, A11)

Owner request: when an unpaid order expires or is cancelled, Nexa **edits the order's own
payment message** into the ended screen instead of sending a new «مهلت این سفارش به پایان
رسیده است». Binding rules:

- **One expiry notice per order, ever:** `ORDER_EXPIRED`, unique per order and kind by
  `customer_notifications_subject_key`. A payment against an order is told nothing of its own
  (`PaymentExpiryService`); only a top-up's payment keeps `PAYMENT_EXPIRED`. Before this an order
  with several attempts got one `PAYMENT_EXPIRED` per attempt, minutes apart (a gateway attempt's
  lifetime runs from its own creation), plus the order's.
- The ended screen (`bot.order.expired_screen` / `bot.order.cancelled_screen`) keeps the order
  summary (code, product, amount), carries **nothing that pays** (no card, no copy button, no
  pay or receipt button), shows «🔁 سفارش دوباره» and «🏠 منوی اصلی», and has **no "no money
  was taken" line**. Re-order is a read-only entry (the order's category, the custom-service
  menu or the catalogue); nothing is ordered until the customer confirms again.
- It is EDITED onto the order's latest screen (FIX-08's `answerOrder`, plus the receipt prompt
  `RECEIPT_WAIT`). A new message only when that message cannot be edited (deleted, too old) or
  is not known (a mini-app order) — once, recorded by the notification row. «message is not
  modified» counts as delivered; an unknown edit is never repeated.
- A tap on a stale pay/confirm button of an ended order is answered by editing THAT message into
  the ended screen, never by a new refusal message. A cancellation edits the order's message and
  removes the confirmation question.
- **Ended means the sweep ended it** (Codex, #354): an `AWAITING_PAYMENT` order past its deadline
  is not shown as expired until `expireDue` has moved it — the sweep keeps an order whose payment
  is still live (a receipt under review, a provider review, `UNKNOWN`), and a customer who may
  have paid is never offered «🔁 سفارش دوباره». Only a DRAFT past its hold (never swept) is read
  from its deadline.
- **A cancellation respects the settle window** (Codex, #354): while another writer may still be
  editing the order's message, the turn does not touch it; the `ORDER_CANCELLED` row is queued
  for the window's end and the lane edits the message (or sends once).
- **A definite 429 on an ended screen leaves the screen tappable** (Codex, #354): the wizard goes
  back to the step it was tapped at, so the next tap answers it; nothing else would for a draft.
- No customer message from a migration or backfill; nothing here has one.

## Automatic renewal (Round 10, D1)

Owner spec, binding: the customer opts in per service («تمدید خودکار», bot service screen
and mini app); before expiry (`auto_renew.lead_hours`, default 24) a covered wallet renews
it through the normal renewal service — same pricing, ledger, provisioning, and ops log
«منبع: تمدید خودکار»; a short wallet gets ONE notice through the reminder lane; idempotent
per service per period, never double-charged; feature flag `service_auto_renew` OFF by
default, switchable from the Web Admin. Lead decisions (Round 10): imported (Mirza)
services are not offered it in v1 (`OQ-R10-D1-01`); a price above the total consented at
opt-in is not renewed and is told once; a transfer clears the consent; the worker acts as
`SYSTEM_JOB` (surface and idempotency namespace `SCHEDULER`) with keys derived from the
unique (service, period) run row; the flag off stops new runs immediately.

- **No second money path.** The sweep runs the customer's own RENEW draft, confirmation
  and `settleFromWallet`, exactly as the manual order runs an operator's.
- **A debit commits only with `RENEWED`.** The run's `CLAIMED -> RENEWED` is the
  settlement's `inTransaction` hook, conditional on the attempt, and it re-reads the flag,
  the owner's consent and its ceiling where the money moves.
- **No order for money that is not there.** The wallet is read before any draft.

## Automatic deletion of finished services (NEXA-OWNER-BATCH-1 PR-3)

Owner spec, binding (Mirza «کرون حذف»): flag `service_auto_delete` OFF by default; settings
`service.auto_delete.{after_traffic_days, after_time_days, after_suspend_days}` (0 = off, the
default), `warn_hours` (24) and `max_per_minute` (30, per panel). An EXPIRED or SUSPENDED service
in that state for the configured days is deleted through the SAME provisioning `TERMINATE` the
Web Admin's «پایان سرویس» plans (`planAutoDeleteWithin`), audit reason `AUTO_DELETE`, no refund
and no wallet change; one warning per due cycle with the renew button; never a renewed/resumed
service, one with an open order, an undecided payment (PENDING, a receipt under review, or
UNKNOWN), an open operation or refund request, nor any service of a stopped tenant. Trials and
reseller services are included. Ops-group log per deletion; the nightly cleanup line counts them.
Lead decisions (PR-3):

- **The cause** is stored when the service expires (`services.expiry_cause`): traffic used ≥ a
  finite limit (a read usage) → TRAFFIC, else TIME. The clock is `services.state_since`, written
  by the transition. A row with no clock (it predates the column, or an import wrote it) is
  stamped with the moment the worker first sees it — never back-dated, never guessed — so nothing
  imported or already lying expired is due at the switch-on. The stamping runs with the flag off
  too (it sends and deletes nothing), so the preview means something before the switch-on.
- **A cycle** is (service, `state_since`); a renewal or a resume starts a new one. The run row is
  unique per cycle, so the warning is sent once and the TERMINATE planned once (key derived from
  the run); a TERMINATE that fails is never planned again.
- **A transfer cancels the scheduled run** (`reassign`, in the transfer's transaction; run state
  CANCELLED) and leaves `state_since` alone. The next pass warns the new owner, deadline =
  max(due moment, that warning + `warn_hours`), so repeated transfers never push it further than
  the last warning's window. A run scheduled under another owner neither warns nor deletes
  (`customer_id` is part of the match).
- **The deletion waits** at least `warn_hours` after the warning, and is judged against the
  settings at deletion time (a raised or zeroed day count holds it back). The warning is not held
  by quiet hours, which would eat that window.
- **The rate limit** is applied where the TERMINATE enters the provisioning queue, serialised per
  panel; the sweep runs every minute in the customer-reminder fan-out (`TenantFanOut`).

## Default customer copy (R12 F3)

Owner decision (2026-11-18, `OQ-R12-F3-01`). Default customer-facing copy uses
neutral Persian across Telegram, Hosted Bots, Mini App and reseller Web. Remove
fixed commercial branding from shared defaults. Keep the existing trial wording
and behavior for every trial setting and preserve operator-saved templates,
technical identifiers and legitimate provider or product names. Default copy
uses neither a substitute brand nor a tenant-name variable or branding setting.

The changed strings are `bot.start.welcome` (brand header), the Mini App HTML
title and `miniapp.app_title` (navigation label), and the shared Web HTML title
served to reseller routes before the app mounts.

## Phase 2 control plane

Three Phase 2 rules that are easy to break by accident:

- A template body is stored **raw** and rendered nowhere near where it is
  edited. Nothing in this codebase may persist a rendered string.
- A setting is declared in the registry or it does not exist. Unknown keys fail
  closed at the schema, the service and the surface.
- A feature flag is a boolean; its parameters are settings. Neither registry
  grows a field that belongs to the other.

## Phase 6 capacity and usernames

**A service's username is per-panel policy, not a derivation.** A panel allows
CUSTOM, RANDOM or both; a customer's chosen name is canonicalised to lowercase,
held by a reservation row in a namespace derived from the provider and host —
deliberately NOT tenant-scoped, because two tenants pointing at one machine
share its account namespace — funded in the transaction that takes the money,
and released only by the transaction that gives it back. A panel with no
template keeps the `nx…` shape. `docs/phase6c-username-falsification.md`.

Four Phase 6B rules, each naming a way to oversell or mis-sell a panel:

- A capacity slot is a **RESERVATION ROW**, not a count. Between a confirmation
  and a payment there is no service, so counting services sells the last slot
  twice and the second customer finds out after paying. `reserve` takes the
  panel's row lock FIRST and counts AFTERWARDS — a count issued before the wait,
  or the subqueries of a single `INSERT ... SELECT`, see the state the loser
  started from.
- **Operability and eligibility are different questions** and disagree in both
  directions. `decideOperability` asks whether one operation may run and ignores
  health; `decideEligibility` asks whether we may take money for a new account
  and ignores capabilities. A full panel is operable; a panel whose adapter
  cannot suspend is sellable.
- Eligibility is decided by **one evaluator with four callers** — catalogue,
  confirmation, settlement, release. Catalogue filtering is a courtesy and is
  never trusted: confirmation re-decides inside its transaction under the panel's
  lock, and settlement re-decides again. A predicate copied into four places
  disagrees with itself invisibly.
- **Enabling a panel requires a connection test bound to what it is NOW.**
  `validated_identity` is provider, address, activation and the three credential
  timestamps — deliberately NOT `configurationFingerprint`, which carries
  `status` and `updated_at` and would be invalidated by the act it authorises.
  Lowering a cap below current usage is accepted and terminates nothing.

## Phase 6A creator panel («میزبانی‌ها», PR-3)

Owner decisions, binding (ADR-0038): a hosted bot is a tenant of kind `HOSTED`, child of the
installation tenant and NOT a reseller sub-tenant; the panel is the installation owner's only
(installation scope + `hosting.manage` + the system `owner` role); it has its own TOTP factor,
recovery codes and 12-hour section session, and every sensitive action asks for a fresh code;
suspension, expiry and deletion stop the bot through the hosted TENANT row's status, which every
write path's `ScopeActivityReader`, the webhook and Web Admin sign-in already refuse. Creating
hosted bots was closed in production until PR-1 (RLS) and PR-5 (isolation proof) were merged and
the worker served every tenant under its own RLS binding (PR-6): the compiled
`HOSTED_BOTS_PRODUCTION_RELEASE_MARKER` is flipped by PR-6 and nothing else, and
`HOSTED_BOTS_CREATE_ENABLED` stays the operator's second key.

## Phase 6B tenant backup, move, export and enter

Built (ten PRs, `docs/round-reports/phase-6b.md`; decisions in
[ADR-0039](adr/0039-tenant-backup-and-server-move.md) § "As built"; the move guide is
`docs/server-move.md`). Binding facts:

- **Archive.** A hosted bot has its own encrypted archive: it bundles ONE per-archive key (never the
  server's keyring), is exported as `nexa_app`, verified in a scratch database and restored as a
  new HOSTED child. An archive is untrusted input: expiry, capacity limits and host policy are
  never taken from it; the kind is forced to HOSTED; unpublished outbox rows are restored EXHAUSTED
  (never relayed). Every table is in an inventory a test checks (227 at 6B).
- **Backups product.** Schedule 04:30, keep 7, password set by the creator; «بکاپ الان» is a
  request the worker takes; download is a POST that spends a fresh code; delivery only to the
  bot's own group, never the owner's topic; failure text is stored through `storedFailureMessage`.
- **Restore.** From a file (dry run, then confirm with a fresh code, applied by the recovery role)
  or over the same hosted bot (REPLACE, also for DELETED): a `PRE_REPLACE` archive first, one
  transaction, locked re-check of counts and checksums, panel transitions refused meanwhile.
- **Installation-only.** The installation archive, backup password and whole-installation restore
  belong to the installation tenant alone (`INSTALLATION_ONLY_PERMISSIONS`; F1 was a real hole).
- **Open export.** ZIP of CSVs (BOM) with `README.fa.md`, heavy queue, 24 h link, 4 GiB cap
  (`data_export.too_large`). `data.export` is denied to «ورود به پنل» sessions.
- **«ورود به پنل».** 15-minute single-use token bound to the hosted domain; HOST admin only;
  no row in the hosted tenant's audit log, one in the owner's. An export taken inside it —
  gift-card codes (`gift_card.batch.export`, the batch and count) or the audit log
  (`audit.export`) — is in the owner's log naming the hosted bot (`after.hostedTenantId`),
  written before the file leaves and fail-closed; business reports are refused there (the HOST
  principal holds no `owner` role), so no report leaves unrecorded (PR-N N3).
- **Server move.** `botctl move export|import|verify|abort`; freeze marker `/etc/nexa/move-frozen`
  blocks `restart`/`update`/`rollback` until `move abort`; the import checks head and freshness and
  compares each hosted member to its live tenant by canonical digest.
- **Hosted webhook recovery.** `botctl telegram register-hosted`: interactive installation-owner
  sign-in and hosting-section proof, counted confirmation, sequential token/DNS/TLS/webhook
  checks from existing credentials. Active, unexpired hosted children only; independent failures,
  closed per-bot summaries and safe repeats. The primary bot keeps `telegram register`.
- **Reset.** `botctl admin reset-hosting-2fa --username --reason`.

Not done (decided, not forgotten): the owner's installation backup still contains hosted rows
(ADR-0039 § 6; this conflicts with ADR-0025's exclusion rule and ADR-0028's cutover and needs an
owner decision); media-library files in the export; a second fresh code for the host's download;
ZIP64; restoring a hosted tenant missing from the installation backup inside `move import` (kept in
`move-unrestored/`, exit 2); physical erasure of a purged tenant
(designed only, ADR-0039 § 10). The real-provider TonPays acceptance is unchanged.

## Reseller web panel

Built in the reseller-panel phase (PRs #466–#471, #468 and this sweep; round report
`docs/round-reports/reseller-panel.md`, operator reference `docs/reseller-panel/README.md`). All of them are
merged on `main` (2026-11-12); what is below is the standing rule.

**What exists.** An ACTIVE reseller manages selling from a web panel under `/r/…` with its own sign-in,
cookie and session, served by `/api/reseller/v1/…`: dashboard, buying (several services at once), «سرویس‌های من»,
the clients book, wallet and top-up, price list, support, «ربات اختصاصی», «حساب و تنظیمات» (2FA, sessions,
recent activity, notices), and a PWA. Feature flags (both default OFF, Web Admin «قابلیت‌ها»):
`reseller_web_panel` (the whole panel; off ⇒ every `/api/reseller/v1` route answers 404
`reseller_web.unavailable`) and `reseller_tier_progress` (the dashboard's progress-to-next-tier card).

**Settings.** `reseller.trial_daily_quota` (0–20, 0 = no trials) and `reseller.trial_product` (a PANEL id: a
reseller trial is that panel's trial configuration); `hosting.reseller_bot_monthly_fee` (money; 0 = «فعلاً ارائه
نمی‌شود») and `hosting.reseller_bot_grace_days` (default 3, 0–30), both installation tenant, owner only; the tier's
«هدف سطح بعد» target. Phase siblings: `captcha.kind` and `backup.archive_keep_on_host` (below).

**Access.** The bot issues a one-time link (10 minutes); the page reads it from the URL fragment before the router,
posts it once and never stores it. The session is the `nexa_reseller_session` cookie (`__Host-` and `Secure` in
production), 30 days idle / 90 absolute; the admin cookie never works here and this one never on the admin API.
Reseller requests act as `SYSTEM_JOB` with surface WEB, as the mini app does. Optional TOTP 2FA; enrolling or
disabling needs a session opened less than 15 minutes ago; the code step is bounded to five wrong codes, counted
under the session row lock (a malformed code is a counted wrong code), and disabling consumes the step (replay
rule). The factor's secret is sealed under the secret registry (`reseller_web.totp_secret`). A new device (browser
family + /24) sends a Telegram notice, also on the first sign-in. Admins may force-logout and reset 2FA (reason
required, audited; the reset ends sessions with `ADMIN_FORCE_LOGOUT`).

**Money (no second path).** Every purchase, renewal, add-on, top-up, receipt and trial goes through the services the
bot and mini app use (`PricingService`, checkout/order services, `settleFromWallet`, `ResellerService.recordPurchase`).
A quote creates N drafts and is honoured, never re-priced; confirm pre-checks the whole batch against the wallet
under its lock (no credit, a negative wallet blocks); a failed order charges nothing; `reseller_purchase_batches` only
groups results. A custom username is allowed for quantity 1 only. Auto-renew reuses Round 10 D1 (consent per
service, ceiling at opt-in, same sweep). **Owner decision, imported services (`OQ-R10-D1-01`):** for a RESELLER an
imported service may be auto-renewed when the reseller picks, at opt-in, the plan to renew into (from the products
the entitlement allows on that service's panel); choice and price ceiling are stored with the consent; without it the
switch says «برای روشن کردن، پلن تمدید را انتخاب کنید». Reseller trials: quota per tenant-calendar day, no sales
credit; tier progress is display-only.

**Dedicated bot for a monthly fee (ADR-0038 flow, ledger reason `HOSTED_BOT_FEE`).** Offered by the installation
tenant's resellers only. The fee is snapshotted when the request is filed; approval and every renewal charge that
figure. Approve debits the first month in one transaction (wallet row locked first, no allowance; short ⇒ refused,
nothing written); reject and cancel never charge; a second debit for one `(request, period)` is impossible
(reference `hosted-bot-fee:<requestId>:<period>`, unique charge row, DB CHECK). Billing calendar: UTC calendar months
from approval, day clamped to the month's last day; after a stop (or a window already over) a period restarts at the
payment moment, missed months are never charged. The `reseller-bot-renewal` job (`SYSTEM_JOB`, installation pass
only, `ScopeActivityReader` inside each per-subscription transaction) pages the whole due set with a
`(paidThrough, id)` cursor. Short wallet: one notice per UTC day during the grace days, then STOP through the expiry
sweep's EXPIRED state (data kept, never deleted); a later debit (job after a top-up, or «پرداخت و فعال‌سازی دوباره»)
resumes it. A bot the owner suspended or deleted, or an approved-but-unlinked request, is never billed. **No refund
when an approved request never gets a bot** — the first month stays charged. The bot token is checked with `getMe`, sealed, shown masked, handed server-side to the existing activation
step. The activation link is sealed on the request and its sealed copy is never cleared; the delivered text is NOT
stored (`CUSTOMER_NOTIFICATION_TEXT_NOT_STORED`): audit, outbox and ops rows carry the link id only.

**Phase siblings.** `/start` captcha kinds (`captcha.kind`: MATH default, IMAGE_NUMBER, EMOJI, WORD_NUMBER, RANDOM): a
pending question keeps its kind; the picture is redrawn from a per-question CSPRNG `render_seed` kept only on the row
(never the client-visible challenge id), never stored or written to disk. Backup «بدون نگهداری»
(`backup.archive_keep_on_host`, default on; see § Backup): off ⇒ a confirmed-delivered archive leaves the host.

**Not wanted (owner):** bulk operations, saved templates, profit reports, a public status page, branding.

## Deployment

**The deployment checkpoint after Phase 2 is done too**: an immutable image,
a production Compose topology behind Caddy, an Ubuntu installer, and `botctl`
with update and rollback (ADR-0022, `docs/deployment.md`). `v0.2.0` and
`v0.2.1` HAVE been deployed to a real staging server, and the owner's own
acceptance on them is what produced the Telegram main menu and the Phase 5
payment work. What is still unrun is the PRODUCTION checklist —
`docs/vps-acceptance.md` decides that. `BLOCKER-SECRETS-V2` is **partly closed**: the v2
envelope, keyring, rewrap and retire-check exist; what is open is dropping the legacy
`SECRETS_KEK` alias and refusing v1 everywhere (`docs/open-questions.md`).

Three deployment rules that are easy to break by accident:

- The root `docker-compose.yml` is **development infrastructure**. Production
  is `deploy/`. Never merge the two.
- A release is a **digest**, never a tag. `botctl` resolves a version once and
  addresses the image by digest everywhere afterwards.
- `botctl rollback` never restores the database. The backup predates the
  migration, so restoring it would discard every write made since.

## Backup

Four backup rules (ADR-0025), because each names a way to produce a file that
looks like a backup and is not:

- The stage order is the contract: **DELIVER is reachable only from a
  VERIFY_RESTORE that passed**. A successful `pg_dump` is a file. Never add a
  path that delivers without verifying, and never verify the plaintext dump
  still on disk — verification decrypts the ENCRYPTED archive through
  `openArchive`, the same function the operator's restore uses.
- The dump **excludes no schema, and no data outside one closed list**. Not by
  prefix, not because a table looks transient — `processed_messages` looks like a
  cache and is what stops a redelivered outbox message duplicating its effect.
  v0.9.7 (owner: leaner backups) leaves out the ROWS of the tables in
  `backup-exclusions.ts` only, each with the reason its loss on a restore is
  harmless, and every exclusion is in the manifest, where a restorer can read it.
  A table whose rows are partly work, dedupe, money or evidence is never on it;
  it is bounded by a retention job instead.
- **The verification restores on `backup-verify`** (v0.9.7), a compose service
  Docker caps at `backup.cpu_limit_percent` of one core and a host-sized memory
  limit, never on the live server in production, and never by falling back to it
  when the service does not answer.
- **Retention defaults (owner, v0.9.7):** operational history lives in the
  Telegram operations group, not in the database. Published outbox messages,
  operations-lane notifications (with their attempts and released claims) and
  interactive idempotency keys 7 days; customer notifications and closed receipt
  windows 30 days; each an editable setting (minimum 7). The data compaction
  removes by default (`APPLY`, «حذف») on new and existing installations. The
  audit log is not deleted: "90 days" waits on `OQ-V097-P2-01`.
- Delivery has **three** outcomes, and the third is why the run row exists.
  A 5xx, a 429, a timeout and an unreadable 2xx are `OUTCOME_UNKNOWN`, never
  "retryable": Telegram can reject a request whose upload it accepted. Never fold this
  into `DELIVERY_OUTCOMES` — that enum is the notification dispatcher's and is pinned by a
  CHECK constraint.
- **Resend of a backup part (owner, round NEXA-BACKUP-DELIVERY): "sent twice is acceptable,
  lost is not."** This replaces "nothing resends automatically" for backup PARTS only. The
  Bot API cannot tell a bot whether a document arrived, so an `OUTCOME_UNKNOWN` part (or one
  whose connection was never made) is sent again — at most 3 sends, 30 s then 2 min apart,
  in order, the resend's caption saying so; a refusal is never resent. The state recorded is
  still the one observed, with a reason CODE (`BACKUP_DELIVERY_REASONS`) and the real cause
  chain in the detail — never just «fetch failed». «ارسال دوبارهٔ بخش‌های نرسیده» (`backup.run`,
  audited) re-delivers a finished run's undelivered parts under a re-delivery lease; the
  legacy compaction does the same, bounded to 30 minutes, before its unchanged
  `archive_not_delivered` gate. The split size is `backup.part_mb` (10–45 MiB, default 45).
  `deliver: false` runs (Mirza import, server move) stay on the host BY DESIGN and record
  `LOCAL_ONLY_*`; never turn their delivery on. `docs/backup.md` § Delivering the parts.
- One backup at a time is a **partial unique index**, not a process. Two worker
  replicas is normal on every rolling update. A stale lease is taken over by
  FAILING the abandoned run, never by adopting it: its files belong to a process
  that may still be writing them. Every scheduler tick does this, not only the next
  run's start (2026-11-13: a dead manual run read DUMP for almost two hours).
- **The dump is bounded** (2026-11-13): `min(BACKUP_DUMP_TIMEOUT_MS, 20 min + 5 min per GiB)`,
  `pg_dump --lock-wait-timeout` of 5 minutes, its session named `nexa-backup-dump-*` so the
  lock it waited on and its holder are recorded, and its whole process group killed at the
  deadline (`backup.dump_timeout`, `backup.dump_lock_timeout`; `docs/backup.md` § The dump
  watchdog).
- **No copies on the server (owner, 2026-11-11, «بدون نگهداری»).** The switch
  «نگه داشتن نسخه روی سرور» (`backup.archive_keep_on_host`, default on, installation tenant
  only, audited) — the old «There is no zero: "keep nothing" is not a policy» changed on
  purpose. Off: a run's archive and working directory are removed right after its Telegram
  delivery is CONFIRMED (SUCCEEDED, verified, every part with a message id), with one
  `backup.archive_removed_after_delivery` operations line naming the run. NEVER for a delivery
  that FAILED, is partial or UNKNOWN, a run in flight, an unverified run, an archive an
  unfinished recovery names (nor a `PRE_RESTORE` run right after it finishes), or a hosted
  bot's archive; those keep `keepCount` / `keepDays`. "The newest verified archive is never
  pruned" is lifted only in this mode and only for confirmed-delivered archives. Switching back
  restores nothing. A restore then uploads the file from the group (`docs/backup.md` § Keeping
  no copy on the server).

## Cleanup after a Mirza import (v0.9.7)

Owner decisions (round NEXA-FIX-V097, PR-1; detail in `docs/legacy-migration/compaction.md`):

- **Automatic, no button.** Once an import is `COMPLETED` / `COMPLETED_WITH_DISCREPANCY` /
  `ADOPT_DONE` and its recorded balance reconciliation shows no `BALANCE_DIFFERS`,
  `MISSING_IN_NEXA` or `AGENT_CREDIT_IN_WALLET`, the worker cleans up by itself. A missing
  reconciliation is never read as a clean one. No backup destination → nothing deleted, one
  ops condition, re-checked daily. Nothing is deleted before the «آرشیو ربات قبلی» archive
  reached Telegram in every part (unchanged).
- **Dropped:** unread `legacy_history_records` types, `legacy_import_map`,
  `legacy_service_candidates` (the owner does not review held services),
  `legacy_invoice_archive_staging` of finished runs, `legacy_trial_eligibility`. **Kept:**
  `legacy_invoice_archive`, customers, wallets and the ledger, services, resellers, products,
  orders, payments, `wallet_history_imports`, and every type the money-history reader or the
  customer's history card reads.
- **An imported customer MAY take a Nexa trial again.** The cleanup lifts the limit of 0 the
  import imposed (never an operator's own override). Until the cleanup runs, the import's
  limit stands.

## Recovery

**Owner decision 2026-11-08 (binding): backups are self-contained; the Recovery Kit is removed
(SFR A1).** A restore needs only the backup file and its backup password (the keys are bundled
and wrapped by that password). A backup that genuinely needs a kit is refused with a Persian
reason and never half-restored; the restore test decrypts with this server's configured keys and
the archive's own keys only. `installation_keys` stays read-only until a release after every
installation has run `botctl secrets rewrap`.

Five recovery rules (ADR-0028). Each one is a way to produce something that
looks like a restore and is not:

- **No HTTP request restores into the database serving it.** A request may
  upload, verify and confirm; the destructive work belongs to the `recovery`
  process role. Never add a path where a controller calls `pg_restore` against
  the live database — that is the instruction this whole design exists to obey,
  and it is one convenience refactor away from being broken.
- **The cutover is two RENAMES, and nothing drops the displaced database.** The
  candidate is restored into a new database, validated, and only then renamed
  into place; the outgoing one survives as `nexa_pre_restore_<id>` and is the
  rollback. Adding a cleanup that drops it turns a two-rename rollback into a
  restore from an archive — and it is the only copy of what the restore replaced.
  It survives the cutover only because of the pool's `'error'` listener: `pg`
  delivers connection death as an EVENT, and an unlistened one throws.
- **The quiesce is derived from the recovery row's state**, never from a second
  flag, and it is enforced at the two places a durable write actually passes —
  `DrizzleUnitOfWork.run` and `OutboxRelay.processBatch`. `PRE_RESTORE_BACKUP` is
  deliberately outside the window. A surface ALSO checks on arrival: the gate
  alone lets a six-stage pipeline run to COMPLETED with its writes refused one at
  a time, which is how a backup came to be reported as taken during a restore.
- **The confirmation binds to the artifact's SHA-256 and expires**, and both are
  checked again by the executor as it claims the work. The phrase is a constant,
  so storing the phrase proves nothing; the checksum is what makes a confirmation
  for one archive unable to restore another.
- **Every state change is a conditional UPDATE naming its `from` states.** There
  is no `setState`. That one mechanism is what makes a replay, a double-click and
  two executor replicas all safe, and a convenience setter would quietly remove
  it from all three.

## Real-panel acceptance

One more, learned by running a real panel (`docs/real-panel-acceptance.md`):

- A fake this repository wrote and an adapter this repository wrote can only
  prove they **agree with each other**. Four defects reached `main` that way and
  each shipped behind a green suite: three on the Sanaei create path (two wrong
  routes and a dropped CSRF token), and one on Marzban's, where omitting
  `inbounds` was documented as "every inbound" and actually means NONE — a 200,
  a subscription URL, and a zero-byte subscription for the customer. So a
  provider rule is verified against the real panel binary, and the fake is
  corrected to match it in the same commit. `pnpm test:acceptance` needs a
  disposable panel of each kind and **fails rather than skips** without one; it
  is not in `pnpm verify` and CI does not run it.
- A capability is declared **after** the acceptance proves it, never before.
  `capabilities` is what the product promises an operator, and
  `canDisableUser`/`canEnableUser`/`canDeleteUser` require the method AND the
  declaration, so an implemented-but-unproven operation is refused rather than
  offered.

## Operational events

One more, learned in Phase 3C:

- An operational-event CODE is part of the schema, not a string. `operational_events`
  dedupes and recovers by code, and the append-only guard forbids rewriting
  `code` on an existing row — so splitting or renaming one strands every row
  still open under it, unresolvable, for ever. Do it only in the release that
  introduced the code, or ship a reconciliation that resolves the open rows
  through the ordinary recorder.

## Round 11 B1 — the mini app's notification centre (feature `notification_centre`, default OFF)

A bell with an unread counter in the mini app's header, and «اعلان‌ها»: the bot messages already
**delivered to the customer**, newest first, paged, with read and unread. A tap marks one read;
«همه خوانده شد» marks every one.

- **Source of truth: the customer notification lane's own record.** `customer_notifications`
  (ADR 0030) is the only store; no second message table exists. Migration 0303 adds two nullable
  columns to it: `rendered_text` (the plain words the customer was sent, stamped by the same
  statement that records `DELIVERED`, and by nothing else) and `customer_read_at` (null is unread).
  A CHECK keeps text to `DELIVERED` rows and a read mark to rows that have text.
- **The words are stored, not re-rendered.** The lane froze its figures when it sent, and a
  balance or status read today is not what the customer was told, so a kind and a subject id
  cannot be turned back into the same sentence. `CustomerNotificationService` renders the kind's
  template once more with the values it just sent (the tenant's own resolver, so an edited
  template is what is stored) and `notificationCentreText` strips markup (tags and references of a
  `TELEGRAM_HTML` key; a `PLAIN_TEXT` key is left exactly as typed), turns `{icon:…}` markers into
  their fallback emoji and cuts at 4096 characters. It adds nothing, so the centre can say no
  more than the bot said. A failed second render never costs the delivery its record: the row is
  `DELIVERED` and simply not listed.
- **Only the customer's own, from the bot they opened, in their tenant.** Every query names the
  tenant, the customer and the bot instance; the customer is the session's, never a client's.
  Another customer's, another bot's (of the same tenant) and another tenant's rows are
  `miniapp.not_found` to a mark and absent from a list. Operator and ops-group messages are a
  different lane (`notifications`, destinations are operator channels) and never appear.
- **Bounded.** A page is 20, by a keyset cursor `(delivered_at, id)`; the list and the counter
  reach back `MINIAPP_NOTIFICATION_WINDOW_DAYS` (60) from delivery. «همه خوانده شد» marks every
  unread message of the customer, including any older than the window, so nothing is left unread
  out of sight.
- **Stored words are bounded.** A worker sweeper (`customer-notification-text`, hourly, no flag,
  idle during a recovery) clears `rendered_text` and `customer_read_at` of every row delivered
  more than `MINIAPP_NOTIFICATION_TEXT_RETENTION_DAYS` (90) ago, in one statement because the
  CHECK forbids a read mark without text. The row stays (its told-once role and its compaction
  belong to the lane); nothing is sent. 90 exceeds the 60-day window, so a listed message never
  loses its words.
- **Idempotent.** A mark is a conditional UPDATE naming `customer_read_at IS NULL`: a second tap
  changes nothing, answers `marked: 0` and keeps the first moment. The mini app's idempotency key
  replays a request's own first answer, and a key reused for a different message is a 409.
- **Off means absent.** The flag is in Web Admin «امکانات». While off, `/me` carries
  `notifications: null` (no bell is drawn, the list is never requested) and the three endpoints
  answer the existing `miniapp.unavailable` (404), exactly as the mini app does when it is off.
  Turning it off keeps every stored text and read mark. The flag changes nothing the bot sends.
- **Write path.** Authorised as the customer-own permission the wallet read uses
  (`maintenance.run` for the mini app's session job), with the scope-activity check and the flag
  read **inside** the transaction. Marking read is a per-customer view preference, not a business
  fact, so it writes no audit row and no outbox event; a denial is audited like any other.
- **No customer message from the migration.** Rows delivered before 0303 have no text and are not
  listed; nothing is backfilled and nobody is told anything.
- **Not in the centre (by construction):** a broadcast, a direct reply to a button tap, the
  subscription link's own delivery lane and anything else that does not go through
  `customer_notifications`. See OQ-R11-B1-01.

## تکمیل عملیات VPN و جداسازی نمایندگی

مالک این سه بستهٔ مستقل را به نقشهٔ راه اضافه کرد. پذیرش و انتشار آزمایشی
آن‌ها از نصب تولید و فعال‌سازی عمومی جداست. پیش‌انتشار تغییرناپذیر
`v1.13.0-staging.1` و آثار آماده‌شده برای مسیر ارتقای موجود حفظ می‌شوند.

| بستهٔ برنامه‌ریزی‌شده                 | مسیر توسعه                                                                                                                                                                                                                                             | معیار پذیرش                                                                                                                                                                                                                                                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| اتصال سرویس VPN موجود                 | افزودن مسیر «اتصال سرویس موجود» به پروندهٔ مشتری. استعلام فقط‌خواندنی از آداپتور پنل، مقایسهٔ پلن و سرویس، سپس اتصال با تأیید و ثبت منشأ. بازاستفاده از کنترل‌های شناسایی و مالکیت بدون اجرای فرایند ساخت سرویس یا واردکردن سفارش تاریخی.              | پنل و سرویس معتبر، محدودهٔ tenant و ربات، بررسی مالکیت و اتصال یکتا در برابر هم‌زمانی، حفظ وضعیت و اطلاعات پنل، نمایش در سه رابط و ادامهٔ عملیات مجاز VPN. بدون برداشت، تراکنش، درآمد، پورسانت یا پاداش. ثبت ممیزی بدون راز. آزمون با پنل بدل، خطای API، پنل غیرفعال، عدم تطابق، درخواست تکراری و سرویس از پیش متصل. |
| بررسی درخواست نمایندگی در تلگرام مدیر | توسعهٔ `admin-reseller-request-flow` و `ResellerRequestService` با همان فرم قابل پیکربندی موجود. مسیر خصوصی و مجاز همان tenant برای اعلان درخواست و پاسخ، نمایش سؤال و پاسخ فرم و پیوند پرونده. استفاده از تأیید، رد با دلیل و گفتگو روی همان درخواست. | کاربر و ادمین غیرمجاز، گروه عمومی و tenant دیگر به اطلاعات فرم دسترسی ندارند. چرخهٔ رفت‌وبرگشت، دکمهٔ قدیمی، ارسال مجدد و رقابت دو ادمین روی یک تصمیم نهایی آزموده شوند. سیاست سطوح و قیمت فعلی حفظ شود.                                                                                                             |
| نمایندگی فقط VPN                      | تثبیت مرز دامنه در تلگرام، Mini App، مدیریت، قیمت‌گذاری، گزارش و محاسبهٔ سطح. گزارش فروش نماینده و حداقل ماهانه از `resellerSalesStatement` موجود استفاده کنند.                                                                                        | خرید دیجیتال نماینده با همان قیمت و قواعد مشتری عادی. بدون تخفیف، کمیسیون، حداقل کارکرد یا امتیاز ارتقای VPN. خرید، تمدید و حجم واجد شرایط VPN طبق سیاست موجود کار کنند. تست مسیر مالی و نمایش برای هر دو دامنه.                                                                                                     |

برای هر بسته، پیش‌نویس و شواهد مستقل، CI همان کامیت، پذیرش دستی فارسی
و آزمون یکپارچهٔ ایزوله لازم‌اند. نصب یا تغییر مالکیت سرویس تولید و دسترسی
به اسرار پنل خارج از این برنامهٔ آزمایشی است.

## Post-v1.11.0 production acceptance (owner brief, fixes A–I)

- **Lucky wheel (A).** A testing administrator sees the customer's own screens, over their own real
  services, read only; the simulation's records stay in the test tables, and a separate message
  says that it is a simulation. A reward for a service offers two actions: choose the subscription,
  or return to the wheel. Returning warns first and then forfeits: status `FORFEITED`, under the
  award's row lock, audited, idempotent, its quota and budget released. A reward that was claimed,
  is being delivered or waits for an operator cannot be forfeited. While a reward is unclaimed the
  wheel opens on it and takes no spin, so leaving the chat loses nothing. There is no prize history
  in the bot; the records and the operators' attention queue are unchanged. The wheel stays off.
- **Order costs (B).** A new cost is entered for a product that can be sold today, named with its
  panel. Costs already recorded for other products are untouched.
- **Add-ons and the catalogue (C–F).** `docs/custom-addons.md`.
- **Attaching a service the import holds (G).** The name guard (0356) is unchanged. An attachment
  passes it only when this tenant's own unresolved legacy invoice names the chosen customer; the
  invoice, its review candidate and its import map row are settled in the same transaction, and the
  panel is only read. Any other holder is refused, and another tenant's is reported as «held» and
  nothing more.
- **TonPays V2 custom checkout (H).** `docs/tonpays-v2.md`, revision of 1 Dey 1405.
- **Digital payment methods (I).** One effective state per method: enabled means a customer can pay
  with it. Superseded by the section below: every provider now has a digital checkout.

## Digital commerce (owner brief, after fixes A–I)

`docs/digital-commerce.md` is the reference. In short: the digital shop has its own payment
accounts, keys, settings, callbacks and worker loop on the shared payment engine; every provider of
the VPN shop is built for it; the checkout alone applies the platform rule (Stars inside Telegram,
everything else on the shop's web address); delivery is automatic, manual or both; refunds follow
the money. Every method starts disabled, `virtual_services` stays off, and no VPN payment setting,
key or state is changed by the migrations (0448–0454). 0454 switches off a digital method other than
Stars that v1.11.0 had stored as enabled although nothing could pay with it.

Also here: a panel can be deleted, brought back and have its credentials erased (0453); reseller and
referral reports carry names; the reseller list tells a direct reseller from one with their own bot;
the delivery log and the digital orders carry the server's counts.
