import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const reviewed = 'e7206ceb5dd639ad0b530ff6495a9255fab43617';
const selfTest = process.argv[2] === '--self-test';
const windowMs = 120_000;
const tehranOffsetMs = 210 * 60_000;
const naive = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?$/;
class CheckFailure extends Error {}
function check(condition, label) {
  if (!condition) throw new CheckFailure(label);
}

const getGit = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

function guardedClient(transport, paths, pace) {
  const counts = { login: 0, individual: 0, rejected: 0 };
  const observations = new Map();
  return {
    counts,
    observations,
    async send(request) {
      const login = request.method === 'POST' && request.path === 'api/admin/token'
        && request.effect === 'READ' && request.body?.kind === 'form';
      const read = request.method === 'GET' && paths.has(request.path)
        && request.effect !== 'WRITE' && request.body === undefined;
      if ((!login && !read) || (login && counts.login >= 4) ||
          (read && counts.individual >= 4)) {
        counts.rejected++;
        throw new CheckFailure('REQUEST_BLOCKED_BEFORE_NETWORK');
      }
      if (login) counts.login++;
      if (read) counts.individual++;
      if (pace) await delay(pace);
      const before = Date.now();
      const response = await transport.send(request);
      const after = Date.now();
      check(response.ok && response.status === 200, login ? 'LOGIN_FAILED' : 'READ_FAILED');
      if (read) {
        const payload = JSON.parse(response.bodyText);
        observations.set(request.path, { before, after, present: Object.hasOwn(payload, 'online_at'),
          raw: payload.online_at });
      }
      return response;
    },
  };
}

async function probe(Adapter, Http, fixture, mode) {
  const base = new URL(fixture.url);
  check((base.protocol === 'https:' || mode === 'self-test') &&
    !base.username && !base.password && !base.search && !base.hash, 'INVALID_PANEL_URL');
  check([fixture.fresh, fixture.active].every(name => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(name))
    && fixture.fresh !== fixture.active, 'INVALID_TEST_ACCOUNT_NAMES');
  const path = name => 'api/user/' + encodeURIComponent(name);
  const target = { baseUrl: base.toString(), activation: {}, credentials: {
    shape: 'USERNAME_PASSWORD', username: fixture.username, password: fixture.password,
  } };
  const transport = new Http({ allowLoopback: mode === 'self-test',
    totalTimeoutMs: 20_000, maxResponseBytes: 512 * 1024, maxRetries: 0 }).forBase(target.baseUrl);
  const guard = guardedClient(transport, new Set([path(fixture.fresh), path(fixture.active)]),
    mode === 'self-test' ? 0 : 1_000);
  if (mode === 'self-test') {
    for (const request of [{method:'GET',path:'api/users'}, {method:'PUT',path:path(fixture.fresh)},
      {method:'DELETE',path:path(fixture.active)}, {method:'POST',path:'api/user'}]) {
      try { await guard.send(request); } catch (error) {
        check(error instanceof CheckFailure && error.message === 'REQUEST_BLOCKED_BEFORE_NETWORK',
          'WRONG_GUARD_FAILURE');
      }
    }
    check(guard.counts.rejected === 4 && guard.counts.individual === 0, 'GUARD_DID_NOT_REFUSE');
    guard.counts.rejected = 0;
  }
  const adapter = new Adapter();
  const read = async name => adapter.readUsage(target, guard, {
    username:name, subscriptionRef:'owner-probe', clientId:'019250ab-cdef-7012-8345-6789abcdef01',
  });
  const fresh = await read(fixture.fresh);
  const freshWire = guard.observations.get(path(fixture.fresh));
  check(freshWire?.present && freshWire.raw === null, 'FRESH_FIELD_NOT_EXPLICIT_NULL');
  check(fresh.ok && fresh.usage.lastSeen.kind === 'NEVER', 'FRESH_ADAPTER_NOT_NEVER');

  const offsets = [];
  let previousBytes;
  let trafficIncreases = 0;
  for (let i = 0; i < 3; i++) {
    if (i && mode !== 'self-test') await delay(30_000);
    const active = await read(fixture.active);
    const observed = guard.observations.get(path(fixture.active));
    check(observed?.present && typeof observed.raw === 'string', 'ACTIVE_TIMESTAMP_MISSING');
    const {raw, before, after} = observed;
    const isNaive = naive.test(raw);
    check(isNaive || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(raw),
      'ACTIVE_TIMESTAMP_SHAPE');
    const utc = Date.parse(isNaive ? raw + 'Z' : raw);
    const near = time => time >= before - windowMs && time <= after + windowMs;
    check(!(isNaive && !near(utc) && near(utc - tehranOffsetMs)), 'TEHRAN_LOCAL_TIMESTAMP');
    check(Number.isFinite(utc) && near(utc), 'UTC_OUTSIDE_WINDOW');
    check(active.ok && active.usage.lastSeen.kind === 'AT' &&
      active.usage.lastSeen.at.getTime() === utc, 'ACTIVE_ADAPTER_MISMATCH');
    if (previousBytes !== undefined && active.usage.usedBytes > previousBytes) trafficIncreases++;
    previousBytes = active.usage.usedBytes;
    offsets.push({format:isNaive ? 'ISO_NAIVE' : 'ISO_ZONED',
      secondsFromRead:Math.round((utc - after) / 1_000)});
  }
  check(trafficIncreases > 0, 'ACTIVE_TRAFFIC_INCREASE_NOT_OBSERVED');
  return { mode, head: reviewed, result: 'READ_ONLY_CHECKS_PASSED',
    fresh: { http:200, explicitNull:true, adapter:'NEVER' },
    active: { http:200, adapter:'AT', offsets, trafficIncreases },
    requests: guard.counts };
}

