import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * The production topology's security invariants, asserted against the file
 * that ships rather than against a description of it.
 *
 * These do not need Docker. They are structural properties of the compose
 * definition — what is published, what mounts what, who runs as root — and
 * every one of them is a mistake that would be invisible in a smoke test:
 * a deployment with PostgreSQL on a host port passes every functional check
 * ever written for it.
 *
 * The Ubuntu CI job additionally runs the real thing. This is the part that
 * runs everywhere, on every pull request, in under a second.
 */

// Read as TEXT, not parsed as YAML, and that is a deliberate trade.
//
// A YAML parse would answer "is postgres on the edge network" more precisely.
// It would also require a dependency this repository does not have, and it
// would silently normalise away the thing several of these checks are about:
// an anchor merged into a service, a key at the wrong indent, a value that
// compose interpolates. Anchored regular expressions over the literal file
// keep the assertions close to what a reviewer reads.
//
// The cost is that a check can pass because it matched nothing. Each group
// below therefore carries a positive control — an assertion that fails if the
// helper stops seeing the file at all.
const composePath = join(__dirname, '../../deploy/compose.yml');
const compose = readFileSync(composePath, 'utf8');
const ciPath = join(__dirname, '../../deploy/compose.ci.yml');
const ci = readFileSync(ciPath, 'utf8');

