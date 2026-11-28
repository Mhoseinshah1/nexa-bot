#!/usr/bin/env bash
# A tiny harness for testing botctl and the installer library.
#
# The point is to exercise the REAL scripts — the ones that ship — against a
# fake `docker` and a temporary filesystem root, so the update and rollback
# state machines can be driven through their failure branches without a Docker
# daemon, a registry or a database. The branches that matter most are the ones
# that never run on a good day.
#
# A fake docker is not a substitute for the Ubuntu smoke test, and neither is a
# substitute for the other: this proves the logic, that proves the wiring.
#
# shellcheck shell=bash

set -uo pipefail

TESTS_RUN=0
TESTS_FAILED=0
CURRENT_TEST=""

# --- Assertions ---------------------------------------------------------------

fail_test() {
  TESTS_FAILED=$((TESTS_FAILED + 1))
  printf '\033[31m  FAIL\033[0m %s\n       %s\n' "$CURRENT_TEST" "$1" >&2
}

assert_ok() {
  # $1: description, $@: command
  local description="$1"
  shift
  if ! "$@" >/dev/null 2>&1; then
    fail_test "$description (command failed: $*)"
    return 1
  fi
  return 0
}

assert_fails() {
  local description="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    fail_test "$description (command unexpectedly succeeded: $*)"
    return 1
  fi
  return 0
}

assert_equals() {
  local description="$1" expected="$2" actual="$3"
  if [ "$expected" != "$actual" ]; then
    fail_test "$description: expected [$expected], got [$actual]"
    return 1
  fi
  return 0
}

assert_contains() {
  local description="$1" haystack="$2" needle="$3"
  case "$haystack" in
    *"$needle"*) return 0 ;;
    *)
      fail_test "$description: [$needle] not found in output"
      return 1
      ;;
  esac
}

assert_not_contains() {
  local description="$1" haystack="$2" needle="$3"
  case "$haystack" in
    *"$needle"*)
      fail_test "$description: [$needle] WAS present in output"
      return 1
      ;;
    *) return 0 ;;
  esac
}

assert_file_mode() {
  local description="$1" path="$2" expected="$3" actual
  actual="$(stat -c '%a' "$path" 2>/dev/null || printf 'missing')"
  if [ "$actual" != "$expected" ]; then
    fail_test "$description: $path is mode $actual, expected $expected"
    return 1
  fi
  return 0
}

test_case() {
  CURRENT_TEST="$1"
  TESTS_RUN=$((TESTS_RUN + 1))
  printf '  %s\n' "$CURRENT_TEST"
}

report() {
  printf '\n'
  if [ "$TESTS_FAILED" -eq 0 ]; then
    printf '\033[32mok\033[0m    %d checks passed\n' "$TESTS_RUN"
    return 0
  fi
  printf '\033[31mFAIL\033[0m  %d of %d checks failed\n' "$TESTS_FAILED" "$TESTS_RUN" >&2
  return 1
}

# --- A fake filesystem root ---------------------------------------------------
#
# Every path the library uses is overridable for exactly this. A production
# install never sets them.
setup_root() {
  NEXA_ROOT="$(mktemp -d)"
  export NEXA_ROOT
  export NEXA_DEPLOY_DIR="${NEXA_ROOT}/opt/nexa/deploy"
  export NEXA_LIB_DIR="${NEXA_ROOT}/opt/nexa/lib"
  export NEXA_CONFIG_DIR="${NEXA_ROOT}/etc/nexa"
  export NEXA_STATE_DIR="${NEXA_ROOT}/var/lib/nexa"
  export NEXA_BACKUP_DIR="${NEXA_ROOT}/var/backups/nexa"
  export NEXA_LOCK_FILE="${NEXA_STATE_DIR}/nexa.lock"
  export NEXA_IMAGE_REPO="registry.test/nexa"

  export NEXA_BIN_DIR="${NEXA_ROOT}/usr/local/bin"

  # The fake tools' state lives under THIS root, and it is created here rather
  # than in setup_fake_docker because seeding the configuration below writes
  # into it. Left to setup_fake_docker, every root after the first seeded its
  # `compose_env` into the previous root's deleted directory — a warning on
  # stderr and a `status` that resolved nothing, in 57 tests, under a suite
  # that was green.
  FAKE_DIR="${NEXA_ROOT}/fake"
  export FAKE_DIR

  mkdir -p "$NEXA_DEPLOY_DIR" "$NEXA_LIB_DIR" "$NEXA_STATE_DIR/releases" \
    "$NEXA_STATE_DIR/assets" "$NEXA_BACKUP_DIR" "$NEXA_BIN_DIR" \
    "$(dirname "$NEXA_LOCK_FILE")" "$FAKE_DIR/bin"
  chmod 0700 "$NEXA_BACKUP_DIR"
  install -d -m 0700 "$NEXA_CONFIG_DIR"

  # A minimal installed state: enough for `require_installed` and for the
  # compose wrapper to have a file to point at.
  cat >"${NEXA_CONFIG_DIR}/deploy.env" <<EOF
NEXA_IMAGE=registry.test/nexa@sha256:$(printf '1%.0s' {1..64})
NEXA_DOMAIN=admin.example.test
NEXA_CONFIG_DIR=${NEXA_CONFIG_DIR}
NEXA_DEPLOY_DIR=${NEXA_DEPLOY_DIR}
EOF
  chmod 0600 "${NEXA_CONFIG_DIR}/deploy.env"

  cat >"${NEXA_CONFIG_DIR}/postgres.env" <<'EOF'
POSTGRES_USER=nexa
POSTGRES_DB=nexa
POSTGRES_PASSWORD=not-a-real-password
EOF
  chmod 0600 "${NEXA_CONFIG_DIR}/postgres.env"

  : >"${NEXA_DEPLOY_DIR}/compose.yml"

  # The application configuration. Legacy by default: that is the shape every
  # host installed before the keyring has, and it is the one the migration
  # exists for.
  seed_nexa_env legacy

  # The host assets an installation has on disk. Every update captures these
  # under the outgoing release before replacing them, so a root without them is
  # a root on which no update can run — which is not the state a production
  # host is ever in.
  write_live_assets A
}

# The application's own configuration, in one of the two spellings a real host
# can be in.
#
# TEST_KEK is a fixed 32-byte value the assertions can look for BY NAME — the
# point of most of these tests is that it never appears anywhere except the
# file, so the suite has to know exactly what it is looking for.
TEST_KEK="$(printf 'A%.0s' {1..42})Q=="
TEST_KEY_ID="install-20260101"

