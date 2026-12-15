#!/usr/bin/env bash
# Disposable GitHub-hosted rehearsal. All writes target a private database and registry.
set -euo pipefail

REPO="$(cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$REPO"

REGISTRY_PORT="${REGISTRY_PORT:-5000}"
REGISTRY="127.0.0.1:${REGISTRY_PORT}"
IMAGE_REPO="${REGISTRY}/nexa/nexa-bot"
HTTP_PORT="${NEXA_CI_HTTP_PORT:-18081}"

fail() {
  printf '\033[31mFAIL\033[0m  %s\n' "$1" >&2
  compose ps 2>&1 | head -20 || true
  compose logs --tail 40 api 2>&1 | tail -40 || true
  exit 1
}
pass() { printf '\033[32mok\033[0m    %s\n' "$1"; }
step() { printf '\n\033[1m==>\033[0m %s\n' "$1"; }

ROOT="$(mktemp -d)"
export NEXA_ROOT="$ROOT"
export NEXA_DEPLOY_DIR="${ROOT}/opt/nexa/deploy"
export NEXA_CONFIG_DIR="${ROOT}/etc/nexa"
export NEXA_STATE_DIR="${ROOT}/var/lib/nexa"
export NEXA_BACKUP_DIR="${ROOT}/var/backups/nexa"
export NEXA_LOCK_FILE="${ROOT}/var/lib/nexa/nexa.lock"
# Explicit, never inherited. Left unset this defaults to ${NEXA_ROOT}/usr/local/bin,
# which is the real /usr/local/bin the moment NEXA_ROOT is empty — and this
# script installs a botctl there.
export NEXA_BIN_DIR="${ROOT}/usr/local/bin"
export NEXA_LIB_DIR="${ROOT}/opt/nexa/lib"
export NEXA_IMAGE_REPO="$IMAGE_REPO"
export NEXA_LIB="${REPO}/deploy/bin/nexa-lib.sh"
# A release that will never be ready must not hold the run for three minutes.
export NEXA_READY_TIMEOUT="${NEXA_READY_TIMEOUT:-60}"
BOTCTL="${NEXA_BIN_DIR}/botctl"
export COMPOSE_PROJECT_NAME=nexa-session-zero-hosted

compose() {
  docker compose \
    --env-file "${NEXA_CONFIG_DIR}/deploy.env" \
    -f "${NEXA_DEPLOY_DIR}/compose.yml" \
    -f "${REPO}/deploy/compose.ci.yml" \
    "$@"
}

auto_delete_preflight() {
  local facts
  facts="$(compose exec -T postgres sh -c 'exec psql -X -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
BEGIN READ ONLY;
SELECT (SELECT count(*) FROM feature_flag_states WHERE flag_key = 'service_auto_delete' AND enabled),
       (SELECT count(*) FROM provisioning_operations o
         WHERE o.type = 'TERMINATE' AND o.state IN ('PLANNED', 'IN_FLIGHT', 'UNKNOWN'));
COMMIT;
SQL
)"
  grep -qx '0|0' <<<"$facts" || fail "staging automatic deletion was enabled or had open termination work"
}
cleanup() {
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  docker rm -fv nexa-session-zero-hosted-registry >/dev/null 2>&1 || true
  rm -rf "$ROOT"
}
trap cleanup EXIT

index_is_valid() {
  [ "$(compose exec -T postgres psql -X -At -U nexa -d nexa \
    -c "SELECT indisvalid FROM pg_index WHERE indexrelid = 'services_tenant_expiry_page_idx'::regclass")" = t ] ||
    fail 'the online service expiry index is absent or invalid'
  pass 'online service expiry index exists and is valid'
}

# ---------------------------------------------------------------------------
step "a local registry, so digests are real"
# ---------------------------------------------------------------------------
# Without a registry there is no digest to resolve, and `botctl update` would
# be tested against something other than what it does in production.
docker rm -f nexa-session-zero-hosted-registry >/dev/null 2>&1 || true
docker run -d --name nexa-session-zero-hosted-registry -p "127.0.0.1:${REGISTRY_PORT}:5000" \
  registry:2 >/dev/null || fail "the local registry did not start"
