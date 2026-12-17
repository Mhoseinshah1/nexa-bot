#!/usr/bin/env bash
# Companion to the reviewed nexa-r0-upgrade.sh, standard dedicated Compose host only.
set -euo pipefail
umask 077
export LC_ALL=C
root=/var/lib/nexa/r0-local-maintenance
dc() { sudo docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml "$@"; }
pg() {
  dc exec -T postgres sh -ec '
    export PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=15000"
    exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
  ' sh "$@"
}
die() { printf '%s\n' "$*" >&2; exit 1; }
# Read only the two literal installer keys. Never source deploy.env.
install_value() {
  local value
  value=$(sudo awk -v key="$1" '
    $0 ~ ("^[[:space:]]*(export[[:space:]]+)?" key "=") {
      line=$0; sub(/^[^=]*=/, "", line); value=line
    }
    END { print value }
  ' /etc/nexa/deploy.env) || return 1
  case "$value" in
    \"*\") value=${value:1:-1} ;;
    \'*\') value=${value:1:-1} ;;
  esac
  printf '%s\n' "$value"
}
valid_domain() {
  local label='[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
  [[ ${#1} -le 253 && "$1" =~ ^($label\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$ ]]
}
domain_set() {
  local host
  (( $# > 0 )) || return 1
  for host; do
    valid_domain "${host,,}" || die 'Invalid bare DNS name in maintenance domain inventory.'
    printf '%s\n' "${host,,}"
  done | sort -u
}
dns_addresses() {
  python3 - "$1" <<'PYTHON'
import ipaddress
import re
import subprocess
import sys

MAX_ALIASES = 16
LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def name(value):
    value = value.lower()
    if value == ".":
        return value
    if not value.endswith(".") or len(value) > 254 or not all(
        LABEL.fullmatch(label) for label in value[:-1].split(".")
    ):
        raise ValueError("invalid DNS name in response")
    return value


def query(host, family):
    result = subprocess.run(
        ["dig", "-r", "+nosearch", "+time=3", "+tries=2", "+noall",
         "+comments", "+answer", "+authority", "+ttlid", host, family],
        text=True, capture_output=True, check=True, timeout=8,
    )
    statuses = re.findall(r"^;; ->>HEADER<<-.*status: ([A-Z]+),", result.stdout, re.M)
    flags = re.findall(r"^;; flags: ([^;]*);", result.stdout, re.M)
    if len(statuses) != 1 or len(flags) != 1 or "qr" not in flags[0].split() or "tc" in flags[0].split():
        raise ValueError("invalid or truncated DNS response")
    status = statuses[0]
    if status not in {"NOERROR", "NXDOMAIN"}:
        raise ValueError(f"unusable DNS status {status}")
    addresses, aliases, soa = {}, {}, set()
    section = None
    for line in result.stdout.splitlines():
        if line.startswith(";; ") and line.endswith(" SECTION:"):
            section = line[3:-9]
        if not line or line.startswith(";"):
            continue
        row = line.split()
        if len(row) < 5 or row[2] != "IN" or not row[1].isdigit():
            raise ValueError("invalid DNS resource record")
        owner, rr_type, data = name(row[0]), row[3], row[4:]
        if section == "ANSWER" and rr_type in {"A", "AAAA", "CNAME"}:
            if len(data) != 1 or (rr_type != family and rr_type != "CNAME"):
                raise ValueError("invalid DNS answer record")
            if rr_type == "CNAME":
                target = name(data[0])
                if owner in aliases and aliases[owner] != target:
                    raise ValueError("conflicting CNAME targets")
                aliases[owner] = target
            else:
                address = ipaddress.ip_address(data[0])
                if address.version != (4 if family == "A" else 6) or "%" in data[0]:
                    raise ValueError("invalid DNS address")
                addresses.setdefault(owner, set()).add(address)
        elif section == "AUTHORITY" and rr_type == "SOA":
            if len(data) != 7 or not all(field.endswith(".") for field in data[:2]) or not all(
                field.isascii() and field.isdecimal() and len(field) <= 10
                and int(field) <= 0xFFFFFFFF for field in data[2:]
            ):
                raise ValueError("invalid SOA")
            soa.add(owner)
    return status, addresses, aliases, soa


def resolve(origin, family):
    host, visited = origin, set()
    while True:
        status, addresses, aliases, soa = query(host, family)
        query_name = host
        while host in aliases:
            if host in visited or len(visited) == MAX_ALIASES:
                raise ValueError("CNAME loop or chain exceeds 16 aliases")
            if host in addresses:
                raise ValueError("CNAME and address coexist")
            visited.add(host)
            host = aliases.pop(host)
        if host in visited:
            raise ValueError("CNAME loop")
        found = addresses.pop(host, set())
        if addresses or aliases:
            raise ValueError("unrelated address or CNAME in DNS answer")
        if status == "NXDOMAIN" and (visited or found):
            raise ValueError("CNAME destination does not exist or NXDOMAIN is inconsistent")
        if found:
            return found, False
        # A negative answer is useful only when its authority SOA covers the
        # final name. Otherwise ask the CNAME target directly.
        if any(zone == "." or host == zone or host.endswith("." + zone) for zone in soa):
            return set(), status == "NXDOMAIN"
        if host == query_name:
            raise ValueError("unresolved DNS answer without an enclosing SOA")


origin = sys.argv[1]
family = "A"
try:
    ipv4, absent4 = resolve(name(origin + "."), family)
    family = "AAAA"
    ipv6, absent6 = resolve(name(origin + "."), family)
    if absent4 != absent6:
        raise ValueError("inconsistent NXDOMAIN across address families")
    for address in sorted(ipv4) + sorted(ipv6):
        print(address)
except (ValueError, OSError, subprocess.SubprocessError) as error:
    print(f"DNS {family} for {origin}: {error}", file=sys.stderr)
    sys.exit(1)
PYTHON
}
targets_for_host() {
  local host="$1" address
  while IFS= read -r address; do
    [[ "$address" != *:* ]] || address="[$address]"
    printf '%s:443:%s\n' "$host" "$address"
  done <<< "$2"
}
active_targets() {
  local primary aliases hosted inventory host addresses
  local -a candidates
  primary=$(install_value NEXA_DOMAIN) || die 'Cannot read the installed primary domain.'
  valid_domain "${primary,,}" || die 'Expected a single primary DNS name.'
  aliases=$(install_value NEXA_COMPATIBILITY_DOMAINS) || die 'Cannot read installed compatibility domains.'
  # Same active/verified predicate as Caddy's certificate directory.
  hosted=$(pg <<'SQL'
SELECT a.domain
FROM public.hosted_bot_activations a
JOIN public.hosted_bots b ON b.tenant_id = a.tenant_id AND b.hosted_tenant_id = a.hosted_tenant_id
JOIN public.tenants t ON t.id = a.hosted_tenant_id
WHERE a.dns_verified_at IS NOT NULL AND b.state = 'ACTIVE' AND t.status = 'ACTIVE'
ORDER BY a.domain;
SQL
  ) || die 'Cannot read the active hosted domains.'
  read -r -a candidates <<< "$aliases"
  while IFS= read -r host; do
    if [[ -n "$host" ]]; then candidates+=("$host"); fi
  done <<< "$hosted"
  inventory=$(domain_set "$primary" "${candidates[@]}") || return 1
  while IFS= read -r host; do
    addresses=$(dns_addresses "$host") || return 1
    if [[ -n "$addresses" ]]; then
      targets_for_host "$host" "$addresses"
    elif [[ "$host" == "${primary,,}" ]]; then
      die "The primary domain has no A or AAAA records: $host."
    else
      printf 'No A or AAAA records for configured domain %s; excluded.\n' "$host" >&2
    fi
  done <<< "$inventory"
}
confirm_domains() {
  local expected="$1" discovered targets
  targets=$(active_targets) || return 1
  discovered=$(cut -d: -f1 <<< "$targets" | sort -u)
  [[ "$discovered" == "$expected" ]] || die \
    "Active domains differ from the approved list. No rules applied. Discovered: ${discovered//$'\n'/ }"
  printf '%s\n' "$targets"
}
check_live_domain_config() {
  local primary aliases actual
  primary=$(install_value NEXA_DOMAIN) || return 1
  aliases=$(install_value NEXA_COMPATIBILITY_DOMAINS) || return 1
  actual=$(dc exec -T caddy sh -ec '
    printf "%s\n" "${NEXA_DOMAIN:?}" "${NEXA_COMPATIBILITY_DOMAINS:-}"
  ') || die 'Cannot read the domain settings from running Caddy.'
  [[ "$actual" == "$(printf '%s\n' "$primary" "$aliases")" ]] ||
    die 'Running Caddy domain settings differ from deploy.env. No rules applied.'
}
load_domains() {
  local snapshot
  if sudo test -e "$root/domains"; then
    snapshot=$(sudo cat "$root/domains") || return 1
  else
    # Recovery for an activation made before the domain manifest existed.
    snapshot=$(active_targets) || return 1
    snapshot=$(cut -d: -f1 <<< "$snapshot" | sort -u)
  fi
  mapfile -t domains <<< "$snapshot"
  snapshot=$(domain_set "${domains[@]}") || return 1
  mapfile -t domains <<< "$snapshot"
}
set_resource_names() {
  [[ "$token" =~ ^[a-f0-9]{32}$ ]] || die 'Invalid maintenance ownership token.'
  table="nexa_r0_$token"
  name="nexa-r0-maintenance-$token"
  chain="owner_$token"
}
load_resources() {
  token=$(sudo cat "$root/owner")
  set_resource_names
}
check_container_owner() {
  local owner
  owner=$(sudo docker inspect --format '{{index .Config.Labels "org.nexa.r0-maintenance"}}' "$name")
  [[ "$owner" == "$token" ]] || die 'Maintenance container ownership does not match.'
}
check_table_owner() {
  sudo nft list chain inet "$table" "$chain" >/dev/null ||
    die 'Maintenance table ownership does not match.'
}
clean_resources() {
  local tables containers
  tables=$(sudo nft list tables) || die 'Cannot determine whether maintenance rules are active.'
  if grep -Fxq "table inet $table" <<< "$tables"; then
    die 'The maintenance table is active. Use off after health and reconciliation checks.'
  fi
  containers=$(sudo docker ps -a --filter "label=org.nexa.r0-maintenance=$token" --format '{{.Names}}') ||
    die 'Cannot inspect Docker. Keep maintenance state for recovery.'
  if [[ -n "$containers" ]]; then
    [[ "$containers" == "$name" ]] || die 'Unexpected containers carry the maintenance label.'
    check_container_owner
    sudo docker stop "$name" >/dev/null
    sudo docker rm "$name" >/dev/null
  fi
  sudo rm -f -- "$root/Caddyfile" "$root/edge.nft" "$root/domains" "$root/owner"
  sudo rmdir -- "$root"
}
maintenance() {
  local url="$1" code headers
  headers=$(mktemp)
  code=$(curl -q --noproxy '*' -sS --max-time 10 --dump-header "$headers" --output /dev/null \
    --write-out '%{http_code}' "$@") || { rm -f "$headers"; return 1; }
  if [[ "$code" == 503 ]] && awk '
    { sub(/\r$/, "") }
    /^HTTP\// { status=$2; retry=marker=0 }
    tolower($0) ~ /^retry-after:[[:blank:]]*[1-9][0-9]*[[:space:]]*$/ { retry=1 }
    tolower($0) ~ /^x-nexa-maintenance:[[:blank:]]*r0[[:space:]]*$/ { marker=1 }
    END { exit !(status == 503 && retry && marker) }
  ' "$headers"; then
    rm -f "$headers"
  else
    rm -f "$headers"
    printf "Expected independent Caddy HTTP 503 at %s\n" "$url" >&2
    return 1
  fi
}
activate() {
  local caddy image volume cert key network network_id bridge ssh_port listeners expected host i targets current
  local -a certificates=() keys=()
  (( $# > 0 )) || die 'Usage: on DOMAIN [DOMAIN ...] (reviewed public inventory)'
  command -v curl >/dev/null
  command -v dig >/dev/null || die 'dig is required for DNS validation.'
  expected=$(domain_set "$@") || return 1
  mapfile -t domains <<< "$expected"
  targets=$(confirm_domains "$expected") || return 1
  sudo nft --version >/dev/null
  # The fourth SSH_CONNECTION field is the server-side port of this session.
  if [[ -n ${SSH_CONNECTION:-} ]]; then
    read -r _ _ _ ssh_port <<< "$SSH_CONNECTION"
    case "$ssh_port" in 80|443|18080|18443) die 'The current SSH session uses a maintenance port.' ;; esac
  fi
  listeners=$(sudo ss -H -lntp '( sport = :80 or sport = :443 or sport = :18080 or sport = :18443 )')
  if grep -Eiq 'sshd|dropbear|systemd' <<< "$listeners"; then
    die 'SSH or a socket-activated service uses a maintenance port.'
  fi
  caddy=$(dc ps -q caddy)
  [[ "$caddy" =~ ^[0-9a-f]{12,64}$ ]] || die 'Expected exactly one running Compose Caddy.'
  check_live_domain_config
  image=$(sudo docker inspect --format '{{.Image}}' "$caddy")
  volume=$(sudo docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$caddy")
  [[ "$volume" =~ ^[A-Za-z0-9_.-]+$ ]] || die 'Expected the standard Caddy named volume.'
  for host in "${domains[@]}"; do
    cert=$(dc exec -T caddy find /data/caddy/certificates -type f -name "$host.crt") ||
      die "Cannot locate the managed certificate for $host."
    [[ "$cert" =~ ^/data/caddy/certificates/[A-Za-z0-9_./-]+[.]crt$ ]] ||
      die "Expected exactly one managed certificate for $host."
    key="${cert%.crt}.key"
    dc exec -T caddy test -r "$key" || die "Managed certificate key is unavailable for $host."
    certificates+=("/certs${cert#/data}")
    keys+=("/certs${key#/data}")
  done
  network=$(sudo docker inspect --format '{{range $key,$value := .NetworkSettings.Networks}}{{println $key}}{{end}}' "$caddy")
  [[ "$network" =~ ^[A-Za-z0-9_.-]+$ ]] || die 'Expected one Compose edge network.'
  test "$(sudo docker network inspect --format '{{.Driver}}' "$network")" = bridge
  bridge=$(sudo docker network inspect --format '{{index .Options "com.docker.network.bridge.name"}}' "$network")
  if [[ -z "$bridge" || "$bridge" == '<no value>' ]]; then
    network_id=$(sudo docker network inspect --format '{{.Id}}' "$network")
    [[ "$network_id" =~ ^[a-f0-9]{64}$ ]] || die 'Invalid Docker network ID.'
    bridge="br-${network_id:0:12}"
  fi
  [[ "$bridge" =~ ^[A-Za-z0-9_.-]{1,15}$ ]] || die 'Invalid Docker bridge name.'
  ip link show dev "$bridge" >/dev/null
  test -z "$(sudo ss -H -lnt '( sport = :18080 or sport = :18443 )')" ||
    die 'Maintenance listener ports are already in use.'
  token=$(tr -d '-' < /proc/sys/kernel/random/uuid)
  set_resource_names
  sudo mkdir -m 0700 -- "$root" || die 'Maintenance state already exists. Inspect it using status.'
  printf '%s\n' "$token" | sudo tee "$root/owner" >/dev/null
  printf '%s\n' "$expected" | sudo tee "$root/domains" >/dev/null
  {
    cat <<'CADDY'
{
  admin off
  auto_https off
  servers {
    protocols h1 h2
  }
}
http://:18080 {
  header Retry-After 60
  header Cache-Control no-store
  header X-Nexa-Maintenance r0
  respond 503
}
CADDY
    for i in "${!domains[@]}"; do
      cat <<CADDY
https://${domains[i]}:18443 {
  tls ${certificates[i]} ${keys[i]}
  header Retry-After 60
  header Cache-Control no-store
  header X-Nexa-Maintenance r0
  respond 503
}
CADDY
    done
  } | sudo tee "$root/Caddyfile" >/dev/null
  sudo chmod 0600 "$root/Caddyfile"
  sudo tee "$root/edge.nft" >/dev/null <<NFT
table inet $table {
  chain $chain { }
  chain refuse_quic {
    type filter hook prerouting priority -150; policy accept;
    iifname != "lo" fib daddr type local udp dport 443 drop
  }
  chain redirect_public {
    type nat hook prerouting priority -110; policy accept;
    fib daddr type local tcp dport 80 redirect to :18080
    fib daddr type local tcp dport 443 redirect to :18443
  }
  chain redirect_host {
    type nat hook output priority -110; policy accept;
    fib daddr type local tcp dport 80 redirect to :18080
    fib daddr type local tcp dport 443 redirect to :18443
  }
  chain fence_old_proxy {
    type filter hook input priority -10; policy accept;
    iifname != "lo" tcp dport { 80, 443 } drop
    iifname != "lo" tcp dport { 18080, 18443 } ct original proto-dst != { 80, 443 } drop
  }
  chain fence_old_docker {
    type filter hook forward priority -10; policy accept;
    oifname "$bridge" ct direction original ct status dnat meta l4proto tcp ct original proto-dst { 80, 443 } drop
    iifname != "$bridge" oifname "$bridge" tcp dport { 80, 443 } drop
    iifname != "$bridge" oifname "$bridge" udp dport 443 drop
  }
}
NFT
  sudo nft -c -f "$root/edge.nft"
  # The packaged Caddy executable carries this file capability even on high ports.
  sudo docker run -d --name "$name" --label "org.nexa.r0-maintenance=$token" --network host --read-only \
    --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges \
    --tmpfs /config --tmpfs /data \
    --mount "type=volume,source=$volume,target=/certs,readonly" \
    --mount "type=bind,source=$root/Caddyfile,target=/etc/caddy/Caddyfile,readonly" \
    "$image" caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
  host=${domains[0]}
  for i in {1..15}; do
    if curl -q --noproxy '*' -s --max-time 3 --connect-to "$host:443:127.0.0.1:18443" \
        -o /dev/null "https://$host/"; then break; fi
    sleep 1
  done
  local_probes || die 'TLS/503 preflight failed. The ingress rules were not applied.'
  current=$(confirm_domains "$expected") || return 1
  [[ "$current" == "$targets" ]] || die 'DNS addresses changed during preflight. No rules applied.'
  check_live_domain_config
  # Atomic, scoped; persists across Caddy/Compose recreation, but not a host/nftables restart.
  sudo nft -f "$root/edge.nft"
  verified_public_probes "$targets" || die 'Public probe failed. Keep the active rules and inspect status before upgrading.'
}
local_probes() {
  local host failed=0
  for host in "${domains[@]}"; do
    maintenance "https://$host/" --connect-to "$host:443:127.0.0.1:18443" || failed=1
  done
  return "$failed"
}
public_probes() {
  local target host address failed=0
  local fake=00000000-0000-0000-0000-000000000000
  local -a bind
  while IFS= read -r target; do
    host=${target%%:*}
    address=${target#*:443:}
    bind=(--resolve "$target")
    maintenance "http://$host/" --resolve "$host:80:$address" || failed=1
    maintenance "https://$host/" "${bind[@]}" || failed=1
    # HEAD does not submit a provider event.
    maintenance "https://$host/telegram/webhook/$fake" "${bind[@]}" --head || failed=1
    maintenance "https://$host/payments/webhook/tonpays/$fake" "${bind[@]}" --head || failed=1
    maintenance "https://$host/payments/return/centralpay/$fake" "${bind[@]}" --head || failed=1
  done <<< "$1"
  return "$failed"
}
confirm_probe_targets() {
  local current
  current=$(public_targets) || return 1
  [[ "$current" == "$1" ]] || {
    printf 'DNS addresses changed during the public check. Verify the new targets before continuing.\n' >&2
    return 1
  }
}
verified_public_probes() {
  local failed=0
  public_probes "$1" || failed=1
  confirm_probe_targets "$1" || failed=1
  return "$failed"
}
probe() {
  local targets
  load_resources
  check_table_owner
  check_container_owner
  load_domains
  targets=$(public_targets) || return 1
  verified_public_probes "$targets"
}
probe_external() {
  local expected targets
  (( $# > 0 )) || die 'Usage: probe-external DOMAIN [DOMAIN ...]'
  expected=$(domain_set "$@") || return 1
  mapfile -t domains <<< "$expected"
  targets=$(public_targets) || return 1
  verified_public_probes "$targets"
}
public_targets() {
  local host addresses
  for host in "${domains[@]}"; do
    addresses=$(dns_addresses "$host") || return 1
    [[ -n "$addresses" ]] || die "No public address for $host."
    targets_for_host "$host" "$addresses"
  done
}
check_reopened() {
  local target
  while IFS= read -r target; do
    curl -q --noproxy '*' -fsS --max-time 10 --resolve "$target" \
      "https://${target%%:*}/" >/dev/null || return 1
  done <<< "$1"
}
botctl_status_compat() {
  local output result=0
  output=$(sudo botctl status 2>&1) || result=$?
  printf '%s\n' "$output"
  (( result == 0 )) && return 0
  # Older status diagnostics can fail to parse Compose JSON even when ready.
  # Keep the independent version, container, migration and Telegram gates.
  [[ "$result" == 1 ]] &&
    grep -Eq '(^ready$|^readiness: ready$)' <<< "$output" &&
    grep -Eq 'docker compose config did not produce a document this script can read|^json\.decoder\.JSONDecodeError:' <<< "$output" &&
    ! grep -Eq 'NOT READY|DIVERGENCE:' <<< "$output"
}
health() {
  local version="$1" role ids id expected state tg
  case "$version" in
    v1.10.0) expected=current ;;
    v1.9.0) expected='current|ahead' ;;
    *) die 'Usage: health v1.9.0|v1.10.0' ;;
  esac
  sudo botctl version
  sudo grep -Fxq "$version" /var/lib/nexa/current
  botctl_status_compat || die 'botctl status did not confirm readiness.'
  for role in postgres backup-verify redis api worker monitor provisioner assistant recovery caddy; do
    ids=$(dc ps -q "$role")
    [[ -n "$ids" ]] || die "$role is absent"
    for id in $ids; do
      state=$(sudo docker inspect --format '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id")
      [[ "$state" == running/healthy ]] || die "$role: $state"
      printf '%s %s\n' "$role" "$state"
    done
  done
  ids=$(dc ps -a -q web-assets)
  [[ "$ids" =~ ^[0-9a-f]{12,64}$ ]]
  [[ "$(sudo docker inspect --format '{{.State.Status}}/{{.State.ExitCode}}' "$ids")" == exited/0 ]]
  dc exec -T api node dist/infrastructure/persistence/migrate.js --check | grep -Ex "$expected"
  tg=$(sudo botctl telegram status)
  printf '%s\n' "$tg"
  grep -Fxq ready <<< "$tg"
}
reconcile() {
  local inventory="$1" report="$2" ids
  [[ -f "$inventory" ]] || die 'Use payments-drained.tsv or payments-before.tsv from the reviewed script.'
  [[ ! -e "$report" ]] || die 'Choose a new private report filename.'
  ids=$(mktemp)
  cut -f1 "$inventory" | sort -u > "$ids"
  if grep -Eqv '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' "$ids"; then
    rm -f "$ids"
    die 'Invalid payment ID in inventory.'
  fi
  {
    printf 'WITH ids(id) AS (SELECT unnest(ARRAY[\n'
    sed "s/.*/'&',/" "$ids" | sed '$s/,$//'
    cat <<'SQL'
]::uuid[]))
SELECT ids.id,p.tenant_id,p.code,p.state,p.gateway_provider,p.amount,p.currency,
       o.state AS order_state,i.creation_state,i.provider_invoice_id,i.provider_charge_id,
       i.last_inquiry_at,i.provider_paid,i.outcome,i.next_inquiry_at,
       w.entries,w.credits,w.debits
FROM ids
LEFT JOIN public.payments p ON p.id=ids.id
LEFT JOIN public.gateway_invoices i ON i.tenant_id=p.tenant_id AND i.payment_id=p.id
LEFT JOIN public.orders o ON o.tenant_id=p.tenant_id AND o.id=p.order_id
LEFT JOIN LATERAL (
  SELECT count(*) AS entries,coalesce(sum(amount) FILTER (WHERE direction='CREDIT'),0) AS credits,
         coalesce(sum(amount) FILTER (WHERE direction='DEBIT'),0) AS debits
  FROM public.wallet_entries w WHERE w.tenant_id=p.tenant_id AND w.payment_id=p.id
) w ON true
ORDER BY ids.id;
SQL
  } | pg -F $'\t' > "$report"
  rm -f "$ids"
  printf 'Private report: %s\n' "$report"
}
verify_review() {
  local inventory="$1" review="$2"
  # TSV: payment_id, MATCHED or MANUAL_REVIEW, private evidence/task reference.
  awk -F '\t' '
    FILENAME==ARGV[1] { ids[$1]=1; next }
    NF!=3 || !($1 in ids) || ($2!="MATCHED" && $2!="MANUAL_REVIEW") || $3~/^[[:space:]]*$/ || seen[$1]++ { bad=1 }
    END { for (id in ids) if (!seen[id]) bad=1; exit bad }
  ' "$inventory" "$review" || die 'Each inventory ID needs one disposition and evidence reference.'
}
deactivate() {
  local version="$1" targets answer
  if [[ "$version" == v1.10.0 ]]; then
    [[ "$#" -eq 3 ]] || die 'Usage: off v1.10.0 INVENTORY REVIEW.tsv'
    verify_review "$2" "$3"
  fi
  health "$version"
  read -r -p 'Journal/result checked, reconciliation signed off and approved to reopen? [type YES] ' answer
  [[ "$answer" == YES ]]
  load_resources
  check_table_owner
  check_container_owner
  load_domains
  targets=$(public_targets) || die 'Cannot verify public DNS. The ingress rules remain active.'
  sudo nft delete table inet "$table"
  if ! check_reopened "$targets" || ! confirm_probe_targets "$targets"; then
    if ! sudo nft -f "$root/edge.nft"; then
      die "Public origin check failed. Ingress protection was NOT restored. Keep recovery files in $root and inspect status immediately."
    fi
    printf 'Ingress protection restored: the maintenance rules are active.\n' >&2
    if local_probes; then
      printf 'Temporary Caddy returned HTTP 503 on the local probe.\n' >&2
    else
      printf 'Temporary Caddy HTTP 503 was not verified on the local probe.\n' >&2
    fi
    die 'Public origin check failed. Keep maintenance resources and inspect routing before continuing.'
  fi
  clean_resources
  printf 'Public origin reopened.\n'
}
case "$*" in '') die 'Commands: on DOMAIN... | probe | probe-external DOMAIN... | health VERSION | reconcile INVENTORY REPORT | verify-review INVENTORY REVIEW.tsv | status | cleanup | off VERSION [INVENTORY REVIEW.tsv]' ;; esac
action="$1"; shift
case "$action" in
  on) activate "$@" ;;
  probe) probe "$@" ;;
  probe-external) probe_external "$@" ;;
  health) health "$@" ;;
  reconcile) reconcile "$@" ;;
  verify-review) verify_review "$@" ;;
  status)
    load_resources
    sudo nft list table inet "$table" || true
    sudo docker ps -a --filter "label=org.nexa.r0-maintenance=$token"
    ;;
  cleanup) load_resources; clean_resources ;;
  off) deactivate "$@" ;;
  *) die "Unknown command: $action" ;;
esac