seed_nexa_env() {
  local shape="$1" file="${NEXA_CONFIG_DIR}/nexa.env"
  install -d -m 0700 "$NEXA_CONFIG_DIR"
  if [ "$shape" = "legacy-truncated" ]; then
    # What an ENOSPC or EIO part-way through the installer's write leaves: the
    # keyring lines landed, the rest of the file did not.
    {
      printf 'SECRETS_KEK=%s\n' "$TEST_KEK"
      printf 'SECRETS_KEK_ID=%s\n' "$TEST_KEY_ID"
    } >"$file"
    chmod 0600 "$file"
    return 0
  fi
  {
    printf 'NODE_ENV=production\n'
    printf 'DATABASE_URL=postgres://nexa:pw@postgres:5432/nexa\n'
    printf 'REDIS_URL=redis://:pw@redis:6379\n'
    case "$shape" in
      legacy)
        printf 'SECRETS_KEK=%s\n' "$TEST_KEK"
        printf 'SECRETS_KEK_ID=%s\n' "$TEST_KEY_ID"
        ;;
      canonical)
        printf 'SECRETS_KEYS=%s:%s\n' "$TEST_KEY_ID" "$TEST_KEK"
        printf 'SECRETS_ACTIVE_KEY_ID=%s\n' "$TEST_KEY_ID"
        ;;
      canonical-with-stale-legacy)
        printf 'SECRETS_KEYS=%s:%s\n' "$TEST_KEY_ID" "$TEST_KEK"
        printf 'SECRETS_ACTIVE_KEY_ID=%s\n' "$TEST_KEY_ID"
        printf 'SECRETS_KEK=%s\n' "$TEST_KEK"
        printf 'SECRETS_KEK_ID=%s\n' "$TEST_KEY_ID"
        ;;
      id-without-key)
        printf 'SECRETS_KEK_ID=%s\n' "$TEST_KEY_ID"
        ;;
      empty) ;;
    esac
    printf 'WEB_ADMIN_ORIGINS=https://admin.example.test\n'
    printf 'DEPLOYMENT_TOPOLOGY=edge\n'
    printf 'NOTIFICATION_TRANSPORT=telegram\n'
  } >"$file"
  chmod 0600 "$file"

  # The same shape as the environment COMPOSE would resolve from it.
  #
  # `botctl status` asks `docker compose config` now rather than reading the file, so a
  # fake that only wrote the file would leave every capability at its default. This is a
  # fixed mapping written by hand, NOT a parser: resolving env_file semantics is
  # Compose's job, and a fake that parsed the file would be asserting this repository's own
  # reader against itself.
  {
    printf 'DATABASE_URL=postgres://nexa:pw@postgres:5432/nexa\n'
    printf 'REDIS_URL=redis://:pw@redis:6379\n'
    case "$shape" in
      legacy | legacy-truncated)
        printf 'SECRETS_KEK=%s\n' "$TEST_KEK"
        printf 'SECRETS_KEK_ID=%s\n' "$TEST_KEY_ID"
        ;;
      canonical)
        printf 'SECRETS_KEYS=%s:%s\n' "$TEST_KEY_ID" "$TEST_KEK"
        printf 'SECRETS_ACTIVE_KEY_ID=%s\n' "$TEST_KEY_ID"
        ;;
      canonical-with-stale-legacy)
        printf 'SECRETS_KEYS=%s:%s\n' "$TEST_KEY_ID" "$TEST_KEK"
        printf 'SECRETS_ACTIVE_KEY_ID=%s\n' "$TEST_KEY_ID"
        printf 'SECRETS_KEK=%s\n' "$TEST_KEK"
        printf 'SECRETS_KEK_ID=%s\n' "$TEST_KEY_ID"
        ;;
      id-without-key) printf 'SECRETS_KEK_ID=%s\n' "$TEST_KEY_ID" ;;
      empty) ;;
    esac
    printf 'WEB_ADMIN_ORIGINS=https://admin.example.test\n'
    printf 'DEPLOYMENT_TOPOLOGY=edge\n'
    printf 'NOTIFICATION_TRANSPORT=telegram\n'
  } >"${FAKE_DIR}/compose_env"
}

# A line in the file AND in what Compose resolves from it.
#
# The ordinary case: an assignment Compose passes through literally. A test that wants
# the two to DIVERGE — a comment, an interpolation, a value Compose refuses — sets
# `compose_env` or `compose_config_fails` itself, which is the only way a divergence can
# be expressed now that this script does not parse anything.
append_resolved_env() {
  printf '%s\n' "$@" >>"${NEXA_CONFIG_DIR}/nexa.env"
  printf '%s\n' "$@" >>"${FAKE_DIR}/compose_env"
}

# Read one key out of the fake root's nexa.env without going through the
# library, so a test can observe a file the library would refuse to write.
nexa_env_key() {
  sed -n "s/^$1=//p" "${NEXA_CONFIG_DIR}/nexa.env" | tail -n 1
}

# The six files that live on the host rather than in the image, written as one
# release shipped them. `label` is what distinguishes one release's set from
# another's, and the botctl it writes is EXECUTABLE and answers differently per
# label — which is what makes "the installed botctl gained `secrets`" a fact a
# test can establish by running the thing, rather than by grepping it.
write_asset_set() {
  local dir="$1" label="$2"
  mkdir -p "${dir}/bin" "${dir}/caddy"

  cat >"${dir}/bin/botctl" <<BOTCTL
#!/usr/bin/env bash
# release ${label}
case "\${1:-}" in
  version) printf '${label}\n' ;;
BOTCTL
  # `secrets` exists in release B and not in release A. This is the real-host
  # difference: staging.5's source has the subcommand, the installed script
  # predates it.
  case "$label" in
    A) ;;
    *) printf "  secrets) printf 'secrets ok (%s)\\\\n' ;;\n" "$label" \
      >>"${dir}/bin/botctl" ;;
  esac
  cat >>"${dir}/bin/botctl" <<'BOTCTL'
  *) printf 'error unknown command "%s"\n' "${1:-}" >&2; exit 1 ;;
esac
BOTCTL
  chmod 0755 "${dir}/bin/botctl"

  printf '# nexa-lib release %s\n' "$label" >"${dir}/bin/nexa-lib.sh"
  printf '# compose release %s\n' "$label" >"${dir}/compose.yml"
  printf '# env template release %s\n' "$label" >"${dir}/nexa.env.template"
  printf '# Caddyfile release %s\n' "$label" >"${dir}/caddy/Caddyfile"
  printf '# routes release %s\n' "$label" >"${dir}/caddy/routes.caddy"
}

# Put one release's set where an installation keeps it: the live destinations.
write_live_assets() {
  local label="$1" staging
  staging="$(mktemp -d)"
  write_asset_set "$staging" "$label"
  mkdir -p "${NEXA_DEPLOY_DIR}/caddy" "$NEXA_LIB_DIR" "$NEXA_BIN_DIR"
  install -m 0755 "${staging}/bin/botctl" "${NEXA_BIN_DIR}/botctl"
  install -m 0644 "${staging}/bin/nexa-lib.sh" "${NEXA_LIB_DIR}/nexa-lib.sh"
  install -m 0644 "${staging}/compose.yml" "${NEXA_DEPLOY_DIR}/compose.yml"
  install -m 0644 "${staging}/nexa.env.template" "${NEXA_DEPLOY_DIR}/nexa.env.template"
  install -m 0644 "${staging}/caddy/Caddyfile" "${NEXA_DEPLOY_DIR}/caddy/Caddyfile"
  install -m 0644 "${staging}/caddy/routes.caddy" "${NEXA_DEPLOY_DIR}/caddy/routes.caddy"
  rm -rf "$staging"
}

# Give an IMAGE the host assets its release shipped, so `botctl update` has
# something to extract. Keyed by digest, because that is how the update
# addresses the image — a fixture keyed by version would let a test pass while
# botctl read the assets out of the wrong release.
seed_image_assets() {
  local digest="$1" label="$2"
  local dir="${FAKE_DIR}/assets/${digest}/deploy"
  rm -rf "${FAKE_DIR}/assets/${digest}"
  mkdir -p "$dir"
  write_asset_set "$dir" "$label"
}

# Read the release label out of a live asset, by running or reading it.
installed_label() { "${NEXA_BIN_DIR}/botctl" version 2>/dev/null || printf 'none'; }
# The release label a host asset carries. `botctl` opens with a shebang, so the
# comment is not always the first line.
asset_label() { sed -n 's/^#.*release //p' "$1" 2>/dev/null | sed -n 1p; }

