import {
  RICKPANEL_CHAIN_BREAKS,
  RICKPANEL_CREATED_AT_FORMATS,
  RICKPANEL_GAP_FREE_FAILURES,
  type RickpanelChainBreak,
  type RickpanelCreatedAtFormat,
  type RickpanelGapFreeFailure,
} from '@nexa/contracts';
import type {
  ProviderFailureKind,
  ProviderHttpClient,
  ProviderHttpResult,
  ProviderTarget,
  ProviderUsage,
} from '@nexa/contracts';
import { RICKPANEL_USAGE, readRecordUsage } from './provider-numbers.js';
import {
  TOKEN_PATH,
  USER_PATH,
  exchangeRickpanelToken,
  outcomeFromStatus,
  outcomeFromTransport,
  parseJson,
  subscriptionFrom,
  type RickpanelTokenForm,
} from './rickpanel-protocol.js';
import {
  canonicalLegacyUsername,
  type PanelInventoryIndex,
} from '../../legacy-import/application/legacy-service-matching.js';

/**
 * Migration P5 — a READ-ONLY RickPanel inventory (`docs/rickpanel-inventory.md`).
 *
 * What migration discovery needs from a live panel: every account on it (full
 * pagination), one account by exact lowercase username, and each account's usage,
 * expiry and state. Nothing else by default — in particular never a subscription link, a
 * token or a generated proxy credential: those are secrets discovery has no use for, so
 * the accounts never carry them. The one exception is opt-in and separate: the legacy
 * importer (P7) asks for `subscriptionLinks`, and gets each account's link derived by the
 * shared `subscriptionFrom` from the SAME list row, in a map beside the accounts — no
 * extra request, and nothing an inventory report or evidence serialises.
 *
 * ## Mutation is impossible by construction
 *
 * The inventory never holds a `ProviderHttpClient` (which can `PUT`, `DELETE` and `POST`
 * anywhere) and never imports `RickpanelAdapter` (whose methods create, modify, rotate
 * and delete). It holds a `RickpanelReadOnlyHttp`: an object with exactly three methods,
 * each of which sends ONE fixed request shape — the token exchange (a `POST` the panel's
 * contract makes a read, to one constant path), `GET` the user list, and `GET` one user.
 * There is no method, path or body a caller can supply that turns any of them into a
 * write. `tests/unit/rickpanel-inventory.test.ts` asserts this on the type, on the
 * source, and on every request the fake panel receives.
 *
 * ## The list route is NOT evidenced for RickPanel (OQ-P5-01)
 *
 * The owner's `rickpanel-openapi.json` is not in this repository, and nothing that is
 * (`docs/rickpanel-adapter-audit.md`, the adapter, the fake) names a list endpoint. The
 * shape implemented is Marzban v0.8.4's documented `GET /api/users?offset=&limit=`
 * answering `{"users": [...], "total": N}` — RickPanel is Marzban-derived and every
 * other route the audit compared matches Marzban v0.8.4's names. It is an inference,
 * recorded as open, and the parser fails CLOSED on any other shape: a body that is not
 * that object is `MALFORMED_RESPONSE`, never an empty inventory. Item C1's runbook
 * (`docs/rickpanel-inventory-acceptance.md`) is what settles it against a real panel.
 */

export const USERS_LIST_PATH = 'api/users';

/**
 * Ask for the list oldest first. A real RickPanel (2026-10-16, ~N accounts, read through a
 * read-only gate) answers `api/users` WITHOUT a sort in an order that is not creation order
 * (neither ascending nor descending), so every per-name walk failed `CREATED_AT_OUT_OF_ORDER`
 * and decided nothing; with `sort=created_at` it answers strictly oldest first (Marzban's
 * `sort` query: a column name, `-` prefix for descending). The proof does not trust the
 * parameter: the walk still verifies the order on the rows themselves
 * (`docs/rickpanel-inventory.md` §Per-name resolution), so a panel that ignores it fails
 * closed exactly as before. A complete double walk is order-independent and unaffected.
 */
export const USERS_LIST_ORDER = 'sort=created_at';

/** The page size requested. Small enough to stay under the client's response cap. */
export const INVENTORY_DEFAULT_PAGE_SIZE = 50;
/**
 * The largest page a walk asks for. 2000 (was 200): a real RickPanel of ~N accounts is
 * then read in 7 list requests a walk instead of 124, the load the owner asked for
 * (2026-10-16), and its pages answer ~1.5 KB a row, ~3 MB a page — under
 * PANEL_HTTP_MAX_RESPONSE_BYTES only when that is raised with it (a page past the cap fails
 * the read, closed). The walk's proof does not depend on the size: the 10-row overlap, the
 * chaining and the learned cap are unchanged.
 */
export const INVENTORY_MAX_PAGE_SIZE = 2000;
/**
 * The page size a walk actually asks for: the requested one clamped to
 * `[1, INVENTORY_MAX_PAGE_SIZE]`, or the library default when none is requested. Exported
 * so a caller can REPORT the size it walked with, from the same rule the walk applies.
 */
export function effectiveInventoryPageSize(requested?: number): number {
  return Math.min(
    Math.max(1, Math.trunc(requested ?? INVENTORY_DEFAULT_PAGE_SIZE)),
    INVENTORY_MAX_PAGE_SIZE,
  );
}
/** An absolute bound on requests, whatever the panel claims its total is. */
export const INVENTORY_DEFAULT_MAX_PAGES = 5_000;

/**
 * The only network surface the inventory has. Three fixed reads; nothing else.
 * Deliberately NOT a `ProviderHttpClient` and not assignable to one.
 */
export interface RickpanelReadOnlyHttp {
  /** `POST api/admin/token` (form). Creates a session; changes no account. */
  exchangeToken(form: RickpanelTokenForm): Promise<ProviderHttpResult>;
  /** `GET api/users?offset=&limit=`. */
  listUsersPage(bearer: string, offset: number, limit: number): Promise<ProviderHttpResult>;
  /** `GET api/user/{username}`. */
  readUser(bearer: string, username: string): Promise<ProviderHttpResult>;
}

