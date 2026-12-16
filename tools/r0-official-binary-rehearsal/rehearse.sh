#!/usr/bin/env bash
# Execute both exact images via the actual installed updater, with disposable synthetic state.
set -euo pipefail

baseline="${NEXA_REHEARSAL_BASELINE:?}"
image_repo="${NEXA_REHEARSAL_IMAGE_REPO:?}"
base=v1.9.0
target=v1.10.0-r0-rehearsal
base_commit=153fee2cff413d24061b61cbd94b96af79ea3964
base_digest=sha256:69e17aa1889fff4d1ee91c0554c6eb0ddc7000066a1d3e292ad4f318e2290347
base_image="$image_repo@$base_digest"
candidate_sha="${NEXA_REHEARSAL_CANDIDATE_SHA:?}"
candidate_digest="${NEXA_REHEARSAL_CANDIDATE_DIGEST:?}"
[[ "$image_repo" =~ ^127\.0\.0\.1:[0-9]+/ ]]
[[ "$candidate_sha" =~ ^[0-9a-f]{40}$ && "$candidate_digest" =~ ^sha256:[0-9a-f]{64}$ ]]
docker_bin=$(command -v docker)

scratch=$(mktemp -d "$PWD/upgrade.XXXXXX")
printf 'Isolated rehearsal logs %s\n' "$scratch"
NEXA_ROOT=$(mktemp -d "${RUNNER_TEMP:-/tmp}/nexa-r0.XXXXXX")
export NEXA_ROOT
export NEXA_DEPLOY_DIR="$NEXA_ROOT/opt/nexa/deploy"
export NEXA_CONFIG_DIR="$NEXA_ROOT/etc/nexa"
export NEXA_STATE_DIR="$NEXA_ROOT/var/lib/nexa"
export NEXA_BACKUP_DIR="$NEXA_ROOT/var/backups/nexa"
export NEXA_BIN_DIR="$NEXA_ROOT/usr/local/bin"
export NEXA_LIB_DIR="$NEXA_ROOT/opt/nexa/lib"
export NEXA_LIB="$NEXA_LIB_DIR/nexa-lib.sh"
export NEXA_IMAGE_REPO="$image_repo"
export NEXA_READY_TIMEOUT=100
# A rootless VFS daemon copies image layers when creating containers.
export COMPOSE_PARALLEL_LIMIT=3
# Do not inject host proxy configuration into containers on isolated networks.
export DOCKER_CONFIG="$NEXA_ROOT/docker-client"
export COMPOSE_PROJECT_NAME="r0-rehearsal-$(basename "$NEXA_ROOT" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9')"
export NEXA_REHEARSAL_OVERLAY="$NEXA_ROOT/no-public-network.yml"
export NEXA_REHEARSAL_DOCKER="$docker_bin"
export NEXA_REHEARSAL_PREFIX="$NEXA_ROOT"
export PATH="$NEXA_ROOT/shims:$PATH"

compose() { docker compose --env-file "$NEXA_CONFIG_DIR/deploy.env" -f "$NEXA_DEPLOY_DIR/compose.yml" "$@"; }
cleanup() {
  result=$?
  trap - EXIT
  if [[ -f "$NEXA_CONFIG_DIR/deploy.env" ]]; then
    compose ps > "$scratch/compose-final.txt" 2>&1 || true
    if (( result != 0 )); then
      compose logs --tail 20 api caddy worker monitor > "$scratch/failed-services.log" 2>&1 || true
    fi
    if ! compose down --volumes --remove-orphans > "$scratch/cleanup.log" 2>&1; then
      printf 'Isolated cleanup incomplete for %s at %s\n' "$COMPOSE_PROJECT_NAME" "$NEXA_ROOT" >&2
      exit 1
    fi
  fi
  rm -rf -- "$NEXA_ROOT"
  exit "$result"
}
trap cleanup EXIT