teardown_root() {
  [ -n "${NEXA_ROOT:-}" ] && [ -d "$NEXA_ROOT" ] && rm -rf "$NEXA_ROOT"
  return 0
}

# --- Fake cp, mv and chmod: failure injection for host-asset activation --------
#
# The library replaces six files with `cp`, `chmod` and `mv`; these fakes pass
# every call straight through to the real binary UNLESS a test has named a
# command and a destination — then that one call fails, once, and the marker it
# leaves makes every later call (the restore's included) succeed. No hook in the
# production code: the point is that the library cannot tell the difference
# between this and a full disk.
#
# ONE directory for the whole suite, created once and removed at exit — not
# under a per-test root. Roots are torn down between tests, and bash caches the
# path it found a command at, so a `chmod` that lived in a deleted root broke
# every later test that called one.
setup_fake_tools() {
  if [ -n "${FAKE_TOOLS_DIR:-}" ] && [ -d "$FAKE_TOOLS_DIR" ]; then
    return 0
  fi
  FAKE_TOOLS_DIR="$(mktemp -d)"
  export FAKE_TOOLS_DIR
  # shellcheck disable=SC2064
  trap "rm -rf '${FAKE_TOOLS_DIR}'" EXIT
  local tool
  for tool in cp mv chmod; do
    cat >"${FAKE_TOOLS_DIR}/${tool}" <<FAKE
#!/usr/bin/env bash
real="\$(command -v -p ${tool})"
if [ "\${FAKE_FAIL_CMD:-}" = "${tool}" ] && [ -n "\${FAKE_FAIL_DEST:-}" ] && [ ! -e "\${FAKE_FAIL_MARKER:-/nonexistent}" ]; then
  for _arg in "\$@"; do :; done
  case "\$_arg" in
    "\${FAKE_FAIL_DEST}"*)
      : >"\${FAKE_FAIL_MARKER}"
      printf '${tool}: injected failure on %s\\n' "\$_arg" >&2
      exit 1
      ;;
  esac
fi
exec "\$real" "\$@"
FAKE
    chmod +x "${FAKE_TOOLS_DIR}/${tool}"
  done
  PATH="${FAKE_TOOLS_DIR}:${PATH}"
  export PATH
  hash -r
}

# Make the NEXT cp/mv/chmod whose last argument starts with DEST fail, once.
inject_activation_fault() {
  local cmd="$1" dest="$2"
  export FAKE_FAIL_CMD="$cmd" FAKE_FAIL_DEST="$dest"
  export FAKE_FAIL_MARKER="${FAKE_TOOLS_DIR}/fired.$$.$RANDOM"
  rm -f "$FAKE_FAIL_MARKER"
}
clear_activation_fault() {
  unset FAKE_FAIL_CMD FAKE_FAIL_DEST
  [ -z "${FAKE_FAIL_MARKER:-}" ] || rm -f "$FAKE_FAIL_MARKER"
  unset FAKE_FAIL_MARKER
}

# --- A fake docker ------------------------------------------------------------
#
# Installed first on PATH. It writes every invocation to a log so a test can
# assert what botctl actually asked Docker to do — which is how "the migration
# ran from the TARGET image" and "the update never used git" become checkable
# rather than assertions about intent.
#
# Behaviour is scripted through files in $FAKE_DIR, so a test can make a pull
# fail, a health check hang, or a migration exit non-zero.
setup_fake_docker() {
  # FAKE_DIR is setup_root's; see there.
  mkdir -p "$FAKE_DIR/bin"
  export DOCKER_LOG="${FAKE_DIR}/docker.log"
  : >"$DOCKER_LOG"

  # Defaults: everything works, the api is healthy.
  printf '0' >"${FAKE_DIR}/pull_exit"
  printf '0' >"${FAKE_DIR}/up_exit"
  printf '0' >"${FAKE_DIR}/run_exit"
  printf '0' >"${FAKE_DIR}/exec_exit"
  printf '0' >"${FAKE_DIR}/empty_dump"
  printf 'healthy' >"${FAKE_DIR}/api_health"
  printf '0' >"${FAKE_DIR}/stale_run"
  printf '0' >"${FAKE_DIR}/api_gone"
  # The edge container's own configuration generation.
  #
  # `edge_running` is what the fake edge was created with, and a `compose up`
  # that carries a NEXA_EDGE_CONFIG updates it — which is what a real compose
  # does when a service's environment changed, because the container is
  # recreated. Two knobs model the ways that goes wrong:
  #
  #   edge_sticky  `up -d` does NOT adopt the new generation. This is the real
  #                staging defect: the Caddy configuration is a bind-mounted
  #                file, changing it changes no service definition, and compose
  #                leaves the container running. An explicit
  #                `up -d --force-recreate --no-deps caddy` still adopts it.
  #   edge_never   not even the forced recreation adopts it, so the verification
  #                fails twice and the update must back out.
  printf 'unset' >"${FAKE_DIR}/edge_running"
  printf '0' >"${FAKE_DIR}/edge_sticky"
  printf '0' >"${FAKE_DIR}/edge_never"
  printf '0' >"${FAKE_DIR}/edge_recreate_exit"
  printf 'sha256:%s' "$(printf 'a%.0s' {1..64})" >"${FAKE_DIR}/resolve_digest"
  printf '0' >"${FAKE_DIR}/resolve_exit"

  cat >"${FAKE_DIR}/bin/docker" <<'FAKE'
#!/usr/bin/env bash
# Fake docker. Records what it was asked and answers from FAKE_DIR.
set -uo pipefail

# The image compose would use: the environment override if botctl set one,
# otherwise whatever deploy.env names — exactly as the real client resolves it.
#
# Reading the --env-file is not decoration. Without it no test can observe
# which image a back-out or a `botctl restart` would ACTUALLY start, and the
# whole point of the commit-ordering rule is that deploy.env decides that. With
# the fake taking the image only from the environment, reverting the ordering
# to the buggy one left the suite green.
NEXA_IMAGE="${NEXA_IMAGE:-}"
if [ -z "$NEXA_IMAGE" ]; then
  _env_file=""
  _prev=""
  for _arg in "$@"; do
    [ "$_prev" = "--env-file" ] && _env_file="$_arg"
    _prev="$_arg"
  done
  if [ -n "$_env_file" ] && [ -r "$_env_file" ]; then
    NEXA_IMAGE="$(sed -n 's/^NEXA_IMAGE=//p' -- "$_env_file" | sed -n '1p')"
  fi
fi
# The edge generation is logged beside the image for the same reason the image
# is: a test has to be able to see which generation a call was made with, and the
# back-out paths differ from the forward path in exactly that value.
printf '%s [image=%s] [edge=%s]\n' "$*" "$NEXA_IMAGE" "${NEXA_EDGE_CONFIG:-}" >>"$DOCKER_LOG"

read_state() { cat "${FAKE_DIR}/$1" 2>/dev/null || printf '%s' "$2"; }

# The build identity the release image STAMPS, which is where it is supposed to
# come from: `Dockerfile` lines 89-92 put all three in the runtime image's ENV, so
# every correctly built container carries them. One definition, used both for the
# image's own environment and as the base of a container created from it, because a
# fake in which those two could disagree by accident would be a fake that could
# manufacture the very mismatch the code under test reports.
fake_image_env() {
  printf 'BUILD_VERSION=%s\n' "$(read_state image_build_version 0.1.0-test)"
  printf 'BUILD_COMMIT=%s\n' "$(read_state image_build_commit cafebabe)"
  printf 'BUILD_TIME=%s\n' "$(read_state image_build_time 2026-01-01T00:00:00Z)"
}

# Render environment entries the way `docker inspect --format` renders them for
# the template the caller ACTUALLY passed. Stdin is one KEY=VALUE per line; a
# line with no `=` continues the entry above it, because Docker stores ONE entry
# per variable and a value may contain a newline. Docker keeps one entry per key,
# so a later assignment replaces an earlier one where it stood.
#
# The template is inspected, not assumed. This fake once rendered `%q`-shaped
# lines whatever was asked, and against it `nexa_inspect_env` could be reverted
# to `println` under a green suite: the test named for the difference between
# the two could not observe it, so it proved nothing (M24 in
# docs/config-upgrade-falsification.md). Two shapes are modelled because two are
# used — `{{println .}}` puts each entry's raw text on a line, so a multiline
# value spans lines exactly as Go's println would; `{{printf "%q" .}}` renders
# each entry as one Go-quoted line with the newline escaped. Any other template
# is refused loudly rather than rendered as something the caller did not ask for.
fake_render_config_env() {
  local shape
  case "$1" in
    *'{{printf "%q" .}}'*) shape=quoted ;;
    *'{{println .}}'*) shape=println ;;
    *)
      printf 'fake docker: unmodelled --format template: %s\n' "$1" >&2
      return 1
      ;;
  esac
  FAKE_ENV_SHAPE="$shape" python3 -c '
