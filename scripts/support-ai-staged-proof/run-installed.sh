#!/usr/bin/env bash
set -euo pipefail

proof_dir=$(cd "$(dirname "$0")" && pwd)

published=ghcr.io/mhoseinshah1/nexa-bot@sha256:bff6065c431b169ae19c93af09f471f9cd75706e062eaca7176b9779dfbea7ba
base_version=v1.7.0
reader_version=v1.7.1-rehearsal
writer_version=v1.7.2-rehearsal
source_base=bb2252dccfc4e8345ca8fe66fd442e25546fff56
source_reader=e34fc8ffea440687cece0db0c4e49ae4fb9af968
source_writer=${NEXA_REHEARSAL_WRITER_SHA:?pass the exact writer commit}
registry_port=${NEXA_REHEARSAL_REGISTRY_PORT:-19081}
export DOCKER_HOST=unix:///var/run/docker.sock
export COMPOSE_PARALLEL_LIMIT=1
unset DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH
export NEXA_IMAGE_REPO="127.0.0.1:${registry_port}/nexa/rehearsal"
export NEXA_ROOT
NEXA_ROOT=$(mktemp -d "$proof_dir/stage.XXXXXXXX")
export COMPOSE_PROJECT_NAME="nexarehearsal${NEXA_ROOT##*.}"
COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME,,}
registry_container="${COMPOSE_PROJECT_NAME}-registry"
registry_image="registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373"
export NEXA_DEPLOY_DIR="${NEXA_ROOT}/opt/nexa/deploy" NEXA_LIB_DIR="${NEXA_ROOT}/opt/nexa/lib"
export NEXA_CONFIG_DIR="${NEXA_ROOT}/etc/nexa" NEXA_STATE_DIR="${NEXA_ROOT}/var/lib/nexa"
export NEXA_BACKUP_DIR="${NEXA_ROOT}/var/backups/nexa" NEXA_BIN_DIR="${NEXA_ROOT}/usr/local/bin"
export NEXA_LOCK_FILE="${NEXA_STATE_DIR}/nexa.lock" NEXA_READY_TIMEOUT=100
botctl="${NEXA_BIN_DIR}/botctl"
REHEARSAL_DOCKER_BIN=$(type -P docker)
export REHEARSAL_DOCKER_BIN
export REHEARSAL_COMPOSE_OVERRIDE="${NEXA_ROOT}/compose.private.yml"
export REHEARSAL_COMPOSE_FILE="${NEXA_DEPLOY_DIR}/compose.yml"
mkdir -p "${NEXA_ROOT}/shim"
cat > "$REHEARSAL_COMPOSE_OVERRIDE" <<'YAML'
services:
  caddy:
    ports: !reset []
YAML
cat > "${NEXA_ROOT}/shim/docker" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
if [ "${1:-}" = compose ]; then
  args=()
  previous=''
  for arg in "$@"; do
    args+=("$arg")
    if [ "$previous" = -f ] && [ "$arg" = "$REHEARSAL_COMPOSE_FILE" ]; then
      args+=(-f "$REHEARSAL_COMPOSE_OVERRIDE")
    fi
    previous=$arg
  done
  exec "$REHEARSAL_DOCKER_BIN" "${args[@]}"
