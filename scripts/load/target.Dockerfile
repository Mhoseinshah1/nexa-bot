# Disposable benchmark image. Dependency installation and compilation take place before the run.
FROM node:22-bookworm-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5 AS node
FROM node AS build
WORKDIR /workspace
COPY . .
RUN test -r tests/integration/harness.ts && corepack enable && pnpm install --frozen-lockfile \
    && NODE_OPTIONS=--max-old-space-size=4096 pnpm --filter @nexa/api... build

FROM redis:7-bookworm@sha256:6b645a37f49b0546582468706b32e71a8b7fbb5ba4583d0f9e27a8004716b738 AS redis
FROM postgres:16-bookworm@sha256:cd0e9518bda5f2ea667ff84d22795d089720c883f288e215d97ce57437e8ef37 AS runtime-tools
COPY --from=node /usr/local/bin/node /usr/local/bin/
COPY --from=redis /usr/local/bin/redis-server /usr/local/bin/redis-cli /usr/local/bin/
RUN node --version && postgres --version && redis-server --version && redis-cli --version

FROM runtime-tools
COPY --from=build --chown=postgres:postgres /workspace /workspace
ARG SOURCE_SHA
ENV LOAD_SOURCE_SHA=${SOURCE_SHA}
LABEL org.opencontainers.image.revision=${SOURCE_SHA}
WORKDIR /workspace
USER postgres
ENTRYPOINT ["bash", "scripts/load/target-capacity.sh"]
