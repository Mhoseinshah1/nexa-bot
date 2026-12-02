#!/usr/bin/env bash
# The maintenance commands must run from a production runtime.
#
# `db:migrate`, `db:seed` and `admin:bootstrap` used to execute TypeScript
# source through `tsx`, which is a devDependency. A runtime image carries built
# output and production dependencies and nothing else, so those commands could
# not run in the one place they matter most: a fresh install, before first
# boot, and every upgrade after it.
#
# This checks four things. The first three are about that packaging claim, and
# the first two alone have both been true of a broken build: the file existing
# does not mean it loads, and loading it under a node_modules tree that also
# contains devDependencies does not mean it would load without them. The fourth
# is a different artifact concern that belongs with the other build assertions
# — the Web Admin must not publish its own source maps.
set -euo pipefail

cd "$(dirname "$0")/.."

fail() { printf '\033[31mFAIL\033[0m  %s\n' "$1" >&2; exit 1; }
pass() { printf '\033[32mok\033[0m    %s\n' "$1"; }

ENTRYPOINTS=(
  "apps/api/dist/infrastructure/persistence/migrate.js"
  "apps/api/dist/infrastructure/persistence/seed.js"
  "apps/api/dist/bootstrap-owner.cli.js"
  # The Telegram bootstrap runs at the same moment as the owner bootstrap — on
  # a fresh install, from the runtime image, before anything else has loaded it.
  "apps/api/dist/bootstrap-bot.cli.js"
  "apps/api/dist/provision-installation.cli.js"
  # The one that runs during a disaster. If its graph does not load from a
  # production runtime, the operator finds out at the worst possible moment.
  "apps/api/dist/backup.cli.js"
  # Phase D2: the owner-recovery path for two-step sign-in. It runs when somebody
  # is locked out, which is not the moment to learn its import graph is broken.
  "apps/api/dist/admin-2fa-reset.cli.js"
  # `botctl admin reset-hosting-2fa`: the same lockout, for the «میزبانی‌ها» section's own factor.
  "apps/api/dist/admin-hosting-2fa-reset.cli.js"
  # `botctl admin reset-password`: the same lockout, for a forgotten password.
  "apps/api/dist/admin-password-reset.cli.js"
  # `botctl move export|import|verify`: run on a frozen server and on a fresh one, where a
  # broken import graph would strand the move half-way.
  "apps/api/dist/move.cli.js"
  # `botctl customers prune-empty`: run before a Mirza import, when the target must be fresh.
  "apps/api/dist/customers-prune.cli.js"
  # Migration P7: the legacy importer runs from the runtime image during a rehearsal and
  # the cutover; it carries a runtime dependency (mysql2) no other entrypoint loads.
  "apps/api/dist/legacy-import.cli.js"
  "apps/api/dist/legacy-service-repair.cli.js"
  # Gate G6: the read-only RickPanel probe runs from the runtime image on staging.
  "apps/api/dist/rickpanel-probe.cli.js"
  # Round 11 A2: `botctl cutover rehearse` runs it from the runtime image on the test server.
  "apps/api/dist/cutover-rehearse.cli.js"
)

# 1. The compiled entrypoints exist.
for entry in "${ENTRYPOINTS[@]}"; do
  [ -f "$entry" ] || fail "$entry is missing. Run pnpm build first."
done
pass "the maintenance entrypoints are in dist"

# 2. They LOAD, with their whole import graph, and expose what they should.
#
# Importing is the point: a missing runtime import is invisible to tsc under
# ESM. None of these runs its `main` — each guards it behind an
# `import.meta.url === process.argv[1]` check — so this needs no database, no
# secret key and no terminal.
node --input-type=module -e "
  const migrate = await import('./apps/api/dist/infrastructure/persistence/migrate.js');
  const seed = await import('./apps/api/dist/infrastructure/persistence/seed.js');
  await import('./apps/api/dist/bootstrap-owner.cli.js');
  const bootstrapBot = await import('./apps/api/dist/bootstrap-bot.cli.js');
  const provision = await import('./apps/api/dist/provision-installation.cli.js');
  const backup = await import('./apps/api/dist/backup.cli.js');
  const reset2fa = await import('./apps/api/dist/admin-2fa-reset.cli.js');
  const resetHosting2fa = await import('./apps/api/dist/admin-hosting-2fa-reset.cli.js');
  const resetPassword = await import('./apps/api/dist/admin-password-reset.cli.js');
  const prune = await import('./apps/api/dist/customers-prune.cli.js');
  const legacyImport = await import('./apps/api/dist/legacy-import.cli.js');
  const probe = await import('./apps/api/dist/rickpanel-probe.cli.js');
  const rehearse = await import('./apps/api/dist/cutover-rehearse.cli.js');

  const problems = [];
  if (typeof migrate.runMigrations !== 'function') problems.push('migrate.runMigrations');
  if (typeof migrate.migrationsFolder !== 'function') problems.push('migrate.migrationsFolder');
  if (typeof seed.seed !== 'function') problems.push('seed.seed');
  if (typeof provision.provisionInstallation !== 'function')
    problems.push('provision.provisionInstallation');
  // \`parseArgs\` is the half the installer's contract rests on: it decides
  // whether a token reaches this process from a file or from a terminal, and it
  // refuses argv outright.
  if (typeof bootstrapBot.parseArgs !== 'function') problems.push('bootstrapBot.parseArgs');
  if (typeof bootstrapBot.tokenFromFile !== 'function') problems.push('bootstrapBot.tokenFromFile');
  // \`verify\` is the command that must work with no database and no container,
  // so it is the one whose presence is asserted rather than assumed.
  if (typeof backup.cmdVerify !== 'function') problems.push('backup.cmdVerify');
  if (typeof backup.parseArgs !== 'function') problems.push('backup.parseArgs');
  if (typeof reset2fa.parseResetArgs !== 'function') problems.push('reset2fa.parseResetArgs');
  if (typeof resetHosting2fa.parseHostingResetArgs !== 'function')
    problems.push('resetHosting2fa.parseHostingResetArgs');
  if (typeof resetPassword.parsePasswordResetArgs !== 'function')
    problems.push('resetPassword.parsePasswordResetArgs');
  if (typeof prune.parsePruneArgs !== 'function') problems.push('prune.parsePruneArgs');
  if (typeof legacyImport.parseArgs !== 'function') problems.push('legacyImport.parseArgs');
  if (typeof legacyImport.guardTarget !== 'function') problems.push('legacyImport.guardTarget');
  if (typeof probe.parseProbeArgs !== 'function') problems.push('probe.parseProbeArgs');
  if (typeof rehearse.parseRehearseArgs !== 'function') problems.push('rehearse.parseRehearseArgs');
  if (typeof rehearse.rehearsalTarget !== 'function') problems.push('rehearse.rehearsalTarget');

  // The migrations have to be reachable FROM DIST. The folder is resolved
  // relative to the module, so a compiled layout that nests one level deeper
  // than the source would point at nothing and the runner would cheerfully
  // apply zero migrations.
  const { existsSync, readdirSync } = await import('node:fs');
  const folder = migrate.migrationsFolder();
  if (!existsSync(folder)) problems.push('migrations folder missing at ' + folder);
  else if (!readdirSync(folder).some((f) => f.endsWith('.sql')))
    problems.push('no .sql migrations under ' + folder);

  if (problems.length) {
    console.error('unusable from dist: ' + problems.join(', '));
    process.exit(1);
  }
