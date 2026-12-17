#!/usr/bin/env bash
# Exercises scripts against isolated fixtures. No commands reach a real host.
set -euo pipefail

script=$(realpath -- "${1:-$(dirname -- "$0")/nexa-r0-local-maintenance.sh}")
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir "$fixture/bin"
domains=(bot.platform-nexa.com bot.zedservice-host.ir platform-1.zed-shop.sbs platform-2.zed-shop.sbs)

cat > "$fixture/bin/sudo" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
state=/var/lib/nexa/r0-local-maintenance
case "$*" in
  'awk -v key='*)
    [[ "${!#}" == /etc/nexa/deploy.env && "$#" == 5 ]]
    awk -v "$3" "$4" "$FIXTURE/deploy.env" ;;
  'docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml exec -T postgres '*)
    [[ "$*" == *default_transaction_read_only=on* ]]
    query=$(cat)
    [[ "$query" == *'a.dns_verified_at IS NOT NULL'* && "$query" == *"b.state = 'ACTIVE' AND t.status = 'ACTIVE'"* ]]
    cat "$FIXTURE/hosted"
    if [[ "$CASE" == unknown ]]; then echo unknown.example.test; fi ;;
  'docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml ps -q caddy')
    echo 111111111111 ;;
  *' exec -T caddy sh -ec '*)
    if [[ "$CASE" == stale-caddy ]]; then echo old.example.test; else
      printf 'bot.platform-nexa.com\nbot.zedservice-host.ir academy.platform-nexa.com\n'
    fi ;;
  *' exec -T caddy find /data/caddy/certificates -type f -name '*)
    certificate="${!#}"
    if [[ "$CASE" == missing-cert && "$certificate" == platform-2.zed-shop.sbs.crt ]]; then exit 0; fi
    printf '/data/caddy/certificates/local/%s/%s\n' "${certificate%.crt}" "$certificate" ;;
  *' exec -T caddy test -r /data/caddy/certificates/'*) ;;
  'docker inspect --format {{.Image}} 111111111111') echo caddy-synthetic ;;
  'docker inspect --format {{range .Mounts}}'*) echo caddydata ;;
  'docker inspect --format {{range $key,$value := .NetworkSettings.Networks}}'*) echo nexa-edge ;;
  'docker network inspect --format {{.Driver}} nexa-edge') echo bridge ;;
  'docker network inspect --format {{index .Options "com.docker.network.bridge.name"}} nexa-edge') echo br-nexa ;;
  'ss '*|'nft --version') ;;
  "mkdir -m 0700 -- $state") mkdir "$FIXTURE/state" ;;
  "tee $state/"*) tee "$FIXTURE/state/${2##*/}" ;;
  "chmod 0600 $state/Caddyfile") chmod 0600 "$FIXTURE/state/Caddyfile" ;;
  "cat $state/"*) cat "$FIXTURE/state/${2##*/}" ;;
  "test -e $state/domains") test -e "$FIXTURE/state/domains" ;;
  "nft -c -f $state/edge.nft") test -s "$FIXTURE/state/edge.nft" ;;
  'docker run -d '*)
    printf 'run\n' >> "$FIXTURE/trace"
    [[ "$*" == *'source=caddydata,target=/certs,readonly'* ]]
    [[ "$*" == *'--network host --read-only'* && "$*" == *'caddy-synthetic caddy run'* ]]
    [[ "$*" == *'--cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges'* ]]
    touch "$FIXTURE/container" ;;
  'docker inspect --format {{index .Config.Labels "org.nexa.r0-maintenance"}} '*)
    test -f "$FIXTURE/container"
    cat "$FIXTURE/state/owner" ;;
  "nft -f $state/edge.nft")
    printf 'apply\n' >> "$FIXTURE/trace"
    test -f "$FIXTURE/container"
    touch "$FIXTURE/table" ;;
  'nft list chain inet nexa_r0_'*) test -f "$FIXTURE/table" ;;
  *) printf 'Unexpected sudo: %s\n' "$*" >&2; exit 99 ;;
