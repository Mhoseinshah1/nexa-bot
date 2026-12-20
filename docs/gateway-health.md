# Gateway Health (program §11, B2)

A tab beside the payment routes' configuration (`/payment-gateways?tab=health`), over
`GET /payment-gateways-health` (`payments.gateways.view`). READ-ONLY: nothing here calls a
provider, writes a row or estimates anything.

## What each route shows, and where it comes from

| Line                                  | Source                                                                                                                                                                                                                                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Switch                                | `payment_gateways.status`                                                                                                                                                                                                                                                                        |
| Configuration gaps                    | `PaymentGatewayService.readinessFacts` → `configurationGaps`: the enable refusals' own reasons, in `setStatus`'s order, plus an enabled receiving account for a manual transfer, and (Round 10 C1) `ENDPOINT_MISSING` for the custom gateway with no bridge base URL. Set or not, never a value. |
| Credential check                      | whether the adapter offers a safe read-only call (NOWPayments `/v1/estimate`; the custom gateway's signed `GET /v1/ping`, the Web Admin's «تست اتصال» — TonPays, TonPays Telegram, CentralPay and Stars document none, and none is invented), and the stored last result                         |
| Last invoice / last answer            | `gateway_invoices`: latest `created_invoice_at`; latest `last_inquiry_at` with a status and no error                                                                                                                                                                                             |
| Last inquiry / create failure         | latest `last_inquiry_error_code` with its time; latest `CREATE_FAILED`/`CREATE_UNKNOWN` with `creation_sent_at`                                                                                                                                                                                  |
| Errors in the range                   | payments created in the range through the route (a manual transfer included), and how many match the Payment Operations Center's `PROVIDER_ERROR` predicate — two counts, never a percentage                                                                                                     |
| Provider calls                        | `payment_gateway_call_budgets`: calls used since the current budget window opened                                                                                                                                                                                                                |
| Open conditions                       | open `operational_events` with a `GATEWAY_HEALTH_OPERATIONAL_CODES` code, filed under the route its context names — or, when the producer wrote only `paymentId` (receipt-unknown, card-change-unknown), the route of that payment                                                               |
| Queues (`payments.view`)              | `PaymentAttentionReader` (B1), each figure a link to `/payments?gateway=…&queue=…`                                                                                                                                                                                                               |
| Last reconciliation (`payments.view`) | latest successful `payment.reconcile_*` / `gateway_invoice.reconcile_inquiry_requested` audit row naming the route                                                                                                                                                                               |
| Latency                               | **not measured** — a create's elapsed time is logged, never stored — so it is said, not shown                                                                                                                                                                                                    |

Each attempt keeps only its LATEST inquiry, so the "last" lines are the latest answers still on
record, not a log of every call. A route with no record shows "not recorded" everywhere. `NO_ACTIVITY` is judged over the
selected range — no payment created in it and no recorded answer falling in it — while older
facts are still shown; the best state is `NO_ISSUES_RECORDED`, deliberately not "healthy".

## TonPays V2

The health report counts unique authenticated deliveries durably accepted into the tenant's
V2 inbox during the selected interval. It includes the last accepted time and two current
states for those rows, waiting to schedule an inquiry and marked for manual review.
The provider diagnostics also show accepted, invalid and duplicate outcomes for recognized
accounts in the current UTC hour, independent of the report's selected interval. Those Redis
counters have bounded retention and can lose recent increments on a restart or failure.
Requests to unknown accounts and stopped scopes are omitted. If there are no recorded hourly
counters, the page says so. There are no durable historical invalid or duplicate counts,
latency distributions or refund-state aggregates.

The payment detail shows V2's exact rial figures from the invoice, the provider's separate
payer and merchant fees, and the isolated overpayment-refund state. It shows the invoice
amount adjustment only when the requested amount, final amount and payer fee are all known
and yield a nonnegative difference. These figures are provider evidence outside the order,
payment and refund accounting breakdown. Create and inquiry attempts and retry times are
shown with the existing provider error codes. Card details, payer reference and callback
bodies are omitted from this projection.

## Health events and the Notification Center hook (for B3)

No operational-event code was added or renamed. The gateway lane already raises
`payments.gateway_misconfigured`, `…_webhook_unverified`, `…_create_unknown`,
`…_late_completion`, `…_identity_mismatch`, `…_receipt_unknown`, `…_card_change_unknown` and
`…_review_unresolved`; `GATEWAY_HEALTH_OPERATIONAL_CODES` (contracts) lists exactly those (a unit
test holds it to the producers' constants), so the Notification Center can subscribe by code
under the category `GATEWAY_HEALTH_CATEGORY = 'PAYMENT_GATEWAY'`.

For signals that are not operational events, `container.gatewayHealth.signals(scope, window)`
returns `GatewayHealthSignal[]` (`gatewayHealthSignalSchema`): `{ key, category, provider, kind,
severity, opsCode, count, since }`. Kinds: `OPEN_CONDITION` (carries `opsCode` — skip it if you
already notify from the ops log), `CONFIGURATION_INCOMPLETE` (an ACTIVE route lost a
requirement), `CHECK_FAILED`, `PROVIDER_ERRORS`, `PAYMENTS_UNKNOWN`,
`PAYMENTS_NEED_RECONCILIATION`. `key` is stable while the fact holds (`<provider>:<kind>[:<code>]`)
— dedupe on it. The method charges no permission (a system sweep calls it under its own
authority); it is tenant-scoped. Notification persistence is B3's.
