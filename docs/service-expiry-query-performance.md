# Service-expiry candidate scan

The provisioner queries due services once per tenant and source state. The online index
`services_tenant_expiry_page_idx` serves the tenant and source-state predicates and the
ordered `(expires_at, id)` page. The candidate query retains the literal source-state
predicate so PostgreSQL can use the partial index with a generic plan. The conditional
update still rechecks availability, expiry, tenant and open paid operations.

## Disposable PostgreSQL 16 measurement

The synthetic catalogue contains 100,000 services and 200,000 customers across two
tenants. About half the services are active. Roughly 900 are due for the primary tenant.
The existing indexes and the candidate index were compared on the sweep's ordered,
bounded service selection. These timings describe the candidate scan before the
paid-operation anti-join. They do not measure write throughput or attribute production
sequential tuple counters.

| Candidate scan                | Plan                      | Execution | Shared pages touched |
| ----------------------------- | ------------------------- | --------: | -------------------: |
| Existing indexes, custom plan | Bitmap on expiry and sort |  1.140 ms |                  133 |
| Candidate index, custom plan  | Ordered index-only scan   |  0.362 ms |                   11 |
| Candidate index, generic plan | Ordered index-only scan   |  0.301 ms |                   11 |

A second run added 10,000 synthetic provisioning records and the existing open paid-action
anti-join. In 100 warm samples per variant, the same 902 services were selected. Custom-plan
mean fell from 2.800 ms to 1.508 ms and p95 from 3.389 ms to 1.973 ms. Generic-plan mean
fell from 2.083 ms to 0.972 ms and p95 from 2.373 ms to 1.485 ms. This was a single-backend
read benchmark without production contention or RLS overhead.

The candidate index occupied 4 MiB in this fixture. It omits unlimited, expired and
terminated records. The migration runner builds the index concurrently. The previous
index and the existing schema remain available across upgrades and rollback.

For the automatic-deletion clock-stamping read, the existing
`services_tenant_finished_since_idx` already found an empty unknown-clock batch in
0.142 ms with two shared pages read on the same fixture. No additional index was added
for that read.
