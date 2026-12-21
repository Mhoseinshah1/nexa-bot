"""Adapt the repository pilot in an isolated checkout. No production files or credentials."""
from pathlib import Path
import subprocess

SHA = "0204df4fccfe5a9da8ce8cb2c10ad9c78da5e7d3"
if subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip() != SHA:
    raise SystemExit("Incorrect isolated source SHA")

def update(name, changes):
    path = Path("scripts/load") / name
    data = path.read_text()
    for old, new in changes:
        if data.count(old) != 1:
            raise SystemExit(f"Unexpected source shape in {name}")
        data = data.replace(old, new, 1)
    path.write_text(data)

update("installed-pilot-assistant.mjs", [
    ("{ image, env, stubPath }", "{ image, env, stubPath, role = 'assistant' }"),
    ("`nexa-test-pilot-${randomUUID()}`", "`nexa-memory-v113-${role}-${randomUUID()}`"),
    ("ASSISTANT_HEARTBEAT_PATH:", "PROVISIONER_HEARTBEAT_PATH: '/tmp/pilot-provisioner.heartbeat',\n        ASSISTANT_HEARTBEAT_PATH:"),
    ("          '--name',", "          '--label',\n          'org.nexa.fixture=vm-memory-v113',\n          '--name',"),
    ("          '1g',\n          '--memory-swap',\n          '1g',", "          '512m',\n          '--memory-swap',\n          '512m',"),
    ("          'dist/main.assistant.js',", "          `dist/main.${role}.js`,"),
    ("test -s /tmp/nexa-assistant.heartbeat", "test -s ${role === 'assistant' ? '/tmp/nexa-assistant.heartbeat' : '/tmp/pilot-provisioner.heartbeat'}"),
    ("grep -qa 'dist/main.assistant.js'", "grep -qa 'dist/main.${role}.js'"),
    ("1_073_741_824, 'enforced cgroup cap must be 1 GiB'", "536_870_912, 'enforced cgroup cap must be 512 MiB'"),
    ("peakBytes < limitBytes", "peakBytes <= limitBytes * 0.85"),
    ("import assert from 'node:assert/strict';", """import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';"""),
    ("    async finish() {", """    async finish() {
      if (process.env.NEXA_MEMORY_CGROUP) {
        const pid = await capture('inspect', '-f', '{{.State.Pid}}', name);
        assert.match(pid, /^[1-9][0-9]*$/u);
        const placement = readFileSync('/proc/' + pid + '/cgroup', 'utf8').trim();
        assert(placement.startsWith('0::' + process.env.NEXA_MEMORY_CGROUP + '/'));
        appendFileSync(process.env.NEXA_MEMORY_CGROUP_LOG, role + ' ' + placement + '\\n');
      }"""),
])
update("support-assistant-stub.mjs", [
    ("url.protocol === 'http:' && url.hostname === '127.0.0.1'",
     "url.protocol === 'http:' && (url.hostname === '127.0.0.1' || (process.env.LOAD_PILOT_COMMERCE === '1' && url.hostname === '127.0.0.2'))"),
])
update("run.mjs", [
    ("timeout: 60_000,\n        env: { ...baseEnv, PANEL_HTTP_ALLOW_LOOPBACK: 'true', LOAD_PILOT_COMMERCE: '1' },",
     """timeout: 180_000,
        env: { ...baseEnv, PANEL_HTTP_ALLOW_LOOPBACK: 'true', LOAD_PILOT_COMMERCE: '1',
          NEXA_LAB_REPORT: outDir, NEXA_LAB_IMAGE: process.env.LOAD_PILOT_ASSISTANT_IMAGE,
          NEXA_LAB_RESTORE_SIGNAL: process.env.NEXA_LAB_RESTORE_SIGNAL,
          NEXA_MEMORY_CGROUP: process.env.NEXA_MEMORY_CGROUP,
          NEXA_MEMORY_CGROUP_LOG: process.env.NEXA_MEMORY_CGROUP_LOG },"""),
    ("        verifyPilotCommerce(),", """        verifyPilotCommerce(),
        ...(pilotAssistant === null ? [] : [(async () => {
          const marker = process.env.NEXA_LAB_RESTORE_SIGNAL + '.passed';
          for (let second = 0; second < 225; second++) {
            if (existsSync(marker)) return;
            await sleep(1000);
          }
          throw new Error('Backup Verify did not finish during the mixed workload');
        })()]),"""),
])
path = Path("scripts/load/run.mjs")
assert "existsSync" in path.read_text().split(" from 'node:fs'")[0]
update("installed-pilot-commerce.mts", [
    ("import assert from 'node:assert/strict';", """import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createInstalledPilotAssistant } from './installed-pilot-assistant.mjs';"""),
    ("try {\n  assert.equal(await container.database.scopeEnforcement()", """const image = process.env.NEXA_LAB_IMAGE;
const signal = process.env.NEXA_LAB_RESTORE_SIGNAL;
assert(image && signal && process.env.NEXA_LAB_REPORT);
const runtime = createInstalledPilotAssistant({ image, role: 'provisioner', env: { ...process.env },
  stubPath: resolve('scripts/load/support-assistant-stub.mjs') });
try {
  assert.equal(await container.database.scopeEnforcement()"""),
    ("  const resolved = await container.customers.resolveFromUpdate", """  const orders = [];
  for (let i=0; i<12; i++) {
    const resolved = await container.customers.resolveFromUpdate"""),
    ("telegramUserId: '910910',", "telegramUserId: String(910910 + i),"),
    ("from: { id: 910910,", "from: { id: 910910 + i,"),
    ("  await container.provisionerLoop.tick();", """    orders.push(confirmed.id);
  }
  writeFileSync(signal, 'restore\\n', { flag:'wx' });
  const child = runtime.start();
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);"""),
    ("""  const service = await withDatabaseScope(scope, () => services.findByOrderId(scope, confirmed.id));
  assert.equal(service?.state, 'ACTIVE');
  assert.equal(service.deliveryState, 'DELIVERED');
  assert.equal(service.deliveryAttempts, 1);""", """  let delivered = 0;
  let count = 0;
  for (; count < 120; count++) {
    delivered = 0;
    for (const id of orders) {
      const service = await withDatabaseScope(scope, () => services.findByOrderId(scope, id));
      if (service?.state === 'ACTIVE' && service.deliveryState === 'DELIVERED') {
        assert.equal(service.deliveryAttempts, 1);
        delivered++;
      }
    }
    if (delivered === orders.length) break;
    assert.equal(child.exitCode, null, 'Provisioner exited before the queue drained');
    await sleep(1000);
  }
  assert.equal(delivered, orders.length, 'Provisioning queue did not drain');
  const metrics = await runtime.finish();
  writeFileSync(resolve(process.env.NEXA_LAB_REPORT, 'installed-provisioner.json'),
    JSON.stringify({ ...metrics, queued: orders.length, delivered, remaining: orders.length - delivered }, null, 2));"""),
    ("    1,\n  );\n} finally {", "    orders.length,\n  );\n} finally {\n  await runtime.remove();"),
])
p = Path("scripts/load/installed-pilot-commerce.mts")
s = p.read_text()
for key in ["installed-pilot-customer", "installed-pilot-draft", "installed-pilot-confirm",
            "installed-pilot-credit", "installed-pilot-pay"]:
    old = "'" + key + "'"
    assert s.count(old) == 1
    s = s.replace(old, "`" + key + "-${i}`")
p.write_text(s)

update("installed-pilot.sh", [
    ('docker run -d --name "$postgres"', 'docker run -d --label org.nexa.fixture=vm-memory-v113 --name "$postgres"'),
    ('docker run -d --name "$redis"', 'docker run -d --label org.nexa.fixture=vm-memory-v113 --name "$redis"'),
    ('--duration 180', '--duration 225'),
])
