# RickPanel

A Marzban-derived panel, and a **separate provider type** in Nexa. If your panel
is a RickPanel, register it as `rickpanel` — not as `marzban`, however much the
two look alike.

`docs/rickpanel-adapter-audit.md` is the full comparison. This page is the part
an operator needs.

---

## Read this first if you already have a RickPanel registered as "Marzban"

You are not alone: the legacy system did the same thing — its own test panel was
labelled `TEST_MARZBAN_RICKPANEL` — and so did this deployment, which is how
order `01a0c54b` came to take a customer's money and refund it seven minutes
later.

**Nothing has been changed for you, deliberately.** Every panel you have stays
exactly the provider type you gave it. Nexa cannot tell from a stored row whether
the host behind it is a Marzban or a RickPanel, and guessing would silently
change which API your next customer's account is created through.

A panel's provider type cannot be edited after it is created — that is by design,
because the type decides how every future operation is performed. So the move is:

1. **Add a new panel** of type RickPanel, pointing at the same address, with the
   same admin credentials.
2. **Test Connection** on it. Until a connection test has succeeded against the
   panel's current configuration, it is not sellable and the panel page says so.
3. **Point your products at the new panel.**
4. **Disable the old one** once nothing sells through it. Do not delete it:
   services already created through it are still yours to manage, and they are
   still managed through the adapter that created them.

Existing services keep working throughout. Nothing about this is automatic and
nothing about it is urgent — but while a RickPanel is registered as a Marzban, it
will keep asking you for two configuration fields it does not have, and it cannot
be sold onto until you supply them.

---

## What you configure

An address, an admin username and an admin password. **That is all.**

There is no protocol to choose and no inbound to name, and that is not an
omission. RickPanel's own API documentation says of user creation:

> `inbounds` and a partial `proxies` set are accepted but ignored: every user
> gets every protocol and every inbound.

So there is nothing to configure, and Nexa does not pretend otherwise. A
RickPanel with working credentials and a successful connection test is sellable
immediately.

One thing Nexa sends that you did not choose: every create carries
`"proxies": {"vless": {}}`. A PARTIAL set is ignored, as the documentation says,
but an ABSENT one is refused. That refusal is why RickPanel purchases were being
refunded before this was fixed (`docs/rickpanel-create-hotfix.md`).

The seed is a compatibility requirement of the panel's API:

- it is not a setting;
- it does not limit the subscription to VLESS: the panel creates every protocol it
  serves;
- Nexa never reads or forwards the credentials the panel generates from it. Your
  customer receives the subscription link and nothing else.

This is the opposite of Marzban, where naming your inbounds is mandatory and
omitting them produces an account that answers 200 and serves zero bytes. Two
panels, two rules, two provider types — which is why the two must not be merged.

### The panel page's three answers

- **Connection** — can we reach and authenticate against this panel.
- **Configuration** — is everything this provider needs present. For RickPanel,
  always yes.
- **Sellable** — may a new order be taken for it. This is the one that decides
  whether the catalogue offers it, and a green connection alone is never enough.

---

## What Nexa does on your panel

| Nexa operation               | What it sends                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------------- |
| Health check                 | `POST /api/admin/token`, then `GET /api/system`                                              |
| Create a service             | `POST /api/user` (with the fixed `proxies` seed), then `GET /api/user/{username}` to confirm |
| Read usage                   | `GET /api/user/{username}`                                                                   |
| Suspend / resume             | `PUT /api/user/{username}` carrying a status and nothing else                                |
| Renew, add traffic, add time | `PUT /api/user/{username}` carrying the new figures                                          |
| Terminate                    | `DELETE /api/user/{username}`                                                                |
| New subscription link        | `POST /api/user/{username}/revoke_sub`, then `GET /api/user/{username}` to read the new link |

### Why a create is two calls

RickPanel's own documentation says "The response returns before the nodes have
the user." A successful create is therefore an acknowledgement, not a delivery,
and Nexa reads the account back before it sends a customer anything. If the
account is not readable yet, the order does not fail: the service is marked
unreconciled and a later read adopts it. **Nexa never creates a second account to
resolve the first.**

### A new subscription link

