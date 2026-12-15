# Payment and provisioning reconciliation

Run `bash scripts/payment-reconciliation-diagnostics.sh` on the owner host. The queries are
read-only and time-bounded. They use the default deploy paths unless `NEXA_CONFIG_DIR` or
`NEXA_DEPLOY_DIR` is set. The report contains aggregates and monetary totals in minor units
per currency. Tenant ordinals are report-local.

Start with open `PENDING` and `UNKNOWN` payments. Reconcile each from the stored payment and
its matching invoice, order, and provider inquiry. The reported amounts describe the Nexa
record. A creation timeout, 409 or an absent invoice ID provides no proof of payment.

- **TonPays**. Check any known invoice ID or authenticated webhook hint through the existing
  read path. If its invoice ID is missing, verify the provider's order-reference lookup
  capability before treating a timeout or 409 as a definitive refusal.
- **NOWPayments**. The official payment-list endpoint requires both a short-lived JWT and
  the API key. The payment-by-ID endpoint uses the API key alone. A list-only 401/403
  cannot establish a bad API key or an unpaid invoice. Use the existing verified IPN and
  payment-by-ID route when evidence is available. If the IPN was lost and the payment ID
  is unknown, look up the invoice in the provider dashboard and verify the invoice, order,
  amount and currency against the Nexa record before following the approved reconciliation
  workflow. Keep provider account credentials and tokens out of diagnostics and tickets.
  [NOWPayments API reference](https://documenter.getpostman.com/view/7907941/2s93JusNJt)
- **TetraPay**. Compare the observed bounds against the configured gateway bounds and the
  actual fee-inclusive payable. The provider may return different limits for another route,
  account or payment method. A zero in this report means an unspecified or inexact bound.
- **Telegram Stars**. Use the existing inquiry and update reconciliation for uncertain invoice
  creation. Do not retry creation based on the summary.
- **Provisioning**. Review pending and in-flight work first and group recurring failures by panel
  type. Correlate individual records with read-only panel status before deciding on recovery.
  The operation count includes retries or multiple operations for the same service.

Follow the existing payment and refund workflows for anything that would change a record.
