import {
  FX_POLICY_VERSION,
  FX_SOURCES,
  FX_SOURCE_ENABLED_SETTINGS,
  FX_QUOTE_SIDE,
  PAYMENT_GATEWAY_DESCRIPTORS,
  PAYMENT_GATEWAY_PROVIDERS,
  conversionPolicyFor,
  effectiveMinorPerUnit,
  fxQuoteId,
  fxQuoteStateFor,
  isSettingKey,
  normaliseRate,
  parseUnitRatio,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type FxBaseAsset,
  type FxFallbackSource,
  type FxQuote,
  type FxQuoteState,
  type FxSource,
  type GatewayConversionPolicy,
  type IdGenerator,
  type OperationalEventRecorder,
  type PaymentGatewayProvider,
  type PermissionKey,
  type SalesCurrencyCode,
  type SettingKey,
  type TenantContext,
  type UnitOfWork,
  takesFixedRate,
} from '@nexa/contracts';
import type { PaymentGatewayRepository } from '../../payments/application/gateway-ports.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { FeatureFlagResolver } from '../../../control/features/application/feature-flags.service.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import type { OperationalConditionReader } from '../../../platform/opslog/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import {
  applySanityBand,
  decideQuote,
  judgeCandidate,
  toCandidate,
  verdictCode,
  type FxCandidate,
  type JudgedCandidate,
} from '../domain/fx-quote.js';
import type {
  FxPair,
  FxQuoteAnswer,
  FxQuoteRepository,
  FxQuoteRow,
  FxSourceAdapter,
  FxSourceStateRow,
} from './ports.js';

/** The flag the whole layer sits behind. Off: nothing is fetched and nothing is quoted. */
export const CENTRAL_FX_FLAG = 'central_fx' as const;

/** Reading the FX section and pressing refresh are the finance keys the routes already use. */
export const FX_VIEW_PERMISSION = 'payments.gateways.view' satisfies PermissionKey;
export const FX_REFRESH_PERMISSION = 'payments.gateways.edit' satisfies PermissionKey;

/**
 * The operational codes of the central rate. Part of the schema once shipped (Phase 3C
 * rule: `operational_events` dedupes and recovers by code). Each is deduped per SUBJECT
 * and recovered explicitly, so an outage is one row with a counter, never a flood.
 */
/** A source did not answer usably. Per source; recovered by that source's next success. */
export const FX_SOURCE_UNAVAILABLE_CODE = 'fx.source_unavailable';
/** A source answered a figure that was refused (not positive, out of rails, outlier). Per source. */
export const FX_QUOTE_REJECTED_CODE = 'fx.quote_rejected';
/** The pair is priced by the fallback. Per pair; recovered when the primary prices it again. */
export const FX_FALLBACK_IN_USE_CODE = 'fx.fallback_in_use';
/** No usable quote: NEW central-rate invoices are refused. Per pair; recovered by the next stored quote. */
export const FX_QUOTE_UNAVAILABLE_CODE = 'fx.quote_unavailable';
/** A NEW invoice was priced by a quote past its TTL. Per pair; recovered by the next stored quote. */
export const FX_STALE_QUOTE_USED_CODE = 'fx.stale_quote_used';
export const FX_SINGLE_SOURCE_CODE = 'fx.single_source';

/** A source that answered "rate limited" is left alone for this long, on every replica. */
export const FX_RATE_LIMIT_COOLDOWN_MS = 60_000;
/**
 * How long a source that failed to answer usably (a 403, a block page, a timeout) is left
 * alone, by how many passes in a row it has failed: the Nth consecutive failure waits
 * step N, and the last step is the cap. Carried in `fx_source_states.retry_after`, so it is
 * the same on every replica and survives a restart. A rate-limit keeps its own cooldown
 * above, and a rejected figure (an outlier) is not a transport failure and never waits.
 */
export const FX_SOURCE_BACKOFF_MS: readonly number[] = [30_000, 60_000, 300_000, 600_000];
/**
 * The time one source read may take inside a refresh: the outbound client's whole timeout
 * (`FX_SOURCE_TIMEOUT_MS`, pinned equal by `fx-sources-r8.test.ts`).
 */
export const FX_REFRESH_PER_SOURCE_MS = 5_000;
/**
 * The lease one refresh holds: EVERY source, read one after another and each allowed its
 * whole timeout, plus slack for the settings reads and the store. Sized from the source list
 * (Round 8 added three sources to two), so a slow pass can never outlive its lease and have a
 * valid quote discarded because another replica took the row meanwhile.
 */
export const FX_REFRESH_LEASE_MS = FX_SOURCES.length * FX_REFRESH_PER_SOURCE_MS + 10_000;