esac
MOCK

cat > "$fixture/bin/ip" <<'MOCK'
#!/usr/bin/env bash
[[ "$*" == 'link show dev br-nexa' ]]
MOCK

cat > "$fixture/bin/dig" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
host="${@: -2:1}"
type="${!#}"
alias=platform-1.zed-shop.sbs.
terminal=bot.zedservice-host.ir.
printf '%s %s\n' "$host" "$type" >> "$FIXTURE/dns-trace"
after_alias=0
if grep -Fxq "$alias AAAA" "$FIXTURE/dns-trace"; then after_alias=1; fi
header() {
  printf ';; ->>HEADER<<- opcode: QUERY, status: %s, id: 1\n' "$1"
  printf ';; flags: qr rd ra; QUERY: 1\n'
}
soa() {
  printf ';; AUTHORITY SECTION:\n%s 60 IN SOA ns.example.test. admin.example.test. 1 2 3 4 5\n' "$1"
}
answer() {
  printf ';; ANSWER SECTION:\n'
}
if [[ "$host" == academy.platform-nexa.com. ]]; then
  header NXDOMAIN
  soa platform-nexa.com.
  exit 0
fi
if [[ "$host" == "$alias" && "$type" == AAAA ]]; then
  case "$CASE" in
    timeout) exit 9 ;;
    servfail) header SERVFAIL; exit 0 ;;
  esac
fi
if [[ "$host" == "$terminal" && "$type" == AAAA && "$CASE" == dangling && "$after_alias" == 1 ]]; then
  header NXDOMAIN
  soa zedservice-host.ir.
  exit 0
fi
header NOERROR
if [[ "$host" == "$alias" ]]; then
  answer
  if [[ "$CASE" == split-chain ]]; then
    printf '%s 60 IN CNAME hop.zedservice-host.ir.\n' "$host"
  else
    printf '%s 60 IN CNAME %s\n' "$host" "$terminal"
    if [[ "$type" == A ]]; then
      printf '%s 60 IN A 192.0.2.1\n' "$terminal"
    elif [[ "$CASE" != loop && "$CASE" != no-soa && "$CASE" != dangling ]]; then
      # Real shape: an alias in Answer, a covering terminal SOA, no AAAA.
      soa zedservice-host.ir.
    fi
  fi
elif [[ "$host" == hop.zedservice-host.ir. ]]; then
  answer
  printf '%s 60 IN CNAME %s\n' "$host" "$terminal"
elif [[ "$host" == "$terminal" && "$type" == AAAA && "$CASE" == loop && "$after_alias" == 1 ]]; then
  answer
  printf '%s 60 IN CNAME %s\n' "$host" "$alias"
elif [[ "$host" == "$terminal" && "$type" == AAAA && "$CASE" == no-soa && "$after_alias" == 1 ]]; then
  : # Ambiguous terminal NODATA: no SOA.
elif [[ "$type" == A ]]; then
  answer
  address=192.0.2.1
  if [[ "$host" == platform-2.zed-shop.sbs. ]]; then
    printf '%s 60 IN A 192.0.2.2\n' "$host"
    if [[ "$CASE" == change-on && -e "$FIXTURE/container" ]] ||
      { [[ "$CASE" == change-probe ]] && grep -q '^public ' "$FIXTURE/trace"; }; then
      address=192.0.2.3
    fi
  fi
  printf '%s 60 IN A %s\n' "$host" "$address"
elif [[ "$host" == platform-2.zed-shop.sbs. ]]; then
  answer
  printf '%s 60 IN AAAA 2001:0db8:0:0:0:0:0:1\n' "$host"
  if [[ "$CASE" == malformed ]]; then
    printf '%s 60 IN AAAA invalid-address\n' "$host"
  else
    printf '%s 60 IN AAAA 2001:db8::2\n' "$host"
  fi
else
  soa "$host"
fi
MOCK

