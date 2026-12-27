# Digital commerce: payments, checkout, delivery and refunds

The digital shop sells beside the VPN shop and shares its payment classes, customers, wallet and
operators. It does not share payment accounts. Everything below is off until the owner turns it on.

## Two lanes of one payment engine

`GatewayPaymentService` and every provider adapter exist once. The container builds two instances:

|                    | VPN shop                              | Digital shop                                  |
| ------------------ | ------------------------------------- | --------------------------------------------- |
| Lane on an invoice | `ORDINARY`                            | `DIGITAL` (Stars: `DIGITAL_STARS`)            |
| Credentials        | `payment_gateway_credentials`         | `digital_gateway_credentials`                 |
| Settings, state    | `payment_gateways`                    | the digital payment settings page             |
| Callback           | `/payments/webhook/<provider>/<shop>` | `/payments/webhook/digital/<provider>/<shop>` |
| Browser return     | `/payments/return/<provider>/<shop>`  | `/payments/return/digital/<provider>/<shop>`  |
| TonPays V2 inbox   | `tonpays_v2_callback_inbox`           | `digital_tonpays_v2_callback_inbox`           |
| Worker loop        | `gateway-payments`                    | `digital-gateway-payments`                    |

A lane reads only its own invoices and its own keys. Nothing is copied from one to the other, by a
migration or by a page: a digital method starts with no key and disabled, whatever the VPN shop has.
A callback sent to the other lane's address is checked with the other secret and finds no invoice.

## Methods

Every provider the VPN shop has is built for the digital shop: TonPays, TonPays Telegram, TonPays
V2, NOWPayments, CentralPay, TetraPay, Rialit, the custom gateway, card transfer, and Telegram
Stars. The wallet is the eleventh. `DIGITAL_ADAPTER_CAPABILITIES` says how each is paid, whether it
takes a customer fee or a receipt, and how its money goes back.

One state is shown: a method is enabled when the owner enabled it and nothing is missing. What is
missing (a key, a card, the bridge's address, the public address, an exchange rate) is named on the
page, and a method cannot be enabled before it is complete.

An approval whose echoed request amount differs from the amount asked for is held for an operator,
for every provider.

## Where a method may be offered

`digitalMethodPermittedOn` is the only place that knows the platform rule, and it is asked at the
checkout, never on the settings page:

- inside Telegram (the bot and the Mini App) digital goods are paid for in Telegram Stars;
- the shop's web address takes every other method and no Stars.

The bot and the Mini App never link to the web checkout. The server refuses a payment whose channel
does not permit its method, whatever the client asks for.

## Customer channels

- **Bot.** `/shop`, or the «🛍 خدمات مجازی» button once the owner places it in «دکمه‌های ربات». It
  sells only when the bot has a Mini App address: forms and delivered codes open there, and a code
  is never written in the chat.
- **Mini App.** The digital shop's screens in the existing Mini App.
- **Web.** `/miniapp/<botId>/shop`, signed in with Telegram Login. The owner registers the public
  domain once with BotFather (`/setdomain`), or the login button does not appear.

## Delivery

A variant's plan is `INVENTORY` (codes from encrypted stock), `MANUAL` (an operator), or
`INVENTORY_THEN_MANUAL`. An operator claims a delivery, starts it and records what was handed over.
An outside action whose result is unknown is reconciled, never repeated. A delivery can be put back
in the queue or given up, which sends the order to its refund.

## Late payments and refunds

A payment the provider reports after its order closed is never turned into wallet credit. Stars are
returned by Telegram; any other goes to «پرداخت‌های دیجیتال» marked «پرداخت دیرهنگام» for an operator.

| Paid with          | Goes back                                                                     |
| ------------------ | ----------------------------------------------------------------------------- |
| Telegram Stars     | through Telegram, and NEXA follows the answer                                 |
| Wallet             | to the same wallet, once                                                      |
| Any other provider | by an operator at the provider or bank, recorded here once with its reference |

No provider but Telegram offers a refund call this shop makes. NEXA says so on the order and never
reports a refund it did not see.

For a settled digital order, a definitively failed Stars refund can be compensated by an operator
with `digital.refunds.manage` after the customer accepts the wallet credit in the original bot.
The credit uses the original NEXA payment principal and currency and requires an exact match to
the customer's wallet currency. It records consent, the failed provider refund, the completed wallet
refund and the associated ledger entry. A missing or incomplete Telegram history, an interrupted
request or an unresolved attempt leaves the refund on the provider lane. See [M-2](project-status.md#m-2--telegram-stars-refunds-logical-pr-8).

## Timed products and reminders

A variant with a duration gives each completed order one period (`dp_subscriptions`).

- **Start.** «هنگام تحویل» starts it when the delivery is COMPLETED. «پس از تأیید فعال‌سازی» leaves it
  waiting until an operator confirms the activation. Payment never starts it.
- **State.** Waiting, active, ending (seven days or less), ended, or taken back. The last is read from
  the order's refund; it is not stored twice.
- **Correction.** An operator with `digital.fulfillment.manage` may move the end, with a reason. It is
  audited, and it renews nothing at the supplier.
- **Reminders.** `reminders.digital_subscription_days` (7, 3 and 1 days) unless the variant names its
  own days; an empty list switches them off for it. Each step goes out once per order and end date,
  outside the quiet hours, only while the order stands. `digital_subscription_reminders` starts on,
  the message at the end (`digital_subscription_ended_notice`) starts off.
- **Upgrade.** Migration 0456 gives a period to timed orders already delivered. A reminder whose time
  had passed before the upgrade is never sent.

## Warranty

A delivered order of a variant with `warrantyDays` shows «درخواست ضمانت» in the bot until the
warranty ends. The request opens an ordinary support ticket about that order: one open ticket per
order, asked again it names that ticket. It decides nothing by itself; the claim and any refund go
through the operator's existing pages.

## Turning it on

1. «تنظیمات پرداخت دیجیتال»: enter each method's own key, register the callback address the page shows at
   the provider, press the check, then enable it.
2. Publish products and stock.
3. Turn on `virtual_services`.
4. Place the shop's button in «دکمه‌های ربات», and set the login domain for the web shop.

## Known limits

- No provider was contacted from the test environment. The suites prove NEXA's side against
  synthetic providers; one small real payment per enabled provider belongs to the acceptance.
- A digital TonPays V2 invoice keeps the V2 gateway's own limits: two witnesses (the inquiry and
  the signed callback) settle it. Replacing the key acts on open invoices too; the callback secret
  it replaces stays valid for the same overlap as in the VPN shop.
- Both lanes of TonPays Telegram compare the echoed `request_amount` with what NEXA sent (the VPN
  lane since the owner's decision of December 2026,
  [audit §22](tonpays-telegram-gateway-audit.md)). An approval that leaves the field out, or whose
  amount cannot be read, is held for an operator, on every TonPays route of both lanes.
- A digital method an administrator switched on in v1.11.0, before it had a checkout, comes out of
  the upgrade off, with an audit row (migration 0454). Telegram Stars keeps its switch.
