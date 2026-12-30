# TonPays V2

TonPays V2 uses the separate provider key `TONPAYS_V2` and starts disabled. A tenant configures its own API key, webhook signing secret, payment mode, and channel. Existing TonPays Web and TonPays Telegram attempts, credentials, and history retain their original provider identifiers.

The wire contract is TonPays API V2 dated 6 Dey 1405, 73 pages, SHA-256 `7f3c2170e4db076c6a95a4184d98ca2147463a44feabdfb08d8d9d2413b6310d`. Existing invoices and older responses remain readable. Migrated API keys are sent unchanged and need no `tpk_` prefix.

## Resolving an outstanding transfer

Pages 16–18, 30–35 and 40–45 distinguish receipt submission from the invoice decision. A refused upload does not close an invoice. For `need_action_less`, subtract the received rial from the final invoice amount, including the adjustment and applicable payer fee. The customer can use the permitted supplemental receipt flow or follow the provider's withdrawal link. The local review deadline can move the payment to UNKNOWN while this obligation remains. A timeout or the passage of time cannot clear it.

Use the status control to queue a spaced authenticated read. Compare the latest successful read, latest error and callback information in payment details. The successful-read timestamp starts empty for historical rows. An expired, verified zero-payment invoice without outstanding evidence can stop blocking checkout. A subsequent approval still needs late-payment checks. Only reconcile a negative decision when the bound inquiry establishes a final unpaid failure. Track a rejected short payment's return separately via the documented refund lookup (pages 64–73). Never infer payout completion from the link or rejection alone.

### Historical partial payments and final rejection

See the [page-by-page matrix](tonpays-v2-contract.md). The owner relayed TonPays support's clarification for WWN3DG7P. A fresh, bound rejected invoice with the literal code `other` closes even with historical paid rial. A 500000 rial request, 551560 final, 55156 paid and 496404 arithmetic remainder with no refund page requires no further transfer or wait for a refund. Keep the historical amounts. Do not schedule a payout from them. A separate payout or fresh refund link remains visible independently. A missing or unrecognised code does not qualify, even if its display label is generic.

1. From this checkout on the installation, the owner can run `bash scripts/tonpays-v2-reconciliation-dry-run.sh`. This bounded read-only inventory reports up to 200 candidates and the full count. It makes no HTTP requests. Keep the report private. Candidate status alone cannot authorize closure.
2. In the corresponding tenant and payment lane, find the tracking code in Payment Operations. For REQUEST_INQUIRY, request a status refresh. For LOOKUP_BY_ORDER, use the existing lost-create inquiry. Wait out any provider backoff or queued read. Escalate REVIEW_EVIDENCE for manual investigation. Never create a replacement on a timeout.
3. After the worker pass, verify the successful inquiry time, reason, unchanged amounts and independent refund state. The payment and unsuccessful outcome commit together for a verified other rejection on a pending or unknown payment. A conflicting signed approval precludes this path. Repeat the inventory after each batch. No SQL writes, backfill, force confirmation or card submission are part of recovery.

Page 65 also covers refunds discovered after closure. Refresh a failed rejected or settled approved invoice from the payment list or customer status screen. A matching authenticated terminal response refreshes the provider page only. A different state or rejection reason is a conflict. The check never posts a destination or re-enters settlement.

## Checkout and evidence

| Mode            | Customer path                                                                            |
| --------------- | ---------------------------------------------------------------------------------------- |
| Hosted          | The customer gets the provider's Web and Telegram payment links.                         |
| Custom Telegram | The customer uses the bound bot for payment instructions and receipt capture.            |
| Custom Web      | The customer uses the Mini App, and the server sends the tenant's approved HTTPS origin. |

Each invoice freezes its mode, provider account reference, opaque payer, order identifier, and amount in exact rial. Customer fees, the invoice amount adjustment, the amount received, and the merchant fee remain distinct. The browser return and a receipt acknowledgement cannot settle an invoice. Authenticated inquiry and a matching signed approval authorize settlement through the general Nexa payment ledger. If matching signed evidence is missing at the late decision, operational review must resolve the evidence without automatic settlement.

