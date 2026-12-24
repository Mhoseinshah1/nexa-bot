# Digital-products commerce roadmap

Status: Phase 1 is built and is described in
[digital commerce](../digital-commerce.md); digital sales stay off until an administrator turns them
on. Of Phase 2, manual fulfillment as the fallback for automatic stock is built; supplier adapters
and FX-based prices are not. Phase 3 is not built. What is not built is a specification for future
work and needs its own approval.

## Phase 1 — Catalog, inventory and manual fulfillment

- Build an independent, tenant-scoped catalog and categories for gift cards, software
  licenses, subscriptions, gaming products and other authorized digital goods. Configure
  product plans, regions, prices and the customer fields each purchase requires.
- Support manual fulfillment and automatic delivery from encrypted stock. Reserve stock
  transactionally, protect inventory secrets and make fulfillment idempotent so retries
  cannot deliver another code.
- Provide order management and customer history through Telegram and the Mini App. Apply
  Telegram's digital-goods payment requirements to each Telegram purchase surface.
- Snapshot currency, price and order inputs immutably. Include refunds, warranty and support
  handling, and reporting from the financial records.

## Phase 2 — Suppliers and FX

- Define supplier adapters and add automatic supplier fulfillment and hybrid workflows with
  an auditable manual fallback.
- Give each external purchase a stable idempotency key and a way to reconcile unknown
  outcomes before attempting another purchase or issuing a refund.
- Support fixed and FX-based prices with freshness checks and immutable rate and amount
  snapshots. Keep issued orders verifiable at their original amounts.

## Phase 3 — Reseller commerce and reporting

- Introduce tenant-specific catalogs and reseller pricing and eligibility with explicit
  entitlements. Add advanced reporting, reconciliation views and more supplier integrations.
- Roll out behind a feature flag after validating tenant isolation, stock reservation,
  idempotency, Telegram payment rules, refunds and supplier reconciliation. Preserve existing
  VPN commerce, wallet, order, renewal and permission behavior throughout the rollout.