import os, sys

entries = []
for line in sys.stdin.read().split(chr(10)):
    if line == "" and entries:
        continue
    if "=" in line and not line.startswith(" "):
        key, _, value = line.partition("=")
        entries.append([key, value])
    elif entries:
        entries[-1][1] += chr(10) + line
merged = {}
order = []
for key, value in entries:
    if key not in merged:
        order.append(key)
    merged[key] = value

def go_quote(text):
    # What Go strconv.Quote does to the characters an environment value can
    # plausibly carry: the delimiters and the whitespace escapes are exact, and
    # anything else non-printable is rendered as Go would render it in hex.
    out = []
    for ch in text:
        code = ord(ch)
        if ch == chr(92):
            out.append(chr(92) + chr(92))
        elif ch == chr(34):
            out.append(chr(92) + chr(34))
        elif ch == chr(10):
            out.append(chr(92) + "n")
        elif ch == chr(9):
            out.append(chr(92) + "t")
        elif ch == chr(13):
            out.append(chr(92) + "r")
        elif code < 32 or code == 127:
            out.append(chr(92) + "x" + format(code, "02x"))
        else:
            out.append(ch)
    return chr(34) + "".join(out) + chr(34)

shape = os.environ["FAKE_ENV_SHAPE"]
for key in order:
    entry = key + "=" + merged[key]
    if shape == "quoted":
        sys.stdout.write(go_quote(entry) + chr(10))
    else:
        sys.stdout.write(entry + chr(10))
'
}

case "${1:-}" in
  buildx)
    # buildx imagetools inspect <ref> --format ...
    if [ "$(read_state resolve_exit 0)" != "0" ]; then exit 1; fi
    read_state resolve_digest ''
    exit 0
    ;;
  manifest)
    if [ "$(read_state resolve_exit 0)" != "0" ]; then exit 1; fi
    printf '{"Descriptor":{"digest":"%s"}}' "$(read_state resolve_digest '')"
    exit 0
    ;;
  pull)
    # Per-digest when a test asks for it, so "the previous release's image is
    # no longer published" is expressible while the target's still is.
    _ref=""
    for _arg in "$@"; do
      case "$_arg" in
        */nexa@*) _ref="${_arg##*@}" ;;
      esac
    done
    exit "$(read_state "pull_exit_${_ref}" "$(read_state pull_exit 0)")"
    ;;
  image)
    # image inspect <ref> --format ...
    _ref=""
    for _arg in "$@"; do
      case "$_arg" in
        */nexa@*) _ref="${_arg##*@}" ;;
      esac
    done
    case "$*" in
      # The release's identity as the IMAGE stamps it — the half of the provenance
      # comparison that says what the container SHOULD be answering.
      *Config.Env*)
        [ "$(read_state image_env_fails 0)" != 1 ] || exit 1
        { printf 'NODE_ENV=production\n'; fake_image_env; } | fake_render_config_env "$*" || exit 1
        ;;
      # The commit the image was built from, per digest when a test says so:
      # the recovery cross-checks it against the manifest.
      *org.opencontainers.image.revision*) printf '%s\n' "$(read_state "revision_${_ref}" cafebabe)" ;;
      *) printf 'sha256:deadbeef\n' ;;
    esac
    exit 0
    ;;
  ps)
    exit 0
    ;;
  info)
    # `docker info --format '{{.DockerRootDir}}'`: where the daemon keeps its data, and so
    # the named volumes (`botctl cutover preflight`'s disk line). `docker_root_dir` is what
    # a test says the daemon answers; `info_exit` is a daemon that does not answer at all.
    [ "$(read_state info_exit 0)" = 0 ] || exit 1
    case "$*" in
      *'{{.DockerRootDir}}'*) printf '%s\n' "$(read_state docker_root_dir '')" ;;
      *)
        printf 'fake docker: unmodelled info call: %s\n' "$*" >&2
        exit 1
        ;;
    esac
    exit 0
    ;;
  inspect)
    # The environment a running container was CREATED with, which is a different
    # fact from the file on the host — `nexa_running_edge_config` and
    # `nexa_running_env_value` both exist to read it.
    #
    # Per container, because the callers ask about different ones. `api_env` is
    # whatever a test says the API was started with, one KEY=VALUE per line; unset
    # means it carries nothing the caller is looking for, which is the ordinary
    # case.
    case "$*" in
      *HostConfig.NanoCpus*)
        # v0.9.7: the Docker limits the backup-verify container was CREATED with.
        printf '%s %s\n' "$(read_state verify_nanocpus 700000000)" "$(read_state verify_memory 536870912)"
        ;;
      *'{{.HostConfig.Memory}}'*)
        # SFR A2: the memory limit the recovery container was CREATED with.
        printf '%s\n' "$(read_state recovery_memory 1717567488)"
        ;;
      *'{{.Image}}'*)
        # The image a container was created FROM, which is what makes the
        # provenance comparison possible: `status` asks whether the API's build
        # identity is its own image's or something that replaced it, and that needs
        # both halves.
        #
        # THREE lookups can fail and each must silence the report, so each has its
        # own state: `image_absent` is this one, `container_env_fails` is the
        # container's environment and `image_env_fails` is the image's. A guard that
        # covered only this one let a failure of either other report every stamped
        # value as an override.
        [ "$(read_state image_absent 0)" = 1 ] || printf 'sha256:fakeimageid\n'
        ;;
      *Config.Env*)
        case "$*" in
          *fakeapicontainerid*)
            [ "$(read_state container_env_fails 0)" != 1 ] || exit 1
            # The API's environment, as Docker actually resolves it: the IMAGE's
            # own ENV, with anything the container was created with on top.
            #
            # Modelling the image's stamped BUILD_* is not decoration. The real
            # Dockerfile stamps all three on every build (lines 89-92), so a fake
            # API container carrying none of them is a container no release
            # produces — and against that fake a check that merely asked whether
            # the keys were PRESENT passed every test while warning every real
            # installation. A fake that cannot express the ordinary case cannot
            # falsify anything about it.
            #
            # One entry per key, like `docker inspect`, rather than the override
            # first and the image after: a duplicate-key listing would let a reader
            # that took the LAST match pass here and be wrong in production.
            #
            # Rendered for the template the caller passed — see
            # fake_render_config_env for why the template is inspected rather
            # than assumed.
            {
              printf 'NODE_ENV=production\n'
              fake_image_env
              [ -z "$(read_state api_env '')" ] || printf '%s\n' "$(read_state api_env '')"
            } | fake_render_config_env "$*" || exit 1
            ;;
          *)
            {
              printf 'NEXA_DOMAIN=example.test\n'
              printf 'NEXA_EDGE_CONFIG=%s\n' "$(read_state edge_running unset)"
            } | fake_render_config_env "$*" || exit 1
            ;;
        esac
        ;;
      *) printf '\n' ;;
    esac
    exit 0
    ;;
  compose)
    shift
    # Skip the global flags so the subcommand can be found.
    while [ $# -gt 0 ]; do
      case "$1" in
        --env-file | -f | -p | --project-name) shift 2 ;;
        *) break ;;
      esac
    done
    case "${1:-}" in
      config)
        # `compose config --services`, which readiness uses to learn which of
        # the services it requires this TOPOLOGY actually defines.
        #
        # State-driven, because the interesting case is a rollback: the target
        # release's compose.yml is activated before the wait, and a release
        # that predates the monitor does not define one. `compose_services` is
        # how a test says which topology is live.
        case "$*" in
          *--services*)
            printf '%s\n' $(read_state compose_services "api worker monitor postgres redis caddy")
            ;;
          *--format*json*)
            # `compose config --format json`, which `botctl status` asks for the
            # RESOLVED application environment.
            #
            # The resolved values come from `compose_env` — a test says what Compose
            # produces — and NOT from parsing nexa.env. That is deliberate. Resolving
            # env_file semantics is Compose's job now, so a fake that parsed the file
            # would be asserting MY parser against itself: every shape test would pass
            # because the fake stripped the comment, not because Compose does. The
            # agreement with the real parser is established by running real Compose,
            # recorded in docs/config-upgrade-falsification.md; what these tests check
            # is that `status` reports what Compose told it.
            #
            # `compose_config_fails` expresses the other important answer: a
            # configuration Compose REFUSES, where no value is in force at all.
            #
            # A refusal says WHY on stderr, as Compose does — and Compose's reason can
            # echo the offending value, which is what `compose_config_stderr` lets a
            # test express. `compose_env_json` states the resolved environment as a raw
            # JSON object for a value the line-based `compose_env` cannot spell, such as
            # one containing a newline; `compose_service_missing` produces a document
            # that defines no `api` at all.
            if [ "$(read_state compose_config_fails 0)" = 1 ]; then
              read_state compose_config_stderr 'failed to read nexa.env: line 3: unterminated quoted value' >&2
              printf '\n' >&2
              exit 1
            fi
            if [ "$(read_state compose_service_missing 0)" = 1 ]; then
              printf '{"services":{}}\n'
              exit 0
            fi
            COMPOSE_ENV="$(read_state compose_env '')" COMPOSE_ENV_JSON="$(read_state compose_env_json '')" python3 -c '