fi
exec "$REHEARSAL_DOCKER_BIN" "$@"
SHIM
chmod 0700 "${NEXA_ROOT}/shim/docker"
export PATH="${NEXA_ROOT}/shim:$PATH"
compose() { docker compose --env-file "${NEXA_CONFIG_DIR}/deploy.env" -f "${NEXA_DEPLOY_DIR}/compose.yml" "$@"; }
cleanup() {
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  if [ -f "${NEXA_CONFIG_DIR}/deploy.env" ]; then
    mapfile -t remaining < <(docker ps -aq --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME}")
    if [ "${#remaining[@]}" -gt 0 ]; then docker rm -fv "${remaining[@]}" >/dev/null 2>&1 || true; fi
  fi
  docker rm -fv "$registry_container" >/dev/null 2>&1 || true
  rm -rf -- "$NEXA_ROOT"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
check_image() { [ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$1")" = "$2" ]; }
check_image "$published" "$source_base"
check_image nexa-pr596-local:reader "$source_reader"
check_image nexa-pr596-local:writer "$source_writer"
docker run -d --name "$registry_container" -p "127.0.0.1:${registry_port}:5000" "$registry_image" >/dev/null
for _ in $(seq 1 25); do
  if curl -fsS "http://127.0.0.1:${registry_port}/v2/" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "http://127.0.0.1:${registry_port}/v2/" >/dev/null
publish_fixture() {
  docker tag "$1" "${NEXA_IMAGE_REPO}:$2"
  docker push --quiet "${NEXA_IMAGE_REPO}:$2" >/dev/null
  docker buildx imagetools inspect "${NEXA_IMAGE_REPO}:$2" --format '{{printf "%s" .Manifest.Digest}}'
}
base_digest=$(publish_fixture "$published" "$base_version")
reader_digest=$(publish_fixture nexa-pr596-local:reader "$reader_version")
writer_digest=$(publish_fixture nexa-pr596-local:writer "$writer_version")
[ "$base_digest" != "$reader_digest" ] && [ "$reader_digest" != "$writer_digest" ]
printf 'local-registry-manifests base=%s reader=%s writer=%s\n' "$base_digest" "$reader_digest" "$writer_digest"

install -d -m 0700 "$NEXA_CONFIG_DIR" "$NEXA_BACKUP_DIR" "$NEXA_DEPLOY_DIR" "$NEXA_LIB_DIR" "$NEXA_BIN_DIR" "${NEXA_STATE_DIR}/releases"
docker run --rm --network none --entrypoint tar "$published" -C /app/deploy -cf - compose.yml nexa.env.template caddy bin |
  tar -C "$NEXA_DEPLOY_DIR" -xf -
install -m 0755 "${NEXA_DEPLOY_DIR}/bin/botctl" "$botctl"
install -m 0644 "${NEXA_DEPLOY_DIR}/bin/nexa-lib.sh" "${NEXA_LIB_DIR}/nexa-lib.sh"
export NEXA_LIB="${NEXA_LIB_DIR}/nexa-lib.sh"
pg_password=$(openssl rand -hex 16)
redis_password=$(openssl rand -hex 16)
umask 077
printf 'POSTGRES_USER=nexa\nPOSTGRES_DB=nexa\nPOSTGRES_PASSWORD=%s\n' "$pg_password" > "${NEXA_CONFIG_DIR}/postgres.env"
printf 'REDIS_PASSWORD=%s\n' "$redis_password" > "${NEXA_CONFIG_DIR}/redis.env"
python3 - "${NEXA_DEPLOY_DIR}/nexa.env.template" "${NEXA_CONFIG_DIR}/nexa.env" "$pg_password" "$redis_password" "$(openssl rand -base64 32)" <<'PY'
import sys
from pathlib import Path
source, target, pg, redis, kek = sys.argv[1:]
text = Path(source).read_text()
keys = {'POSTGRES_PASSWORD': pg, 'REDIS_PASSWORD': redis, 'SECRETS_KEK': kek,
        'SECRETS_ACTIVE_KEY_ID': 'reader-proof', 'DOMAIN': 'localhost',
        'EDGE_SUBNET': '172.29.165.0/24', 'TELEGRAM_WEBHOOK_SECRET': 'reader-proof-only-no-telegram'}
for k,v in keys.items():
    text = text.replace(f'__{k}__', v)
text = '\n'.join(l for l in text.splitlines() if not l.startswith(('NEXA_DISABLED_ROLES=', 'TELEGRAM_WEBHOOK_ENABLED=', 'BACKUP_SCHEDULE_ENABLED=', 'SUPPORT_AI_REVIEWED_IMAGE_EGRESS_ENABLED=')))
Path(target).write_text(text + '\nNEXA_DISABLED_ROLES=assistant\nTELEGRAM_WEBHOOK_ENABLED=false\nBACKUP_SCHEDULE_ENABLED=false\nSUPPORT_AI_REVIEWED_IMAGE_EGRESS_ENABLED=false\n')
PY
{
  printf 'NEXA_IMAGE=%s@%s\n' "$NEXA_IMAGE_REPO" "$base_digest"
  printf 'NEXA_DOMAIN=localhost\nNEXA_ACME_EMAIL=ci@localhost\n'
  printf 'NEXA_CONFIG_DIR=%s\nNEXA_DEPLOY_DIR=%s\n' "$NEXA_CONFIG_DIR" "$NEXA_DEPLOY_DIR"
  printf 'NEXA_EDGE_SUBNET=172.29.165.0/24\nNEXA_DATA_SUBNET=172.31.165.0/24\n'
  printf 'NEXA_EDGE_CONFIG=%s\n' "$(bash -c '. "$NEXA_LIB"; nexa_edge_config_fingerprint')"
} > "${NEXA_CONFIG_DIR}/deploy.env"
jq -n --arg version "$base_version" --arg commit "$source_base" --arg digest "$base_digest" --arg image "${NEXA_IMAGE_REPO}@${base_digest}" \
  '{version:$version,commit:$commit,digest:$digest,image:$image,recordedAt:"synthetic"}' > "${NEXA_STATE_DIR}/releases/${base_version}.json"
printf '%s\n' "$base_version" > "${NEXA_STATE_DIR}/current"
umask 022
compose up -d postgres redis >&2
for _ in $(seq 1 50); do
  if [ "$(compose ps --format '{{.Health}}' | awk '$1 == "healthy" {n++} END {print n+0}')" = 2 ]; then break; fi
  sleep 2
done
[ "$(compose ps --format '{{.Health}}' | awk '$1 == "healthy" {n++} END {print n+0}')" = 2 ]
compose run --rm --no-deps --entrypoint node api dist/infrastructure/persistence/migrate.js >&2
compose run --rm --no-deps --entrypoint node api dist/provision-installation.cli.js --slug reader-proof --display-name ReaderProof >&2
compose config --format json | jq -e '(.services.caddy.ports // []) | length == 0' >/dev/null
bash -c '. "$NEXA_LIB"; nexa_up_stack' >&2
for _ in $(seq 1 50); do
  if "$botctl" status >/dev/null 2>&1; then break; fi
  sleep 3
done
"$botctl" status >&2
query() { compose exec -T postgres psql -X -U nexa -d nexa -v ON_ERROR_STOP=1 "$@"; }
ledger() { query -Atc 'SELECT hash || chr(9) || created_at FROM drizzle.__drizzle_migrations ORDER BY created_at' | sha256sum | cut -d' ' -f1; }
check_stage() {
  local version=$1 digest=$2 count=$3
  [ "$(cat "${NEXA_STATE_DIR}/current")" = "$version" ]
  grep -Fxq "NEXA_IMAGE=${NEXA_IMAGE_REPO}@${digest}" "${NEXA_CONFIG_DIR}/deploy.env"
  [ "$(query -Atc 'SELECT count(*) FROM drizzle.__drizzle_migrations')" = "$count" ]
  "$botctl" status >/dev/null
  if [ "$version" != "$base_version" ]; then
    [ "$(compose exec -T api printenv ASSISTANT_CONCURRENCY)" = 1 ]
    compose config --format json | jq -e '.services.assistant.environment.ASSISTANT_CONCURRENCY == "1"' >/dev/null
  fi
  "$botctl" version | grep -F "$digest" >/dev/null
  compose exec -T caddy wget -q -O /dev/null http://127.0.0.1:8080/health/ready
  printf 'installed-ready version=%s digest=%s migrations=%s ledger=%s\n' "$version" "$digest" "$count" "$(ledger)"
}
check_stage "$base_version" "$base_digest" 378
query -q <<'SQL'
INSERT INTO tenants (id,kind,parent_tenant_id,slug,display_name)
SELECT hosted.id, 'HOSTED', p.id, hosted.slug, hosted.display_name
FROM tenants AS p CROSS JOIN (VALUES
 ('01900000-0000-7000-8000-0000000c0001'::uuid, 'archive-tenant-one', 'Archive tenant one'),
 ('01900000-0000-7000-8000-0000000c0002'::uuid, 'archive-tenant-two', 'Archive tenant two')
) AS hosted(id,slug,display_name) WHERE p.kind='PRIMARY';
INSERT INTO setting_values (id,tenant_id,setting_key,value,version) VALUES
 (gen_random_uuid(),'01900000-0000-7000-8000-0000000c0001','reminders.usage_first_percent','73',4),
 (gen_random_uuid(),'01900000-0000-7000-8000-0000000c0002','reminders.usage_first_percent','84',5);
SQL
installation_id=$(query -Atc "SELECT id FROM tenants WHERE kind='PRIMARY'")
"$botctl" roles disable assistant >&2
"$botctl" update "$reader_version" >&2
check_stage "$reader_version" "$reader_digest" 414
retained=$(ledger)
"$botctl" update "$writer_version" >&2
check_stage "$writer_version" "$writer_digest" 414
[ "$(ledger)" = "$retained" ]
query -q <<'SQL'
INSERT INTO support_knowledge_articles (id,tenant_id,source,state,enabled,title,body,category,external_ref,portable_metadata)
VALUES ('01900000-0000-7000-8000-0000000c0003','01900000-0000-7000-8000-0000000c0001','MANUAL','DRAFT',false,'Synthetic writer-era connection check','Check the connection settings.','CONNECTION','reader-proof-test',
 '{"automation":"OPERATOR_ONLY","steps":[{"no":1,"text":"Check the connection settings."}]}');
INSERT INTO admins (id,tenant_id,username,display_name,password_hash,password_updated_at)
SELECT '01900000-0000-7000-8000-0000000c0004',id,'synthetic-creator','Synthetic creator','disabled-placeholder',now()
FROM tenants WHERE kind='PRIMARY';
INSERT INTO admins (id,tenant_id,username,display_name,password_hash,password_updated_at)
VALUES ('01900000-0000-7000-8000-0000000c0005','01900000-0000-7000-8000-0000000c0001','synthetic-owner','Synthetic owner','disabled-placeholder',now());
INSERT INTO hosted_bots (tenant_id, hosted_tenant_id, state, owner_admin_id, created_by_admin_id, created_at, state_changed_at, updated_at)
SELECT id,'01900000-0000-7000-8000-0000000c0001','SUSPENDED','01900000-0000-7000-8000-0000000c0005','01900000-0000-7000-8000-0000000c0004',now(),now(),now()
FROM tenants WHERE kind='PRIMARY';
SQL
compose exec -T api node --input-type=module - writer-seal "$installation_id" < "$proof_dir/staged-install-archive.mjs"
[ "$(cat "${NEXA_STATE_DIR}/previous")" = "$reader_version" ]
"$botctl" rollback >&2
check_stage "$reader_version" "$reader_digest" 414
[ "$(ledger)" = "$retained" ]
[ "$(query -Atc "SELECT string_agg(value::text || ':' || version, ',' ORDER BY tenant_id) FROM setting_values WHERE setting_key = 'reminders.usage_first_percent' AND tenant_id IN ('01900000-0000-7000-8000-0000000c0001','01900000-0000-7000-8000-0000000c0002')")" = '73:4,84:5' ]
metadata=$(query -Atc "SELECT portable_metadata FROM support_knowledge_articles WHERE external_ref='reader-proof-test'")
compose exec -T api node --input-type=module - "$metadata" <<'NODE'
import { strict as assert } from 'node:assert';
import { portableKnowledgeMetadataSchema } from '@nexa/contracts';
assert.equal(portableKnowledgeMetadataSchema.parse(JSON.parse(process.argv[2])).steps.length, 1);
NODE
printf 'rollback-preserved-ledger-two-tenant-values-and-writer-structured-draft\n'
compose exec -T api node --input-type=module - reader-verify "$installation_id" < "$proof_dir/staged-install-archive.mjs"