mkdir -p "$NEXA_ROOT/shims" "$NEXA_ROOT/unpacked" "$DOCKER_CONFIG"
chmod 0711 "$NEXA_ROOT" # Allow the rootless daemon to traverse to public edge configuration.
cat > "$NEXA_ROOT/shims/docker" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == compose ]]; then
  shift
  [[ "$1" == --env-file && "$2" == "$NEXA_REHEARSAL_PREFIX/"* && "$3" == -f && "$4" == "$NEXA_REHEARSAL_PREFIX/"* ]]
  exec "$NEXA_REHEARSAL_DOCKER" compose --env-file "$2" -f "$4" -f "$NEXA_REHEARSAL_OVERLAY" "${@:5}"
fi
exec "$NEXA_REHEARSAL_DOCKER" "$@"
SHIM
chmod 0700 "$NEXA_ROOT/shims/docker"
cat > "$NEXA_REHEARSAL_OVERLAY" <<'YAML'
services:
  caddy:
    ports: !override []
networks:
  edge:
    internal: true
YAML

tar -xzf "$baseline/nexa-deploy-$base.tar.gz" -C "$NEXA_ROOT/unpacked"
bundled="$NEXA_ROOT/unpacked/deploy"
install -d -m 0700 "$NEXA_CONFIG_DIR" "$NEXA_BACKUP_DIR"
install -d -m 0755 "$NEXA_DEPLOY_DIR/caddy" "$NEXA_LIB_DIR" "$NEXA_BIN_DIR"
install -d -m 0750 "$NEXA_STATE_DIR/releases"
install -m 0644 "$bundled/compose.yml" "$bundled/nexa.env.template" "$NEXA_DEPLOY_DIR/"
install -m 0644 "$bundled/caddy/Caddyfile" "$bundled/caddy/routes.caddy" "$NEXA_DEPLOY_DIR/caddy/"
install -m 0644 "$bundled/bin/nexa-lib.sh" "$NEXA_LIB_DIR/nexa-lib.sh"
install -m 0755 "$bundled/bin/botctl" "$NEXA_BIN_DIR/botctl"

pg_password=$(openssl rand -hex 18)
redis_password=$(openssl rand -hex 18)
kek=$(openssl rand -base64 32)
webhook_secret=$(openssl rand -hex 24)
umask 077
printf 'POSTGRES_USER=nexa\nPOSTGRES_DB=nexa\nPOSTGRES_PASSWORD=%s\n' "$pg_password" > "$NEXA_CONFIG_DIR/postgres.env"
printf 'REDIS_PASSWORD=%s\n' "$redis_password" > "$NEXA_CONFIG_DIR/redis.env"
sed -e "s|__POSTGRES_PASSWORD__|$pg_password|g" \
    -e "s|__REDIS_PASSWORD__|$redis_password|g" \
    -e "s|__SECRETS_KEK__|$kek|g" \
    -e 's|__SECRETS_ACTIVE_KEY_ID__|isolated-rehearsal|g' \
    -e 's|__DOMAIN__|localhost|g' \
    -e 's|__EDGE_SUBNET__|172.22.237.0/24|g' \
    -e "s|__TELEGRAM_WEBHOOK_SECRET__|$webhook_secret|g" \
    "$bundled/nexa.env.template" > "$NEXA_CONFIG_DIR/nexa.env"
unset pg_password redis_password kek webhook_secret
edge_config=$(bash -c '. "$NEXA_LIB_DIR/nexa-lib.sh"; nexa_edge_config_fingerprint')
{
  printf 'NEXA_IMAGE=%s\nNEXA_DOMAIN=localhost\nNEXA_ACME_EMAIL=ci@localhost\n' "$base_image"
  printf 'NEXA_CONFIG_DIR=%s\nNEXA_DEPLOY_DIR=%s\n' "$NEXA_CONFIG_DIR" "$NEXA_DEPLOY_DIR"
  printf 'NEXA_EDGE_SUBNET=172.22.237.0/24\nNEXA_DATA_SUBNET=172.22.238.0/24\n'
  printf 'NEXA_EDGE_CONFIG=%s\n' "$edge_config"
} > "$NEXA_CONFIG_DIR/deploy.env"
jq -n --arg version "$base" --arg commit "$base_commit" --arg digest "$base_digest" --arg image "$base_image" \
  '{version:$version,commit:$commit,digest:$digest,image:$image,recordedAt:"isolated official rehearsal"}' > "$NEXA_STATE_DIR/releases/$base.json"