export interface FxServiceDeps {
  readonly repository: FxQuoteRepository;
  readonly sources:
    | ReadonlyMap<FxSource, FxSourceAdapter>
    | ((tenantId: string) => ReadonlyMap<FxSource, FxSourceAdapter>);
  readonly settings: SettingsResolver;
  readonly features: FeatureFlagResolver;
  /** The ONE read: a route's stored fixed rate, for the status block beside the central figure. */
  readonly gateways: Pick<PaymentGatewayRepository, 'find'>;
  readonly conditions: Pick<OperationalConditionReader, 'openConditions'>;
  readonly guard: PermissionGuard;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly scopeActivity: ScopeActivityReader;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly clock: Clock;
  /** Mints the lease token a refresh claims with. */
  readonly ids: Pick<IdGenerator, 'uuid'>;
  readonly logger: {
    info: (context: Record<string, unknown>, message: string) => void;
    warn: (context: Record<string, unknown>, message: string) => void;
  };
}

/** What one refresh did. `NOT_DUE` and `BUSY` mean nothing was dialled. */
export type FxRefreshOutcome =
  'REFRESHED' | 'REFRESHED_BY_FALLBACK' | 'FAILED' | 'DISABLED' | 'BUSY' | 'NOT_DUE';

/**
 * What a refresh pass did, and WHY when a source did not price the pair: the first
 * failure or rejection (`<source>:<code>`, the same code the row's `last_error_code`
 * keeps), so a `FAILED` is a diagnosis somebody can make from the outcome alone — a
 * `FAILED` with no reason was ten green-locally cases red in CI with nothing in the log
 * to name the refused loopback fakes. Null when the primary answered.
 */
export interface FxRefreshResult {
  readonly outcome: FxRefreshOutcome;
  readonly reason: string | null;
}

/** The settings the service reads, resolved once per call inside the caller's transaction. */
/** What reading a stored quote needs. Cheap: `quoteFor` runs inside a payment transaction. */
interface FxQuoteSettings {
  readonly enabled: boolean;
  readonly freshTtlSeconds: number;
  readonly maxStaleSeconds: number;
  readonly quoteCurrency: SalesCurrencyCode;
}

/** Everything a refresh or the status page needs: the quote settings plus the source policy. */
export interface FxSettings extends FxQuoteSettings {
  readonly primary: FxSource;
  readonly fallback: FxFallbackSource;
  /** Per-source switch (Round 6). A source that is `false` is never called. */
  readonly sourceEnabled: Readonly<Record<FxSource, boolean>>;
  /** `fx.min_agreeing_sources`. */
  readonly minAgreeingSources: number;
  /** `fx.accept_single_source`. */
  readonly acceptSingleSource: boolean;
  /** `fx.sanity_band_bps` (Round 8): the distance from the others' median that excludes a source. */
  readonly sanityBandBps: number;
}

/**
 * One route priced by this base asset, as the FX section shows it: the policy its mode
 * setting selects right now, its unit ratio, its fixed rate, and the sales-currency
 * figure per provider unit the CENTRAL rate would produce. Decided generically from the
 * descriptors — the service names no provider.
 */
export interface FxRouteStatus {
  readonly provider: PaymentGatewayProvider;
  readonly mode: GatewayConversionPolicy;
  readonly unitRatioText: string;
  readonly fixedRateMinor: bigint | null;
  /** Informational; an attempt decides its own figure in its own transaction. */
  readonly centralRatePerUnit: { readonly numerator: bigint; readonly denominator: bigint } | null;
}

/** The FX section's facts, as the service hands them to the controller. */
export interface FxSourceHealth extends FxSourceStateRow {
  readonly enabled: boolean;
}

export interface FxStatus {
  readonly settings: FxSettings;
  readonly pair: FxPair;
  readonly state: FxQuoteState;
  readonly quote: FxQuote | null;
  readonly row: FxQuoteRow | null;
  /** EVERY known source, in `FX_SOURCES` order, with its switch; one never dialled has empty health. */
  readonly sources: readonly FxSourceHealth[];
  readonly routes: readonly FxRouteStatus[];
  readonly policyVersion: number;
}