cat > "$fixture/bin/curl" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1 $2 $3" == '-q --noproxy *' ]]
headers='' url='' destination='' head=0
while (( $# )); do
  case "$1" in
    --dump-header) headers="$2"; shift ;;
    http://*|https://*) url="$1" ;;
    --connect-to|--resolve) destination="$2"; shift ;;
    --head) head=1 ;;
  esac
  shift
done
[[ -n "$url" && -n "$destination" ]]
if [[ "$url" == *'/webhook/'* ]]; then [[ "$head" == 1 ]]; fi
if [[ -z "$headers" ]]; then exit 0; fi
if [[ "$destination" == *127.0.0.1:18443 ]]; then
  [[ ! -e "$FIXTURE/table" ]]
  printf 'local %s\n' "$url" >> "$FIXTURE/trace"
  if [[ "$CASE" == tls-fail && "$url" == *platform-2.zed-shop.sbs* ]]; then exit 60; fi
else
  [[ -e "$FIXTURE/table" || "$CASE" == external ]]
  printf 'public %s %s\n' "$destination" "$url" >> "$FIXTURE/trace"
fi
printf 'HTTP/2 503\r\nRetry-After: 60\r\nX-Nexa-Maintenance: r0\r\n\r\n' > "$headers"
if [[ "$CASE" == probe-fails && "$url" == "https://bot.zedservice-host.ir/" ]]; then
  printf '502'
elif [[ "$CASE" == bad-header && "$url" == "http://bot.zedservice-host.ir/" ]]; then
  printf 'HTTP/1.1 103 Early Hints\r\nRetry-After: 60\r\nX-Nexa-Maintenance: r0\r\n\r\n' > "$headers"
  printf 'HTTP/1.1 503 Service Unavailable\r\nRetry-After: \r\nX-Nexa-Maintenance: r0-other\r\n\r\n' >> "$headers"
  printf '503'
else
  printf '503'
fi
MOCK
chmod +x "$fixture/bin/"*
printf 'NEXA_DOMAIN=%s\nNEXA_COMPATIBILITY_DOMAINS="%s academy.platform-nexa.com"\n' \
  "${domains[0]}" "${domains[1]}" > "$fixture/deploy.env"
printf '%s\n' "${domains[@]:2}" > "$fixture/hosted"

run() {
  local scenario="$1"
  shift
  : > "$fixture/trace"
  : > "$fixture/dns-trace"
  result=0
  env -i PATH="$fixture/bin:/usr/bin:/bin" FIXTURE="$fixture" CASE="$scenario" \
    bash "$script" "$@" > "$fixture/output" 2>&1 || result=$?
}
fail() { cat "$fixture/"{trace,output} >&2; printf 'FAIL: %s\n' "$*" >&2; exit 1; }

for scenario in missing-cert unknown servfail timeout loop no-soa dangling malformed stale-caddy; do
  run "$scenario" on "${domains[@]}"
  [[ "$result" == 1 && ! -s "$fixture/trace" && ! -e "$fixture/state" ]] ||
    fail "$scenario must fail before creating maintenance resources"
  case "$scenario" in
    missing-cert) grep -Fq 'Expected exactly one managed certificate for platform-2.zed-shop.sbs' "$fixture/output" ;;
    unknown) grep -Fq 'unknown.example.test' "$fixture/output" ;;
    servfail) grep -Fq 'unusable DNS status SERVFAIL' "$fixture/output" ;;
    timeout) grep -Fq 'returned non-zero exit status 9' "$fixture/output" ;;
    loop) grep -Fq 'CNAME loop' "$fixture/output" ;;
    no-soa) grep -Fq 'unresolved DNS answer without an enclosing SOA' "$fixture/output" ;;
    dangling) grep -Fq 'CNAME destination does not exist' "$fixture/output" ;;
    malformed) grep -Fq 'does not appear to be an IPv4 or IPv6 address' "$fixture/output" ;;
    stale-caddy) grep -Fq 'Running Caddy domain settings differ from deploy.env' "$fixture/output" ;;
  esac || fail "missing diagnostic for $scenario"
  printf 'PASS %s\n' "$scenario"
