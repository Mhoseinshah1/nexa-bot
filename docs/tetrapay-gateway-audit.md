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

## Follow-up against the current v1 documentation

The preceding audit records the Round 6 API. The [current provider reference](https://tetra98.com/docs)
documents both Production and Sandbox, read-only inquiry, partial-payment decisions and
underpayment events. The current Nexa adapter calls Production, creates with
`allow_partial: false`, and checks payment through server-to-server verify. It omits customer
contact details and per-payment `webhook_url`. Nexa does not persist the provider's full fee and
net settlement breakdown or reconcile it against provider statements.

The TetraPay callback resolves the initiating bot stored on the gateway invoice. For attempts
with no stored bot, including historical rows, the tenant's first active bot remains the
default. An unavailable stored bot results in a local configuration refusal. The admin page
labels the tenant default and explains the provider's `INVALID_CALLBACK` refusal. TetraPay
requires HTTPS and restricts the callback to the website or Telegram bot registered for the
gateway in both environments. A different test bot requires a matching provider registration
or a change approved by TetraPay support.

### Acceptance checklist for the future isolated Sandbox workflow

Use a test Nexa installation, synthetic customers and plans, and a test provisioning boundary.
Use a TetraPay gateway whose callback registration matches the test bot.

- Enable Sandbox in the provider gateway settings. Confirm the disabled gateway returns
  `403 SANDBOX_DISABLED` and that there is no retry against the Production host.
- Once Nexa exposes an authorized Sandbox selector, select Sandbox and verify the Persian
  warning and visibility restrictions. Check that the environment is recorded on each attempt.
- From Telegram and the Mini App, create attempts for wallet top-up, purchase and renewal.
  Verify the link opens the official Sandbox, displays the correct amount in rials and returns
  to the initiating bot. Repeat with a second bot in the same tenant and with a reseller bot.
- Select online success, card-to-card success, pending, unsuccessful, cancelled and expired
  outcomes in the provider test page. Check the result by authenticated verification and
  compare the provider response with the recorded status. Revalidate after changing the
  gateway's selected environment and after restarting the worker. Check provider cleanup
  after 12 hours and confirm the resulting 404 is handled without cross-environment retries.
- Deliver the provider's signed webhook and verify both Sandbox markers. Test duplicate
  delivery, stale timestamps, conflicting markers, wrong token/order/amount, wrong tenant
  and simultaneous webhook processing and verify. Check that each legitimate result is
  processed at most once and that mismatches have no financial effect.
- For an authorized wallet test, exercise partial acceptance and rejection. Reconcile
  received amount, fees, shortfall and net in integer rials and verify the test credit.
  Confirm that an underpaid fixed-price order never reaches fulfilment.
- Compare before/after Production wallet ledger, revenue, cashback, commission, referrals,
  orders, subscriptions and panel accounts. All must show zero Sandbox effects.
