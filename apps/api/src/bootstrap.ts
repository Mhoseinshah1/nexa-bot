import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  RECOVERY_ROUTES,
  HOSTED_BACKUP_ROUTES,
  LEGACY_MIGRATION_DECISIONS_MAX_BYTES,
  LEGACY_MIGRATION_ROUTES,
  routePattern,
  TENANT_MEDIA_MAX_BYTES,
  TICKET_MESSAGE_MAX_LENGTH,
  TICKET_REPLY_FILE_MAX_BYTES,
  CUSTOM_MENU_TEXT_MAX,
  DIRECT_MESSAGE_TEXT_MAX_LENGTH,
  BROADCAST_MEDIA_MAX_BYTES,
  SUPPORT_KNOWLEDGE_PACKAGE_BYTES,
  SUPPORT_KNOWLEDGE_PORTABLE_ROUTES,
  MINIAPP_API_PREFIX,
  MINIAPP_APPEARANCE_IMAGE_MAX_BYTES,
  MINIAPP_APPEARANCE_ROUTES,
  MINIAPP_IMAGE_SLOTS,
  RESELLER_API_PREFIX,
  MINIAPP_BODY_LIMIT_BYTES,
  MINIAPP_RECEIPT_BODY_LIMIT_BYTES,
  type SalesCurrencyCode,
  type TenantContext,
} from '@nexa/contracts';
import { AppModule } from './app.module.js';
import { installRawBodyCapture } from './surfaces/gateway/raw-body.js';
import {
  AnonymousRateLimiter,
  installAnonymousRateLimit,
} from './surfaces/web/anonymous-rate-limit.js';
import {
  TELEGRAM_WEBHOOK_BODY_LIMIT_BYTES,
  TELEGRAM_WEBHOOK_ROUTE_PREFIX,
} from './surfaces/telegram/webhook.controller.js';
import {
  GATEWAY_WEBHOOK_BODY_LIMIT_BYTES,
  GATEWAY_WEBHOOK_ROUTE_PREFIX,
} from './surfaces/gateway/webhook.controller.js';
import {
  createContainer,
  type Container,
  type ContainerOptions,
  type ProcessRole,
} from './container.js';
import { loadConfig } from './infrastructure/config/load-config.js';
import { developmentExposureWarnings } from './infrastructure/config/exposure.js';
import { trustProxyOption } from './infrastructure/trusted-proxy.js';
import type { AppConfig } from './infrastructure/config/config.schema.js';
import {
  LoopStallReporter,
  type LoopReportingRole,
} from './modules/platform/opslog/application/loop-stall-reporter.js';
import { DrizzleOperationalConditionReader } from './modules/platform/opslog/infrastructure/drizzle-operational-event.reader.js';
import { ProcessRestartWatch } from './modules/platform/opslog/application/process-restart-watch.js';
import { DrizzleProcessRunStore } from './modules/platform/opslog/infrastructure/drizzle-process-run.store.js';

/** The decisions upload's route pattern, as Nest registers it (derived, never restated). */
const LEGACY_MIGRATION_DECISIONS_ROUTE_SUFFIX = routePattern(
  LEGACY_MIGRATION_ROUTES.decisions,
  'id',
);

/**
 * `POST /media/:purpose`, as Nest registers it. The detail read shares the URL and a
 * larger limit on a GET is harmless, but the match is on the method anyway.
 */
const TENANT_MEDIA_UPLOAD_ROUTE = /\/media\/[^/]+$/u;
/** The base64 form of a file at the bound, plus room for the JSON around it. */
const TENANT_MEDIA_UPLOAD_BODY_LIMIT_BYTES =
  Math.ceil((TENANT_MEDIA_MAX_BYTES * 4) / 3) + 16 * 1024;
/** HF-A7: a ticket reply, which may carry support's file as base64 beside its text. */
const TICKET_REPLY_ROUTE = /\/tickets\/[^/]+\/messages$/u;
/** The base64 form of the largest allowed file, the text at its bound, and the envelope. */
const TICKET_REPLY_BODY_LIMIT_BYTES =
  Math.ceil((TICKET_REPLY_FILE_MAX_BYTES * 4) / 3) + TICKET_MESSAGE_MAX_LENGTH * 4 * 6 + 16 * 1024;