/**
 * The central exchange rate (package FX, `docs/fx-audit.md` §3).
 *
 * Three responsibilities and one rule for each:
 *
 * - **Quoting** (`quoteFor`) reads the stored last-known-good inside the CALLER's
 *   transaction and decides its state from its age against the tenant's TTL and stale
 *   limit. It never dials anything: a payment attempt runs inside a transaction, and no
 *   network call belongs there.
 * - **Refreshing** (`refreshIfDue`, `refresh`) dials the primary and then the fallback,
 *   OUTSIDE any transaction, under a lease taken by one conditional write so two worker
 *   replicas do not both dial. A figure is stored only when it is positive, inside the
 *   pair's rails, and not an outlier against a trusted last-known-good — unless two
 *   sources agree the market moved. A stored quote only ever replaces an OLDER one.
 * - **Telling the operator** through deduped operational conditions with explicit
 *   recoveries, so a two-hour outage is one row with a counter, and "fallback in use"
 *   closes the moment the primary prices the pair again.
 *
 * The side is fixed by the domain (`FX_QUOTE_SIDE`): every source reads its best bid.
 */
export class FxService {
  constructor(private readonly deps: FxServiceDeps) {}

  /**
   * The quote for a pair as of `now`, from the stored row, inside the caller's
   * transaction. `UNAVAILABLE` names why: the feature is off, nothing was ever fetched,
   * or the last quote is past the stale limit. The caller decides what that means for
   * it — the payment core refuses a NEW invoice and touches no existing one.
   */
  async quoteFor(
    scope: TenantContext,
    baseAsset: FxBaseAsset,
    now: Date,
    tx?: unknown,
  ): Promise<FxQuoteAnswer> {
    const settings = await this.quoteSettingsFor(scope, tx);
    const pair: FxPair = { baseAsset, quoteCurrency: settings.quoteCurrency };
    const row = await this.deps.repository.find(scope, pair, tx);
    return this.answerFrom(settings, pair, row, now);
  }

  /**
   * Records that a NEW invoice was priced by a quote past its TTL, inside the pricing
   * transaction so the record and the invoice commit together. One row per pair.
   */
  async recordStaleUse(scope: TenantContext, quote: FxQuote, tx: unknown): Promise<void> {
    await this.deps.opsLog.record(
      scope,
      {
        code: FX_STALE_QUOTE_USED_CODE,
        severity: 'WARN',
        message:
          'A new invoice was priced by the last-known-good exchange rate because no source has ' +
          'answered since it went stale. The rate is inside the stale limit; new invoices are ' +
          'refused once it is not.',
        dedupeKey: `${FX_STALE_QUOTE_USED_CODE}:${pairKey(quote)}`,
        context: {
          pair: pairKey(quote),
          source: quote.source,
          quoteId: quote.quoteId,
          ageSeconds: quote.ageSeconds,
        },
      },
      tx,
    );
  }

  /** The FX section's facts. Charges `payments.gateways.view`. */
  async status(
    scope: TenantContext,
    actor: ActorContext,
    baseAsset: FxBaseAsset,
  ): Promise<FxStatus> {
    await this.deps.guard.check(scope, actor, FX_VIEW_PERMISSION);
    return this.statusUnchecked(scope, baseAsset);
  }