/**
 * Narrow a full client to the three reads. The full client is captured in this closure
 * and is not reachable from the returned object.
 */
export function readOnlyRickpanelHttp(http: ProviderHttpClient): RickpanelReadOnlyHttp {
  const send = http.send.bind(http);
  return Object.freeze({
    exchangeToken: (form: RickpanelTokenForm) =>
      send({
        method: 'POST',
        effect: 'READ',
        path: TOKEN_PATH,
        body: { kind: 'form', value: form },
      }),
    listUsersPage: (bearer: string, offset: number, limit: number) =>
      send({
        method: 'GET',
        effect: 'READ',
        path: `${USERS_LIST_PATH}?offset=${String(safeCount(offset))}&limit=${String(safeCount(limit))}&${USERS_LIST_ORDER}`,
        headers: { authorization: `Bearer ${bearer}` },
      }),
    readUser: (bearer: string, username: string) =>
      send({
        method: 'GET',
        effect: 'READ',
        path: `${USER_PATH}/${encodeURIComponent(username)}`,
        headers: { authorization: `Bearer ${bearer}` },
      }),
  });
}

function safeCount(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('an inventory offset or limit must be a non-negative safe integer');
  }
  return value;
}

/** What the panel's `status` says, folded into a closed set. Anything else is UNKNOWN. */
export const RICKPANEL_ACCOUNT_STATES = [
  'active',
  'disabled',
  'limited',
  'expired',
  'on_hold',
  'UNKNOWN',
] as const;
export type RickpanelAccountState = (typeof RICKPANEL_ACCOUNT_STATES)[number];

/**
 * One account as the inventory keeps it: the canonical name, the provider's EXACT
 * spelling, state, and usage — and nothing a customer could use to connect.
 */
export interface RickpanelInventoryAccount {
  /** Lowercase. The matching key (§11: canonical username = lowercase). */
  readonly username: string;
  /**
   * The name exactly as the panel spells it. Every RickPanel route addresses an account
   * by this spelling, so it is what an adoption must store (C3 constraint 3) — never the
   * lowercase key.
   */
  readonly providerUsername: string;
  /** True when the panel's own spelling was not already lowercase. */
  readonly providerSpellingDiffers: boolean;
  readonly state: RickpanelAccountState;
  /** Null when the record's usage fields are absent or malformed — never a fake zero. */
  readonly usage: ProviderUsage | null;
}

export interface RickpanelInventoryEvidence {
  readonly pages: number;
  readonly rowsFetched: number;
  /** Distinct EXACT provider spellings. Two spellings of one lowercase key are two. */
  readonly distinctUsernames: number;
  /** Rows dropped because their exact provider spelling was already seen in this walk. */
  readonly duplicateRows: number;
  /** The panel's `total` on the first page; null when the panel reports none. */
  readonly reportedTotal: number | null;
  readonly firstPageRows: number;
  readonly lastPageRows: number;
}

/** Why a pagination answer was refused. Each is a way a loop could lie or not end. */
export const INVENTORY_PAGINATION_FAULTS = [
  /** Not `{users: [...], total?: N}`. */
  'NOT_A_PAGE',
  /** More rows than the `limit` asked for. */
  'PAGE_TOO_LONG',
  /** A row that is not an object with a usable `username`. */
  'INVALID_ROW',
  /** A non-empty page whose every row was already seen: the panel ignores `offset`. */
  'NO_PROGRESS',
  /** The page bound was reached before the end. */
  'PAGE_LIMIT_EXCEEDED',
  /** `total` present on one page and absent or non-integer on another. */
  'TOTAL_INCONSISTENT',
] as const;
export type InventoryPaginationFault = (typeof INVENTORY_PAGINATION_FAULTS)[number];

export interface RickpanelInventoryFailure {
  readonly ok: false;
  readonly failure: ProviderFailureKind;
  readonly status: number | null;
  readonly pagination?: InventoryPaginationFault;
  /** `LOGIN` when the token exchange failed, before any page was asked for. */
  readonly phase?: 'LOGIN';
}

/**
 * ONE offset walk. `consistent: true` says only that this walk did not visibly contradict
 * itself — the reported total held and the distinct names add up to it. It is NOT proof
 * of coverage: a deletion before the cursor plus an append after it keeps the total and
 * the count while shifting an unseen row behind the cursor (delete A, append K: the page
 * at offset 5 starts at G, F is never returned, and the count is still 10). So a single
 * walk has no `complete` field and cannot be indexed; `listAll` is what can be.
 */
export type RickpanelInventoryWalk =
  | {
      readonly ok: true;
      readonly consistent: true;
      readonly accounts: readonly RickpanelInventoryAccount[];
      readonly evidence: RickpanelInventoryEvidence;
      /** Only when `subscriptionLinks` was asked for. */
      readonly subscriptionLinks?: RickpanelSubscriptionLinks;
      /** Only when `overlap` was asked for. */
      readonly coverage?: RickpanelWalkCoverage;
    }
  | {
      readonly ok: true;
      /** The reported total moved during the walk, or the distinct names do not add up. */
      readonly consistent: false;
      readonly reason: 'TOTAL_CHANGED' | 'COUNT_MISMATCH';
      readonly evidence: RickpanelInventoryEvidence;
      /**
       * Every account this walk DID receive. Each one is real — the panel returned it — but
       * the set is not coverage: a row the cursor slipped past is simply not here. Only a
       * per-name resolution may use it, and only as positive evidence (`listAll` ignores it).
       */
      readonly observed: readonly RickpanelInventoryAccount[];
      /** Only when `subscriptionLinks` was asked for. */
      readonly subscriptionLinks?: RickpanelSubscriptionLinks;
      /** Only when `overlap` was asked for. */
      readonly coverage?: RickpanelWalkCoverage;
    }
  | RickpanelInventoryFailure;

