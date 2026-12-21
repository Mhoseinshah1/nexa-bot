#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ ${NEXA_MEMORY_LAB:-} == synthetic ]] || { echo 'Run only on the synthetic lab'; exit 64; }
test ! -e /etc/nexa/deploy.env
driver=$(docker info --format '{{.CgroupDriver}} {{.CgroupVersion}}')
[[ $driver == 'systemd 2' || $driver == 'cgroupfs 2' ]] || { echo "Cgroup v2 is not enforced: $driver"; exit 65; }
d() { docker "$@"; }
rows=${1:-750000}
[[ "$rows" =~ ^[0-9]+$ && "$rows" -gt 0 ]]
net=nexa-final-memory-verify
source_pg=nexa-final-memory-source
name=nexa-final-memory-backup-verify
verify_image=postgres:16-alpine@sha256:cf78e76683b9ca8c5733cbbdce6c9262b45b6767934dd0a95e671f9a0fc20685
test -z "$(d ps -a --filter "name=^/($source_pg|$name)$" --format '{{.ID}}')"
if d network inspect "$net" >/dev/null 2>&1; then
  echo "Synthetic network already exists: $net" >&2
  exit 1
fi
scratch=$(mktemp -d)
d network create --internal --label org.nexa.fixture=final-memory "$net" >/dev/null
cleanup() {
  d ps -aq --filter label=org.nexa.fixture=vm-memory-v113-backup | xargs -r docker rm -fv >/dev/null 2>&1 || true
  d network rm "$net" >/dev/null 2>&1 || true
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cd "$scratch"
d run -d --name "$source_pg" --label org.nexa.fixture=vm-memory-v113-backup --network "$net" --memory 2g --memory-swap 2g \
  -e POSTGRES_USER=nexa -e POSTGRES_PASSWORD=isolated_fixture "$verify_image" >/dev/null
for i in {1..60}; do d exec "$source_pg" pg_isready -h 127.0.0.1 -U nexa && break; sleep 1; done
# Separate synthetic volume-shaped source; this case measures only restore.
d exec "$source_pg" createdb -U nexa nexa_verify_load
d exec -i "$source_pg" psql -X -U nexa -d nexa_verify_load -v ON_ERROR_STOP=1 -v rows="$rows" <<'SQL'
CREATE TABLE activity (id int PRIMARY KEY, tenant_id int NOT NULL, happened timestamptz NOT NULL, state text, evidence text NOT NULL);
INSERT INTO activity
SELECT i, 1 + i % 30, '2026-01-01 UTC'::timestamptz + make_interval(secs=>i), CASE WHEN i % 7 = 0 THEN 'PENDING' ELSE 'PAID' END,
(SELECT string_agg(md5(i::text || ':' || slot),'' ORDER BY slot) FROM generate_series(1,28) slot)
FROM generate_series(1, :rows) i;
CREATE INDEX activity_tenant_time ON activity(tenant_id,happened);
CREATE INDEX activity_state_time ON activity(state,happened);
CREATE INDEX activity_tenant_evidence ON activity(tenant_id,left(evidence,250));
SELECT pg_database_size(current_database()) AS uncompressed_source_bytes;
SQL
d exec "$source_pg" pg_dump -Fc -U nexa -d nexa_verify_load > load.pgcustom
wc -c load.pgcustom
d rm -fv "$source_pg" >/dev/null
signal=${NEXA_LAB_RESTORE_SIGNAL:-}
if [[ -n "$signal" ]]; then
  [[ "$signal" == /* && ! -e "$signal" && ! -e "$signal.prepared" ]]
  : > "$signal.prepared"
  for ((i=0;i<600;i++)); do [[ ! -s "$signal" ]] || break; sleep 1; done
  [[ -s "$signal" ]]
fi
cap=1280
{
  d run -d --name "$name" --label org.nexa.fixture=vm-memory-v113-backup --network "$net" \
    --memory "${cap}m" --memory-swap "${cap}m" --cpus .70 --shm-size 128m \
    -e POSTGRES_USER=nexa -e POSTGRES_PASSWORD=isolated_fixture "$verify_image" \
    -c shared_buffers=64MB -c work_mem=4MB -c maintenance_work_mem=64MB \
    -c max_connections=20 -c max_parallel_workers_per_gather=0 -c max_parallel_maintenance_workers=0 \
    -c autovacuum=off -c wal_level=minimal -c max_wal_senders=0
  for i in {1..60}; do d exec "$name" pg_isready -h 127.0.0.1 -U nexa && break; sleep 1; done
  [[ $(d exec "$name" cat /sys/fs/cgroup/memory.max) == 1342177280 ]]
  if [[ -n ${NEXA_MEMORY_CGROUP:-} ]]; then
    pid=$(d inspect -f '{{.State.Pid}}' "$name")
    path=$(cat "/proc/$pid/cgroup")
    [[ "$path" == "0::$NEXA_MEMORY_CGROUP/"* ]]
    printf 'Backup Verify %s\n' "$path" >> "$NEXA_MEMORY_CGROUP_LOG"
  fi
  before=$(d exec "$name" awk '$1=="oom" || $1=="oom_kill"{print $2}' /sys/fs/cgroup/memory.events)
  [[ "$before" == $'0\n0' ]]
  d exec "$name" createdb -U nexa verify_load
  start=$(date +%s)
  # The worker/client reads the archive over the isolated network, as on the installation.
  d run --rm --label org.nexa.fixture=vm-memory-v113-backup --network "$net" -v "$PWD/load.pgcustom:/tmp/load.pgcustom:ro" \
    -e PGPASSWORD=isolated_fixture -e PGOPTIONS='-c maintenance_work_mem=64MB -c max_parallel_maintenance_workers=0' "$verify_image" \
    pg_restore --jobs=1 --no-owner --no-acl --exit-on-error -h "$name" -U nexa -d verify_load /tmp/load.pgcustom &
  restore_pid=$!
  peak_working=0
  while kill -0 "$restore_pid" 2>/dev/null; do
    read -r current inactive < <(d exec "$name" sh -ec '
      current=$(cat /sys/fs/cgroup/memory.current)
      inactive=$(awk "\$1 == \"inactive_file\" {print \$2}" /sys/fs/cgroup/memory.stat)
      printf "%s %s\n" "$current" "$inactive"
    ')
    used=$((current-inactive))
    (( used <= peak_working )) || peak_working=$used
    sleep 2
  done
  wait "$restore_pid"
  printf 'peak_working_set_bytes=%s\n' "$peak_working"
  [[ "$peak_working" -gt 0 && "$peak_working" -le 1140850688 ]]
  count=$(d exec "$name" psql -XAt -U nexa -d verify_load -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM activity')
  [[ "$count" == "$rows" ]]
  [[ $(d exec "$name" awk '$1=="oom" || $1=="oom_kill"{print $2}' /sys/fs/cgroup/memory.events) == "$before" ]]
  [[ $(d inspect "$name" -f '{{.State.OOMKilled}} {{.RestartCount}}') == 'false 0' ]]
  printf 'restored_rows=%s\n' "$count"
  d exec "$name" sh -ec 'printf "peak_bytes="; cat /sys/fs/cgroup/memory.peak; printf "observed_limit_bytes="; cat /sys/fs/cgroup/memory.max; cat /sys/fs/cgroup/memory.events'
  d inspect "$name" -f 'cap_bytes={{.HostConfig.Memory}} OOMKilled={{.State.OOMKilled}} restart={{.RestartCount}}'
  printf 'cap_mib=%s elapsed_seconds=%s\n' "$cap" "$(( $(date +%s)-start ))"
}

if [[ -n "$signal" ]]; then : > "$signal.passed"; fi
