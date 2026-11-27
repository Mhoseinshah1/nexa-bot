# TetraPay (Tetra98) gateway - Round 6 item 6

Source of truth: the TetraPay API documentation (`https://tetra98.com/docs`, v1). Section numbers
below are the section numbers of the copy supplied with the brief. The route is built on the
existing gateway lane (`GatewayPaymentService`, `ExternalGatewayAdapter`) exactly as TonPays
website is, and inherits its rules: only the provider's own server-to-server answer approves,
exactly once through the ledger key, under the payment's lock, with the late-credit decision for
a payment that closed.

## 1. What is documented and what Nexa does with it

| Documentation                                                                                                                 | Nexa                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §1 base `https://api.tetra98.com/api/v1`, no sandbox                                                                          | `TETRAPAY_BASE_URL`; nothing else is ever called                                                                                                                                                                                                                                                                                                                     |
| §2 `Authorization: Bearer <api_key>`                                                                                          | the key travels in that header only, stored with `SecretCipher` (`payment_gateway.api_key`), never shown again                                                                                                                                                                                                                                                       |
| §3.1 `POST /payments {amount, order_id, callback_url}`                                                                        | `amount` is a numeric string in RIAL; `order_id` is the payment's 8-character code plus a random 6-character suffix; `allow_partial: false` is sent; `customer_phone`, `customer_email`, `description` and `webhook_url` are never sent                                                                                                                              |
| §3.1 `callback_url` for a bot is `https://t.me/<bot>?start=<param>`                                                           | `https://t.me/<stored bot username>?start=tp-<payment id>`; the bot answers `/start tp-<id>` with that payment's status read from the payment (`GATEWAY_RETURN`); the `?token=`/`?status=` the provider appends never reach Nexa and `status` is never trusted                                                                                                       |
| §3.2 `GET /payments/{token}` display only                                                                                     | never called                                                                                                                                                                                                                                                                                                                                                         |
| §3.3 `POST /payments/{token}/verify`, no body                                                                                 | the settlement authority: `paid` AND `order_id` AND `amount` (rial) equal to Nexa's record AND `received_amount` not below `payable_amount`; otherwise MISMATCH, held for an operator, never credited                                                                                                                                                                |
| §3.3 `verified_before`                                                                                                        | informative only; the exactly-once ledger key decides a repeat                                                                                                                                                                                                                                                                                                       |
| §5 every amount is rial                                                                                                       | `domain/tetrapay.ts`: x10 out, /10 in, a non-multiple of ten refused; the only place the factor appears                                                                                                                                                                                                                                                              |
| §6 `created pending paid expired`                                                                                             | `created`/`pending` open; `paid` as above; `expired` unsuccessful; anything else open                                                                                                                                                                                                                                                                                |
| §7 webhook `t=<unix>,v1=<hex>`, `HMAC_SHA256(whsec_ secret, t + "." + raw_body)`, constant time, 300 s, `X-TetraPay-Event-Id` | `infrastructure/tetrapay-signature.ts` over the RAW bytes (`surfaces/gateway/raw-body.ts`); dedupe on the event id; a verified webhook still only brings the verify forward                                                                                                                                                                                          |
| §9 error table                                                                                                                | every code mapped in the adapter and to Persian (`web.provcode_tetrapay_*`, ops log); `GATEWAY_SUSPENDED` refuses a create only; `DAILY_LIMIT_REACHED` (a 429, told apart from `RATE_LIMITED` by its code) hides the route until 00:00 Tehran; `RATE_LIMITED` honours `Retry-After`, else `error.retryAfter`; `AMOUNT_OUT_OF_RANGE` shows min/max converted to Toman |
| §10 60 requests a minute per key                                                                                              | 50 per tenant across replicas, 40 of them inquiries                                                                                                                                                                                                                                                                                                                  |
| §8 no refund, no cancel                                                                                                       | none; an undeliverable order is refunded to the wallet by the one refund path                                                                                                                                                                                                                                                                                        |

## 2. Decisions taken

- The webhook secret is OPTIONAL (descriptor `webhookSecretOptional`). With none stored a webhook is
  an unauthenticated hint; with one stored an unverified, stale or unsigned webhook is dropped and
  raises the single `payments.gateway_webhook_unverified` condition (one per burst).
- The late-credit switch `payments.late_credit.tetrapay_enabled` defaults OFF: a new route moves no
  money its owner has not chosen to move.
- The bot username is read from the stored bot and shown, not typed: a second source could
  disagree with the bot that serves the customer.
- Nexa does not send `webhook_url`: the documentation accepts it only when the panel has a
  webhook key, and a refused create would cost a customer their payment; the operator registers the
  shown URL in the panel.
- `payment_gateways.hidden_until` (migration) is the provider's daily-limit hiding. It is not
  `status`: the operator's switch is untouched and the route returns by itself.
- `gateway_invoices.provider_method` (`online` | `card`) records the provider's `method` for the
  operations log line («تتراپی (آنلاین)»); it decides nothing.

## 3. Tests

