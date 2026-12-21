#!/usr/bin/env bash
# Execute as an unprivileged user with a local Docker socket on a disposable VM.
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "$0")" && pwd)
report=${1:?Usage: bash run-vm-phase1.sh /absolute/path/to/new-report [synthetic_rows]}
[[ "$report" == /* && ! -e "$report" ]]
rows=${2:-750000}
test ! -e /etc/nexa/deploy.env
test "$(uname -m)" = aarch64
source /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_ID" == 24.04 ]]
[[ $(getconf _NPROCESSORS_ONLN) == 4 ]]
if [[ -n ${NEXA_MEMORY_CGROUP:-} ]]; then
  [[ "$NEXA_MEMORY_CGROUP" == /nexamemory.slice ]]
  [[ "$(cat "/sys/fs/cgroup$NEXA_MEMORY_CGROUP/memory.max")" == 8589934592 ]]
  [[ "$(cat "/sys/fs/cgroup$NEXA_MEMORY_CGROUP/memory.swap.max")" == 0 ]]
  [[ "$(cat /proc/self/cgroup)" == "0::$NEXA_MEMORY_CGROUP/"* ]]
else
  awk '/^MemTotal:/{ok=$2>=7200000 && $2<=9000000} END{exit !ok}' /proc/meminfo
fi
driver=$(docker info --format '{{.CgroupDriver}} {{.CgroupVersion}}')
[[ $driver == 'systemd 2' || $driver == 'cgroupfs 2' ]] || { echo "No enforced Docker cgroup v2: $driver"; exit 65; }
sock=${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}
[[ "$sock" == unix:///* && -S "${sock#unix://}" ]]
# The VM must be reserved for this phase, with no unrelated running containers.
[[ -z $(docker ps -q) ]]
node -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit(major===22&&minor>=11 ? 0 : 1)'
if command -v pnpm >/dev/null && [[ $(pnpm --version) == 10.33.0 ]]; then
  npm_command=(pnpm)
else
  npm_command=(npx --yes --package pnpm@10.33.0 pnpm)
fi
image=ghcr.io/mhoseinshah1/nexa-bot@sha256:e50d68197a31afdabae48c6cea3f17bf317c19d0c4fb96005862b0c106671e4c
base=ghcr.io/mhoseinshah1/nexa-bot@sha256:ed9bfed49022e63a0f6c5cda8d0b4a87f2f7a7ffede1586e799756a2afedf6c0
commit=0204df4fccfe5a9da8ce8cb2c10ad9c78da5e7d3
mkdir -m 700 "$report"
if [[ -n ${NEXA_MEMORY_CGROUP:-} ]]; then
  export NEXA_MEMORY_CGROUP_LOG="$report/cgroup-placement.log"
  printf 'runner %s\n' "$(cat /proc/self/cgroup)" > "$NEXA_MEMORY_CGROUP_LOG"
fi
scratch=$(mktemp -d)
backup_pid=
cleanup() {
  if [[ -n "$backup_pid" ]]; then
    kill "$backup_pid" 2>/dev/null || true
    wait "$backup_pid" 2>/dev/null || true
  fi
  docker ps -aq --filter label=org.nexa.fixture=vm-memory-v113 | xargs -r docker rm -fv >/dev/null
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for ref in "$image" "$base" postgres:16-alpine redis:7-alpine; do
  docker image inspect "$ref" >/dev/null 2>&1 || docker pull "$ref"
done
test "$(docker image inspect "$image" --format '{{.Architecture}} {{index .Config.Labels "org.opencontainers.image.revision"}}')" = "arm64 $commit"
[[ $(docker run --rm --network none --memory 512m --memory-swap 512m --entrypoint cat "$image" /sys/fs/cgroup/memory.max) == 536870912 ]]
if [[ -n ${NEXA_MEMORY_CGROUP:-} ]]; then
  probe=$(docker run --rm --network none --memory 512m --memory-swap 512m --cgroupns host --entrypoint cat "$image" /proc/self/cgroup)
  [[ "$probe" == "0::$NEXA_MEMORY_CGROUP/"* ]]
  printf 'Docker default %s\n' "$probe" >> "$NEXA_MEMORY_CGROUP_LOG"
fi
git init -q "$scratch/source"
cd "$scratch/source"
git fetch --depth 1 https://github.com/Mhoseinshah1/nexa-bot.git "$commit"
git checkout -q --detach FETCH_HEAD
python3 "$here/prepare-vm-workload.py"
# Docker bind-mounts this synthetic stub for the image's non-root UID.
chmod a+r scripts/load/support-assistant-stub.mjs
"${npm_command[@]}" install --frozen-lockfile >"$report/toolchain.log" 2>&1
"${npm_command[@]}" -r --filter '@nexa/api...' build >>"$report/toolchain.log" 2>&1
signal="$scratch/restore"
export NEXA_LAB_RESTORE_SIGNAL="$signal"
NEXA_MEMORY_LAB=synthetic bash "$here/verify-memory.sh" "$rows" >"$report/backup-memory.log" 2>&1 &
backup_pid=$!
for ((i=0;i<600;i++)); do
  [[ ! -e "$signal.prepared" ]] || break
  kill -0 "$backup_pid"
  sleep 1
done
test -e "$signal.prepared"
bash scripts/load/installed-pilot.sh "$image" "$report" >"$report/pilot.log" 2>&1
wait "$backup_pid"
backup_pid=
test -f "$signal.passed"
[[ -z $(docker ps -aq --filter label=org.nexa.fixture=vm-memory-v113) ]]
[[ -z $(docker ps -aq --filter label=org.nexa.fixture=vm-memory-v113-backup) ]]
if docker network inspect nexa-final-memory-verify >/dev/null 2>&1; then
  echo "Synthetic network was not cleaned up" >&2
  exit 1
fi
node --input-type=module - "$report" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
const dir = process.argv[2];
const read = name => JSON.parse(readFileSync(dir + '/' + name, 'utf8'));
const a = read('installed-assistant.json'), p = read('installed-provisioner.json');
for (const r of [a, p]) {
  assert.equal(r.limitBytes, 536870912);
  assert.equal(r.oom, 0);
  assert.equal(r.oomKills, 0);
  assert.equal(r.restartCount, 0);
  assert(r.peakBytes > 0 && r.peakBytes <= r.limitBytes * 0.85);
}
assert.equal(p.queued, 12);
assert.equal(p.delivered, p.queued);
assert.equal(p.remaining, 0);
assert.equal(a.acceptedNotifications, a.offeredNotifications);
assert.equal(a.commerceErrors, 0);
const {assistantLoad} = read('results.json');
assert(assistantLoad.perTenant.length > 0);
for (const tenant of assistantLoad.perTenant) {
  assert.equal(tenant.enqueued, tenant.requested);
  assert.equal(tenant.claimed, tenant.enqueued);
  assert.equal(tenant.finished, tenant.enqueued);
}
writeFileSync(dir + '/memory-go.txt', 'Synthetic ARM64 cgroup acceptance passed: 512/512/1280 MiB\n');
console.log('PASS');
JS