done
run tls-fail on "${domains[@]}"
[[ "$result" == 1 && ! -e "$fixture/table" ]] || fail 'invalid TLS must fail before installing rules'
grep -Fq 'TLS/503 preflight failed' "$fixture/output" || fail 'missing TLS diagnostic'
rm -r "$fixture/state"
rm "$fixture/container"
printf 'PASS tls-fail\n'

run change-on on "${domains[@]}"
[[ "$result" == 1 && ! -e "$fixture/table" ]] || fail 'DNS changes during preflight must block activation'
grep -Fq 'DNS addresses changed during preflight' "$fixture/output" || fail 'missing preflight DNS diagnostic'
rm -r "$fixture/state"
rm "$fixture/container"
printf 'PASS change-on\n'

run all-domains on "${domains[@]}"
[[ "$result" == 0 && -e "$fixture/table" ]] || fail 'four domains should activate'
diff -u <(printf '%s\n' "${domains[@]}") "$fixture/state/domains" || fail 'wrong domain manifest'
for host in "${domains[@]}"; do
  grep -Fxq "https://$host:18443 {" "$fixture/state/Caddyfile" || fail "missing TLS site $host"
  grep -Fxq "  tls /certs/caddy/certificates/local/$host/$host.crt /certs/caddy/certificates/local/$host/$host.key" \
    "$fixture/state/Caddyfile" || fail "wrong certificate mapping for $host"
done
! grep -Fq 'academy.platform-nexa.com' "$fixture/state/Caddyfile" || fail 'unresolved candidate received a TLS site'
[[ "$(sed -n '1,6p' "$fixture/trace")" == "$(printf 'run\nlocal https://%s/\nlocal https://%s/\nlocal https://%s/\nlocal https://%s/\napply' "${domains[@]}")" ]] ||
  fail 'all certificates must pass before applying rules'
grep -Fq 'table inet nexa_r0_' "$fixture/state/edge.nft"
grep -Fq 'iifname != "lo" fib daddr type local udp dport 443 drop' "$fixture/state/edge.nft"
grep -Fq 'ct original proto-dst != { 80, 443 } drop' "$fixture/state/edge.nft"
grep -Fq 'ct status dnat meta l4proto tcp ct original proto-dst { 80, 443 } drop' "$fixture/state/edge.nft"
grep -Fq 'oifname "br-nexa" udp dport 443 drop' "$fixture/state/edge.nft"
printf 'PASS four domains, per-address DNS/HTTP(S) and ingress guards\n'

for scenario in probe-fails bad-header change-probe; do
  run "$scenario" probe
  [[ "$result" == 1 && -e "$fixture/table" ]] || fail "$scenario should fail without dropping the table"
  [[ "$(grep -c '^public ' "$fixture/trace")" == 35 ]] || fail 'probe did not cover all routes and addresses'
  for address in 192.0.2.1 192.0.2.2 '[2001:db8::1]' '[2001:db8::2]'; do
    grep -Fq "platform-2.zed-shop.sbs:443:$address " "$fixture/trace" ||
      fail "probe did not verify $address after a different domain failed"
  done
  if [[ "$scenario" == change-probe ]]; then
    grep -Fq 'DNS addresses changed during the public check' "$fixture/output" || fail 'missing probe DNS diagnostic'
  fi
  printf 'PASS %s\n' "$scenario"
done

rm "$fixture/table"
run external probe-external "${domains[@]}"
[[ "$result" == 0 && "$(grep -c '^public ' "$fixture/trace")" == 35 ]] || fail 'external probe needs no local state'
printf 'PASS external probe\n'

touch "$fixture/table"
run split-chain probe
[[ "$result" == 0 && "$(grep -c '^public ' "$fixture/trace")" == 35 ]] || fail 'split CNAME chain should resolve'
grep -Fxq 'hop.zedservice-host.ir. A' "$fixture/dns-trace" || fail 'A chain was not followed'
grep -Fxq 'hop.zedservice-host.ir. AAAA' "$fixture/dns-trace" || fail 'AAAA chain was not followed'
printf 'PASS split-chain\n'
