import type { GrowthRecorder } from '../../growth/application/growth-recorder.js';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import {
  MINIAPP_ERROR_CODES,
  VIRTUAL_SERVICES_FLAG,
  NexaError,
  errors,
  uuidV7Schema,
  type ActorContext,
  type AuditWriter,
  type BotInstance,
  type BotInstanceId,
  type Clock,
  type CorrelationId,
  type CustomerArrival,
  type IdGenerator,
  type PhoneAllowedNumbers,
  type ScopeContext,
  type TelegramChannel,
  type TelegramLogin,
  type Tenant,
  type TenantContext,
  type TenantId,
  type UnitOfWork,
  type UserId,
} from '@nexa/contracts';
import type { CustomerRecord } from '../../customers/application/ports.js';
import {
  phoneGateHolds,
  phoneGateOf,
} from '../../customers/application/phone-verification.service.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import { verifyInitData, type InitDataVerdict } from '../domain/init-data.js';
import { telegramLoginUrl, verifyTelegramLogin } from '../domain/telegram-login.js';
import type { MiniAppSessionRecord, MiniAppSessionRepository } from './ports.js';

/** The feature flag the whole mini app sits behind (default OFF). */
export const MINIAPP_FEATURE = 'mini_app';
/** What the shop's own web address needs instead. */
const SHOP_FEATURE = VIRTUAL_SERVICES_FLAG.key;

/**
 * The actor a mini-app request acts as: `SYSTEM_JOB`, exactly what the bot's turn acts as —
 * so it holds exactly `SYSTEM_JOB_PERMISSIONS` (`maintenance.run`) and nothing wider — with
 * the surface `MINI_APP`, so its audit rows, its surface-namespaced idempotency keys and the
 * rows it creates say where they came from. Never a customer-chosen id: the job id names
 * the session, which was minted from a verified launch.
 */
export function miniAppActor(jobId: string, correlationId: CorrelationId): ActorContext {
  return {
    type: 'SYSTEM_JOB',
    id: jobId,
    label: `job:${jobId}`,
    surface: 'MINI_APP',
    correlationId,
  };
}

/**
 * What one authenticated mini-app request runs as. Every field is derived from the session
 * row and the rows it names — none from the request.
 */
export interface MiniAppContext {
  readonly scope: TenantContext;
  readonly botInstanceId: BotInstanceId;
  readonly sessionId: string;
  readonly customer: CustomerRecord;
  readonly telegramUserId: string;
  /** A browser at the shop's web address (Telegram Login), not Telegram's Mini App. */
  readonly outsideTelegram: boolean;
}

/** Where the customer is held, if anywhere: the bot's four gates, in the bot's order. */
export type MiniAppGateState =
  | { readonly kind: 'BLOCKED' }
  /** R10 D5 (a): the bot's `/start` question, unanswered. Answered in the chat only. */
  | { readonly kind: 'CAPTCHA' }
  | {
      readonly kind: 'CHANNELS';
      readonly channels: readonly TelegramChannel[];
    }
  | {
      readonly kind: 'TERMS';
      readonly terms: { readonly id: string; readonly title: string; readonly body: string };
    }
  /** NEXA v095 PR-4 A: `phone_verification` is on; no verified number and no exemption. */
  | { readonly kind: 'PHONE' }
  /**
   * NEXA v099 (owner): the same gate, for a customer whose own number is stored as NOT
   * accepted while IRAN_ONLY is on — told so, never asked again (`phoneGateOf`).
   */
  | { readonly kind: 'PHONE_NOT_ACCEPTED' }
  | null;

