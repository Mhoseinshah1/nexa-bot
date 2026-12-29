# Gift card eligibility

In Web Admin, open **کارت‌های هدیه**, start a batch and select **محدود به گروه مشتریان**.
Leave it unchecked for an unrestricted batch. Existing batches keep their current rules.
Creating a restricted batch requires permission to create gift cards and view customers.
All purchase conditions require both order-view permissions. This includes the
never-purchased and lapsed presets and last-purchase dates. A direct API request
with any purchase condition must supply `qualifyingSales`. Use period `ALL` and
empty product and category lists to check paid sales in both shops without
additional restrictions. Legacy non-gift audiences keep their original semantics.

Select the customer IDs, account age (e.g. maximum age in days for new customers),
service state, segment or active reseller tiers using the shared audience builder.
Ordinary customers include suspended resellers. Criteria intersect. A list of IDs or
tiers selects any one of its members. Product and category identifiers form one union.
Enter space-separated UUIDs of VPN products, digital products, digital variants or their
categories in the corresponding fields. VPN sales use the order's product and category.
Digital sales use the purchased line's variant and its current product and category,
so moving a product to another category can change eligibility.

## Time and purchase rules

Only settled orders still in PAID state which satisfy the reporting sale predicate
count as qualifying sales. This excludes trials, pending orders and refunded orders.
Each order counts once. Amount thresholds compare the order total in the selected
currency without exchange conversion. Purchase counts span both domains. A scoped
period, product or category requires a matching sale unless **بدون خرید** is selected,
in which case the count must be zero in that scope. Last-purchase and inactivity
filters consider the customer's entire paid history independently of the scope.

Today starts at midnight in the tenant display timezone. The last 7, 30 and 90 days
are rolling windows of 24-hour days. All include the evaluation instant and exclude
future settlements. The shared custom purchase date picker sends UTC midnight for
each date. The start is inclusive and the end exclusive. Combining a custom interval
and another period takes their intersection.

The preview is an estimate as of its read. Minting stores the canonical rule on the
batch and its fingerprint in the audit event. It freezes no roster. During redemption
the service checks membership in the transaction under the existing locks before
claiming the code or crediting the ledger. A refusal records a rate-limited attempt.
A refund after successful redemption does not reverse that credit. The batch history
requires gift-card and customer view access and shows customer IDs and redemption
times without bearer codes. Eligibility refusals disclose no selection criteria.

## Deployment and rollback

Apply the additive migration before deploying readers. Keep issuance of restricted
batches off until every redeeming API and bot runs the new version. Older versions
ignore the audience column and could allow anyone to redeem a restricted code.

Before any downgrade, stop creation and reactivation, pause redemption traffic, and
identify every active restricted batch in each tenant with this read-only check.

```sql
SELECT tenant_id, id, label FROM gift_card_batches
WHERE audience IS NOT NULL AND state = 'ACTIVE';
```

Disable each listed batch using the audited Web Admin preview and confirmation.
Repeat the check until it returns no rows. If that cannot be confirmed, keep gift
cards disabled and redemption traffic paused. Prevent reactivation and new issuance
on older versions. Retain the column and outcome constraint so history is preserved.
Only re-enable affected batches after all readers enforce the rule again.