printf '%s\n' "$base" > "$NEXA_STATE_DIR/current"

# Fail before starting any services unless the disposable overlay has removed all ports
# and made both networks internal. No host files or accounts are read by this installation.
compose config --format json | jq -e '(.name|startswith("r0-rehearsal-")) and (.networks.edge.internal==true) and (.networks.data.internal==true) and ([.services[]|.ports[]?]|length==0)' >/dev/null
timeout 240 docker pull --quiet "$base_image" > "$scratch/baseline-pull.log"
test "$(docker image inspect "$base_image" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$base_commit"
compose up -d --wait --wait-timeout 120 postgres redis > "$scratch/data-ready.log" 2>&1
compose run --rm --no-deps --entrypoint node api dist/infrastructure/persistence/migrate.js > "$scratch/initial-migrate.log" 2>&1
compose run --rm --no-deps --entrypoint node api dist/provision-installation.cli.js --slug rehearsal --display-name Rehearsal > "$scratch/provision.log" 2>&1
compose up -d > "$scratch/start.log" 2>&1

wait_ready() {
  for attempt in {1..40}; do
    if "$NEXA_BIN_DIR/botctl" status > "$scratch/status-$1.log" 2>&1; then return; fi
    sleep 3
  done
  return 1
}
journal() {
  compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -At -U nexa -d nexa \
    -c "SELECT count(*), md5(string_agg(hash, ',' ORDER BY id)) FROM drizzle.__drizzle_migrations;"
}
record_version() {
  "$NEXA_BIN_DIR/botctl" version > "$scratch/version-$1.log"
  grep -F "$1" "$scratch/version-$1.log"
  grep -F "$2" "$scratch/version-$1.log"
}
wait_ready "$base"
record_version "$base" "$base_digest"
journal > "$scratch/journal-before.txt"
grep -q '^414|' "$scratch/journal-before.txt"
docker pull --quiet "$image_repo@$candidate_digest" > "$scratch/target-pull.log"
test "$(docker image inspect "$image_repo@$candidate_digest" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$candidate_sha"

# Both Compose networks are internal and publish no application ports.
compose stop -t 45 api worker monitor assistant provisioner recovery caddy
test -z "$(compose ps --services --status running | grep -Ex 'api|worker|monitor|assistant|provisioner|recovery|caddy' || true)"
# Name an actual pending Recovery file in the same volume the target's CLI mounts.
fixture_command='printf "%s\n" "synthetic Pending Recovery journal" > /var/lib/nexa/recovery/cutover-rehearsal.json'
compose run --rm --no-deps --entrypoint sh api -c "$fixture_command"
baseline_assets=$(sha256sum "$NEXA_BIN_DIR/botctl" "$NEXA_LIB" "$NEXA_DEPLOY_DIR/compose.yml")
assert_guard_refusal() {
  local error_name="$1" evidence_name="$2" status=0
  timeout 240 "$NEXA_BIN_DIR/botctl" update "$target" --allow-foreground > "$scratch/update-refused-$evidence_name.log" 2>&1 || status=$?
  test "$status" -ne 0
  grep -F "$error_name" "$scratch/update-refused-$evidence_name.log"
  test "$(cat "$NEXA_STATE_DIR/current")" = "$base"
  test "$(sha256sum "$NEXA_BIN_DIR/botctl" "$NEXA_LIB" "$NEXA_DEPLOY_DIR/compose.yml")" = "$baseline_assets"
  journal > "$scratch/journal-after-refusal-$evidence_name.txt"
  cmp "$scratch/journal-before.txt" "$scratch/journal-after-refusal-$evidence_name.txt"
}