The provider does not publish an authenticated merchant-ID lookup. A tenant owner with gateway-edit permission and fresh step-up authentication can replace a TonPays V2 API key even if the previous key was revoked. Nexa requires explicit acknowledgement when invoices or refunds remain open. It validates the replacement through the documented read-only invoice endpoint. A successful response for a persisted provider invoice that matches its order, payer and amounts demonstrates store access. The documented merchant-scoped `404 not_found` establishes that the key was accepted and leaves ownership unverified. A rejected or unavailable validation leaves the stored key as it was.

Each rotation advances the key version on the same local account and records the outcome without storing the retired API key. Existing invoices, receipts, ledger entries, refund records and signing keys retain their own identities. Workers recheck known invoices and refunds with authenticated, matching evidence. An earlier create without a provider-issued reference, or an inaccessible known invoice, stays available for operational review. The replacement key never authorizes a second create for the earlier attempt. Webhook signing-key rotation remains independent.

در پرداخت اختصاصی، تعویض کارت به مجوز صریح درگاه و فاکتور باز، بدون واریز و بدون رسید نیاز دارد. طبق صفحات ۵۹ و ۶۰، هر کارت فقط یک بار در همان فاکتور نمایش داده می‌شود. در نتیجه سقف پیش‌فرض دو کارت متمایز در انتقال دستی پس از اولین تعویض، کارت سوم را پنهان می‌کرد. در V2 وقتی مالک سقفی ذخیره نکرده است، تعداد تعویض‌ها و کارت‌ها را درگاه تعیین می‌کند. مقادیر ذخیره‌شدهٔ `payments.card_switch_limit` و `payments.card_switch_max_distinct_cards` حتی اگر برابر پیش‌فرض باشند همچنان اعمال می‌شوند. کارت اولیه هم در تعداد کارت‌های متمایز حساب می‌شود. پس از هر تعویض دست‌کم ۶۰ ثانیه و در صورت تعیین زمان دیرتر از سوی درگاه یا مالک تا آن زمان صبر کنید. در تلگرام با لمس دکمه زمان باقی‌مانده اعلام می‌شود و مینی‌اپ پس از دریافت مجوز تازه از سرور دکمه را برمی‌گرداند.

Receipt and card operations recheck the authenticated invoice identity and current provider state before sending a write. Expired and supplemental receipt uploads remain subject to scope, receipt limits and the configured Nexa late-receipt window. V2 accepts JPEG, PNG and WebP. A receipt acknowledgement must report a new receipt in the invoice. An authenticated invoice can supply a provider-hosted refund link. In Telegram an underpaid customer sees the effect of withdrawal before choosing to continue to that page. TonPays closes the invoice and registers the refund after the customer supplies their card there. Overpayment and subsequent refund tracking keep their own actions. Processing invoices offer supplemental upload through a separate receipt-options screen. A remainder upload button identifies the current shortfall observation and a tap from an earlier state redraws the invoice. Expiry alone is not a payment verdict. The configured Nexa late-payment policy applies only to authoritative matched evidence and defaults to operator review.

Overpayment returns are separate provider obligations. A customer can confirm a destination for a verified overpayment after the purchase deadline without reopening the order. The worker honors `Retry-After` on a definite rate refusal and only accepts a fresh customer confirmation. An uncertain destination write blocks further writes while authenticated inquiry reconciles the result. A recorded destination or an approved purchase is not proof of payout. A matched authenticated refund inquiry with status `paid` records payout completion. A missing refund, timeout, or conflicting evidence stays unresolved, with no automatic second payout or wallet adjustment.

## The payer's identity and verification

The payer is the customer's numeric Telegram ID on hosted and custom Telegram checkout (pp. 19, 54). Only custom Web may name a payer otherwise, and there NEXA sends its own opaque number. An attempt keeps the payer it was opened with.

For some amounts the provider asks the payer to verify first (pp. 37–39). The invoice then carries `verification` and `card: null`. This is a created invoice, not a lost answer:

| `verification.status` | What the customer sees                                                       |
| --------------------- | ---------------------------------------------------------------------------- |
| `pending`             | The provider's own page, the exact amount and the deadline. No card.         |
| `verified`            | The destination card, once an authenticated inquiry returns it.              |
| `blocked`             | That this invoice cannot be paid, with cancel and the other payment methods. |