  /**
   * The worker's pass: refresh the pair when its quote is older than the TTL. Nothing is
   * dialled while the feature is off, and nothing is dialled while another replica holds
   * the lease or the quote is still fresh.
   */
  async refreshIfDue(scope: TenantContext, baseAsset: FxBaseAsset): Promise<FxRefreshResult> {
    const now = this.deps.clock.now();
    const settings = await this.settingsFor(scope);
    if (!settings.enabled) return { outcome: 'DISABLED', reason: null };
    const pair: FxPair = { baseAsset, quoteCurrency: settings.quoteCurrency };
    const claimToken = this.deps.ids.uuid();
    const claimed = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return false;
      return this.deps.repository.claimRefresh(
        scope,
        pair,
        {
          now,
          leaseUntil: new Date(now.getTime() + FX_REFRESH_LEASE_MS),
          dueBefore: new Date(now.getTime() - settings.freshTtlSeconds * 1_000),
          claimToken,
        },
        tx,
      );
    });
    if (!claimed) return { outcome: 'NOT_DUE', reason: null };
    return this.performRefresh(scope, settings, pair, claimToken, false);
  }

  /**
   * An operator's manual refresh (the FX section's button). Charges
   * `payments.gateways.edit`, audits who pressed it, and refreshes NOW whatever the
   * quote's age — but never past another replica's lease, and never while the feature is
   * off: a refresh that stored a quote nothing may use would be a figure on the screen
   * that no invoice can be priced by.
   */
  async refresh(
    scope: TenantContext,
    actor: ActorContext,
    baseAsset: FxBaseAsset,
  ): Promise<FxRefreshResult & { readonly status: FxStatus }> {
    await this.deps.guard.check(scope, actor, FX_REFRESH_PERMISSION);
    const now = this.deps.clock.now();
    const settings = await this.settingsFor(scope);
    const pair: FxPair = { baseAsset, quoteCurrency: settings.quoteCurrency };
    let result: FxRefreshResult;
    if (!settings.enabled) {
      result = { outcome: 'DISABLED', reason: null };
    } else {
      const claimToken = this.deps.ids.uuid();
      const claimed = await this.deps.uow.run(scope, async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return false;
        return this.deps.repository.claimRefresh(
          scope,
          pair,
          {
            now,
            leaseUntil: new Date(now.getTime() + FX_REFRESH_LEASE_MS),
            dueBefore: null,
            claimToken,
          },
          tx,
        );
      });
      result = claimed
        ? await this.performRefresh(scope, settings, pair, claimToken, true)
        : { outcome: 'BUSY', reason: null };
    }
    await this.deps.audit.record(scope, actor, {
      action: 'fx.refresh',
      entityType: 'FxQuote',
      entityId: pairKey(pair),
      before: null,
      after: { pair: pairKey(pair), outcome: result.outcome, reason: result.reason },
      result: 'SUCCESS',
    });
    return { ...result, status: await this.statusUnchecked(scope, baseAsset) };
  }

  // ---------------------------------------------------------------------------------------

  private async statusUnchecked(scope: TenantContext, baseAsset: FxBaseAsset): Promise<FxStatus> {
    const now = this.deps.clock.now();
    const settings = await this.settingsFor(scope);
    const pair: FxPair = { baseAsset, quoteCurrency: settings.quoteCurrency };
    const [row, sources] = await Promise.all([
      this.deps.repository.find(scope, pair),
      this.deps.repository.sourceStates(scope),
    ]);
    const answer = this.answerFrom(settings, pair, row, now);
    const usable = answer.kind === 'QUOTE' ? answer.quote : null;
    const routes: FxRouteStatus[] = [];
    for (const provider of PAYMENT_GATEWAY_PROVIDERS) {
      const spec = PAYMENT_GATEWAY_DESCRIPTORS[provider].conversion;
      if (spec.fxBaseAsset !== baseAsset || spec.unitRatioSetting === null) continue;
      const mode =
        spec.modeSetting === null
          ? null
          : await this.deps.settings.valueOf<unknown>(scope, settingKeyOf(spec.modeSetting));
      const unitRatioText = await this.deps.settings.valueOf<string>(
        scope,
        settingKeyOf(spec.unitRatioSetting),
      );
      const unitRatio = parseUnitRatio(unitRatioText);
      const gateway = await this.deps.gateways.find(scope, provider);
      routes.push({
        provider,
        mode: conversionPolicyFor(spec, mode),
        unitRatioText,
        // Spec §8: a retired fixed rate still on the row is not a figure anything prices by,
        // so it is not reported as one.
        fixedRateMinor: takesFixedRate(spec) ? (gateway?.providerUnitRateMinor ?? null) : null,
        centralRatePerUnit:
          usable === null || unitRatio === null
            ? null
            : effectiveMinorPerUnit(usable.rate, unitRatio),
      });
    }
    return {
      settings,
      pair,
      state: usable?.state ?? 'UNAVAILABLE',
      quote: answer.kind === 'QUOTE' ? answer.quote : answer.stale,
      row,
      sources: FX_SOURCES.map((source) => ({
        enabled: settings.sourceEnabled[source],
        ...(sources.find((entry) => entry.source === source) ?? {
          source,
          lastSuccessAt: null,
          lastFailureAt: null,
          lastFailureCode: null,
          retryAfter: null,
          consecutiveFailures: 0,
        }),
      })),
      routes,
      policyVersion: FX_POLICY_VERSION,
    };
  }

  /** The lease is held. Dial, judge, store or release, and tell the operator. */
  private async performRefresh(
    scope: TenantContext,
    settings: FxSettings,
    pair: FxPair,
    claimToken: string,
    /** An operator pressed refresh: a failure backoff is not honoured (a rate-limit cooldown still is). */
    ignoreFailureBackoff: boolean,
  ): Promise<FxRefreshResult> {
    // Preference order, ENABLED sources only: a switched-off source is never in the list,
    // so nothing below can dial it. Every enabled source is read; the order only decides
    // whose figure is stored when several agree.
    const preferred: FxSource[] = [settings.primary];
    if (settings.fallback !== 'NONE') preferred.push(settings.fallback);
    for (const source of FX_SOURCES) preferred.push(source);
    const order = [...new Set(preferred)].filter((source) => settings.sourceEnabled[source]);
    const startedAt = this.deps.clock.now();
    const [row, states] = await Promise.all([
      this.deps.repository.find(scope, pair),
      this.deps.repository.sourceStates(scope),
    ]);
    const lastKnownGood =
      row?.quote === null || row === null
        ? null
        : {
            rate: row.quote.rate,
            trusted:
              fxQuoteStateFor(
                ageSeconds(row.quote.fetchedAt, startedAt),
                settings.freshTtlSeconds,
                settings.maxStaleSeconds,
              ) !== 'UNAVAILABLE',
          };

    const judged: JudgedCandidate[] = [];
    const failures: {
      source: FxSource;
      code: string;
      retryAfter: Date | null;
      streak: number;
    }[] = [];
    const successes: FxSource[] = [];
    const rejected: { source: FxSource; code: string; deviationBps: bigint | null }[] = [];
    // Sources left alone this pass because their cooldown or backoff has not elapsed.
    const coolingDown: { source: FxSource; code: string }[] = [];

    const adapters =
      typeof this.deps.sources === 'function'
        ? this.deps.sources(scope.tenantId)
        : this.deps.sources;
    for (const source of order) {
      const state = states.find((entry) => entry.source === source);
      const now = this.deps.clock.now();
      if (state?.retryAfter !== null && state?.retryAfter !== undefined && state.retryAfter > now) {
        // Still inside a cooldown (a rate-limit answer's, or the backoff after repeated
        // failures). Not a new failure, and the next source is tried meanwhile.
        const rateLimited = state.lastFailureCode?.endsWith('.rate_limited') === true;
        if (!ignoreFailureBackoff || rateLimited) {
          coolingDown.push({ source, code: state.lastFailureCode ?? 'nexa.no_source' });
          continue;
        }
      }
      const adapter = adapters.get(source);
      if (adapter === undefined) {
        failures.push({ source, code: 'nexa.no_adapter', retryAfter: null, streak: 0 });
        continue;
      }
      const outcome = await adapter.read(pair.baseAsset);
      const answeredAt = this.deps.clock.now();
      if (outcome.kind === 'RATE_LIMITED') {
        failures.push({
          source,
          code: outcome.code,
          retryAfter: new Date(answeredAt.getTime() + FX_RATE_LIMIT_COOLDOWN_MS),
          streak: (state?.consecutiveFailures ?? 0) + 1,
        });
        continue;
      }
      if (outcome.kind === 'UNAVAILABLE') {
        const consecutive = (state?.consecutiveFailures ?? 0) + 1;
        const step = FX_SOURCE_BACKOFF_MS[Math.min(consecutive, FX_SOURCE_BACKOFF_MS.length) - 1];
        failures.push({
          source,
          code: outcome.code,
          retryAfter: step === undefined ? null : new Date(answeredAt.getTime() + step),
          streak: consecutive,
        });
        continue;
      }
      const candidate = toCandidate(outcome.reading, pair.quoteCurrency);
      const verdict = judgeCandidate(candidate, pair.baseAsset, pair.quoteCurrency, lastKnownGood);
      judged.push({ candidate, verdict });
      if (verdict.kind !== 'ACCEPT') {
        rejected.push({
          source,
          code: verdictCode(verdict),
          deviationBps: verdict.kind === 'OUTLIER' ? verdict.deviationBps : null,
        });
      }
    }

    /*
     * The sanity band (Round 8). A source too far from the median of the others sits this
     * pass out: it is recorded as a rejection (`outside_band`, one deduped condition per
     * source — the log says it once however many passes it repeats) and takes no part in
     * the agreement below. It did answer, so it is not a transport failure and starts no
     * backoff.
     */
    const band = applySanityBand(judged, BigInt(settings.sanityBandBps));
    for (const out of band.excluded) {
      rejected.push({ source: out.source, code: 'outside_band', deviationBps: out.deviationBps });
    }
    const decision = decideQuote(band.kept, {
      minAgreeing: settings.minAgreeingSources,
      acceptSingle: settings.acceptSingleSource,
    });
    const chosen = decision.kind === 'STORE' ? decision.chosen : null;
    const agreeing = decision.kind === 'STORE' ? decision.agreeing : [];
    const notStored = decision.kind === 'NONE' ? decision.reason : null;
    const fetchedAt = this.deps.clock.now();
    /*
     * Who was right. Every source that agreed with the stored figure succeeded — including
     * one that was an outlier against the old rate but corroborated the move. A healthy
     * source that could not be used because it stood alone (`too_few_sources`) also
     * succeeded: it answered correctly, there was just nobody to check it against. A
     * healthy source OUTSIDE the agreement did not fail to answer, but its figure was not
     * used, and an operator must see that as a rejection, not as health.
     */
    for (const entry of band.kept) {
      const source = entry.candidate.source;
      if (agreeing.includes(source)) {
        if (!successes.includes(source)) successes.push(source);
      } else if (entry.verdict.kind === 'ACCEPT') {
        if (notStored === 'too_few_sources') successes.push(source);
        else rejected.push({ source, code: 'disagrees', deviationBps: null });
      }
    }
    const stillRejected = rejected.filter((entry) => !successes.includes(entry.source));

    // Why a source did not price the pair, whatever the pass then concluded.
    const reason =
      failures.length + rejected.length > 0
        ? refreshErrorCode(failures, rejected)
        : coolingDown.length > 0
          ? refreshErrorCode(coolingDown, [])
          : notStored === null
            ? null
            : `fx.${notStored}`;

    return this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
        return { outcome: 'FAILED', reason: 'nexa.scope_inactive' };
      }
      for (const failure of failures) {
        await this.deps.repository.recordSourceFailure(
          scope,
          failure.source,
          {
            now: fetchedAt,
            code: failure.code,
            retryAfter: failure.retryAfter,
            consecutiveFailures: failure.streak,
          },
          tx,
        );
        await this.deps.opsLog.record(
          scope,
          {
            code: FX_SOURCE_UNAVAILABLE_CODE,
            severity: 'WARN',
            message:
              'An exchange-rate source did not answer usably. The other source, or the ' +
              'last-known-good quote inside its stale limit, prices new invoices meanwhile.',
            dedupeKey: `${FX_SOURCE_UNAVAILABLE_CODE}:${failure.source}`,
            context: { source: failure.source, reason: failure.code, pair: pairKey(pair) },
          },
          tx,
        );
      }
      for (const entry of stillRejected) {
        await this.deps.repository.recordSourceFailure(
          scope,
          entry.source,
          {
            now: fetchedAt,
            code: entry.code,
            retryAfter: null,
            // The source answered: a rejected figure ends the transport streak.
            consecutiveFailures: 0,
          },
          tx,
        );
        await this.deps.opsLog.record(
          scope,
          {
            code: FX_QUOTE_REJECTED_CODE,
            severity: 'WARN',
            message:
              'An exchange-rate source answered a figure this installation refused: not ' +
              'positive, outside the pair’s sanity rails, too far from the median of the other ' +
              'sources (the sanity band), or too far from the last-known-good ' +
              'without the other source agreeing.',
            dedupeKey: `${FX_QUOTE_REJECTED_CODE}:${entry.source}`,
            context: {
              source: entry.source,
              reason: entry.code,
              deviationBps: entry.deviationBps?.toString() ?? null,
              pair: pairKey(pair),
            },
          },
          tx,
        );
      }
      for (const source of successes) {
        await this.deps.repository.recordSourceSuccess(scope, source, fetchedAt, tx);
      }
      const open = new Set(
        await this.deps.conditions.openConditions(
          scope,
          [
            ...successes.map((source) => `${FX_SOURCE_UNAVAILABLE_CODE}:${source}`),
            ...successes.map((source) => `${FX_QUOTE_REJECTED_CODE}:${source}`),
            `${FX_FALLBACK_IN_USE_CODE}:${pairKey(pair)}`,
            `${FX_QUOTE_UNAVAILABLE_CODE}:${pairKey(pair)}`,
            `${FX_STALE_QUOTE_USED_CODE}:${pairKey(pair)}`,
            `${FX_SINGLE_SOURCE_CODE}:${pairKey(pair)}`,
          ],
          tx,
        ),
      );
      for (const source of successes) {
        await this.recoverIfOpen(scope, open, FX_SOURCE_UNAVAILABLE_CODE, source, tx);
        await this.recoverIfOpen(scope, open, FX_QUOTE_REJECTED_CODE, source, tx);
      }

      // ONE alert while exactly one source is healthy, stored or not; closed once two are
      // again. The key is the pair, so every pass of the same outage lands on one condition.
      if (decision.healthy.length === 1) {
        await this.deps.opsLog.record(
          scope,
          {
            code: FX_SINGLE_SOURCE_CODE,
            severity: 'WARN',
            message:
              'Only one exchange-rate source is healthy. ' +
              (chosen === null
                ? 'Its rate was not stored (fx.accept_single_source is off or the figure is an ' +
                  'outlier); the last stored rate keeps pricing inside its stale window.'
                : 'Its rate was stored because fx.accept_single_source is on.'),
            dedupeKey: `${FX_SINGLE_SOURCE_CODE}:${pairKey(pair)}`,
            context: { pair: pairKey(pair), source: decision.healthy[0], stored: chosen !== null },
          },
          tx,
        );
      } else if (decision.healthy.length >= 2) {
        await this.recoverIfOpen(scope, open, FX_SINGLE_SOURCE_CODE, pairKey(pair), tx);
      }

      if (chosen === null) {
        await this.deps.repository.releaseRefresh(
          scope,
          pair,
          { now: fetchedAt, errorCode: reason ?? 'nexa.no_source', claimToken },
          tx,
        );
        const usable =
          row?.quote !== null &&
          row !== null &&
          fxQuoteStateFor(
            ageSeconds(row.quote.fetchedAt, fetchedAt),
            settings.freshTtlSeconds,
            settings.maxStaleSeconds,
          ) !== 'UNAVAILABLE';
        if (!usable) {
          await this.deps.opsLog.record(
            scope,
            {
              code: FX_QUOTE_UNAVAILABLE_CODE,
              severity: 'ERROR',
              message:
                'No usable exchange rate: every source failed and the last-known-good quote is ' +
                'past the stale limit (or was never fetched). New invoices through a ' +
                'central-rate route are refused until a source answers.',
              dedupeKey: `${FX_QUOTE_UNAVAILABLE_CODE}:${pairKey(pair)}`,
              context: { pair: pairKey(pair), reason: reason ?? 'nexa.no_source' },
            },
            tx,
          );
        }
        // A pass that only skipped sources in their backoff dialled nothing new to report.
        if (failures.length + rejected.length > 0) {
          this.deps.logger.warn(
            { pair: pairKey(pair), failures, rejected: rejected.map((r) => r.code) },
            'fx refresh stored no quote',
          );
        }
        return { outcome: 'FAILED', reason: reason ?? 'nexa.no_source' };
      }

      const stored = await this.storeChosen(scope, pair, chosen, fetchedAt, claimToken, tx);
      if (!stored) {
        /*
         * A newer quote is already stored (another replica's refresh landed first, or this
         * replica's clock is behind). Not a failure, and not this pass's quote — but the
         * lease is this pass's to give back: left held, no replica could refresh until it
         * lapsed, which the integration case for a behind-clock replica found.
         */
        await this.deps.repository.releaseRefresh(
          scope,
          pair,
          { now: fetchedAt, errorCode: null, claimToken },
          tx,
        );
        return { outcome: 'REFRESHED', reason };
      }
      await this.recoverIfOpen(scope, open, FX_QUOTE_UNAVAILABLE_CODE, pairKey(pair), tx);
      await this.recoverIfOpen(scope, open, FX_STALE_QUOTE_USED_CODE, pairKey(pair), tx);
      // The first ENABLED source in preference order is "the primary" for this alert: an
      // operator who switched the configured primary off has not asked to be warned forever.
      if (chosen.source === order[0]) {
        await this.recoverIfOpen(scope, open, FX_FALLBACK_IN_USE_CODE, pairKey(pair), tx);
        this.deps.logger.info({ pair: pairKey(pair), source: chosen.source }, 'fx quote refreshed');
        return { outcome: 'REFRESHED', reason };
      }
      await this.deps.opsLog.record(
        scope,
        {
          code: FX_FALLBACK_IN_USE_CODE,
          severity: 'WARN',
          message:
            'The primary exchange-rate source did not price the pair; the fallback did. New ' +
            'invoices are priced by the fallback until the primary answers again.',
          dedupeKey: `${FX_FALLBACK_IN_USE_CODE}:${pairKey(pair)}`,
          context: { pair: pairKey(pair), primary: settings.primary, fallback: chosen.source },
        },
        tx,
      );
      this.deps.logger.info(
        { pair: pairKey(pair), source: chosen.source },
        'fx quote refreshed by the fallback',
      );
      return { outcome: 'REFRESHED_BY_FALLBACK', reason };
    });
  }

  private async storeChosen(
    scope: TenantContext,
    pair: FxPair,
    chosen: FxCandidate,
    fetchedAt: Date,
    claimToken: string,
    tx: unknown,
  ): Promise<boolean> {
    const rate = normaliseRate(chosen.rate);
    return this.deps.repository.storeQuote(
      scope,
      pair,
      {
        rate,
        source: chosen.source,
        sourceAt: chosen.sourceAt,
        fetchedAt,
        quoteId: fxQuoteId({
          source: chosen.source,
          baseAsset: pair.baseAsset,
          quoteCurrency: pair.quoteCurrency,
          rate,
          sourceAt: chosen.sourceAt,
          fetchedAt,
          policyVersion: FX_POLICY_VERSION,
        }),
        policyVersion: FX_POLICY_VERSION,
      },
      fetchedAt,
      claimToken,
      tx,
    );
  }

  private async recoverIfOpen(
    scope: TenantContext,
    open: ReadonlySet<string>,
    code: string,
    subject: string,
    tx: unknown,
  ): Promise<void> {
    const dedupeKey = `${code}:${subject}`;
    if (!open.has(dedupeKey)) return;
    await this.deps.opsLog.record(
      scope,
      {
        code: `${code}.recovered`,
        severity: 'INFO',
        message: 'The exchange-rate condition cleared.',
        recoversCode: code,
        recoversDedupeKey: dedupeKey,
        context: { subject },
      },
      tx,
    );
  }

  private answerFrom(
    settings: FxQuoteSettings,
    pair: FxPair,
    row: FxQuoteRow | null,
    now: Date,
  ): FxQuoteAnswer {
    if (row === null || row.quote === null) {
      return {
        kind: 'UNAVAILABLE',
        reason: settings.enabled ? 'NEVER_FETCHED' : 'DISABLED',
        stale: null,
      };
    }
    const age = ageSeconds(row.quote.fetchedAt, now);
    const state = settings.enabled
      ? fxQuoteStateFor(age, settings.freshTtlSeconds, settings.maxStaleSeconds)
      : 'UNAVAILABLE';
    const quote: FxQuote = {
      baseAsset: pair.baseAsset,
      quoteCurrency: pair.quoteCurrency,
      side: FX_QUOTE_SIDE,
      rate: row.quote.rate,
      source: row.quote.source,
      sourceAt: row.quote.sourceAt,
      fetchedAt: row.quote.fetchedAt,
      ageSeconds: Math.floor(age),
      state,
      quoteId: row.quote.quoteId,
      policyVersion: row.quote.policyVersion,
    };
    if (state === 'UNAVAILABLE') {
      return {
        kind: 'UNAVAILABLE',
        reason: settings.enabled ? 'TOO_STALE' : 'DISABLED',
        stale: quote,
      };
    }
    return { kind: 'QUOTE', quote };
  }

  private async quoteSettingsFor(scope: TenantContext, tx?: unknown): Promise<FxQuoteSettings> {
    const [enabled, freshTtlSeconds, maxStaleSeconds, quoteCurrency] = await Promise.all([
      this.deps.features.isEnabled(scope, CENTRAL_FX_FLAG, tx),
      this.deps.settings.valueOf<number>(scope, 'fx.fresh_ttl_seconds', tx),
      this.deps.settings.valueOf<number>(scope, 'fx.max_stale_seconds', tx),
      this.deps.settings.valueOf<SalesCurrencyCode>(scope, 'sales.currency', tx),
    ]);
    return { enabled, freshTtlSeconds, maxStaleSeconds, quoteCurrency };
  }

  private async settingsFor(scope: TenantContext, tx?: unknown): Promise<FxSettings> {
    const [
      quote,
      primary,
      fallback,
      minAgreeingSources,
      acceptSingleSource,
      sanityBandBps,
      ...switches
    ] = await Promise.all([
      this.quoteSettingsFor(scope, tx),
      this.deps.settings.valueOf<FxSource>(scope, 'fx.primary_source', tx),
      this.deps.settings.valueOf<FxFallbackSource>(scope, 'fx.fallback_source', tx),
      this.deps.settings.valueOf<number>(scope, 'fx.min_agreeing_sources', tx),
      this.deps.settings.valueOf<boolean>(scope, 'fx.accept_single_source', tx),
      this.deps.settings.valueOf<number>(scope, 'fx.sanity_band_bps', tx),
      ...FX_SOURCES.map((source) =>
        this.deps.settings.valueOf<boolean>(scope, FX_SOURCE_ENABLED_SETTINGS[source], tx),
      ),
    ]);
    const sourceEnabled = Object.fromEntries(
      FX_SOURCES.map((source, index) => [source, switches[index] === true]),
    ) as Record<FxSource, boolean>;
    return {
      ...quote,
      primary,
      fallback,
      minAgreeingSources,
      acceptSingleSource,
      sanityBandBps,
      sourceEnabled,
    };
  }
}

function ageSeconds(fetchedAt: Date, now: Date): number {
  // Policy checks use the full elapsed time. The public quote still shows whole seconds.
  return Math.max(0, (now.getTime() - fetchedAt.getTime()) / 1_000);
}

export function pairKey(pair: FxPair): string {
  return `${pair.baseAsset}-${pair.quoteCurrency}`;
}

/** A descriptor names its settings as strings; the registry says whether they exist. */
function settingKeyOf(name: string): SettingKey {
  if (!isSettingKey(name))
    throw new Error(`A gateway descriptor names an unknown setting: ${name}`);
  return name;
}

function refreshErrorCode(
  failures: readonly { source: FxSource; code: string }[],
  rejected: readonly { source: FxSource; code: string }[],
): string {
  const first = failures[0] ?? rejected[0];
  if (first === undefined) return 'nexa.no_source';
  return `${first.source.toLowerCase()}:${first.code}`.slice(0, 64);
}