assert_guard_refusal PENDING_CUTOVER_JOURNAL journal
compose run --rm --no-deps --entrypoint sh api -c 'rm -- /var/lib/nexa/recovery/cutover-rehearsal.json'

# No Recovery worker runs during the drill. This synthetic request exists only
# to verify the independent database-state gate in the exact updater process.
recovery_id=$(cat /proc/sys/kernel/random/uuid)
compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -At -U nexa -d nexa -c "
 INSERT INTO recovery_requests(id,tenant_id,source,state,stage,created_at,updated_at)
 SELECT '$recovery_id', id, 'UPLOAD', 'RESTORE_REQUESTED', 'CUTOVER', now(), now()
 FROM tenants WHERE kind='PRIMARY';" > "$scratch/fixture-recovery.txt"
grep -Fx 'INSERT 0 1' "$scratch/fixture-recovery.txt"
assert_guard_refusal ACTIVE_RECOVERY_OR_IMPORT active-recovery
compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -At -U nexa -d nexa \
  -c "DELETE FROM recovery_requests WHERE id='$recovery_id';" >/dev/null

timeout 660 "$NEXA_BIN_DIR/botctl" update "$target" --allow-foreground > "$scratch/update.log" 2>&1
wait_ready "$target"
record_version "$target" "$candidate_digest"
jq -e --arg sha "$candidate_sha" --arg digest "$candidate_digest" '.commit==$sha and .digest==$digest' \
  "$NEXA_STATE_DIR/releases/$target.json" > "$scratch/candidate-manifest-verified.txt"
test "$(cat "$NEXA_STATE_DIR/previous")" = "$base"
journal > "$scratch/journal-after-update.txt"
grep -q '^415|' "$scratch/journal-after-update.txt"
journal_hash=$(compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -At -U nexa -d nexa \
  -c 'SELECT hash FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1;')
test "$journal_hash" = "${NEXA_REHEARSAL_MIGRATION_HASH:?}"
printf '%s\n' "$journal_hash" > "$scratch/0414-hash.txt"
compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -At -U nexa -d nexa -c "
 SELECT count(*) FROM pg_constraint WHERE connamespace='public'::regnamespace
   AND convalidated AND conname IN ('orders_business_domain_check','orders_business_domain_purpose_check','payments_business_domain_check','payments_digital_order_required_check','payments_order_business_domain_fk');
 SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relnamespace='public'::regnamespace
   AND i.indisvalid AND i.indisready AND c.relname IN ('orders_tenant_domain_cursor_idx','payments_tenant_domain_cursor_idx','orders_tenant_vpn_paid_settled_idx','payments_tenant_vpn_resolved_source_idx');" > "$scratch/online-work.txt"
test "$(cat "$scratch/online-work.txt")" = $'5\n4'
mapfile -t backups < <(find "$NEXA_BACKUP_DIR" -type f -name '*.sql.gz')
test "${#backups[@]}" -ge 1
gzip -t "${backups[@]}"
(cd "$NEXA_BACKUP_DIR" && sha256sum ./*.sql.gz) > "$scratch/backup-sha256.txt"

timeout 500 "$NEXA_BIN_DIR/botctl" rollback --allow-foreground > "$scratch/rollback.log" 2>&1
wait_ready "$base"
record_version "$base" "$base_digest"
journal > "$scratch/journal-after-rollback.txt"
cmp "$scratch/journal-after-update.txt" "$scratch/journal-after-rollback.txt"
compose run --rm --no-deps --entrypoint node api dist/infrastructure/persistence/migrate.js --check > "$scratch/baseline-on-r0-schema.txt" 2>&1
grep -Fx 'ahead' "$scratch/baseline-on-r0-schema.txt"
printf '%s -> %s -> %s passed with official baseline, release-grade candidate and stable 415-entry journal\n' "$base" "$target" "$base"