for _ in $(seq 1 30); do
  curl -fsS "http://${REGISTRY}/v2/" >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS "http://${REGISTRY}/v2/" >/dev/null || fail "the local registry never answered"
pass "a local registry is running"

# ---------------------------------------------------------------------------
candidate=779ca905fe9dbcacb5360e152d330563eb2f64c4
baseline_commit=edebc652d918e871d52ff75f025513d3a040c8e6
baseline=ghcr.io/mhoseinshah1/nexa-bot@sha256:856816fa1a2ff1b82683864cfe6a5f98693615f6b37039d7376e80953d0dc3ea
version=v1.8.4
hotfix=ghcr.io/mhoseinshah1/nexa-bot@sha256:b78d7ecca07655c1ee0fac58fb6d98c9f48452009517748229931873488d876a
[ "$(uname -m)" = aarch64 ] || fail 'this rehearsal requires native ARM64'
git fetch --no-tags --depth=1 origin "$candidate" "$baseline_commit"
git diff --exit-code "$baseline_commit" "$candidate" -- deploy || fail 'baseline deploy files differ'
git diff --exit-code "$baseline_commit" HEAD -- deploy || fail 'staging host assets differ from baseline'
step 'mirror the exact official v1.8.2 and v1.8.4 ARM64 image digests'
for pinned in "$baseline" "$hotfix"; do
  docker pull --platform linux/arm64 "$pinned"
  [ "$(docker image inspect "$pinned" --format '{{.Architecture}}')" = arm64 ]
done
[ "$(docker image inspect "$baseline" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$baseline_commit" ]
[ "$(docker image inspect "$hotfix" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$candidate" ]
docker tag "$baseline" "$IMAGE_REPO:v1.8.2"
docker tag "$hotfix" "$IMAGE_REPO:$version"
docker push --quiet "$IMAGE_REPO:v1.8.2"
docker push --quiet "$IMAGE_REPO:$version"

step "install at v1.8.2"
# ---------------------------------------------------------------------------
install -d -m 0700 "$NEXA_CONFIG_DIR"
install -d -m 0755 "$NEXA_DEPLOY_DIR" "${NEXA_DEPLOY_DIR}/caddy" "$NEXA_LIB_DIR" "$NEXA_BIN_DIR"
install -d -m 0750 "$NEXA_STATE_DIR" "${NEXA_STATE_DIR}/releases"
install -d -m 0700 "$NEXA_BACKUP_DIR"
install -m 0644 deploy/compose.yml "${NEXA_DEPLOY_DIR}/compose.yml"
install -m 0644 deploy/caddy/Caddyfile deploy/caddy/Caddyfile.ci "${NEXA_DEPLOY_DIR}/caddy/"
# v1.8.2's OWN routes, which are not the repository's. An installation runs one
# release's tooling, and this one is installed at v1.8.2 — so the edge
# configuration on the host has to be v1.8.2's, or the update below would start
# from an inconsistency rather than from a working installation.
install -m 0644 deploy/caddy/routes.caddy "${NEXA_DEPLOY_DIR}/caddy/routes.caddy"
# The rest of the host-asset set, exactly as `install.sh` lays it down. Without
# it there is nothing for the update to capture under v1.8.2, and nothing for
# the rollback to put back.
install -m 0644 deploy/nexa.env.template "${NEXA_DEPLOY_DIR}/nexa.env.template"
install -m 0644 deploy/bin/nexa-lib.sh "${NEXA_LIB_DIR}/nexa-lib.sh"
install -m 0755 deploy/bin/botctl "${NEXA_BIN_DIR}/botctl"