import json, os, sys

env = {}
if os.environ.get("COMPOSE_ENV_JSON"):
    env = json.loads(os.environ["COMPOSE_ENV_JSON"])
else:
    for line in (os.environ.get("COMPOSE_ENV") or "").split(chr(10)):
        if not line or "=" not in line:
            continue
        key, _, value = line.partition("=")
        env[key] = value
print(json.dumps({"services": {"api": {"environment": env}}}))
'
            ;;
          *) : ;;
        esac
        exit 0
        ;;
      ps)
        # `ps_hang`: a daemon that stops answering. `exec` so the sleeper IS the process
        # the caller's `timeout` signals; a child left behind would outlive the test.
        # Only the readiness poll (`ps --all --format json`): the edge check inside `up`
        # also calls `ps`, and a test of the WAIT must get past it to reach the wait.
        case "$*" in
          *'--all'*) [ "$(read_state ps_hang 0)" = "0" ] || exec sleep 600 ;;
        esac
        # A `case` rather than `printf | grep -q`: the pipeline form takes the
        # WRONG BRANCH if printf is killed by SIGPIPE when grep matches early,
        # which would make the fake answer with the table format where JSON was
        # asked for — and readiness would silently never be detected.
        case "$*" in
          *'--services --status running'*)
            # `botctl move export`'s freeze: which services are running now.
            printf '%s\n' $(read_state running_services "api worker monitor recovery postgres redis caddy backup-verify")
            ;;
          *'--format json'*)
            # A leftover `compose run` container, if a test asked for one.
            #
            # It reports Health "starting", and that detail is the entire
            # point. Compose builds a one-off from the SAME service config, so
            # it carries the same HEALTHCHECK and its health monitor records
            # `starting` before it exits — and Docker retains the last status
            # after exit. An earlier version of this fixture emitted no Health
            # field at all, which is the one shape under which a "prefer an
            # entry that reports a Health" rule looks correct. It was a fixture
            # chosen to make the test pass rather than to model reality, and it
            # concealed a parser that preferred the corpse over the running
            # container.
            #
            # And, like real compose, an EXITED container is listed only with
            # `--all`. Without modelling that, the caller's `--all` is
            # decorative and the fast-fail it makes reachable is untestable.
            if [ "$(read_state stale_run 0)" != "0" ]; then
              case "$*" in
                *--all*) printf '{"Service":"api","State":"exited","Health":"starting"}\n' ;;
              esac
            fi
            # The api container itself having DIED is a different fixture from
            # a leftover one-off: compose lists no running entry at all, only
            # the corpse, and only with `--all`. Emitting a running api
            # alongside it would model nothing that happens.
            if [ "$(read_state api_gone 0)" != "0" ]; then
              case "$*" in
                *--all*) printf '{"Service":"api","State":"exited","Health":"starting"}\n' ;;
              esac
              exit 0
            fi
            # Health is per-IMAGE when a test asks for it. Without that, the
            # fake has one global health and "the target is unhealthy but the
            # previous release is healthy" cannot be expressed — so the test
            # named for the back-out branch actually landed on the panic
            # branch, and the branch the documentation promises had no
            # coverage at all.
            printf '{"Service":"api","State":"running","Health":"%s"}\n' \
              "$(read_state "api_health_${NEXA_IMAGE##*@}" "$(read_state api_health healthy)")"
            # The worker, the same way: per-image health, and a container that
            # died is listed only with `--all` and only as its corpse. A
            # `worker_state` of `restarting` models the crash loop compose
            # shows for a process that keeps exiting under `restart:
            # unless-stopped` — running is never reported for it.
            _worker_state="$(read_state "worker_state_${NEXA_IMAGE##*@}" "$(read_state worker_state running)")"
            case "$_worker_state" in
              running)
                printf '{"Service":"worker","State":"running","Health":"%s"}\n' \
                  "$(read_state "worker_health_${NEXA_IMAGE##*@}" "$(read_state worker_health healthy)")"
                ;;
              exited | dead)
                case "$*" in
                  *--all*) printf '{"Service":"worker","State":"%s"}\n' "$_worker_state" ;;
                esac
                ;;
              absent) ;;
              *) printf '{"Service":"worker","State":"%s"}\n' "$_worker_state" ;;
            esac
            # The monitor, modelled exactly like the worker. It is the third
            # required service: panel health is written by that process and
            # nowhere else, so a release whose monitor is dead reports every
            # panel's health frozen at whatever it last was.
            _monitor_state="$(read_state "monitor_state_${NEXA_IMAGE##*@}" "$(read_state monitor_state running)")"
            case "$_monitor_state" in
              running)
                printf '{"Service":"monitor","State":"running","Health":"%s"}\n' \
                  "$(read_state "monitor_health_${NEXA_IMAGE##*@}" "$(read_state monitor_health healthy)")"
                ;;
              exited | dead)
                case "$*" in
                  *--all*) printf '{"Service":"monitor","State":"%s"}\n' "$_monitor_state" ;;
                esac
                ;;
              absent) ;;
              *) printf '{"Service":"monitor","State":"%s"}\n' "$_monitor_state" ;;
            esac
            # The provisioner, the same way (Round 4 PR-H: `botctl restart background`
            # restarts it and then waits for readiness, which requires it whenever the
            # topology defines it). Listed only for a topology that defines one, so the
            # older fixtures that do not are unchanged.
            case " $(read_state compose_services 'api worker monitor postgres redis caddy') " in
              *' provisioner '*)
                _prov_state="$(read_state provisioner_state running)"
                case "$_prov_state" in
                  running)
                    printf '{"Service":"provisioner","State":"running","Health":"%s"}\n' \
                      "$(read_state provisioner_health healthy)"
                    ;;
                  absent) ;;
                  *) printf '{"Service":"provisioner","State":"%s"}\n' "$_prov_state" ;;
                esac
                ;;
            esac
            # The recovery role, the same way (`botctl cutover preflight` requires it: it runs
            # the import's executor and the rollback restore). Listed only for a topology that
            # defines one.
            case " $(read_state compose_services 'api worker monitor postgres redis caddy') " in
              *' recovery '*)
                _rec_state="$(read_state recovery_state running)"
                case "$_rec_state" in
                  running)
                    printf '{"Service":"recovery","State":"running","Health":"%s"}\n' \
                      "$(read_state recovery_health healthy)"
                    ;;
                  absent) ;;
                  *) printf '{"Service":"recovery","State":"%s"}\n' "$_rec_state" ;;
                esac
                ;;
            esac
            # And the EDGE, modelled the same way. It is the only container
            # that publishes a port, so an installation whose api, worker and
            # monitor are all healthy behind an edge that never started is one
            # nobody can reach — and readiness used not to ask. The edge also
            # depends on the Web Admin publisher completing successfully, so a
            # failed asset publication produces exactly this shape and has no
            # other symptom.
            _caddy_state="$(read_state "caddy_state_${NEXA_IMAGE##*@}" "$(read_state caddy_state running)")"
            case "$_caddy_state" in
              running)
                printf '{"Service":"caddy","State":"running","Health":"%s"}\n' \
                  "$(read_state "caddy_health_${NEXA_IMAGE##*@}" "$(read_state caddy_health healthy)")"
                ;;
              exited | dead)
                case "$*" in
                  *--all*) printf '{"Service":"caddy","State":"%s"}\n' "$_caddy_state" ;;
                esac
                ;;
              absent) ;;
              *) printf '{"Service":"caddy","State":"%s"}\n' "$_caddy_state" ;;
            esac
            ;;
          *-q*)
            # `compose ps -q SERVICE` — the container id the caller then inspects.
            # Empty when that service is not running, which is how
            # `nexa_verify_edge_config` reports "there is nothing serving it" and
            # how `nexa_running_env_value` reports "cannot say".
            #
            # Dispatched on the SERVICE, because it used to answer the edge's id
            # whatever was asked. `status_capabilities` inspects the WORKER, and
            # against a fake that handed it the edge's id it would have read the
            # edge's environment, found none of the keys it wanted, and reported
            # "cannot say" — passing its tests for the wrong reason.
            case "$*" in
              *backup-verify*)
                case "$(read_state verify_state running)" in
                  absent | exited | dead) : ;;
                  *) printf 'fakeverifycontainerid\n' ;;
                esac
                ;;
              *' api'* | *'api '*)
                case "$(read_state api_state running)" in
                  absent | exited | dead) : ;;
                  *) printf 'fakeapicontainerid\n' ;;
                esac
                ;;
              *)
                case "$(read_state caddy_state running)" in
                  absent | exited | dead) : ;;
                  *) printf 'fakecaddycontainerid\n' ;;
                esac
                ;;
            esac
            ;;
          *)
            printf 'api running healthy\npostgres running healthy\nredis running healthy\n'
            ;;
        esac
        exit 0
        ;;
      # Per-image, like health, so "the target will not start but the previous
      # release does" is expressible. With one global value the back-out could
      # never succeed, and the branch that reports it had no coverage.
      up)
        [ "$(read_state up_hang 0)" = "0" ] || exec sleep 600
        _up_status="$(read_state "up_exit_${NEXA_IMAGE##*@}" "$(read_state up_exit 0)")"
        # A forced recreation of JUST the edge, which is what botctl falls back
        # to when `up -d` left the container alone.
        case "$*" in
          *--force-recreate*caddy*)
            [ "$(read_state edge_recreate_exit 0)" = "0" ] || exit 1
            if [ "$(read_state edge_never 0)" = "0" ] && [ -n "${NEXA_EDGE_CONFIG:-}" ]; then
              printf '%s' "$NEXA_EDGE_CONFIG" >"${FAKE_DIR}/edge_running"
            fi
            exit "$_up_status"
            ;;
        esac
        # An ordinary `up -d`. It adopts the generation the way a real compose
        # does when a service's environment changed — unless a test says the
        # edge is sticky, which is the defect being reproduced.
        if [ "$_up_status" = "0" ] &&
          [ "$(read_state edge_sticky 0)" = "0" ] &&
          [ "$(read_state edge_never 0)" = "0" ] &&
          [ -n "${NEXA_EDGE_CONFIG:-}" ]; then
          printf '%s' "$NEXA_EDGE_CONFIG" >"${FAKE_DIR}/edge_running"
        fi
        exit "$_up_status"
        ;;
      run)
        # `--status` is a READ, and the only thing it puts on stdout is one
        # word. Modelled here rather than stubbed at the shell level, so the
        # installer's own `owner_state` — the pipeline included — is what the
        # tests exercise.
        case "$*" in
          *'customers-prune.cli.js'*)
            # `botctl customers prune-empty`: the listing prints a Persian line carrying the
            # count (`prune_count`); `list --count` prints just the number; `apply` is recorded
            # in the docker log, whose argv the test reads, and may be made to fail.
            case "$*" in
              *' list --count'*) printf '%s\n' "$(read_state prune_count 3)"; exit "$(read_state prune_list_exit 0)" ;;
              *' list'*)
                printf 'مشتریان بدون هیچ وابستگی: %s مورد\n' "$(read_state prune_count 3)"
                exit "$(read_state prune_list_exit 0)"
                ;;
              *' apply '*) exit "$(read_state prune_apply_exit 0)" ;;
            esac
            exit 0
            ;;
          *'move.cli.js export'*)
            # `botctl move export` (Phase 6B PR-4): the password arrives on STDIN (recorded, so a
            # test proves it IS here and nowhere in argv); the one parsed line names the bundle
            # inside the container, with the SHA-256 of what the fake `cat` below streams out.
            cat >"${FAKE_DIR}/move_password_stdin"
            printf '{"level":30,"msg":"a container log line on stdout"}\n'
            if [ "$(read_state move_export_exit 0)" != 0 ]; then
              printf 'move.member_failed: The archive of hosted bot x did not reach a verified success\n' >&2
              exit "$(read_state move_export_exit 0)"
            fi
            printf 'NEXA-MOVE bundle=/var/lib/nexa/backups/.cli-move-fake1/work/nexa-move.7z bytes=10 sha256=%s\n' \
              "$(printf '%s' "$(read_state move_bundle_reported FAKEBUNDLE)" | sha256sum | cut -d' ' -f1)"
            exit 0
            ;;
          *'--entrypoint cat api /var/lib/nexa/backups/.cli-move-'*)
            printf '%s' FAKEBUNDLE
            exit "$(read_state move_cat_exit 0)"
            ;;
          *'--entrypoint rm api -rf -- /var/lib/nexa/backups/.cli-move-'*)
            printf '%s\n' "${*##* }" >>"${FAKE_DIR}/move_removed"
            exit 0
            ;;
          *' move-store'*)
            cat >"${FAKE_DIR}/move_bundle_in"
            printf '/var/lib/nexa/backups/.cli-move-fake2\n'
            exit "$(read_state move_store_exit 0)"
            ;;
          *'move.cli.js import-installation'*)
            cat >"${FAKE_DIR}/move_import_password"
            printf 'restore (fake)\n'
            exit "$(read_state move_import_exit 0)"
            ;;
          *'move.cli.js import-hosted'*)
            cat >"${FAKE_DIR}/move_hosted_password"
            printf 'CHECKLIST-FA (fake)\n'
            exit "$(read_state move_hosted_exit 0)"
            ;;
          *'move.cli.js verify'*)
            printf 'VERIFY-TABLE (fake)\n'
            exit "$(read_state move_verify_exit 0)"
            ;;
          *'admin-password-reset.cli.js'*)
            # `botctl admin reset-password`: what the one-off container received on STDIN.
            # Argv is in the docker log, which a test greps for the password to prove it
            # is not there; the stdin is recorded here so the test can prove it IS here.
            cat >"${FAKE_DIR}/password_stdin"
            exit "$(read_state password_cli_exit 0)"
            ;;
          *'cutover-rehearse.cli.js'*)
            # `botctl cutover rehearse`: what the one-off container received. The secret is
            # recorded from the ENVIRONMENT (argv is in the docker log, which a test reads
            # for the key text), and the mounted directory is listed while it exists.
            printf '%s' "${NEXA_REHEARSAL_PACKAGE_KEY:-${NEXA_REHEARSAL_PACKAGE_PASSPHRASE:-}}" \
              >"${FAKE_DIR}/rehearse_secret"
            _mount=""
            _prev=""
            for _arg in "$@"; do
              [ "$_prev" = "-v" ] && _mount="${_arg%%:*}"
              _prev="$_arg"
            done
            if [ -n "$_mount" ] && [ -d "$_mount" ]; then
              (cd "$_mount" && find . -type f -printf '%P %m\n' | sort) >"${FAKE_DIR}/rehearse_mount"
              stat -c '%a' "$_mount" >"${FAKE_DIR}/rehearse_mount_mode"
              printf '%s' "$_mount" >"${FAKE_DIR}/rehearse_mount_path"
            fi
            if [ "$(read_state rehearse_hold 0)" = "1" ]; then
              # A rehearsal that is still running: it records its pid and process group,
              # then holds until the test releases it (or a TERM arrives), and records
              # whether the package it is reading was still there at that moment.
              if [ "$(read_state rehearse_zombie 0)" = "1" ]; then
                # A member of the group that dies and is never reaped: its parent leaves for a
                # session of its own. Wait for the child to exit without reaping it, so
                # the fixture cannot race Bash's background job reaper. The file holds
                # the parent's pid, then the zombie's.
                python3 -c '
