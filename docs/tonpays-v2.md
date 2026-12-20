# TonPays V2

TonPays V2 uses the separate provider key `TONPAYS_V2` and starts disabled. A tenant configures its own API key, webhook signing secret, payment mode, and channel. Existing TonPays Web and TonPays Telegram attempts, credentials, and history retain their original provider identifiers.

The wire contract is TonPays API V2 dated 29 Azar 1405, 60 pages. The supplied PDF has SHA-256 `f7251226d5d2bf17a1b86b25c0c991a4c4cc4c8fb79db563bd32d2a5f857232b`.

## Checkout and evidence

| Mode            | Customer path                                                                            |
| --------------- | ---------------------------------------------------------------------------------------- |
| Hosted          | The customer gets the provider's Web and Telegram payment links.                         |
| Custom Telegram | The customer uses the bound bot for payment instructions and receipt capture.            |
| Custom Web      | The customer uses the Mini App, and the server sends the tenant's approved HTTPS origin. |

Each invoice freezes its mode, provider account reference, opaque payer, order identifier, and amount in exact rial. Customer fees, the invoice amount adjustment, the amount received, and the merchant fee remain distinct. The browser return and a receipt acknowledgement cannot settle an invoice. Authenticated inquiry and a matching signed approval authorize settlement through the general Nexa payment ledger. When inquiry reports approval and the matching signed evidence is absent, the attempt remains available for reconciliation.

The provider does not publish an authenticated merchant-ID lookup. An API-key replacement should belong to the same merchant. Known attempts remain available for identity-checked inquiry. When an earlier create is unresolved and the credential changed, a not-found response cannot trigger another create using the new key.

Receipt and card operations recheck the authenticated invoice identity and current provider state before sending a write. Expired and supplemental receipt uploads remain subject to scope, receipt limits and the configured Nexa late-receipt window. Expiry alone is not a payment verdict. The configured Nexa late-payment policy applies only to authoritative matched evidence and defaults to operator review.

Overpayment returns are separate provider obligations. The customer confirms the destination before submission. A recorded destination or an approved purchase is not proof of payout. A matched authenticated refund inquiry with status `paid` records payout completion. A missing refund, timeout, or conflicting evidence stays unresolved, with no automatic second payout or wallet adjustment.

## Callback and operational controls

The HTTPS callback path includes the local tenant and provider-account reference. Nexa verifies the raw bytes using HMAC-SHA256 with a 300-second timestamp window, accepts the current signing key and its bounded predecessor during rotation, and stores allow-listed evidence before the success response. Delivery and event uniqueness are separate database constraints. The V2 worker uses bounded claims and schedules the usual authenticated inquiry. Backup and restore preserve the scope of the inbox and refund evidence.

Gateway Health exposes durable unique verified callback counts for the selected period. It reports accepted, invalid and duplicate outcomes from the bounded diagnostic counters for the current UTC hour. Payment detail shows exact figures, independent refund status and retry information. Request text, complete destination card details, and receipt bytes are excluded from these reports.

Use fake network fixtures and independent PostgreSQL/Redis for acceptance. The V2 client uses the fixed provider origin and retains required trailing slashes. Release or upgrade does not activate the route. An older binary cannot operate V2 attempts, so disable new V2 attempts and resolve existing obligations before a binary rollback.