export interface MiniAppSessionServiceDeps {
  readonly bots: {
    findById(id: BotInstanceId): Promise<BotInstance | null>;
    resolveToken(scope: ScopeContext, id: BotInstanceId): Promise<string>;
  };
  readonly tenants: { findById(id: TenantId): Promise<Tenant | null> };
  readonly features: {
    isEnabled(
      scope: TenantContext,
      key: typeof MINIAPP_FEATURE | typeof SHOP_FEATURE,
      tx?: unknown,
    ): Promise<boolean>;
  };
  readonly settings: { valueOf<T>(scope: TenantContext, key: string, tx?: unknown): Promise<T> };
  /** The ONE customer resolution the bot uses — never a second lookup that skips its rules. */
  readonly customers: {
    resolveFromUpdate(
      scope: TenantContext,
      actor: ActorContext,
      input: {
        readonly idempotencyKey: string;
        readonly telegramUserId: string;
        readonly from: unknown;
        readonly botInstanceId: BotInstanceId;
        readonly startPayload?: string | null;
        readonly intake: 'TELEGRAM' | 'MINIAPP' | 'INTERNAL';
      },
    ): Promise<{ readonly customer: CustomerRecord; readonly arrival: CustomerArrival }>;
  };
  /** The row a session names, re-read on every request so a block applies to the next one. */
  readonly customerRecords: {
    findById(scope: ScopeContext, id: UserId, tx?: unknown): Promise<CustomerRecord | null>;
  };
  readonly sessions: MiniAppSessionRepository;
  /** The digital shop's web address on this bot's host, or null while it has none. */
  readonly shopUrlFor?: (scope: TenantContext, botInstanceId: string) => Promise<string | null>;
  /** W09, W11: that the customer came in, and by which campaign link. */
  readonly growth?: Pick<GrowthRecorder, 'entered'>;
  /** The bot's gates, through the same services the bot's router asks. */
  readonly membership?: {
    missingRequired(
      scope: TenantContext,
      input: {
        readonly botInstanceId: string;
        readonly telegramUserId: string;
        readonly fresh: boolean;
      },
    ): Promise<readonly TelegramChannel[]>;
  };
  /**
   * R10 D5 (a): the bot's `/start` captcha — whether it holds this customer now (a PENDING
   * row while `start_captcha` is on). Absent, nobody is held by it.
   */
  readonly captcha?: {
    holds(scope: TenantContext, customerId: string): Promise<boolean>;
  };
  readonly terms?: {
    requirement(
      scope: TenantContext,
      customerId: string,
    ): Promise<{ readonly id: string; readonly title: string; readonly body: string } | null>;
  };
  /**
   * NEXA v095 PR-4 A: whether the bot-wide `phone_verification` gate is on. Absent (a narrow
   * fixture), nobody is held by it.
   */
  readonly phoneGate?: {
    enabled(scope: TenantContext): Promise<boolean>;
    /**
     * NEXA v099: `phone_verification.allowed_numbers`, which decides a number stored as not
     * accepted. Absent (a narrow fixture): ALL, the default.
     */
    allowedNumbers?(scope: TenantContext): Promise<PhoneAllowedNumbers>;
  };
  readonly telegramAdmins?: {
    resolve(
      scope: TenantContext,
      telegramUserId: string,
      correlationId: CorrelationId,
    ): Promise<unknown>;
  };
  readonly uow: UnitOfWork;
  readonly scopeActivity: ScopeActivityReader;
  readonly audit: AuditWriter;
  readonly clock: Clock;
  readonly ids: Pick<IdGenerator, 'uuid'>;
  /** 32 random bytes as base64url; injected so a test can fix a token. */
  readonly secret?: () => string;
}