import os, sys, time

child = os.fork()
if child == 0:
    os._exit(0)
os.setsid()
os.waitid(os.P_PID, child, os.WEXITED | os.WNOWAIT)
with open(sys.argv[1], "w") as marker:
    marker.write(f"{os.getpid()} {child}\n")
time.sleep(600)
' "${FAKE_DIR}/rehearse_zombie" </dev/null >/dev/null 2>&1 &
              fi
              printf '%s %s' "$$" "$(ps -o pgid= -p "$$" | tr -d ' ')" >"${FAKE_DIR}/rehearse_running"
              trap '[ -f "${_mount}/rehearsal.nxpkg" ] && _seen=present || _seen=missing
                printf "%s" "$_seen" >"${FAKE_DIR}/rehearse_mount_on_term"; sleep 0.5; exit 143' TERM
              while [ ! -e "${FAKE_DIR}/rehearse_release" ]; do sleep 0.05; done
              if [ -f "${_mount}/rehearsal.nxpkg" ]; then _seen=present; else _seen=missing; fi
              printf '%s' "$_seen" >"${FAKE_DIR}/rehearse_mount_after"
            fi
            printf 'Cutover rehearsal (fake)\ngo/no-go: %s\n' "$(read_state rehearse_verdict GO)"
            exit "$(read_state rehearse_exit 0)"
            ;;
          *'migrate.js --check'*)
            # `botctl cutover preflight`: the read-only migration check, one word on stdout.
            printf '%s\n' "$(read_state migrate_check current)"
            exit "$(read_state migrate_check_exit 0)"
            ;;
          *'backup.cli.js list'*)
            # `botctl cutover preflight`: recent backup runs, the CLI's own line format
            # (`<startedAt> <id> <trigger> <state> <verified|unverified> <delivery> [CLEANUP-INCOMPLETE]`).
            read_state backup_list 'No backup has ever run on this installation.'
            printf '\n'
            exit "$(read_state backup_list_exit 0)"
            ;;
          *--status*)
            [ "$(read_state owner_state_exit 0)" = "0" ] || exit 1
            printf '%s\n' "$(read_state owner_state none)"
            # The CLI's explanation, which goes to STDERR (R12 F2 item 7: the
            # per-bot webhook secret lines among it). Empty unless a test sets it.
            read_state status_stderr '' >&2
            exit 0
            ;;
          *shutdown-check*)
            # The gate `botctl secrets disable-v1` acts on. Modelled here rather
            # than stubbed at the shell level, so the command's own handling of
            # a refusal is what the tests exercise.
            if [ "$(read_state shutdown_ready 1)" = "1" ]; then
              printf 'READY: no v1 ciphertext, no key-id mismatch, canonical keyring.\n'
              exit 0
            fi
            printf 'NOT READY to disable v1:\n  - 3 row(s) still hold a v1 envelope.\n'
            exit 1
            ;;
          *'secrets.cli.js status --json'*)
            # What `botctl status` asks the application for: counts and
            # booleans, or nothing when the stack cannot answer.
            [ "$(read_state secrets_json_exit 0)" = "0" ] || exit 1
            read_state secrets_json '{"format":"canonical","acceptV1":false,"explicit":false,"v1Rows":0,"rows":4,"mismatched":0}'
            printf '\n'
            exit 0
            ;;
          *--preflight*)
            # The pre-migration check, run by the TARGET image before the
            # migration. Its refusal has its own exit code (2) and its own
            # sentence, and `botctl update` must relay both.
            if [ "$(read_state preflight_exit 0)" != "0" ]; then
              printf '%s\n' "$(read_state preflight_message "Migration preflight failed: this database has 2 tenants with kind = 'PRIMARY', and migration 0015_single_primary_tenant requires exactly one. Nothing was migrated.")" >&2
              exit "$(read_state preflight_exit 0)"
            fi
            printf 'Migration preflight passed for postgres://***@postgres:5432/nexa\n' >&2
            exit 0
            ;;
        esac
        exit "$(read_state run_exit 0)" ;;
      exec)
        # v0.9.7: the one SELECT botctl makes for the backup CPU setting. Empty is
        # "nothing stored"; `backup_cpu_query_fails` is a database that did not answer.
        case "$*" in
          # ADR-0037: the application role's SQL arrives on stdin (it carries the
          # password, which must never be an argument). Kept for the assertions;
          # `app_role_fails` is a database that refused it.
          *ON_ERROR_STOP=1*)
            cat >"${FAKE_DIR}/app_role_sql"
            [ "$(read_state app_role_fails 0)" != 1 ] || exit 1
            exit 0
            ;;
          *backup.cpu_limit_percent*)
            [ "$(read_state backup_cpu_query_fails 0)" != 1 ] || exit 1
            printf '%s\n' "$(read_state backup_cpu_percent '')"
            exit 0
            ;;
        esac
        # Stand in for pg_dump: emit something that looks like a real dump so
        # the backup's own integrity checks have something to check.
        if [ "$(read_state exec_exit 0)" != "0" ]; then exit 1; fi
        printf -- '-- PostgreSQL database dump\n'
        if [ "$(read_state empty_dump 0)" != "0" ]; then
          # A database that exists and has no tables: plausible-looking, and
          # worthless.
          for _ in $(seq 1 40); do
            printf 'SET statement_timeout = 0;\n'
          done
          printf -- '-- PostgreSQL database dump complete\n'
          exit 0
        fi
        printf 'CREATE TABLE public.tenants (id uuid NOT NULL);\n'
        printf 'CREATE TABLE public.notifications (id uuid NOT NULL);\n'
        for _ in $(seq 1 80); do
          printf -- '-- padding so the size check has something to measure ------------\n'
        done
        printf -- '-- PostgreSQL database dump complete\n'
        exit 0
        ;;
      # `compose restart SERVICE...` (`botctl restart background`): restarts what is
      # running, from the image it was created from. `restart_exit` models a refusal.
      restart) exit "$(read_state restart_exit 0)" ;;
      # `logs_<service>` holds what `compose logs <service>` prints, when a test sets it.
      logs)
        for _arg in "$@"; do _svc="$_arg"; done
        cat "${FAKE_DIR}/logs_${_svc}" 2>/dev/null
        exit 0
        ;;
      *) exit 0 ;;
    esac
    ;;
  run)
    # `docker run --rm --entrypoint tar <image> -cf - -C /app deploy`: how the
    # update reads the TARGET release's host assets out of its own image.
    case "$*" in
      *'--entrypoint tar'*)
        _ref=""
        for _arg in "$@"; do
          case "$_arg" in
            */nexa@*) _ref="${_arg##*@}" ;;
          esac
        done
        if [ "$(read_state "assets_missing_${_ref}" "$(read_state assets_missing 0)")" != "0" ]; then
          # A release built before the image carried its host assets. `tar`
          # would not be there either, so the container fails to start.
          exit 127
        fi
        _dir="${FAKE_DIR}/assets/${_ref}"
        # A per-digest fixture if a test seeded one, otherwise the default set
        # every release carries. Without the fallback every existing update
        # test would have to know about host assets to keep passing.
        [ -d "${_dir}/deploy" ] || _dir="${FAKE_DIR}/assets/default"
        [ -d "${_dir}/deploy" ] || exit 1
        if [ "$(read_state assets_truncated 0)" != "0" ]; then
          # An extraction that dies part-way: the tar stream stops after the
          # first file. `tar -x` reports the short read, and nothing may be
          # activated from what landed.
          tar -cf - -C "$_dir" deploy | head -c 1024
          exit 1
        fi
        exec tar -cf - -C "$_dir" deploy
        ;;
    esac
    exit 0
    ;;
  *)
    exit 0
    ;;
