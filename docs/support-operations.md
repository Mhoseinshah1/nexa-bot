# Support operations assistant

An administrator writes one sentence in the web panel or in a private chat with the store's
bot. NEXA says what it understood, shows the exact change and its reach, and applies it only
after a confirmation. Customer replies, incidents and knowledge keep their existing services;
the assistant calls them and adds nothing that can write on its own.

Code: `apps/api/src/modules/control/support-ops`. Tables: migrations `0484`–`0488`.
RickPanel's desk is described in [rickpanel-support.md](rickpanel-support.md).

## One turn

1. **Read.** `domain/rules.ts` reads the sentence with fixed Persian rules. Only when those
   leave something unread, and only in a store that opted in, a model reads it instead
   (`AdminInterpretationService`, in the `assistant` process, outside any web request).
2. **Resolve.** Names are matched against this store's products, locations, panels, gateways
   and saved nicknames. Two matches become a question. No match becomes a question. Nothing is
   ever widened to «all services».
3. **Preview.** The reply lists what is included, what is excluded, the customer's sentence,
   the lifetime, the number of services and waiting conversations, what will be sent, and —
   under «استفاده نشد» — every part of the sentence that changed nothing.
4. **Confirm.** The proposal lives five minutes and is bound to the administrator, store,
   channel and a hash of its payload. Confirming re-checks permissions, versions and the
   store's state inside the writing transaction. A second click returns the stored result.

A session forgets an unfinished question or draft after 30 minutes idle. Chat text is kept 30
days. A message holding a link, secret, phone number or customer identifier is neither stored
nor sent to a provider.

The assistant refuses sales, money, customer accounts and prices, and says where to go.

## Scope of an instruction or incident

An incident holds products, locations, panels or gateways, and the networks, apps, countries
and device it is limited to. «به جز …» is applied by leaving the excluded thing out. Where
that is not exact — a product inside a panel, a country inside a product, a plan length
inside a location — the assistant asks which records are meant and proposes nothing. The
preview never lists an exclusion it did not apply. A customer whose own network, app or
device is not known is **asked**, never assumed to be affected.

An instruction lives until its incident ends, until a time, or permanently. Permanent needs
`support_instructions.approve_permanent`. Resolving an incident ends the instructions that
lived with it in the same transaction.

## Incidents past their review time

An incident carries a review time. Passing it never resolves the incident. New complaints are
still recorded for it, and the old claim is no longer repeated to customers: they get one
cautious notice and staff get the conversation. One operations-log event is written per due
time, then once every 24 hours while it is ignored. In the web page and in the bot's private
assistant chat, «مشکلات باز» then offers «هنوز برقرار است», «حل شد», «ویرایش اطلاعات» and a snooze of
30 minutes, one hour or three hours. Each answer has its own preview and confirmation. A
snooze moves the reminder only.

«همون مشکل برگشت» or «#code دوباره باز کن» opens a new incident with the scope of one resolved in
the last seven days. The old record and its history stay as they were.

## Telling the customers who waited

Resolving an incident sends nothing. «به منتظرها خبر بده» makes a frozen list of customers who
were really told about that incident, with the reason each other customer is left out. A
second approval starts it; at `incident_followup_second_count` recipients or more the count must
be typed. In private chat, type «تأیید» followed by a space and the exact count. In Web Admin,
enter the number in the count field. A plain confirmation keeps this step pending.
Each customer is checked again right before their message: a newer message, a person
in the conversation, a closed Telegram window or another open incident drops them. The queue is
unique per incident and customer, so a restart or a second click cannot send twice.

The preview reads the complete waiting list in pages of 500. A successfully delivered recovery
reply is displayed as notified. A queued or uncertain delivery holds follow-up until its status
is known. A confirmed failure allows a fresh eligibility check before another approved send.
A temporary instruction that would replace a permanent one is refused. Choose a separate scope
or have an authorized administrator review the permanent rule first.

## Reports and «چرا این پاسخ؟»

