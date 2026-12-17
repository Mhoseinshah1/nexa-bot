#!/usr/bin/env bash
# Standard Nexa Compose host. Run in an approved low-traffic window and in tmux.
set -euo pipefail
umask 077
export LC_ALL=C
repo=ghcr.io/mhoseinshah1/nexa-bot
old_digest=sha256:69e17aa1889fff4d1ee91c0554c6eb0ddc7000066a1d3e292ad4f318e2290347
digest=sha256:ed9bfed49022e63a0f6c5cda8d0b4a87f2f7a7ffede1586e799756a2afedf6c0
commit=ce75850385fc34be33ad7500f88afc5518f5a4b3
dir=$(mktemp -d "$HOME/nexa-r0.XXXXXX")
trap 'printf "STOP. See abort procedure. Evidence: %s\n" "$dir" >&2' ERR
dc() { sudo docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml "$@"; }
pg() {
  dc exec -T postgres sh -ec '
    export PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=15000"
    exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
  ' sh "$@"
}
confirm() {
  local answer
  read -r -p "$1 [type YES] " answer
  test "$answer" = YES
}
recovery_db() {
  test "$(pg -c "
    SELECT CASE WHEN NOT pg_is_in_recovery()
      AND NOT EXISTS (SELECT 1 FROM public.recovery_requests WHERE state IN
        ('RESTORE_REQUESTED','PRE_RESTORE_BACKUP','QUIESCING','RESTORING','VALIDATING','CUTTING_OVER','RESTARTING'))
      AND NOT EXISTS (SELECT 1 FROM public.tenant_restores WHERE state IN
        ('REQUESTED','VERIFYING','VERIFIED','APPLYING'))
      AND NOT EXISTS (SELECT 1 FROM public.legacy_nxpkg_imports WHERE status IN ('APPROVED','APPLYING'))
    THEN 'clear' ELSE 'blocked' END;")" = clear
}
journal() { pg -c 'SELECT id, hash FROM drizzle.__drizzle_migrations ORDER BY id;'; }
inventory() {
  pg -F $'\t' -v cutoff="$cutoff" <<'SQL'
SELECT p.id, p.tenant_id, p.code, p.method, p.state, p.gateway_provider,
       p.amount, p.currency, COALESCE(p.provider_review_until,p.expires_at),
       i.creation_state, i.outcome, i.next_inquiry_at, i.late_completion_observed_at
FROM public.payments p
LEFT JOIN public.gateway_invoices i ON i.tenant_id=p.tenant_id AND i.payment_id=p.id
WHERE p.state IN ('PENDING','UNKNOWN')
   OR i.next_inquiry_at IS NOT NULL
   OR (i.creation_state='CREATE_UNKNOWN' AND i.outcome IS NULL)
   OR p.updated_at >= :'cutoff'::timestamptz OR i.updated_at >= :'cutoff'::timestamptz
ORDER BY p.id;
SQL
}

sudo -v
sudo test -r /etc/nexa/deploy.env
sudo test -r /opt/nexa/deploy/compose.yml
sudo botctl version | tee "$dir/version-before.txt"
grep -Fq 'v1.9.0' "$dir/version-before.txt"
grep -Fq "$old_digest" "$dir/version-before.txt"
sudo botctl status | tee "$dir/status-before.txt"
sudo botctl telegram status
test "$(dc exec -T api node dist/infrastructure/persistence/migrate.js --check)" = current
recovery_db
dc exec -T api sh -ec '
  d=$RECOVERY_WORK_DIR
  test -n "$d" || d=/var/lib/nexa/recovery
  [ -d "$d" ] && [ -r "$d" ] && [ -x "$d" ] || exit 1
  files=$(find "$d" -maxdepth 1 \( -iname "cutover-*" -o -iname ".cutover-*" \) -print)
  test -z "$files"