/** The block of a named service, up to the next service at the same indent. */
function serviceBlock(text: string, name: string): string {
  const start = text.indexOf(`\n  ${name}:\n`);
  expect(start, `no service named ${name}`).toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

describe('the production compose topology', () => {
  it('publishes host ports from the edge and nowhere else', () => {
    // The single most important property in the file. A `ports:` on postgres
    // makes the database reachable from the internet on a host with no
    // firewall, and nothing about the application would look different.
    for (const service of ['postgres', 'redis', 'api', 'worker', 'web-assets']) {
      expect(serviceBlock(compose, service), `${service} publishes a host port`).not.toMatch(
        /^\s+ports:/m,
      );
    }
    // The control for the five assertions above. A `serviceBlock` that
    // returned nothing useful — a changed indent, a renamed service — would
    // make every "does not publish" check pass while proving nothing. This one
    // fails in that case, so the absences above mean something.
    expect(serviceBlock(compose, 'caddy'), 'serviceBlock cannot see a ports: line at all').toMatch(
      /^\s+ports:/m,
    );
  });

  it('keeps the edge off the data network', () => {
    // Caddy is internet-facing. It has no reason to be able to open a socket
    // to PostgreSQL, and the cheapest way to guarantee that is for the two to
    // share no network at all.
    const caddy = serviceBlock(compose, 'caddy');
    expect(caddy).toMatch(/networks:\s*\n\s+- edge\s*\n/);
    expect(caddy, 'the edge can reach the database').not.toMatch(/- data\s*$/m);
  });

  it('keeps the database and Redis off the edge network', () => {
    for (const service of ['postgres', 'redis']) {
      const block = serviceBlock(compose, service);
      expect(block).toMatch(/networks:\s*\n\s+- data\s*\n/);
      expect(block, `${service} is on the edge network`).not.toMatch(/- edge/);
    }
  });

  it('pins installed assistant capacity for both paid-request entry points', () => {
    const resolved = parse(compose, { merge: true }) as {
      services: Record<string, { environment?: Record<string, string> }>;
    };
    for (const role of ['api', 'assistant']) {
      expect(resolved.services[role]?.environment?.['ASSISTANT_CONCURRENCY'], role).toBe('1');
    }
  });

  it('puts each role’s own memory override before the figure botctl computes, and nowhere else', () => {
    expect(serviceBlock(compose, 'assistant')).toContain(
      'mem_limit: ${NEXA_PILOT_ASSISTANT_MEMORY:-${NEXA_OVERRIDE_MEM_ASSISTANT:-${NEXA_MEM_ASSISTANT:-327m}}}',
    );
    expect(serviceBlock(compose, 'provisioner')).toContain(
      'mem_limit: ${NEXA_OVERRIDE_MEM_PROVISIONER:-${NEXA_MEM_PROVISIONER:-327m}}',
    );
    expect(compose.match(/\$\{NEXA_OVERRIDE_MEM_/gu)).toHaveLength(2);
    expect(compose.match(/NEXA_PILOT_ASSISTANT_MEMORY/gu)).toHaveLength(1);
  });

  it('gives the api and the worker a route out', () => {
    // The worker calls the Telegram API. On the internal network alone it
    // would start, pass its checks, and fail every send with a DNS error —
    // an installation that looks healthy while no alert is delivered.
    const anchor = compose.slice(0, compose.indexOf('\nservices:'));
    expect(anchor).toMatch(/networks:[\s\S]*- data[\s\S]*- edge/);
  });

  it('hands the application the SAME data-subnet expression that creates the network', () => {
    // Fix B. The panel HTTP policy denies the installation's own data network
    // because compose tells the process which network that is — from
    // deploy.env, through the one expression below — not because nexa.env
    // carries a copy that an upgrade or an operator has to keep in step.
    const expression = '${NEXA_DATA_SUBNET:-172.29.1.0/24}';
    expect(compose).toContain(`NEXA_DATA_SUBNET: ${expression}`);
    expect(compose).toContain(`- subnet: ${expression}`);
    expect(
      compose.split(expression).length - 1,
      'the expression appears more or fewer than twice',
    ).toBe(2);
    // Through the shared anchor, so api AND worker receive it.
    const anchor = compose.slice(compose.indexOf('x-app-common:'), compose.indexOf('\nservices:'));
    expect(anchor).toContain('NEXA_DATA_SUBNET:');
  });

  it('pins NODE_ENV=production for every application role, over whatever nexa.env says', () => {
    // FIX-04 (S2). `environment` beats `env_file`, so the pin in the shared anchor is what
    // keeps a `NODE_ENV=development` left in nexa.env from turning a public installation
    // into a development one (Secure-less cookies, an optional CSRF check, weak hashing).
    const anchor = compose.slice(compose.indexOf('x-app-common:'), compose.indexOf('\nservices:'));
    expect(anchor).toMatch(
      /^ {2}environment: &app-environment\n(?: {4}#.*\n| {4}[A-Z_]+: .*\n)* {4}NODE_ENV: production\n/m,
    );
    const roles = ['api', 'worker', 'monitor', 'provisioner', 'assistant', 'recovery'];
    for (const role of roles) {
      const block = serviceBlock(compose, role);
      expect(block, `${role} does not merge the shared anchor`).toContain('<<: *app-common');
      // A service-level `environment:` would REPLACE the anchor's map, pin included —
      // unless it merges the shared map back (the recovery role's heap, SFR A2).
      if (/^ {4}environment:/m.test(block)) {
        expect(block, `${role} overrides environment and loses the pin`).toMatch(
          /^ {4}environment:\n {6}<<: \*app-environment\n/m,
        );
      }
    }
    // And resolved, as compose merges it: every role still carries the pin.
    const resolved = parse(compose, { merge: true }) as {
      services: Record<string, { environment?: Record<string, string> }>;
    };
    for (const role of roles) {
      expect(resolved.services[role]?.environment?.['NODE_ENV'], role).toBe('production');
    }
    // Control: every service that merges the anchor is one of the roles above.
    const merging = [...compose.matchAll(/\n {2}([a-z-]+):\n {4}<<: \*app-common/g)].map(
      (match) => match[1],
    );
    expect(merging.sort()).toEqual([...roles].sort());
    expect(compose).not.toMatch(/NODE_ENV:\s*development/);
  });

  it('pins the V8 heap for the recovery role alone, over whatever nexa.env says (SFR A2)', () => {
    // A Mirza dry run of a 133 MB .nxpkg died five times with "JavaScript heap out of memory"
    // in a 655 MB recovery container. The heap is sized beside the limit (NEXA_HEAP_RECOVERY_MB
    // in deploy.env, about 75 % of NEXA_MEM_RECOVERY) and set in the service's `environment`,
    // which wins over `env_file`: a NODE_OPTIONS an operator left in nexa.env cannot replace it.
    const resolved = parse(compose, { merge: true }) as {
      services: Record<string, { environment?: Record<string, string>; mem_limit?: string }>;
    };
    const recovery = resolved.services['recovery'];
    expect(recovery?.environment?.['NODE_OPTIONS']).toBe(
      '--max-old-space-size=${NEXA_HEAP_RECOVERY_MB:-1228}',
    );
    expect(recovery?.mem_limit).toBe('${NEXA_MEM_RECOVERY:-1638m}');
    // The defaults agree with each other: 1228 is 75 % of 1638, the 8 GB host's limit.
    expect(Math.floor((1638 * 75) / 100)).toBe(1228);
    // No other service sets it: the other roles keep V8's own sizing.
    for (const [name, service] of Object.entries(resolved.services)) {
      if (name === 'recovery') continue;
      expect(service.environment?.['NODE_OPTIONS'], `${name} sets NODE_OPTIONS`).toBeUndefined();
    }
    // In `environment`, never only in an env_file, which is the precedence that matters.
    expect(serviceBlock(compose, 'recovery')).toMatch(
      /^ {4}environment:\n {6}<<: \*app-environment\n {6}NODE_OPTIONS: --max-old-space-size=/m,
    );
  });

  it('mounts no Docker socket, uses no host network and runs nothing privileged', () => {
    // Any of these would make a container compromise a host compromise.
    expect(compose).not.toMatch(/docker\.sock/);
    expect(compose).not.toMatch(/network_mode:\s*host/);
    expect(compose).not.toMatch(/privileged:\s*true/);
    expect(compose).not.toMatch(/^\s*pid:\s*host/m);
  });

  it('bind-mounts no source code', () => {
    // A production deployment that mounts the repository is a deployment whose
    // running code is whatever is on the host's disk, which is the legacy
    // `git pull` model wearing a compose file.
    for (const forbidden of ['./apps', './packages', './src', '../apps', '../src', './dist']) {
      expect(compose, `the deployment bind-mounts ${forbidden}`).not.toContain(`${forbidden}:`);
    }
  });

  it('runs the application as a non-root user with no capabilities', () => {
    const anchor = compose.slice(0, compose.indexOf('\nservices:'));
    expect(anchor).toMatch(/cap_drop:\s*\n\s+- ALL/);
    expect(anchor).toMatch(/no-new-privileges:true/);
    // The image's own USER is `node`; nothing in the shared block overrides it.
    expect(anchor, 'the application containers ask for a user').not.toMatch(/^\s+user:/m);
  });

  it('asks for root exactly once, and it is the asset copy', () => {
    // The title used to say "runs exactly one container as root", and this
    // check could not support it: it counts `user:` DECLARATIONS, and a
    // service without one runs as whatever its own image's USER is — which
    // this file does not control and this test cannot read. Caddy is the
    // service that matters there, and what bounds it is not a user but a
    // capability set, asserted below.
    const rootUsers = [...compose.matchAll(/^ {4}user: '0:0'/gm)];
    expect(rootUsers).toHaveLength(1);
    const assets = serviceBlock(compose, 'web-assets');
    expect(assets).toMatch(/user: '0:0'/);
    // It has no network and no configuration: it copies a directory and stops.
    expect(assets).toMatch(/network_mode: none/);
    expect(assets).not.toMatch(/env_file/);

    const caddy = serviceBlock(compose, 'caddy');
    expect(caddy, 'caddy now declares a user; this test describes one that does not').not.toMatch(
      /^\s+user:/m,
    );
    expect(caddy).toMatch(/cap_drop:\s*\n\s+- ALL/);
    // Exactly one capability back, and it is the one binding 80 and 443 needs
    // — which `cap_drop: ALL` takes away from root as well, so this is the
    // whole of what the edge container may do beyond an unprivileged process.
    // Comment lines are skipped rather than matched, so a second capability
    // slipped in under a justification is still counted.
    const capAdd = /^ {4}cap_add:\n((?:^ {6}(?:#.*|- \w+)\n)+)/m.exec(caddy);
    expect(capAdd, 'caddy declares no cap_add').not.toBeNull();
    const granted = capAdd![1]!
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- '));
    expect(granted).toEqual(['- NET_BIND_SERVICE']);
  });

  it('publishes the Web Admin bundle with the publisher, never by clearing the served root', () => {
    const assets = serviceBlock(compose, 'web-assets');
    // The shell one-shot this replaced emptied the directory Caddy was
    // serving and then copied into it, so every request in the window got a
    // 404 for index.html or an index.html naming assets that were not there
    // yet — on every single update. The publisher writes a complete release
    // off to one side and activates it with one rename(2).
    expect(assets).toMatch(/command: \['node', '\/app\/deploy\/bin\/publish-web-assets\.mjs'\]/);
    expect(assets, 'the asset job clears the directory Caddy is serving').not.toMatch(/rm -rf/);
    expect(assets, 'the asset job copies over the served root').not.toMatch(/cp -r/);
    // It still mounts the volume writable, and it is still the only thing
    // that does.
    expect(assets).toMatch(/- webassets:\/srv\/web$/m);
    expect(serviceBlock(compose, 'caddy')).toMatch(/- webassets:\/srv\/web:ro/);
  });

  it('ships the publisher in the image beside the compose file that invokes it', () => {
    // `botctl update` installs a release's compose file and its image
    // together, so the two are always the same release's — an update and a
    // rollback alike. A publisher that lived on the host instead would be one
    // release's script operating another release's bundle.
    const dockerfile = readFileSync(join(__dirname, '../../Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/COPY --from=builder [^\n]*\/src\/deploy \.\/deploy/);
    expect(existsSync(join(__dirname, '../../deploy/bin/publish-web-assets.mjs'))).toBe(true);
  });

  it('installs the PostgreSQL client tools at the server image major version', () => {
    /*
     * `pg_dump` REFUSES a server newer than itself.
     *
     * So the image's client major and the compose file's server major are one
     * decision in two files, and a drift between them breaks every backup and
     * every restore on a correctly installed box — at the first dump, with a
     * version error, on the pipeline the whole of disaster recovery rests on.
     * Debian bookworm's own `postgresql-client` is 15, which is why the image
     * takes PGDG's.
     *
     * The Dockerfile's comment CITED this test before it existed. A claim about
     * testing that leaves no test behind is worse than no claim — CLAUDE.md says
     * so, and this is the test it names.
     */
    const dockerfile = readFileSync(join(__dirname, '../../Dockerfile'), 'utf8');
    const client = /^ARG PG_MAJOR=(\d+)$/m.exec(dockerfile);
    expect(client, 'the Dockerfile declares a PG_MAJOR').not.toBeNull();
    expect(dockerfile).toContain('"postgresql-client-${PG_MAJOR}"');

    const server = /^\s*image: postgres:(\d+)-alpine@sha256:[0-9a-f]{64}$/m.exec(compose);
    expect(server, 'the compose file pins a digest-addressed postgres image').not.toBeNull();
    expect(client?.[1]).toBe(server?.[1]);
  });

  it('drops capabilities on every service, including the data ones', () => {
    // Postgres was the one service with the full default set. Its entrypoint
    // needs five capabilities to create and chown PGDATA and then drop to the
    // postgres user; it has never needed raw sockets, mknod, ptrace or module
    // loading, and the container holding every customer record is a poor place
    // to leave them.
    for (const service of ['postgres', 'redis', 'caddy']) {
      expect(serviceBlock(compose, service), `${service} keeps its capabilities`).toMatch(
        /cap_drop:\s*\n\s+- ALL/,
      );
    }
    const postgres = serviceBlock(compose, 'postgres');
    for (const capability of ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID']) {
      expect(postgres).toContain(`- ${capability}`);
    }
    // Nothing beyond those five: an added line here is a decision, not a typo.
    expect([...postgres.matchAll(/^ {6}- [A-Z_]+$/gm)]).toHaveLength(6);
  });

  it('keeps the Redis password out of the process it starts', () => {
    const redis = serviceBlock(compose, 'redis');
    // `--requirepass "$PASSWORD"` puts the password into redis-server's argv,
    // where `docker top`, a `ps` inside the container's PID namespace and
    // /proc/<pid>/cmdline can all read it. A 0600 config file cannot be read
    // that way.
    expect(redis, 'the password is passed on the command line').not.toContain('--requirepass');
    expect(redis).toContain('umask 077');
    expect(redis).toContain('redis-server /tmp/redis.conf');
    // The image's entrypoint drops to the redis user only when the command
    // starts with `redis-server`. Ours starts with `sh`, so it did not, and
    // the whole container ran as uid 0.
    expect(redis, 'redis runs as root').toMatch(/^ {4}user: redis$/m);
  });

  it('takes its image as a digest reference that must be supplied', () => {
    // `:?` makes a missing value a hard error rather than an empty string,
    // which compose would otherwise happily interpolate into an image name.
    const uses = [...compose.matchAll(/image: \$\{NEXA_IMAGE:\?/g)];
    expect(uses.length).toBeGreaterThanOrEqual(2);
    expect(compose, 'the deployment can run a floating tag').not.toMatch(/image:.*:latest/);
  });

  it('pins every third-party image by digest', () => {
    // A tag is a pointer somebody else can move. Three of these images are
    // outside this repository's control entirely.
    const images = [...compose.matchAll(/^\s+image: ([a-z0-9./-]+:[^\s@]+@?[^\s]*)$/gm)].map(
      (m) => m[1] as string,
    );
    const external = images.filter((image) => !image.startsWith('${'));
    expect(external.length).toBeGreaterThanOrEqual(3);
    for (const image of external) {
      expect(image, `${image} is not pinned by digest`).toMatch(/@sha256:[0-9a-f]{64}$/);
    }
  });

  it('restarts the long-running services after a host reboot', () => {
    // The reboot requirement, met by Compose rather than by a systemd unit
    // that could disagree with it.
    for (const service of ['postgres', 'redis', 'caddy']) {
      expect(serviceBlock(compose, service)).toMatch(/restart: unless-stopped/);
    }
    const anchor = compose.slice(0, compose.indexOf('\nservices:'));
    expect(anchor).toMatch(/restart: unless-stopped/);
    // The one-shot must NOT restart: it would loop forever republishing assets.
    expect(serviceBlock(compose, 'web-assets')).toMatch(/restart: 'no'/);
  });

  it('waits for real readiness rather than sleeping', () => {
    expect(compose).toMatch(/condition: service_healthy/);
    expect(compose).toMatch(/condition: service_completed_successfully/);
    expect(compose, 'a dependency is waited for with a sleep').not.toMatch(/sleep \d/);
  });

  it('persists the database and the certificates, and deliberately not Redis', () => {
    expect(serviceBlock(compose, 'postgres')).toMatch(/pgdata:\/var\/lib\/postgresql\/data/);
    expect(serviceBlock(compose, 'caddy')).toMatch(/caddydata:\/data/);
    // Redis holds nothing through Phase 2 — see ADR-0022. A volume would
    // persist an empty dataset and imply a durability guarantee nothing
    // relies on. The command says so rather than leaving it to be inferred.
    const redis = serviceBlock(compose, 'redis');
    expect(redis).toMatch(/--appendonly no/);
    expect(redis).not.toMatch(/redisdata:/);
  });

  it('Phase 7: shares the Mirza package workspace between the api (upload) and recovery (executor)', () => {
    // Through the workspace anchor (R12 F2: no longer every app role's), so every role that
    // uses it — the api that streams the upload, the recovery role whose executor opens it —
    // sees the SAME named volume.
    const anchor = compose.slice(compose.indexOf('x-app-volumes:'), compose.indexOf('\nservices:'));
    expect(anchor).toMatch(/- legacymigration:\/var\/lib\/nexa\/legacy-migration/);
    for (const role of ['api', 'recovery']) {
      expect(serviceBlock(compose, role), role).toMatch(/volumes: \*app-volumes/);
    }
    const volumes = compose.slice(compose.indexOf('\nvolumes:'));
    expect(volumes).toMatch(/\n {2}legacymigration:\n/);
    // The configured default path IS the mount point.
    const schema = readFileSync(
      join(__dirname, '../../apps/api/src/infrastructure/config/config.schema.ts'),
      'utf8',
    );
    expect(schema).toMatch(/LEGACY_MIGRATION_WORK_DIR:[^;]*'\/var\/lib\/nexa\/legacy-migration'/);
  });

  it('every named volume an app role mounts is a directory the image creates for the node user', () => {
    // A named volume is initialised from the image's directory at that path; a path the
    // image does not create comes up root-owned and the non-root process cannot write it
    // (the Phase 7 review's H2: `legacymigration` was mounted and never created).
    const anchor = compose.slice(compose.indexOf('x-app-volumes:'), compose.indexOf('\nservices:'));
    const mounts = [...anchor.matchAll(/^ {2}- ([a-z][a-z0-9-]*):(\/[^\s]+)$/gmu)].map(
      (m) => m[2] ?? '',
    );
    expect(mounts.length, 'the anchor mounts nothing the test can see').toBeGreaterThanOrEqual(3);
    const dockerfile = readFileSync(join(__dirname, '../../Dockerfile'), 'utf8');
    const mkdir =
      /RUN mkdir -p ([^\n\\]+)\\\n\s*&& chown -R node:node \/var\/lib\/nexa \\\n\s*&& chmod 700 ([^\n]+)/u.exec(
        dockerfile,
      );
    expect(mkdir, 'the image creates its state directories in one RUN').not.toBeNull();
    const created = new Set(mkdir?.[1]?.trim().split(/\s+/u));
    const locked = new Set(mkdir?.[2]?.trim().split(/\s+/u));
    for (const path of mounts) {
      expect(created.has(path), `${path} is not created in the Dockerfile`).toBe(true);
      expect(locked.has(path), `${path} is not chmod 700 in the Dockerfile`).toBe(true);
    }
  });

  it('R12 F2: mounts the archive, recovery and Mirza workspaces only into api, worker and recovery', () => {
    const parsed = parse(compose) as {
      'x-app-common': Record<string, unknown>;
      services: Record<string, { volumes?: string[] }>;
    };
    // Not through the anchor every role merges.
    expect(parsed['x-app-common'].volumes).toBeUndefined();
    const workspaces = [
      'backups:/var/lib/nexa/backups',
      'recovery:/var/lib/nexa/recovery',
      'legacymigration:/var/lib/nexa/legacy-migration',
    ];
    for (const role of ['api', 'worker', 'recovery']) {
      expect(parsed.services[role]?.volumes, role).toEqual(workspaces);
    }
    // The monitor, the provisioner and the assistant read no backup, upload or package.
    for (const role of ['monitor', 'provisioner', 'assistant']) {
      expect(parsed.services[role]?.volumes, role).toBeUndefined();
    }
  });

  it('v0.9.7: verifies backups on a capped, ephemeral, internal backup-verify server', () => {
    const verify = serviceBlock(compose, 'backup-verify');
    const postgres = serviceBlock(compose, 'postgres');
    // The SAME image as the live server: a dump restores into the major it came from.
    const image = (block: string) => /^ {4}image: (\S+)$/m.exec(block)?.[1];
    expect(image(verify)).toBeTruthy();
    expect(image(verify)).toBe(image(postgres));
    // No published port, the internal data network only.
    expect(verify).not.toMatch(/^\s+ports:/m);
    expect(verify).toMatch(/networks:\s*\n\s+- data\s*\n/);
    expect(verify, 'backup-verify is on the edge network').not.toMatch(/- edge/);
    // Docker's limits: cpus is the backup CPU setting's share of ONE core, and its default
    // is that setting's default (70 -> 0.70); the memory limit, with no swap beyond it.
    expect(verify).toMatch(/^ {4}cpus: \$\{NEXA_BACKUP_VERIFY_CPUS:-0\.70\}$/m);
    expect(verify).toMatch(
      /^ {4}mem_limit: \$\{NEXA_OVERRIDE_BACKUP_VERIFY_MEMORY:-\$\{NEXA_BACKUP_VERIFY_MEMORY:-512m\}\}$/m,
    );
    expect(verify).toMatch(
      /^ {4}memswap_limit: \$\{NEXA_OVERRIDE_BACKUP_VERIFY_MEMORY:-\$\{NEXA_BACKUP_VERIFY_MEMORY:-512m\}\}$/m,
    );
    // Ephemeral: the data directory lives inside its own volume and is removed before the
    // image's entrypoint initialises a fresh cluster, on every start.
    expect(verify).toMatch(/PGDATA: \/var\/lib\/postgresql\/verify\/pgdata/);
    expect(verify).toMatch(/- backupverify:\/var\/lib\/postgresql\/verify$/m);
    const wipe = verify.indexOf('rm -rf "$$PGDATA"');
    const start = verify.indexOf('exec docker-entrypoint.sh postgres');
    expect(wipe, 'the data directory is not wiped at start').toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(wipe);
    expect(verify).toMatch(/healthcheck:/);
    // The same five capabilities as postgres and nothing else.
    expect(verify).toMatch(/cap_drop:\s*\n\s+- ALL/);
    expect([...verify.matchAll(/^ {6}- [A-Z_]+$/gm)].map((m) => m[0].trim())).toEqual([
      '- ALL',
      '- CHOWN',
      '- DAC_OVERRIDE',
      '- FOWNER',
      '- SETGID',
      '- SETUID',
    ]);
    // Nothing else mounts its volume, and the live database's volume is not mounted here.
    expect(compose.split('- backupverify:').length - 1).toBe(1);
    expect(verify).not.toMatch(/pgdata:/);
    // Every application role is pointed at it, by the shared anchor.
    const anchor = compose.slice(0, compose.indexOf('\nservices:'));
    expect(anchor).toMatch(/^ {4}BACKUP_VERIFY_PGHOST: backup-verify$/m);
  });

  it('v0.9.7: the backup-verify CPU default is the backup CPU setting default', () => {
    const backup = readFileSync(join(__dirname, '../../packages/contracts/src/backup.ts'), 'utf8');
    const percent = Number(/BACKUP_CPU_LIMIT_DEFAULT = (\d+);/.exec(backup)?.[1]);
    expect(percent).toBeGreaterThan(0);
    const cpus = /NEXA_BACKUP_VERIFY_CPUS:-([0-9.]+)\}/.exec(compose)?.[1];
    expect(Number(cpus)).toBe(percent / 100);
  });

  it('never writes a secret into the compose file', () => {
    // Every credential arrives through an env_file the Docker daemon reads as
    // root. None is a literal here, and none is a build argument.
    expect(compose).not.toMatch(/POSTGRES_PASSWORD:\s*\S/);
    expect(compose).not.toMatch(/REDIS_PASSWORD:\s*[^$\s]/);
    expect(compose).not.toMatch(/SECRETS_KEK[:=]\s*[^$\s]/);
    expect(compose).toMatch(/env_file:/);
  });
});

describe('the CI compose overlay', () => {
  it('changes only what CI cannot have', () => {
    // If this overlay could relax a security property, every smoke test below
    // it would be testing a topology nobody deploys.
    expect(ci).not.toMatch(/privileged/);
    expect(ci).not.toMatch(/docker\.sock/);
    expect(ci).not.toMatch(/network_mode:\s*host/);
    // It must not publish the database or Redis to make a test easier.
    expect(ci).not.toMatch(/^\s{2}postgres:/m);
    expect(ci).not.toMatch(/^\s{2}redis:/m);
  });

  it('publishes the edge on loopback only', () => {
    // A GitHub runner should not be listening on the world's port 80.
    expect(ci).toMatch(/127\.0\.0\.1:\$\{NEXA_CI_HTTP_PORT:-\d+\}:80/);
    expect(ci).toMatch(/ports: !override/);
  });

  it('uses the CI Caddyfile, which imports the production routes', () => {
    expect(ci).toMatch(/Caddyfile\.ci/);
    const routes = readFileSync(join(__dirname, '../../deploy/caddy/routes.caddy'), 'utf8');
    const prod = readFileSync(join(__dirname, '../../deploy/caddy/Caddyfile'), 'utf8');
    const ciCaddy = readFileSync(join(__dirname, '../../deploy/caddy/Caddyfile.ci'), 'utf8');
    // One definition, imported twice. A CI edge that restated the routes would
    // let the production file be wrong about the thing the test proves.
    expect(routes).toMatch(/^\(nexa_routes\) \{/m);
    expect(prod).toMatch(/import nexa_routes/);
    expect(ciCaddy).toMatch(/import nexa_routes/);
    // And the production file is the only one that turns HTTPS on.
    expect(ciCaddy).toMatch(/auto_https off/);
    expect(prod).not.toMatch(/auto_https off/);
  });
});

describe('the CI overlay leaves the edge health checks alone', () => {
  const ci = readFileSync(join(__dirname, '../../deploy/compose.ci.yml'), 'utf8');
  const ciCaddyfile = readFileSync(join(__dirname, '../../deploy/caddy/Caddyfile.ci'), 'utf8');

  it('does not replace the healthcheck command', () => {
    // It did, and Caddyfile.ci also had no internal health site — so the
    // production healthcheck was executed by NOTHING: not by the smoke tests,
    // not by the unit tests. The regression it exists for (the Web Admin
    // one-shot exiting while the API stays healthy, leaving the edge with
    // nothing to serve) was caught by CI the first time and would not have
    // been caught again.
    const caddyBlock = ci.slice(ci.indexOf('  caddy:'));
    const healthcheck = caddyBlock.slice(caddyBlock.indexOf('healthcheck:'));
    expect(healthcheck, 'the CI overlay overrides the healthcheck command').not.toMatch(
      /^\s+test:/m,
    );
  });

  it('serves the internal health site the production check probes', () => {
    // Plain HTTP on the container's own loopback: something CI genuinely can
    // have, unlike DNS and a certificate. That is why the command above is not
    // overridden.
    expect(ciCaddyfile).toMatch(/http:\/\/127\.0\.0\.1:8080 \{/);
    const site = ciCaddyfile.slice(ciCaddyfile.indexOf('http://127.0.0.1:8080 {'));
    expect(site).toMatch(/import nexa_routes/);
  });
});

describe('the production Caddy routing', () => {
  const routes = readFileSync(join(__dirname, '../../deploy/caddy/routes.caddy'), 'utf8');

  it('matches the API before falling back to the SPA', () => {
    // `handle` blocks are first-match. Reversed, every API call would be
    // answered with index.html and a 200 — the admin panel receiving HTML
    // where it expected JSON, which fails in the least legible way available.
    const apiAt = routes.indexOf('@api path /api/*');
    const healthAt = routes.indexOf('@health path /health/*');
    /*
     * The DIRECTIVE, not prose that mentions it.
     *
     * `indexOf` on the bare token matches the first place the string appears,
     * and a comment explaining why the font block must NOT have a fallback is
     * such a place. Adding that comment moved this offset above the SPA block
     * entirely, and the scan then reported that the handler had no root — a
     * correct routing file failing a test that was reading the wrong offset.
     * Caddy indents directives with tabs; a comment line starts with `#`.
     */
    const fallbackAt = routes.indexOf('\t\ttry_files {path} /index.html');
    expect(apiAt).toBeGreaterThan(-1);
    expect(healthAt).toBeGreaterThan(-1);
    expect(apiAt).toBeLessThan(fallbackAt);
    expect(healthAt).toBeLessThan(fallbackAt);
  });

  it('routes the Telegram webhook to the API, never to the SPA', () => {
    // The controller is at `/telegram/webhook/:botInstanceId` and there is no
    // global route prefix, so the path is NOT under /api. Without its own
    // handle block it falls to the SPA fallback, which answers index.html
    // with 200 — and 200 is precisely how Telegram is told an update was
    // accepted. Every update would be acknowledged and discarded silently.
    const telegramAt = routes.indexOf('@telegram path /telegram/webhook/*');
    const fallbackAt = routes.indexOf('\t\ttry_files {path} /index.html');
    expect(telegramAt, 'the webhook path has no handle block').toBeGreaterThan(-1);
    expect(telegramAt).toBeLessThan(fallbackAt);

    // And it must reach the API rather than being served from disk.
    const block = routes.slice(telegramAt, routes.indexOf('@assets path'));
    expect(block).toMatch(/reverse_proxy api:3000/);
    expect(block, 'the webhook block serves files').not.toMatch(/file_server|root \*/);
  });

  it('matches the real controller path, not a guess at it', () => {
    // The route in the Caddyfile and the route in the controller are two
    // copies of one fact. This is the test that notices when one moves.
    const controller = readFileSync(
      join(__dirname, '../../apps/api/src/surfaces/telegram/webhook.controller.ts'),
      'utf8',
    );
    const declared = /@Post\('([^']+)'\)/.exec(controller)?.[1];
    expect(declared, 'the webhook controller no longer declares a @Post path').toBeTruthy();
    // `/telegram/webhook/:botInstanceId` must be covered by the Caddy matcher
    // `/telegram/webhook/*`.
    const prefix = declared!.replace(/\/:[^/]+$/, '');
    expect(routes).toContain(`@telegram path ${prefix}/*`);
  });

  it('routes every API route outside /api to the API, before the SPA fallback', () => {
    // A controller with an empty @Controller() answers at a path the `/api/*`
    // matcher does not cover. Each needs its own handle block, or the SPA
    // fallback answers it with index.html and a 200. `/payments/return/*` was
    // missed exactly that way: a CentralPay customer coming back from the bank
    // saw the admin login page and the verify the return should have brought
    // forward was never scheduled. So this reads the controllers instead of a
    // list of prefixes somebody has to remember to extend.
    const apiSrc = join(__dirname, '../../apps/api/src');
    const contractsSrc = join(__dirname, '../../packages/contracts/src');
    const constants = new Map<string, string>();
    for (const file of [
      join(contractsSrc, 'centralpay.ts'),
      join(contractsSrc, 'http.ts'),
      join(apiSrc, 'modules/commerce/payments/application/gateway-payment.service.ts'),
      join(apiSrc, 'modules/commerce/payments/application/tonpays-v2-callback-ingress.ts'),
    ]) {
      for (const m of readFileSync(file, 'utf8').matchAll(
        /export const ([A-Z][A-Z_0-9]*)\s*=\s*'(\/[^']*)';/g,
      )) {
        constants.set(m[1]!, m[2]!);
      }
    }
    const lane = /export const DIGITAL_LANE_SEGMENT\s*=\s*'([a-z]+)'/.exec(
      readFileSync(
        join(apiSrc, 'modules/commerce/payments/application/digital-payment-lane.ts'),
        'utf8',
      ),
    );
    constants.set('DIGITAL_LANE_SEGMENT', lane?.[1] ?? '');
    const healthRoutes = Object.fromEntries(
      [
        ...readFileSync(join(contractsSrc, 'http.ts'), 'utf8')
          .split('export const HEALTH_ROUTES = {')[1]!
          .split('}')[0]!
          .matchAll(/(\w+): '([^']+)'/g),
      ].map((m) => [m[1]!, m[2]!]),
    );
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? walk(join(dir, e.name))
          : e.name.endsWith('.controller.ts')
            ? [join(dir, e.name)]
            : [],
      );
    const controllers = walk(apiSrc).filter((f) =>
      readFileSync(f, 'utf8').includes('@Controller()'),
    );
    expect(controllers.length, 'no root controller found').toBeGreaterThanOrEqual(4);
    const paths: string[] = [];
    for (const file of controllers) {
      const source = readFileSync(file, 'utf8');
      for (const m of source.matchAll(/@(?:Get|Post|Put|Patch|Delete|All)\(([^)]*)\)/g)) {
        const arg = m[1]!.trim();
        const literal = /^(['`])(.+)\1$/.exec(arg);
        const health = /^HEALTH_ROUTES\.(\w+)$/.exec(arg);
        const raw = literal ? literal[2]! : health ? healthRoutes[health[1]!] : constants.get(arg);
        expect(raw, `cannot read the route ${arg} in ${file}`).toBeDefined();
        const resolved = raw!.replace(/\$\{([A-Z][A-Z_0-9]*)\}/g, (_, name: string) => {
          const value = constants.get(name);
          expect(value, `unresolved route constant ${name} in ${file}`).toBeDefined();
          return value!;
        });
        paths.push(resolved);
      }
    }
    expect(paths).toContain('/payments/return/:provider/:tenantId');
    expect(paths).toContain('/payments/webhook/:provider/:tenantId');
    expect(paths).toContain('/payments/webhook/tonpays_v2/:tenantId/:providerAccountId');
    expect(paths).toContain('/payments/webhook/digital/:provider/:tenantId');
    expect(paths).toContain('/payments/return/digital/:provider/:tenantId');
    expect(paths).toContain('/telegram/webhook/:botInstanceId');
    expect(paths).toContain('/health/ready');

    const fallbackAt = routes.indexOf('\t\ttry_files {path} /index.html');
    const matchers = [...routes.matchAll(/^\t@(\w+) path (\S+)$/gm)].map((m) => ({
      name: m[1]!,
      glob: m[2]!,
      at: m.index,
    }));
    for (const path of paths) {
      const matcher = matchers.find(
        (m) => m.glob.endsWith('/*') && path.startsWith(m.glob.slice(0, -1)),
      );
      expect(matcher, `${path} has no handle block and falls to the SPA`).toBeDefined();
      expect(matcher!.at).toBeLessThan(fallbackAt);
      const blockStart = routes.indexOf(`handle @${matcher!.name} {`);
      const block = routes.slice(blockStart, routes.indexOf('}', blockStart));
      expect(block, `${path} is not proxied to the API`).toMatch(/reverse_proxy api:3000/);
      expect(block, `${path} is served from disk`).not.toMatch(/file_server|root \*/);
    }
  });

  it('proxies to the api service by name, never to a host port', () => {
    expect(routes).toMatch(/reverse_proxy api:3000/);
    expect(routes).not.toMatch(/reverse_proxy .*(127\.0\.0\.1|localhost)/);
  });

  it('adds no headers to proxied API responses', () => {
    // The API sets its own — a `default-src 'none'` CSP correct for JSON,
    // HSTS, nosniff, no-store on authenticated responses. Headers here would
    // duplicate or override the stricter ones.
    const apiBlock = routes.slice(routes.indexOf('@api path'), routes.indexOf('@assets path'));
    expect(apiBlock).not.toMatch(/^\s+header /m);
  });

  it('gives the document a real content security policy', () => {
    expect(routes).toMatch(/Content-Security-Policy .*default-src 'self'/);
    expect(routes).toMatch(/frame-ancestors 'none'/);
    expect(routes).toMatch(/object-src 'none'/);
  });

  it('lets the Web Admin preview images it built from fetched bytes', () => {
    // payments.tsx and tickets.tsx preview a receipt or an attachment through
    // URL.createObjectURL; a CSP without `blob:` in img-src blocks exactly those.
    expect(routes).toMatch(/img-src 'self' data: blob:;/);
  });

  it('never caches index.html and always caches hashed assets', () => {
    // index.html names the hashed bundles; a cached copy points at files the
    // next release no longer has.
    expect(routes).toMatch(/Cache-Control "no-store"/);
    expect(routes).toMatch(/Cache-Control "public, max-age=31536000, immutable"/);
  });

  it('health-checks the edge through the real routing, not through Caddy itself', () => {
    const prod = readFileSync(join(__dirname, '../../deploy/caddy/Caddyfile'), 'utf8');
    // A loopback request on :80 carries Host: 127.0.0.1, which matches no site
    // block in production — the only site is the operator's domain — so it
    // says nothing about whether the deployment routes. The internal site
    // imports the SAME snippet the public one does.
    expect(prod).toMatch(/http:\/\/127\.0\.0\.1:8080 \{/);
    const internal = prod.slice(prod.indexOf('http://127.0.0.1:8080 {'));
    expect(internal).toMatch(/import nexa_routes/);
    // Loopback INSIDE the container: not published by compose, and not
    // reachable from the other containers on the edge network either.
    expect(prod, 'the health site binds all interfaces').not.toMatch(/^http:\/\/:8080/m);

    const caddy = serviceBlock(compose, 'caddy');
    expect(caddy).toContain('127.0.0.1:8080/');
    expect(caddy, 'the healthcheck still asks Caddy about Caddy').not.toContain(
      '127.0.0.1:80/health/live',
    );
    expect(caddy, 'the healthcheck does not prove the bundle is served').toMatch(
      /127\.0\.0\.1:8080\/ /,
    );
    expect(compose, 'the health port is published').not.toMatch(/['"]8080:8080['"]/);
  });

  it('turns the Caddy admin API off in production as well as in CI', () => {
    const prod = readFileSync(join(__dirname, '../../deploy/caddy/Caddyfile'), 'utf8');
    const ci = readFileSync(join(__dirname, '../../deploy/caddy/Caddyfile.ci'), 'utf8');
    // Nothing reconfigures Caddy at runtime here, so the admin endpoint has no
    // consumer in this deployment.
    //
    // The reason given here used to be "botctl restarts the container", and that
    // was not true: `compose up -d` leaves a container whose service definition
    // has not changed, and replacing a bind-mounted config file changes none. So
    // with admin off there was no reload path AND no recreation — which is the
    // staging defect, and it is now closed by the `NEXA_EDGE_CONFIG` generation
    // asserted below rather than by turning the admin API on.
    expect(prod).toMatch(/^\s*admin off$/m);
    expect(ci).toMatch(/^\s*admin off$/m);
  });

  it('serves the entry document from the activated release and its assets from the pool', () => {
    // Two roots, and the difference between them is the whole reason the
    // publisher has a pool. `current` is a symlink swapped by one rename(2),
    // so a request for index.html is served entirely out of one release. But
    // loading the Web Admin is index.html AND the assets it names, and a
    // browser that fetched the document a millisecond before a deployment
    // asks for those assets a millisecond after it. Rooting /assets/* at the
    // activated release makes those 404s. The pool holds the union over the
    // retained releases, so both sides of a swap load.
    expect(routes, 'the served root is not the activated release').not.toMatch(
      /^\s*root \* \/srv\/web$/m,
    );
    const assetsAt = routes.indexOf('@assets path /assets/*');
    const fallbackAt = routes.indexOf('\t\ttry_files {path} /index.html');
    expect(assetsAt).toBeGreaterThan(-1);
    expect(assetsAt).toBeLessThan(fallbackAt);
    expect(routes.slice(assetsAt, fallbackAt)).toMatch(/root \* \/srv\/web\/pool$/m);

    /*
     * The NEAREST preceding root, not a fixed byte window.
     *
     * This used to slice `fallbackAt - 400`, which asserted the right thing by
     * accident: it held only while no block sat between `@assets` and the SPA
     * handler. Adding the `/fonts/*` block pushed the SPA's own `root` out of
     * the window and the assertion failed on a routing file that was correct —
     * a test that breaks when something unrelated grows is one somebody edits
     * the number in. Which root governs `try_files` is the question, so that
     * is what is asked.
     */
    const before = routes.slice(0, fallbackAt);
    expect(
      before.lastIndexOf('root * /srv/web/current'),
      'the SPA handler must be rooted at the activated release',
    ).toBeGreaterThan(before.lastIndexOf('root * /srv/web/pool'));
  });

  it('serves the webfont from the release, cached, and 404s when it is missing', () => {
    /*
     * `styles.css` names `/fonts/Vazirmatn-Variable.woff2`, and this block did
     * not exist: the font fell through to the SPA handler and inherited two of
     * its properties, both wrong for a 111 KB binary that never changes.
     * `Cache-Control "no-store"` re-downloaded it on every admin page load,
     * and `try_files {path} /index.html` answered a font that failed to ship
     * with the HTML document and a 200 — a missing asset reported as success,
     * with the page rendering in the fallback family and nothing saying why.
     */
    const fontsAt = routes.indexOf('@fonts path /fonts/*');
    expect(fontsAt, 'the webfont has no route of its own').toBeGreaterThan(-1);
    const block = routes.slice(fontsAt, routes.indexOf('# Everything else is the SPA'));
    expect(block).toMatch(/root \* \/srv\/web\/current$/m);
    expect(block).toMatch(/Cache-Control "public, max-age=\d+"/);
    expect(block, 'no-store on a font that never changes').not.toContain('no-store');
    // The load-bearing half: no fallback, so a missing file is a 404 rather
    // than an HTML document served with a 200.
    expect(block, 'a missing font must not answer with index.html').not.toContain('try_files');
  });

  it('lets an operator follow the logs of every service the topology runs', () => {
    // `botctl logs monitor` answered `unknown service "monitor"` for the whole
    // of Phase 3C. The monitor is the process role with no request path, so
    // its log is the only place its behaviour is visible — and the command an
    // operator reaches for first refused it.
    //
    // Asserted as a CROSS-CHECK between the two files rather than as a list,
    // because a list is what was already wrong: the next process role added to
    // compose fails this until botctl knows about it.
    const botctl = readFileSync(join(__dirname, '../../deploy/bin/botctl'), 'utf8');
    const allowed = /^\s+(api \|[^)]*)\)$/m.exec(botctl)?.[1];
    expect(allowed, 'the logs allow-list is no longer a case arm starting with api').toBeTruthy();
    const known = new Set(allowed!.split('|').map((name) => name.trim()));

    // Scoped to the `services:` section: the shared `x-app-common` anchor
    // above it has keys at the same indent, and scanning the whole file made
    // this demand that botctl follow the logs of `environment`.
    const from = compose.indexOf('\nservices:\n');
    const to = compose.indexOf('\nnetworks:\n');
    expect(from, 'no services section').toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    const services = [...compose.slice(from, to).matchAll(/^ {2}([a-z][a-z0-9-]*):$/gm)].map(
      (match) => match[1]!,
    );
    expect(services, 'the service scan found nothing').toContain('monitor');
    for (const service of services) {
      expect(known, `botctl logs does not know about ${service}`).toContain(service);
    }
  });

  it('advertises the update command it actually implements', () => {
    // The help said `botctl update [VERSION]  (default: latest release tag)`
    // and the command refused to run without one. An operator following the
    // help on a production box gets a usage error from the tool that printed
    // it, which is the sort of thing that makes people stop trusting `--help`.
    const botctl = readFileSync(join(__dirname, '../../deploy/bin/botctl'), 'utf8');
    const requiresVersion = botctl.includes('usage: botctl update VERSION');
    const help = /^ {2}botctl update .*$/m.exec(botctl)?.[0];
    expect(help, 'the help no longer documents update').toBeTruthy();
    if (requiresVersion) {
      expect(help, 'the help offers an optional VERSION the command refuses').not.toMatch(
        /\[VERSION\]/,
      );
      expect(help, 'the help promises a default the command does not have').not.toMatch(/default:/);
    }
  });

  it('identifies the edge by the project and service compose actually writes', () => {
    // `nexa_port_is_ours` waives a published-port conflict only for THIS
    // installation's edge, and it recognises it by the labels Compose writes:
    // `com.docker.compose.project` and `com.docker.compose.service`. Those
    // come from the compose file's `name:` and its service key, so the two
    // files have to agree — a rename here would make the preflight treat the
    // real edge as somebody else's and refuse every install.
    //
    // It replaced a `^nexa-caddy` name-prefix match, which is not an identity:
    // a container name is the operator's, and `nexa-caddy-foreign` satisfied
    // it.
    const lib = readFileSync(join(__dirname, '../../deploy/bin/nexa-lib.sh'), 'utf8');
    const project = /^name:\s*(\S+)\s*$/m.exec(compose)?.[1];
    expect(project, 'the compose file no longer names its project').toBeTruthy();
    expect(lib).toContain(`NEXA_COMPOSE_PROJECT="\${NEXA_COMPOSE_PROJECT:-${project}}"`);

    const service = 'caddy';
    expect(compose, 'the edge service is no longer called caddy').toMatch(
      new RegExp(`^ {2}${service}:$`, 'm'),
    );
    expect(lib).toContain(`NEXA_EDGE_SERVICE="\${NEXA_EDGE_SERVICE:-${service}}"`);
    expect(lib).toContain('label=com.docker.compose.project=');
    expect(lib).toContain('label=com.docker.compose.service=');
  });

  it('leaves HSTS to the production site block', () => {
    // An HSTS header from the plain-HTTP CI origin would pin `localhost` to
    // HTTPS in the runner's client for a year.
    expect(routes).not.toMatch(/Strict-Transport-Security/);
    const prod = readFileSync(join(__dirname, '../../deploy/caddy/Caddyfile'), 'utf8');
    expect(prod).toMatch(/Strict-Transport-Security "max-age=31536000; includeSubDomains"/);
  });
});

/**
 * The edge adopts the release's own configuration.
 *
 * A real staging update — v0.1.0-staging.9 to .11 — updated the api, the worker
 * and the monitor, applied the migrations, published the new Web Admin bundle,
 * reported SUCCESS and passed readiness, while Caddy went on serving .9's
 * routes. Its asset root was `/srv/web`; .11 serves the document from
 * `/srv/web/current` and the hashed assets from `/srv/web/pool`. The server
 * reported .11 and every browser got .9's Web Admin.
 *
 * Nothing was broken in isolation. The Caddy configuration is a host asset,
 * bind-mounted read-only; `botctl` replaces those files on disk; replacing a
 * file inside a bind mount changes no SERVICE DEFINITION, so compose correctly
 * decides the caddy service is converged; Caddy does not watch its config; and
 * `admin off` leaves no reload endpoint. Every step is right and the result is
 * wrong.
 *
 * These assertions are about the compose file, because that is where the
 * mechanism lives and no behavioural test of `botctl` can see it:
 * `tests/deploy/botctl.test.sh` drives a fake docker, so it proves the state
 * machine and cannot prove that the service definition compose reads actually
 * carries the value.
 */
describe('the edge configuration generation', () => {
  const caddy = serviceBlock(compose, 'caddy');

  it('is part of the caddy service definition, so compose recreates it when it changes', () => {
    // The whole fix in one line. Without this the fingerprint botctl computes
    // reaches nothing that compose compares, and `up -d` leaves the previous
    // release's edge container running.
    expect(caddy).toMatch(/NEXA_EDGE_CONFIG:\s*\$\{NEXA_EDGE_CONFIG:-unset\}/);
  });

  it('defaults rather than refusing, so an installation that predates it still starts', () => {
    // `:?` here would make every pre-existing installation unstartable the
    // moment it picked up this compose file — before any update had a chance to
    // record a generation. `unset` compares unequal to every real fingerprint,
    // so the first update recreates the edge once and then it is correct.
    expect(caddy, 'the edge refuses to start without a generation').not.toMatch(
      /NEXA_EDGE_CONFIG:\s*\$\{NEXA_EDGE_CONFIG:\?/,
    );
  });

  it('is carried by the edge and by nothing else', () => {
    // Scope is the point. The api, the worker and the monitor must NOT carry it:
    // an edge-only change would then recreate them too, and a deployment that
    // restarts the worker because a header was added to a Caddy route is one
    // whose updates cost more than they should.
    for (const service of ['api', 'worker', 'monitor', 'postgres', 'redis']) {
      expect(
        serviceBlock(compose, service),
        `${service} would be recreated by an edge-only configuration change`,
      ).not.toContain('NEXA_EDGE_CONFIG');
    }
  });

  it('is computed from the files the edge actually mounts', () => {
    // The fingerprint has to cover exactly the configuration the container
    // reads, and the container mounts the whole directory. So the files in the
    // asset table under `caddy/` are the ones it covers, and this is the
    // cross-check: a release that adds a third edge file to that directory and
    // not to the table would change what Caddy loads without changing the
    // generation — the defect again, with an extra file.
    const lib = readFileSync(join(__dirname, '../../deploy/bin/nexa-lib.sh'), 'utf8');
    expect(lib).toContain('nexa_edge_config_files()');
    // Derived from the asset table, never a second list.
    const files = /nexa_edge_config_files\(\) \{([\s\S]*?)\n\}/.exec(lib);
    expect(files, 'nexa_edge_config_files is not a function any more').not.toBeNull();
    expect(files?.[1], 'the edge file list does not come from the asset table').toContain(
      'nexa_asset_table',
    );
    // And the table really does carry the two files the Caddyfile needs.
    expect(lib).toContain('caddy/Caddyfile|');
    expect(lib).toContain('caddy/routes.caddy|');
    // The mount is the directory, which is why the fingerprint is over all of
    // its release-owned files rather than over the Caddyfile alone.
    expect(caddy).toMatch(/caddy:\/etc\/caddy:ro/);
  });

  it('is recorded by the installer, so the first update compares a real generation', () => {
    const installer = readFileSync(join(__dirname, '../../deploy/install.sh'), 'utf8');
    expect(installer).toContain('NEXA_EDGE_CONFIG=%s');
    expect(installer).toContain('nexa_edge_config_fingerprint');
  });

  it('fails an update that cannot activate it, rather than reporting success', () => {
    // The sentence this whole item exists to make unsayable: "updated to X"
    // while browsers get X-1's Web Admin. `botctl.test.sh` proves the behaviour;
    // this proves the code path is still reachable from the update at all.
    const lib = readFileSync(join(__dirname, '../../deploy/bin/nexa-lib.sh'), 'utf8');
    const botctl = readFileSync(join(__dirname, '../../deploy/bin/botctl'), 'utf8');
    expect(lib).toContain('nexa_verify_edge_config()');
    expect(lib).toContain('nexa_bring_up_with_edge()');
    // One service, not the stack. Recreating everything would restart postgres.
    expect(lib).toContain('up -d --force-recreate --no-deps caddy');
    // The update and the rollback both go through it.
    expect(botctl).toContain('nexa_bring_up_with_edge "$target_image" "$target_edge"');
    expect(botctl).toContain('nexa_bring_up_with_edge "$previous_image" "$previous_edge"');
  });
});
