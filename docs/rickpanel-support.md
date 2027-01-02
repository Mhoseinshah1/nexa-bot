# RickPanel support desk, connection words and emergency recharge

Code: `apps/api/src/modules/commerce/rickpanel-support` and
`platform/providers/infrastructure/rickpanel-support.adapter.ts`. Every capability is off for
every panel until an administrator with `rickpanel_support.configure` turns it on at
«تیکت‌ها ← ریک‌پنل ← تنظیمات».

**Written from the supplied API extract and tested against a local fake. It has not been run
against a live panel.**

## What is assumed about the panel

| call                                             | used for                         | assumption to confirm in the pilot                              |
| ------------------------------------------------ | -------------------------------- | --------------------------------------------------------------- |
| `POST /api/admin/token`                          | sign in, form-encoded            | the same login NEXA already uses                                |
| `GET /api/support/tickets?kind=user`             | list                             | `kind=user` excludes reseller requests                          |
| `GET /api/support/tickets/{id}`                  | messages                         | **marks the ticket read on the panel**                          |
| `POST /api/support/tickets/{id}/messages`        | reply, multipart `body`, `files` | the answer is the whole ticket                                  |
| `POST /api/support/tickets/{id}/close`, `reopen` | state                            |                                                                 |
| `GET /api/support/attachments/{id}`              | one file, 2 MiB                  |                                                                 |
| `GET /api/user/{username}`                       | identity and eligibility         | `sub_token` or `subscription_url`, `emergency_eligible`         |
| `GET /api/user/{username}/words`                 | connection words                 | ten words: six for the user, four for the address               |
| `POST /sub/{token}/emergency`                    | emergency recharge               | success body undocumented; the account is read again to confirm |

The word a message's `sender` uses for a customer is not documented. NEXA reads `user`,
`customer` and `subscriber` as the customer and anything else as staff, so an unknown word can only stop automation.

## Tickets

The `rickpanel-support` loop of the `worker` role reads the list once a minute per panel,
offset by panel, and then at most ten changed tickets. Failures back off to 30 minutes and a
`Retry-After` is honoured. Opening a ticket marks it read on the panel, so turning
synchronisation on needs an explicit acknowledgement.

**Who the customer is** is decided by one thing: the panel's record of that username carries
the exact subscription token of a live NEXA service on that panel. Then, and only then, the
ticket is mirrored to an ordinary NEXA ticket of that customer, and the existing assistant,
incidents and handoff work on it. Anything else stays in the RickPanel inbox for staff.

A reply goes back through a lane: `PENDING → SENDING → SENT | FAILED | UNKNOWN | DROPPED`. A
lost answer becomes `UNKNOWN` and is settled by reading the ticket again. It is never sent
twice. When someone answers on the panel itself, the assistant stops for that ticket, also
when the answer came before NEXA knew the customer.

Files from customers are shown as attachments and are never given to a provider. Staff send a
file from the linked NEXA ticket; the RickPanel page itself sends text.

«پیش‌نویس» writes a suggestion with the same knowledge, rules and checks as an automatic
answer. Nothing but a person's «ارسال» sends it.

## Connection words

Read from the panel when asked, never stored, logged or put in an address. A panel chooses
link, words, or both. With words alone, every place that shows a link stops showing it. If the
panel cannot give exactly ten words, the customer is told to try later; the link is offered
only where the owner allows both.

## Emergency recharge

`OFF`, `STAFF` (a button for holders of `services.emergency_recharge`) or `AUTOMATIC` (also when
a verified customer reports a disconnection). Both need the panel to say
`emergency_eligible: true`, a matching subscription token and a `limited` or `expired` account.
One grant exists per service and entitlement period, taken under a lock. A lost answer is
checked on the account and otherwise left `UNCERTAIN`; it is never repeated. The customer is
told only after the account shows the change. If that message could not be sent, the next
complaint in the same conversation within 30 minutes is answered with it.

The subscriber's call carries the subscription token and not the management credential.

## Turning it off

Each switch acts on the next pass. With synchronisation off, no ticket is read and the
assistant sends nothing. A reply a person already wrote is still delivered. Turning words off restores the link. Disabling the panel stops everything.
