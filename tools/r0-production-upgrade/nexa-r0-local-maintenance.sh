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
read_domain() {
  domain=$(sudo sed -n 's/^NEXA_DOMAIN=//p' /etc/nexa/deploy.env)
  [[ "$domain" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*[.][a-zA-Z]{2,}$ ]] || die 'Expected a single primary DNS name.'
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
  sudo rm -f -- "$root/Caddyfile" "$root/edge.nft" "$root/owner"
  sudo rmdir -- "$root"
}
maintenance() {
  local url="$1" code headers
  headers=$(mktemp)
  code=$(curl -sS --max-time 10 --dump-header "$headers" --output /dev/null \
    --write-out '%{http_code}' "$@" 2>/dev/null) || { rm -f "$headers"; return 1; }
  if [[ "$code" == 503 ]] && grep -iq '^retry-after:[[:space:]]*' "$headers" &&
    grep -iq '^x-nexa-maintenance:[[:space:]]*r0' "$headers"; then
    rm -f "$headers"
  else
    rm -f "$headers"
    printf "Expected independent Caddy HTTP 503 at %s\n" "$url" >&2
    return 1
  fi
}
activate() {
  local caddy image volume cert key network network_id bridge ssh_port listeners
  command -v curl >/dev/null
  sudo nft --version >/dev/null
  read_domain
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
  image=$(sudo docker inspect --format '{{.Image}}' "$caddy")
  volume=$(sudo docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$caddy")
  [[ "$volume" =~ ^[A-Za-z0-9_.-]+$ ]] || die 'Expected the standard Caddy named volume.'
  cert=$(dc exec -T caddy find /data/caddy/certificates -type f -name "$domain.crt")
  [[ "$cert" =~ ^/data/caddy/certificates/[A-Za-z0-9_./-]+[.]crt$ ]] || die 'No single managed certificate found.'
  key="$(dirname "$cert")/$domain.key"
  dc exec -T caddy test -r "$key"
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
  sudo tee "$root/Caddyfile" >/dev/null <<CADDY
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
https://$domain:18443 {
  tls /certs$(printf '%s' "$cert" | cut -c6-) /certs$(printf '%s' "$key" | cut -c6-)
  header Retry-After 60
  header Cache-Control no-store
  header X-Nexa-Maintenance r0
  respond 503
}
CADDY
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
  }
}
NFT
  sudo nft -c -f "$root/edge.nft"
  sudo docker run -d --name "$name" --label "org.nexa.r0-maintenance=$token" --network host --read-only \
    --cap-drop ALL --security-opt no-new-privileges \
    --tmpfs /config --tmpfs /data \
    --mount "type=volume,source=$volume,target=/certs,readonly" \
    --mount "type=bind,source=$root/Caddyfile,target=/etc/caddy/Caddyfile,readonly" \
    "$image" caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
  for i in {1..15}; do
    if curl -sS --max-time 3 --connect-to "$domain:443:127.0.0.1:18443" \
        -o /dev/null "https://$domain/"; then break; fi
    sleep 1
  done
  maintenance "https://$domain/" --connect-to "$domain:443:127.0.0.1:18443"
  # Atomic, scoped; persists across Caddy/Compose recreation, but not a host/nftables restart.
  sudo nft -f "$root/edge.nft"
  probe
}
probe() {
  local fake=00000000-0000-0000-0000-000000000000
  read_domain
  maintenance "https://$domain/"
  # HEAD avoids submitting a real provider event; these rules apply to every HTTP method.
  maintenance "https://$domain/telegram/webhook/$fake" --head
  maintenance "https://$domain/payments/webhook/tonpays/$fake" --head
  maintenance "https://$domain/payments/return/centralpay/$fake"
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
  sudo botctl status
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
  local version="$1"
  if [[ "$version" == v1.10.0 ]]; then
    [[ "$#" -eq 3 ]] || die 'Usage: off v1.10.0 INVENTORY REVIEW.tsv'
    verify_review "$2" "$3"
  fi
  health "$version"
  read -r -p 'Journal/result checked, reconciliation signed off and approved to reopen? [type YES] ' answer
  [[ "$answer" == YES ]]
  read_domain
  load_resources
  check_table_owner
  check_container_owner
  sudo nft delete table inet "$table"
  if ! curl -fsS --max-time 10 "https://$domain/" >/dev/null; then
    if ! sudo nft -f "$root/edge.nft"; then
      die "Public origin check failed. Ingress protection was NOT restored. Keep recovery files in $root and inspect status immediately."
    fi
    printf 'Ingress protection restored: the maintenance rules are active.\n' >&2
    if maintenance "https://$domain/" --connect-to "$domain:443:127.0.0.1:18443"; then
      printf 'Temporary Caddy returned HTTP 503 on the local probe.\n' >&2
    else
      printf 'Temporary Caddy HTTP 503 was not verified on the local probe.\n' >&2
    fi
    die 'Public origin check failed. Keep maintenance resources and inspect routing before continuing.'
  fi
  clean_resources
  printf 'Public origin reopened.\n'
}
case "$*" in '') die 'Commands: on | probe | health VERSION | reconcile INVENTORY REPORT | verify-review INVENTORY REVIEW.tsv | status | cleanup | off VERSION [INVENTORY REVIEW.tsv]' ;; esac
action="$1"; shift
case "$action" in
  on) activate "$@" ;;
  probe) probe "$@" ;;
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
