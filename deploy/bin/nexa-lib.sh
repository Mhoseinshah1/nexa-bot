#!/usr/bin/env bash
# Shared by the installer and by botctl. Installed to /opt/nexa/lib/nexa-lib.sh.
#
# Everything here assumes every external string is hostile: a version an
# operator typed, a domain pasted from a ticket, a value read out of a file.
# Nothing is ever `eval`ed, nothing is interpolated into a shell string that is
# then re-parsed, and every expansion is quoted.
#
# shellcheck shell=bash

# --- Where things live -------------------------------------------------------
#
# Four locations with four different lifetimes, which is the whole point of
# separating them:
#
#   /opt/nexa      deployment assets that belong to a release. Replaced.
#   /etc/nexa      configuration and secrets. Survives every update. 0700.
#   /var/lib/nexa  release manifests and the current/previous pointers.
#   /var/backups   database dumps. Survives everything.
#
# Overridable ONLY so the test harness can run against a temporary root. A
# production install never sets these.
NEXA_ROOT="${NEXA_ROOT:-}"
NEXA_DEPLOY_DIR="${NEXA_DEPLOY_DIR:-${NEXA_ROOT}/opt/nexa/deploy}"
NEXA_LIB_DIR="${NEXA_LIB_DIR:-${NEXA_ROOT}/opt/nexa/lib}"
NEXA_CONFIG_DIR="${NEXA_CONFIG_DIR:-${NEXA_ROOT}/etc/nexa}"
NEXA_STATE_DIR="${NEXA_STATE_DIR:-${NEXA_ROOT}/var/lib/nexa}"
NEXA_BACKUP_DIR="${NEXA_BACKUP_DIR:-${NEXA_ROOT}/var/backups/nexa}"
NEXA_BIN_DIR="${NEXA_BIN_DIR:-${NEXA_ROOT}/usr/local/bin}"
# Where a long botctl command run in the foreground (`--allow-foreground`) copies its output,
# so a dropped SSH session does not take the only record of the run with it.
NEXA_LOG_DIR="${NEXA_LOG_DIR:-${NEXA_ROOT}/var/log/nexa}"
# The lock lives in the state directory, NOT in /var/lock.
#
# On Ubuntu /var/lock is a symlink to /run/lock, which is mode 1777. Two things
# follow. The installer would have to create a directory there, and `install -d`
# on an existing one CHANGES ITS MODE — so installing Nexa would have dropped
# the sticky bit off a host directory the rest of the system shares. And any
# local user could create nexa.lock first and hold flock on it, so every future
# `botctl update` would refuse with "another operation is already running" and
# no operation would be running. Neither needs privilege to arrange.
#
# /var/lib/nexa is 0750 and root-owned. The lock has the same reachability as
# the release state it protects, which is the correct answer to both.
NEXA_LOCK_FILE="${NEXA_LOCK_FILE:-${NEXA_STATE_DIR}/nexa.lock}"

NEXA_RELEASES_DIR="${NEXA_STATE_DIR}/releases"
NEXA_CURRENT_FILE="${NEXA_STATE_DIR}/current"
NEXA_PREVIOUS_FILE="${NEXA_STATE_DIR}/previous"

# Host assets, staged per release.
#
# `botctl` itself, its library, the compose file, the env template and the
# Caddy configuration live on the HOST, outside the immutable image. They are
# release-versioned behaviour — `botctl secrets` exists in one release and not
# the previous one — so a release that moves the image without moving them
# leaves an installation running B and operated by A's tooling. That is exactly
# what a real staging host showed: `botctl version` reported v0.1.0-staging.5
# while `botctl secrets status` answered `unknown command "secrets"`.
#
# Each release's set is staged here under its version, so an update can install
# the target's assets and a rollback can put the previous release's back.
NEXA_ASSETS_DIR="${NEXA_STATE_DIR}/assets"

# The image repository. A release is `${NEXA_IMAGE_REPO}@sha256:...`.
NEXA_IMAGE_REPO="${NEXA_IMAGE_REPO:-ghcr.io/mhoseinshah1/nexa-bot}"

# How many previous releases' manifests are kept. Bounded and stated, rather
# than growing without limit — one is the minimum that makes rollback possible,
# and five leaves room to look back at what changed.
NEXA_KEEP_RELEASES="${NEXA_KEEP_RELEASES:-5}"

# --- Output ------------------------------------------------------------------
#
# Nothing in this file ever prints a value read out of a secret file. The
# functions that touch secrets say what they DID, never what they saw.
nexa_log() { printf '%s\n' "$*"; }
nexa_step() { printf '\033[1m==>\033[0m %s\n' "$*"; }
nexa_ok() { printf '\033[32mok\033[0m    %s\n' "$*"; }
nexa_warn() { printf '\033[33mwarn\033[0m  %s\n' "$*" >&2; }
nexa_die() {
  printf '\033[31merror\033[0m %s\n' "$*" >&2
  exit 1
}

# --- Validation --------------------------------------------------------------
#
# Every one of these is a value that reaches a filesystem path, a container
# image reference or a compose invocation. A rejected value is better than a
# quoted one, because quoting protects this script and says nothing about what
# the value would do three layers down.

# A release version. Deliberately narrow: it becomes part of a filename and of
# an image tag. `..` and `/` are impossible by construction rather than by
# stripping, so no path traversal is reachable from a version string.
nexa_valid_version() {
  [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] && [[ $1 != *..* ]]
}