/** Round N: a broadcast's media, as base64 inside JSON — the tenant-media shape. */
const BROADCAST_MEDIA_ROUTE = /\/broadcasts\/[^/]+\/media$/u;
const BROADCAST_MEDIA_BODY_LIMIT_BYTES = Math.ceil((BROADCAST_MEDIA_MAX_BYTES * 4) / 3) + 16 * 1024;
/** Phase A2: a direct message, which may carry a file as base64 beside its text. */
const DIRECT_MESSAGE_ROUTE = /\/users\/[^/]+\/direct-messages$/u;
const DIRECT_MESSAGE_BODY_LIMIT_BYTES =
  Math.ceil((TICKET_REPLY_FILE_MAX_BYTES * 4) / 3) +
  DIRECT_MESSAGE_TEXT_MAX_LENGTH * 4 * 6 +
  16 * 1024;
/**
 * R10 D2: an owner-defined main-menu button, created with (POST) or given (PUT .../media) a
 * photo or document as base64 inside JSON — the direct message's shape, bounded by the same
 * schema and the same allow-list.
 */
const CUSTOM_MENU_BUTTON_ROUTE = /\/bot-menu\/custom-buttons(?:\/[^/]+\/media)?$/u;
const CUSTOM_MENU_BUTTON_BODY_LIMIT_BYTES =
  Math.ceil((TICKET_REPLY_FILE_MAX_BYTES * 4) / 3) + CUSTOM_MENU_TEXT_MAX * 4 * 6 + 16 * 1024;

/**
 * Resolves the primary tenant this installation serves.
 *
 * Read once at boot rather than per request: one install serves one customer
 * (ADR-0001), and a tenant id taken from the login request would let a caller
 * choose which tenant to attack. An installation with no tenant yet boots fine
 * and reports a configuration error on the login route — refusing to start
 * would make the health endpoints unreachable during provisioning, exactly when
 * they are most useful.
 */
/** How often every process re-reads `installation_keys`. */
export const INSTALLATION_KEY_REFRESH_MS = 60_000;
/** How often every process re-reads the owner's outbound allow-list (R12 F2). */
export const OUTBOUND_ALLOW_LIST_REFRESH_MS = 60_000;

/**
 * The stalled-loop reporter of one background role (FIX-05; every role since FIX-03 of
 * batch 2026-10-10). One construction, so the four roles cannot disagree about where a
 * stall is recorded or under which tenant: the installation's, and nothing while there
 * is none.
 */
export function loopStallReporterFor(
  container: Container,
  role: LoopReportingRole,
): LoopStallReporter {
  return new LoopStallReporter({
    recorder: container.opsLog,
    conditions: new DrizzleOperationalConditionReader(container.database.db),
    scope: () =>
      container.installationTenantId === null
        ? null
        : { tenantId: container.installationTenantId, botInstanceId: null },
    clock: container.clock,
    logger: container.logger,
    role,
  });
}

/**
 * R11 A3: starts the crash-loop watch of one process role, and returns it so the role's
 * shutdown can `stop()` it (a clean stop is not a crash). Called by every `main*.ts` right
 * after `resolveInstallationTenant`, because the announcement is recorded under the
 * installation's tenant and nothing is announced while there is none. One construction, so
 * the seven roles cannot disagree about where a restart storm is recorded.
 *
 * Awaited by the caller: the row of THIS life must be written before the role can crash,
 * or the next boot would count nothing. It never throws.
 */
export async function startProcessRestartWatch(
  container: Container,
  role: ProcessRole,
): Promise<ProcessRestartWatch> {
  const watch = new ProcessRestartWatch({
    role,
    store: new DrizzleProcessRunStore(container.database.db),
    recorder: container.opsLog,
    conditions: new DrizzleOperationalConditionReader(container.database.db),
    scope: () =>
      container.installationTenantId === null
        ? null
        : { tenantId: container.installationTenantId, botInstanceId: null },
    clock: container.clock,
    newRunId: () => randomUUID(),
    logger: container.logger,
  });
  await watch.start();
  return watch;
}