/** Why `listAll` refused to call an inventory complete. A closed set. */
export const INVENTORY_INCOMPLETE_REASONS = [
  'TOTAL_CHANGED',
  'COUNT_MISMATCH',
  /** Two consecutive consistent walks returned different exact username sets. */
  'WALKS_DIFFER',
] as const;
export type InventoryIncompleteReason = (typeof INVENTORY_INCOMPLETE_REASONS)[number];

/**
 * A panel's inventory as the matcher may use it: `complete: true` only when TWO
 * consecutive walks were each consistent AND returned the identical set of exact provider
 * spellings. Anything a row could have slipped past in one walk shows up as a difference
 * between the two, and an incomplete inventory makes every decision depending on it
 * UNDECIDABLE rather than `provider_missing`.
 */
export type RickpanelInventoryOutcome =
  | {
      readonly ok: true;
      readonly complete: true;
      readonly accounts: readonly RickpanelInventoryAccount[];
      readonly evidence: {
        readonly first: RickpanelInventoryEvidence;
        readonly second: RickpanelInventoryEvidence;
      };
      /** Only when `subscriptionLinks` was asked for: the SECOND walk's, like the accounts. */
      readonly subscriptionLinks?: RickpanelSubscriptionLinks;
    }
  | {
      readonly ok: true;
      readonly complete: false;
      readonly reason: InventoryIncompleteReason;
      readonly evidence: {
        readonly first: RickpanelInventoryEvidence;
        readonly second: RickpanelInventoryEvidence | null;
      };
    }
  | RickpanelInventoryFailure;

export type RickpanelAccountLookup =
  | { readonly ok: true; readonly found: false }
  | {
      readonly ok: true;
      readonly found: true;
      readonly account: RickpanelInventoryAccount;
      /**
       * Only with `recordFacts` (the standalone repair's per-name read): the record's raw
       * `created_at` and the link `subscriptionFrom` derives from the SAME record, exactly as
       * the list path derives them from a row.
       */
      readonly facts?: { readonly createdAtRaw: unknown; readonly subscriptionUrl: string | null };
    }
  | { readonly ok: false; readonly failure: ProviderFailureKind; readonly status: number | null };

/**
 * The canonical matching username: ASCII lowercase (§11). ONE definition, shared with the
 * matcher, so the inventory's keys and the legacy rows' keys are folded the same way. A
 * name outside printable ASCII, empty or longer than 128 is null — not compared.
 */
export const canonicalUsername = canonicalLegacyUsername;

/**
 * The matcher's index for one panel — only from a COMPLETE inventory. An incomplete or
 * failed walk yields null, and the matcher answers UNDECIDABLE for anything that depends
 * on that panel rather than reading its absence as "provider missing".
 */
export function inventoryIndex(
  panelId: string,
  outcome: RickpanelInventoryOutcome,
): PanelInventoryIndex | null {
  if (!outcome.ok || !outcome.complete) return null;
  const usernames = new Map<string, string[]>();
  for (const account of outcome.accounts) {
    const spellings = usernames.get(account.username) ?? [];
    spellings.push(account.providerUsername);
    usernames.set(account.username, spellings);
  }
  for (const spellings of usernames.values()) spellings.sort();
  return { panelId, usernames };
}

function accountFrom(record: Record<string, unknown>): RickpanelInventoryAccount | null {
  const raw = record['username'];
  if (typeof raw !== 'string') return null;
  const username = canonicalUsername(raw);
  if (username === null) return null;
  const status = record['status'];
  const state: RickpanelAccountState =
    typeof status === 'string' &&
    (RICKPANEL_ACCOUNT_STATES as readonly string[]).includes(status) &&
    status !== 'UNKNOWN'
      ? (status as RickpanelAccountState)
      : 'UNKNOWN';
  const usage = readRecordUsage(record, RICKPANEL_USAGE);
  return {
    username,
    providerUsername: raw,
    providerSpellingDiffers: raw !== username,
    state,
    usage: usage.ok ? usage.usage : null,
  };
}

export interface RickpanelInventoryOptions {
  readonly pageSize?: number;
  readonly maxPages?: number;
  /**
   * Opt-in (the legacy importer only): also return each account's subscription link,
   * derived by `subscriptionFrom` from the same list row the account came from, keyed by
   * the exact provider spelling. Absent by default, so discovery never holds a link.
   */
  readonly subscriptionLinks?: boolean;
  /**
   * Opt-in (the per-name resolution only): start each page `overlap` rows before the previous
   * one ended, and report whether the walk is GAP-FREE (`RickpanelWalkCoverage`). Offset
   * pagination can only skip a row at a page boundary, when rows before the cursor are deleted
   * between two page requests; a next page that still shares a row with the previous one
   * starts at or before that row, so nothing after it was skipped. Absent: the walk is exactly
   * as before.
   */
  readonly overlap?: number;
  /**
   * Monotonic milliseconds, for the walk's `durationMs` diagnostic only (`Date.now` by
   * default). Never an input to what the walk proves.
   */
  readonly clock?: () => number;
}

/**
 * WHY an overlapping walk is or is not gap-free, as numbers and closed codes
 * (`docs/rickpanel-inventory.md` §Diagnostics). Never a name, a row, a stamp or a token.
 * Diagnostics only: `gapFree` is computed exactly as before, and a test pins that it is true
 * precisely when `failures` is empty.
 */