An operator can give a customer a new link from the service's actions, in the Web
Admin or the Telegram management panel (`services.edit`; on Telegram it asks
before it acts). Nexa asks the panel to mint a new token, then **reads the account
back** and stores the link the panel now serves — never one assembled from the
rotation's own answer. The customer is sent the new link by the ordinary delivery
lane; a suspended service gets it when it is resumed.

If the rotation's answer is lost, the read decides: a changed link counts as done,
an unchanged one is tried again. If the panel answers yes and the link has not
changed, Nexa reports it as a failed rotation and keeps the old link.

**Nexa does not claim the old link stops working.** The owner's test panel changed
the token, but its subscription host could not be reached to prove the old link is
refused. Nothing Nexa tells the customer says otherwise. `docs/rickpanel-rotate-audit.md`.

### Refusals that are yours to fix, not ours to retry

RickPanel answers `400` when one of your own rules is hit — your user limit is
reached, your service will not accept a subscription this short, or it refuses a
data limit or an on-hold user. A `403` on a delete means your service only allows
deleting expired users.

Nexa treats all of these as **decisions, not faults**: the operation fails once,
the customer is refunded in full and automatically, and the order page shows the
reason. It does not retry them, because the same rule would be applied the same
way every time — which is exactly what cost a customer seven minutes and this
release a hotfix.

A `429` is different and is retried, and a `5xx` is different again: that one may
have created the account, so it reconciles rather than refunding.

### A name already on the panel is refused, never taken over

If a create answers `409` — the username already exists on that panel — Nexa
**refuses the order and refunds the customer.** It does not read the account back
and it does not hand it to the customer, even when your admin account can see it.

This matters most in exactly the situation the section above describes: moving a
panel that already has customers on it. Nexa's reservations only know the names
Nexa itself issued, so on a panel whose username policy allows customers to
choose their own name, an account you created by hand years ago is a name a new
customer can ask for. Delivering it would send your existing customer's
subscription link to somebody else.

The customer is told the name is unavailable and picks another, which is the only
remedy that is theirs to apply. If you see this often on a migrated panel,
consider setting that panel's username policy to `RANDOM`.

---

## What has NOT been verified

**This code has not been run against a RickPanel.** The adapter was written from the
OpenAPI document the owner supplied, and verified against a fake this repository
wrote. The owner's own direct calls to a correctly connected panel are recorded in
`docs/rickpanel-create-hotfix.md` §2. They are where the create's `proxies` seed
comes from, and the fake was corrected to match them. `docs/real-panel-acceptance.md` is blunt about what that is worth: a fake
we wrote and an adapter we wrote can only prove they agree with each other, and
four defects reached `main` that way.

Before deploying this against customers, run:

```bash
NEXA_ACCEPTANCE_RICKPANEL_URL=https://panel.example \
NEXA_ACCEPTANCE_RICKPANEL_USERNAME=admin \
NEXA_ACCEPTANCE_RICKPANEL_PASSWORD=... \
pnpm test:acceptance
```

against a **disposable** panel, never one carrying real customers. It fails rather
than skips without one, on purpose.

The audit records the questions for that run:

- which field of the user record carries the subscription (`OQ-RP-01` — the owner's
  calls show `subscription_url`, the field the adapter tries first);
- what a create with no `proxies` is answered with, and whether that is
  deterministic (`OQ-RP-06`);
- whether the create accepts a status (`OQ-RP-02`);
- what the create actually returns (`OQ-RP-03`);
- how long node propagation takes (`OQ-RP-04`).
- whether a rotated link's OLD link is refused by the subscription host (`OQ-RP-07`).
- whether the tested behavior of `GET /api/user/{username}` is reproduced in
  the isolated A9 run. The owner diagnostic on 2026-12-15 supports naive UTC
  and explicit null before first use for the tested installation (`OQ-LC-02`).

Last connection uses the existing usage reads and service columns. A grouped
row can contribute a valid optional `online_at` timestamp in its normal write
transaction. The real grouped response contract remains unverified. Missing,
invalid and grouped null values preserve the stored fact. A single-account
explicit null can establish NEVER when no timestamp is known. Confirmed absence
clears the missing account's history. If the username returns, a valid usage read
can establish fresh history even if the first returning response lacked the field.
Managed replacement accounts use a different service row and start with empty
last-connection fields. An out-of-band replacement under the same username
without an observed absence is indistinguishable from the original account
within this response contract.