export async function resolveInstallationTenant(container: Container): Promise<void> {
  // The decrypt-only keys imported from Recovery Kits before the kit was removed
  // (SFR A1), loaded before anything in this process reads a secret, then kept in
  // step on a timer: a restored database's rows (and a `secrets rewrap`) reach
  // every process that reconnects to it. Every role calls this function,
  // which is why it lives here. A failed load is logged and keeps what it had.
  await container.installationKeyLoader.refreshQuietly();
  container.installationKeyLoader.start(INSTALLATION_KEY_REFRESH_MS);

  const primary = await container.tenants.findPrimary();
  // Its kind is recorded HERE, where the scope is set (PR #411): the guard never has to learn
  // later whether the tenant it watches is the installation's PRIMARY.
  container.setInstallationTenant(primary?.id ?? null, primary?.kind ?? null);
  // A restore replaces the database under this long-running role; its cached tenant is
  // then re-resolved, or the role exits to be restarted. See InstallationTenantGuard.
  container.installationTenantGuard.start();

  // R12 F2 item 4: the owner's outbound allow-list, read on the tenant just resolved and
  // kept fresh on a timer in every role, so a change in the Web Admin reaches the monitor,
  // the provisioner and the worker within one interval. Fails closed: unread is empty.
  await container.outboundAllowList.refreshQuietly();
  container.outboundAllowList.start(OUTBOUND_ALLOW_LIST_REFRESH_MS);

  if (primary === null) return;

  // Create any system role this installation does not have yet.
  //
  // NOT an upgrade path, and the comment here used to say it was. Phase 2 is
  // the first release to add a permission to a seeded role, which is what made
  // the discrepancy matter: `ensureSystemRoles` leaves an EXISTING role alone
  // and says why — reasserting a seed on every boot would silently restore a
  // permission an operator had deliberately withdrawn, with no audit row and
  // nothing to notice it.
  //
  // So a permission newly added to a seed reaches existing installations
  // through a MIGRATION that says what it is doing, and Phase 2 carries one
  // (`0011_control_plane_guards.sql`). This call covers the other half: an
  // installation that has never had, say, the `observer` role gets it, and a
  // provisioning run that created a tenant before a later release added a seed
  // is not left short of it.
  //
  // Roles an operator created are never touched, and the writes are conflict-
  // ignoring inserts, so a boot that changes nothing costs a few statements.
  //
  // Under the SAME tenant lock every administrator mutation takes, and in one
  // transaction. Without it, a rolling upgrade has a window with teeth: a
  // concurrent `setRoles` reads a role's permissions, passes the
  // no-amplification check against an actor who does not hold the permission
  // this boot is about to add, and assigns the role — and when the seeder
  // commits, the target silently holds authority nobody ever checked. The
  // lock makes role contents unable to change between an authorization and the
  // assignment it authorised.
  //
  // The payment ROUTES this release can operate get the same treatment, and for the
  // same reason (Phase 5C). `PaymentGatewayService` consults them before a top-up is
  // issued, so a tenant with no route answers its customers' next payment attempt with
  // `PAYMENT_GATEWAY_UNAVAILABLE` — a release that silently stops taking money.
  //
  // Through the REPOSITORY rather than the service, deliberately. This is a boot-time
  // reconcile with no actor behind it, exactly like `ensureSystemRoles`, and routing it
  // through the guarded service would have meant either fabricating an actor — which
  // `docs/conventions.md` forbids by name — or widening `SYSTEM_JOB_PERMISSIONS` for a
  // statement no operator asked for. `ensureDefaults` is a conflict-ignoring insert, so
  // a boot that changes nothing costs one statement and a route an operator has tuned
  // is never reset.
  //
  // Migration 0071 covers the installations that upgrade INTO this release; this covers
  // the ones provisioned after it, and a tenant created by a later release that adds a
  // route to the catalogue.
  const scope: TenantContext = { tenantId: primary.id, botInstanceId: null };
  await container.uow.run(scope, async (tx) => {
    await container.admins.lockTenantForAdminChange(scope, tx);
    await container.roles.ensureSystemRoles(scope, tx);
    // The denomination the zero rows are provisioned under, read inside the same
    // transaction: an unbounded route still records what its first real bound will
    // mean, so a later currency change is detected rather than reinterpreted.
    const currency = await container.settingsResolver.valueOf<SalesCurrencyCode>(
      scope,
      'sales.currency',
      tx,
    );
    await container.paymentGatewayProvisioning.ensureDefaults(
      scope,
      currency,
      container.clock.now(),
      tx,
    );
  });
}

/** One route as Fastify registered it: the method(s) and the URL pattern. */
export interface RegisteredRoute {
  readonly methods: readonly string[];
  readonly url: string;
}

export interface ApiApp {
  readonly app: NestFastifyApplication;
  readonly container: Container;
  /**
   * Every route this application registered, in registration order (R12 F2). Recorded by
   * the same `onRoute` hook that sets body limits, so a suite can enumerate the WHOLE
   * surface — the Origin/401 sweep walks it — instead of a hand-kept list that a new
   * controller is never added to.
   */
  readonly routes: readonly RegisteredRoute[];
  close(): Promise<void>;
}

/**
 * Builds the API application without listening, so tests can drive it through
 * Fastify's `inject` rather than binding a port.
 */
