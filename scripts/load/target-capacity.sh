#!/usr/bin/env bash
# Intended for a disposable container with Docker's private cgroup and network namespaces.
set -euo pipefail

tenants=${1:-}
profile=${2:-skew}
case "$tenants" in 3|10|30) ;; *) echo 'Choose 3, 10 or 30 tenants' >&2; exit 64 ;; esac
case "$profile" in skew|isolation) ;; *) echo 'Choose skew or isolation' >&2; exit 64 ;; esac

cgroup=/sys/fs/cgroup
echo 'Benchmark resource preflight'
for control in cpu.max memory.max memory.swap.max cpuset.cpus.effective; do
  printf '%s: ' "$control"
  cat "$cgroup/$control"
done
if [[ $(cat /proc/self/cgroup) != '0::/' ||
      $(cat "$cgroup/cpu.max") != '400000 100000' ||
      $(cat "$cgroup/memory.max") != '8589934592' ||
      $(cat "$cgroup/memory.swap.max") != '0' ]]; then
  echo 'Expected a private cgroup v2 with a four-CPU quota, 8 GiB hard memory limit and no swap' >&2
  exit 78
fi
node -e 'const os = require("node:os"); if (os.availableParallelism() < 4 || Object.keys(os.networkInterfaces()).join() !== "lo") process.exit(1)'
[[ ${LOAD_SOURCE_SHA:-} =~ ^[0-9a-f]{40}$ ]]

scratch=$(mktemp -d)
PGDATA="$scratch/postgres"
export PGDATA
redis_pid=
# shellcheck disable=SC2329 # called by the EXIT trap
cleanup() {
  if [[ -n $redis_pid ]]; then kill "$redis_pid" 2>/dev/null || true; fi
  pg_ctl -m fast -w stop >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
umask 022

printf 'nexa_test\n' >"$scratch/password"
initdb --username=nexa --auth-local=trust --auth-host=scram-sha-256 \
  --pwfile="$scratch/password" >"$scratch/initdb.log"
pg_ctl -l "$scratch/postgres.log" -o "-h 127.0.0.1 -k $scratch" -w start
psql -h "$scratch" -U nexa -d postgres -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE nexa_app LOGIN PASSWORD 'nexa_test_app' NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE nexa_system NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT nexa_system TO nexa_app WITH INHERIT FALSE, SET TRUE;
CREATE DATABASE nexa_test_capacity;
SQL
redis-server --bind 127.0.0.1 --port 16380 --save '' --appendonly no \
  --dir "$scratch" >"$scratch/redis.log" 2>&1 &
redis_pid=$!
for _ in {1..20}; do
  if [[ $(redis-cli -h 127.0.0.1 -p 16380 ping 2>/dev/null) == PONG ]]; then break; fi
  sleep 0.25
done
[[ $(redis-cli -h 127.0.0.1 -p 16380 ping) == PONG ]]
pg_pid=$(head -n 1 "$PGDATA/postmaster.pid")
for service_pid in "$pg_pid" "$redis_pid"; do
  [[ $(cat "/proc/$service_pid/cgroup") == '0::/' ]]
done

mkdir -p "$scratch/runs"
{
  printf 'Source SHA: %s\n' "$LOAD_SOURCE_SHA"
  node --version
  postgres --version
  redis-server --version
  for control in cpu.max memory.max memory.swap.max cpuset.cpus.effective; do
    printf '%s: ' "$control"
    cat "$cgroup/$control"
  done
} | tee /reports/environment.txt

duration=180
if [[ $tenants == 30 ]]; then duration=360; fi
profiles=(skew)
if [[ $profile == isolation ]]; then profiles=(equal stalled); fi
failed=0
for demand in "${profiles[@]}"; do
  flags=()
  export LOAD_SUPPORT_STALL_CONTROL=0
  if [[ $demand != skew ]]; then flags+=(--assistant-equal-demand); fi
  if [[ $demand == equal ]]; then export LOAD_SUPPORT_STALL_CONTROL=1; fi
  if [[ $demand == stalled ]]; then flags+=(--assistant-stall); fi
  for concurrency in 1 2 4 8; do
    label="$demand-c$concurrency-t$tenants"
    # Each cell starts with an empty fixture and Redis. There is one synthetic cell at a time.
    redis-cli -h 127.0.0.1 -p 16380 flushdb >/dev/null
    if node scripts/load/run.mjs \
      --database-url postgres://nexa:nexa_test@127.0.0.1:5432/nexa_test_capacity \
      --application-database-url postgres://nexa_app:nexa_test_app@127.0.0.1:5432/nexa_test_capacity \
      --assistant-redis-url redis://127.0.0.1:16380 \
      --assistant-concurrency "$concurrency" --tenants "$tenants" --customers 2 \
      --assistant-jobs "$((tenants * 8))" --assistant-notifications "$((tenants * 4))" \
      --duration "$duration" --warmup 25 --audience 0 --no-backup \
      --label "$label" --out-dir "$scratch/runs/$label" "${flags[@]}"; then
      echo "Completed $label"
    else
      echo "Failed to measure $label" >&2
      failed=1
    fi
    {
      printf '\n%s\n' "$label"
      for control in cpu.stat memory.peak memory.events; do
        printf '%s:\n' "$control"
        cat "$cgroup/$control"
      done
    } >>/reports/environment.txt
  done
done
node scripts/load/target-capacity-report.mjs "$scratch/runs" "$tenants" "${profiles[@]}" >/reports/summary.md
sed '/^## /,$d' /reports/summary.md
if grep -Eq '^oom_kill [1-9][0-9]*$' "$cgroup/memory.events"; then
  echo 'The kernel killed at least one process under the benchmark memory limit' >&2
  failed=1
fi
exit "$failed"
