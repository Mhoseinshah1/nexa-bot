#!/usr/bin/env bash
# Exercises the real off command. All privileged and HTTP commands are fixtures.
set -euo pipefail

script=${1:-"$(dirname -- "$0")/nexa-r0-local-maintenance.sh"}
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir "$fixture/bin"

cat > "$fixture/bin/sudo" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
state=/var/lib/nexa/r0-local-maintenance
name="nexa-r0-maintenance-$OWNER"
table="nexa_r0_$OWNER"
record() { printf '%s\n' "$1" >> "$FIXTURE/trace"; }
case "$*" in
  'botctl version'|'grep -Fxq v1.10.0 /var/lib/nexa/current') ;;
  'botctl status')
    case "$CASE" in
      json-warning|json-unhealthy|json-divergence)
        echo 'docker compose config did not produce a document this script can read' >&2
        echo 'readiness: ready'
        if [[ "$CASE" == json-divergence ]]; then echo 'DIVERGENCE: fixture'; fi
        exit 1 ;;
      status-fails) echo 'readiness: NOT READY'; exit 1 ;;
    esac ;;
  'botctl telegram status') echo ready ;;
  'docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml ps '*)
    echo 111111111111 ;;
  'docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml exec -T api node dist/infrastructure/persistence/migrate.js --check')
    echo current ;;
  'docker inspect --format {{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{end}} 111111111111')
    if [[ "$CASE" == json-unhealthy ]]; then echo running/unhealthy; else echo running/healthy; fi ;;
  'docker inspect --format {{.State.Status}}/{{.State.ExitCode}} 111111111111')
    echo exited/0 ;;
  "cat $state/owner") cat "$FIXTURE/owner" ;;
  "test -e $state/domains") test -e "$FIXTURE/domains" ;;
  "cat $state/domains") cat "$FIXTURE/domains" ;;
  "nft list chain inet $table owner_$OWNER")
    [[ -e "$FIXTURE/table" ]] ;;
  'docker inspect --format {{index .Config.Labels "org.nexa.r0-maintenance"}} '"$name")
    [[ -e "$FIXTURE/container" ]]
    echo "$OWNER" ;;
  "nft delete table inet $table")
    record delete
    rm "$FIXTURE/table" ;;
  "nft -f $state/edge.nft")
    record restore
    [[ "$CASE" != restore-fails ]]
    [[ -e "$FIXTURE/edge.nft" ]]
    touch "$FIXTURE/table" ;;
  'nft list tables')
    printf 'table inet unrelated_firewall\n'
    if [[ -e "$FIXTURE/table" ]]; then printf 'table inet %s\n' "$table"; fi ;;
  "docker ps -a --filter label=org.nexa.r0-maintenance=$OWNER --format {{.Names}}")
    if [[ -e "$FIXTURE/container" ]]; then echo "$name"; fi ;;
  "docker stop $name")
    record stop
    [[ -e "$FIXTURE/container" ]] ;;
  "docker rm $name")
    record remove-container
    rm "$FIXTURE/container" ;;
  "rm -f -- $state/Caddyfile $state/edge.nft $state/domains $state/owner")
    record remove-files
    rm "$FIXTURE/"{Caddyfile,edge.nft,domains,owner} ;;
  "rmdir -- $state")
    record remove-state
    rm "$FIXTURE/state-directory" ;;
  *) record "unexpected sudo: $*"; exit 99 ;;
esac
MOCK

cat > "$fixture/bin/dig" <<'MOCK'
#!/usr/bin/env bash
echo ';; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: 1'
echo ';; flags: qr rd ra; QUERY: 1'
host="${@: -2:1}"
if [[ "${*: -1}" == A ]]; then
  echo ';; ANSWER SECTION:'
  address=192.0.2.1
  if [[ "$CASE" == dns-change && ! -e "$FIXTURE/table" ]]; then address=192.0.2.2; fi
  printf '%s 60 IN A %s\n' "$host" "$address"
else
  echo ';; AUTHORITY SECTION:'
  printf '%s 60 IN SOA ns.example.test. admin.example.test. 1 2 3 4 5\n' "$host"
fi
MOCK