Application rollback needs no schema change and retains the connection states
in the existing columns. The v1.8.5 Telegram card can still show the last stored
RickPanel value after rollback. Its RickPanel readers stop advancing that value.

Until then, the capabilities RickPanel advertises rest on a document and a fake.
A Marzban acceptance result says nothing about any of this and must never be
reported as though it did.

## Application access restrictions

In Web Admin, open a RickPanel's overview and choose «مدیریت مسدودسازی برنامه‌ها».
Customer editing is opt-in per panel. The Telegram service card and Mini App
service details use the same permission, ownership and provider checks. Web
Admin also shows individual restrictions on the service details screen.

Account-wide writes require explicit confirmation, the critical panel credential
permission, and an upstream account reporting that the settings are editable.
Nexa permits these writes only when this installation contains one tenant and
hosted tenant creation is disabled. The provider contract does not expose a
stable account identifier across URL aliases, so Nexa cannot establish account
exclusivity in a multi-tenant installation. Account-wide restrictions already
configured on the provider remain visible and inherited in every tenant.

An existing non-terminated service with the same username on another RickPanel
or Marzban panel makes ownership ambiguous. Nexa hides application management
for that username and refuses direct requests until the duplicate is resolved.
The installation-wide lookup uses the concurrent
`services_live_provider_username_idx` index and returns only a boolean.
Nexa checks it on individual service details and again for changes.

Nexa serializes writes for the same upstream base URL and account with a
PostgreSQL session lock. A second lock on the account name covers URL aliases.
This can also serialize unrelated accounts with the same name on different panels.
Each request-serving process admits at most `min(4, DATABASE_POOL_MAX)` lock
sessions with no waiting queue. At the default pool size of 10, the Compose
topology accounts for up to 70 pooled connections across seven roles and
eight additional lock connections across one API and one Telegram worker.
Each extra API or Telegram-worker replica can add four lock sessions at that
pool size. Hosted tenants share those process limits. Plan the sum with pool
sizes, other tools and PostgreSQL reserved connections within the existing
`max_connections` (150 in tuned deployments, 100 in the Compose fallback).
Inspect the lock sessions in `pg_stat_activity` under
`application_name = 'nexa-rickpanel-restriction-lock'`.

Category metadata is cached per process for 60 seconds, keyed by tenant, panel
and credential revision. Concurrent misses for the same key share discovery.
Reads and changes use the existing atomic tenant budget with the scheduled
usage-sync reserve. This leaves 50 of the default 100 tokens for higher-priority
work such as paid purchases, renewals and add-ons. Other higher-priority calls
can also spend these tokens. Restrictions resume when the bucket refills above
the floor. If the configured floor equals the whole bucket, there is no capacity
for restrictions, so Nexa hides customer and individual service controls and reports
that restriction management is unavailable. A temporary lack of capacity returns BUSY.

A normal change reads fresh personal restrictions, sends the complete personal
list with only the selected key changed, and reads back the authoritative state.
A 429 is followed by a read of the numeric category cooldown. If the lock session
is lost around the write or readback, Nexa reports UNCONFIRMED and records an
`panel.rickpanel_restriction_lock_lost` operational event. It reads back where possible and never retries or reverts a
replacement automatically. This requires direct PostgreSQL connections or a
proxy that preserves the session. RickPanel has no conditional writes, so
independent writers and replacement requests already on the wire when a lock
is lost can still overwrite concurrent changes. Customers apply verified
changes by refreshing their subscription in their connection app.

Migration `0354_rickpanel_customer_blocks` allows the new panel setting in the
existing settings table. Upgrades leave the switch off until an administrator
enables it. If rolling back the application, leave the additive database
migration and panel setting in place. The prior app ignores the new setting.
The v1.1.2 hardening adds no Drizzle migration. The ordinary upgrade creates
the lookup index concurrently. An application rollback can leave that index
in place. Rolling back to v1.1.1 also restores its previous restriction
admission behavior, so turn off customer editing before that rollback if
restriction traffic is high.