/** SHA-256 hex of a bearer secret: what is stored and compared. */
export function tokenHashOf(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

const DOWNLOAD_TTL_MS = 90_000;

// The high-entropy ticket is never persisted. Bind the PIN to the exact handoff so
// copying a stored proof to another service, identity or deadline cannot authorize it.
function downloadProof(
  ticket: string,
  pin: string,
  tenantId: TenantId,
  botId: BotInstanceId,
  customerId: UserId,
  sessionId: string,
  serviceId: string,
  expiresAt: Date,
): string {
  return tokenHashOf(
    JSON.stringify([
      'miniapp-download-v1',
      ticket,
      pin,
      tenantId,
      botId,
      customerId,
      sessionId,
      serviceId,
      expiresAt.getTime(),
    ]),
  );
}

function downloadUnavailable() {
  return errors.notFound(MINIAPP_ERROR_CODES.MINIAPP_UNAVAILABLE, 'Download unavailable.');
}

const SECRET_SHAPE = /^[A-Za-z0-9_-]{43}$/u;

/**
 * The mini app's sessions (Round 9, C5): a verified Telegram launch exchanged for ONE
 * short-lived bearer token bound to a tenant, a bot and a customer.
 *
 * Why a row and not a self-signed token: the replay rule needs memory. A launch is a bearer
 * credential for as long as its `auth_date` is fresh; a stateless token minted from it could
 * be minted again from a copy of it, every time. The unique `(tenant, bot, init_data_hash)`
 * index makes the launch single-use under any concurrency, and the row also makes a session
 * revocable and lets the token carry no claims a forger could edit (it is an id and a
 * random secret; the claims are the row). The cost is one primary-key read per request.
 */
export class MiniAppSessionService {
  constructor(private readonly deps: MiniAppSessionServiceDeps) {}

  /**
   * The bot a launch names, ACTIVE, under an ACTIVE tenant with the mini app switched on —
   * or `MINIAPP_UNAVAILABLE`, the same answer for an unknown id, a stopped bot, a stopped
   * tenant and a tenant with the flag off, so the route says nothing about which bots exist.
   */
  async liveBot(
    botInstanceId: string,
    feature: typeof MINIAPP_FEATURE | typeof SHOP_FEATURE = MINIAPP_FEATURE,
    alternateFeature?: typeof SHOP_FEATURE,
  ): Promise<{ bot: BotInstance; scope: TenantContext }> {
    const unavailable = () =>
      errors.notFound(MINIAPP_ERROR_CODES.MINIAPP_UNAVAILABLE, 'The mini app is not available.');
    const parsed = uuidV7Schema.safeParse(botInstanceId);
    if (!parsed.success) throw unavailable();
    const bot = await this.deps.bots.findById(parsed.data as unknown as BotInstanceId);
    if (bot === null || bot.status !== 'ACTIVE') throw unavailable();
    const tenant = await this.deps.tenants.findById(bot.tenantId);
    if (tenant === null || tenant.status !== 'ACTIVE') throw unavailable();
    const scope: TenantContext = { tenantId: bot.tenantId, botInstanceId: bot.id };
    if (
      !(await this.deps.features.isEnabled(scope, feature)) &&
      (alternateFeature === undefined ||
        !(await this.deps.features.isEnabled(scope, alternateFeature)))
    ) {
      throw unavailable();
    }
    return { bot, scope };
  }

  /**
   * One launch, one session.
   *
   * The token is verified against the token of the bot the URL names; a launch from another
   * bot fails the HMAC. The customer is resolved by `resolveFromUpdate`, the bot's own
   * resolution — created on first contact, `last_seen_at` refreshed, status never changed —
   * under a key derived from the launch's hash, so a retry of a mint that failed after the
   * customer committed replays it. No referral is attributed here: an attribution is made
   * only from a `/start ref-…` (standing rule), and a mini-app launch is not one.
   */
  async mint(
    botInstanceId: string,
    initData: string,
    correlationId: CorrelationId,
  ): Promise<{ readonly token: string; readonly expiresAt: Date; readonly sessionId: string }> {
    const { bot, scope } = await this.liveBot(botInstanceId);
    const token = await this.deps.bots.resolveToken(scope, bot.id);
    const now = this.deps.clock.now();
    const maxAgeSeconds = await this.deps.settings.valueOf<number>(
      scope,
      'miniapp.init_data_max_age_seconds',
    );
    const verdict = verifyInitData({ raw: initData, botToken: token, now, maxAgeSeconds });
    return this.open(bot, scope, verdict, false, correlationId);
  }

  /** Where a visitor of the shop's web address signs in: Telegram's own page. */
  async webLoginUrl(botInstanceId: string): Promise<string> {
    const { bot, scope } = await this.liveBot(botInstanceId, SHOP_FEATURE);
    const shopUrl = (await this.deps.shopUrlFor?.(scope, bot.id)) ?? null;
    const url =
      shopUrl === null
        ? null
        : telegramLoginUrl(await this.deps.bots.resolveToken(scope, bot.id), shopUrl);
    if (url === null) {
      throw errors.notFound(MINIAPP_ERROR_CODES.MINIAPP_UNAVAILABLE, 'The shop is not available.');
    }
    return url;
  }

  /**
   * One Telegram Login, one session: the same single-use, short-lived session as a launch opens,
   * marked as outside Telegram. The mark is written here, from which signature verified, and no
   * request can set it.
   */
  async mintWeb(botInstanceId: string, login: TelegramLogin, correlationId: CorrelationId) {
    const { bot, scope } = await this.liveBot(botInstanceId, SHOP_FEATURE);
    const verdict = verifyTelegramLogin({
      login,
      botToken: await this.deps.bots.resolveToken(scope, bot.id),
      now: this.deps.clock.now(),
      maxAgeSeconds: await this.deps.settings.valueOf<number>(
        scope,
        'miniapp.init_data_max_age_seconds',
      ),
    });
    return this.open(bot, scope, verdict, true, correlationId);
  }

  private async open(
    bot: BotInstance,
    scope: TenantContext,
    verdict: InitDataVerdict,
    outsideTelegram: boolean,
    correlationId: CorrelationId,
  ): Promise<{ readonly token: string; readonly expiresAt: Date; readonly sessionId: string }> {
    const now = this.deps.clock.now();
    if (verdict.outcome === 'INVALID') {
      throw errors.unauthenticated(
        MINIAPP_ERROR_CODES.MINIAPP_INIT_DATA_INVALID,
        'The Telegram launch data could not be verified.',
      );
    }
    if (verdict.outcome === 'EXPIRED') {
      throw errors.unauthenticated(
        MINIAPP_ERROR_CODES.MINIAPP_INIT_DATA_EXPIRED,
        'The Telegram launch is too old. Open the mini app again.',
      );
    }

    const launchKey = `miniapp:${bot.id}:launch:${verdict.hash}`;
    const actor = miniAppActor(
      `miniapp-launch:${bot.id}:${verdict.hash.slice(0, 16)}`,
      correlationId,
    );
    const { customer } = await this.deps.customers.resolveFromUpdate(scope, actor, {
      idempotencyKey: launchKey,
      telegramUserId: String(verdict.user.id),
      from: verdict.from,
      botInstanceId: bot.id,
      startPayload: null,
      // Phase 6A PR-2: a public intake, held to the bot's new-customer rate (a refusal is the
      // retryable `capacity.new_customer_rate`, 429, and no customer is created).
      intake: 'MINIAPP',
    });
    if (customer.status === 'ACTIVE') {
      await this.deps.growth?.entered(scope, {
        customerId: customer.id,
        botInstanceId: bot.id,
        surface: 'MINIAPP',
        eventKey: launchKey,
        startPayload: verdict.startParam,
      });
    }

    const ttlMinutes = await this.deps.settings.valueOf<number>(
      scope,
      'miniapp.session_ttl_minutes',
    );
    const secret = this.deps.secret?.() ?? randomBytes(32).toString('base64url');
    const record: MiniAppSessionRecord = {
      id: this.deps.ids.uuid(),
      tenantId: bot.tenantId,
      botInstanceId: bot.id,
      customerId: customer.id,
      telegramUserId: String(verdict.user.id),
      initDataHash: verdict.hash,
      tokenHash: tokenHashOf(secret),
      authDate: verdict.authDate,
      outsideTelegram,
      createdAt: now,
      expiresAt: new Date(now.getTime() + ttlMinutes * 60_000),
    };
    const outcome = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 'STOPPED' as const;
      const inserted = await this.deps.sessions.insert(scope, record, tx);
      if (inserted === 'INSERTED') {
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'miniapp.session.mint',
            entityType: 'Customer',
            entityId: customer.id,
            before: null,
            after: {
              sessionId: record.id,
              botInstanceId: bot.id,
              ...(outsideTelegram ? { outsideTelegram } : {}),
              expiresAt: record.expiresAt.toISOString(),
            },
            result: 'SUCCESS',
          },
          tx,
        );
      }
      return inserted;
    });
    if (outcome === 'STOPPED') {
      throw errors.notFound(
        MINIAPP_ERROR_CODES.MINIAPP_UNAVAILABLE,
        'The mini app is not available.',
      );
    }
    if (outcome === 'ALREADY_MINTED') {
      throw errors.unauthenticated(
        MINIAPP_ERROR_CODES.MINIAPP_INIT_DATA_REPLAYED,
        'This Telegram launch was already used. Open the mini app again.',
      );
    }
    return { token: `${record.id}.${secret}`, expiresAt: record.expiresAt, sessionId: record.id };
  }

  /**
   * A bearer token to the context it acts in, or `MINIAPP_SESSION_INVALID` — one answer for a
   * malformed token, an unknown one, a wrong secret, an expired session and a session whose
   * bot, tenant or flag has since stopped. Re-read every time: a stopped bot ends its
   * sessions on their next request, not when they lapse.
   */
  async authenticate(authorization: string | undefined): Promise<MiniAppContext> {
    const invalid = () =>
      errors.unauthenticated(MINIAPP_ERROR_CODES.MINIAPP_SESSION_INVALID, 'Sign in again.');
    if (authorization === undefined) throw invalid();
    const match = /^Bearer ([0-9a-f-]{36})\.([A-Za-z0-9_-]+)$/u.exec(authorization.trim());
    if (match === null) throw invalid();
    const [, id, secret] = match as unknown as [string, string, string];
    if (!uuidV7Schema.safeParse(id).success || !SECRET_SHAPE.test(secret)) throw invalid();
    const session = await this.deps.sessions.findById(id);
    if (session === null) throw invalid();
    const supplied = Buffer.from(tokenHashOf(secret), 'hex');
    const stored = Buffer.from(session.tokenHash, 'hex');
    if (stored.length !== supplied.length || !timingSafeEqual(supplied, stored)) throw invalid();
    return this.liveSession(session);
  }

  async grantDownload(context: MiniAppContext, actor: ActorContext, serviceId: string) {
    if (context.outsideTelegram) throw downloadUnavailable();
    const { scope, botInstanceId, customer, sessionId } = context;
    const now = this.deps.clock.now();
    const expiresAt = new Date(now.getTime() + DOWNLOAD_TTL_MS);
    const ticket = randomBytes(32).toString('base64url');
    const pin = String(randomInt(100000, 1000000));
    const proof = downloadProof(
      ticket,
      pin,
      scope.tenantId,
      botInstanceId,
      customer.id,
      sessionId,
      serviceId,
      expiresAt,
    );
    await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw downloadUnavailable();
      await this.deps.sessions.issueDownload(
        scope,
        {
          sessionId,
          serviceId,
          ticketHash: tokenHashOf(ticket),
          proof,
          expiresAt,
        },
        now,
        tx,
      );
      await this.deps.audit.record(
        scope,
        actor,
        {
          action: 'miniapp.download.issue',
          entityType: 'Service',
          entityId: serviceId,
          before: null,
          after: { sessionId, expiresAt: expiresAt.toISOString() },
          result: 'SUCCESS',
        },
        tx,
      );
    });
    return { token: ticket, secret: pin };
  }

  async consumeDownload(ticket: string, pin: string, correlationId: CorrelationId) {
    const digest = tokenHashOf(ticket);
    const sessionId = await this.deps.sessions.findDownloadSession(digest);
    if (!sessionId) throw downloadUnavailable();
    const session = await this.deps.sessions.findById(sessionId);
    if (!session || session.outsideTelegram) throw downloadUnavailable();
    const { tenantId, botInstanceId, customerId } = session;
    const scope = { tenantId, botInstanceId };
    const grant = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw downloadUnavailable();
      const row = await this.deps.sessions.takeDownload(scope, sessionId, digest, tx);
      if (row)
        await this.deps.audit.record(
          scope,
          miniAppActor(`miniapp:${sessionId}`, correlationId),
          {
            action: 'miniapp.download.spend',
            entityType: 'Service',
            entityId: row.serviceId,
            before: { sessionId },
            after: null,
            result: 'SUCCESS',
          },
          tx,
        );
      return row;
    });
    // Commit the delete before checking the PIN or making live authorization calls.
    // A wrong guess, expiry, blocked user or failed delivery cannot revive the grant.
    if (!grant || grant.expiresAt.getTime() <= this.deps.clock.now().getTime())
      throw downloadUnavailable();
    const proof = downloadProof(
      ticket,
      pin,
      tenantId,
      botInstanceId,
      customerId,
      sessionId,
      grant.serviceId,
      grant.expiresAt,
    );
    if (!timingSafeEqual(Buffer.from(proof), Buffer.from(grant.proof))) throw downloadUnavailable();
    return { context: await this.liveSession(session), serviceId: grant.serviceId };
  }

  private async liveSession(session: MiniAppSessionRecord): Promise<MiniAppContext> {
    const invalid = () =>
      errors.unauthenticated(MINIAPP_ERROR_CODES.MINIAPP_SESSION_INVALID, 'Sign in again.');
    if (this.deps.clock.now().getTime() >= session.expiresAt.getTime()) throw invalid();

    let live: { bot: BotInstance; scope: TenantContext };
    try {
      live = await this.liveBot(
        session.botInstanceId,
        session.outsideTelegram ? SHOP_FEATURE : MINIAPP_FEATURE,
      );
    } catch (error) {
      if (error instanceof NexaError) throw invalid();
      throw error;
    }
    if (live.bot.tenantId !== session.tenantId) throw invalid();
    const customer = await this.deps.customerRecords.findById(live.scope, session.customerId);
    if (customer === null) throw invalid();
    return {
      scope: live.scope,
      botInstanceId: live.bot.id,
      sessionId: session.id,
      customer,
      telegramUserId: session.telegramUserId,
      outsideTelegram: session.outsideTelegram,
    };
  }

  /**
   * The gate this customer is held at, asked exactly as the bot's router asks it: BLOCKED
   * first (the turn never reaches `act`), then the `/start` captcha (R10 D5), then the
   * REQUIRED channels (skipped for an operator's per-customer exemption), then the CURRENT
   * published terms, then (NEXA v095 PR-4 A) the mandatory phone verification. A bound administrator is never held by the last three, and the binding
   * is asked only when something would hold them. `fresh` re-asks Telegram, as «عضو شدم»
   * does. The captcha is never ANSWERED here: the mini app says so and links to the bot.
   */
  async gateFor(
    context: MiniAppContext,
    correlationId: CorrelationId,
    options: { readonly fresh: boolean } = { fresh: false },
  ): Promise<MiniAppGateState> {
    const { scope, customer } = context;
    if (customer.status === 'BLOCKED') return { kind: 'BLOCKED' };
    let admin: boolean | null = null;
    const isAdmin = async (): Promise<boolean> => {
      admin ??=
        (await this.deps.telegramAdmins?.resolve(scope, context.telegramUserId, correlationId)) !=
        null;
      return admin;
    };
    if (
      this.deps.captcha !== undefined &&
      (await this.deps.captcha.holds(scope, customer.id)) &&
      !(await isAdmin())
    ) {
      return { kind: 'CAPTCHA' };
    }
    // Customer 360 (§11.4): an operator's channel exemption skips this check, as in the bot.
    if (this.deps.membership !== undefined && customer.channelMembershipExemptAt === null) {
      const missing = await this.deps.membership.missingRequired(scope, {
        botInstanceId: context.botInstanceId,
        telegramUserId: context.telegramUserId,
        fresh: options.fresh,
      });
      if (missing.length > 0 && !(await isAdmin())) return { kind: 'CHANNELS', channels: missing };
    }
    if (this.deps.terms !== undefined) {
      const required = await this.deps.terms.requirement(scope, customer.id);
      if (required !== null && !(await isAdmin())) {
        return {
          kind: 'TERMS',
          terms: { id: required.id, title: required.title, body: required.body },
        };
      }
    }
    /*
     * NEXA v095 PR-4 A: the phone gate, LAST, as in the bot — no verified number and no
     * exemption («معاف از تأیید شماره») while `phone_verification` is on. The contact is shared
     * with `WebApp.requestContact()` (it arrives in the bot's chat and is verified there) or in
     * the bot itself.
     */
    if (this.deps.phoneGate !== undefined && phoneGateHolds(customer)) {
      const enabled = await this.deps.phoneGate.enabled(scope);
      // NEXA v099: the allowed numbers matter only for a number stored as not accepted.
      const allowed =
        enabled && customer.phoneNotAcceptedAt !== null
          ? ((await this.deps.phoneGate.allowedNumbers?.(scope)) ?? 'ALL')
          : 'ALL';
      const phone = phoneGateOf(customer, enabled, allowed);
      if (phone !== 'OPEN' && !(await isAdmin())) {
        return { kind: phone === 'NOT_ACCEPTED' ? 'PHONE_NOT_ACCEPTED' : 'PHONE' };
      }
    }
    return null;
  }

  /**
   * NEXA v099 (owner): whether this customer's own number is stored as NOT accepted and still
   * counts as nothing (IRAN_ONLY on, no verification, no exemption) — what `/me` tells the mini
   * app, so a route's verified-phone refusal shows `bot.phone.not_accepted` instead of asking
   * for the contact again. The bot-wide switch does not matter here: a route's rule stands
   * on its own. Display only; the payment's own transaction decides the refusal.
   */
  async phoneNotAccepted(context: MiniAppContext): Promise<boolean> {
    const customer = context.customer;
    if (!phoneGateHolds(customer) || customer.phoneNotAcceptedAt === null) return false;
    const allowed = (await this.deps.phoneGate?.allowedNumbers?.(context.scope)) ?? 'ALL';
    return phoneGateOf(customer, true, allowed) === 'NOT_ACCEPTED';
  }

  /** `gateFor`, as the refusal every gated endpoint answers while the customer is held. */
  async assertUngated(context: MiniAppContext, correlationId: CorrelationId): Promise<void> {
    const gate = await this.gateFor(context, correlationId);
    if (gate !== null) {
      throw errors.permissionDenied(
        MINIAPP_ERROR_CODES.MINIAPP_GATE_REQUIRED,
        'A gate holds this customer; read /me.',
        { gate: gate.kind },
      );
    }
  }
}