The report shows topics, and for each channel the conversations, automatic replies, handoffs,
repeated problems, errors and median first answer; customers who reported recovery or still
wait; questions without knowledge; and the priced cost of the calls whose price is known. `why/<channel>/<thread>`
lists the stored reasons of one conversation: identity, incident, instructions, knowledge,
checks. It contains no prompt and no model output.

The simulator runs the real ticket pipeline over synthetic rows held in memory. It writes
nothing, sends nothing, and never calls a provider.

## Settings

| key                                            | default    | effect                                          |
| ---------------------------------------------- | ---------- | ----------------------------------------------- |
| `support.ai.admin_chat_enabled`                | off        | the assistant itself                            |
| `support.ops.admin_ai_enabled`                 | off        | a model may read a sentence the rules could not |
| `support.ops.admin_ai_shadow_enabled`          | off        | the model also reads what the rules understood  |
| `support.ops.admin_ai_daily_micros`            | 1,000,000  | that model's daily ceiling, $1                  |
| `support.ops.admin_ai_monthly_micros`          | 20,000,000 | that model's 30-day ceiling, $20                |
| `support.ops.automation_paused`                | off        | stops every automatic reply, keeps the queue    |
| `support.ops.incident_followup_enabled`        | off        | allows an approved follow-up                    |
| `support.ops.incident_followup_window_minutes` | 30         | how long after the resolution it may start      |
| `support.ops.incident_followup_second_count`   | 50         | from this many recipients the count is typed    |
| `support.ops.overdue_digest_enabled`           | off        | one daily operations-log entry                  |
| `support.ops.cluster_suggestion_enabled`       | off        | a hint to look; it never opens an incident      |

The ceilings belong to the administrator chat alone and are apart from customer replies. The
price of a request is reserved under a lock before the call. A call that timed out, or whose
process died, counts as its whole reservation. Without a price for the model there is no call. Passing
80 % of a ceiling shows a banner and writes one operations-log event for that period.

## Permissions

| key                                      | owner | operator | support | observer |
| ---------------------------------------- | ----- | -------- | ------- | -------- |
| `support_instructions.view`              | yes   | yes      | yes     | yes      |
| `support_instructions.manage`            | yes   | yes      |         |          |
| `support_instructions.approve_permanent` | yes   |          |         |          |
| `services.emergency_recharge`            | yes   | yes      |         |          |
| `rickpanel_support.configure`            | yes   |          |         |          |

Incidents, knowledge and automatic replies keep their own keys, checked again when confirming.

## Turning it off

`support.ops.automation_paused` stops automatic replies at once, including any already queued;
customers' messages wait for staff. `support.ai.admin_chat_enabled` closes the assistant. Both
leave every record in place.

## Evaluation

`tests/fixtures/support-ops-evaluation.json` holds 217 invented administrator sentences. About
30 % are held out by a hash of their text and are not used to change the rules. Run:

```
pnpm vitest run --project unit tests/unit/support-ops-evaluation.test.ts
```

It scores the fixed rules and, separately, mocked model output that must be refused or checked
by the server. It measures no real model.

## Rollout of a live quality trial

Nothing here has been measured against a paid model. A trial needs the owner's approval of
its cost, and each step starts only when the one before it held for the agreed time.

1. Back up, upgrade, and confirm that every setting above is still off.
2. Turn on the assistant for one store, with rules only. Record three ordinary incidents.
3. Set the two ceilings. Check that the model in use has a price row.
4. Turn on `admin_ai_enabled` and `admin_ai_shadow_enabled`. The budget card shows how many
   sentences the model and the rules read alike. Read the ones that differ.
5. Keep `admin_ai_enabled` only if no excluded item was ever included and no scope was wider
   than the sentence. One such case stops the trial.
6. Turn on follow-up for one resolved incident with fewer than ten recipients. Compare each
   result with the chat.
7. Raise the ceilings or add stores only after the cost of a week is known.

Stop at any point with `support.ops.automation_paused` and `support.ops.admin_ai_enabled`.