# A DNS name. Length-bounded, label-structured, no scheme, no path, no port.
nexa_valid_domain() {
  [[ $1 =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]] &&
    [ ${#1} -le 253 ]
}

# Operator-configured aliases of the primary site, as space-separated DNS names.
nexa_valid_compatibility_domains() {
  local primary="$1" domains="$2" domain seen="," IFS=' '
  local -a entries
  [ -n "$domains" ] || return 0
  [[ "$domains" =~ ^[a-z0-9.-]+(\ [a-z0-9.-]+)*$ ]] || return 1
  read -r -a entries <<< "$domains"
  for domain in "${entries[@]}"; do
    nexa_valid_domain "$domain" && [[ "$domain" != "$primary" && "$seen" != *",${domain},"* ]] || return 1
    seen+="${domain},"
  done
}

# An image digest, as `sha256:` plus exactly 64 lowercase hex characters.
nexa_valid_digest() {
  [[ $1 =~ ^sha256:[0-9a-f]{64}$ ]]
}

nexa_require_version() {
  nexa_valid_version "$1" ||
    nexa_die "\"$1\" is not a usable version: letters, digits, dot, dash and underscore only, up to 64 characters."
}

# The shape of an assignment line, as COMPOSE recognises one.
#
# Not `^KEY=`. Compose accepts leading whitespace before the key and an `export `
# prefix, and both were MEASURED — `  E=indented` and `export B=true` each reach the
# container with the value they look like they have. A matcher anchored on `^KEY=`
# read both as ABSENT, so the reader reported the schema DEFAULT: `export
# PANEL_MONITOR_ENABLED=false` came out as `panel monitor on`, which is the next
# start turning the monitor off while `status` says it is running.
#
# ONE definition, used by everything that finds, reads or removes an assignment,
# because a detector and a rewriter that disagree about what an assignment looks like
# produce an update that reports a line removed while it is still in the file — and
# then reports it again on the next run.
nexa_env_key_pattern() { printf '^[[:space:]]*(export[[:space:]]+)?%s=' "$1"; }


# --- Reading configuration ---------------------------------------------------

# Read ONE value out of a KEY=VALUE file, without sourcing it.
#
# `source` would execute the file. These files are ours and 0600 root-owned, so
# that is not the threat today — but a maintenance CLI that executes its own
# configuration is one editing mistake away from being a shell injection, and
# the parse costs nothing.
#
# Prints the value; returns 1 when the key is absent.
nexa_env_value() {
  local file="$1" key="$2" line
  [ -r "$file" ] || return 1
  # The LAST assignment wins, matching how a shell would read the file.
  line="$(grep -E "$(nexa_env_key_pattern "$key")" -- "$file" | tail -n 1 || true)"
  [ -n "$line" ] || return 1
  local value="${line#*=}"
  # Strip one layer of surrounding quotes if present.
  if [[ $value == \"*\" ]]; then value="${value:1:${#value}-2}"; fi
  if [[ $value == \'*\' ]]; then value="${value:1:${#value}-2}"; fi
  printf '%s' "$value"
}

# --- Docker Compose ----------------------------------------------------------
#
# One place that knows how the deployment is invoked. `--env-file` supplies the
# non-secret interpolation values; the per-service `env_file:` entries inside
# the compose file supply the application configuration, and the Docker daemon
# reads those as root so no container needs permission to.
#
# NEXA_COMPOSE_TIMEOUT (seconds), when set, bounds THIS call. A `compose ps` or `up -d`
# against a wedged daemon never returns on its own, and every wait built on it then
# hangs with it: the operator sees a command that does nothing and has no way to tell
# "slow" from "stuck". Unset means unbounded, which is what a pull or a migration run
# needs; the callers that must never hang set it for the one call (`NEXA_COMPOSE_TIMEOUT=20
# nexa_compose ps`, which bash scopes to that call). `--kill-after` because a client that
# ignores TERM would otherwise outlive the deadline it was given.
move_frozen_file() { printf '%s/move-frozen' "$NEXA_CONFIG_DIR"; }

# Every start passes through this guard, even when called by the installer.
move_refuse_if_frozen() {
  [ ! -e "$(move_frozen_file)" ] && return 0
  nexa_die "this server is FROZEN for a move (sudo botctl move export). Starting it would race the new server with the same bot tokens. Finish the move, or run 'sudo botctl move abort' to return to this server."
}

nexa_compose() {
  case "${1:-}" in
    up | start | restart) move_refuse_if_frozen ;;
  esac
  nexa_compose_invoke "$@"
}

# The sole exception is move abort, under the deployment lock. The marker must
# remain in place until Compose confirms all the previously running roles started.
nexa_resume_frozen_roles() {
  nexa_compose_invoke start "$@"
}

nexa_compose_invoke() {
  ${NEXA_COMPOSE_TIMEOUT:+timeout --kill-after=5 "$NEXA_COMPOSE_TIMEOUT"} docker compose \
    --env-file "${NEXA_CONFIG_DIR}/deploy.env" \
    -f "${NEXA_DEPLOY_DIR}/compose.yml" \
    "$@"
}

# --- Roles an operator may keep switched off ----------------------------------
#
# NEXA_DISABLED_ROLES in nexa.env is the ONE place the owner's decision "this process stays
# stopped" lives. Without it the decision lived in `docker stop`, and every command that runs
# `compose up -d` (update, restart, rollback, the update back-out, the installer rerun)
# started the container again: the provisioner creating accounts and the monitor dialling
# panels, on an installation whose owner had stopped them on purpose.
#
# WHICH roles may be disabled is a closed list, and short on purpose:
#   monitor      health reporting only; it writes nothing a customer or a ledger depends on
#   provisioner  creates accounts on panels; paid orders wait or refund, nothing breaks
#   assistant    the AI background role; optional by design
# and NOT these, because disabling any of them would brick or silently corrupt the install:
#   api caddy postgres redis   the product, its edge and its stores
#   worker                     the outbox, notifications and the scheduled backup
#   recovery                   the only process allowed to run a restore
# An unknown or protected name is REFUSED, in the file as well as on the command line: a typo
# that silently disabled nothing (or the wrong thing) is the failure this setting exists to end.
NEXA_DISABLABLE_ROLES="monitor provisioner assistant"

# The roles nexa.env disables, normalised: de-duplicated, in the order above, space-separated.
# Empty output means none. Returns 1 (with the reason on stderr) when the value names a role
# that cannot be disabled, so a caller never acts on a half-understood setting.
nexa_disabled_roles() {
  local raw="" item role listed="" out=""
  raw="$(nexa_compose_env_value "${NEXA_CONFIG_DIR}/nexa.env" NEXA_DISABLED_ROLES 2>/dev/null || true)"
  [ -n "${raw//[[:space:]]/}" ] || return 0
  local IFS=,
  for item in $raw; do
    # Whitespace is trimmed around an item only; inside one it makes the value invalid
    # ("provis ioner" must not be read as "provisioner").
    item="${item#"${item%%[![:space:]]*}"}"
    item="${item%"${item##*[![:space:]]}"}"
    [ -n "$item" ] || continue
    case " ${NEXA_DISABLABLE_ROLES} " in
      *" ${item} "*) ;;
      *)
        nexa_warn "NEXA_DISABLED_ROLES names \"${item}\", which is not a role that can be disabled (${NEXA_DISABLABLE_ROLES// /, })."
        return 1
        ;;
    esac
    listed="${listed} ${item} "
  done
  unset IFS
  for role in $NEXA_DISABLABLE_ROLES; do
    case "$listed" in *" ${role} "*) out="${out:+${out} }${role}" ;; esac
  done
  printf '%s' "$out"
}

# True when $1 is in the space-separated list $2.
nexa_in_list() {
  case " $2 " in *" $1 "*) return 0 ;; esac
  return 1
}

# The services `up -d` is given when something is disabled: every service this topology
# defines MINUS the disabled ones. Empty output means "nothing is disabled, run the bare
# `up -d` exactly as before". Naming the services (rather than `--scale x=0`) leaves a
# disabled container alone instead of removing it, and starts nothing it should not.
nexa_enabled_services() {
  local disabled defined service out=""
  disabled="$(nexa_disabled_roles)" || return 1
  [ -n "$disabled" ] || return 0
  defined="$(nexa_compose config --services 2>/dev/null)" || return 1
  for service in $defined; do
    nexa_in_list "$service" "$disabled" || out="${out:+${out} }${service}"
  done
  [ -n "$out" ] || return 1
  printf '%s' "$out"
}

# Stop the disabled roles this topology defines. Run AFTER every `up -d`: an explicit service
# list already keeps `up` from starting them, and this also stops one that was running when
# the owner disabled it (or that an earlier release's `up` started).
nexa_stop_disabled_roles() {
  local disabled defined service stop=""
  disabled="$(nexa_disabled_roles)" || return 1
  [ -n "$disabled" ] || return 0
  defined="$(nexa_compose config --services 2>/dev/null || true)"
  for service in $disabled; do
    case "
${defined}
" in *"
${service}
"*) stop="${stop:+${stop} }${service}" ;; esac
  done
  [ -n "$stop" ] || return 0
  # shellcheck disable=SC2086
  nexa_compose stop $stop >/dev/null || return 1
}

# `compose up -d --remove-orphans` for the whole stack, honouring NEXA_DISABLED_ROLES. For the
# callers that do not need the edge handling of `nexa_bring_up_with_edge`.
nexa_up_stack() {
  move_refuse_if_frozen
  local enabled
  enabled="$(nexa_enabled_services)" || {
    nexa_warn "cannot work out which services to start (see NEXA_DISABLED_ROLES in nexa.env)."
    return 1
  }
  # shellcheck disable=SC2086
  nexa_compose up -d --remove-orphans $enabled || return 1
  nexa_stop_disabled_roles
}

# --- Releases ----------------------------------------------------------------

nexa_current_version() {
  [ -r "$NEXA_CURRENT_FILE" ] || return 1
  tr -d '[:space:]' <"$NEXA_CURRENT_FILE"
}

nexa_previous_version() {
  [ -r "$NEXA_PREVIOUS_FILE" ] || return 1
  tr -d '[:space:]' <"$NEXA_PREVIOUS_FILE"
}

nexa_manifest_path() {
  printf '%s/%s.json' "$NEXA_RELEASES_DIR" "$1"
}

# Read one field out of a release manifest with a real JSON parser.
#
# `grep`-ing JSON is how a digest becomes a substring of something else. Python
# is present on every supported Ubuntu; `jq` is not, and requiring it would be
# another install-time dependency for one field lookup.
nexa_manifest_field() {
  local version="$1" field="$2" path
  path="$(nexa_manifest_path "$version")"
  [ -r "$path" ] || return 1
  python3 -c '
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as handle:
    data = json.load(handle)
value = data.get(sys.argv[2])
if value is None:
    sys.exit(1)
print(value)
' "$path" "$field"
}

# Write a release manifest. The three facts that identify a release travel
# together: what it is called, what source it came from, and what actually runs.
nexa_write_manifest() {
  local version="$1" commit="$2" digest="$3" path
  nexa_valid_digest "$digest" || nexa_die "refusing to record a release with a malformed digest."
  path="$(nexa_manifest_path "$version")"
  mkdir -p "$NEXA_RELEASES_DIR"
  # Into place, not in place. This is the one file `botctl rollback` cannot
  # proceed without, and `open(path, "w")` truncates before it writes — so an
  # interruption here leaves an empty manifest where a missing one would have
  # been honestly refused.
  python3 -c '
import json, os, sys
manifest = {
    "version": sys.argv[2],
    "commit": sys.argv[3],
    "digest": sys.argv[4],
    "image": sys.argv[5] + "@" + sys.argv[4],
    "recordedAt": sys.argv[6],
}
temporary = sys.argv[1] + ".partial"
with open(temporary, "w", encoding="utf-8") as handle:
    json.dump(manifest, handle, indent=2, sort_keys=True)
    handle.write("\n")
    handle.flush()
    os.fsync(handle.fileno())
os.replace(temporary, sys.argv[1])
' "$path" "$version" "$commit" "$digest" "$NEXA_IMAGE_REPO" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  chmod 0644 "$path"
}

# The image reference a release runs, always by digest.
nexa_release_image() {
  local version="$1" digest
  digest="$(nexa_manifest_field "$version" digest)" || return 1
  nexa_valid_digest "$digest" || return 1
  printf '%s@%s' "$NEXA_IMAGE_REPO" "$digest"
}

# --- Resolving a version to an immutable digest -------------------------------
#
# The step that makes `latest` impossible as a durable identity. The tag is
# consulted ONCE, here, and everything afterwards addresses the image by the
# digest this returned — so a tag repointed a second later cannot change what
# gets installed.
nexa_resolve_digest() {
  local version="$1" reference digest
  nexa_valid_version "$version" || return 1
  reference="${NEXA_IMAGE_REPO}:${version}"

  # `imagetools inspect` reads the registry without downloading layers. The
  # A template beginning with .Manifest asks Buildx for its report. Use printf
  # to select the scalar digest explicitly.
  digest="$(docker buildx imagetools inspect "$reference" --format '{{printf "%s" .Manifest.Digest}}' 2>/dev/null || true)"

  if ! nexa_valid_digest "$digest"; then
    # Older Docker without buildx. `docker manifest inspect -v` reports the
    # descriptor digest for the same reference.
    #
    # `--insecure` ONLY for a loopback registry, and never otherwise. A
    # registry on 127.0.0.1 has no TLS to verify and no network segment to be
    # intercepted on; the deployment smoke test runs one so that digests are
    # real rather than simulated. Any other host keeps TLS verification, which
    # is what makes a digest resolved over the network worth trusting.
    local insecure=()
    case "$NEXA_IMAGE_REPO" in
      127.0.0.1:* | localhost:*) insecure=(--insecure) ;;
    esac
    digest="$(docker manifest inspect "${insecure[@]+"${insecure[@]}"}" -v "$reference" 2>/dev/null |
      python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
except Exception:
    sys.exit(1)
# A multi-arch reference reports a list; a single-arch one reports an object.
if isinstance(data, list):
    data = data[0] if data else {}
print(data.get("Descriptor", {}).get("digest", ""))
' 2>/dev/null || true)"
  fi

  digest="$(printf '%s' "$digest" | tr -d '[:space:]')"
  nexa_valid_digest "$digest" || return 1
  printf '%s' "$digest"
}

# Pull BY DIGEST and confirm the daemon holds exactly that image.
#
# Pulling by digest is what makes the resolution above binding: the registry
# cannot substitute a different image for a digest without breaking the digest.
# The verification afterwards is not ceremony — it is the difference between
# "we asked for that" and "that is what is here".
nexa_pull_release() {
  local digest="$1" reference
  nexa_valid_digest "$digest" || nexa_die "refusing to pull a malformed digest."
  reference="${NEXA_IMAGE_REPO}@${digest}"

  docker pull --quiet "$reference" >/dev/null ||
    nexa_die "could not pull ${NEXA_IMAGE_REPO} at ${digest}. The current release is untouched."

  local actual
  actual="$(docker image inspect "$reference" --format '{{.Id}}' 2>/dev/null || true)"
  [ -n "$actual" ] ||
    nexa_die "pulled ${digest} but the daemon does not have it. Refusing to continue."
}

# --- Readiness ---------------------------------------------------------------
#
# Bounded, and it reads the API's OWN health check — the same
# `/health/ready` a load balancer would use, run from inside the container by
# the compose healthcheck. Polling from the host would need the edge, TLS and
# DNS to be working to answer a question about the application.
# Both application services, not the API alone.
#
# The worker is half of the application: the outbox relay, the notification
# dispatcher and the sweepers run there and nowhere else. A release whose API
# answers its probe while its worker is in a crash loop was accepted as
# "ready" — and every domain event queued, every alert stayed unsent, and the
# update reported success. So readiness is the API healthy AND the worker
# healthy, and the worker's health is a real signal: its container check reads
# a heartbeat the process writes only after it has reached the database.
# The monitor joins them for the same reason, and for one of its own: panel
# health is written by that process and nowhere else, so an installation whose
# monitor is dead reports every panel's health frozen at whatever it last was —
# a stale answer that looks exactly like a fresh one until an operator acts on
# it. API healthy plus worker healthy plus monitor dead is not a release that
# works.
#
# And the EDGE, which is the one an operator meets first. Caddy is the only
# service that publishes a port, so a release whose api, worker and monitor are
# all healthy behind an edge that never started is an installation nobody can
# reach — reported ready, by a tool that never asked. It is not hypothetical:
# Caddy depends on the Web Admin publisher COMPLETING SUCCESSFULLY, so a failed
# asset publication stops the edge and leaves exactly that shape. Its container
# check is a real signal rather than "is the process up": it fetches the SPA
# root and /health/live through the same routes the public site imports, so it
# fails when the bundle is missing and when the API handle order has broken.
#
# And the RECOVERY executor, on the same argument as the monitor and with a
# sharper edge. It is the only process that performs a restore, so an
# installation whose executor is dead offers an administrator a confirmation —
# a CRITICAL one, typed by hand, for an operation that replaces the database —
# and then does nothing with it, for ever, with no error anywhere. The Web Admin
# would show the request sitting in RESTORE_REQUESTED, which is indistinguishable
# from a restore that is about to start. Its container check reads the heartbeat
# the process writes only after a database round trip, so "claiming work" is what
# is being measured rather than "the container exists".
#
# The intersection below is what makes adding it safe in both directions: a
# release whose compose does not define `caddy` simply does not have it
# required, which is the same rule that lets a rollback to a pre-monitor
# release still become ready — and now a rollback to a pre-recovery one.
# `provisioner` is here for the reason `recovery` is, with the money attached.
# It is the only process that turns a SETTLED order into an account on a panel.
# An installation whose provisioner is dead takes payments, answers every
# health check, reports a successful `botctl update`, and creates nothing: the
# orders pile up in PENDING_PROVISION, which is indistinguishable from an order
# that is about to be provisioned. Leaving it out meant a release could be
# called ready while the one process a paying customer depends on was absent or
# crash-looping.
NEXA_READY_SERVICES="api worker monitor recovery provisioner caddy"

# The required services that the ACTIVE compose file actually defines.
#
# Readiness must judge the topology of the release that is running, and during
# an update or a rollback that is not always this botctl's own. Host assets are
# release-versioned: a rollback activates the target release's compose.yml and
# then waits for readiness while THIS library is still the one in memory. A
# release that predates the monitor has no such service, and demanding one
# would make every rollback to it time out and be reported as a failure — after
# the assets had already moved.
#
# Hardcoding the old pair instead would be the opposite bug: a dead monitor
# would pass as ready for ever.
#
# So the requirement is the intersection: everything in NEXA_READY_SERVICES
# that this topology defines. Forward, that is all three. Backward, it is
# whatever the older release had. If compose cannot be read at all the list is
# returned unchanged, so a broken compose file times out honestly rather than
# quietly relaxing the requirement.
nexa_required_services() {
  local defined="" service required=""
  defined="$(nexa_compose config --services 2>/dev/null || true)"
  if [ -z "$defined" ]; then
    printf '%s' "$NEXA_READY_SERVICES"
    return 0
  fi
  # A case match on the newline-delimited list, not `grep -q`: a pipeline whose
  # consumer exits early returns 141 under `pipefail` precisely when it
  # succeeds, and `set -e` then aborts the script.
  # A role the owner disabled is not waited for: it is stopped on purpose, and a wait that
  # demanded it would fail every update on exactly the installation that chose this. An
  # unreadable setting filters nothing; the `up` that precedes every wait refuses it first.
  local disabled=""
  disabled="$(nexa_disabled_roles 2>/dev/null || true)"
  for service in $NEXA_READY_SERVICES; do
    nexa_in_list "$service" "$disabled" && continue
    case "
${defined}
" in
      *"
${service}
"*) required="${required:+${required} }${service}" ;;
    esac
  done
  printf '%s' "$required"
}

nexa_wait_ready() {
  # An explicit argument WINS; NEXA_READY_TIMEOUT is the default when there is
  # none. The other way round — the environment overriding the caller — meant
  # an operator who raised the variable for a slow host also made
  # `botctl status`'s deliberately quick five-second probe wait that long, and
  # a status command that hangs is one nobody runs while something is wrong.
  #
  # So: `status` passes 5 and always gets 5; `update` and `rollback` pass
  # nothing and take the variable, which is what the smoke test lowers so a
  # failure case does not take three minutes to prove.
  local timeout="${1:-${NEXA_READY_TIMEOUT:-180}}" state required out
  # A WALL-CLOCK deadline. The loop used to add 3 per poll, which counts the sleep and
  # nothing else: each `compose ps` takes its own time (seconds on a loaded host, for ever
  # on a wedged daemon), so a "180 second" wait took however long it took. Elapsed time is
  # measured against the clock, and each poll is itself bounded by what is left.
  local deadline now remaining poll_limit
  deadline=$(($(date +%s) + timeout))
  # Which required service last held the wait back, and in what state; read by
  # `nexa_report_unready` when the wait gives up. Reset per wait.
  NEXA_UNREADY_SERVICE=""
  NEXA_UNREADY_STATE=""
  # Resolved once per wait, not once per poll: the compose file does not change
  # underneath a single wait, and re-reading it every two seconds would put a
  # `compose config` between every poll of a release that is trying to start.
  required="$(nexa_required_services)"
  [ -n "$required" ] ||
    nexa_die "the active compose file defines none of the services readiness requires (${NEXA_READY_SERVICES}). Refusing to call this installation ready."
  while now="$(date +%s)" && [ "$now" -lt "$deadline" ]; do
    remaining=$((deadline - now))
    # At most 20 s per poll (a healthy `ps` answers in well under one), and never past the
    # deadline. A poll that times out yields no output, which reads as "not ready yet".
    poll_limit=$((remaining < 20 ? remaining : 20))
    # SC2016: the single quotes are the point. This is Python source, and the
    # shell must not expand anything inside it — an interpolated value here
    # would be code, not data.
    # shellcheck disable=SC2016
    # `--all`, because without it an api container that EXITED is simply not
    # listed: the parse yields nothing, that reads as "not ready yet", and the
    # loop waits out the entire timeout for a container that is gone. With it
    # the `exited | dead` fast-fail below is reachable, which is the difference
    # between a failed release being backed out in seconds and in six minutes
    # (this wait, then the back-out's own).
    # shellcheck disable=SC2086
    out="$(NEXA_COMPOSE_TIMEOUT="$poll_limit" nexa_compose ps --all --format json $required 2>/dev/null |
      NEXA_VERDICT_WITH_SERVICE=1 NEXA_REQUIRED_SERVICES="$required" python3 -c '
import json, sys
raw = sys.stdin.read().strip()
if not raw:
    sys.exit(0)
# `docker compose ps --format json` emits either one object per line or a
# single array, depending on the version. Both are handled rather than assumed.
entries = []
try:
    parsed = json.loads(raw)
    entries = parsed if isinstance(parsed, list) else [parsed]
except json.JSONDecodeError:
    for line in raw.splitlines():
        line = line.strip()
        if line:
            try:
                entries.append(json.loads(line))
            except json.JSONDecodeError:
                pass
# STATE first, then health, and that order is the whole correctness argument.
#
# `docker compose run` containers carry Service == "api" too, and — because
# compose builds a one-off from the same service config — they carry the same
# HEALTHCHECK. So a leftover migration container reports Health "starting",
# exactly like a real api that is still coming up. Preferring "an entry that
# reports a Health" therefore picks the CORPSE over the running container, and
# readiness never returns true while a perfectly healthy release is backed out.
#
# The same shape breaks the exited/dead fast-fail: Docker retains the last
# health status after a container exits, so an api that died after its monitor
# had written "starting" is reported as starting, not exited, and the update
# waits out the full timeout it was supposed to short-circuit.
#
# A container that is RUNNING is the only one whose health means anything.
# Among those, prefer one that has a health status; if none is running, report
# the state of the first entry, so `exited` and `dead` are seen and acted on.
# (No apostrophes in this block: it is inside a single-quoted `python3 -c`, and
# one would end the program early.)
def verdict(service):
    mine = [entry for entry in entries if entry.get("Service") == service]
    running = [entry for entry in mine if entry.get("State") == "running"]
    # A one-off that is still RUNNING must not hide a real container that has
    # DIED. The state-first rule above fixed the corpse-hides-a-healthy-one
    # direction and left this one: a `compose run` container whose client was
    # killed keeps running and carries the same Service, so the branch below
    # answered running/starting while the api next to it was exited, and the
    # fast-fail this whole function exists for never fired. The update then
    # waited out the full readiness timeout before backing out.
    #
    # Terminal WINS over a running one-off, and only over a one-off: a genuine
    # replacement, where the outgoing container is exited and the incoming one
    # is running, is a normal moment in `up -d` and is not a failure. So the
    # distinction is between entries with a Name that compose gave a service
    # container and entries it gave a one-off, which differ in shape: a service
    # container is <project>-<service>-<index>, a one-off is <project>-<service>-run-<id>.
    def is_one_off(entry):
        return "-run-" in (entry.get("Name") or "")
    dead = [e for e in mine if (e.get("State") or "") in ("exited", "dead") and not is_one_off(e)]
    # `running` must be non-empty: with nothing running at all, the branch
    # below already decides correctly, and firing here would read a corpse
    # beside a container that is merely `created` as a death — backing out a
    # release that was only slow, after the migration had already run.
    if dead and running and all(is_one_off(e) for e in running):
        return dead[0].get("State") or ""
    if running:
        # The BEST health among the running entries, not the first one that
        # has a health at all. A `compose run` container whose client was
        # killed keeps RUNNING, and carries the same healthcheck, so it reports
        # starting — and "first entry with a health" then answers starting
        # while the real container next to it is healthy. Which entry comes
        # first is not something compose promises, so that rule was correct
        # only by luck of ordering.
        healths = [entry.get("Health") or "" for entry in running]
        if "healthy" in healths:
            return "healthy"
        return next((health for health in healths if health), "running")
    if mine:
        # Nothing running. Fast-fail only if EVERY entry is terminal: a
        # leftover corpse alongside a container that is still `created` must
        # not be read as it having died, because that backs out a release that
        # was merely slow — after the migration has already run.
        # A missing State is not evidence of life. Treating "" as alive let
        # one malformed entry beside a genuinely dead api suppress the
        # fast-fail.
        states = [entry.get("State") or "" for entry in mine]
        alive = [state for state in states if state and state not in ("exited", "dead")]
        return alive[0] if alive else next((state for state in states if state), "")
    # Not listed at all. Not "healthy", not terminal: the loop keeps waiting,
    # which is what a service that has not been created yet deserves — and a
    # service that is MISSING from a topology that requires it never becomes
    # healthy, so the wait times out rather than passing.
    return ""

# Every required service, and the answer is the WORST of them. A terminal
# state anywhere fast-fails the whole wait: an api that is healthy beside a
# worker that has died is not a release that works, and waiting out the
# timeout for it would only delay the back-out. Anything else reports the
# first service that is not healthy, so the caller sees what it is waiting on.
# From the environment, never interpolated into this source: the list is data,
# and a value spliced into a program is code. It is the intersection of what
# readiness requires with what the ACTIVE compose file defines, so a rollback to
# a release without the monitor asks about the services that release has.
import os
required = os.environ.get("NEXA_REQUIRED_SERVICES", "").split()
verdicts = [verdict(service) for service in required]
# The answer is one word, as every caller reads it. With NEXA_VERDICT_WITH_SERVICE set
# (the readiness wait does) it is "<word><TAB><service>", so a timeout can say WHICH role
# held it back rather than only that something did.
pairs = list(zip(required, verdicts))
chosen = next(((s, v) for s, v in pairs if v in ("exited", "dead")), None)
if chosen is None and not all(v == "healthy" for v in verdicts):
    chosen = next(((s, v) for s, v in pairs if v != "healthy"), None)
word = chosen[1] if chosen else "healthy"
if os.environ.get("NEXA_VERDICT_WITH_SERVICE") and chosen:
    print(word + "\t" + chosen[0])
else:
    print(word)
' 2>/dev/null || true)"
    state="${out%%$'\t'*}"
    if [ "$state" != "$out" ]; then
      NEXA_UNREADY_SERVICE="${out#*$'\t'}"
      NEXA_UNREADY_STATE="$state"
    fi

    case "$state" in
      healthy) return 0 ;;
      # `exited` and `dead` will not become healthy by waiting.
      exited | dead) return 1 ;;
    esac
    # Never sleep past the deadline either.
    now="$(date +%s)"
    remaining=$((deadline - now))
    [ "$remaining" -gt 0 ] || break
    sleep $((remaining < 3 ? remaining : 3))
  done
  return 1
}

# Said when a readiness wait gave up, in Persian, for the operator who is looking at a
# terminal: WHICH role is not ready, its state, and the tail of its log — the line that
# says why is almost always in the last few. Every docker call here is bounded, so the
# report cannot hang the command that is already reporting a failure. Reads the
# NEXA_UNREADY_* variables the wait left; with none (nothing was listed) it says so.
nexa_report_unready() {
  local service="${NEXA_UNREADY_SERVICE:-}" state="${NEXA_UNREADY_STATE:-}"
  if [ -z "$service" ]; then
    nexa_warn "سرویسی آماده نشد، اما نتوانستم تشخیص دهم کدام. «botctl status» را اجرا کنید."
    return 0
  fi
  nexa_warn "سرویس «${service}» آماده نشد (وضعیت: ${state:-نامشخص}). آخرین خطوط لاگ آن:"
  NEXA_COMPOSE_TIMEOUT=20 nexa_compose logs --no-color --tail 20 "$service" 2>&1 | tail -n 20 >&2 || true
  nexa_warn "برای دیدن لاگ کامل: botctl logs ${service}"
}

# --- The update lock ---------------------------------------------------------
#
# One writer at a time across install, update and rollback. Without it, two
# updates can interleave their migrations and their `current` pointer writes,
# and the installation ends up running one release while claiming another.
#
# `flock` on a dedicated file, held for the whole operation by the calling
# shell. `-w` so a stuck operation reports rather than blocking for ever.
nexa_acquire_lock() {
  local timeout="${1:-0}"
  # Mode set explicitly rather than through `mkdir -m`, which applies only to
  # the deepest component created (SC2174) — and only when the directory did
  # not already exist, so a production install's 0750 state directory is not
  # re-chmodded by a lock acquisition.
  local lock_dir
  lock_dir="$(dirname "$NEXA_LOCK_FILE")"
  if [ ! -d "$lock_dir" ]; then
    mkdir -p "$lock_dir" || nexa_die "cannot create ${lock_dir} for the update lock."
    # GUARDED, because this function is reached from inside `nexa_untraced`, which
    # suppresses errexit for its body's whole dynamic extent. A bare `chmod` here used to
    # abort the command; under that wrapper it would not, and a flock that then succeeded
    # would return 0 and let the secret-file rewrite proceed with the state directory at
    # whatever mkdir and the umask gave it. That is the invariant `nexa_untraced` documents
    # — every failure reported by `nexa_die` — and it was false the day it was written.
    chmod 0750 "$lock_dir" ||
      nexa_die "cannot set the mode on ${lock_dir}; refusing to continue with the state directory world-readable."
  fi
  exec {NEXA_LOCK_FD}>>"$NEXA_LOCK_FILE" ||
    nexa_die "cannot open the lock file at ${NEXA_LOCK_FILE}."
  if ! flock -w "$timeout" -x "$NEXA_LOCK_FD"; then
    nexa_die "another install, update or rollback is already running (lock: ${NEXA_LOCK_FILE})."
  fi
}

# --- The edge configuration generation ---------------------------------------
#
# Why a fingerprint exists at all.
#
# The Caddy configuration is a HOST asset: `compose.yml` bind-mounts
# `${NEXA_DEPLOY_DIR}/caddy` into the container read-only, and
# `nexa_activate_release_assets` replaces the files in it with the target
# release's. So after an update the target's `Caddyfile` and `routes.caddy` are
# on disk — and the container that has them mounted is still the one from the
# previous release, with the previous configuration already parsed into memory.
#
# `docker compose up -d` does not fix that. Compose recreates a container when
# its SERVICE DEFINITION changes; replacing a file inside a bind mount changes
# no service definition, so compose correctly concludes that the caddy service
# is converged and leaves it alone. Caddy does not watch its config either, and
# this deployment turns its admin API off, so there is nothing to reload
# through.
#
# That is not a theory. On a real staging host, v0.1.0-staging.9 -> .11 updated
# the api, the worker and the monitor, applied the migrations, published the new
# Web Admin bundle and reported SUCCESS — while Caddy went on serving the old
# release's configuration, whose asset root was `/srv/web` rather than the
# `/srv/web/current` and `/srv/web/pool` pair the new one uses. The server
# reported .11 and every browser got .9's Web Admin. Only a manual
# force-recreation of the container fixed it.
#
# The fix is to give compose a service definition that DOES change: the caddy
# service carries `NEXA_EDGE_CONFIG` in its environment, and this is the value.
# An edge configuration change is then an ordinary compose recreation of one
# service — no special-casing, no `docker` command of its own, and rollback gets
# it for free because activating the previous release's assets computes the
# previous release's fingerprint.
#
# It is a TRIGGER, not the source of truth. What Caddy loads is the mounted
# files; this only decides whether the container is recreated to re-read them,
# and `nexa_verify_edge_config` below is what proves the recreation happened.

# The files whose content the edge serves from, in a fixed order.
#
# Derived from the asset table rather than listed again, so a release that adds
# a third edge file is covered by the fingerprint without this function being
# edited — and a file REMOVED from the table stops being part of it, which is
# the same decision made once.
nexa_edge_config_files() {
  local source destination mode
  while IFS='|' read -r source destination mode; do
    case "$source" in
      caddy/*) printf '%s\n' "$destination" ;;
    esac
  done <<EOF
$(nexa_asset_table)
EOF
}

# The generation of the edge configuration that is LIVE on this host.
#
# Content, not mtime and not a version: two releases with identical edge
# configuration must produce the same value, or every update would recreate the
# edge for nothing — and the same release reinstalled must not produce a new one.
#
# A missing file is part of the fingerprint rather than an error. An
# installation that predates an edge file still has a well-defined generation,
# and the generation changes when that file appears, which is exactly the
# transition that has to recreate the container.
nexa_edge_config_fingerprint() {
  local file hash
  hash="$(
    while IFS= read -r file; do
      if [ -r "$file" ]; then
        printf '%s:' "$file"
        sha256sum -- "$file" | cut -d' ' -f1
      else
        printf '%s:absent\n' "$file"
      fi
    done < <(nexa_edge_config_files) | sha256sum | cut -d' ' -f1
  )" || return 1
  [ -n "$hash" ] || return 1
  printf 'sha256:%s' "$hash"
}

# The generation the RUNNING edge container was created for.
#
# Read out of the container, not off the host: the whole point is to detect a
# container that is still the previous release's. An installation whose caddy
# predates this mechanism answers `unset`, which compares unequal to every real
# fingerprint and therefore gets recreated once — which is correct, and is also
# how the staging host that found this defect recovers.
nexa_running_edge_config() {
  local id
  id="$(nexa_compose ps -q caddy 2>/dev/null | sed -n '1p')" || return 1
  [ -n "$id" ] || return 1
  docker inspect "$id" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null |
    sed -n 's/^NEXA_EDGE_CONFIG=//p' | sed -n '1p'
}

# Whether the running edge is serving the configuration we just activated.
#
# This is the check that makes a failed edge transition FAIL THE UPDATE rather
# than be reported as success. It does not trust compose's convergence logic: if
# `up -d` did not recreate the container for any reason, this says so, and the
# caller recreates the one service explicitly and asks again.
#
# Deliberately narrow. It compares one environment value on one container; it
# does not restart anything, does not touch postgres or redis, and does not care
# what else on the host changed.
nexa_verify_edge_config() {
  local expected="$1" running
  [ -n "$expected" ] || nexa_die "internal error: verifying the edge configuration needs a fingerprint."
  running="$(nexa_running_edge_config || true)"
  [ "$running" = "$expected" ]
}

# Bring the stack up on one release AND make the edge serve that release's
# configuration — or fail.
#
# Two steps, because compose's convergence is necessary and not sufficient.
# `up -d` recreates the edge when the fingerprint in its environment changed,
# which is the ordinary path and also the one that handles a genuine service
# definition change. `nexa_verify_edge_config` then asks the RUNNING container
# which generation it was created for, and that is what makes this honest: it
# does not trust compose's hashing, it reads the result.
#
# If the answer is still wrong, ONE service is force-recreated — not the stack.
# `--no-deps` so postgres, redis, the api and the worker are not restarted
# because the edge changed, and a second verification decides the verdict. An
# edge that still will not adopt the target configuration fails the caller, which
# is how "the update succeeded" stops being sayable while browsers get the old
# Web Admin.
#
# An EMPTY image means "whatever deploy.env names", which is what every back-out
# path needs: deploy.env is rewritten only at commit, so until then it still
# names the outgoing release. Passing an override there would introduce a second
# source for a fact this installation already records, and the commit ordering
# exists precisely so that one source is enough.
#
# Compose, with the edge generation set and the image override applied only when
# one was given. Prefix assignments rather than exports in a subshell, so the
# variables are scoped to the one command and shellcheck does not have to guess.
nexa_edge_compose() {
  local image="$1" edge="$2"
  shift 2
  if [ -n "$image" ]; then
    NEXA_IMAGE="$image" NEXA_EDGE_CONFIG="$edge" nexa_compose "$@"
  else
    NEXA_EDGE_CONFIG="$edge" nexa_compose "$@"
  fi
}

nexa_bring_up_with_edge() {
  move_refuse_if_frozen
  local image="$1" edge="$2"
  if [ -z "$edge" ]; then
    nexa_warn "refusing to start the stack without an edge configuration generation."
    return 1
  fi
  local primary aliases
  primary="$(nexa_env_value "${NEXA_CONFIG_DIR}/deploy.env" NEXA_DOMAIN 2>/dev/null || true)"
  aliases="$(nexa_env_value "${NEXA_CONFIG_DIR}/deploy.env" NEXA_COMPATIBILITY_DOMAINS 2>/dev/null || true)"
  if ! nexa_valid_compatibility_domains "$primary" "$aliases"; then
    nexa_warn 'NEXA_COMPATIBILITY_DOMAINS must be a space-separated list of distinct DNS names other than NEXA_DOMAIN.'
    return 1
  fi

  # NEXA_DISABLED_ROLES: the services named here exclude the roles the owner keeps stopped,
  # and they are stopped again below. Empty when nothing is disabled, which is the bare
  # `up -d` this function always ran.
  local enabled
  enabled="$(nexa_enabled_services)" || {
    nexa_warn "cannot work out which services to start (see NEXA_DISABLED_ROLES in nexa.env)."
    return 1
  }
  # shellcheck disable=SC2086
  nexa_edge_compose "$image" "$edge" up -d --remove-orphans $enabled || return 1
  nexa_stop_disabled_roles || return 1
  nexa_verify_edge_config "$edge" && return 0

  nexa_warn "the edge is still running a different configuration generation; recreating just that container."
  nexa_edge_compose "$image" "$edge" up -d --force-recreate --no-deps caddy || return 1
  nexa_verify_edge_config "$edge" && return 0

  nexa_warn "the edge did not adopt ${edge#sha256:} even after being recreated."
  return 1
}

# --- The current-image pointer -----------------------------------------------
#
# `deploy.env` names the image compose runs when nobody overrides it. It is NOT
# what carries a release across a reboot — Docker restarts the containers that
# already exist, and those carry the image they were created with. What this
# governs is the next `docker compose up`: a restart, another update's back-out
# path, or an operator's own command. Which is exactly why it disagreeing with
# the recorded release is worth detecting: the disagreement is invisible until
# somebody runs one of those.
#
# Written atomically, and — the part that was missing — VERIFIED before the
# rename. A partially-rewritten deploy.env is an installation that cannot start
# at all: every botctl subcommand goes through compose, and compose.yml requires
# NEXA_DOMAIN. This runs immediately after an update has been proven healthy,
# which is the worst possible moment to leave a truncated file.
#
# The rename being atomic was never the whole problem. `grep ... || true` is
# there for grep's exit 1, "no lines selected" — but it swallowed exit 2 just as
# happily, and exit 2 is a read error, an I/O error, or ENOSPC on the write into
# the temporary file. A full /var is the likely trigger, and an update makes one
# likelier by writing a pg_dump just beforehand. The result was a deploy.env
# holding only NEXA_IMAGE, an installation that could not be started, restarted,
# updated, rolled back, backed up or logged, and an update that printed
# "ok updated to ...".
# Set one or more keys in deploy.env, in ONE atomic rewrite.
#
# One rewrite rather than one per key, and that is not tidiness. The release
# pointer and the edge-configuration generation are written at the same moment,
# and two renames have a window between them: interrupted there, deploy.env would
# name the target's image beside the previous release's edge generation, so the
# next `compose up` would recreate the edge for the wrong reason and
# `botctl status` would report a mismatch that does not exist.
#
# Arguments are `KEY=VALUE`. A key with no value is refused rather than written
# empty, because every consumer of this file treats an empty value as "not set"
# and would then start something other than what was asked for.
nexa_set_deploy_values() {
  local file="${NEXA_CONFIG_DIR}/deploy.env" tmp status pair key value
  [ "$#" -gt 0 ] || nexa_die "internal error: nexa_set_deploy_values needs at least one KEY=VALUE."
  for pair in "$@"; do
    key="${pair%%=*}"
    value="${pair#*=}"
    case "$pair" in
      *=*) : ;;
      *) nexa_die "internal error: ${pair} is not KEY=VALUE." ;;
    esac
    [ -n "$key" ] || nexa_die "internal error: refusing to write an empty deploy.env key."
    [ -n "$value" ] || nexa_die "refusing to record an empty value for ${key} in deploy.env."
  done

  tmp="$(mktemp "${file}.XXXXXX")"
  # Same ownership and mode as the file being replaced, set BEFORE any content
  # is written into place.
  chmod 0600 "$tmp"

  # Every key being set is removed first, then appended, so a key that is
  # already present is replaced rather than duplicated — and a file that has it
  # twice (an installation edited by hand) ends up with one.
  #
  # 0 (lines kept) and 1 (none matched) are both fine. Anything else is an
  # error, and the file we would write is not the file we meant to write.
  local filter=()
  for pair in "$@"; do
    filter+=(-e "^${pair%%=*}=")
  done
  status=0
  grep -v "${filter[@]}" -- "$file" >"$tmp" || status=$?
  if [ "$status" -gt 1 ]; then
    rm -f "$tmp"
    nexa_die "could not read ${file} (grep exited ${status}); deploy.env is UNCHANGED and nothing was recorded. Check free space on /var."
  fi
  for pair in "$@"; do
    printf '%s\n' "$pair" >>"$tmp" || {
      rm -f "$tmp"
      nexa_die "could not write ${file} (is /var full?); deploy.env is UNCHANGED."
    }
  done

  # The candidate must still be a usable deploy.env. NEXA_DOMAIN is the one
  # compose refuses to start without, so its absence is the cheapest true test
  # of "this file would brick the installation".
  if [ -z "$(nexa_env_value "$tmp" NEXA_DOMAIN)" ]; then
    rm -f "$tmp"
    nexa_die "the rewritten deploy.env lost NEXA_DOMAIN, so it would not start anything. The original is UNCHANGED and nothing was recorded."
  fi

  # On disk before the rename: a rename is atomic with respect to other
  # processes, not with respect to power loss.
  sync "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$file"
}

# --- PostgreSQL sizing (R12 F2) ----------------------------------------------
#
# The postgres service used the image's defaults whatever the host had: 128 MB of
# shared buffers on a 16 GB machine, and a planner told the OS caches 4 GB. compose
# now passes `-c` flags from these deploy.env keys, and this computes them from the
# host's memory at install and at every update — so a host that grew is resized by
# the next update, and nothing else ever writes them.
#
#   shared_buffers        25 % of RAM, at least 128 MB, at most 8 GB
#   effective_cache_size  60 % of RAM, at least 256 MB
#   work_mem              16 MB
#   max_connections       150 (seven roles at DATABASE_POOL_MAX=10 is 70, plus the
#                         backup tools and an operator's psql)
#
# NEXA v096 PR-2, for the one-time import's bulk load (crash-safe settings only;
# fsync, full_page_writes and synchronous_commit are never touched):
#   max_wal_size          50 % of RAM, at least 1 GB (PostgreSQL's default), at most
#                         8 GB: the import wrote WAL fast enough to force a checkpoint
#                         every 1 GB ("checkpoint starting: wal", write=269 s)
#   checkpoint_timeout    15min (default 5min): fewer full-page images; a crash replays
#                         at most that much WAL, which is still crash-safe
#   maintenance_work_mem  1/32 of RAM, at least 64 MB (the default), at most 1 GB:
#                         index builds and vacuum after the load (autovacuum's workers
#                         each take as much, so it stays small)
#   wal_compression       lz4: smaller full-page images for little CPU
#
# Safe on update and rollback: it changes PostgreSQL's memory settings and nothing in
# the data directory, and a release whose compose file does not name these keys (a
# rollback past R12) simply ignores them. A host whose memory cannot be read keeps
# whatever deploy.env already says, and compose's own defaults when it says nothing.
# NEXA_MEMINFO exists for the tests.
nexa_host_memory_mb() {
  local meminfo="${NEXA_MEMINFO:-/proc/meminfo}" kb
  kb="$(awk '/^MemTotal:/ { print $2; exit }' "$meminfo" 2>/dev/null)" || return 1
  case "$kb" in
    '' | *[!0-9]*) return 1 ;;
  esac
  printf '%s\n' "$((kb / 1024))"
}

nexa_pg_tuning() {
  local mb shared cache wal maint
  mb="$(nexa_host_memory_mb)" || return 1
  [ "$mb" -gt 0 ] || return 1
  shared=$((mb / 4))
  [ "$shared" -ge 128 ] || shared=128
  [ "$shared" -le 8192 ] || shared=8192
  cache=$((mb * 6 / 10))
  [ "$cache" -ge 256 ] || cache=256
  printf 'NEXA_PG_SHARED_BUFFERS=%sMB\n' "$shared"
  printf 'NEXA_PG_EFFECTIVE_CACHE_SIZE=%sMB\n' "$cache"
  printf 'NEXA_PG_WORK_MEM=16MB\n'
  printf 'NEXA_PG_MAX_CONNECTIONS=150\n'
  wal=$((mb / 2))
  [ "$wal" -ge 1024 ] || wal=1024
  [ "$wal" -le 8192 ] || wal=8192
  maint=$((mb / 32))
  [ "$maint" -ge 64 ] || maint=64
  [ "$maint" -le 1024 ] || maint=1024
  printf 'NEXA_PG_MAX_WAL_SIZE=%sMB\n' "$wal"
  printf 'NEXA_PG_CHECKPOINT_TIMEOUT=15min\n'
  printf 'NEXA_PG_MAINTENANCE_WORK_MEM=%sMB\n' "$maint"
  printf 'NEXA_PG_WAL_COMPRESSION=lz4\n'
}

# Records the sizing in deploy.env. Never fatal: a host whose memory cannot be read is
# not a reason to refuse an install or an update.
nexa_record_pg_tuning() {
  local values
  if ! values="$(nexa_pg_tuning)"; then
    nexa_warn "could not read this host's memory; PostgreSQL keeps the sizing deploy.env already has."
    return 0
  fi
  # shellcheck disable=SC2086 # one KEY=VALUE per word, none containing a space.
  nexa_set_deploy_values $values
  nexa_ok "PostgreSQL sized for this host: $(printf '%s' "$values" | tr '\n' ' ')"
}

# Phase 6A PR-2: every container's memory limit, from the host's RAM.
#
# The host RAM is DECLARED in deploy.env as NEXA_HOST_MEMORY_MB. An operator may write it by
# hand (a host whose /proc/meminfo does not describe what the stack may use — a VM with
# ballooning, a host shared with something else); otherwise install and every update record
# it from /proc/meminfo, and the limits below follow it. Shares of the host, each clamped:
#
#   NEXA_MEM_POSTGRES      40 %, at least 512 MB    (shared_buffers is 25 %, plus work_mem)
#   NEXA_MEM_API           12 %, 384 MB .. 4 GB     (measured 580 MB at the 100-customer cliff)
#   NEXA_MEM_WORKER        10 %, 512 MB .. 3 GB     (measured 280-450 MB under load, plus the
#                                                   backup's dump and archive subprocesses)
#   NEXA_MEM_MONITOR,
#   NEXA_MEM_PROVISIONER,
#   NEXA_MEM_ASSISTANT      4 %, 256 MB .. 1 GB each
#   NEXA_MEM_RECOVERY      20 %, 1536 MB .. 3 GB    (idle at 200-300 MB; a Mirza dry run of a
#                                                   133 MB .nxpkg peaked at ~800 MB RSS and died
#                                                   at the old 8 % = 655 MB on an 8 GB host)
#   NEXA_MEM_REDIS         128 MB                   (maxmemory 64mb)
#   NEXA_MEM_CADDY          3 %, 128 MB .. 512 MB
#   NEXA_HEAP_RECOVERY_MB  75 % of NEXA_MEM_RECOVERY, the recovery role's V8 heap
#                          (--max-old-space-size, pinned in compose for that role ALONE): the
#                          rest is native memory, buffers and the 7-Zip / pg_restore children.
#                          Without it V8 sizes its heap from its own defaults and dies with
#                          "JavaScript heap out of memory" long before the container limit.
#
# Limits, not reservations — the recovery share in particular is a CAP on a role that sits
# mostly idle, not memory taken from the others: together they exceed nothing in the normal
# case, and a runaway process is killed INSIDE its own container instead of the kernel
# picking a victim for the whole host. Which victim the kernel picks when the host itself runs out is the other half:
# compose gives postgres a negative oom_score_adj and the application roles a positive one,
# so the database is the last process the OOM killer considers. Pure, so the arithmetic is
# tested without Docker.
# One share: name, host MB, percent, minimum, maximum (0: none).
_nexa_mem_share() {
  local v=$(($2 * $3 / 100))
  [ "$v" -ge "$4" ] || v="$4"
  [ "$5" -eq 0 ] || [ "$v" -le "$5" ] || v="$5"
  printf '%s=%sm\n' "$1" "$v"
}

nexa_container_memory_limits() {
  local mb="${1:-}"
  case "$mb" in
    '' | *[!0-9]*) return 1 ;;
  esac
  [ "$mb" -gt 0 ] || return 1
  local recovery
  _nexa_mem_share NEXA_MEM_POSTGRES "$mb" 40 512 0
  _nexa_mem_share NEXA_MEM_API "$mb" 12 384 4096
  _nexa_mem_share NEXA_MEM_WORKER "$mb" 10 512 3072
  _nexa_mem_share NEXA_MEM_MONITOR "$mb" 4 256 1024
  _nexa_mem_share NEXA_MEM_PROVISIONER "$mb" 4 256 1024
  _nexa_mem_share NEXA_MEM_ASSISTANT "$mb" 4 256 1024
  recovery="$(_nexa_mem_share NEXA_MEM_RECOVERY "$mb" 20 1536 3072)"
  printf '%s\n' "$recovery"
  recovery="${recovery#NEXA_MEM_RECOVERY=}"
  recovery="${recovery%m}"
  printf 'NEXA_HEAP_RECOVERY_MB=%s\n' "$((recovery * 75 / 100))"
  printf 'NEXA_MEM_REDIS=128m\n'
  _nexa_mem_share NEXA_MEM_CADDY "$mb" 3 128 512
}

# The operator's own memory limits, which win over the host-derived ones above.
#
#   NEXA_OVERRIDE_MEM_PROVISIONER       the provisioner
#   NEXA_OVERRIDE_MEM_ASSISTANT         the assistant
#   NEXA_OVERRIDE_BACKUP_VERIFY_MEMORY  the backup verification server
#
# Separate keys on purpose. NEXA_MEM_* and NEXA_BACKUP_VERIFY_MEMORY are GENERATED: install,
# update and restart rewrite them from the host's RAM, so a value written there by hand is
# lost at the next one (F-02: an accepted 512/512/1280 MiB became 313/313/979 on an 8 GB
# host). Nothing in botctl ever writes an override key, so nothing can lose one.
#
# Each is honoured twice. compose.yml reads the override itself, so it applies even when the
# update into this release ran the outgoing release's botctl; and the generated key is
# recorded WITH the override's value, so a rollback to a compose file that does not know the
# override keys still starts the container with the accepted limit.
#
# NEXA_PILOT_ASSISTANT_MEMORY keeps its place in front of the assistant's override: it
# predates it and compose already honours it.
NEXA_MEMORY_OVERRIDES="NEXA_MEM_PROVISIONER:NEXA_OVERRIDE_MEM_PROVISIONER:256
NEXA_MEM_ASSISTANT:NEXA_OVERRIDE_MEM_ASSISTANT:256
NEXA_BACKUP_VERIFY_MEMORY:NEXA_OVERRIDE_BACKUP_VERIFY_MEMORY:512"

# A size as whole MB ("512m", "2g", either case), or exit 1. No bare number: Docker reads it
# as BYTES, and a 512-byte container is never what "512" meant.
nexa_memory_size_mb() {
  local value="$1"
  [[ $value =~ ^([1-9][0-9]{0,6})([mMgG])$ ]] || return 1
  case "${BASH_REMATCH[2]}" in
    [mM]) printf '%s\n' "${BASH_REMATCH[1]}" ;;
    *) printf '%s\n' "$((BASH_REMATCH[1] * 1024))" ;;
  esac
}

# Refuses an override that would not start, BEFORE a command changes anything. Docker compose
# would refuse it too, but only halfway through an update.
nexa_check_memory_overrides() {
  local file="${NEXA_CONFIG_DIR}/deploy.env" entry key minimum value mb bad=0
  while IFS= read -r entry; do
    entry="${entry#*:}"
    key="${entry%%:*}"
    minimum="${entry##*:}"
    value="$(nexa_env_value "$file" "$key" 2>/dev/null || true)"
    [ -n "$value" ] || continue
    if ! mb="$(nexa_memory_size_mb "$value")"; then
      nexa_warn "${key}=${value} in deploy.env is not a memory size; write it as 512m or 1g, or remove the line."
      bad=1
    elif [ "$mb" -lt "$minimum" ]; then
      nexa_warn "${key}=${value} in deploy.env is below the ${minimum}m this role needs to start."
      bad=1
    fi
  done <<<"$NEXA_MEMORY_OVERRIDES"
  [ "$bad" -eq 0 ]
}

# The KEY=VALUE lines on stdin, with every generated limit that has a usable override replaced
# by it. An unusable one leaves the generated value: this runs in the middle of an update, and
# `nexa_check_memory_overrides` has already refused it at the start of one.
nexa_apply_memory_overrides() {
  local file="${NEXA_CONFIG_DIR}/deploy.env" pair entry rest key override mb
  while IFS= read -r pair; do
    while IFS= read -r entry; do
      key="${entry%%:*}"
      [ "${pair%%=*}" = "$key" ] || continue
      rest="${entry#*:}"
      override="$(nexa_env_value "$file" "${rest%%:*}" 2>/dev/null || true)"
      if [ -n "$override" ] && mb="$(nexa_memory_size_mb "$override")" && [ "$mb" -ge "${rest##*:}" ]; then
        pair="${key}=${mb}m"
      fi
    done <<<"$NEXA_MEMORY_OVERRIDES"
    printf '%s\n' "$pair"
  done
}

# The effective limit of the three roles that take an override, and where it comes from.
nexa_memory_override_report() {
  local file="${NEXA_CONFIG_DIR}/deploy.env" entry key rest override value pilot origin service id running
  printf '\nmemory limits with operator overrides (deploy.env; applied when the role is next recreated):\n'
  while IFS= read -r entry; do
    key="${entry%%:*}"
    rest="${entry#*:}"
    override="${rest%%:*}"
    value="$(nexa_env_value "$file" "$override" 2>/dev/null || true)"
    origin="override ${override}"
    if [ -z "$value" ]; then
      value="$(nexa_env_value "$file" "$key" 2>/dev/null || true)"
      origin="generated from the host's memory"
    fi
    if [ -z "$value" ]; then
      case "$key" in
        NEXA_BACKUP_VERIFY_MEMORY) value=512m ;;
        *) value=327m ;;
      esac
      origin='not recorded; compose default'
    fi
    if [ "$key" = NEXA_MEM_ASSISTANT ]; then
      pilot="$(nexa_env_value "$file" NEXA_PILOT_ASSISTANT_MEMORY 2>/dev/null || true)"
      if [ -n "$pilot" ]; then
        value="$pilot"
        origin='override NEXA_PILOT_ASSISTANT_MEMORY'
      fi
    fi
    case "$key" in
      NEXA_MEM_PROVISIONER) service=provisioner ;;
      NEXA_MEM_ASSISTANT) service=assistant ;;
      *) service=backup-verify ;;
    esac
    running=''
    id="$(nexa_compose ps -q "$service" </dev/null 2>/dev/null || true)"
    if [ -n "$id" ]; then
      running="$(docker inspect "$id" --format '{{.HostConfig.Memory}}' </dev/null 2>/dev/null || true)"
    fi
    case "$running" in
      '' | *[!0-9]*) running='not running' ;;
      *) running="running with $((running / 1048576))m" ;;
    esac
    printf '  %-14s %-7s %s; %s\n' "$service" "$value" "$origin" "$running"
  done <<<"$NEXA_MEMORY_OVERRIDES"
}

# Records NEXA_HOST_MEMORY_MB (only when deploy.env does not already declare one) and the
# limits it gives. Never fatal: a host whose memory cannot be read and that declares none
# keeps whatever deploy.env says, and compose's own defaults when it says nothing.
nexa_record_container_memory_limits() {
  local file="${NEXA_CONFIG_DIR}/deploy.env" mb values
  mb="$(nexa_env_value "$file" NEXA_HOST_MEMORY_MB 2>/dev/null || true)"
  case "$mb" in
    '' | *[!0-9]*)
      mb="$(nexa_host_memory_mb 2>/dev/null || true)"
      case "$mb" in
        '' | *[!0-9]*)
          nexa_warn "could not read this host's memory and deploy.env declares no NEXA_HOST_MEMORY_MB; container memory limits stay as recorded."
          return 0
          ;;
      esac
      nexa_set_deploy_values "NEXA_HOST_MEMORY_MB=${mb}"
      ;;
  esac
  if ! values="$(nexa_container_memory_limits "$mb")"; then
    nexa_warn "NEXA_HOST_MEMORY_MB=${mb} is not a size in MB; container memory limits stay as recorded."
    return 0
  fi
  values="$(printf '%s\n' "$values" | nexa_apply_memory_overrides)"
  # shellcheck disable=SC2086 # one KEY=VALUE per word, none containing a space.
  nexa_set_deploy_values $values
  nexa_ok "container memory limits for ${mb} MB of RAM: $(printf '%s' "$values" | tr '\n' ' ')"
}

# v0.9.7: the Docker limits of the `backup-verify` service, where the backup's verification
# restore runs (deploy/compose.yml). Two values in deploy.env:
#
#   NEXA_BACKUP_VERIFY_CPUS    backup.cpu_limit_percent / 100 of ONE core — the share the owner
#                              sets in the Web Admin, which the client tools (7-Zip, pg_dump,
#                              pg_restore) already follow at every spawn; here it caps the
#                              verification SERVER too. 70 (the setting's default) -> 0.70.
#   NEXA_BACKUP_VERIFY_MEMORY  1/8 of the host's RAM, at least 512 MB, at most 2 GB: the server
#                              runs with shared_buffers=64MB and maintenance_work_mem=64MB, so
#                              this is room for one restore's index builds, not a cache.
#
# The percent is read from the database (the primary tenant's stored value) when postgres
# answers, and is the setting's default otherwise — at install, before the first start. Docker
# applies a container's limits when it is created, so a change in the Web Admin reaches the
# server at the next `botctl restart` or `botctl update`; `botctl status` says when the two
# differ. NEXA_MEMINFO (via nexa_host_memory_mb) exists for the tests.
NEXA_BACKUP_CPU_LIMIT_DEFAULT=70

# The stored backup.cpu_limit_percent, or nothing (exit 1) when it cannot be read or was never
# stored. Read-only: one SELECT through the postgres container's own client.
nexa_backup_cpu_percent_setting() {
  local pg_user pg_db value
  pg_user="$(nexa_env_value "${NEXA_CONFIG_DIR}/postgres.env" POSTGRES_USER 2>/dev/null)" || return 1
  pg_db="$(nexa_env_value "${NEXA_CONFIG_DIR}/postgres.env" POSTGRES_DB 2>/dev/null)" || return 1
  value="$(nexa_compose exec -T postgres psql -U "$pg_user" -d "$pg_db" -XAtq -c \
    "SELECT sv.value #>> '{}' FROM setting_values sv JOIN tenants t ON t.id = sv.tenant_id WHERE sv.setting_key = 'backup.cpu_limit_percent' AND t.kind = 'PRIMARY' ORDER BY t.created_at, t.id LIMIT 1" \
    </dev/null 2>/dev/null)" || return 1
  case "$value" in
    '' | *[!0-9]*) return 1 ;;
  esac
  printf '%s\n' "$value"
}

# --- The application's database role (ADR-0037) ------------------------------
#
# Row-level security binds only a role that does not own the tables, so the
# application connects as `nexa_app` through DATABASE_APP_URL; DATABASE_URL stays the
# owner's, for migrations, dumps and restores. Migration 0318 creates the roles with no
# login. This gives `nexa_app` its login and its password — generated here once, then
# read back on every later run and RE-ASSERTED, so a cluster that lost the role (a
# fresh volume, a restore) agrees with the file again — and only then writes the URL,
# so no process is ever pointed at a role that cannot log in. Until the file exists
# the processes keep connecting as the owner, where the policies are inert, which is
# what makes a failure here safe to leave.
#
# Its OWN file, `app-database.env` (0600), which compose reads after nexa.env: nexa.env
# is the operator's and an update never rewrites it. The password never reaches an
# argv or an environment: it travels to psql on STDIN, written by the `printf`
# builtin, and into the file by a rename.
NEXA_APP_DB_ENV_NAME=app-database.env

# The alphabet `random_password` in install.sh uses: base64 without `+/=`.
nexa_app_db_password_valid() { [[ "$1" =~ ^[A-Za-z0-9]{24,64}$ ]]; }

nexa_ensure_app_db_role() {
  local app_env="${NEXA_CONFIG_DIR}/nexa.env" pg_env="${NEXA_CONFIG_DIR}/postgres.env"
  local role_env="${NEXA_CONFIG_DIR}/${NEXA_APP_DB_ENV_NAME}"
  local pg_user pg_db owner_url app_url password='' adding=0
  pg_user="$(nexa_env_value "$pg_env" POSTGRES_USER 2>/dev/null)" || {
    nexa_warn "no POSTGRES_USER in ${pg_env}; the application keeps connecting as the owner."
    return 1
  }
  pg_db="$(nexa_env_value "$pg_env" POSTGRES_DB 2>/dev/null)" || pg_db="$pg_user"
  owner_url="$(nexa_env_value "$app_env" DATABASE_URL 2>/dev/null)" || {
    nexa_warn "no DATABASE_URL in ${app_env}; the application role was not configured."
    return 1
  }
  app_url="$(nexa_env_value "$role_env" DATABASE_APP_URL 2>/dev/null || true)"
  if [ -n "$app_url" ]; then
    # postgres://nexa_app:<password>@host:port/db — parameter expansion, no subprocess.
    password="${app_url#postgres://nexa_app:}"
    password="${password%%@*}"
    nexa_app_db_password_valid "$password" || {
      nexa_warn "DATABASE_APP_URL in ${role_env} is not the form this installer writes; it was left as it is."
      return 1
    }
  else
    adding=1
    password="$(head -c 24 /dev/urandom | base64 -w0 | tr -d '=+/' | cut -c1-32)"
    nexa_app_db_password_valid "$password" || {
      nexa_warn "could not generate a password for the application role."
      return 1
    }
  fi

  nexa_step "configuring the application's database role (row-level security)"
  # Idempotent, and refuses a role that could bypass the policies rather than
  # repairing it silently: somebody granted that, and an operator should know.
  #
  # The session first stops the server recording the statement that carries the password:
  # not in the log (log_statement, the duration and error logs) and not in
  # pg_stat_statements, which compose preloads. Superuser settings, which a Docker
  # install's owner holds; an owner that cannot set them is refused rather than logged.
  if ! printf '%s\n' \
    "SET log_statement = 'none';" \
    "SET log_min_duration_statement = -1;" \
    "SET log_min_error_statement = 'panic';" \
    "SET pg_stat_statements.track_utility = off;" \
    "DO \$\$ BEGIN" \
    "  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexa_system') THEN" \
    "    CREATE ROLE nexa_system NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF;" \
    "  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexa_app') THEN" \
    "    CREATE ROLE nexa_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT; END IF;" \
    "  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('nexa_app', 'nexa_system') AND (rolsuper OR rolbypassrls)) THEN" \
    "    RAISE EXCEPTION 'nexa_app or nexa_system is SUPERUSER or BYPASSRLS'; END IF;" \
    "  IF NOT EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid" \
    "                 JOIN pg_roles u ON u.oid = m.member" \
    "                 WHERE g.rolname = 'nexa_system' AND u.rolname = 'nexa_app') THEN" \
    "    GRANT nexa_system TO nexa_app WITH INHERIT FALSE, SET TRUE; END IF;" \
    "  ALTER ROLE nexa_system NOLOGIN;" \
    "  ALTER ROLE nexa_app LOGIN PASSWORD '${password}';" \
    "END \$\$;" |
    nexa_compose exec -T postgres psql -U "$pg_user" -d "$pg_db" -XAtq -v ON_ERROR_STOP=1 \
      >/dev/null 2>&1; then
    nexa_warn "the application role could not be configured; the application keeps connecting as the owner, where row-level security is inert. Nothing else changed."
    return 1
  fi

  [ "$adding" -eq 1 ] || {
    nexa_ok "the application connects as nexa_app (the password was not printed)"
    return 0
  }
  # The owner's URL with the application's credential: same host, port and database.
  local rest="${owner_url#*@}" tmp
  tmp="$(mktemp "${role_env}.XXXXXX")" || {
    nexa_warn "cannot write ${role_env}; the application keeps connecting as the owner."
    return 1
  }
  chmod 0600 "$tmp"
  {
    printf '# The application role (ADR-0037), written by the installer and botctl.\n'
    printf '# The processes connect as nexa_app, which row-level security binds; the\n'
    printf "# owner's DATABASE_URL in nexa.env stays for migrations and backups.\n"
    printf 'DATABASE_APP_URL=postgres://nexa_app:%s@%s\n' "$password" "$rest"
  } >"$tmp" || {
    rm -f "$tmp"
    nexa_warn "cannot write ${role_env} (is /var full?); the application keeps connecting as the owner."
    return 1
  }
  sync "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$role_env" || {
    rm -f "$tmp"
    nexa_warn "cannot install ${role_env}; the application keeps connecting as the owner."
    return 1
  }
  nexa_ok "the application now connects as nexa_app (the password was not printed)"
}

# The limits for a percent (empty: the default) and a host memory in MB (empty: not printed).
# Pure, so the arithmetic is tested without Docker.
nexa_backup_verify_limits() {
  local percent="${1:-}" mb="${2:-}" mem
  case "$percent" in
    '' | *[!0-9]*) percent="$NEXA_BACKUP_CPU_LIMIT_DEFAULT" ;;
  esac
  # The setting's own bounds (10-100); anything else is not a value the Web Admin can store.
  if [ "$percent" -lt 10 ] || [ "$percent" -gt 100 ]; then percent="$NEXA_BACKUP_CPU_LIMIT_DEFAULT"; fi
  printf 'NEXA_BACKUP_VERIFY_CPUS=%d.%02d\n' "$((percent / 100))" "$((percent % 100))"
  case "$mb" in
    '' | *[!0-9]*) return 0 ;;
  esac
  mem=$((mb / 8))
  [ "$mem" -ge 512 ] || mem=512
  [ "$mem" -le 2048 ] || mem=2048
  printf 'NEXA_BACKUP_VERIFY_MEMORY=%sm\n' "$mem"
}

# Records the limits in deploy.env. Never fatal, like nexa_record_pg_tuning: an unreadable
# setting is the default, an unreadable host memory keeps what deploy.env already has.
nexa_record_backup_verify_limits() {
  local percent mb values
  percent="$(nexa_backup_cpu_percent_setting 2>/dev/null || true)"
  mb="$(nexa_host_memory_mb 2>/dev/null || true)"
  values="$(nexa_backup_verify_limits "$percent" "$mb" | nexa_apply_memory_overrides)"
  # shellcheck disable=SC2086 # one KEY=VALUE per word, none containing a space.
  nexa_set_deploy_values $values
  nexa_ok "backup verification capped: $(printf '%s' "$values" | tr '\n' ' ')"
}

# The limits as status prints them: what deploy.env records, what the running container was
# created with, and the Web Admin setting they come from — with a warning when they differ.
nexa_backup_verify_report() {
  local file="${NEXA_CONFIG_DIR}/deploy.env" cpus memory percent expected id running=""
  cpus="$(nexa_env_value "$file" NEXA_BACKUP_VERIFY_CPUS 2>/dev/null || true)"
  memory="$(nexa_env_value "$file" NEXA_BACKUP_VERIFY_MEMORY 2>/dev/null || true)"
  printf '\nbackup verification (backup-verify; deploy.env, applied when it is next recreated):\n'
  printf '  %-30s %s\n' NEXA_BACKUP_VERIFY_CPUS "${cpus:-0.70 (not recorded; compose default)}"
  printf '  %-30s %s\n' NEXA_BACKUP_VERIFY_MEMORY "${memory:-512m (not recorded; compose default)}"
  if percent="$(nexa_backup_cpu_percent_setting 2>/dev/null)"; then
    printf '  %-30s %s%% of one core (Web Admin; 7-Zip, pg_dump and pg_restore follow it at once)\n' \
      backup.cpu_limit_percent "$percent"
  else
    percent=""
    printf '  %-30s %s%% of one core (the default; nothing stored, or the database did not answer)\n' \
      backup.cpu_limit_percent "$NEXA_BACKUP_CPU_LIMIT_DEFAULT"
  fi
  id="$(nexa_compose ps -q backup-verify 2>/dev/null || true)"
  if [ -n "$id" ]; then
    running="$(docker inspect "$id" --format '{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}}' 2>/dev/null || true)"
  fi
  if [ -n "$running" ]; then
    local nano bytes
    read -r nano bytes <<<"$running"
    printf '  %-30s cpus %d.%02d, memory %sm\n' 'running container' \
      "$((nano / 1000000000))" "$(((nano % 1000000000) / 10000000))" "$((bytes / 1048576))"
  else
    printf '  %-30s %s\n' 'running container' 'not running'
  fi
  # Compared only against a value the database actually answered with.
  [ -n "$percent" ] || return 0
  expected="$(nexa_backup_verify_limits "$percent" "")"
  expected="${expected#NEXA_BACKUP_VERIFY_CPUS=}"
  if [ -n "$cpus" ] && [ "$cpus" != "$expected" ]; then
    nexa_warn "the backup CPU setting asks for ${expected} of a core and backup-verify is recorded at ${cpus}; 'botctl restart' applies it."
  fi
}

# The sizing as status prints it: what deploy.env names, or the default compose uses.
nexa_db_tuning_report() {
  local file="${NEXA_CONFIG_DIR}/deploy.env" pair key value default
  printf '\ndatabase tuning (deploy.env; applied when postgres is next recreated):\n'
  for pair in NEXA_PG_SHARED_BUFFERS:128MB NEXA_PG_EFFECTIVE_CACHE_SIZE:4GB \
    NEXA_PG_WORK_MEM:4MB NEXA_PG_MAX_CONNECTIONS:100 NEXA_PG_MAX_WAL_SIZE:1GB \
    NEXA_PG_CHECKPOINT_TIMEOUT:5min NEXA_PG_MAINTENANCE_WORK_MEM:64MB \
    NEXA_PG_WAL_COMPRESSION:off; do
    key="${pair%%:*}"
    default="${pair#*:}"
    value="$(nexa_env_value "$file" "$key" || true)"
    if [ -n "$value" ]; then
      printf '  %-30s %s\n' "$key" "$value"
    else
      printf '  %-30s %s (not recorded; compose default)\n' "$key" "$default"
    fi
  done
  printf '  %-30s %s\n' 'postgres shared_preload' 'pg_stat_statements'
  printf '  %-30s %s\n' 'redis' 'maxmemory 64mb, allkeys-lru'
}

# The recovery role's memory as status prints it: the container limit and the V8 heap inside
# it, as deploy.env records them (or the compose defaults), plus what the running container
# was created with. The heap is pinned in compose for this role alone, so a NODE_OPTIONS left
# in nexa.env cannot change it.
nexa_recovery_memory_report() {
  local file="${NEXA_CONFIG_DIR}/deploy.env" limit heap id running=""
  limit="$(nexa_env_value "$file" NEXA_MEM_RECOVERY 2>/dev/null || true)"
  heap="$(nexa_env_value "$file" NEXA_HEAP_RECOVERY_MB 2>/dev/null || true)"
  printf '
recovery role memory (deploy.env; applied when recovery is next recreated):\n'
  printf '  %-30s %s\n' NEXA_MEM_RECOVERY "${limit:-1638m (not recorded; compose default)}"
  printf '  %-30s %s\n' NEXA_HEAP_RECOVERY_MB "${heap:-1228 (not recorded; compose default)}"
  id="$(nexa_compose ps -q recovery 2>/dev/null || true)"
  if [ -n "$id" ]; then
    running="$(docker inspect "$id" --format '{{.HostConfig.Memory}}' 2>/dev/null || true)"
  fi
  case "$running" in
    '' | *[!0-9]*) printf '  %-30s %s\n' 'running container' 'not running' ;;
    *) printf '  %-30s memory %sm\n' 'running container' "$((running / 1048576))" ;;
  esac
}

nexa_set_deploy_image() {
  local image="$1" edge="${2:-}"
  [ -n "$image" ] || nexa_die "refusing to record an empty image reference."
  case "$image" in
    *@sha256:*) : ;;
    *) nexa_die "refusing to record an image reference that is not a digest: ${image}" ;;
  esac
  # The edge generation is recorded alongside the image when the caller knows
  # it, because the two are one fact about one release: which bytes run and
  # which edge configuration they run behind. A caller that does not pass one
  # leaves whatever is there, which is right for the paths that change only the
  # image pointer.
  if [ -n "$edge" ]; then
    nexa_set_deploy_values "NEXA_IMAGE=${image}" "NEXA_EDGE_CONFIG=${edge}"
  else
    nexa_set_deploy_values "NEXA_IMAGE=${image}"
  fi
}

# --- Committing a release ----------------------------------------------------
#
# Three files, and the order they are written in is the whole design. A machine
# can lose power between any two of them, so the question is not "can this be
# interrupted" but "what does each interruption leave, and is it recoverable".
#
# `deploy.env` first, because it is the only one of the three that decides what
# actually RUNS on the next `compose up`. `current` last, because it is what
# every command reports. That ordering makes an interrupted commit fail toward
# "the update has not been recorded yet" rather than toward "the tool believes
# something that is not true":
#
#   interrupted after      current    previous   runs on next `up`   recoverable by
#   ---------------------  ---------  ---------  ------------------  ---------------
#   nothing                previous   —          previous            nothing to do
#   deploy.env             previous   —          TARGET              re-run update
#   previous               previous   previous   TARGET              re-run update
#   (complete)             target     previous   target              —
#
# The old order wrote `current` before `deploy.env`, which produced the one row
# that is not in this table: `botctl version` reporting the target while
# `botctl restart` silently started the PREVIOUS release against the target's
# schema, with nothing anywhere reporting a problem.
#
# `nexa_check_divergence` below detects every non-final row, because "recoverable
# by re-running the update" is only true if somebody is told.
nexa_commit_release() {
  local target="$1" previous="$2" image="$3" edge="${4:-}"
  # `current == previous` is not a state this installation can be in, and the
  # cheapest place to say so is before anything is written. A rollback whose
  # pointers are equal rolls back onto itself, reports success, and repoints
  # deploy.env AWAY from the release the operator was rolling back to — so the
  # real target becomes unreachable through the tool and is eventually pruned.
  [ "$target" != "$previous" ] ||
    nexa_die "refusing to record ${target} as both the current release and the rollback target."
  nexa_set_deploy_image "$image" "$edge"
  nexa_write_atomic "$NEXA_PREVIOUS_FILE" "$previous"
  nexa_write_atomic "$NEXA_CURRENT_FILE" "$target"
}

# Run a function with xtrace OFF, restoring it afterwards, and return its status.
#
# Some of this library's work cannot avoid holding a secret in a shell variable:
# `nexa_env_rewrite` is handed the keyring BY NAME precisely so no value becomes a
# process argument, and then expands that name to append the line. Under `bash -x`
# every such assignment, test and expansion is printed — which is how `botctl secrets
# migrate-config` came to print the master key six times and then report that the key
# material "was never printed". An operator runs that command under `-x` exactly
# because it rewrites /etc/nexa/nexa.env.
#
# A save-and-restore rather than a subshell, which is the opposite of the choice the
# two `status` sections make, and the difference is `nexa_die`: every refusal in these
# functions must end the COMMAND, and inside a subshell it would end only the subshell
# while the caller carried on as though nothing had been refused. `nexa_die` exits the
# process, so the restore below is reached only on the paths that return — the only
# paths where restoring matters. `$-` is the authority on whether tracing was on;
# it is read before anything can change it.
#
# What this costs is real and is the same cost the `status` sections pay: the body is
# invisible under `bash -x`. It is bounded here to functions whose failures are all
# `nexa_die` with a reason on stderr, which is what an operator needs from them.
nexa_untraced() {
  # NAMESPACED locals, because these two names live in the dynamic scope of everything
  # the body calls: a callee that assigned a bare `status=` and then succeeded would make
  # this wrapper return that value, and one that clobbered `had_xtrace` would flip the
  # restore. Nothing does today; the prefix is what keeps that true.
  local __nexa_untraced_had_x=0 __nexa_untraced_status=0
  case "$-" in *x*) __nexa_untraced_had_x=1 ;; esac
  set +x
  # `|| …` SUPPRESSES errexit for the body's whole dynamic extent, which is the price of
  # catching its status at all — bash offers no way to have both. What makes that safe is
  # an invariant that must stay true of every function passed here: each one guards every
  # command that can fail and reports by `nexa_die`, never by a bare non-zero return.
  # Checked when this was written, for `nexa_env_rewrite_untraced` (mktemp, chmod, chown,
  # the awk filter, every append, the read-backs and the final mv are each guarded) and
  # `cmd_secrets_migrate_config_untraced`. A new unguarded command in either would fail
  # OPEN, in the function that edits the file holding the master key.
  "$@" || __nexa_untraced_status=$?
  [ "$__nexa_untraced_had_x" -eq 0 ] || set -x
  return "$__nexa_untraced_status"
}

# One line, into place, or not at all. `printf > file` truncates first, so an
# interruption mid-write leaves an empty `current` — an installation that
# reports no release at all.
# Rewrite /etc/nexa/nexa.env, setting some keys and removing others.
#
# The one function that edits the application's secret configuration, so the
# rules that make that safe live in exactly one place rather than being
# re-derived by each caller:
#
#   - VALUES NEVER APPEAR IN argv, in a log line, or in an error message. They
#     are read from the caller's named variables here. `nexa.env` holds the key
#     that decrypts every stored credential; a value that reaches `ps`, a shell
#     history or a `set -x` trace has left the file.
#   - The candidate is built beside the destination, given the destination's
#     mode and owner BEFORE any content is written into it, and renamed over it.
#     An interruption leaves the old file, never a half-written one.
#   - The candidate is validated before the rename: every key that was there is
#     still there unless it was named for removal, and every key being set has a
#     non-empty value. A rewrite that silently dropped a line would be an
#     installation that cannot boot, discovered at the restart.
#
# Usage: nexa_env_rewrite FILE REMOVE_CSV NAME1 NAME2 ...
# where each NAME is the name of a shell VARIABLE whose name is the key and
# whose value is the value — passed by reference precisely so no value is ever
# an argument.
nexa_env_rewrite() {
  nexa_untraced nexa_env_rewrite_untraced "$@"
}

nexa_env_rewrite_untraced() {
  local file="$1" remove="$2"
  shift 2

  [ -r "$file" ] || nexa_die "cannot read ${file}."

  local tmp
  tmp="$(mktemp "${file}.XXXXXX")" || nexa_die "cannot write beside ${file}."
  # Mode and owner first, while the file is still empty.
  chmod 0600 "$tmp" || { rm -f "$tmp"; nexa_die "cannot set the mode on ${tmp}."; }
  if [ "$(id -u)" -eq 0 ]; then
    chown --reference="$file" "$tmp" 2>/dev/null ||
      { rm -f "$tmp"; nexa_die "cannot set the owner on ${tmp}."; }
  fi

  # Every key this rewrite touches, so the old assignments are dropped exactly
  # once and the new ones are appended in a known order.
  local names=() name
  for name in "$@"; do names+=("$name"); done

  local removals="${remove}"
  for name in "${names[@]}"; do removals="${removals},${name}"; done

  # Whether the file ends without a newline, which decides what its last line MEANS —
  # see `nexa_env_tail_unterminated`. A rewrite normalises that ending (awk prints a
  # newline after every record, and an appended assignment must start its own line), and
  # for a bare-shaped last line that normalisation CHANGES the configuration: `""` =
  # `BUILD_COMMIT` becomes a genuine bare record taking BUILD_COMMIT from the environment.
  local tail_open=0
  if nexa_env_tail_unterminated "$file"; then tail_open=1; fi

  local status=0
  if [ -n "${removals//,/}" ]; then
    # A SCANNER, not `grep -v`, and for the same reason the reader is one: a value may
    # span lines, so a line that looks like `BUILD_VERSION=...` may be text inside
    # another variable's value. Dropping it by pattern would delete a line out of the
    # middle of somebody's value and leave a file whose remaining quote closes
    # somewhere else entirely — silent corruption of /etc/nexa/nexa.env, done by an
    # update that reported success.
    #
    # Only TOP-LEVEL assignments of the named keys are dropped, and when one of them
    # opens a multiline value its continuation lines go with it.
    awk -v drop="$removals" -v tail_open="$tail_open" -v sq="'" -v dq='"' "$NEXA_ENV_AWK_LIB"'
      BEGIN {
        n = split(drop, a, ",")
        for (i = 1; i <= n; i++) if (a[i] != "") kill[a[i]] = 1
        inq = 0; skip = 0
      }
      {
        line = $0
        if (inq) {
          closed = (unescaped_index(line, quote) > 0)
          if (!skip) print line
          if (closed) { inq = 0; skip = 0 }
          next
        }
        # Reset at EVERY top-level record. `skip` means "suppress the continuation
        # lines of the value being dropped", and leaving it set after dropping a
        # SINGLE-line assignment made the next multiline value lose its continuation
        # lines — including its closing quote. That is an update that installs an
        # unterminated nexa.env, which Compose refuses outright, and reports success.
        skip = 0
        # A BARE record for a dropped key goes too. It is a real record — Compose takes
        # the variable from the environment — and leaving it behind is how an obsolete
        # key survived an update that said it had removed it. It opens no quoted value,
        # having no value, so no continuation handling applies and `skip` stays 0.
        #
        # No trailing comment in the shape, measured on v5.1.1: `BUILD_COMMIT # why` is
        # refused outright as `unexpected character "#" in variable name`, so it is not a
        # record to drop. `last_bare` remembers the line for the END check below, because
        # whether this IS a record depends on a newline awk cannot see.
        if (match(line, /^[ \t]*(export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*[ \t\r]*$/) > 0) {
          last_bare = NR
          bare = line
          sub(/^[ \t]*(export[ \t]+)?/, "", bare)
          sub(/[ \t\r]*$/, "", bare)
          if (bare in kill) next
          print line
          next
        }
        # Every separator Compose accepts opens a value here, because this is the
        # function that DELETES: a value opened with `NAME ='"'"'` or `NAME:'"'"'` and left
        # untracked put its interior lines at top level, and a `BUILD_COMMIT=` among them
        # was dropped out of the middle of somebody'"'"'s secret. Which key a record IS stays
        # the strict `NAME=` shape, so the key reported obsolete is the key dropped and
        # nothing new becomes droppable.
        vi = record_value_index(line)
        if (vi == 0) { print line; next }
        name = ""
        if (match(line, /^[ \t]*(export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*=/) > 0) {
          name = substr(line, RSTART, RLENGTH)
          sub(/^[ \t]*(export[ \t]+)?/, "", name)
          sub(/=$/, "", name)
        }
        rest = substr(line, vi)
        sub(/^[ \t]+/, "", rest)
        first = substr(rest, 1, 1)
        if (first == dq || first == sq) {
          quote = first
          if (unescaped_index(substr(rest, 2), quote) == 0) inq = 1
        }
        if (name in kill) { skip = 1; next }
        print line
      }
      # A file that ENDS inside a quoted value is refused, whatever opened it. When
      # the unterminated record is one being dropped, `skip` stays set to EOF and
      # every later line — the keyring, the backup destination — would be deleted
      # by an update that reported success. When it is any other record, the file
      # is one Compose refuses whole, and a rewrite of it cannot be reasoned about.
      # Either way the original stays: exit 3 is the caller'"'"'s signal to say so.
      #
      # Exit 4 is the other file this rewrite must not touch: one ending in a bare-shaped
      # line with NO newline. Compose reads that as a variable with an empty name, not as a
      # record (measured; see `nexa_env_tail_unterminated`), and every rewrite normalises
      # the ending — so carrying the line through would CREATE the bare record, and
      # dropping it would remove a variable the file does set. Neither is this function'"'"'s
      # to decide, so the original stays and the caller says so.
      END {
        if (inq) exit 3
        if (tail_open == 1 && last_bare == NR) exit 4
      }
    ' <"$file" >"$tmp" || status=$?
  else
    cat -- "$file" >"$tmp" || status=$?
  fi
  if [ "$status" -eq 3 ]; then
    rm -f "$tmp"
    nexa_die "${file} ends inside a quoted value, so no line after that quote can be told from the value it is in; it is UNCHANGED. Close the quote first."
  fi
  if [ "$status" -eq 4 ]; then
    rm -f "$tmp"
    nexa_die "${file} ends in a name with no value and no final newline, which Compose reads as a variable with an empty NAME rather than as a record; any rewrite would change what the file means. It is UNCHANGED. End the file with a newline first."
  fi
  if [ "$status" -ne 0 ]; then
    rm -f "$tmp"
    nexa_die "could not read ${file} (the filter exited ${status}); it is UNCHANGED. Check free space on /var."
  fi

  for name in "${names[@]}"; do
    # `printf` with the value as an ARGUMENT to this shell's own builtin: it
    # never becomes a process, so it never becomes a line in `ps`.
    printf '%s=%s\n' "$name" "${!name}" >>"$tmp" || {
      rm -f "$tmp"
      nexa_die "could not write ${file} (is /var full?); it is UNCHANGED."
    }
  done

  # Validate the candidate before it becomes the file.
  for name in "${names[@]}"; do
    if [ -z "$(nexa_env_value "$tmp" "$name" 2>/dev/null || true)" ]; then
      rm -f "$tmp"
      nexa_die "the rewritten ${file} has no value for ${name}; the original is UNCHANGED."
    fi
  done
  # Nothing else may have been lost. DATABASE_URL is the cheapest true test that
  # the file would still boot an application.
  if [ -z "$(nexa_env_value "$tmp" DATABASE_URL 2>/dev/null || true)" ]; then
    rm -f "$tmp"
    nexa_die "the rewritten ${file} lost DATABASE_URL, so it would not boot. The original is UNCHANGED."
  fi

  sync "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$file" || nexa_die "cannot install ${file}."
}

# Keys the application no longer takes from `/etc/nexa/nexa.env`.
#
# A FROZEN list, and short on purpose: a key belongs here only when leaving it in
# place is actively wrong, not merely unnecessary. Restating a default is
# harmless; these three are not.
#
# `env_file` beats an image's own ENV, so a BUILD_* line in nexa.env REPLACES the
# identity stamped into the release at build time. The first production template
# wrote all three, and the installer substituted `pending` for the commit and the
# build time — it had built nothing and could not know them. The template stopped
# writing them the next day, and nothing ever removed them from a file that
# already had them, because `botctl update` does not rewrite nexa.env. So an
# installation created then reports the installer's placeholder from
# /health/info for the rest of its life, and an operator has no way to tie a
# running container back to its source.
#
# Removing them is safe in the strongest sense available: the schema defaults all
# three, so the file still boots, and the defaults (`0.0.0-dev`, `unknown`) are
# true statements where `pending` was a claim that something was about to be
# filled in. They are not operator choices — no operator was ever asked.
NEXA_OBSOLETE_APP_ENV_KEYS="BUILD_VERSION BUILD_COMMIT BUILD_TIME"

# Which of them a file actually carries, one per line. Names only, never values.
nexa_obsolete_app_env_keys() {
  local file="$1" key
  [ -r "$file" ] || return 0
  # Through the SCANNER, not a grep: a `BUILD_VERSION=` line sitting inside another
  # variable's multiline value is not an assignment, and reporting it as one would send
  # the rewriter to delete a line out of the middle of somebody's value.
  for key in $NEXA_OBSOLETE_APP_ENV_KEYS; do
    # TWO shapes, measured rather than counted: an assignment has a value in the file; a
    # bare record takes its value from the environment running Compose and so has none,
    # which is why asking only for a value reported it absent and left `botctl update`
    # claiming it had removed a key it never saw.
    #
    # NOT a claim that Compose accepts only two. Measured on v5.1.1, it also accepts
    # `NAME:value` in an `env_file` — `BUILD_COMMIT:deadbeef` reaches the container as
    # `BUILD_COMMIT=deadbeef` — and NEITHER scanner here sees that, nor does the value
    # reader. So a colon-form obsolete record survives an update that reports success,
    # and `status` then reads it as a STALE override and sends the operator to
    # `botctl restart`, which re-applies the mask. UNK-DEPLOY-002 in
    # `docs/open-questions.md` carries it, because extending three scanners to a second
    # separator is a change to the awk that nearly deleted a keyring and belongs in its
    # own commit with its own adversarial round. What is fixed here is the CLAIM: this
    # covers the assignment and bare shapes, and names the one it does not.
    if nexa_compose_env_value "$file" "$key" >/dev/null 2>&1 ||
      nexa_env_has_bare_record "$file" "$key"; then
      printf '%s\n' "$key"
    fi
  done
  return 0
}

# Remove them, in ONE atomic rewrite, or leave the file exactly as it is.
#
# NON-FATAL by contract: the caller is `botctl update`, and a stale build label is
# not worth failing an update over. `nexa_env_rewrite` dies on any problem and
# leaves the original in place, so running it in a subshell turns that into a
# return code the caller can warn about and carry on.
#
# Returns 0 when there was nothing to do or the removal succeeded, 1 when the
# removal was attempted and did not happen.
nexa_reconcile_app_env() {
  local file="${1:-${NEXA_CONFIG_DIR}/nexa.env}" present csv
  present="$(nexa_obsolete_app_env_keys "$file")"
  [ -n "$present" ] || return 0

  csv="$(printf '%s' "$present" | tr '\n' ',' | sed 's/,$//')"
  nexa_step "removing configuration the application no longer reads"
  # The rewriter's own reason is kept — it is the operator's only way to learn WHY a
  # file was left alone, and "ends inside a quoted value" names a file Compose will
  # refuse whole at the next start. Only stderr, and only its last line: the
  # rewriter prints no value anywhere, so the reason carries none.
  #
  # The call is inside a command substitution, which forks — so the `nexa_die` in the
  # rewriter cannot exit `botctl`, and a removal refused on an unterminated file leaves
  # the update itself successful. That is the property: a stale build label is not worth
  # failing an update over. The inner `( … )` is redundant beside the substitution and
  # kept deliberately, so the protection does not rest on the substitution alone.
  local reason=''
  if reason="$( (nexa_env_rewrite "$file" "$csv") 2>&1 >/dev/null)"; then
    # The NAMES, because they are not secrets and an operator should see what
    # changed in a file they are responsible for.
    nexa_ok "removed from $(basename "$file"): $(printf '%s' "$present" | tr '\n' ' ')"
    nexa_log "The image supplies the build identity; these lines were masking it."
    return 0
  fi
  nexa_warn "could not remove $(printf '%s' "$present" | tr '\n' ' ') from ${file}; it is UNCHANGED."
  [ -z "$reason" ] || nexa_warn "$(printf '%s\n' "$reason" | sed -n '$p')"
  nexa_warn "The release's own build identity stays masked until they are gone. Nothing else is affected."
  return 1
}

# Where a quoted value ENDS, as Compose decides it.
#
# Not the first matching delimiter. Compose honours an escaped delimiter inside a
# quoted value, and the rule is the usual one — a delimiter is escaped when an ODD
# number of backslashes immediately precedes it. Measured on v5.1.1, and the two
# halves of the rule each need one of these:
#
#   KEY='it\'s fine'   ->  it's fine      one backslash: the quote is escaped
#   KEY='ends\\'       ->  ends\\         two: the quote is NOT escaped, value ends
#   KEY="ends\\"       ->  ends\          same in double quotes
#   KEY='a\\\'b'       ->  a\\'b          three: escaped again
#
# A reader that took the first matching character would end `'it\'s fine'` at the
# escaped quote — and then treat the REST of a multiline value as top-level lines, so
# an interior `BUILD_COMMIT=` would be classified as an assignment and deleted out of
# the operator's value by the rewriter.
#
# Defined ONCE and prepended to each of the three awk programs below, because this is
# the rule that must not drift between the one that finds an assignment, the one that
# removes lines, and the one the deploy suite uses to assert the rewriter never leaves
# a file Compose refuses. Three copies of it would be three chances for two of them to
# disagree.
#
# Backslashes are counted only back to the START OF THE LINE, which is correct: a
# backslash at the end of the previous line precedes a newline, not this delimiter.
#
# `record_value_index` is the second half of the same rule, and it is here for the same
# reason: where a top-level record'"'"'s VALUE begins, for EVERY separator Compose accepts.
# Measured on v5.1.1, all four of these open a quoted value that spans lines exactly as
# `NAME=` does, and a record after the closing quote is read normally again:
#
#   NOTES='"'"'first        NOTES ='"'"'first       NOTES:'"'"'first       NOTES :'"'"'first
#   BUILD_COMMIT=masked   (interior TEXT in every one of the four — not a record)
#   last'"'"'
#
# The scanners used to open a quoted region only on `NAME=`, so a value opened with any
# other separator left them OUT OF SYNC with Compose, and the interior line was classified
# as a top-level assignment. That made `botctl update`'"'"'s automatic reconciliation delete a
# line out of the middle of an operator'"'"'s `TELEGRAM_WEBHOOK_SECRET` and report a
# successful cleanup of a key that never existed — reproduced end to end, measured against
# `docker compose config` both before and after.
#
# The NAME grammar is equally not the application's. Measured on v5.1.1, Compose accepts
# names this repository would never write -- `notes.value`, `notes-value`, `1notes`,
# `NOTES[0]`, and non-ASCII letters -- and refuses `@`, `/` and `#` with
# `unexpected character "X" in variable name`. A tracker built on `[A-Za-z_][A-Za-z0-9_]*`
# therefore missed a DOTTED record opening a multiline value and put its interior lines back
# at top level: the same deletion, reached through the name instead of the separator. So a
# name here is any run of characters that is not blank, not `#` and not the separator. Where
# that is wider than Compose it cannot matter, because a name Compose refuses is a file
# Compose refuses WHOLE: nothing in it is in force, and `nexa_env_rewrite`'s own validation
# leaves such a file alone. Where it were narrower, a value's interior gets deleted. Only one
# of those two errors destroys data, and this grammar cannot make it.
#
# Tracking is deliberately WIDER than reading. Which key a record belongs to is still
# decided by the strict `NAME=` shape everywhere that decision is made, so nothing new is
# read and nothing new is dropped. Teaching the readers the other separators is still
# `UNK-DEPLOY-002`.
#
# EVERY scanner that tracks quotes uses this, the refusal detector included. An earlier
# version of this comment argued that detector could keep the `=`-only tracker because its
# errors could only be false positives. That was wrong: tracking is SHARED STATE, so a
# region this function fails to open is attributed to the next line that looks like one.
# Measured, with `NOTE:` opening a value that closes on a `DUMMY='` line and an effective
# `SECRETS_KEYS:` record after it -- Compose sets `SECRETS_KEYS`, and the `=`-only tracker
# took `DUMMY='` for the opener, swallowed the rest and reported NO unreadable record.
# `migrate-config` would then have appended the legacy `SECRETS_KEK` as the canonical
# keyring, which Compose prefers, making every existing ciphertext undecryptable. A false
# negative there is exactly the write this refusal exists to prevent.
NEXA_ENV_AWK_LIB='
function unescaped_index(s, q,   i, n, b, j) {
  n = length(s)
  for (i = 1; i <= n; i++) {
    if (substr(s, i, 1) != q) continue
    b = 0
    j = i - 1
    while (j >= 1 && substr(s, j, 1) == "\\") { b++; j-- }
    if (b % 2 == 0) return i
  }
  return 0
}
function record_value_index(line) {
  if (match(line, /^[ \t]*(export[ \t]+)?[^ \t\r#:=]+[ \t]*[:=]/) == 0) return 0
  return RSTART + RLENGTH
}
'

# Does this file END without a newline? Measured on Compose v5.1.1, because it decides
# what the last line MEANS, and only for a bare record:
#
#   file ends `BUILD_COMMIT=abc`  (no newline)   ->  BUILD_COMMIT: abc
#   file ends `BUILD_COMMIT`      (no newline)   ->  "": BUILD_COMMIT
#   file ends `BUILD_COMMIT\n`                   ->  BUILD_COMMIT: <host value>
#
# So an unterminated ASSIGNMENT is honoured exactly as a terminated one, while an
# unterminated bare name is NOT a bare record at all: Compose reads it as a variable with
# an EMPTY name whose value is that text, and the key is never set. A trailing `\r`
# instead of a newline behaves the same way. `awk` cannot see the difference — it hands a
# final partial line to the program like any other record — so the scanners were reporting
# a bare record for a key Compose does not set, and the rewriter would have deleted the
# line on that report.
#
# The byte itself never reaches a variable, an argument or a trace. `tr -dc` DELETES every
# byte that is not a newline, so the only thing that can survive the first pipe IS a
# newline; the second turns that into an `N` so the answer survives command substitution,
# which strips trailing newlines and would otherwise make both cases look empty. An earlier
# version compared the byte's octal code, which put one character of somebody's value into
# an assignment `bash -x` prints — the class U-53, U-55 and U-56 are about, and not a class
# this repository argues the likelihood of.
nexa_env_tail_unterminated() {
  local file="$1"
  [ -s "$file" ] || return 1
  [ -z "$(tail -c1 -- "$file" | tr -dc '\n' | tr '\n' 'N')" ]
}

# Is there a top-level BARE record for this key — `BUILD_COMMIT` with no `=` at all?
#
# Compose supports that form in an `env_file`, and it does NOT mean "assigned to
# nothing": it means "take this variable from the environment running Compose".
# Measured on v5.1.1 with `BUILD_COMMIT` bare in the file — host variable set, the
# container receives the host's value; unset, the key is omitted entirely. So a bare
# obsolete record can mask the build identity stamped into the image exactly as an
# assignment can, and the obsolete-key detector saw neither, because it asks for a VALUE
# and a bare record has none in the file. `botctl update` then reported that it had
# removed the obsolete keys while leaving that one in place.
#
# A SCANNER for the same reason the reader is one: a line reading `BUILD_COMMIT` inside
# another variable's multiline value is text, not a record, and reporting it would send
# the rewriter to delete a line out of the middle of somebody else's value.
nexa_env_has_bare_record() {
  local file="$1" key="$2" tail_open=0
  [ -r "$file" ] || return 1
  if nexa_env_tail_unterminated "$file"; then tail_open=1; fi
  awk -v want="$key" -v tail_open="$tail_open" -v sq="'" -v dq='"' "$NEXA_ENV_AWK_LIB"'
    BEGIN { found = 0; first_match = 0; inq = 0 }
    {
      line = $0
      if (inq) {
        if (unescaped_index(line, quote) > 0) inq = 0
        next
      }
      # The bare shape first: a name alone, optionally exported, with nothing after it
      # but blanks or a carriage return. It cannot open a quoted value, having no value at
      # all, so none of the continuation bookkeeping below applies to it.
      #
      # NOT a trailing comment. Measured on v5.1.1, `BUILD_COMMIT # why` is REFUSED —
      # `unexpected character "#" in variable name "BUILD_COMMIT # why"` — so that line is
      # not a bare record, it is a file Compose will not read at all, and `status` reports
      # it through the refusal path. The earlier `(#.*)?` here claimed a shape Compose
      # accepts and does not, which made this answer yes about a file that has no records.
      if (match(line, /^[ \t]*(export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*[ \t\r]*$/) > 0) {
        name = line
        sub(/^[ \t]*(export[ \t]+)?/, "", name)
        sub(/[ \t\r]*$/, "", name)
        if (name == want) { found = 1; if (first_match == 0) first_match = NR }
        next
      }
      # Otherwise track quoted regions exactly as COMPOSE does, so an interior line is
      # never mistaken for a record — for every separator, not only `=`. A value opened
      # with `NAME ='"'"'` or `NAME:'"'"'` spans lines identically (measured), and a tracker that
      # missed it reported the interior `BUILD_COMMIT` line as a bare record.
      vi = record_value_index(line)
      if (vi == 0) next
      rest = substr(line, vi)
      sub(/^[ \t]+/, "", rest)
      first = substr(rest, 1, 1)
      if (first == dq || first == sq) {
        quote = first
        if (unescaped_index(substr(rest, 2), quote) == 0) inq = 1
      }
    }
    # A bare name on a final line with no newline is not a record — Compose reads it as a
    # variable with an empty NAME (`"": BUILD_COMMIT`) and never sets the key. If that is
    # the FIRST line matching, it is the only one, because there is one final line; an
    # earlier terminated record keeps the answer yes, which is what Compose does too.
    END { if (found && tail_open == 1 && first_match == NR) found = 0; exit(found ? 0 : 1) }
  ' "$file"
}

# Is there a top-level record for this key that Compose READS and
# `nexa_compose_env_value` does NOT — `SECRETS_KEYS:<value>` or `SECRETS_KEYS =<value>`?
#
# A REFUSAL detector, and only that. Measured on Compose v5.1.1, all of these set the
# variable, and the LAST record for a key wins:
#
#   SECRETS_KEYS:realkeyring          SECRETS_KEYS: v        SECRETS_KEYS :v
#   export SECRETS_KEYS:v             SECRETS_KEYS:v with no final newline
#   SECRETS_KEYS =realkeyring         SECRETS_KEYS<TAB>=v    export SECRETS_KEYS =v
#
#   SECRETS_KEYS:realkeyring                  ->  staleappended   the APPENDED one wins
#   SECRETS_KEYS=staleappended
#   SECRETS_KEYS =realkeyring                 ->  staleappended   likewise
#   SECRETS_KEYS=staleappended
#
# `nexa_compose_env_value` requires the `=` to follow the name immediately, so on a file
# whose canonical keyring is written either of those ways `botctl secrets migrate-config`
# read no SECRETS_KEYS, concluded the installation was legacy, and appended
# `SECRETS_KEYS=<the old SECRETS_KEK>` — which Compose then prefers. The restart it advises
# would leave every row encrypted under the real keyring unreadable.
#
# ONE predicate for the whole family rather than one per separator, because the family is
# what matters: a shape Compose reads and the text reader does not. The colon form was
# fixed first and the whitespace form found a round later, one member over, which is the
# argument for closing the class instead of its members.
#
# Deliberately NOT wired into `nexa_obsolete_app_env_keys`: reporting a key there sends the
# REWRITER to remove it, and teaching the rewriter these separators is the change
# UNK-DEPLOY-002 defers. Refusing is safe without that, because a refusal writes nothing —
# so a false yes costs an operator one hand-edit, never a key.
#
# A scanner, for the same reason the others are: such a line inside another variable's
# multiline value is text -- and it tracks quoted regions through the SHARED
# `record_value_index`, like every other scanner here. It did not always: the comment that
# stood here argued the `=`-only tracker was safe because its errors could only be false
# positives. That was wrong, and the measurement is in the library's own comment. A region
# this function failed to open was attributed to the next line that looked like one, and an
# effective `SECRETS_KEYS:` record went unseen -- and unseen is the direction that writes.
nexa_env_has_unreadable_record() {
  local file="$1" key="$2"
  [ -r "$file" ] || return 1
  awk -v want="$key" -v sq="'" -v dq='"' "$NEXA_ENV_AWK_LIB"'
    BEGIN { found = 0; inq = 0 }
    {
      line = $0
      if (inq) {
        if (unescaped_index(line, quote) > 0) inq = 0
        next
      }
      # Where the value of this record begins, for every separator and every name Compose
      # accepts. Taken FIRST, because the name matches below clobber RSTART, and because
      # this is the state that decides whether the NEXT line is a record at all.
      vi = record_value_index(line)
      if (vi == 0) next
      # A colon separator, or one or more blanks before the `=`. Both are read by Compose
      # and neither is read by `nexa_compose_env_value`, whose `=` follows the name. The
      # key grammar of the application is the right one HERE: the keys this is asked about
      # are plain names, and matching more would answer about a key nobody can configure.
      if (match(line, /^[ \t]*(export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*[ \t]*:/) > 0 ||
          match(line, /^[ \t]*(export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*[ \t]+=/) > 0) {
        name = substr(line, RSTART, RLENGTH)
        sub(/^[ \t]*(export[ \t]+)?/, "", name)
        sub(/[ \t]*[:=]$/, "", name)
        sub(/[ \t]+$/, "", name)
        if (name == want) found = 1
      }
      # Tracked for EVERY record, including the one just matched: a colon record opens a
      # multiline value exactly as an assignment does, so returning here without tracking
      # is what mis-attributed the next opener.
      rest = substr(line, vi)
      sub(/^[ \t]+/, "", rest)
      first = substr(rest, 1, 1)
      if (first == dq || first == sq) {
        quote = first
        if (unescaped_index(substr(rest, 2), quote) == 0) inq = 1
      }
    }
    END { exit(found ? 0 : 1) }
  ' "$file"
}

# One assignment out of a file Docker Compose reads, as the file's TEXT spells it after
# Compose's quoting and comment rules — and deliberately NOT what the container receives.
#
# This is the scanner, and it survives for questions about lines only: which top-level
# assignments a file makes (`nexa_obsolete_app_env_keys`), and what `migrate-config`
# must read before it REWRITES the file, because writing a resolved value there would
# freeze an interpolation meant to be evaluated at every start. Anything that reports
# what the application RECEIVES asks Compose instead — `nexa_compose_resolved_env` —
# because Compose interpolates these values and this scanner does not.
#
# It SCANS rather than greps, and that is the point. A value may span lines, so a line
# that looks like an assignment may be text inside another variable's value:
#
#   IGNORED_NOTE='first
#   BACKUP_SCHEDULE_ENABLED=true
#   last'
#
# defines ONE variable, and a grep for `^BACKUP_SCHEDULE_ENABLED=` would find the
# middle line and delete it out of the operator's value. The quoted regions have to be
# tracked across the whole file, which is what the scanner does.
#
# The rules are not inferred from the documentation; they were established by running
# 25 shapes through `docker compose config --format json` (Compose v5.1.1) and reading
# the resolved environment back:
#
#   KEY=false # off       ->  false        a SPACE before `#` starts a comment
#   KEY=false#off         ->  false#off    no space: not a comment
#   KEY=true<TAB># off    ->  unchanged    a TAB before `#` is NOT a comment
#   KEY=__true__          ->  true         unquoted values ARE trimmed, both ends
#   KEY=_# off            ->  # off        trimmed first, so this `#` leads
#   KEY=t rue             ->  t rue        INTERNAL whitespace is preserved
#   KEY="false # x"       ->  false # x    quotes win over the comment rule
#   KEY="false" # x       ->  false        after the closing quote, dropped
#   KEY=_"true"_          ->  true         leading space before a quote is fine
#   export KEY=true       ->  true         an `export` prefix is an assignment
#   __KEY=true            ->  true         so is an indented key
#   KEY=a then KEY=b      ->  b            the last assignment wins
#   KEY=true<CR>          ->  true         a CRLF file is read, not mangled
#
# A newline INSIDE a value is rendered as the two characters `\n`, because command
# substitution cannot carry a trailing newline.
#
# NOT mirrored, deliberately: interpolation (`${OTHER}`) and the escape expansion
# Compose applies inside double quotes. A value that contains either is passed through
# as text, and the one caller that would WRITE such a value — `migrate-config` —
# refuses it rather than freeze it.
#
# Exit 0 with the value, or 1 when the file does not assign that key at all.
nexa_compose_env_value() {
  local file="$1" key="$2"
  [ -r "$file" ] || return 1
  awk -v want="$key" -v sq="'" -v dq='"' "$NEXA_ENV_AWK_LIB"'
    function trim_end(s) { sub(/[ \t\r]+$/, "", s); return s }
    BEGIN { found = 0; inq = 0 }
    {
      line = $0
      if (inq) {
        # Inside a quoted value. Everything up to the closing quote belongs to it,
        # assignments included: that is the whole reason this is a scanner.
        idx = unescaped_index(line, quote)
        if (idx > 0) {
          acc = acc substr(line, 1, idx - 1)
          inq = 0
          if (mine) { found = 1; out = acc }
          next
        }
        acc = acc line "\\n"
        next
      }
      # Quote tracking takes EVERY separator Compose accepts; the key this record
      # belongs to is still the strict `NAME=` shape alone. Those are different
      # questions: reading `NAME:value` here would change what `secrets migrate-config`
      # calls canonical, which `nexa_env_has_unreadable_record` refuses instead and
      # `UNK-DEPLOY-002` defers. Not tracking it corrupted a value.
      vi = record_value_index(line)
      if (vi == 0) next
      mine = 0
      if (match(line, /^[ \t]*(export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*=/) > 0) {
        name = substr(line, RSTART, RLENGTH)
        sub(/^[ \t]*(export[ \t]+)?/, "", name)
        sub(/=$/, "", name)
        mine = (name == want)
      }
      rest = substr(line, vi)
      sub(/^[ \t]+/, "", rest)
      first = substr(rest, 1, 1)
      if (first == dq || first == sq) {
        quote = first
        body = substr(rest, 2)
        idx = unescaped_index(body, quote)
        if (idx > 0) {
          if (mine) { found = 1; out = substr(body, 1, idx - 1) }
          next
        }
        inq = 1
        acc = body "\\n"
        next
      }
      v = trim_end(rest)
      i = index(v, " #")
      if (i > 0) v = trim_end(substr(v, 1, i - 1))
      if (mine) { found = 1; out = v }
    }
    END {
      # A file that ENDS inside a quote is one Compose refuses outright
      # ("unterminated quoted value"), so nothing it assigns is in force. What is
      # reported for the key is the text accumulated so far, which carries a rendered
      # newline and is therefore refused by every validator — `invalid` rather than a
      # value, which is the nearest true thing a per-key reader can say.
      if (inq && mine) { found = 1; out = acc }
      if (!found) exit 1
      printf "%s", out
    }
  ' <"$file"
}

# Does this file end inside a quoted value — the shape Compose refuses whole?
#
# No production caller: `botctl status` asks Compose itself now, and Compose says why.
# This is the deploy suite's ORACLE for the rewriter — after `nexa_env_rewrite` drops a
# line, the suite asserts the result is not a file Compose would refuse — and it lives
# here rather than in the harness because it must share `NEXA_ENV_AWK_LIB` with the
# rewriter: the delimiter rule that decides where a value ends is the one rule the
# oracle and the code under test must not be allowed to disagree about.
nexa_compose_env_unterminated() {
  local file="$1"
  [ -r "$file" ] || return 1
  awk -v sq="'" -v dq='"' "$NEXA_ENV_AWK_LIB"'
    BEGIN { inq = 0 }
    {
      line = $0
      if (inq) {
        if (unescaped_index(line, quote) > 0) { inq = 0 }
        next
      }
      # The same separators as the rewriter, or this stops being its oracle.
      vi = record_value_index(line)
      if (vi == 0) next
      rest = substr(line, vi)
      sub(/^[ \t]+/, "", rest)
      first = substr(rest, 1, 1)
      if (first != dq && first != sq) next
      quote = first
      if (unescaped_index(substr(rest, 2), quote) == 0) inq = 1
    }
    END { exit (inq ? 0 : 1) }
  ' <"$file"
}

# The resolved environment of a service, as COMPOSE resolves it.
#
# NOT a reimplementation, and that is the point. Five review rounds were spent
# approaching Compose env_file semantics from the outside — inline comments, trimming,
# quoting, escaped delimiters, values spanning lines — and each round found a new way
# the outside view differed. Round nine found the one that settles it: Compose
# INTERPOLATES env_file values. `${UNSET:-true}` reaches the container as `true` and
# `${HOME}` resolves from the ambient environment, so reproducing it faithfully means
# reproducing Compose variable precedence. A shell reader cannot, and one that tries
# reports `invalid` for a file the application accepts.
#
# So this asks the authority. `docker compose config` is client-side, needs no daemon,
# and resolves exactly what the containers will receive — including the compose file's
# own `environment:` entries, which a reader of nexa.env never saw at all.
#
# One thing about that output is NOT what the container receives, and it was found by
# review after this function claimed otherwise: `config` emits a RE-LOADABLE document,
# so every literal `$` in a resolved value comes out doubled — measured on v5.1.1,
# `S='abc$'` is `abc$$` in the JSON, one character longer than what the application
# gets. Undone here, once, so that a caller measuring or comparing a value is measuring
# the value. Nothing else is re-escaped: newlines and backslashes arrive intact.
#
# Output is one `KEY=value` per line with any newline inside a value rendered as the
# two characters \n and a backslash doubled, because a multiline value cannot travel
# through a line-based caller intact. No caller decodes that rendering back into a
# value: `nexa_listing_rendered` compares it, `nexa_listing_length` measures through
# it and `nexa_listing_present` trims through it, each in one pass that cannot lose a
# trailing newline the way a command substitution does.
#
# Exit 1 when Compose REFUSES the configuration — an unterminated quoted value, a
# missing env file, an unsatisfiable substitution, a malformed compose file — with
# Compose's own error line on stderr; and exit 1 when the document
# defines no such service, which is the same answer for the caller: nothing will start
# as asked. Compose's stderr is kept apart from its stdout because it WARNS there on
# success too — one line per unset substitution, meaning a value was silently blanked —
# and a warning glued onto the JSON would read as a refusal. Those warnings are NOT
# surfaced on success; nothing here claims to report them.
nexa_compose_resolved_env() {
  local service="${1:-api}" json err
  err="$(mktemp)" || return 1
  if ! json="$(nexa_compose config --format json 2>"$err")"; then
    # The REFUSAL, not the first line. Compose logs warnings to stderr BEFORE the
    # error — `The "X" variable is not set. Defaulting to a blank string.` for every
    # unset substitution in the file — and the error itself is a plain line after
    # them. Measured on v5.1.1. The first line that is not a logged warning is the
    # reason; if none survives the filter — every line is a warning, or the error line
    # itself happens to contain `level=warning`, as an unterminated value spelled that
    # way does — the last line is the best there is. Written so that it does not
    # depend on being called from an `if`: under errexit and pipefail a `grep` that
    # matched nothing would otherwise abort the group before the fallback ran.
    local reason
    reason="$(grep -v 'level=warning' "$err" | sed -n '1p')" || reason=''
    [ -n "$reason" ] || reason="$(sed -n '$p' "$err")"
    printf '%s\n' "$reason" >&2
    rm -f "$err"
    return 1
  fi
  rm -f "$err"
  [ -n "$json" ] || return 1
  printf '%s' "$json" | NEXA_SERVICE="$service" python3 -c '
import json, os, sys

try:
    doc = json.load(sys.stdin)
except Exception:
    sys.stderr.write("docker compose config did not produce a document this script can read\n")
    sys.exit(1)
name = os.environ.get("NEXA_SERVICE", "api")
services = doc.get("services") or {}
if name not in services:
    sys.stderr.write("the compose file defines no service named " + name + "\n")
    sys.exit(1)
env = (services.get(name) or {}).get("environment") or {}
if not isinstance(env, dict):
    sys.stderr.write("the compose file gives " + name + " an environment this script cannot read\n")
    sys.exit(1)
back = chr(92)
for key in sorted(env):
    raw = env[key]
    # A null entry is a variable Compose left UNSET — a bare `KEY` line whose host
    # variable is absent — so the application never receives it. Rendering it as
    # `KEY=` would turn the schema default into an invalid explicit empty value.
    # Measured on v5.1.1: an `env_file` bare key is omitted, but a bare `- KEY` in the
    # `environment:` list of the compose file itself — which this reads — IS a null.
    if raw is None:
        continue
    text = str(raw)
    # `config` re-escapes the document it prints; the container gets one `$`.
    text = text.replace("$$", "$")
    text = text.replace(back, back + back).replace(chr(10), back + "n")
    sys.stdout.write(str(key) + "=" + text + chr(10))
'
}

# Compose's refusal, fit to print. TWO redactions, because Compose has two ways of
# putting a value out of nexa.env into its own diagnostic, and the first version of this
# function knew about only one. The values in that file include the encryption keyring,
# the database password and a bot token, and this output is meant to be safe to paste
# into a ticket.
#
# 1. It echoes the offending VALUE, quoted, when a quoted value is never closed:
#    `unterminated quoted value '7777:AAA…`. Cutting at the first quote drops it.
# 2. The required-variable forms `${VAR?text}` and `${VAR:?text}` put the OPERATOR'S own
#    text in the message, and that text needs no quote at all. Measured on v5.1.1, with
#    `SECRETS_KEYS=${KEYRING:?k1:<key material>}` and KEYRING unset:
#      failed to read /etc/nexa/nexa.env: required variable KEYRING is missing a value:
#      k1:<key material>
#    so the keyring went straight through the quote cut. Everything from that marker on
#    is withheld and the marker itself is kept, which leaves Compose's own prose whole:
#    `required variable KEYRING is missing a value`. The variable NAME is what an
#    operator needs and is not a value.
#
# Everything else Compose says — a missing env file, a malformed compose file — reads
# whole, still bounded to 200 characters. Both cuts SAY they happened, which neither
# used to: a cut that leaves a grammatical sentence behind is read as the whole
# message, and case 1 above is exactly that shape.
nexa_compose_refusal_reason() {
  local text cut bounded withheld=''
  text="$(printf '%s\n' "$1" | sed -n '1p')"
  # It CAN tell the two apart, which an earlier version of this said it could not.
  # Measured on v5.1.1, the two required-variable channels carry different prefixes:
  #
  #   env_file   failed to read /etc/nexa/nexa.env: required variable KEYRING is missing
  #              a value: k1:<key material>
  #   compose    error while interpolating x-app-common.image: required variable
  #              NEXA_IMAGE is missing a value: NEXA_IMAGE must be an image digest reference
  #
  # Only the first can carry a value out of `nexa.env`. The second comes from the four
  # `${VAR:?text}` forms in `deploy/compose.yml`, whose text is operator guidance, and
  # whose variables live in `deploy.env`, which holds no secrets by design. That message
  # is the commonest refusal there is — a half-written `deploy.env` — and cutting it lost
  # the only explanation while telling the operator a value had been withheld, which was
  # false about it.
  case "$text" in
    'error while interpolating'*) : ;;
    *' is missing a value:'*)
      text="${text%% is missing a value:*} is missing a value"
      withheld=' (the rest of the message is withheld: it is text from the configuration and may contain a value)'
      ;;
  esac
  cut="$(printf '%s\n' "$text" | sed "s/[\"'].*\$//")"
  bounded="$(printf '%s\n' "$cut" | cut -c1-200)"
  # The quote cut and the 200-character bound each announce THEMSELVES, rather than only
  # the one channel whose marker is recognised above. They were silent, and the silent one
  # is the channel that actually carries a value: measured on v5.1.1, a quoted value that
  # is never closed is echoed into the message —
  #   failed to read /etc/nexa/nexa.env: line 2: unterminated quoted value "<value>
  # — and the cut at the quote removed it leaving a message that reads as complete. An
  # operator comparing that output against the file sees a refusal about a line whose
  # value is simply absent from the diagnostic, with nothing saying anything was removed.
  # Neither note claims WHICH it was: this function cannot tell a keyring from a path.
  if [ -z "$withheld" ] && [ "$cut" != "$text" ]; then
    withheld=' (cut at a quote: what followed it may be a value out of the configuration)'
  fi
  if [ "$bounded" != "$cut" ]; then
    withheld="${withheld} (cut at 200 characters)"
  fi
  # The notes are appended AFTER the quote cut and outside the 200-character bound, because
  # they are this function's own words and not Compose's. The first version put one inside
  # the string and the quote cut ate it at the apostrophe in `Compose's` — the redaction
  # removing the notice that a redaction had happened. Nothing here may contain a quote.
  printf '%s' "${bounded:-(compose gave no reason)}${withheld}"
}

# One value out of a resolved listing, and whether the key is there at all.
#
# Separate from reading it, because "absent" and "assigned to nothing" are different
# states with different meanings: zod defaults an UNDEFINED value, and an environment
# variable is a string, so `KEY=` reaches the schema as '' and is refused.
nexa_listing_has() {
  # A bash pattern rather than a pipeline into `grep -q`: under `pipefail` a consumer
  # that exits early makes the writer die of SIGPIPE and the pipeline return 141 when it
  # SUCCEEDED. `scripts/check-shell.sh` refuses that shape, and it is right to.
  case "$1" in
    "$2="*) return 0 ;;
    *"
$2="*) return 0 ;;
  esac
  return 1
}

# The value AS THE LISTING RENDERS IT: a newline inside it is the two characters
# `\n`, a backslash is doubled, and nothing else is escaped.
#
# This is what a VOCABULARY check must read. Decoding first and capturing the result
# in a command substitution loses a trailing newline — `true` + newline arrived as
# `true` and read `on`, for a value `booleanish` refuses, which is the original
# cry-wolf-in-reverse this reader exists to avoid. No accepted spelling contains a
# backslash or a newline, so a rendering that differs from the spelling IS a value
# the schema refuses: comparing renderings is exact here, and needs no decode.
nexa_listing_rendered() {
  printf '%s\n' "$1" | sed -n "s/^${2}=//p" | sed -n '1p'
}

# The LENGTH of a value, as `configSchema` measures it.
#
# Not `${#value}`, for two reasons found by review. Command substitution drops a
# trailing newline, so a quoted value that ends its line — 16 characters to the
# schema, which accepts it — arrived as 15 and read `invalid`. And `${#}` counts
# characters under a UTF-8 locale and BYTES under C/POSIX, while JavaScript's
# `.length` counts UTF-16 code units; `botctl` sets no locale, so the answer would
# depend on how it was invoked. This decodes the rendering itself and counts what
# the schema counts, so a value is accepted here exactly when it is accepted there.
nexa_listing_length() {
  printf '%s\n' "$1" | sed -n "s/^${2}=//p" | sed -n '1p' | python3 -c '
import sys

rendered = sys.stdin.read()
if rendered.endswith(chr(10)):
    rendered = rendered[:-1]
back = chr(92)
out = []
i = 0
while i < len(rendered):
    ch = rendered[i]
    if ch == back and i + 1 < len(rendered):
        nxt = rendered[i + 1]
        out.append(chr(10) if nxt == "n" else nxt)
        i += 2
    else:
        out.append(ch)
        i += 1
value = "".join(out)
print(len(value.encode("utf-16-le")) // 2)
'
}

# Is a value PRESENT after the trim the schema applies?
#
# `configSchema` trims the backup destination with JavaScript'"'"'s `.trim()`, whose
# whitespace is the ECMAScript set — the ASCII blanks, the no-break space, the
# Unicode space separators, the line separators and the byte-order mark — while the
# shell'"'"'s `[[:space:]]` is the ASCII set, whatever the locale. A chat id that is only
# a no-break space is nothing to the application and "present" to the shell, and the
# next start refuses a destination the report called configured. Python'"'"'s own
# `str.isspace()` is a third set (it lacks U+FEFF and has the ASCII separators
# U+001C..U+001F and U+0085), so the ECMAScript set is spelled out.
#
# Exit 0 when something remains after the trim, 1 when nothing does or the key is
# absent.
nexa_listing_present() {
  printf '%s\n' "$1" | sed -n "s/^${2}=//p" | sed -n '1p' | python3 -c '
import sys

rendered = sys.stdin.read()
if rendered.endswith(chr(10)):
    rendered = rendered[:-1]
back = chr(92)
out = []
i = 0
while i < len(rendered):
    ch = rendered[i]
    if ch == back and i + 1 < len(rendered):
        nxt = rendered[i + 1]
        out.append(chr(10) if nxt == "n" else nxt)
        i += 2
    else:
        out.append(ch)
        i += 1
value = "".join(out)
ecma = set(chr(c) for c in (
    0x9, 0xA, 0xB, 0xC, 0xD, 0x20, 0xA0, 0x1680,
    0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200A,
    0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF,
))
sys.exit(0 if any(ch not in ecma for ch in value) else 1)
'
}

# Is a boolean setting on, in the vocabulary the application accepts FOR THAT KEY?
#
# Takes a RESOLVED listing from `nexa_compose_resolved_env`, not a file. Resolution is
# Compose's job and validation is this one, and keeping them apart is what finally made
# this function correct: five rounds of failure here were all attempts to resolve and
# validate in the same place, getting comments, trimming, escapes, multiline values and
# finally interpolation wrong in turn.
#
# The vocabulary is per key, because the schema does not have one. `booleanish` takes
# true/false/1/0/yes/no, so a reader accepting only `true` would report a monitor an
# operator enabled with `yes` as disabled. But `PANEL_MONITOR_ENABLED` is
# `z.enum(['true', 'false'])` and nothing wider, so accepting `yes` there would report
# `on` for a value the application REFUSES to boot on — the same lie from the other
# side, and the worse one.
#
# ABSENT gets the default; ASSIGNED TO NOTHING does not. Zod applies `.default()` to an
# UNDEFINED value and an environment variable is a string, so `KEY=` reaches the schema
# as '' and is refused by both vocabularies.
#
# Usage: nexa_listing_boolean LISTING KEY DEFAULT VOCAB
#   DEFAULT  `on` or `off`
#   VOCAB    `loose` for a booleanish key, `strict` for a true/false enum
nexa_listing_boolean() {
  local listing="$1" key="$2" fallback="$3" vocab="${4:-loose}" raw
  nexa_listing_has "$listing" "$key" || {
    printf '%s' "$fallback"
    return 0
  }
  # The RENDERING, not the decoded value: see `nexa_listing_rendered`. A decode
  # through a command substitution drops a trailing newline, so `true` + newline read
  # as `true` and was reported `on` for a value the schema refuses.
  raw="$(nexa_listing_rendered "$listing" "$key")"
  [ -n "$raw" ] || {
    printf 'invalid'
    return 0
  }
  if [ "$vocab" = strict ]; then
    case "$raw" in
      true) printf 'on' ;;
      false) printf 'off' ;;
      # A value the application would REFUSE to boot on. Saying so beats guessing.
      *) printf 'invalid' ;;
    esac
    return 0
  fi
  nexa_boolean_word "$raw"
}

# The `loose` vocabulary, applied to a VALUE rather than to a resolved listing.
#
# Extracted from `nexa_listing_boolean` rather than written beside it, so there
# is ONE list of the spellings `booleanish` accepts. The reason is recorded in
# that function and was then reproduced anyway: `cmd_update`'s command-menu
# reconciliation compared against the literal `true`, so an installation
# configured with `1` or `yes` — values the schema accepts, and on which the API
# starts and serves the webhook — silently skipped the reconciliation on every
# update, for ever, with nothing to see.
#
# A caller holding a value and no listing is the case this exists for. It does
# NOT resolve, trim or decode anything: `nexa_listing_boolean` still owns that,
# because resolution and validation in one place is what five rounds of failure
# there were all about.
#
# Prints `on`, `off`, or `invalid` — and `invalid` covers absent and empty,
# which is correct for both callers: the schema applies its default to an
# ABSENT key and refuses an empty one, so neither is a value to act on.
nexa_boolean_word() {
  case "${1:-}" in
    true | 1 | yes) printf 'on' ;;
    false | 0 | no) printf 'off' ;;
    *) printf 'invalid' ;;
  esac
}

# The id of a service's running container, or nothing.
#
# Separate from reading its environment, because "there is no container" and "the
# inspect failed" and "the key is not set" are three different facts, and a single
# function returning an empty string cannot tell a caller which it got. Each of them
# makes the provenance comparison below report something different, so each is asked
# for separately and each failure stops it.
nexa_running_container() {
  local id
  id="$(nexa_compose ps -q "$1" 2>/dev/null | sed -n '1p')" || return 1
  [ -n "$id" ] || return 1
  printf '%s' "$id"
}

# A whole environment, as an IMAGE stamps it or as a CONTAINER holds it.
#
# The WHOLE environment and not one variable, and the exit status preserved, because
# the difference between "the key is not set" and "the inspect failed" cannot be read
# out of an empty string — and the comparison below is wrong in opposite directions
# depending on which it got. A per-key reader that swallowed the failure reported
# every stamped value as an override and sent the operator to restart; that was a
# defect in this file's previous revision, not a hypothetical.
#
# `$1` is `image` or `container`; `$2` is the reference or id.
nexa_inspect_env() {
  local kind="$1" ref="$2"
  [ -n "$ref" ] || return 1
  # `printf "%q"` per entry, not `println`. An environment value may contain a newline
  # — Compose lets a quoted value span lines — and `println` put the continuation on
  # its own line, so a line-based reader returned only the first part. Two different
  # values whose first lines matched then compared EQUAL, and a stale override went
  # unreported. `%q` renders each entry as one quoted, escaped line, so one entry is
  # one line and two entries are equal only when they are.
  case "$kind" in
    image) docker image inspect "$ref" --format '{{range .Config.Env}}{{printf "%q" .}}{{"\n"}}{{end}}' 2>/dev/null ;;
    container) docker inspect "$ref" --format '{{range .Config.Env}}{{printf "%q" .}}{{"\n"}}{{end}}' 2>/dev/null ;;
    *) return 1 ;;
  esac
}

# One ENTRY out of an environment already read, quoted exactly as `%q` rendered it.
#
# The whole entry rather than the value, because the caller compares two of them and a
# quoted entry is already a faithful one-line representation — unquoting it would add a
# step that can be wrong for no gain.
nexa_quoted_env_entry() {
  printf '%s\n' "$1" | sed -n "s/^\"${2}=/${2}=/p" | sed -n '1p'
}

# Which obsolete keys a RUNNING container carries BECAUSE SOMETHING OVERRODE ITS
# IMAGE.
#
# Not the same question as which ones the FILE has: the removal happens before the
# fallible steps of an update, so a run that stops at the image pull leaves the file
# clean and the containers still carrying the stale identity — at which point a
# report reading the file alone says nothing is wrong while /health/info still
# answers `pending`.
#
# But PRESENCE is not the question either, and asking it was a defect that fired on
# every healthy installation. `Dockerfile` lines 89-92 stamp BUILD_VERSION,
# BUILD_COMMIT and BUILD_TIME into the runtime image itself — that is where the
# release's identity is SUPPOSED to come from — so a correctly built container
# always carries all three. A check keyed on presence told every operator their API
# was masked and to restart it, after which the recreated container carried them
# again and the warning never cleared.
#
# The question is PROVENANCE: does the container's value come from its image, or
# from something that replaced it? `env_file` beats an image's own ENV, so a
# DIFFERENCE between the container's value and its image's value IS the override,
# and an agreement is the image reporting itself. That comparison needs no
# inference about where a value came from, which is the property the presence check
# did not have. An empty assignment is covered by construction rather than by a
# special case: `BUILD_COMMIT=` in a container whose image stamps a real commit is
# a difference like any other.
#
# Nothing is reported unless BOTH halves were actually read. Three separate lookups
# can fail — the container's image id, the container's environment, the image's
# environment — and a failure of any of them makes every key look overridden, which
# is advice to restart that would not change the answer. Each one therefore bails,
# and each one has its own case in `tests/deploy/botctl.test.sh`: a guard that only
# covered the first lookup was the defect in the previous revision of this function.
nexa_container_overridden_obsolete_keys() {
  local id="$1" image key running_env stamped_env running stamped
  # Exit 1 when the answer cannot be computed — no running container, or any of the
  # three lookups failing — which is a different fact from "computed, and nothing is
  # overridden". A caller that took an empty answer as the second turned every lookup
  # failure into the claim that the running API carries none of the file's keys.
  [ -n "$id" ] || return 1
  image="$(docker inspect "$id" --format '{{.Image}}' 2>/dev/null || true)"
  [ -n "$image" ] || return 1
  running_env="$(nexa_inspect_env container "$id")" || return 1
  stamped_env="$(nexa_inspect_env image "$image")" || return 1
  for key in $NEXA_OBSOLETE_APP_ENV_KEYS; do
    running="$(nexa_quoted_env_entry "$running_env" "$key")"
    stamped="$(nexa_quoted_env_entry "$stamped_env" "$key")"
    [ "$running" = "$stamped" ] || printf '%s\n' "$key"
  done
  return 0
}

nexa_write_atomic() {
  local path="$1" content="$2" tmp
  tmp="$(mktemp "${path}.XXXXXX")" || nexa_die "cannot write ${path}."
  chmod 0644 "$tmp"
  printf '%s\n' "$content" >"$tmp" || {
    rm -f "$tmp"
    nexa_die "cannot write ${path} (is /var full?)."
  }
  sync "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$path"
}

# Does the release the installation CLAIMS match the one it would START?
#
# They can only differ through an interrupted commit or a hand-edited
# deploy.env, and the difference is invisible in every other output: `version`
# reads the manifests, `status` reads the containers, and neither reads the
# other's source. Reported rather than repaired — repairing means choosing which
# of the two is right, and that is the operator's decision, not this script's.
nexa_check_divergence() {
  local version recorded configured expected running
  version="$(nexa_current_version || true)"
  [ -n "$version" ] || return 0
  recorded="$(nexa_manifest_field "$version" digest 2>/dev/null || true)"
  if [ -z "$recorded" ]; then
    # No manifest for the release this installation says it runs. That is what
    # the pre-manifest updater left behind, and those installations are the ones
    # most likely to be divergent — so silence here would fail open on exactly
    # the population that needs the warning.
    #
    # But it is NOT a divergence, and the difference has to survive to the
    # caller. Return 2, not 1: with a single failure code, `botctl restart`
    # refused to start the stack at all, said the release and deploy.env
    # "disagree" when they may agree perfectly, and offered a repair that then
    # died for want of the same manifest. Unknown is a warning; disagreement is
    # a refusal.
    # Before settling for "unconfirmable", take the evidence that IS available.
    # deploy.env may name a different release whose manifest resolves perfectly
    # — that is row 2 of the ordering table above, an update interrupted between
    # the image pointer and the `current` write, on exactly the pre-manifest
    # population this branch exists for. Reporting that as merely unknown let
    # `botctl restart` go ahead and start the other release.
    configured="$(nexa_env_value "${NEXA_CONFIG_DIR}/deploy.env" NEXA_IMAGE 2>/dev/null || true)"
    running="$(nexa_version_for_image "$configured" 2>/dev/null || true)"
    # No `!= $version` test: we are in this branch only because ${version} has
    # no manifest, and `nexa_version_for_image` resolves through the same field,
    # so it can never answer with ${version}. A condition that cannot be false
    # reads as a guard and is not one.
    if [ -n "$running" ]; then
      nexa_warn "DIVERGENCE: this installation records ${version}, which has no manifest, but deploy.env would start ${running}."
      nexa_warn "A restart or a reboot would start ${running}. 'botctl update ${running}' settles it."
      return 1
    fi
    nexa_warn "no release manifest for ${version}, so what this installation runs cannot be confirmed against source."
    nexa_warn "'botctl update ${version}' records one. Until then 'botctl version' cannot report a commit or a digest."
    return 2
  fi
  configured="$(nexa_env_value "${NEXA_CONFIG_DIR}/deploy.env" NEXA_IMAGE 2>/dev/null || true)"
  [ -n "$configured" ] || return 0

  # The WHOLE reference, not the digest suffix. `*"@${recorded}"` also matched
  # `evil.example/nexa@<the right digest>` — a repository this installation
  # would never pull from, reported as agreement.
  expected="$(nexa_release_image "$version" 2>/dev/null || true)"
  [ -n "$expected" ] || return 0
  [ "$configured" != "$expected" ] || return 0

  # Name the release deploy.env would actually start, by looking its digest up
  # among the manifests. The target of an interrupted update has already had
  # its manifest written, so this almost always resolves — and it has to,
  # because the advice below is otherwise a no-op: `botctl update <current>`
  # short-circuits with "already running".
  running="$(nexa_version_for_image "$configured" || true)"

  nexa_warn "DIVERGENCE: this installation records ${version} (${recorded}) as current, but deploy.env would start ${configured}."
  if [ -n "$running" ]; then
    nexa_warn "A restart or a reboot would start ${running}, not ${version}. This is what an interrupted update or rollback leaves; 'botctl update ${running}' resolves it."
  else
    nexa_warn "A restart or a reboot would start that image, not ${version}, and no release manifest matches it. Decide which of the two is correct and run 'botctl update' for that version."
  fi
  return 1
}

# Which recorded release, if any, is this image reference? The manifests are the
# only place the mapping exists on the host.
nexa_version_for_image() {
  local image="$1" path candidate
  [ -d "$NEXA_RELEASES_DIR" ] || return 1
  for path in "$NEXA_RELEASES_DIR"/*.json; do
    [ -e "$path" ] || continue
    candidate="$(basename "$path" .json)"
    [ "$(nexa_release_image "$candidate" 2>/dev/null || true)" = "$image" ] || continue
    printf '%s' "$candidate"
    return 0
  done
  return 1
}

# --- Release retention -------------------------------------------------------
#
# Bounded, and it can never remove the two releases that matter. An unbounded
# cache is a disk that fills silently; a cache that prunes the rollback target
# is worse than either.
nexa_prune_releases() {
  local current previous keep
  current="$(nexa_current_version || true)"
  previous="$(nexa_previous_version || true)"
  keep="$NEXA_KEEP_RELEASES"
  [ -d "$NEXA_RELEASES_DIR" ] || return 0

  local kept=0 name version
  # Newest first by modification time, so the oldest manifests are the ones
  # that go. Two written in the same second tie-break by whatever order `ls`
  # produces — harmless, because the two that must survive are skipped
  # explicitly below rather than by being recent.
  while IFS= read -r name; do
    version="$(basename "$name" .json)"
    if [ "$version" = "$current" ] || [ "$version" = "$previous" ]; then
      continue
    fi
    # `>`, not `>=`. With `>=` the KEEPth manifest was deleted along with
    # everything older, so a retention of five kept four unpinned manifests and
    # the documentation said five.
    kept=$((kept + 1))
    if [ "$kept" -gt "$keep" ]; then
      rm -f -- "$name"
    fi
  done < <(ls -1t -- "$NEXA_RELEASES_DIR"/*.json 2>/dev/null || true)
}

# --- Host assets ------------------------------------------------------------
#
# The files that live on the host rather than in the image, and therefore have
# to be moved deliberately when a release moves.
#
# One table, used by the installer, by `botctl update`, by `botctl rollback`
# and by the tests. A file that is not here is a file that silently keeps its
# old contents for the life of the installation — which is the whole defect.
#
# `compose.ci.yml` is deliberately absent: it is CI's topology, never a
# production host's.
nexa_asset_table() {
  cat <<TABLE
bin/botctl|${NEXA_BIN_DIR}/botctl|0755
bin/nexa-lib.sh|${NEXA_LIB_DIR}/nexa-lib.sh|0644
compose.yml|${NEXA_DEPLOY_DIR}/compose.yml|0644
nexa.env.template|${NEXA_DEPLOY_DIR}/nexa.env.template|0644
caddy/Caddyfile|${NEXA_DEPLOY_DIR}/caddy/Caddyfile|0644
caddy/routes.caddy|${NEXA_DEPLOY_DIR}/caddy/routes.caddy|0644
TABLE
}

# Staged sets are keyed by DIGEST, never by version.
#
# A version is a tag, and a tag is a pointer somebody can move. Keyed by
# version, a set staged from digest A was silently reused for an update that
# had just resolved the same tag to digest B — the image ran B's code under A's
# compose file and A's botctl, and nothing on the host could tell. The digest
# is the identity everything else in this installation already uses (ADR-0022:
# a release is a digest), so the assets use it too, and a moved tag stages a
# new set rather than finding an old one.
#
# The directory carries a `release` marker naming the version for a human
# reading /var/lib/nexa; nothing reads it back.
nexa_assets_path() {
  local digest="$1"
  nexa_valid_digest "$digest" || return 1
  printf '%s/%s' "$NEXA_ASSETS_DIR" "${digest#sha256:}"
}

nexa_assets_staged() {
  local path
  path="$(nexa_assets_path "${1:-}")" || return 1
  [ -d "$path" ]
}

# The digest whose assets are LIVE on this host right now: the current
# release's, from its manifest — or, on an installation whose current release
# has no manifest, from what deploy.env would actually start. Nothing else is
# evidence of what is installed.
nexa_live_digest() {
  local version="${1:-}" digest image
  if [ -n "$version" ]; then
    digest="$(nexa_manifest_field "$version" digest 2>/dev/null || true)"
    if nexa_valid_digest "$digest"; then
      printf '%s' "$digest"
      return 0
    fi
  fi
  image="$(nexa_env_value "${NEXA_CONFIG_DIR}/deploy.env" NEXA_IMAGE 2>/dev/null || true)"
  digest="${image##*@}"
  nexa_valid_digest "$digest" || return 1
  printf '%s' "$digest"
}

# The target release's own copy of the host assets, taken out of its image.
#
# Out of the IMAGE, not out of a git checkout: the checkout is mutable, may be
# a different commit, and a production host is not required to have git at all.
# The image is addressed by digest, so what lands here is what that release
# shipped and nothing else.
#
# Staged under a `.partial` name and renamed only once every file is present,
# so an interrupted extraction leaves no half-populated directory for a later
# activation to install from.
nexa_stage_release_assets() {
  local digest="$1" image="$2" version="${3:-}"
  # These paths are `rm -rf`ed below. A malformed digest would make that the
  # assets directory itself, so it is refused here rather than guarded at each
  # removal.
  local final
  final="$(nexa_assets_path "$digest")" || nexa_die "internal error: staging host assets needs a digest."
  [ -n "$image" ] || nexa_die "internal error: staging host assets needs an image."
  case "$image" in
    *"@${digest}") : ;;
    *) nexa_die "internal error: refusing to stage host assets for ${digest} out of ${image}." ;;
  esac
  local partial="${final}.partial"

  nexa_assets_staged "$digest" && return 0

  rm -rf "$partial"
  mkdir -p "$partial" || nexa_die "cannot create ${partial}."
  # `tar` out of the image and into the staging directory. One command, no
  # container left behind, and nothing written outside ${partial}.
  if ! docker run --rm --entrypoint tar "$image" -cf - -C /app deploy |
    tar -xf - -C "$partial" --strip-components=1 2>/dev/null; then
    rm -rf "$partial"
    nexa_die "could not read the host assets out of ${image}. A release built before this mechanism existed does not carry them; update to a release that does, or reinstall."
  fi

  local source destination mode
  while IFS='|' read -r source destination mode; do
    [ -n "$source" ] || continue
    [ -s "${partial}/${source}" ] || {
      rm -rf "$partial"
      nexa_die "${image} is missing the host asset ${source}. Refusing to install a partial set."
    }
  done <<EOF
$(nexa_asset_table)
EOF
  printf '%s\n' "${version:-unknown}" >"${partial}/release"

  rm -rf "$final"
  mv -f "$partial" "$final" || nexa_die "cannot stage the host assets for ${digest}."
}

# Whether the thing holding <port>/<proto> is this installation's own edge.
#
# Asked of DOCKER, not of `ss -p`. On a Docker host every published port is
# held by `docker-proxy`, so matching the holder's process NAME cannot tell our
# edge from another stack's — and the check this replaced was worse still: it
# counted containers called `nexa-caddy*` in `docker ps` and waived the
# conflict on any match, so a nexa-caddy that was up but bound to nothing waved
# an unrelated server through. `--filter publish=` answers the question that
# was actually being asked: which containers publish this port.
#
# EVERY publisher must be ours. One that is not is a conflict even when ours is
# there too, because the installer is about to start an edge that cannot bind.
#
# Returns 1 — a conflict — whenever that cannot be established: nothing
# publishes it (so a host process does, or Docker cannot be reached), or the
# command fails. A preflight that cannot tell must refuse; passing on ignorance
# is the wrong answer in the dangerous direction, which is the rule the checks
# around it follow.
# WHOSE a container is, is answered by Compose's own labels and not by its
# name. A name is operator-controlled and a prefix match on it is not an
# identity: `nexa-caddy-foreign`, a `nexa-caddy-old` left by a rename, or a
# container somebody made called `nexa-caddy-test` all satisfied `^nexa-caddy`,
# so an unrelated publisher of 443 waived the conflict and the installation
# proceeded until the real edge could not bind.
#
# `com.docker.compose.project` and `com.docker.compose.service` are written by
# Compose when it creates a container, and they are what `docker compose` reads
# to find its own containers again. They must agree with `name:` and the
# service key in `deploy/compose.yml`; a unit test pins the three together.
NEXA_COMPOSE_PROJECT="${NEXA_COMPOSE_PROJECT:-nexa}"
NEXA_EDGE_SERVICE="${NEXA_EDGE_SERVICE:-caddy}"

nexa_port_is_ours() {
  local port="$1" proto="$2" holders ours foreign
  # Container IDs, not names: an id is Docker's, a name is the operator's.
  holders="$(docker ps --filter "publish=${port}/${proto}" --format '{{.ID}}' 2>/dev/null || true)"
  [ -n "$holders" ] || return 1
  ours="$(docker ps --filter "publish=${port}/${proto}" \
    --filter "label=com.docker.compose.project=${NEXA_COMPOSE_PROJECT}" \
    --filter "label=com.docker.compose.service=${NEXA_EDGE_SERVICE}" \
    --format '{{.ID}}' 2>/dev/null || true)"
  # Nothing of ours publishes it, so whatever does is somebody else's.
  [ -n "$ours" ] || return 1
  # `grep -c` reads to the end of its input, so nothing upstream is killed
  # mid-write; `grep -qv` would exit at the first match and can take the writer
  # with it under `pipefail`. `-x -F` so an id is matched whole and literally:
  # a substring match would accept a foreign id that merely contains one of
  # ours.
  foreign="$(printf '%s\n' "$holders" | grep -cxvF "$ours" || true)"
  [ "${foreign:-1}" -eq 0 ]
}

# What is installed RIGHT NOW, kept under the digest that is live so a rollback
# has something to put back.
#
# This is what makes an installation created before this mechanism upgradeable
# without reinstalling: staging.1 through staging.4 never staged anything, so
# the first update captures whatever those installs put on disk as the current
# release's set.
#
# Every failure is REPORTED AND RETURNED, never `nexa_die`. The caller decides
# what a failure to record means, and the two callers mean opposite things by
# it: an update refuses to replace the live assets while the outgoing set
# cannot be recorded, because it would then have nothing to put back, whereas a
# rollback whose target is sound must not be refused for the sake of its own
# undo, and says so in a warning. `nexa_die` exits the process, so it made the
# rollback caller's `|| nexa_warn` unreachable and turned every one of these
# into an abort — the same shape as the `cmd_backup` hazard documented in
# `botctl`, where a helper that reports through `nexa_die` cannot be given a
# fallback by the caller.
nexa_capture_live_assets() {
  local digest="$1" version="${2:-}"
  local final
  if ! final="$(nexa_assets_path "$digest")"; then
    nexa_warn "internal error: capturing host assets needs a digest."
    return 1
  fi
  nexa_assets_staged "$digest" && return 0

  local partial="${final}.partial"
  rm -rf "$partial"
  if ! mkdir -p "$partial/bin" "$partial/caddy"; then
    nexa_warn "cannot create ${partial}, so the live host assets cannot be recorded."
    return 1
  fi

  local source destination mode
  while IFS='|' read -r source destination mode; do
    [ -n "$source" ] || continue
    if [ -r "$destination" ]; then
      if ! cp -p "$destination" "${partial}/${source}"; then
        rm -rf "$partial"
        nexa_warn "cannot copy ${destination}, so the live host assets cannot be recorded."
        return 1
      fi
    else
      # An asset the current installation does not have. Recorded as absent
      # rather than invented, so a rollback does not install a file this
      # release never had.
      rm -rf "$partial"
      nexa_warn "cannot capture ${destination}: it is missing, so the live host assets cannot be recorded."
      return 1
    fi
  done <<EOF
$(nexa_asset_table)
EOF
  printf '%s\n' "${version:-unknown}" >"${partial}/release"

  rm -rf "$final"
  if ! mv -f "$partial" "$final"; then
    nexa_warn "cannot record the host assets for ${digest}."
    return 1
  fi
}

# Make sure a release's host-asset set exists under its digest, from the only
# source that is evidence of what that release shipped: its immutable image.
#
# This is the transition from the version-keyed sets earlier releases wrote
# to the digest-keyed sets this one requires. The real staging host showed the
# gap exactly: staging.7's botctl performed the update to staging.8 and staged
# by version, so staging.8's botctl then found nothing under either digest and
# refused to roll back — a SAFE refusal, and a rollback that should have been
# possible, because staging.7 has a manifest, a recorded digest and a published
# immutable image.
#
# The recovery reads the manifest's digest and stages from IMAGE@DIGEST, and
# nothing else:
#
#   - never `assets/<version>`: that directory was written by whatever botctl
#     was installed at the time, from whatever the tag pointed at then, and
#     its name proves nothing about its contents. A moved tag is why C9 exists
#     and it is why that directory is not evidence. It is left where it is,
#     inert, for an operator to look at.
#   - never the version TAG: a tag is a pointer somebody can move. The digest
#     in the manifest is what this installation actually ran.
#
# The staged set goes through the same extraction and validation an update's
# does. If the image cannot be pulled or does not carry a complete set, this
# returns 1 having changed nothing, and the caller refuses.
nexa_ensure_release_assets() {
  local digest="$1" version="${2:-}" image label commit
  nexa_valid_digest "$digest" || return 1
  nexa_assets_staged "$digest" && return 0

  image="${NEXA_IMAGE_REPO}@${digest}"
  nexa_warn "no host assets are recorded under ${digest}${version:+ (${version})}; recovering them from the immutable image."
  # BY DIGEST. `nexa_pull_release` refuses anything else, and it verifies the
  # daemon holds exactly what was asked for. A pull failure is a die inside
  # it, so it runs in a subshell and the failure is a return.
  if ! (nexa_pull_release "$digest") >/dev/null 2>&1; then
    nexa_warn "could not pull ${image}."
    return 1
  fi

  # Cross-check, where the facts exist: the image at this digest records the
  # commit it was built from, and the manifest records the commit the release
  # was published from. A disagreement means the manifest and the digest do
  # not describe the same release, and nothing recovered from either should be
  # trusted. The digest stays the identity; the label is the witness.
  if [ -n "$version" ]; then
    commit="$(nexa_manifest_field "$version" commit 2>/dev/null || true)"
    label="$(docker image inspect "$image" \
      --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null || true)"
    if [ -n "$commit" ] && [ "$commit" != "unknown" ] && [ -n "$label" ] && [ "$label" != "$commit" ]; then
      nexa_warn "${image} was built from ${label} but the manifest for ${version} records ${commit}; refusing to recover host assets from it."
      return 1
    fi
  fi

  # The same staging, extraction and validation as an update. In a subshell
  # for the same reason as the pull: its refusals are dies.
  if ! (nexa_stage_release_assets "$digest" "$image" "$version") >/dev/null 2>&1; then
    nexa_warn "${image} does not carry a complete host-asset set."
    return 1
  fi
  nexa_assets_staged "$digest" || return 1
  nexa_ok "host assets for ${version:-$digest} recovered from ${image}"
}

# The generation directory an activation works in, and its journal.
#
# Activation replaces six files at six fixed paths, and it can fail after any
# of them. The old shape replaced them one by one and stopped at the first
# failure, which left an installation with three of one release's files and
# three of another's — the state nothing was written for, and the one an
# operator finds when `botctl` calls a library function that does not exist.
#
# So an activation is a JOURNALLED unit. Before the first file moves, the live
# copy of every destination is saved under this directory; as each file is
# replaced, one line is appended to the journal; on any failure the journal is
# replayed backwards and every saved copy goes back; on success the directory
# is removed. A directory found here at the START of an activation is an
# activation that was interrupted — by a power cut, a kill — and is replayed
# first, so the host is whole before it is changed again.
NEXA_ACTIVATING_DIR="${NEXA_STATE_DIR}/assets/.activating"

# Undo a journalled activation: every destination the journal names goes back
# to the copy saved beside it, or is removed if there was none.
nexa_restore_activation() {
  local journal="${NEXA_ACTIVATING_DIR}/journal" line source destination existed saved tmp
  [ -r "$journal" ] || { rm -rf "$NEXA_ACTIVATING_DIR"; return 0; }
  local failed=0
  # Backwards, so the most recent replacement is undone first. `tac` is
  # coreutils and present everywhere this runs.
  while IFS='|' read -r source destination existed; do
    [ -n "$destination" ] || continue
    saved="${NEXA_ACTIVATING_DIR}/saved/${source}"
    if [ "$existed" = "1" ]; then
      # Back into place the same way it was put there: beside, then renamed
      # over, so the restore is as atomic as the replacement was.
      if tmp="$(mktemp "${destination}.XXXXXX" 2>/dev/null)" &&
        cp -p "$saved" "$tmp" && mv -f "$tmp" "$destination"; then
        :
      else
        rm -f "${tmp:-}" 2>/dev/null
        nexa_warn "could not put ${destination} back; its previous copy is at ${saved}."
        failed=1
      fi
    else
      rm -f "$destination" || failed=1
    fi
  done < <(tac "$journal")
  if [ "$failed" -eq 0 ]; then
    rm -rf "$NEXA_ACTIVATING_DIR"
  fi
  return "$failed"
}

# Put a staged release's assets into service, as one unit.
#
# Each file is written beside its destination and RENAMED over it. Two reasons,
# and the second is not theoretical:
#
#   - a rename is atomic, so an interruption leaves either the old file or the
#     new one, never a truncated botctl;
#   - `botctl` is replacing ITSELF while bash is still reading it. A rename
#     swaps the directory entry and leaves the running process's open inode
#     alone; copying over the same inode would rewrite the script under the
#     interpreter mid-execution.
#
# And the whole set is validated before the first rename, the live set is saved
# before it, and every failure after it restores every file already replaced —
# see NEXA_ACTIVATING_DIR above.
nexa_activate_release_assets() {
  local digest="$1" staged
  staged="$(nexa_assets_path "$digest")" || nexa_die "internal error: activating host assets needs a digest."
  [ -d "$staged" ] || nexa_die "no host assets are staged for ${digest}."

  # An activation that never finished. Put the host back first; changing it
  # again on top of a half-applied set would lose the copies that make the
  # restore possible.
  if [ -d "$NEXA_ACTIVATING_DIR" ]; then
    nexa_warn "a previous host-asset activation was interrupted; restoring the set it replaced first."
    nexa_restore_activation ||
      nexa_die "could not restore the interrupted activation under ${NEXA_ACTIVATING_DIR}. Inspect it before retrying; nothing has been changed."
  fi

  # 1. VALIDATE everything before touching anything.
  local source destination mode
  while IFS='|' read -r source destination mode; do
    [ -n "$source" ] || continue
    [ -s "${staged}/${source}" ] || nexa_die "${digest}'s staged ${source} is missing or empty."
  done <<EOF
$(nexa_asset_table)
EOF

  # 2. SAVE the live set, and open the journal.
  mkdir -p "${NEXA_ACTIVATING_DIR}/saved/bin" "${NEXA_ACTIVATING_DIR}/saved/caddy" ||
    nexa_die "cannot create ${NEXA_ACTIVATING_DIR}."
  local journal="${NEXA_ACTIVATING_DIR}/journal"
  : >"$journal"
  while IFS='|' read -r source destination mode; do
    [ -n "$source" ] || continue
    if [ -e "$destination" ]; then
      cp -p "$destination" "${NEXA_ACTIVATING_DIR}/saved/${source}" || {
        rm -rf "$NEXA_ACTIVATING_DIR"
        nexa_die "cannot save ${destination} before replacing it; nothing has been changed."
      }
    fi
  done <<EOF
$(nexa_asset_table)
EOF

  # 3. REPLACE, journalling each file, and undo everything on the first failure.
  local tmp existed
  activation_failed() {
    nexa_warn "$1"
    if nexa_restore_activation; then
      nexa_die "the host assets were NOT changed: every file already replaced has been put back."
    fi
    nexa_die "the host assets are in a MIXED state and could not all be put back. The journal and the saved copies are under ${NEXA_ACTIVATING_DIR}; the next activation will retry the restore."
  }
  while IFS='|' read -r source destination mode; do
    [ -n "$source" ] || continue
    mkdir -p "$(dirname "$destination")" || activation_failed "cannot create $(dirname "$destination")."
    tmp="$(mktemp "${destination}.XXXXXX")" || activation_failed "cannot write beside ${destination}."
    if ! cp "${staged}/${source}" "$tmp"; then
      rm -f "$tmp"
      activation_failed "cannot stage ${destination}."
    fi
    if ! chmod "$mode" "$tmp"; then
      rm -f "$tmp"
      activation_failed "cannot set the mode on ${destination}."
    fi
    # Ownership follows the caller, which is root for every path that reaches
    # here; stated rather than assumed, so a non-root caller fails loudly.
    if [ "$(id -u)" -eq 0 ]; then
      if ! chown 0:0 "$tmp"; then
        rm -f "$tmp"
        activation_failed "cannot set the owner on ${destination}."
      fi
    fi
    sync "$tmp" 2>/dev/null || true
    existed=0
    [ ! -e "$destination" ] || existed=1
    # The journal line goes in BEFORE the rename. Written after, a crash
    # between the two would leave a replaced file the restore knows nothing
    # about; written before, the worst case is a restore that puts back a file
    # which was never replaced — which is a copy of itself.
    printf '%s|%s|%s\n' "$source" "$destination" "$existed" >>"$journal"
    if ! mv -f "$tmp" "$destination"; then
      rm -f "$tmp"
      activation_failed "cannot install ${destination}."
    fi
  done <<EOF
$(nexa_asset_table)
EOF

  # 4. DONE. The saved generation is no longer needed; the staged directory
  # under the digest is what a rollback uses.
  rm -rf "$NEXA_ACTIVATING_DIR"
}
