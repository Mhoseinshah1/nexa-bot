# Extra traffic and time by the amount (W01, W02)

Beside the fixed packages, a customer may name an amount for a service they own: whole GB, whole
days, or both in one order. The packages are unchanged.

## What the owner controls

| Setting                                                                      | Where                                                             | On arrival |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------- |
| A rate: price of one GB or one day, minimum, maximum, step, panel or product | «حجم، زمان و کاربر اضافه», traffic and time tabs (`catalog.edit`) | none exist |
| Whether a rate sells                                                         | the rate's own switch                                             | off        |
| Buying both at once                                                          | feature flag `combined_service_addon`                             | off        |

No price, bound or step has a default. With no active rate nothing is shown. When several rates
fit a service the most specific wins: panel and product, then product, then panel, then general.
The panel's own caps (`panel_policies`) and the system's ceilings still apply.

## How a purchase runs

1. The bot asks for the amount in a capture window bound to the shop, the bot, the customer and the
   service, read once and closed after ten minutes. The Mini App sends the amount, never a price.
2. `CustomAddonPolicy` is the only evaluator. The offer, the typed answer, the draft and the
   confirmation all ask it. Off-step, zero, negative, fractional or excessive amounts are refused.
3. The draft is an ordinary order. `service_commercial_actions` keeps the rate's id, version and
   unit price for each amount; the quote's trace has one step per amount.
4. Confirmation honours the quoted price if the rate changed since, and refuses it if the rate was
   switched off or no longer covers the service.
5. Settlement, refund, notification and provisioning are the existing ones. Both amounts are one
   order, one charge and one operation, `ADD_TRAFFIC_TIME`, with an absolute target for each.

## Both at once on the panel

Offered only where the adapter declares `ADD_VOLUME` and `ADD_TIME`: Marzban and RickPanel, which
set both in one request. 3X-UI declares neither.

The write is read back. Both figures reached: delivered. Neither: refunded by the existing rule.
**One of the two, or no answer: the operation stays `UNKNOWN`.** It is never sent again, never
refunded on its own, and blocks another purchase for that service until a person resolves it from
the service's operations page. `provisioning_operations_open_change_key` holds that rule in the
database.

An attached service (`SERVICE_ATTACHMENT`) buys these like any other. The attachment itself stays
outside every sales figure.

## Limits

- Whole GB and whole days only.
- The operations group gets no line of its own for a combined purchase, and the nightly report
  counts it under "other". Sales, dashboard and financial reports count it in full.
- The resellers' own panel sells packages only, and a reseller's add-on price table covers packages
  only. In the bot a reseller is offered the owner's rate, if their tier grants the action.
