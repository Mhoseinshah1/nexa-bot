#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
here=$(cd -- "$(dirname -- "$0")" && pwd)
path=/nexamemory.slice
report=$RUNNER_TEMP/nexa-arm64-report
archive=$RUNNER_TEMP/nexa-arm64-passing
test ! -e "$report"
test ! -e "$archive"
events=/sys/fs/cgroup$path/memory.events
cp "$events" "$RUNNER_TEMP/nexa-memory-events.before"
sudo systemd-run --wait --pipe --collect --unit=nexa-arm64-memory-v113 \
  --slice=nexamemory.slice --uid="$(id -u)" --gid="$(id -g)" \
  --setenv=HOME="$HOME" --setenv=PATH="$PATH" \
  --setenv=NEXA_MEMORY_CGROUP="$path" \
  --setenv=GITHUB_ACTIONS=true --setenv=RUNNER_ENVIRONMENT=github-hosted \
  bash "$here/run-vm-phase1.sh" "$report" 750000
peak=$(cat /sys/fs/cgroup$path/memory.peak)
[[ "$peak" =~ ^[0-9]+$ && "$peak" -gt 0 && "$peak" -le 8589934592 ]]
cat "$events"
diff -u <(awk '$1 ~ /^oom/ {print}' "$RUNNER_TEMP/nexa-memory-events.before") \
        <(awk '$1 ~ /^oom/ {print}' "$events")
grep -Fxq 'Synthetic ARM64 cgroup acceptance passed: 512/512/1280 MiB' "$report/memory-go.txt"
mkdir -p "$archive"
cp "$report"/{installed-assistant.json,installed-provisioner.json,backup-memory.log,cgroup-placement.log,memory-go.txt} "$archive/"
{
  uname -m
  docker info --format 'Docker cgroups: {{.CgroupDriver}} v{{.CgroupVersion}}'
  df -h "$RUNNER_TEMP" /var/lib/docker
  printf 'sampled parent cgroup %s\n' "$path"
  for key in memory.max memory.swap.max memory.peak cpu.max memory.events; do
    printf '%s\n' "$key"
    cat "/sys/fs/cgroup$path/$key"
  done
  printf 'parent OOM counters unchanged\n'
} > "$archive/parent-cgroup.txt"
cat "$archive/parent-cgroup.txt"
cat "$archive/cgroup-placement.log"
