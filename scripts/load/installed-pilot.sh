#!/usr/bin/env bash
# Hosted or local development runner only. Starts disposable, loopback-bound services.
set -euo pipefail
image=${1:?Pass the locally built installed runtime image}
report=${2:?Pass a private output directory}
checkout=$(git rev-parse HEAD)
if [[ -n ${DOCKER_CONTEXT:-} ]]; then
  endpoint=$(docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
else
  endpoint=${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}
fi
[[ $endpoint == unix:///* && -S ${endpoint#unix://} ]] || {
  echo 'Pilot workload requires a local Docker socket' >&2
  exit 64
}
unset DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH
export DOCKER_HOST="$endpoint"
[[ $(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image") == "$checkout" ]]

suffix="$$-${RANDOM}"
postgres="nexa-test-pilot-postgres-${suffix}"
redis="nexa-test-pilot-redis-${suffix}"
cleanup() { docker rm -fv "$postgres" "$redis" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
umask 077
mkdir -p "$report"

docker run -d --name "$postgres" -p 127.0.0.1::5432 \
  -e POSTGRES_USER=nexa -e POSTGRES_PASSWORD=pilot-fixture-owner -e POSTGRES_DB=nexa_test_pilot \
  postgres:16-alpine >/dev/null
docker run -d --name "$redis" -p 127.0.0.1::6379 redis:7-alpine >/dev/null
for _ in {1..30}; do
  if docker exec "$postgres" pg_isready -h 127.0.0.1 -U nexa -d nexa_test_pilot >/dev/null &&
    [[ $(docker exec "$redis" redis-cli ping 2>/dev/null) == PONG ]]; then break; fi
  sleep 1
done
docker exec -i "$postgres" psql -U nexa -d nexa_test_pilot -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE ROLE nexa_app LOGIN PASSWORD 'pilot-fixture-app' NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE nexa_system NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT nexa_system TO nexa_app WITH INHERIT FALSE, SET TRUE;
SQL
db_binding=$(docker port "$postgres" 5432/tcp)
redis_binding=$(docker port "$redis" 6379/tcp)
[[ $db_binding =~ ^127\.0\.0\.1:[0-9]+$ && $redis_binding =~ ^127\.0\.0\.1:[0-9]+$ ]]
LOAD_PILOT_ASSISTANT_IMAGE="$image" node scripts/load/run.mjs \
  --database-url "postgres://nexa:pilot-fixture-owner@${db_binding}/nexa_test_pilot" \
  --application-database-url "postgres://nexa_app:pilot-fixture-app@${db_binding}/nexa_test_pilot" \
  --assistant-redis-url "redis://${redis_binding}" \
  --assistant-concurrency 1 --tenants 2 --customers 2 --assistant-equal-demand \
  --assistant-jobs 28 --assistant-notifications 8 --assistant-notification-drain-seconds 45 \
  --duration 180 --warmup 25 --audience 0 --no-backup --out-dir "$report" --label installed-pilot
cat "$report/installed-assistant.json"