PG_PASSWORD="$(head -c 24 /dev/urandom | base64 -w0 | tr -d '=+/' | cut -c1-32)"
REDIS_PASSWORD="$(head -c 24 /dev/urandom | base64 -w0 | tr -d '=+/' | cut -c1-32)"
umask 077
printf 'POSTGRES_USER=nexa\nPOSTGRES_DB=nexa\nPOSTGRES_PASSWORD=%s\n' "$PG_PASSWORD" \
  >"${NEXA_CONFIG_DIR}/postgres.env"
printf 'REDIS_PASSWORD=%s\n' "$REDIS_PASSWORD" >"${NEXA_CONFIG_DIR}/redis.env"
python3 -c '
import sys
text = open(sys.argv[1], "r", encoding="utf-8").read()
for pair in sys.argv[3:]:
    token, value = pair.split("=", 1)
    text = text.replace(token, value)
open(sys.argv[2], "w", encoding="utf-8").write(text)
' deploy/nexa.env.template "${NEXA_CONFIG_DIR}/nexa.env" \
  "__POSTGRES_PASSWORD__=${PG_PASSWORD}" \
  "__REDIS_PASSWORD__=${REDIS_PASSWORD}" \
  "__SECRETS_KEK__=$(head -c 32 /dev/urandom | base64 -w0)" \
  "__SECRETS_ACTIVE_KEY_ID__=smoke-1" \
  "__DOMAIN__=localhost" \
  "__EDGE_SUBNET__=172.29.0.0/24" \
  "__TELEGRAM_WEBHOOK_SECRET__=smoke-webhook-secret-not-a-real-one"
sed -i 's|^WEB_ADMIN_ORIGINS=.*|WEB_ADMIN_ORIGINS=https://localhost|' "${NEXA_CONFIG_DIR}/nexa.env"
# An nexa.env that predates the policy: no data-subnet key of any kind.
sed -i '/^PANEL_HTTP_DENIED_SUBNETS=/d; /^NEXA_DATA_SUBNET=/d' "${NEXA_CONFIG_DIR}/nexa.env"

DIGEST_A="$(docker buildx imagetools inspect "${IMAGE_REPO}:v1.8.2" --format '{{printf "%s" .Manifest.Digest}}')"
{
  printf 'NEXA_IMAGE=%s@%s\n' "$IMAGE_REPO" "$DIGEST_A"
  printf 'NEXA_DOMAIN=localhost\n'
  printf 'NEXA_COMPATIBILITY_DOMAINS=old.example.test earlier.example.test\n'
  printf 'NEXA_ACME_EMAIL=ci@localhost\n'
  printf 'NEXA_CONFIG_DIR=%s\n' "$NEXA_CONFIG_DIR"
  printf 'NEXA_DEPLOY_DIR=%s\n' "$NEXA_DEPLOY_DIR"
  printf 'NEXA_EDGE_SUBNET=172.29.0.0/24\n'
  # NOT the default. The installation's data network must be refused by the
  # panel HTTP policy because deploy.env names it — the real staging host had
  # no PANEL_HTTP_DENIED_SUBNETS in its upgraded nexa.env and was protected
  # only because its subnet happened to equal the application's default.
  printf 'NEXA_DATA_SUBNET=172.31.44.0/24\n'
  printf 'NEXA_CI_HTTP_PORT=%s\n' "$HTTP_PORT"
  # The edge generation, as `install.sh` records it. Computed by the library
  # itself rather than restated here, so the value this installation starts
  # from is the one botctl will compare against.
  printf 'NEXA_EDGE_CONFIG=%s\n' "$(
    NEXA_DEPLOY_DIR="$NEXA_DEPLOY_DIR" bash -c ". \"${NEXA_LIB}\"; nexa_edge_config_fingerprint"
  )"
} >"${NEXA_CONFIG_DIR}/deploy.env"
umask 022