export interface RickpanelWalkDiagnostics {
  /** Each gap-free condition that failed, in `RICKPANEL_GAP_FREE_FAILURES` order. */
  readonly failures: readonly RickpanelGapFreeFailure[];
  /** The failure first observed, and the 0-based page it was observed on; null when gap-free. */
  readonly firstFailure: {
    readonly kind: RickpanelGapFreeFailure;
    readonly pageIndex: number;
  } | null;
  /** The overlap the walk ended with (0: it did not overlap; smaller after a learned cap). */
  readonly overlapApplied: number;
  /** The page cap the first page taught (rows below the limit asked, of a longer list), or null. */
  readonly learnedLimit: number | null;
  readonly durationMs: number;
  readonly reportedTotalFirst: number | null;
  readonly reportedTotalLast: number | null;
  /** The largest |total − first page's total| over the walk's pages. */
  readonly reportedTotalMaxChange: number;
  /** Where the walk ended (offset past its last row), minus the total its last page reported. */
  readonly endedOffsetMinusTotal: number | null;
  /** Over the rows the walk received FIRST (one per distinct spelling): what the order rule saw. */
  readonly createdAt: {
    /** No `created_at`, null, or an empty string. */
    readonly rowsWithout: number;
    /** A value present that is not a parseable date string (a number, garbage). */
    readonly rowsUnparsable: number;
    /** Rows older than the newest row received before them. */
    readonly inversions: number;
    /** The largest such step back, in milliseconds. */
    readonly maxInversionMs: number;
    readonly formats: Readonly<Record<RickpanelCreatedAtFormat, number>>;
  };
  /** Page boundaries (rows, for `REPEAT_OUTSIDE_OVERLAP`) that broke the chain, by how. */
  readonly chainBreaks: Readonly<Record<RickpanelChainBreak, number>>;
}

/**
 * The format class of one `created_at` value (`RICKPANEL_CREATED_AT_FORMATS`): the base class
 * (NAIVE, OFFSET, EPOCH_LIKE or OTHER) and whether it carries fractional seconds. Pure;
 * exported for its own test and for the G6 probe.
 */
