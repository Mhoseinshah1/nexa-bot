# The production image. One image, several process roles.
#
# `api` and `worker` are the same code with different entrypoints — see
# ADR-0022 — so they are the same image with different commands. The
# maintenance CLIs (migrate, seed, provision-installation, bootstrap-owner) run
# as one-off containers from this image too, which is what makes "the migration
# runs from the TARGET release" mechanical rather than aspirational.
#
# The Web Admin is not a process. Its built bundle ships inside this image at
# /app/web and is copied out to a volume the edge serves from, so no Node
# process sits in the request path for files that never change within a release.
#
# NOTHING here may contain a secret. Build arguments land in image metadata and
# every layer is readable by anyone who can pull the image; the three arguments
# below are a version, a commit and a timestamp, which are facts about the
# build rather than credentials.

# Pinned by digest, not by tag. A tag is a moving pointer: the same Dockerfile
# built twice would otherwise produce two different base layers, which is the
# opposite of what an immutable release identity is for. The comment names the
# tag so an update stays legible.
FROM node:22-bookworm-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5 AS base

# Corepack pins pnpm to the version in the root manifest's `packageManager`
# field. Installing pnpm any other way is how a lockfile resolves differently in
# CI than on a developer's machine.
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable


# ---------------------------------------------------------------------------
# Builder: install the whole workspace, build every package, then resolve the
# api's PRODUCTION graph into a self-contained tree.
# ---------------------------------------------------------------------------
FROM base AS deps

WORKDIR /src

# Manifests and the lockfile first, so a source-only change reuses the install
# layer. `--frozen-lockfile` refuses to resolve anything the lockfile does not
# already name.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/miniapp/package.json apps/miniapp/
COPY packages/contracts/package.json packages/contracts/
COPY packages/i18n/package.json packages/i18n/
RUN pnpm install --frozen-lockfile

# Everything above depends on the manifests and the lockfile only; everything
# below on the sources and the build identity. CI warms `deps` and `system`
# into its layer cache (docs/ci.md), so a source change re-runs only what follows.
FROM deps AS builder

COPY . .

# Build metadata is stamped at BUILD time and read by the application's config
# schema (BUILD_VERSION / BUILD_COMMIT / BUILD_TIME). `botctl version` and
# `/health/info` report these, so a running container can be tied back to the
# exact source it came from.
ARG BUILD_VERSION=0.0.0-dev
ARG BUILD_COMMIT=unknown
ARG BUILD_TIME=unknown
ENV BUILD_VERSION=${BUILD_VERSION}
ENV BUILD_COMMIT=${BUILD_COMMIT}
ENV BUILD_TIME=${BUILD_TIME}

# Measured API compilation needs more than V8's ~2 GiB implicit heap ceiling.
# One RUN only: neither the production dependency deployment nor runtime inherits it.
RUN NODE_OPTIONS=--max-old-space-size=4096 pnpm build

# `pnpm deploy` resolves the workspace graph — including @nexa/contracts and
# @nexa/i18n — into one tree with a real node_modules.
#
# `--prod` drops tsx, drizzle-kit, typescript and the test runner. `--legacy`
# because pnpm 10 otherwise refuses to deploy a workspace that has not opted
# into injected dependencies, which this one has not.
# The migrator reads the SQL and journal. Generated Drizzle snapshots belong
# to schema development and account for most of the migration directory.
RUN pnpm --filter @nexa/api deploy --prod --legacy /deploy \
    && find /deploy/drizzle/meta -maxdepth 1 -type f -name '*_snapshot.json' -delete

# ---------------------------------------------------------------------------
# Runtime: artefacts and production dependencies. Nothing else.
# ---------------------------------------------------------------------------
FROM base AS system

# LAYER ORDER, on purpose: everything that does not depend on the build identity
# (the PostgreSQL client and 7-Zip below) comes BEFORE `ARG`/`ENV BUILD_*` and
# before anything copied from the builder. A changed build argument or source
# file invalidates every layer after it, so with the apt layer after them every
# build re-downloaded the same packages. Here it stays cached across commits
# and releases (the CI image cache, docs/ci.md), and the network flake at
# apt.postgresql.org is met once per cache miss instead of once per build.

