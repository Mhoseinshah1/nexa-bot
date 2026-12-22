# Custom Gateway: acceptance runbook

What has to be true before the `CUSTOM` route is switched on for a real store. The protocol is
`docs/protocols/custom-gateway.md`; the open item is `OQ-CG-01` (no real bridge has been accepted
yet). The route is **disabled by default** and stays disabled until part C is signed off.

Three parts, in this order. Parts A and B need no provider account and no real money.

## A. Nexa's side, against the mock bridge

```bash
pnpm exec vitest run tests/unit/custom-gateway-adapter.test.ts \
  tests/unit/custom-gateway-rules.test.ts tests/unit/custom-gateway-signature.test.ts \
  tests/unit/custom-gateway-tls.test.ts \
  tests/integration/custom-gateway.test.ts tests/integration/custom-gateway-http.test.ts
```

`tests/support/mock-custom-bridge.ts` is written from the protocol document alone. A pass says
Nexa follows its own document. It says **nothing** about any real bridge or payment service.

| Behaviour                                                                        | Where it is shown                                  |
| -------------------------------------------------------------------------------- | -------------------------------------------------- |
| Off by default; needs a secret, then a base URL                                  | `custom-gateway.test.ts` "the route"               |
| Create: signed, exact rial amount, idempotent id, never sent again after a loss  | "create and the inquiry", "a lost create"          |
| Only a signed inquiry approves; a callback or an unsigned answer never does      | "create and the inquiry", "callbacks"              |
| `UNDERPAID`, `OVERPAID`, a mismatch: held for an operator, nothing credited      | "create and the inquiry"                           |
| Late `PAID`: recorded only, or credited once if the operator turned that on      | "late PAID"                                        |
| Secret rotation with an attempt open, in the right order and in the wrong one    | "acceptance"                                       |
| A burst of callbacks and two workers: one credit                                 | "acceptance"                                       |
| Bridge away (dropped connection, 503): nothing credited, nothing failed, resumes | "acceptance"                                       |
| TLS, certificate refusal, address policy                                         | `custom-gateway-tls.test.ts`, `-adapter`, `-rules` |

## B. The bridge's side, on a staging store

The bridge owner runs these against a **staging** Nexa with a staging payment-service account.
Record for each: date, Nexa version, bridge version, `invoice_id`, `reference`, result. Never
record the shared secret, a card number or a customer's name.

1. **Connection test** in Web Admin passes. It must fail when: the secret is wrong; the answer is
   unsigned; the bridge's clock is more than 60 seconds off.
2. **Create** gives a payment page showing exactly the rial amount Nexa sent, with no fee added.
   The same request replayed gives the same `reference` (200). The same `invoice_id` with another
   amount gives `409 INVOICE_CONFLICT`.
3. **Pay exactly.** The inquiry says `PAID` with `amount_paid` equal to `amount`; the wallet or the
   order is settled once.
4. **Close the page without paying.** `PENDING` until `expires_at`, then `EXPIRED`, never earlier.
5. **Decline.** `FAILED`, with no money held.
6. **Underpay and overpay**, if the service allows either. Nexa holds the payment for review and
   credits nothing.
7. **Pay at the last minute, then after `expires_at`.** The bridge must refuse the second.
8. **Callbacks off.** Block the callback at the bridge; the payment still settles by inquiry.
9. **Replayed and forged callbacks.** The same `delivery_id` twice is answered 200 both times and
   settles once. A changed body is answered 401.
10. **Bridge restarted between create and inquiry.** The payment is still found by `invoice_id`.
11. **Secret rotation** with a payment open, by §9.3's three steps.
12. **Statuses are final.** Ask about payments from steps 3 to 6 again a day later: no change.

Any of these stops acceptance: an unsigned 2xx; a terminal status that changed; an amount that
differs from the one asked; `EXPIRED` before `expires_at`; `PAID` before the money is final at the
payment service.

## C. Going live (owner's decision)

Needs the owner's written approval, and is not something a test run can grant.

1. Attach the record of part B. Say who runs the bridge: whoever holds it, or its secret, decides
   which payments are approved (§9.4).
2. Decide late credit (`payments.late_credit.custom_enabled`, off by default), the route's fee,
   minimum and maximum. Start with a low maximum.
3. Set the callback allow-list if the bridge has fixed addresses.
4. Switch the route on, make one real payment of the minimum amount, and reconcile it in three
   places: Nexa's payment timeline, the bridge's record, the payment service's statement.
5. For the first week, compare totals daily and watch `payments.gateway_misconfigured`,
   `payments.gateway_webhook_unverified` and payments under review.

**Turning it off:** disable the route. No new attempt opens; attempts already open keep being asked
about at the bridge that created them until they end, so keep the bridge running for them.