'
journal > "$dir/journal-before.txt"
test "$(wc -l < "$dir/journal-before.txt")" -eq 414
docker_root=$(sudo docker info --format '{{.DockerRootDir}}')
sudo df -h /var "$docker_root"
if sudo test -d /var/backups/nexa; then sudo df -h /var/backups/nexa; fi
pg -c 'SELECT pg_size_pretty(pg_database_size(current_database()));'
confirm "Low-traffic window approved, disk headroom checked, and recoverable off-host backup/keys available?"
sudo docker image inspect "$repo@$old_digest" >/dev/null 2>&1 || sudo docker pull "$repo@$old_digest"
sudo docker pull "$repo@$digest"
touch "$dir/backup-start"
sudo botctl backup
backup=$(sudo find /var/backups/nexa -maxdepth 1 -type f -name 'nexa-v1.9.0-*.sql.gz' -newer "$dir/backup-start" -print -quit)
test -n "$backup"
sudo gzip -t -- "$backup"
sudo sha256sum -- "$backup" | tee "$dir/backup.sha256"
cutoff=$(date -u -d '48 hours ago' +%FT%TZ)
inventory > "$dir/payments-before.tsv"
printf 'Evidence: %s\n' "$dir"

read -r -p 'Public HTTPS origin (https://hostname, no trailing slash): ' origin
[[ "$origin" =~ ^https://[a-zA-Z0-9.-]+$ ]]
confirm "Independent maintenance edge serving 503 and Retry-After on every ingress and replica, and admitted operations drained?"
for path in / /telegram/webhook/00000000-0000-0000-0000-000000000000 \
  /payments/webhook/tonpays/00000000-0000-0000-0000-000000000000 \
  /payments/return/centralpay/00000000-0000-0000-0000-000000000000; do
  code=$(curl -sS --max-time 10 -D "$dir/edge.headers" -o /dev/null -w '%{http_code}' "$origin$path")
  test "$code" = 503
  grep -iq '^retry-after:' "$dir/edge.headers"
done
recovery_db
dc stop api worker provisioner monitor assistant recovery
test -z "$(dc ps --status running --services api worker provisioner monitor assistant recovery)"
inventory > "$dir/payments-drained.tsv"
test "$(pg -c "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid();")" = 0

# The installed updater automatically backs up, then runs the target preflight and migration.
sudo botctl update v1.10.0
sudo botctl version | tee "$dir/version-after.txt"
grep -Fq 'v1.10.0' "$dir/version-after.txt"
grep -Fq "$commit" "$dir/version-after.txt"
grep -Fq "$digest" "$dir/version-after.txt"
sudo botctl status | tee "$dir/status-after.txt"
dc ps -a
test "$(dc exec -T api node dist/infrastructure/persistence/migrate.js --check)" = current
journal > "$dir/journal-after.txt"
test "$(wc -l < "$dir/journal-after.txt")" -eq 415
head -n 414 "$dir/journal-after.txt" | cmp "$dir/journal-before.txt" -
test "$(tail -n1 "$dir/journal-after.txt" | cut -d'|' -f2)" = d7aa11df86cceef9b84745e79d8e4c73a8758b95e64e6810b473942e89c360b0
test "$(pg -c "
  SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
  WHERE c.relnamespace='public'::regnamespace AND i.indisvalid AND i.indisready
    AND c.relname IN ('orders_tenant_domain_cursor_idx','payments_tenant_domain_cursor_idx',
                      'orders_tenant_vpn_paid_settled_idx','payments_tenant_vpn_resolved_source_idx');")" = 4
test "$(pg -c "
  SELECT count(*) FROM pg_constraint WHERE connamespace='public'::regnamespace
    AND convalidated AND conname IN ('orders_business_domain_check','orders_business_domain_purpose_check',
      'payments_business_domain_check','payments_digital_order_required_check','payments_order_business_domain_fk');")" = 5
inventory > "$dir/payments-after.tsv"
comm -23 <(cut -f1 "$dir/payments-drained.tsv" | sort -u) <(cut -f1 "$dir/payments-after.tsv" | sort -u) > "$dir/payment-ids-needing-lookup.txt"
printf 'Reconcile the same attempts with authoritative inquiry/operator evidence. Evidence: %s\n' "$dir"
confirm "Health and financial reconciliation verified, and unknown outcomes assigned for manual review?"
confirm "Independent ingress maintenance now disabled on all approved origins?"
sudo botctl status
sudo botctl telegram status