`tests/unit/tetrapay-rules.test.ts` (rial/Toman helper, verdicts, ids, Tehran midnight),
`tetrapay-signature.test.ts`, `tetrapay-adapter.test.ts` (the documentation's own examples),
`tetrapay-raw-body.test.ts`, `tetrapay-screen.test.ts`, `tests/web/payment-gateways.test.tsx`, and
`tests/integration/tetrapay-gateway.test.ts` (create and verify, duplicate webhook, mismatch,
signature cases, no-secret webhook, daily limit, `Retry-After`, `GATEWAY_SUSPENDED`, late credit).

Round 9 C4 added the end-to-end cases that were missing: verify `expired` → the payment FAILED,
the customer told once (`GATEWAY_PAYMENT_FAILED`) and the L4 headline «پرداخت منقضی شد»
(`ops.financial.payment_expired`); a late verify after that expiry settles nothing; the customer
fee end to end (the payable sent in rial, the wallet credited the principal); and
`tests/integration/tetrapay-bot-return.test.ts`, the bot's `/start tp-<payment>` through a real
API app (the invoice again with its link, the preparing screen, a stranger answered as closed,
a malformed payload read as a plain `/start`).

## 3a. Readiness in Web Admin (Round 9 C4)

The route is fully configured from Web Admin (key, optional webhook secret, fee, min/max, the
late-credit switch on the route's page) and starts DISABLED. Switching it on without its key is
refused with `PAYMENT_GATEWAY_UNAVAILABLE` and `details.reason = CREDENTIAL_MISSING`; the page now
reads that reason (`gatewayEnableRefusalText`, `apps/web/src/error-text.ts`) and says in Persian
exactly what is missing — «این درگاه روشن نشد: کلید API آن ثبت نشده است…» — instead of the
generic «درگاه پرداخت اکنون در دسترس نیست». The same mapping covers every route's other gaps
(webhook secret, verify key, rate, central FX).

## 4. Open questions

`docs/open-questions.md`, "TetraPay": OQ-TP-01..05 - only what the documentation does not say.

## v1 integration and official Sandbox

The attached v1 OpenAPI contract defines the Production request and response shapes. The
[public TetraPay reference](https://tetra98.com/docs#api-sandbox) documents the separate
Sandbox origin, shared credentials, retention window and simulator outcomes. The Round 6
table above records the earlier integration.

- Production creates with `allow_partial: false`. When a TetraPay webhook secret is configured,
  Nexa requests `payment.underpaid` notifications. The operator can opt into a tenant-specific
  `webhook_url` per link. Customer contact information remains private.
- The read-only operator status action calls `GET /payments/{token}`. The normal worker still
  uses only `POST /payments/{token}/verify` to authorize any Production settlement. Neither a
  signed event nor a callback settles a payment. Signed webhook headers must match the body
  event and delivery IDs. The two webhook URLs require consistent environment markers and
  deduplicate separately by tenant, environment and event ID.
- A partial decision uses the provider's POST endpoint, under `payments.reconcile` and operator
  confirmation. The reservation and audit are written before the request. A recovery inquiry
  is queued even if its response is lost. The worker verifies again before any money movement.
  Production supports acceptance for open wallet top-ups and rejection for both top-ups and
  fixed-price orders. A provider-accepted underpaid order is held for reconciliation without
  granting the service or refunding its full price.
- The partial top-up uses the amount received less the provider's payer fee and the applicable
  Nexa fee at the attempt's frozen rate. Amounts must be representable exactly in the wallet
  currency. Merchant fees remain a merchant expense. The ledger and cashback use the
  actual principal, and the cash report uses the applied principal and Nexa fee. The invoice
  keeps the original quote and the provider's fee breakdown in rials. TetraPay's contract caps
  the reported received amount for overpayments and handles the excess refund itself. Nexa
  does not infer the refunded amount or bank settlement without a provider record.
- The callback resolves the initiating bot from #494, with the tenant default for historical
  attempts without a bot snapshot. For the Sandbox console, the operator selects an active
  bot of that tenant. TetraPay's registered bot or HTTPS destination restriction applies in
  both environments.
- Sandbox uses the same encrypted credentials and its own database-backed call budget.
  Selecting it pauses new Production issuance for the TetraPay route. Existing attempts keep
  their original environment. Sandbox gets its own URLs, durable attempts, webhook receipts
  and reconciliation claim. No Sandbox row is a production payment or can enter the
  production settlement, ledger, service, commission, cashback or referral paths. The
  purchase and renewal tests show the payment eligibility result in the operator console.
  They never invoke production provisioning. The customer Mini App and Telegram checkout
  continue to use real payment attempts only.
- The latest 25 Sandbox attempts appear in the gateway console. Expired provider links
  are no longer offered, and the worker stops checking an outstanding test when the
  documented 12-hour window ends. Provider status can report `created` after either a failed
  or cancelled simulation. The authenticated response does not distinguish those choices.
  Real-provider acceptance is tracked in [the Sandbox checklist](tetrapay-sandbox-acceptance.md).