export function createdAtFormat(value: unknown): {
  readonly base: Exclude<RickpanelCreatedAtFormat, 'FRACTIONAL'>;
  readonly fractional: boolean;
} {
  if (typeof value === 'number') return { base: 'EPOCH_LIKE', fractional: false };
  if (typeof value !== 'string') return { base: 'OTHER', fractional: false };
  if (/^[0-9]{1,16}(?:\.[0-9]+)?$/u.test(value)) return { base: 'EPOCH_LIKE', fractional: false };
  const iso =
    /^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(?::[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:?[0-9]{2})?$/iu.exec(
      value,
    );
  if (iso === null) return { base: 'OTHER', fractional: false };
  return { base: iso[2] === undefined ? 'NAIVE' : 'OFFSET', fractional: iso[1] !== undefined };
}

const zeroCounts = <K extends string>(keys: readonly K[]): Record<K, number> =>
  Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

/**
 * What an overlapping walk can prove about its own coverage. `gapFree`: every row carried a
 * `created_at` and the rows came oldest first (the list is the panel's insertion order — one
 * order independent of offset, verified, not assumed); every page boundary was chained (the
 * next page shared at least one row — same name AND creation time — with the previous one, in
 * the same relative order, and no row inserted ahead of the cursor went unreturned); no page
 * was longer than a learned cap or too short to overlap before the end; and the walk ended
 * exactly at the `total` the final page itself reported. Such a walk returned every account that existed throughout it and every
 * one created during it — a snapshot of the panel as of its end, but for an insertion and a
 * deletion ahead of the cursor in the same interval, which cancel out (documented).
 * `order`: the exact spellings in the order first received (to check two walks agree on one
 * stable order). Only an overlapping walk reports these.
 */
export interface RickpanelWalkCoverage {
  readonly gapFree: boolean;
  readonly order: readonly string[];
  /**
   * Exact spelling → every `created_at` a row of that spelling carried in this walk (two when
   * it was deleted and created again while the walk read it): a row's identity across walks. Gap-free
   * is not survival — a row read early may be deleted before the walk ends, and no check
   * inside one walk sees every such deletion (a deletion behind the cursor can be offset by a
   * row listed ahead of it, or by a tie reordered). Only a LATER walk returning the same row,
   * same name and same creation time, proves it survived (`decideNeededNames`).
   */
  readonly createdAt: ReadonlyMap<string, ReadonlySet<string>>;
  /** Why the walk is or is not gap-free (diagnostics only). */
  readonly diagnostics: RickpanelWalkDiagnostics;
}

/** Exact provider spelling → the link `subscriptionFrom` derives from its row, or null. */
export type RickpanelSubscriptionLinks = ReadonlyMap<string, string | null>;

/**
 * The inventory. Stateless; every call authenticates once and discards the token.
 */
export class RickpanelInventoryReader {
  /**
   * The panel's inventory, as the matcher may use it: two consecutive walks, compared.
   *
   * `complete: true` only when both walks are consistent and their EXACT username sets
   * are identical; otherwise `complete: false` with a closed reason (see
   * `RickpanelInventoryWalk` for why one walk is never enough).
   */
  async listAll(
    target: ProviderTarget,
    http: RickpanelReadOnlyHttp,
    options: RickpanelInventoryOptions = {},
  ): Promise<RickpanelInventoryOutcome> {
    const first = await this.walk(target, http, options);
    if (!first.ok) return first;
    if (!first.consistent) {
      return {
        ok: true,
        complete: false,
        reason: first.reason,
        evidence: { first: first.evidence, second: null },
      };
    }
    const second = await this.walk(target, http, options);
    if (!second.ok) return second;
    if (!second.consistent) {
      return {
        ok: true,
        complete: false,
        reason: second.reason,
        evidence: { first: first.evidence, second: second.evidence },
      };
    }
    const a = first.accounts.map((x) => x.providerUsername);
    const b = new Set(second.accounts.map((x) => x.providerUsername));
    const same = a.length === b.size && a.every((name) => b.has(name));
    if (!same) {
      return {
        ok: true,
        complete: false,
        reason: 'WALKS_DIFFER',
        evidence: { first: first.evidence, second: second.evidence },
      };
    }
    // The SECOND walk's records: the newer reading of usage and state (and links).
    return {
      ok: true,
      complete: true,
      accounts: second.accounts,
      evidence: { first: first.evidence, second: second.evidence },
      ...(second.subscriptionLinks === undefined
        ? {}
        : { subscriptionLinks: second.subscriptionLinks }),
    };
  }

  /**
   * One offset walk over the panel's list. Never indexable on its own.
   *
   * The walk advances `offset` by the rows RECEIVED (not by the limit asked for), so a
   * panel that caps its page size below ours loses nothing. It ends on an EMPTY page, or
   * once `offset` reaches the reported total — never on a merely short page, which is
   * how a capped page size would silently drop the tail. It is bounded three ways: the
   * absolute `maxPages`, a NO_PROGRESS stop for a panel that ignores `offset`, and
   * PAGE_TOO_LONG for one that ignores `limit`.
   */
  async walk(
    target: ProviderTarget,
    http: RickpanelReadOnlyHttp,
    options: RickpanelInventoryOptions = {},
  ): Promise<RickpanelInventoryWalk> {
    const pageSize = effectiveInventoryPageSize(options.pageSize);
    const maxPages = Math.max(1, Math.trunc(options.maxPages ?? INVENTORY_DEFAULT_MAX_PAGES));

    const auth = await exchangeRickpanelToken(target, (form) => http.exchangeToken(form));
    if (!auth.ok) return { ok: false, failure: auth.failure, status: auth.status, phase: 'LOGIN' };

    const byName = new Map<string, RickpanelInventoryAccount>();
    const links = options.subscriptionLinks === true ? new Map<string, string | null>() : null;
    let offset = 0;
    let pages = 0;
    let rowsFetched = 0;
    let duplicateRows = 0;
    let firstTotal: number | null | undefined;
    let totalChanged = false;
    let firstPageRows = 0;
    let lastPageRows: number;
    // Coverage, for an overlapping walk only (see `RickpanelInventoryOptions.overlap`).
    const requested = Math.max(0, Math.trunc(options.overlap ?? 0));
    const overlapAsked = requested > 0 && requested * 2 <= pageSize ? requested : 0;
    let overlap = overlapAsked;
    const order: string[] = [];
    // The proof needs ONE order independent of offset and limit. Not assumed: every row must
    // carry `created_at`, and the rows must come oldest first (the panel's insertion order) —
    // verified row by row. A row without it, or out of order, voids the walk's proof.
    let createdOrder = true;
    const createdById = new Map<string, Set<string>>();
    let lastCreated = -Infinity;
    let previousPage: readonly string[] | null = null;
    let chained = true;
    let shortBeforeEnd = false;
    let limit = pageSize;
    let lastStep = 0;
    let endedAtTotal = false;
    // Diagnostics only (`RickpanelWalkDiagnostics`): none of these decides anything.
    const clock = options.clock ?? Date.now;
    const startedAt = clock();
    const firstSeenOn = new Map<RickpanelGapFreeFailure, number>();
    const note = (kind: RickpanelGapFreeFailure, pageIndex: number) => {
      if (!firstSeenOn.has(kind)) firstSeenOn.set(kind, pageIndex);
    };
    const chainBreaks = zeroCounts(RICKPANEL_CHAIN_BREAKS);
    const formats = zeroCounts(RICKPANEL_CREATED_AT_FORMATS);
    let rowsWithout = 0;
    let rowsUnparsable = 0;
    let inversions = 0;
    let maxInversionMs = 0;
    let lastTotal: number | null;
    let maxTotalChange = 0;
    let endOffset: number;
    let learnedLimit: number | null = null;

    const fault = (pagination: InventoryPaginationFault, status: number | null) =>
      ({ ok: false, failure: 'MALFORMED_RESPONSE', status, pagination }) as const;

    for (;;) {
      if (pages >= maxPages) return fault('PAGE_LIMIT_EXCEEDED', null);
      const answer = await http.listUsersPage(auth.token, offset, pageSize);
      pages += 1;
      if (!answer.ok) return outcomeFromTransport(answer);
      if (answer.status < 200 || answer.status >= 300) {
        const failed = outcomeFromStatus(answer.status);
        return { ok: false, failure: failed.failure, status: failed.status };
      }
      const body = parseJson(answer.bodyText);
      const rows = body?.['users'];
      if (body === null || !Array.isArray(rows)) return fault('NOT_A_PAGE', answer.status);
      if (rows.length > pageSize) return fault('PAGE_TOO_LONG', answer.status);

      const rawTotal = body['total'];
      const total =
        rawTotal === undefined || rawTotal === null
          ? null
          : typeof rawTotal === 'number' && Number.isSafeInteger(rawTotal) && rawTotal >= 0
            ? rawTotal
            : undefined;
      if (total === undefined) return fault('TOTAL_INCONSISTENT', answer.status);
      if (firstTotal === undefined) {
        firstTotal = total;
        firstPageRows = rows.length;
      } else if ((firstTotal === null) !== (total === null)) {
        return fault('TOTAL_INCONSISTENT', answer.status);
      } else if (firstTotal !== total) {
        totalChanged = true;
      }
      const pageIndex = pages - 1;
      lastTotal = total;
      if (total !== null && firstTotal !== null) {
        maxTotalChange = Math.max(maxTotalChange, Math.abs(total - firstTotal));
      }

      lastPageRows = rows.length;
      if (rows.length === 0) {
        endOffset = offset;
        break;
      }

      const pageNames: string[] = [];
      // A row's identity for chaining: its name AND its creation time, so a row deleted and
      // created again under the same name is not mistaken for the row the previous page saw.
      const pageIds: string[] = [];
      let fresh = 0;
      for (const row of rows) {
        if (typeof row !== 'object' || row === null || Array.isArray(row)) {
          return fault('INVALID_ROW', answer.status);
        }
        const account = accountFrom(row as Record<string, unknown>);
        if (account === null) return fault('INVALID_ROW', answer.status);
        rowsFetched += 1;
        pageNames.push(account.providerUsername);
        const createdRaw = (row as Record<string, unknown>)['created_at'];
        if (typeof createdRaw === 'string') {
          const stamps = createdById.get(account.providerUsername) ?? new Set<string>();
          stamps.add(createdRaw);
          createdById.set(account.providerUsername, stamps);
        }
        const created = typeof createdRaw === 'string' ? Date.parse(createdRaw) : Number.NaN;
        pageIds.push(
          `${account.providerUsername}\u0000${typeof createdRaw === 'string' ? createdRaw : ''}`,
        );
        // Keyed by the EXACT provider spelling: `Alice` and `alice` are two accounts on a
        // case-sensitive panel, and folding them here would hide one of them.
        if (byName.has(account.providerUsername)) {
          duplicateRows += 1;
          // The same row again (an overlap repeats it): its runtime facts and link as read LATER
          // are the fresher ones (Codex) — only while it is the same account, one creation time.
          const stamps = createdById.get(account.providerUsername);
          if (typeof createdRaw === 'string' && stamps?.size === 1 && stamps.has(createdRaw)) {
            byName.set(account.providerUsername, account);
            links?.set(
              account.providerUsername,
              subscriptionFrom(target.baseUrl, row as Record<string, unknown>),
            );
          }
        } else {
          byName.set(account.providerUsername, account);
          links?.set(
            account.providerUsername,
            subscriptionFrom(target.baseUrl, row as Record<string, unknown>),
          );
          order.push(account.providerUsername);
          if (createdRaw === undefined || createdRaw === null || createdRaw === '') {
            rowsWithout += 1;
          } else {
            const format = createdAtFormat(createdRaw);
            formats[format.base] += 1;
            if (format.fractional) formats.FRACTIONAL += 1;
            if (Number.isNaN(created)) rowsUnparsable += 1;
          }
          if (Number.isNaN(created) || created < lastCreated) {
            createdOrder = false;
            note('CREATED_ORDER', pageIndex);
            if (!Number.isNaN(created)) {
              inversions += 1;
              maxInversionMs = Math.max(maxInversionMs, lastCreated - created);
            }
          } else lastCreated = created;
          fresh += 1;
        }
      }
      if (overlapAsked === 0) {
        if (fresh === 0) return fault('NO_PROGRESS', answer.status);
        offset += rows.length;
        if (total !== null && offset >= total) {
          endOffset = offset;
          break;
        }
        continue;
      }

      // An overlapping walk. A boundary is chained when this page shares a row with the
      // previous one and their common rows come in the same order.
      // A page longer than the cap the first page taught is no cap: rows were withheld.
      const unchain = (kind: RickpanelChainBreak) => {
        chained = false;
        chainBreaks[kind] += 1;
        note('UNCHAINED', pageIndex);
      };
      if (pages > 1 && rows.length > limit) unchain('PAGE_LONGER_THAN_CAP');
      if (previousPage !== null) {
        const here = new Set(pageIds);
        const before = new Set(previousPage);
        const commonHere = pageIds.filter((n) => before.has(n));
        const commonBefore = previousPage.filter((n) => here.has(n));
        if (commonHere.length === 0) {
          unchain('NO_COMMON_ROW');
        } else if (
          commonHere.length !== commonBefore.length ||
          commonHere.some((n, i) => n !== commonBefore[i])
        ) {
          unchain('COMMON_ORDER_DIFFERS');
        } else {
          // An insertion ahead of the cursor. The first shared row `c` moved by (insertions −
          // deletions) before it since the previous page; insertions that landed between this
          // page's start and `c` are rows of this page the previous one did not have. More
          // movement than that is an inserted row this walk skipped — possibly a case variant
          // created mid-walk — so the walk is not gap-free.
          const c = commonHere[0] as string;
          const moved = pageIds.indexOf(c) - (previousPage.indexOf(c) - lastStep);
          const freshBefore = pageIds
            .slice(0, pageIds.indexOf(c))
            .filter((n) => !before.has(n)).length;
          if (moved > freshBefore) unchain('INSERT_AHEAD_MISSED');
        }
      }
      // Every row of a page is accounted for: none twice in one page, and a row the walk had
      // already received must be one of the previous page's (the overlap). A row returned again
      // anywhere else stands in a position another account should hold — an account the walk
      // never sees (reviewer F-A: a tied `ORDER BY`, or a row repeated in a variant's place).
      if (new Set(pageIds).size !== pageIds.length) unchain('DUPLICATE_IN_PAGE');
      if (previousPage !== null) {
        const fromPrevious = new Set(previousPage);
        // Every page name is known by now. Checking the names first seen here keeps
        // this set bounded by the page size instead of rebuilding the walk's prefix.
        const firstSeenHere = new Set(order.slice(order.length - fresh));
        for (let i = 0; i < pageIds.length; i += 1) {
          if (
            !firstSeenHere.has(pageNames[i] as string) &&
            !fromPrevious.has(pageIds[i] as string)
          ) {
            unchain('REPEAT_OUTSIDE_OVERLAP');
          }
        }
      }
      const prior = previousPage;
      previousPage = pageIds;
      // The panel's own page size: a first page shorter than asked, of a longer list, is a cap
      // (or a withheld row — which a later page longer than it then shows). The overlap follows
      // the cap, so a capped panel still steps by most of a page.
      if (pages === 1 && rows.length < limit && total !== null && rows.length < total) {
        limit = rows.length;
        learnedLimit = limit;
        overlap = Math.min(overlap, Math.floor(limit / 4));
      }
      // The list ends on a page SHORTER than the limit (that one statement returned the whole
      // remainder) — never on merely reaching `total`, which the panel counts in another
      // statement and which a concurrent change can make stale within the same response.
      if (rows.length < limit) {
        if (total !== null) {
          endedAtTotal = offset + rows.length === total;
          endOffset = offset + rows.length;
          break;
        }
        // No `total`: a short page may be a server cap smaller than the one asked for, not the
        // end (Codex). Keep paging — past this page, without overlap — until an empty page.
        // (Such a walk is never gap-free; it only has to be complete.) A page with nothing new
        // is a panel that ignores `offset`: stop, as below, never re-ask it (Codex) — unless it is
        // exactly the previous page's overlap, which the list's last page is when it ends where
        // a full page did (Codex): step past it once more.
        const overlapTail =
          prior !== null &&
          pageIds.length === prior.length - lastStep &&
          pageIds.every((id, i) => id === prior[lastStep + i]);
        if (fresh === 0 && !overlapTail) return fault('NO_PROGRESS', answer.status);
        offset += rows.length;
        lastStep = rows.length;
        continue;
      }
      if (fresh === 0) return fault('NO_PROGRESS', answer.status);
      // A cap too small to overlap cannot chain its boundaries: such a walk is never gap-free.
      const step = overlap > 0 && rows.length > overlap ? rows.length - overlap : rows.length;
      if (step === rows.length) {
        shortBeforeEnd = true;
        note('SHORT_BEFORE_END', pageIndex);
      }
      offset += step;
      lastStep = step;
    }
    // Reported whenever an overlap was ASKED for — also when the page is too small to overlap
    // (page size 1): such a walk is never gap-free, but its rows' identities still let two
    // walks of a still panel be one complete snapshot (Codex).
    const failed: Record<RickpanelGapFreeFailure, boolean> = {
      NO_OVERLAP: overlapAsked === 0,
      NO_TOTAL: firstTotal === null || firstTotal === undefined,
      CREATED_ORDER: !createdOrder,
      UNCHAINED: !chained,
      SHORT_BEFORE_END: shortBeforeEnd,
      NOT_ENDED_AT_TOTAL: !endedAtTotal,
    };
    const failures = RICKPANEL_GAP_FREE_FAILURES.filter((kind) => failed[kind]);
    // A walk-wide condition (no overlap, no total) is "seen" on the first page; not ending at
    // the total, on the last. The earliest page wins; a tie keeps the canonical order.
    const pageOf = (kind: RickpanelGapFreeFailure) =>
      kind === 'NOT_ENDED_AT_TOTAL' ? pages - 1 : (firstSeenOn.get(kind) ?? 0);
    const firstFailure = failures.reduce<RickpanelWalkDiagnostics['firstFailure']>(
      (best, kind) =>
        best === null || pageOf(kind) < best.pageIndex
          ? { kind, pageIndex: Math.max(0, pageOf(kind)) }
          : best,
      null,
    );
    const diagnostics: RickpanelWalkDiagnostics = {
      failures,
      firstFailure,
      overlapApplied: overlapAsked === 0 ? 0 : overlap,
      learnedLimit,
      durationMs: Math.max(0, Math.round(clock() - startedAt)),
      reportedTotalFirst: firstTotal ?? null,
      reportedTotalLast: lastTotal,
      reportedTotalMaxChange: maxTotalChange,
      endedOffsetMinusTotal: lastTotal === null ? null : endOffset - lastTotal,
      createdAt: { rowsWithout, rowsUnparsable, inversions, maxInversionMs, formats },
      chainBreaks,
    };
    const coverage: RickpanelWalkCoverage | null =
      requested === 0
        ? null
        : {
            diagnostics,
            gapFree:
              overlapAsked > 0 &&
              firstTotal !== null &&
              firstTotal !== undefined &&
              chained &&
              endedAtTotal &&
              !shortBeforeEnd &&
              createdOrder,
            order,
            createdAt: createdById,
          };

    const evidence: RickpanelInventoryEvidence = {
      pages,
      rowsFetched,
      distinctUsernames: byName.size,
      duplicateRows,
      reportedTotal: firstTotal ?? null,
      firstPageRows,
      lastPageRows,
    };
    const key = (a: RickpanelInventoryAccount) => `${a.username}\u0000${a.providerUsername}`;
    const accounts = [...byName.values()].sort((a, b) =>
      key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0,
    );
    const inconsistent = (reason: 'TOTAL_CHANGED' | 'COUNT_MISMATCH') =>
      ({
        ok: true,
        consistent: false,
        reason,
        evidence,
        observed: accounts,
        ...(links === null ? {} : { subscriptionLinks: links }),
        ...(coverage === null ? {} : { coverage }),
      }) as const;
    if (totalChanged) return inconsistent('TOTAL_CHANGED');
    if (evidence.reportedTotal !== null && byName.size !== evidence.reportedTotal) {
      return inconsistent('COUNT_MISMATCH');
    }
    return {
      ok: true,
      consistent: true,
      accounts,
      evidence,
      ...(links === null ? {} : { subscriptionLinks: links }),
      ...(coverage === null ? {} : { coverage }),
    };
  }

  /**
   * One account by name, sent exactly as given — the provider spelling the inventory
   * recorded, or a lowercase name. The record the panel returns must fold to the same
   * canonical name, or it is not the account asked for and the answer is MALFORMED
   * rather than a match. The result carries the panel's own spelling.
   */
  async findAccount(
    target: ProviderTarget,
    http: RickpanelReadOnlyHttp,
    username: string,
    options: { readonly recordFacts?: boolean } = {},
  ): Promise<RickpanelAccountLookup> {
    const canonical = canonicalUsername(username);
    if (canonical === null) {
      throw new Error('findAccount takes a username the matcher can compare');
    }
    const auth = await exchangeRickpanelToken(target, (form) => http.exchangeToken(form));
    if (!auth.ok) return { ok: false, failure: auth.failure, status: auth.status };

    const read = await http.readUser(auth.token, username);
    if (!read.ok) {
      const failed = outcomeFromTransport(read);
      return { ok: false, failure: failed.failure, status: failed.status };
    }
    if (read.status === 404) return { ok: true, found: false };
    if (read.status < 200 || read.status >= 300) {
      const failed = outcomeFromStatus(read.status);
      return { ok: false, failure: failed.failure, status: failed.status };
    }
    const record = parseJson(read.bodyText);
    const account = record === null ? null : accountFrom(record);
    if (account === null || account.username !== canonical) {
      return { ok: false, failure: 'MALFORMED_RESPONSE', status: read.status };
    }
    if (options.recordFacts !== true || record === null) return { ok: true, found: true, account };
    return {
      ok: true,
      found: true,
      account,
      facts: {
        createdAtRaw: record['created_at'],
        subscriptionUrl: subscriptionFrom(target.baseUrl, record),
      },
    };
  }
}

export type RickpanelUsageRow = {
  readonly providerUsername: string;
  readonly usage: ProviderUsage;
  readonly state: RickpanelAccountState;
};

export type RickpanelUsageWalk = {
  readonly pages: number;
  /** Distinct rows reached in the final walk, excluding the boundary overlap. */
  readonly received: number;
  readonly rejected: number;
  readonly expectedCount: number | null;
  readonly restarts: number;
  readonly totalChanges: number;
  readonly outcome: 'COMPLETE' | 'LOGIN_FAILED' | 'PARTIAL' | 'RATE_LIMITED' | 'PAGE_LIMIT';
  readonly status: number | null;
};

/**
 * Bounded streaming observation for background usage. Unlike migration discovery it never
 * decides absence or exposes subscription data. RickPanel can repair missing proxy records
 * while listing users, so the caller must use the paced panel read gate.
 */
export async function walkRickpanelUsage(
  target: ProviderTarget,
  http: RickpanelReadOnlyHttp,
  pageSize: number,
  beforePage: () => Date | Promise<Date>,
  record: (rows: readonly RickpanelUsageRow[], observedAt: Date) => Promise<void>,
): Promise<RickpanelUsageWalk> {
  const auth = await exchangeRickpanelToken(target, (form) => http.exchangeToken(form));
  if (!auth.ok) {
    return {
      pages: 0,
      received: 0,
      rejected: 0,
      expectedCount: null,
      restarts: 0,
      totalChanges: 0,
      outcome: auth.status === 429 ? 'RATE_LIMITED' : 'LOGIN_FAILED',
      status: auth.status,
    };
  }

  const maxPages = 2_000;
  const boundaryRows = 10;
  let limit = effectiveInventoryPageSize(pageSize);
  let pages = 0;
  let received = 0;
  let rejected = 0;
  let expectedCount: number | null = null;
  let status: number | null = null;
  let restarts = 0;
  let totalChanges = 0;

  const walk = async (): Promise<RickpanelUsageWalk['outcome'] | 'DISCONTINUITY'> => {
    const names = new Set<string>();
    let end = 0;
    let lastCreatedAt = -Infinity;
    let overlap: readonly (string | null)[] = [];
    let complete = true;
    received = 0;
    expectedCount = null;
    // With a requested page size of 200 or more, this covers 200,000+ stable records.
    while (pages < maxPages) {
      const observedAt = await beforePage();
      const offset = end - overlap.length;
      const answer = await http.listUsersPage(auth.token, offset, limit);
      pages += 1;
      if (answer.status === 429 || !answer.ok || answer.status < 200 || answer.status >= 300) {
        status = answer.status;
        return status === 429 ? 'RATE_LIMITED' : 'PARTIAL';
      }
      const body = parseJson(answer.bodyText);
      const rows = body?.['users'];
      const count = body?.['total'];
      if (
        !Array.isArray(rows) ||
        rows.length > limit ||
        typeof count !== 'number' ||
        !Number.isSafeInteger(count) ||
        count < 0
      ) {
        status = answer.status;
        return 'PARTIAL';
      }
      if (expectedCount !== null && expectedCount !== count) totalChanges += 1;
      expectedCount = count;
      const pageEnd = offset + rows.length;
      if (pageEnd > count || (pageEnd <= end && pageEnd < count)) return 'DISCONTINUITY';

      const records = rows.map((row: unknown) =>
        row !== null && typeof row === 'object' && !Array.isArray(row)
          ? (row as Record<string, unknown>)
          : null,
      );
      const identities = records.map((row) => {
        const name = row?.['username'];
        const createdAt = row?.['created_at'];
        return typeof name === 'string' && typeof createdAt === 'string'
          ? `${name}\u0000${createdAt}`
          : null;
      });
      // Demand the same users on both sides of the offset. A changing total is fine
      // if the cursor is still chained. A shifted cursor requires a fresh walk.
      if (overlap.some((identity, index) => identity !== identities[index])) {
        return 'DISCONTINUITY';
      }

      const observations: RickpanelUsageRow[] = [];
      for (const row of records.slice(overlap.length)) {
        const entry = row === null ? null : accountFrom(row);
        if (entry === null) {
          rejected += 1;
          complete = false;
          continue;
        }
        if (names.has(entry.providerUsername)) return 'DISCONTINUITY';
        names.add(entry.providerUsername);
        const createdAt = row?.['created_at'];
        const stamp = typeof createdAt === 'string' ? Date.parse(createdAt) : Number.NaN;
        if (!Number.isFinite(stamp)) complete = false;
        else {
          if (stamp < lastCreatedAt) return 'DISCONTINUITY';
          lastCreatedAt = stamp;
        }
        if (
          entry.usage === null ||
          entry.state === 'UNKNOWN' ||
          row === null ||
          !('data_limit' in row) ||
          !('expire' in row)
        ) {
          rejected += 1;
          complete = false;
          continue;
        }
        observations.push({
          providerUsername: entry.providerUsername,
          state: entry.state,
          usage: entry.usage,
        });
      }
      received = names.size;
      if (observations.length > 0) await record(observations, observedAt);
      end = pageEnd;
      if (end === count) return complete && received === count ? 'COMPLETE' : 'PARTIAL';

      // A server can cap the page size below the requested limit. Advance by the
      // actual rows and keep enough room for at least one new row on the next page.
      limit = Math.min(limit, rows.length);
      const size = Math.min(boundaryRows, limit - 1);
      overlap = size > 0 ? identities.slice(-size) : [];
      if (overlap.length === 0 || overlap.includes(null)) complete = false;
    }
    return 'PAGE_LIMIT';
  };

  let outcome = await walk();
  if (outcome === 'DISCONTINUITY' && pages < maxPages) {
    // Start from zero once. Trustworthy observations already recorded stay fresh;
    // a repeatedly shifting panel waits for its next scheduled cycle.
    restarts += 1;
    outcome = await walk();
  }
  return {
    pages,
    received,
    rejected,
    expectedCount,
    restarts,
    totalChanges,
    status,
    outcome: outcome === 'DISCONTINUITY' ? 'PARTIAL' : outcome,
  };
}