" || fail "the compiled maintenance entrypoints do not load"
pass "they load and expose their entrypoints, with migrations reachable from dist"

# 3. Nothing in the built output imports a devDependency.
#
# The check that actually proves the packaging claim. `tsx` is the one that
# caused this, but any devDependency reached from dist is the same defect: it
# resolves here because the workspace has everything installed, and fails in an
# image built with `--prod`.
DEV_DEPS=$(node -e "
  // Every devDependency that could reach dist, not just the api's own. A root
  // devDependency — vitest, eslint, typescript — is just as absent from an
  // image built with --prod, and the first version of this check scanned only
  // apps/api/package.json.
  const manifests = [
    './package.json',
    './apps/api/package.json',
    './packages/contracts/package.json',
    './packages/i18n/package.json',
  ];
  const names = new Set();
  for (const m of manifests) {
    let pkg;
    try { pkg = require(m); } catch { continue; }
    for (const name of Object.keys(pkg.devDependencies ?? {})) names.add(name);
    // A devDependency of one workspace is a production dependency of another
    // only if that workspace declares it, so subtract what api ships with.
  }
  const prod = new Set(Object.keys(require('./apps/api/package.json').dependencies ?? {}));
  console.log([...names].filter((n) => !prod.has(n)).join('\n'));
")
LEAKED=""
for dep in $DEV_DEPS; do
  # ALL FOUR import forms. The first version matched `from '…'`, `require(…)`
  # and `import '…'` but not `import('…')`, so any dynamic import of a
  # devDependency was invisible — found by injecting one and watching the check
  # stay green. Single quotes only is safe because `format:check` enforces
  # Prettier's `singleQuote` on everything that compiles into dist.
  if grep -rqE "from '${dep}(/[^']*)?'|require\('${dep}(/[^']*)?'\)|import '${dep}(/[^']*)?'|import\('${dep}(/[^']*)?'\)" \
      apps/api/dist packages/contracts/dist packages/i18n/dist 2>/dev/null; then
    LEAKED="${LEAKED} ${dep}"
  fi
done
[ -z "$LEAKED" ] || fail "the built output imports devDependencies:${LEAKED}"
pass "the built output imports no devDependency"

# 4. No browser source maps in the deployable Web Admin artifact.
#
# A production `.map` publishes the original TypeScript of the surface that
# administers the installation. The default was `sourcemap: true`, so they
# shipped without anyone deciding they should; `NEXA_WEB_SOURCEMAP=1` is the
# deliberate opt-in, and this refuses to let the default come back by accident.
if [ -d apps/web/dist ]; then
  MAPS=$(find apps/web/dist -name '*.map' -print -quit 2>/dev/null)
  if [ -n "$MAPS" ] && [ "${NEXA_WEB_SOURCEMAP:-}" != "1" ]; then
    fail "the Web Admin build published source maps:
$MAPS"
  fi
  pass "the Web Admin build published no source maps"
else
  # Not a skip. A production `.map` publishes the original TypeScript of the
  # surface that administers the installation, and this is the only check that
  # refuses one — so a renamed Vite `outDir` would retire the rule silently
  # while still printing a green line. The four entrypoints above already fail
  # rather than skip, for the same reason.
  fail "apps/web/dist is missing, so no source-map check ran" \
       "Run 'pnpm build' first. If the Vite outDir moved, update this path"
fi

printf '\nThe maintenance commands run from a production runtime.\n'
