#!/usr/bin/env bash
# Run on the Nexa host. Reads one 16-minute window, writes only to stdout/stderr.
set -euo pipefail
command -v jq >/dev/null || { echo 'jq is required' >&2; exit 1; }

compose=(docker compose --env-file "${NEXA_CONFIG_DIR:-/etc/nexa}/deploy.env"
  -f "${NEXA_DEPLOY_DIR:-/opt/nexa/deploy}/compose.yml")
worker="$("${compose[@]}" ps -q worker)"
[[ -n "$worker" && "$worker" != *$'\n'* ]] || { echo 'Expected one running worker' >&2; exit 1; }
started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

worker_state() {
  docker inspect --format 'worker running={{.State.Running}} oom={{.State.OOMKilled}} restarts={{.RestartCount}} started={{.State.StartedAt}}' "$worker"
}
worker_state
docker exec "$worker" sh -ec '
  cgroup=/sys/fs/cgroup
  test -r "$cgroup/memory.events"
  for i in $(seq 1 192); do
    printf "cgroup %s\n" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf "memory.current %s\n" "$(cat "$cgroup/memory.current")"
    printf "memory.max %s\n" "$(cat "$cgroup/memory.max")"
    cat "$cgroup/memory.events"
    awk "\$1 ~ /^(anon|file|inactive_file|active_file|shmem|file_dirty|file_writeback|pgscan_direct|pgsteal_direct|workingset_refault_file)$/" "$cgroup/memory.stat"
    cat "$cgroup/memory.pressure" "$cgroup/io.stat"
    for path in /proc/[0-9]*/comm; do
      if IFS= read -r process 2>/dev/null <"$path"; then
        case "$process" in
          pg_dump|pg_restore|7z|7za|7zz|7zG) printf "backup_tool %s\n" "$process" ;;
        esac
      fi
    done
    sleep 5
  done
' &
cgroup_pid=$!
trap 'kill "$cgroup_pid" 2>/dev/null || true' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
pg_status=0
cgroup_status=0
# Expand PostgreSQL variables in its container, not in the host's shell.
# shellcheck disable=SC2016
"${compose[@]}" exec -T postgres sh -c 'exec env PGCONNECT_TIMEOUT=5 PGOPTIONS="-c statement_timeout=4000 -c default_transaction_read_only=on" psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL' | sed 's/^/postgres /' || pg_status=$?
SELECT statement_timestamp(), state, wait_event_type, wait_event, count(*),
       max(statement_timestamp() - coalesce(xact_start, query_start)) AS oldest
FROM pg_stat_activity
WHERE datname = current_database() AND backend_type = 'client backend'
  AND pid <> pg_backend_pid() AND state <> 'idle'
GROUP BY 1, 2, 3, 4
ORDER BY 2, 3, 4;
\watch i=5 c=192
SQL

wait "$cgroup_pid" || cgroup_status=$?
trap - EXIT
worker_state
docker logs --since "$started" "$worker" 2>&1 | jq -Rc '
  fromjson? |
  select(.msg as $msg | [
    "worker loops have stopped making progress", "worker resource contention",
    "worker database heartbeat probe failed", "service reminder sweep completed",
    "backup housekeeping pass finished", "backup stage completed", "customer notification latency",
    "customer notification waited longer than expected"
  ] | index($msg)) |
  {time,msg,stalled,pressure,windowMs,databaseProbeMs,eventLoopMaxMs,pool,elapsedMs,
   tenants,expiry,usage,queuedMs,totalMs,sendMs,kind,outcome,stage,trigger} |
  with_entries(select(.value != null))
'
if (( pg_status || cgroup_status )); then
  printf 'Partial sample. PostgreSQL status %s, cgroup status %s\n' "$pg_status" "$cgroup_status" >&2
  exit 1
fi