export async function createApiApp(
  config: AppConfig = loadConfig(),
  options: ContainerOptions = {},
): Promise<ApiApp> {
  const container = createContainer(config, 'api', options);
  await resolveInstallationTenant(container);

  // FIX-04 (S2): a development process on a configuration that looks public is
  // allowed to start — staging hosts have been run that way — but never quietly.
  for (const warning of developmentExposureWarnings(config)) {
    container.logger.warn({ env: config.NODE_ENV }, warning);
  }

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.forContainer(container),
    new FastifyAdapter({
      bodyLimit: 1_048_576,
      // A LIST of upstreams, or false. Never `true` — that believes
      // X-Forwarded-For from whoever connected, so a client reaching the port
      // directly could choose its own IP for throttling and audit purposes.
      trustProxy: trustProxyOption(config.TRUSTED_PROXY_IPS),
    }),
    { logger: false },
  );

  /*
   * A smaller body limit on the one route an unauthenticated caller can reach.
   *
   * The adapter's 1 MB is sized for Web Admin requests from an operator who has
   * already signed in. The Telegram webhook is different in kind: the secret
   * token is checked inside the handler, which means Fastify has already read
   * and parsed the body by the time the request is rejected. An unauthenticated
   * caller could therefore hand the process a megabyte of JSON per request and
   * pay nothing for the 401 it got back.
   *
   * An `onRoute` hook rather than a guard or a `content-length` check, because
   * this has to bound the READ and not the handler. A hook that inspected
   * `content-length` would be advisory — a chunked request declares no length —
   * whereas `routeOptions.bodyLimit` is what Fastify's own body reader enforces,
   * on the stream, whatever the headers say.
   *
   * Registered before `app.init()`, which is when Nest adds its routes; after it
   * the hook would never see them.
   */
  const fastify = app.getHttpAdapter().getInstance();

  /*
   * A RAW body parser for the recovery upload, and nothing else.
   *
   * Registered for `application/octet-stream` only, and it consumes nothing: the
   * handler reads `request.raw` itself, counting bytes as it writes them to disk.
   * A parser that buffered would defeat the point — the archive format streams
   * precisely because a database does not fit in memory — and a multipart
   * dependency would be a parsing surface bought to decode a wrapper around the
   * one thing being sent.
   *
   * `done(null, undefined)` rather than `done(null, payload)`: handing the stream
   * through as `request.body` would give every future handler a second way to
   * reach it, and there is exactly one endpoint that may.
   */
  fastify.addContentTypeParser(
    'application/octet-stream',
    (_request, _payload, done: (error: Error | null, body?: unknown) => void) => {
      done(null, undefined);
    },
  );

  /*
   * The raw bytes of a gateway webhook, kept for the one provider that signs them (TetraPay).
   * Registered here, before `app.init()`, with the route's own body limit.
   */
  installRawBodyCapture(fastify, GATEWAY_WEBHOOK_ROUTE_PREFIX, GATEWAY_WEBHOOK_BODY_LIMIT_BYTES);

  // R12 F2: a per-address budget for the routes anyone can call without a session.
  installAnonymousRateLimit(
    fastify,
    new AnonymousRateLimiter({
      limitPerWindow: config.ANONYMOUS_RATE_LIMIT_PER_MINUTE,
      now: () => container.clock.now().getTime(),
    }),
  );

  const routes: RegisteredRoute[] = [];
  fastify.addHook('onRoute', (route) => {
    routes.push({
      methods: Array.isArray(route.method) ? [...route.method] : [route.method],
      url: route.url,
    });
    if (route.url.startsWith(TELEGRAM_WEBHOOK_ROUTE_PREFIX)) {
      route.bodyLimit = TELEGRAM_WEBHOOK_BODY_LIMIT_BYTES;
    }
    // The payment gateway webhook's own ceiling (WP11A): unauthenticated, and small.
    if (route.url.startsWith(GATEWAY_WEBHOOK_ROUTE_PREFIX)) {
      route.bodyLimit = GATEWAY_WEBHOOK_BODY_LIMIT_BYTES;
    }
    /*
     * The upload route's own ceiling, raised to the configured maximum.
     *
     * Fastify compares a declared `content-length` against `bodyLimit` BEFORE the
     * handler runs, so without this an archive larger than the adapter's 1 MB
     * would be refused by the framework — with a 413 that says nothing about this
     * installation's actual limit — and the handler's own counter would never see
     * it. The counter is still the authority, because a chunked request declares
     * no length and this check cannot fire for one.
     */
    if (route.url.endsWith(RECOVERY_ROUTES.upload)) {
      route.bodyLimit = config.RECOVERY_UPLOAD_MAX_BYTES;
    }
    // Phase 6B PR-2: a hosted archive for «بازیابی ربات از فایل», under the same ceiling.
    if (route.url.endsWith(HOSTED_BACKUP_ROUTES.upload)) {
      route.bodyLimit = config.RECOVERY_UPLOAD_MAX_BYTES;
    }
    /*
     * The Mirza `.nxpkg` package upload and its ownership decisions file: raised to their
     * own ceilings for the same reason. The handler's counter is still the authority.
     */
    if (route.url.endsWith(LEGACY_MIGRATION_ROUTES.upload)) {
      route.bodyLimit = config.LEGACY_MIGRATION_UPLOAD_MAX_BYTES;
    }
    if (route.url.endsWith(LEGACY_MIGRATION_DECISIONS_ROUTE_SUFFIX)) {
      route.bodyLimit = LEGACY_MIGRATION_DECISIONS_MAX_BYTES;
    }
    /*
     * The media upload carries its file as base64 inside JSON — four thirds of the
     * decoded bytes plus the envelope — so under the adapter's default a banner above
     * about 768 KiB was refused with a 413 before the schema's own bound, which
     * advertises a full mebibyte, ever ran. Raised to what the encoded form of a file
     * at the bound needs; the schema still decides the DECODED size.
     */
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    if (
      methods.includes('POST') &&
      (route.url.endsWith(SUPPORT_KNOWLEDGE_PORTABLE_ROUTES.import) ||
        route.url.endsWith(SUPPORT_KNOWLEDGE_PORTABLE_ROUTES.preview))
    ) {
      route.bodyLimit = SUPPORT_KNOWLEDGE_PACKAGE_BYTES;
    }
    if (methods.includes('POST') && TENANT_MEDIA_UPLOAD_ROUTE.test(route.url)) {
      route.bodyLimit = TENANT_MEDIA_UPLOAD_BODY_LIMIT_BYTES;
    }
    /*
     * HF-A7: a ticket reply carries support's file the same way, so it is raised the same
     * way — to the encoded size of the largest allowed file. The schema bounds the decoded
     * size and the service holds each type to its own bound and signature.
     */
    if (methods.includes('POST') && TICKET_REPLY_ROUTE.test(route.url)) {
      route.bodyLimit = TICKET_REPLY_BODY_LIMIT_BYTES;
    }
    // Round N: a broadcast's photo, video or document, bounded by the schema and the service.
    if (methods.includes('POST') && BROADCAST_MEDIA_ROUTE.test(route.url)) {
      route.bodyLimit = BROADCAST_MEDIA_BODY_LIMIT_BYTES;
    }
    if (
      (methods.includes('POST') || methods.includes('PUT')) &&
      CUSTOM_MENU_BUTTON_ROUTE.test(route.url)
    ) {
      route.bodyLimit = CUSTOM_MENU_BUTTON_BODY_LIMIT_BYTES;
    }
    // Phase A2: a direct message's file, bounded by the schema and the service.
    if (methods.includes('POST') && DIRECT_MESSAGE_ROUTE.test(route.url)) {
      route.bodyLimit = DIRECT_MESSAGE_BODY_LIMIT_BYTES;
    }
    if (methods.includes('POST') && route.url.endsWith(MINIAPP_APPEARANCE_ROUTES.design)) {
      route.bodyLimit =
        MINIAPP_IMAGE_SLOTS.length * Math.ceil(MINIAPP_APPEARANCE_IMAGE_MAX_BYTES / 3) * 4 + 65_536;
    }
    /*
     * Round 9, C5: the mini app is reachable by anyone with a Telegram account, so its
     * routes read far less than the authenticated admin's megabyte — 16 KiB — except the
     * receipt upload, which carries one image (at most 5 MB, base64).
     */
    if (route.url.startsWith(MINIAPP_API_PREFIX) || route.url.startsWith(RESELLER_API_PREFIX)) {
      // PR-4: the reseller panel reads what the mini app reads, under the same bounds.
      route.bodyLimit = route.url.endsWith('/receipt')
        ? MINIAPP_RECEIPT_BODY_LIMIT_BYTES
        : MINIAPP_BODY_LIMIT_BYTES;
    }
  });

  app.enableShutdownHooks();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  return {
    app,
    container,
    routes,
    async close() {
      await app.close();
      await container.shutdown();
    },
  };
}