function fixtureServer(zoneOffset) {
  let traffic = 0;
  return createServer((request, response) => {
    request.resume();
    response.setHeader('content-type','application/json');
    if (request.method === 'POST' && request.url === '/api/admin/token') {
      response.end(JSON.stringify({access_token:'local-fixture-token',token_type:'bearer'}));
    } else if (request.method === 'GET' && ['/api/user/fresh','/api/user/active'].includes(request.url)) {
      const fresh = request.url.endsWith('/fresh');
      const raw = new Date(Date.now() - 3_000 + zoneOffset).toISOString().slice(0, -1) + '123';
      response.end(JSON.stringify({username:fresh?'fresh':'active',status:'active',
        online_at:fresh?null:raw,used_traffic:fresh?0:++traffic,
        data_limit:1_000_000,expire:0}));
    } else { response.writeHead(500).end(); }
  });
}

async function main() {
  check(selfTest || process.argv[2] === '--owner-run', 'MODE_REQUIRED');
  const root = getGit('rev-parse','--show-toplevel');
  check(getGit('rev-parse','HEAD') === reviewed, 'REVIEWED_HEAD_REQUIRED');
  check(getGit('status','--porcelain','--untracked-files=no') === '', 'TRACKED_FILES_MODIFIED');
  const load = path => import(pathToFileURL(join(root, 'apps/api/src', path)).href);
  const [{RickpanelAdapter},{SafeHttpClient}] = await Promise.all([
    load('modules/platform/providers/infrastructure/rickpanel.adapter.ts'),
    load('infrastructure/net/safe-http.ts'),
  ]);
  if (selfTest) {
    for (const zone of [0,tehranOffsetMs]) {
      const server = fixtureServer(zone);
      await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
      try {
        const result = await probe(RickpanelAdapter,SafeHttpClient, {
          url:'http://127.0.0.1:'+server.address().port,
          fresh:'fresh',active:'active',username:'fixture',password:'fixture',
        }, 'self-test');
        check(zone === 0,'TEHRAN_FIXTURE_WRONGLY_ACCEPTED');
        console.log(JSON.stringify(result));
      } catch (error) {
        if (zone !== tehranOffsetMs || error.message !== 'TEHRAN_LOCAL_TIMESTAMP') throw error;
        console.log(JSON.stringify({mode:'self-test',result:'TEHRAN_FIXTURE_REJECTED'}));
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    }
    return;
  }
  check(process.env.NEXA_A9_OWNER_TEST === '1', 'OWNER_TEST_SCOPE_REQUIRED');
  const names = ['URL','USERNAME','PASSWORD','FRESH_USER','ACTIVE_USER'];
  const values = names.map(name => process.env['NEXA_A9_' + name]);
  check(values.every(Boolean),'TEST_CONFIGURATION_INCOMPLETE');
  const [url,username,password,fresh,active] = values;
  console.log(JSON.stringify(await probe(RickpanelAdapter,SafeHttpClient,
    {url,username,password,fresh,active}, 'owner-read-only'), null, 2));
}
main().catch(error => {
  console.error(JSON.stringify({result:'CHECK_FAILED',
    reason:error instanceof CheckFailure ? error.message : 'UNEXPECTED_LOCAL_OR_TRANSPORT_ERROR'}));
  process.exitCode = 1;
});