# THE POSTGRESQL CLIENT TOOLS, at the server's major version.
#
# `pg_dump`, `pg_restore` and `psql` are not optional extras here: the backup
# pipeline shells out to them for every backup, and the recovery executor's
# entire job — create a candidate, restore into it, inspect it, rename it into
# place — is those three binaries. Without them the Web Admin offers four
# controls that each end in a failed run, and the `recovery` container has
# nothing it can do. This is Backup V1's dependency; it becomes operator-facing
# here, which is why it is closed here.
#
# VERSION 16, from PGDG, not bookworm's own 15. `pg_dump` refuses a server newer
# than itself, and `deploy/compose.yml` runs `postgres:16-alpine` — so the
# distribution's client would fail on the very first dump with a version error.
# `PG_MAJOR` is asserted against the compose image by a unit test, so the two
# cannot drift apart silently.
#
# The keyring is fetched over HTTPS and dearmored to a file `apt` is told to
# trust for this one repository, rather than added to the global trust store.
# `gnupg` and `curl` go again in the same layer, so neither is in the image.
#
# RETRIES. apt.postgresql.org and www.postgresql.org sometimes fail a single request
# (a 5xx or a reset) and took a whole image build, and a whole CI job, with them. apt
# retries each fetch (`Acquire::Retries`), the key download retries inside curl, and
# the two `apt-get update` calls and the key fetch are wrapped in a short retry loop.
# Versions stay pinned by `PG_MAJOR`, and the purge stays.
ARG PG_MAJOR=16
RUN set -eux; \
    printf 'Acquire::Retries "5";\nAcquire::http::Timeout "30";\nAcquire::https::Timeout "30";\n' \
      > /etc/apt/apt.conf.d/80-nexa-retries; \
    retry() { n=0; until "$@"; do n=$((n + 1)); [ "$n" -ge 5 ] && return 1; sleep $((n * 3)); done; }; \
    retry apt-get -o APT::Update::Error-Mode=any update; \
    apt-get install -y --no-install-recommends ca-certificates curl gnupg; \
    retry sh -c 'curl -fsSL --retry 5 --retry-delay 2 --retry-all-errors https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor --yes -o /usr/share/keyrings/pgdg.gpg'; \
    echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] http://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list; \
    retry apt-get -o APT::Update::Error-Mode=any update; \
    apt-get install -y --no-install-recommends "postgresql-client-${PG_MAJOR}" 7zip; \
    apt-get purge -y --auto-remove curl gnupg; \
    rm -f /etc/apt/apt.conf.d/80-nexa-retries; \
    rm -rf /var/lib/apt/lists/*; \
    command -v 7z >/dev/null 2>&1 || ln -s "$(command -v 7zz)" /usr/local/bin/7z; \
    pg_dump --version; \
    pg_restore --version; \
    psql --version; \
    7z i >/dev/null

# 7-ZIP (Round 4 PR-E, E4), in the same layer. Once the owner sets a backup password,
# every backup is a 7z archive — LZMA2 inside, AES-256 with encrypted headers — that opens
# in 7-Zip on Windows with that password alone; the pipeline seals it, verifies it by
# restoring through it, and the recovery opens it. Debian bookworm's `7zip` package ships
# the binary as `7zz`; it is linked to `7z`, the name `BACKUP_SEVEN_ZIP_BIN` defaults to,
# and `7z i` proves it runs. Without it a password-protected backup fails at ENCRYPT.

# Build the small Linux image-decoder policy separately. No compiler or
# compiler dependencies enter the runtime image.
FROM base AS image-sandbox
RUN apt-get update \
    && apt-get install -y --no-install-recommends gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*
COPY apps/api/src/infrastructure/support-images/jpeg-no-network.c /tmp/jpeg-no-network.c
RUN cc -std=c11 -O2 -Wall -Wextra -Werror -static /tmp/jpeg-no-network.c -o /nexa-jpeg-no-network

FROM system AS runtime

ARG BUILD_VERSION=0.0.0-dev
ARG BUILD_COMMIT=unknown
ARG BUILD_TIME=unknown

LABEL org.opencontainers.image.title="nexa-bot" \
      org.opencontainers.image.source="https://github.com/Mhoseinshah1/nexa-bot" \
      org.opencontainers.image.version="${BUILD_VERSION}" \
      org.opencontainers.image.revision="${BUILD_COMMIT}" \
      org.opencontainers.image.created="${BUILD_TIME}"

ENV NODE_ENV=production \
    BUILD_VERSION=${BUILD_VERSION} \
    BUILD_COMMIT=${BUILD_COMMIT} \
    BUILD_TIME=${BUILD_TIME}

WORKDIR /app

# FOUR things out of the deploy tree, not the tree itself.
#
# `pnpm deploy` also copies src/, the tsconfigs and drizzle.config.ts, because
# apps/api declares no `files` field. A production image has no use for any of
# them, and shipping source into a runtime is how a "no TypeScript in
# production" claim quietly stops being true.
#
# `drizzle/` sits BESIDE `dist/` deliberately: migrate.js resolves its migration
# folder as dist/infrastructure/persistence/../../../drizzle, so this exact
# relationship is what makes the compiled migrator find its migrations. A
# layout that nests one level differently points it at an empty path and it
# applies zero migrations without complaining.
COPY --from=builder --chown=node:node /deploy/dist ./dist
COPY --from=builder --chown=node:node /deploy/drizzle ./drizzle
COPY --from=builder --chown=node:node /deploy/node_modules ./node_modules
COPY --from=builder --chown=node:node /deploy/package.json ./package.json
COPY --from=image-sandbox /nexa-jpeg-no-network /usr/local/bin/nexa-jpeg-no-network

# The Web Admin bundle. Copied out to a volume at start-up; see deploy/compose.
COPY --from=builder --chown=node:node /src/apps/web/dist ./web

# Round 9, C5: the customer mini app, served by the API itself from this copy
# (`MINIAPP_DIST_DIR`), read once into memory at boot.
COPY --from=builder --chown=node:node /src/apps/miniapp/dist ./miniapp
ENV MINIAPP_DIST_DIR=/app/miniapp

# The host-side operational assets this release ships with.
#
# Not run by the container. `botctl update` extracts them from the target
# image so an update installs the tooling that belongs to the release it is
# installing, from an artifact addressed by digest rather than from a git
# checkout the production host is not required to have.
COPY --from=builder --chown=node:node /src/deploy ./deploy

# THE ARTIFACT DIRECTORIES, owned by the user that writes them.
#
# `deploy/compose.yml` mounts named volumes here. Docker seeds a fresh named
# volume from the image's directory at that path — INCLUDING its ownership — and
# creates a root-owned one if the path does not exist. The application runs as
# `node` (uid 1000), so without this every backup and every upload fails with
# EACCES on a correctly installed box: `mkdir` under a root-owned 0755 mount is
# refused, and the failure looks like a bug in the pipeline rather than a
# missing directory.
#
# 0700, because these hold encrypted archives and, briefly, decrypted database
# dumps. Nothing else on the host has any business reading them.
RUN mkdir -p /var/lib/nexa/backups /var/lib/nexa/recovery /var/lib/nexa/legacy-migration \
    && chown -R node:node /var/lib/nexa \
    && chmod 700 /var/lib/nexa/backups /var/lib/nexa/recovery /var/lib/nexa/legacy-migration

# The `node` user (uid 1000) ships with the base image. The application never
# needs to write to its own filesystem, so nothing here is owned by it for
# writing — only for reading, plus the two artifact directories above.
USER node

# Exercise the deployed decoder with synthetic pixels on each build architecture,
# with the same filesystem and user as runtime and no network access.
RUN --network=none node --input-type=module -e 'import sharp from "sharp"; \
  import { normalizeSupportJpeg } from "./dist/infrastructure/support-images/normalize-jpeg.js"; \
  const jpeg = await sharp({ create: { width: 128, height: 128, channels: 3, background: "#123" } }).jpeg().toBuffer(); \
  const output = await normalizeSupportJpeg(jpeg); \
  if (output.outcome !== "NORMALIZED") throw new Error("Packaged support JPEG decoder refused synthetic input");'

# Exec form, so the process replaces the shell and receives signals directly.
# The API and worker both install SIGTERM handlers and drain in-flight work;
# a shell wrapper would swallow the signal and every deployment would be a hard
# kill. Compose additionally runs these with an init process for reaping.
CMD ["node", "dist/main.js"]