cat > "$fixture/bin/curl" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
for arg; do
  if [[ "$arg" == https://*/ ]]; then HOST="${arg#https://}"; HOST="${HOST%/}"; fi
done
if [[ "$*" == "-q --noproxy * -fsS --max-time 10 --resolve $HOST:443:192.0.2.1 https://$HOST/" ]]; then
  echo public >> "$FIXTURE/trace"
  [[ ! -e "$FIXTURE/table" && ( "$CASE" == reopens || "$CASE" == json-warning || "$CASE" == dns-change ||
    ( "$CASE" == second-origin-fails && "$HOST" == nexa.example.test ) ) ]]
  exit
fi
if [[ "$#" != 15 || "${*:4:4}" != '-sS --max-time 10 --dump-header' ||
  "${*:9}" != "--output /dev/null --write-out %{http_code} https://$HOST/ --connect-to $HOST:443:127.0.0.1:18443" ]]; then
  printf 'unexpected curl: %s\n' "$*" >> "$FIXTURE/trace"
  exit 99
fi
echo local >> "$FIXTURE/trace"
[[ -e "$FIXTURE/table" ]]
[[ "$CASE" == caddy-healthy || "$CASE" == second-origin-fails || "$CASE" == dns-change ]]
printf 'HTTP/2 503\r\nRetry-After: 60\r\nX-Nexa-Maintenance: r0\r\n\r\n' > "$8"
printf '503'
MOCK
chmod +x "$fixture/bin/"{sudo,curl,dig}

fail() {
  printf 'FAIL %s: %s\n' "$scenario" "$*" >&2
  cat "$fixture/"{trace,output} >&2
  exit 1
}
assert_message() { grep -Fq -- "$1" "$fixture/output" || fail "missing message: $1"; }
assert_no_message() {
  if grep -Fq -- "$1" "$fixture/output"; then fail "unexpected message: $1"; fi
}

owner=0123456789abcdef0123456789abcdef
printf 'test-payment\n' > "$fixture/inventory"
printf 'test-payment\tMATCHED\tfixture\n' > "$fixture/review"
for scenario in caddy-healthy both-probes-fail restore-fails reopens second-origin-fails dns-change \
                json-warning json-unhealthy json-divergence status-fails; do
  touch "$fixture/"{table,container,Caddyfile,edge.nft,state-directory,unrelated}
  printf '%s\n' "$owner" > "$fixture/owner"
  printf 'nexa.example.test\n' > "$fixture/domains"
  if [[ "$scenario" == second-origin-fails ]]; then printf 'second.example.test\n' >> "$fixture/domains"; fi
  : > "$fixture/trace"
  status=0
  env -i PATH="$fixture/bin:/usr/bin:/bin" FIXTURE="$fixture" CASE="$scenario" OWNER="$owner" \
    bash "$script" off v1.10.0 "$fixture/inventory" "$fixture/review" \
    <<< YES > "$fixture/output" 2>&1 || status=$?

  expected_trace=$'delete\npublic\nrestore\nlocal'
  case "$scenario" in
    caddy-healthy)
      assert_message 'Ingress protection restored'
      assert_message 'Temporary Caddy returned HTTP 503' ;;
    second-origin-fails)
      expected_trace=$'delete\npublic\npublic\nrestore\nlocal\nlocal'
      assert_message 'Ingress protection restored'
      assert_message 'Temporary Caddy returned HTTP 503' ;;
    both-probes-fail)
      assert_message 'Ingress protection restored'
      assert_message 'Temporary Caddy HTTP 503 was not verified' ;;
    restore-fails)
      expected_trace=$'delete\npublic\nrestore'
      assert_message 'Ingress protection was NOT restored'
      assert_no_message 'Ingress protection restored'
      assert_no_message 'Temporary Caddy' ;;
    reopens|json-warning)
      expected_trace=$'delete\npublic\nstop\nremove-container\nremove-files\nremove-state'
      assert_message 'Public origin reopened.' ;;
    dns-change)
      assert_message 'DNS addresses changed during the public check'
      assert_message 'Ingress protection restored' ;;
    json-unhealthy|json-divergence|status-fails)
      expected_trace=''
      assert_no_message 'Public origin reopened.' ;;
  esac
  [[ "$(cat "$fixture/trace")" == "$expected_trace" ]] || fail 'wrong command order or ownership'
  if [[ "$scenario" == reopens || "$scenario" == json-warning ]]; then
    [[ "$status" == 0 ]] || fail "expected success, got $status"
    for resource in container Caddyfile edge.nft domains owner state-directory; do
      [[ ! -e "$fixture/$resource" ]] || fail "$resource was not cleaned up"
    done
  else
    [[ "$status" == 1 ]] || fail "expected failure, got $status"
    assert_no_message 'Public origin reopened.'
    for resource in container Caddyfile edge.nft domains owner state-directory; do
      [[ -e "$fixture/$resource" ]] || fail "$resource was lost on failure"
    done
  fi
  case "$scenario" in
    caddy-healthy|both-probes-fail|second-origin-fails|dns-change|json-unhealthy|json-divergence|status-fails)
      [[ -e "$fixture/table" ]] || fail 'table was not kept or restored' ;;
    *) [[ ! -e "$fixture/table" ]] || fail 'unexpected active table' ;;
  esac
  [[ -e "$fixture/unrelated" ]] || fail 'unrelated resource was removed'
  printf 'PASS %s\n' "$scenario"
done
