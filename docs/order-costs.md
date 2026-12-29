# Order costs (W12, first part)

What a sale cost the shop, recorded as evidence. It is not a profit report: `profitSupported`
stays `false`, no figure on the reports page is made from these rows, and nothing here moves
money.

## What is recorded

| Table                     | What a row is                                                                             |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| `cost_rules`              | One statement by the owner: a component of a product's or panel's cost, from a moment on. |
| `order_cost_snapshots`    | That a settled sale was captured, and how much of its cost was known.                     |
| `order_cost_lines`        | The statements in force at that moment, their amounts and the exchange rate used.         |
| `order_cost_observations` | What was really charged, read from an invoice, a statement or a provider's report.        |

All four refuse UPDATE and DELETE in the database. A changed cost is a new statement. A wrong
charge is a later observation that names it, and withdraws or replaces it.

## Digital supplier statements

For newly reconciled purchases the owner records the confirmed statement total in
the purchase currency. A `PROCUREMENT` observation uses the intent UUID as its
original id and carries the statement reference. The order and supplier audit
records, observation, outbox event and reconciliation commit together. The
supplier's identity is frozen by the purchase audit entry. A subsequent correction
uses the normal order-cost supersession chain. A new review is required for the
corrected observation. The simulation cannot post a charge. See
[the supplier reconciliation guide](digital-supplier-report.fa.md).

## Rules

- **Unknown is not zero.** No default cost exists. An order without a statement is `UNKNOWN`; an
  order settled before this feature is `NOT_CAPTURED`. Neither is backfilled.
- **Both settlement paths, once.** `PaymentService` (VPN) and `DigitalStarsLifecycle` (digital)
  call `CostCaptureService.orderSettled` in the settling transaction. The snapshot's key is the
  order. Trials, wheel prizes, top-ups, adopted and attached services never reach either call.
- **It cannot stop a settlement.** Capture runs in a savepoint; a failure leaves `NOT_CAPTURED`.
- **One statement per component.** A product's own statement replaces its panel's of the same
  component; different components add up.
- **Only what was sold is measured.** Extra traffic uses only a price per GB and extra time only a
  price per day. A cost per order belongs to the service itself.
- **A digital product's cost stays on its variant.** It is copied to the order line at
  confirmation, and from there to the snapshot.
- **Exchange rates are evidence.** The rate, its source and its time are kept with the figure. Only
  the installation's stored USDT quote is used, and only while it is fresh. Without one the amount
  stays in its own currency and the order is `PARTIAL`.
- **Actual replaces estimated, per component.** The two are never added.
- **A payment fee is only ever observed.** It has no estimate.
- **Other money keeps its own name.** Discounts, refunds, cashback, commissions and the fee the
  customer paid are shown beside the cost, each from its own record, and are not costs.

Reading and writing both need the owner role: `reports.view` to read, `settings.edit` to write.
