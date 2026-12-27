# Digital shop contracts for the Mini App

What the server offers a Mini App client since the December 2026 expansion. The Mini App's own screens
are unchanged and are redesigned separately; nothing here requires a change there. A client built
before these fields still reads every answer.

All paths are under `MINIAPP_API_PREFIX`, with the customer's own session. Schemas:
`packages/contracts/src/digital-shop.ts` and `digital-subscriptions.ts`.

## `GET /digital-orders/:orderId`: three optional fields

| Field              | Meaning                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| `subscription`     | The order's period: its state, start, end and whether it still waits for activation. `null`: it has none       |
| `warrantyUntil`    | Until when a warranty request is accepted. `null`: not covered                                                 |
| `mayClaimWarranty` | Whether to show the button now. Trust it rather than comparing dates: it also knows about delivery and refunds |

An absent field means "not said" (an older server), not "none".

## `POST /digital-orders/:orderId/warranty-request`

`{ reason: 'broken' | 'stopped' | 'other', note?, idempotencyKey }` → `{ ticketId }`

Opens a support ticket about the order and returns it. While that ticket is open, a second request
returns the same one. Reuse the key when a request is repeated after a lost answer. Lead the customer
to the ticket; there is no separate claim screen or claim state for them.

## Payments

Unchanged. Inside Telegram the server offers Telegram Stars only. A client shows the methods the
server lists and must not add, name or link to another.