NEXA never asks for a national ID or a birth date, and shows only an `https` link on `tonpays.org`. Receipts and card changes are not offered or sent before verification. `invoice.verified` and `invoice.verification_blocked` bring the next inquiry forward and are not evidence of payment. Verification does not extend the deadline.

`expiration_minutes` is sent as 60, the lifetime of a NEXA attempt, so the merchant panel's setting cannot leave the two apart.

An `underpaid` rejection may carry a `paid_amount` above zero (pp. 64–65). It fails the attempt, credits nothing, and shows the provider's `web_refund_url` to the customer.

## Callback and operational controls

The HTTPS callback path includes the local tenant and provider-account reference. Nexa verifies the raw bytes using HMAC-SHA256 with a 300-second timestamp window, accepts the current signing key and its bounded predecessor during rotation, and stores allow-listed evidence before the success response. Delivery and event uniqueness are separate database constraints. The V2 worker uses bounded claims and schedules the usual authenticated inquiry. Backup and restore preserve the scope of the inbox and refund evidence.

Gateway Health exposes durable unique verified callback counts for the selected period. It reports accepted, invalid and duplicate outcomes and the mean, maximum and sample count for time to upstream HTTP response headers. These operational counters cover the current UTC hour. Authorized finance readers can see tenant invoice and payout totals by status for records created in the selected period. Payment detail shows exact figures, independent refund status and retry information. Request text, complete destination card details, and receipt bytes are excluded from these reports.

Use fake network fixtures and independent PostgreSQL/Redis for acceptance. The V2 client uses the fixed provider origin and retains required trailing slashes. Release or upgrade does not activate the route. An older binary cannot operate V2 attempts, so disable new V2 attempts and resolve existing obligations before a binary rollback.

## Unresolved Telegram invoices

The API V2 invoice lookup accepts an invoice ID or the merchant's order ID. Its documented `404 not_found` also covers invoices belonging to another merchant. The contract gives no finality guarantee after expiry. Neither a timeout nor any number of 404s proves an absence of debt.

A retry using the same order ID preserves the first unanswered send. If the retry is refused, interrupted or delayed past expiry, the worker continues inquiry. Only a fresh authenticated order-ID lookup returning HTTP 404 with `not_found` on the original account can enable the support-confirmation action. Historical unqualified codes and 429 or 500 responses cannot enable it. Reconciling an old failed payment retains the audit trail without sending a new failure message. Customers still receive ordinary live payment failures.

The worker makes up to three automatic post-deadline reads on the ordinary review policy, starting a minute after both local expiry and the last authenticated pending invoice's `expires_at`. If a customer, administrator or fresh callback brings a read forward, an authenticated `pending` answer with a future `expires_at` preserves the scheduled expiry check and its budget. An unpaid, bound `expired` result releases the next purchase when no conflicting approval, receipt, review or refund is outstanding. Existing late-receipt and late-approval policies still apply. The customer can request another read on the original invoice, subject to spacing and provider backoff. For an unpaid pending invoice or lost create beyond the normal expiry budget, a manual customer or administrator check allows one more lookup. A 429 consumes that check and the next request must respect Retry-After.

For an expired ordinary Telegram attempt still marked `CREATE_UNKNOWN`, open the payment detail and copy the gateway order ID. Request a refresh. If the lookup still returns `not_found`, obtain independent written confirmation from TonPays support for this merchant and this exact order that no invoice was issued, no payment was received and no refund is outstanding. Without this confirmation, keep the case open. Do not record credentials, customer card data or the support conversation in Nexa.

Only a non-impersonating tenant owner with reconciliation rights may use the single-row action «بستن تلاش با تأیید پشتیبانی تون‌پیز». Enter the order ID and support case reference and confirm the declaration. Changed credentials or conflicting evidence require manual investigation. Closure records an audit event and an unsuccessful invoice outcome. It leaves the expired payment, wallet and fulfillment untouched. Operators can then archive the case. The archived view retains the failed lookup and the declaration. A signed event for the same account and order brings the record back to active review even before the worker learns the provider invoice ID. Historical failure reconciliation also waits for concurrent approvals entering the inbox before evaluating the evidence.