esac
FAKE
  chmod +x "${FAKE_DIR}/bin/docker"

  setup_fake_tools

  PATH="${FAKE_DIR}/bin:${PATH}"
  export PATH
  hash -r

  # Every image carries a host-asset set unless a test says otherwise.
  mkdir -p "${FAKE_DIR}/assets/default"
  write_asset_set "${FAKE_DIR}/assets/default/deploy" B
}

fake_set() { printf '%s' "$2" >"${FAKE_DIR}/$1"; }
docker_log() { cat "$DOCKER_LOG" 2>/dev/null || true; }
reset_docker_log() { : >"$DOCKER_LOG"; }

# Read one field out of a release manifest under the CURRENT fake root.
#
# Deliberately not `nexa_manifest_field`: the library is sourced once, so its
# `NEXA_RELEASES_DIR` is frozen to whichever root existed at source time and
# would answer about a directory that was deleted three tests ago.
manifest_field() {
  local version="$1" field="$2"
  python3 -c '
import json, sys
try:
    with open(sys.argv[1], "r", encoding="utf-8") as handle:
        data = json.load(handle)
except OSError:
    sys.exit(1)
value = data.get(sys.argv[2])
if value is None:
    sys.exit(1)
print(value)
' "${NEXA_STATE_DIR}/releases/${version}.json" "$field"
}

