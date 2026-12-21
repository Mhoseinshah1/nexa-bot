#!/usr/bin/env bash
# Run only on a fresh, disposable GitHub-hosted runner.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
[[ "$GITHUB_REPOSITORY" == Mhoseinshah1/nexa-bot ]]
[[ "$GITHUB_REF" == refs/heads/test/arm64-memory-v113-20261221 ]]
[[ "$(uname -m)" == aarch64 && "$(getconf _NPROCESSORS_ONLN)" == 4 ]]
[[ "$(stat -fc '%T' /sys/fs/cgroup)" == cgroup2fs ]]
docker info --format 'Docker cgroups before: {{.CgroupDriver}} v{{.CgroupVersion}}'
test -z "$(docker ps -aq)"
df -h "$RUNNER_TEMP" /var/lib/docker
awk 'NR>1 && $4<10485760 {bad=1} END{exit !!bad}' < <(df -Pk "$RUNNER_TEMP" /var/lib/docker)
awk '/^MemAvailable:/{ok=$2>=9437184; print} END{exit !ok}' /proc/meminfo

sudo tee /etc/systemd/system/nexamemory.slice >/dev/null <<'UNIT'
[Unit]
Description=NEXA synthetic ARM64 memory budget
[Slice]
MemoryAccounting=yes
MemoryMax=8G
MemorySwapMax=0
CPUAccounting=yes
CPUQuota=400%
UNIT
sudo install -d /etc/systemd/system/docker.service.d /etc/docker
sudo tee /etc/systemd/system/docker.service.d/nexa-memory-fixture.conf >/dev/null <<'UNIT'
[Service]
Slice=nexamemory.slice
UNIT
sudo python3 - <<'PY'
import json
from pathlib import Path
p = Path('/etc/docker/daemon.json')
v = json.loads(p.read_text()) if p.exists() else {}
options = [o for o in v.get('exec-opts', []) if not o.startswith('native.cgroupdriver=')]
v.update({'cgroup-parent': 'nexamemory.slice', 'exec-opts': options + ['native.cgroupdriver=systemd']})
p.write_text(json.dumps(v, indent=2) + '\n')
PY
sudo dockerd --validate --config-file=/etc/docker/daemon.json
sudo systemctl daemon-reload
sudo systemctl start nexamemory.slice
sudo systemctl restart docker
[[ "$(docker info --format '{{.CgroupDriver}} {{.CgroupVersion}}')" == 'systemd 2' ]]
daemon_pid=$(systemctl show docker -p MainPID --value)
grep -E '^0::/nexamemory.slice/' "/proc/$daemon_pid/cgroup"
[[ "$(cat /sys/fs/cgroup/nexamemory.slice/memory.max)" == 8589934592 ]]
[[ "$(cat /sys/fs/cgroup/nexamemory.slice/memory.swap.max)" == 0 ]]
read -r quota period </sys/fs/cgroup/nexamemory.slice/cpu.max
[[ "$quota" =~ ^[0-9]+$ && "$period" =~ ^[0-9]+$ && "$quota" -eq "$((4*period))" ]]
printf 'effective parent memory=%s swap=%s cpu=%s/%s\n' \
   "$(cat /sys/fs/cgroup/nexamemory.slice/memory.max)" \
   "$(cat /sys/fs/cgroup/nexamemory.slice/memory.swap.max)" "$quota" "$period"
