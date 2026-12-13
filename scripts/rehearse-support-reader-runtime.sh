#!/usr/bin/env bash
# Disposable PostgreSQL and Redis only. Runs the published predecessor image by
# digest and this checkout's compiled production API/migrator. No registry writes.
set -euo pipefail
cd "$(dirname "$0")/.."

released=ghcr.io/mhoseinshah1/nexa-bot@sha256:bff6065c431b169ae19c93af09f471f9cd75706e062eaca7176b9779dfbea7ba
released_commit=bb2252dccfc4e8345ca8fe66fd442e25546fff56
compiled="$PWD/apps/api/dist"
if ! git diff --quiet HEAD -- apps packages deploy Dockerfile ||
   [ -n "$(git ls-files --others --exclude-standard -- apps packages deploy Dockerfile)" ] ||
   [ ! -f "$compiled/main.js" ]; then
  printf 'Build the candidate application from a clean checkout before running this rehearsal.\n' >&2
  exit 2
fi
commit=$(git rev-parse HEAD)
work=$(mktemp -d "${TMPDIR:-/tmp}/nexa-reader-runtime.XXXXXXXX")
namespace="nexa-reader-${work##*.}"
network="$namespace"
bridge="$namespace-loopback"
postgres="$namespace-db"
redis="$namespace-redis"
old_api="$namespace-api"
api_pid=''
engine=(env -u DOCKER_HOST -u DOCKER_CONTEXT -u DOCKER_TLS -u DOCKER_TLS_VERIFY -u DOCKER_CERT_PATH docker --host unix:///var/run/docker.sock)

fail() { printf '%s\n' "$*" >&2; exit 1; }
stop_candidate() {
  if [ -n "$api_pid" ]; then
    kill "$api_pid" 2>/dev/null || true
    wait "$api_pid" 2>/dev/null || true
    api_pid=''
  fi
}
cleanup() {
  stop_candidate
  "${engine[@]}" rm -fv "$old_api" "$redis" "$postgres" >/dev/null 2>&1 || true
  "${engine[@]}" network rm "$network" "$bridge" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

[ "$("${engine[@]}" image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$released")" = "$released_commit" ] || fail 'The published predecessor digest does not identify v1.7.0.'
"${engine[@]}" network create --internal "$network" >/dev/null
"${engine[@]}" network create "$bridge" >/dev/null
[ "$("${engine[@]}" network inspect --format '{{.Internal}}' "$network")" = true ] || fail 'The rehearsal network must block external traffic.'
"${engine[@]}" run -d --pull never --name "$postgres" --network "$bridge" \
  -p 127.0.0.1::5432 -e POSTGRES_USER=nexa -e POSTGRES_PASSWORD=reader-proof-only postgres:16-alpine >/dev/null
"${engine[@]}" run -d --pull never --name "$redis" --network "$bridge" \
  -p 127.0.0.1::6379 redis:7-alpine >/dev/null
"${engine[@]}" network connect --alias postgres "$network" "$postgres"
"${engine[@]}" network connect --alias redis "$network" "$redis"
for _ in $(seq 1 60); do
  if "${engine[@]}" exec "$postgres" pg_isready -h 127.0.0.1 -U nexa -d nexa >/dev/null &&
     [ "$("${engine[@]}" exec "$redis" redis-cli ping 2>/dev/null)" = PONG ]; then break; fi
  sleep 1
done
"${engine[@]}" exec "$postgres" pg_isready -h 127.0.0.1 -U nexa -d nexa >/dev/null || fail 'Synthetic database did not start.'
[ "$("${engine[@]}" exec "$redis" redis-cli ping 2>/dev/null)" = PONG ] || fail 'Synthetic Redis did not start.'
pg_port=$("${engine[@]}" port "$postgres" 5432/tcp | cut -d: -f2)
redis_port=$("${engine[@]}" port "$redis" 6379/tcp | cut -d: -f2)

umask 077
cat > "$work/common.env" <<ENV
NODE_ENV=production
API_HOST=127.0.0.1
API_PORT=3000
DEPLOYMENT_TOPOLOGY=reverse-proxy
TRUSTED_PROXY_IPS=127.0.0.1
WEB_ADMIN_ORIGINS=https://reader-rehearsal.invalid
SECRETS_ACTIVE_KEY_ID=rehearsal
SECRETS_KEYS=rehearsal:$(openssl rand -base64 32)
TELEGRAM_WEBHOOK_ENABLED=false
TELEGRAM_API_BASE_URL=https://telegram-rehearsal.invalid
BACKUP_SCHEDULE_ENABLED=false
ENV
cat "$work/common.env" > "$work/released.env"
cat >> "$work/released.env" <<'ENV'
DATABASE_URL=postgres://nexa:reader-proof-only@postgres:5432/nexa
DATABASE_APP_URL=postgres://nexa_app:reader-app-only@postgres:5432/nexa
REDIS_URL=redis://redis:6379
ENV
api_port=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
cat "$work/common.env" > "$work/candidate.env"
cat >> "$work/candidate.env" <<ENV
DATABASE_URL=postgres://nexa:reader-proof-only@127.0.0.1:${pg_port}/nexa
DATABASE_APP_URL=postgres://nexa_app:reader-app-only@127.0.0.1:${pg_port}/nexa
REDIS_URL=redis://127.0.0.1:${redis_port}
API_PORT=${api_port}
BUILD_VERSION=0.0.0-dev
BUILD_COMMIT=${commit}
ENV

sql() { "${engine[@]}" exec -i "$postgres" psql -X -U nexa -d nexa -v ON_ERROR_STOP=1 "$@"; }
released_run() { "${engine[@]}" exec "$old_api" "$@"; }
# The candidate receives only the synthetic credentials generated for this fixture.
mapfile -t candidate_env < "$work/candidate.env"
candidate_run() { env -i "PATH=$PATH" "${candidate_env[@]}" node "$@"; }
start_released() {
  "${engine[@]}" exec -d "$old_api" sh -c 'printf "%s\n" "$$" > /tmp/reader-api.pid; exec node dist/main.js >/tmp/reader-api.log 2>&1'
  for _ in $(seq 1 45); do
    if "${engine[@]}" exec "$old_api" node -e 'fetch("http://127.0.0.1:3000/health/ready").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))'; then return; fi
    sleep 1
  done
  "${engine[@]}" exec "$old_api" tail -20 /tmp/reader-api.log >&2 || true
  fail 'The released API did not become ready.'
}
stop_released() {
  # The PID and loop variables expand inside the released container.
  # shellcheck disable=SC2016
  "${engine[@]}" exec "$old_api" sh -c '
    pid=$(cat /tmp/reader-api.pid)
    kill "$pid"
    for i in $(seq 1 30); do
      if ! kill -0 "$pid" 2>/dev/null; then exit 0; fi
      sleep 1
    done
    exit 1' || fail 'The released API did not stop.'
}
start_candidate() {
  env -i "PATH=$PATH" "${candidate_env[@]}" node "$compiled/main.js" > "$work/candidate.log" 2>&1 &
  api_pid=$!
  for _ in $(seq 1 45); do
    if ! kill -0 "$api_pid" 2>/dev/null; then break; fi
    if curl --silent --fail --max-time 2 "http://127.0.0.1:${api_port}/health/ready" >/dev/null; then return; fi
    sleep 1
  done
  tail -20 "$work/candidate.log" >&2
  fail 'The compiled candidate API did not become ready.'
}
ledger() { sql -Atc 'SELECT hash || chr(9) || created_at FROM drizzle.__drizzle_migrations ORDER BY created_at' | sha256sum | cut -d' ' -f1; }

verify_candidate_reader() {
  candidate_run --input-type=module - "$compiled" <<'NODE'
import { strict as assert } from 'node:assert';
import { pathToFileURL } from 'node:url';
const base = pathToFileURL(process.argv[2] + '/');
const { createContainer } = await import(new URL('container.js', base));
const { loadConfig } = await import(new URL('infrastructure/config/load-config.js', base));
const { withDatabaseScope } = await import(new URL('infrastructure/persistence/database-scope.js', base));
const { readPaymentDispatchProof } = await import(new URL('modules/control/support-ai/domain/payment-dispatch-proof.js', base));
const { portableKnowledgeMetadataSchema } = await import(pathToFileURL('packages/contracts/dist/index.js'));
const config = loadConfig();
const container = createContainer(config, 'api');
try {
  assert.equal(await container.database.scopeEnforcement(), 'enforcing');
  assert.equal(config.SUPPORT_AI_REVIEWED_IMAGE_EGRESS_ENABLED, false);
  const dormant = {
    'support.ai.service_dispatch_checks': false,
    'support.ai.troubleshooting_dispatch_checks': false,
    'support.ai.troubleshooting_state': 'OFF',
    'support.ai.technical_route_enabled': false,
    'support.ai.screenshot_transfer_consent': false,
    'support.knowledge.steps_import_enabled': false,
    'support.ai.handoff_quality_enabled': false,
  };
  const tenants = [
    ['01900000-0000-7000-8000-0000000c0001', 73],
    ['01900000-0000-7000-8000-0000000c0002', 84],
  ];
  for (const [tenantId, retainedValue] of tenants) {
    const scope = { tenantId, botInstanceId: null };
    await withDatabaseScope(scope, async () => {
      assert.equal(await container.settingsResolver.valueOf(scope, 'reminders.usage_first_percent'), retainedValue);
      for (const [key, value] of Object.entries(dormant)) {
        assert.equal(await container.settingsResolver.valueOf(scope, key), value, `${tenantId}:${key}`);
      }
    });
  }
  const customerId = tenants[0][0];
  const serviceId = tenants[1][0];
  const proofs = [
    {
      version: 2, kind: 'SUBSCRIPTION_SERVICE', customerId, serviceId,
      referenceDigest: null, contentHash: 'ed9ff3218f1a7c396e3407382aa0596e5e40df8811058a0cbb6a6c4ec854ca26',
    },
    { version: 1, kind: 'SUBSCRIPTION_OPTIONS', customerId },
    {
      version: 1, kind: 'TROUBLESHOOTING', customerId, serviceId, episodeId: customerId,
      revision: 1, epoch: 0, sourceMessageId: customerId, sourceVersion: 1, replyKind: 'ERROR_TEXT',
    },
  ];
  assert.deepEqual(proofs.map((proof) => readPaymentDispatchProof(proof, false).kind), ['PRESENT', 'PRESENT', 'PRESENT']);
  assert.equal(portableKnowledgeMetadataSchema.parse({ steps: [{ no: 1, text: 'Check the connection settings.' }] }).steps.length, 1);
  console.log('candidate-reader-verified rls=enforcing tenants=2 dormant-settings=7 semantic-proofs=3 portable-steps=1');
} finally {
  await container.shutdown();
}
NODE
}

"${engine[@]}" run -d --pull never --name "$old_api" --network "$network" \
  --env-file "$work/released.env" --entrypoint sleep "$released" infinity >/dev/null
released_run node dist/infrastructure/persistence/migrate.js
sql <<'SQL'
ALTER ROLE nexa_app LOGIN PASSWORD 'reader-app-only';
INSERT INTO tenants (id, kind, parent_tenant_id, slug, display_name) VALUES
 ('01900000-0000-7000-8000-0000000c0001', 'PRIMARY', NULL, 'reader-primary', 'Reader primary'),
 ('01900000-0000-7000-8000-0000000c0002', 'HOSTED', '01900000-0000-7000-8000-0000000c0001', 'reader-hosted', 'Reader hosted');
INSERT INTO setting_values (id, tenant_id, setting_key, value, version) VALUES
 (gen_random_uuid(), '01900000-0000-7000-8000-0000000c0001', 'reminders.usage_first_percent', '73', 4),
 (gen_random_uuid(), '01900000-0000-7000-8000-0000000c0002', 'reminders.usage_first_percent', '84', 5);
SQL
start_released
[ "$(released_run node dist/infrastructure/persistence/migrate.js --check)" = current ] || fail 'The predecessor schema is not current.'
printf 'released-api-ready version=v1.7.0 migrations=%s\n' "$(sql -Atc 'SELECT count(*) FROM drizzle.__drizzle_migrations')"
stop_released

candidate_run "$compiled/infrastructure/persistence/migrate.js" --preflight
candidate_run "$compiled/infrastructure/persistence/migrate.js"
[ "$(candidate_run "$compiled/infrastructure/persistence/migrate.js" --check)" = current ] || fail 'The candidate schema is not current.'
start_candidate
verify_candidate_reader
printf 'candidate-api-ready commit=%s migrations=%s\n' "$commit" "$(sql -Atc 'SELECT count(*) FROM drizzle.__drizzle_migrations')"

# Retained-schema sentinel and all installed migration hashes before the application rollback.
sql <<'SQL'
INSERT INTO setting_values (id, tenant_id, setting_key, value, version)
VALUES (gen_random_uuid(), '01900000-0000-7000-8000-0000000c0001', 'support.ai.handoff_quality_enabled', 'false', 1);
SQL
before=$(ledger)
stop_candidate
start_released
[ "$(released_run node dist/infrastructure/persistence/migrate.js --check)" = ahead ] || fail 'The predecessor must report the retained schema as ahead.'
[ "$(ledger)" = "$before" ] || fail 'The application rollback changed migration history.'
[ "$(sql -Atc "SELECT string_agg(value::text || ':' || version, ',' ORDER BY tenant_id) FROM setting_values WHERE setting_key = 'reminders.usage_first_percent'")" = '73:4,84:5' ] || fail 'The two initial tenant records did not survive.'
[ "$(sql -Atc "SELECT value::text || ':' || version FROM setting_values WHERE setting_key = 'support.ai.handoff_quality_enabled'")" = 'false:1' ] || fail 'The candidate policy record did not survive.'
printf 'released-api-ready-after-rollback retained-ledger=%s retained-tenants=2\n' "$before"

stop_released
start_candidate
verify_candidate_reader
[ "$(ledger)" = "$before" ] || fail 'The compatible reader restart changed migration history.'
printf 'candidate-api-ready-after-restart retained-ledger=%s\n' "$before"