# Record a release as installed.
seed_release() {
  local version="$1" digest="$2"
  # shellcheck disable=SC2154
  python3 -c '
import json, sys
with open(sys.argv[1], "w", encoding="utf-8") as handle:
    json.dump({
        "version": sys.argv[2],
        "commit": "c0ffee",
        "digest": sys.argv[3],
        "image": "registry.test/nexa@" + sys.argv[3],
        "recordedAt": "2026-01-01T00:00:00Z",
    }, handle)
' "${NEXA_STATE_DIR}/releases/${version}.json" "$version" "$digest"
  printf '%s\n' "$version" >"${NEXA_STATE_DIR}/current"
  # A release the installation passed through has its host assets recorded,
  # because every path that makes one current records them. A fixture without
  # them is an installation that predates the mechanism, which is a state worth
  # constructing deliberately and not worth every other test starting from.
  stage_release_assets "$digest" "$version"
  # deploy.env has to agree with the manifest, because a real installation's
  # does: they are written together by the same commit. A fixture where they
  # disagree is an installation mid-interrupted-update, which is a state worth
  # testing deliberately and not worth every other test starting from.
  set_deploy_image "registry.test/nexa@${digest}"
}

# Record a release's host assets where the library keeps them: under the
# DIGEST, which is how the library addresses them (C9).
stage_release_assets() {
  local digest="$1" label="$2"
  local dir="${NEXA_STATE_DIR}/assets/${digest#sha256:}"
  rm -rf "$dir"
  mkdir -p "$dir"
  write_asset_set "$dir" "$label"
  printf 'seeded\n' >"${dir}/release"
}
assets_dir_for() { printf '%s/assets/%s' "$NEXA_STATE_DIR" "${1#sha256:}"; }

# Rewrite deploy.env's NEXA_IMAGE without going through the library, so a test
# can construct a state the library would refuse to write.
set_deploy_image() {
  local image="$1" file="${NEXA_CONFIG_DIR}/deploy.env"
  grep -v '^NEXA_IMAGE=' -- "$file" >"${file}.new" || true
  printf 'NEXA_IMAGE=%s\n' "$image" >>"${file}.new"
  mv -f "${file}.new" "$file"
  chmod 0600 "$file"
}
