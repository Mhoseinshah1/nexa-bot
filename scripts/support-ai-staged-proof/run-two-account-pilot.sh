#!/usr/bin/env bash
# Run only inside the disposable network-disabled benchmark image.
set -euo pipefail
[ "$(cat /proc/self/cgroup)" = '0::/' ]
[ "$(cat /sys/fs/cgroup/cpu.max)" = '400000 100000' ]
[ "$(cat /sys/fs/cgroup/memory.max)" = '8589934592' ]
[ "$(cat /sys/fs/cgroup/memory.swap.max)" = 0 ]
node -e 'if (Object.keys(require("node:os").networkInterfaces()).join() !== "lo") process.exit(1)'
# Fixture resets need the disposable DB owner in both arms. The compiled API
# and worker still use the app credentials while the measured traffic runs.
node --input-type=module <<'NODE'
import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
const path = 'scripts/load/run.mjs';
const source = readFileSync(path, 'utf8');
const anchor = 'env: supportLoad ? { ...baseEnv, DATABASE_APP_URL: undefined } : baseEnv,';
assert.equal(source.split(anchor).length, 2);
writeFileSync(path, source.replace(anchor, 'env: { ...baseEnv, DATABASE_APP_URL: undefined },'));
NODE

scratch=$(mktemp -d)
export PGDATA="$scratch/postgres"
redis_pid=
cleanup() {
  if [ -n "$redis_pid" ]; then kill "$redis_pid" 2>/dev/null || true; fi
  pg_ctl -m fast -w stop >/dev/null 2>&1 || true
  rm -rf -- "$scratch"
}
trap cleanup EXIT
printf 'nexa_test\n' >"$scratch/password"
initdb --username=nexa --auth-local=trust --auth-host=scram-sha-256 \
  --pwfile="$scratch/password" >"$scratch/initdb.log"
pg_ctl -l "$scratch/postgres.log" -o "-h 127.0.0.1 -k $scratch" -w start
psql -h "$scratch" -U nexa -d postgres -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE nexa_app LOGIN PASSWORD 'nexa_test_app' NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE nexa_system NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT nexa_system TO nexa_app WITH INHERIT FALSE, SET TRUE;
CREATE DATABASE nexa_test_pilot_load;
CREATE DATABASE nexa_test_pilot_circuit;
SQL
redis-server --bind 127.0.0.1 --port 16380 --save '' --appendonly no \
  --dir "$scratch" >"$scratch/redis.log" 2>&1 &
redis_pid=$!
for _ in {1..20}; do
  if [[ $(redis-cli -h 127.0.0.1 -p 16380 ping 2>/dev/null) == PONG ]]; then break; fi
  sleep 0.25
done
[[ $(redis-cli -h 127.0.0.1 -p 16380 ping) == PONG ]]

export TEST_DATABASE_URL=postgres://nexa:nexa_test@127.0.0.1:5432/nexa_test_pilot_circuit
export TEST_DATABASE_APP_URL=postgres://nexa_app:nexa_test_app@127.0.0.1:5432/nexa_test_pilot_circuit
export REDIS_URL=redis://127.0.0.1:16380/2
export ASSISTANT_CONCURRENCY=1
# Migrate and seed the independent circuit before timing either trial.
./node_modules/.bin/vitest run --project integration tests/integration/installation-tenant-guard-rls.test.ts
for concurrency in 0 1; do
  redis-cli -h 127.0.0.1 -p 16380 -n 0 flushdb >/dev/null
  DATABASE_APP_URL=postgres://nexa_app:nexa_test_app@127.0.0.1:5432/nexa_test_pilot_load \
    REDIS_URL=redis://127.0.0.1:16380 node scripts/load/run.mjs \
    --database-url postgres://nexa:nexa_test@127.0.0.1:5432/nexa_test_pilot_load \
    --application-database-url postgres://nexa_app:nexa_test_app@127.0.0.1:5432/nexa_test_pilot_load \
    --assistant-redis-url redis://127.0.0.1:16380 \
    --assistant-concurrency "$concurrency" --tenants 2 --customers 1 \
    --assistant-equal-demand --assistant-jobs 12 --assistant-notifications 8 \
    --assistant-provider-latency-ms 1500 --assistant-notification-drain-seconds 45 \
    --duration 105 --warmup 25 --audience 0 --no-backup \
    --label "two-account-c$concurrency" --out-dir "$scratch/run-$concurrency" &
  load_pid=$!
  (
    sleep 42
    ./node_modules/.bin/vitest run --project integration \
      tests/integration/payments.test.ts \
      tests/integration/provisioning-delivery.test.ts \
      tests/integration/notification-delivery.test.ts
  ) >"$scratch/circuit-$concurrency.log" 2>&1 &
  circuit_pid=$!
  load_status=0
  circuit_status=0
  wait "$load_pid" || load_status=$?
  wait "$circuit_pid" || circuit_status=$?
  tail -15 "$scratch/circuit-$concurrency.log"
  [ "$load_status" -eq 0 ] && [ "$circuit_status" -eq 0 ]
done
node --input-type=module - "$scratch" <<'NODE'
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
const root = process.argv[2];
const read = (slots) => JSON.parse(readFileSync(`${root}/run-${slots}/results.json`, 'utf8'));
const off = read(0);
const on = read(1);
const support = on.assistantLoad;
const cohort = support.notificationCohort;
assert(off.webhook.requests > 0 && on.webhook.requests > 0);
assert.equal(off.webhook.errors, 0);
assert.equal(on.webhook.errors, 0);
assert.equal(support.concurrency, 1);
assert.equal(support.ingress.successful, 12);
assert.equal(support.perTenant.length, 2);
assert(support.perTenant.every(({ requested, finished }) => requested === 6 && finished === 6));
assert.equal(support.outbound.duplicates, 0);
assert.equal(cohort.failedAtObservation, 0);
assert.equal(cohort.pendingAtObservation, 0);
assert.equal(cohort.acceptedLagMsAtObservation.count, 8);
const result = {
  source: process.env.LOAD_SOURCE_SHA,
  commerce: [off, on].map(({ webhook }) => ({
    requests: webhook.requests, errors: webhook.errors, p95ms: webhook.latencyMs.p95,
  })),
  finished: support.perTenant.map(({ finished }) => finished),
  noticesAccepted: cohort.acceptedLagMsAtObservation.count,
  assistantPeakRssMiB: on.resources.assistant.rssMiB.max,
};
console.log('::notice title=Two-account mixed workload::' + JSON.stringify(result));
NODE
! grep -Eq '^oom_kill [1-9][0-9]*$' /sys/fs/cgroup/memory.events
