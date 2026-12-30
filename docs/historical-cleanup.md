# Historical RickPanel cleanup

Run this one-time maintenance workflow only after upgrading the API, worker and scheduler together and validating backups. Keep the worker running. An upgrade never starts cleanup. Migration 0481 quarantines pre-upgrade records until a verified healthy observation or the applicable new lifecycle transition. There is no new table, data rewrite or fixed retention period in this command. Ordinary automatic deletions continue using their own warning gate. Drain maintenance operations before a rollback.

The tenant owner needs the service termination permission, an active direct Web Admin session, the enabled auto-delete feature and the applicable retention setting. Enter that session's bearer privately at the hidden prompt on a trusted host. Never put a session or panel credential in a command, argument, environment export, ticket or report. No hosted impersonation. The command never accepts panel passwords or URLs. End the session after the final batch has settled. Revoking the session before dispatch invalidates the approval.

## Preview

Use Bash in a private directory on the installation host. Supply the NEXA tenant and panel UUIDs. Keep tracing disabled. The API reads through the existing guarded authenticated RickPanel session. Normal authentication and pacing still apply. The preview creates no application records or deletion jobs. The JSON file and the human-readable ledger contain internal service IDs. Keep both local.

```bash
set +x
set -o pipefail
umask 077
C=(sudo docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml)
read -rp 'Tenant UUID: ' TENANT
read -rp 'RickPanel UUID: ' PANEL
sudo -v
cleanup_owner_input() {
  local bearer
  read -rsp 'Owner Web Admin session: ' bearer </dev/tty || return 1
  printf '\n' >/dev/tty
  printf '%s\n' "$bearer"
}
cleanup_owner_input | "${C[@]}" exec -T api node dist/historical-cleanup.cli.js \
  --tenant "$TENANT" --panel "$PANEL" > plan.json 2> preview.log
jq -e 'select(.mode=="DRY_RUN" and .diagnostics.complete) | {tenantId,panelId,examined,eligible,excluded,estimatedDeletes,diagnostics}' plan.json
jq -c '.rows[] | select(.eligible)' plan.json | less
less preview.log
sha256sum plan.json
```

A nonzero exit, an empty report or incomplete evidence means stop. The JSON diagnostics include closed failure codes, transport attempts, page counts, retry budget and both walks' count evidence where available. Each scan compares two independent consistent walks with equal exact username sets. A changing or partial inventory is never proof of absence. Address the reported failure and run a new preview. Each scan has a ten-minute budget and uses the installed page size and pacing. Do not bypass these controls.

Review all rows and exclusions. Times are UTC epoch milliseconds. `observedExhaustion` is the first verified observation in the usable evidence window, never an assertion of the precise time the account ran out. Only matching usage snapshots taken after the latest known commercial settlement or service mutation count. Reminder creation and import baseline times are not measurement times and cannot bridge a gap. A decrease between the approved inventory, refreshed inventory and final read blocks execution even above the allowance. A reset, different terms or a gap over 24 hours breaks the chain. Live verification is always required. Time and finite-traffic deadlines use independent positive day counts. The earliest proven deadline wins. A zero policy disables that cause.

Ambiguous names, case-only differences, missing mappings, archive hints and previously terminated accounts are review-only. Without explicit records, panel-only manual creation and a rename are indistinguishable. No approximate spelling or archive entry proves ownership. Missing accounts are listed by local service ID separately. No production count is a deletion allowlist.

## Apply one reviewed batch

This command authorizes **silent remote deletion** of up to five eligible services, starting at eligible offset zero. Enter the exact SHA-256 printed for the file you independently reviewed. A changed file is refused. Avoid concurrent operator batches.

```bash
read -rp 'Reviewed plan SHA-256: ' REVIEWED
OFFSET=0
sudo -v
{ cleanup_owner_input && cat plan.json; } | "${C[@]}" exec -T api node dist/historical-cleanup.cli.js \
  --tenant "$TENANT" --panel "$PANEL" --apply --approve-sha256 "$REVIEWED" \
  --offset "$OFFSET" --limit 5 > "result-$OFFSET.json"
jq . "result-$OFFSET.json"
```

Check every result and the admin audit log. Advance the eligible offset only after resolving any stop. The maximum batch is 25. The plan expires after one hour. Repeating the same approved offset within its lifetime reuses operation IDs. A new review is required after expiry. Each batch rescans both walks. The worker rechecks the exact provider account, current terms and state before dispatch. Planning rechecks service and lifecycle locks, commercial orders, pending or unknown payments, fulfilment, refunds, other mutations, policy, rate and owner authority. A change can produce a skip or an abandoned operation.

The command waits up to one minute for each queued operation. A stopped command does not cancel an already queued job. Inspect the operation before resuming. `UNKNOWN` never authorizes another DELETE. Check a fresh read-only report and the operation audit. Only a documented RickPanel DELETE 200 provides a completion receipt. A 202 or other undocumented success response stops the batch with an unresolved operation. A 404 or two walks missing a name can reflect changed credential visibility. Neither is sufficient to declare success. Recovery can settle a verified absent account with an independently committed positive removal receipt on the original dispatch and unchanged service cycle. A lost acknowledgement without that proof remains an operator hold. Do not force a local termination or edit financial rows.

Only pending deletion warnings for the same service are superseded. In-flight sends hold cleanup. Ambiguous warnings are never marked delivered. The operation has no requesting customer, so the outcome announcer sends no generic action notice. The standard termination path retains the service, orders, payments, wallet, profitability and audit records. The CLI writes one batch result, and the audit log records owner authorization, skipped or interrupted actions and the corresponding operation identity. Ordinary customer service lists exclude terminated accounts.