compose up -d postgres redis >/dev/null || fail "the data services did not start"
waited=0
# `awk '$2 == "healthy"'`, not `grep -c healthy`: "healthy" is a SUBSTRING of
# "unhealthy", so the count reached two the moment BOTH services were reporting
# unhealthy — and this loop then exited and migrated against them.
until [ "$(compose ps --format '{{.Service}} {{.Health}}' 2>/dev/null |
  awk '$2 == "healthy" { n += 1 } END { print n + 0 }')" -ge 2 ]; do
  [ "$waited" -lt 120 ] || fail "the data services never became healthy"
  sleep 3
  waited=$((waited + 3))
done
compose run --rm --no-deps --entrypoint node api \
  dist/infrastructure/persistence/migrate.js >/dev/null || fail "the initial migration failed"
compose run --rm --no-deps --entrypoint node api \
  dist/provision-installation.cli.js --slug smoke --display-name Smoke >/dev/null ||
  fail "provisioning failed"
compose up -d --remove-orphans >/dev/null || fail "the stack did not start"

python3 -c '
import json, sys
json.dump({"version": "v1.8.2", "commit": sys.argv[2], "digest": sys.argv[3],
           "image": sys.argv[4] + "@" + sys.argv[3], "recordedAt": "smoke"},
          open(sys.argv[1], "w"))
' "${NEXA_STATE_DIR}/releases/v1.8.2.json" "$baseline_commit" "$DIGEST_A" "$IMAGE_REPO"
printf 'v1.8.2\n' >"${NEXA_STATE_DIR}/current"

# A bounded WAIT, not a single probe.
#
# `botctl status` uses a deliberately quick five-second readiness check — a
# status command that hangs is one nobody runs while something is wrong — and
# the stack has only just been started here. The three application containers
# come healthy at their own pace: the api answers `/health/ready` at once, and
# the worker and the monitor are judged on a heartbeat file their container
# checks read on a ten-second interval. Asserting readiness on the first probe
# was asserting that every check had already fired.
waited=0
until "$BOTCTL" status >/dev/null 2>&1; do
  [ "$waited" -lt 180 ] || {
    "$BOTCTL" status || true
    compose ps || true
    fail "the installation never became ready at v1.8.2"
  }
  sleep 3
  waited=$((waited + 3))
done
pass "installed and ready at v1.8.2"
auto_delete_preflight

probe() {
  "$BOTCTL" status
  compose exec -T caddy wget -q -O - http://127.0.0.1:8080/health/live | grep '"status":"ok"' >/dev/null
  compose exec -T caddy wget -q -O /dev/null http://127.0.0.1:8080/
  auto_delete_preflight
}
probe
compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U nexa -d nexa \
  -c "CREATE TABLE session_zero_rehearsal_marker (note text); INSERT INTO session_zero_rehearsal_marker VALUES ('baseline');"
step 'upgrade the existing installation'
"$BOTCTL" update "$version"
[ "$(cat "$NEXA_STATE_DIR/current")" = "$version" ]
[ "$(cat "$NEXA_STATE_DIR/previous")" = v1.8.2 ]
"$BOTCTL" version | grep -F "$candidate"
find "$NEXA_BACKUP_DIR" -type f -name '*.sql.gz' -print | grep -F "$version"
probe
index_is_valid
compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U nexa -d nexa \
  -c "INSERT INTO session_zero_rehearsal_marker VALUES ('candidate');"
step 'rollback without restoring the database'
"$BOTCTL" rollback
[ "$(cat "$NEXA_STATE_DIR/current")" = v1.8.2 ]
[ "$(cat "$NEXA_STATE_DIR/previous")" = "$version" ]
"$BOTCTL" version | grep -F "$baseline_commit"
probe
index_is_valid
[ "$(compose exec -T postgres psql -X -At -U nexa -d nexa \
  -c 'SELECT string_agg(note, chr(44) ORDER BY note) FROM session_zero_rehearsal_marker')" = baseline,candidate ]
pass 'official v1.8.2 upgrade and rollback completed; current database and healthy services preserved'
