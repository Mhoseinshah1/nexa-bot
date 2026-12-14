import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [outDir, tenants, ...profiles] = process.argv.slice(2);
const read = (profile, concurrency) => {
  const path = join(outDir, `${profile}-c${concurrency}-t${tenants}`, 'results.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
};
const f = (value) => (Number.isFinite(value) ? Number(value.toFixed(2)) : 'n/a');
const change = (value, baseline) =>
  Number.isFinite(value) && Number.isFinite(baseline) && baseline > 0
    ? (value / baseline - 1) * 100
    : null;
const notificationP95 = ({ assistantLoad: support }) =>
  support.notificationLagMs.count === support.notificationIntents
    ? support.notificationLagMs.p95
    : null;
const completeTenant = (tenant) => tenant.claimed === tenant.requested && tenant.claimed > 0;
const stallChange = (current, baseline) => {
  const controls = baseline.assistantLoad.perTenant;
  const affected = current.assistantLoad.perTenant.filter(
    (tenant) => tenant.fixtureTenant !== current.assistantLoad.stalledTenant,
  );
  const changes = affected.map((tenant) => {
    const control = controls.find(({ fixtureTenant }) => fixtureTenant === tenant.fixtureTenant);
    if (!control || !completeTenant(control) || !completeTenant(tenant)) return null;
    return change(tenant.claimWaitMs.p95, control.claimWaitMs.p95);
  });
  return changes.length && changes.every(Number.isFinite) ? Math.max(...changes) : null;
};

console.log(`# Synthetic assistant capacity, ${tenants} tenants`);
console.log(
  '\nC=1 is the paired latency baseline in each profile. Percentages are relative changes. ' +
    'Notification p95 requires the whole cohort inside the traffic window. ' +
    'Stall impact is the greatest healthy-tenant p95 increase against equal demand at the same concurrency. ' +
    'The report withholds it while a healthy cohort still has jobs awaiting their first claim.',
);
console.log(
  '\nThis text benchmark screens the 10% commerce and notification p95 targets, the .9 equal-demand Jain target, ' +
    'the 20% stall target and zero duplicate rows. The synthetic burst has no validated Z0 peak or image traffic.',
);
console.log(
  '\n| profile | C | commerce requests / errors | commerce p95 ms / change % | notices accepted | notification p95 ms / change % | support jobs claimed / offered | jobs/min | Jain | worst tenant p95 ms | healthy stall increase % | duplicate rows | assistant RSS MiB | screen |',
);
console.log(
  '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
);
const details = [];
for (const profile of profiles) {
  const baseline = read(profile, 1);
  for (const concurrency of [1, 2, 4, 8]) {
    const row = read(profile, concurrency);
    if (!row) {
      console.log(`| ${profile} | ${concurrency} | missing measurement |`);
      continue;
    }
    const { assistantLoad: support, webhook, resources } = row;
    const commerceDelta = baseline
      ? change(webhook.latencyMs.p95, baseline.webhook.latencyMs.p95)
      : null;
    const noticeP95 = notificationP95(row);
    const noticeDelta = baseline ? change(noticeP95, notificationP95(baseline)) : null;
    const equalControl = profile === 'stalled' ? read('equal', concurrency) : null;
    const stallDelta = equalControl ? stallChange(row, equalControl) : null;
    const p95s = support.perTenant.map((tenant) => tenant.claimWaitMs.p95).filter(Number.isFinite);
    const claimed = support.perTenant.reduce((total, tenant) => total + tenant.claimed, 0);
    const screen = [];
    if (commerceDelta === null || noticeDelta === null) screen.push('paired latency incomplete');
    if (commerceDelta > 10) screen.push('commerce regression');
    if (noticeDelta > 10) screen.push('notification regression');
    if (profile === 'equal' && !(support.jainClaimFraction >= 0.9))
      screen.push('fairness below target');
    if (profile === 'stalled' && stallDelta === null) screen.push('stall comparison incomplete');
    if (stallDelta > 20) screen.push('stall isolation above target');
    if (support.outbound.duplicates !== 0) screen.push('duplicate replies');
    console.log(
      `| ${profile} | ${concurrency} | ${webhook.requests} / ${webhook.errors} | ${f(webhook.latencyMs.p95)} / ${f(commerceDelta)} | ` +
        `${support.notificationLagMs.count}/${support.notificationIntents} | ${f(noticeP95)} / ${f(noticeDelta)} | ` +
        `${claimed}/${support.ingress.requests} | ${f(support.finishedPerMinute)} | ${f(support.jainClaimFraction)} | ${f(Math.max(...p95s))} | ` +
        `${f(stallDelta)} | ${support.outbound.duplicates} | ${f(resources.assistant.rssMiB.max)} | ${screen.join(', ') || 'no flagged screen result'} |`,
    );
    details.push({ row, support });
  }
}

for (const { row, support } of details) {
  console.log(`\n## ${row.label}`);
  console.log(
    `\nAssistant CPU p95 ${f(row.resources.assistant.cpuPctOfOneCore.p95)}% of one core. ` +
      `PostgreSQL CPU p95 ${f(row.resources.postgres.cpuPctOfOneCore.p95)}% of one core. ` +
      `PostgreSQL connections p95 ${f(row.database.backends.p95)}. ` +
      `Notification cutoff pending ${support.notificationCohort.pendingAtCutoff}, failed ${support.notificationCohort.failedInWindow}.\n`,
  );
  for (const role of ['api', 'assistant']) {
    const pool = row.database.poolFromInsideTheProcesses[role];
    if (pool) {
      console.log(
        `${role} pool: ${pool.acquires} checkouts, ${f(pool.queuedShare * 100)}% queued, ` +
          `${f(pool.acquireMeanMs)} ms mean checkout wait.`,
      );
    }
  }
  console.log();
  console.log('| fixture tenant | offered | claimed | finished | queue p50 ms | queue p95 ms |');
  console.log('| ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const tenant of support.perTenant) {
    console.log(
      `| ${tenant.fixtureTenant} | ${tenant.requested} | ${tenant.claimed} | ${tenant.finished} | ${f(tenant.claimWaitMs.p50)} | ${f(tenant.claimWaitMs.p95)} |`,
    );
  }
}
