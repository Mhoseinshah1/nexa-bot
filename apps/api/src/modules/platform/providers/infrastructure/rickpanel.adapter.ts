import {
  SAFE_TO_REPLAY_FAILURE_KINDS,
  assertSendableProviderUsername,
  providerDescriptor,
  type CreateProviderUserInput,
  type ProviderAdapter,
  type ProviderAllowancePlan,
  type ProviderCapability,
  type ProviderDescriptor,
  type ProviderFailureResult,
  type ProviderHttpClient,
  type ProviderLookupOutcome,
  type ProviderProbeOutcome,
  type ProviderRemovalOutcome,
  type ProviderRotationOutcome,
  type ProviderServiceTarget,
  type ProviderStateChangeOutcome,
  type ProviderSubscriptionFilesOutcome,
  type ProviderTarget,
  type ProviderUsage,
  type ProviderUsageOutcome,
  type ProviderUserOutcome,
  type ProviderUserRef,
} from '@nexa/contracts';
import { authenticatedHttp, type ProviderBearerSessions } from './provider-bearer-sessions.js';
import {
  RICKPANEL_USAGE,
  observedAccountStatus,
  planApplied,
  readRecordUsage,
} from './provider-numbers.js';
import {
  requestRickpanelBlocks,
  rickpanelAdminBlocksSchema,
  rickpanelBlockCategoriesSchema,
  rickpanelUserBlocksSchema,
} from './rickpanel-blocks.js';
import { parseSubscriptionFiles, retryAfterMs } from './subscription-files.js';
import {
  TOKEN_PATH,
  USER_PATH,
  exchangeRickpanelToken,
  outcomeFromStatus,
  outcomeFromTransport,
  parseJson,
  subscriptionFrom,
} from './rickpanel-protocol.js';

/**
 * Re-exported so its callers keep importing it from here: the derivation itself lives in
 * the shared protocol module, where the read-only inventory can reach it without
 * importing this adapter (`rickpanel-inventory.ts`).
 */
export { subscriptionFrom };

/**
 * RickPanel.
 *
 * **Where these endpoints come from.** `rickpanel-openapi.json`, the per-admin
 * OpenAPI document the owner attached, and `docs/rickpanel-adapter-audit.md` is
 * the audit of it. Two things about that document govern everything here:
 *
 *   - its **descriptions are the contract** and its **schemas are lossy**. Every
 *     property of `UserCreate` is typed `"string"` including the two the same
 *     description calls "a UTC timestamp in seconds" and "in bytes";
 *     `components.schemas` is empty, so no response has a declared shape; and
 *     the token endpoint declares a JSON body while its own description says
 *     "The request body is form-encoded, not JSON". Where the two disagree the
 *     description wins, and where the document is simply silent this adapter
 *     fails safe rather than inventing.
 *   - **this code has not been run against a RickPanel.** It was written against
 *     a deterministic fake this repository wrote, which `docs/real-panel-acceptance.md`
 *     is explicit can only prove that the fake and the adapter agree.
 *     `tests/acceptance/real-panel-rickpanel.test.ts` is what turns it into evidence
 *     and it has NOT been run. What HAS been measured is the owner's direct calls to a
 *     correctly connected panel (`docs/rickpanel-create-hotfix.md` §2), and the fake
 *     was corrected to match them in the same change that adopted them — the create's
 *     `proxies` seed is the first result of that.
 *
 * **Why this is not the Marzban adapter with a flag.** Three differences, each
 * one a way to lose a customer's money:
 *
 *   1. `inbounds` and a partial `proxies` set "are accepted but ignored: every
 *      user gets every protocol and every inbound". Marzban's opposite rule —
 *      name your inbounds or deliver a zero-byte subscription — is measured on a
 *      binary and must not be weakened to let this panel through. (A PARTIAL set
 *      is ignored; an ABSENT one is refused — `RICKPANEL_CREATE_PROXY_SEED`.)
 *   2. "The response returns before the nodes have the user." A 200 on create is
 *      an acknowledgement, not a delivery, so this adapter reads the user back
 *      before it reports one.
 *   3. A create answers `400` "saying which rule was hit" — an admin's user
 *      limit, a service rule. That is a decision, not a fault, and retrying it
 *      five times over seven minutes is the incident this release exists to fix.
 */

export { TOKEN_PATH, USER_PATH } from './rickpanel-protocol.js';
export const SYSTEM_PATH = 'api/system';
/** `POST /api/user/{username}/revoke_sub`: the panel mints a new subscription token. */
export const REVOKE_SUBSCRIPTION_SUFFIX = 'revoke_sub';
/** `GET /api/user/{username}/files` — every downloadable format (Package E). */
export const SUBSCRIPTION_FILES_SUFFIX = 'files';

/**
 * The `proxies` value every create carries: one protocol key with an empty object.
 *
 * **A compatibility seed this adapter needs, not a choice anybody makes.** The document
 * says a partial `proxies` set is "accepted but ignored: every user gets every protocol
 * and every inbound", and that is true of a PARTIAL set — but not of an absent one. On
 * the owner's correctly connected panel a create that omitted the field failed, and
 * the same create carrying `{"vless": {}}` answered 200; the user read back afterwards
 * was active, had a `subscription_url` and a `sub_token`, and held proxy records for
 * SEVERAL protocols, generated by the panel. `docs/rickpanel-create-hotfix.md` §2.
 *
 * So, four things this value is not:
 *
 *   - **not customer- or operator-selected.** No product, form or button reaches it,
 *     and `requiredActivationFields` stays empty: a RickPanel needs nothing
 *     configured to be sold onto.
 *   - **not a protocol restriction.** The subscription is not VLESS-only; the panel
 *     fills in every protocol it serves, which is what the read-back showed.
 *   - **not a credential.** The empty object asks the panel to generate one. Nexa
 *     never reads the generated credentials back out and never delivers them — the
 *     customer receives the subscription link and nothing else.
 *   - **not an inbound choice.** `inbounds` stays absent, as the document says it is
 *     ignored and nothing has shown otherwise.
 *
 * Frozen, and a single protocol, because that one shape is the one measured. A
 * different or larger seed would be a second, unmeasured request.
 */
export const RICKPANEL_CREATE_PROXY_SEED: Readonly<
  Record<string, Readonly<Record<string, never>>>
> = Object.freeze({ vless: Object.freeze({}) });

/**
 * How hard the create path tries to read its own user back, and how long it
 * waits between tries.
 *
 * Bounded deliberately and kept small. The panel says the create returns before
 * the nodes have the user; it does not say how long that takes, and
 * `OQ-RP-04` records that as unmeasured rather than guessing at a number. So
 * this is a short courtesy poll that absorbs the ordinary case, NOT a
 * correctness mechanism: when it runs out, the outcome is `UNKNOWN` and
 * `RECONCILE` — a READ — settles it. A longer poll here would hold a worker
 * against a panel while a customer waits, and would not make the answer any more
 * certain than the read that follows.
 */
const READ_BACK_ATTEMPTS = 3;
const READ_BACK_DELAY_MS = 750;

const DESCRIPTOR: ProviderDescriptor = providerDescriptor('rickpanel') ?? {
  // Unreachable: `rickpanel` is in `PROVIDER_TYPES` and a unit test proves every
  // type has a descriptor. A fallback rather than a `!` so that a contract edit
  // removing it fails at the type level instead of on somebody's installation.
  key: 'rickpanel',
  canonicalName: 'RickPanel',
  credentialShape: 'USERNAME_PASSWORD',
  capabilities: ['HEALTH_CHECK'],
  maxRequestsPerProbe: 4,
  requiredActivationFields: [],
};

/** Bounded and character-restricted: it is persisted and shown to an operator. */
function safeVersion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  return /^[A-Za-z0-9._+-]+$/.test(trimmed) ? trimmed : null;
}

/**
 * The usage in an account mutation response, reduced to what Nexa keeps.
 *
 * The field names are Marzban's, because RickPanel is Marzban-derived and its own
 * document names them — `data_limit`, `data_limit_reset_strategy`, `expire`,
 * `sub_updated_at` all appear in `UserCreate`. `used_traffic` does not appear
 * anywhere in the document, which is why a record without it yields `null` here
 * rather than a fabricated zero: zero bytes used is what a brand-new account
 * looks like, so inventing it would hide a divergence instead of reporting one.
 * The reading itself — numbers or canonical numeric strings, nothing else — is
 * `readRecordUsage`, shared with Marzban (WP15 G5). The verified last-connection
 * semantics apply to the individual GET, so mutation responses leave it unavailable.
 */
function usageFromUser(record: Record<string, unknown>): ProviderUsage | null {
  const read = readRecordUsage(record, { lastSeen: 'NOT_READ', includeDisabled: true });
  return read.ok ? read.usage : null;
}

type ReadPurpose = 'DELIVERY' | 'EXISTING' | 'USAGE';

/** What a bounded read-back found, or why it could not say. */
type ReadBack =
  | { readonly ok: true; readonly found: true; readonly record: Record<string, unknown> }
  | { readonly ok: true; readonly found: false }
  | ProviderFailureResult;

export interface RickpanelAdapterOptions {
  /** How many times the create path reads its own user back. */
  readonly readBackAttempts?: number;
  /** How long it waits between those reads. */
  readonly readBackDelayMs?: number;
  /**
   * Injected so a test can drive the poll without spending real seconds.
   *
   * A seam rather than a fake timer, because the thing worth asserting is how
   * many READS the adapter makes and in what order — and a test that stubbed the
   * clock would still be asserting against real `setTimeout` ordering.
   */
  readonly sleep?: (ms: number) => Promise<void>;
}

export class RickpanelAdapter implements ProviderAdapter {
  readonly descriptor = DESCRIPTOR;
  readonly startsMutationsAtSend = true;

  private readonly readBackAttempts: number;
  private readonly readBackDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    options: RickpanelAdapterOptions = {},
    private readonly sessions?: ProviderBearerSessions,
  ) {
    this.readBackAttempts = options.readBackAttempts ?? READ_BACK_ATTEMPTS;
    this.readBackDelayMs = options.readBackDelayMs ?? READ_BACK_DELAY_MS;
    this.sleep =
      options.sleep ??
      ((ms: number) =>
        new Promise((resolve) => {
          setTimeout(resolve, ms);
        }));
  }

  supports(capability: ProviderCapability): boolean {
    return this.descriptor.capabilities.includes(capability);
  }

  private authenticate(target: ProviderTarget, http: ProviderHttpClient) {
    return authenticatedHttp(this.sessions, 'rickpanel', target, http, () =>
      exchangeRickpanelToken(target, (form) =>
        http.send({
          method: 'POST',
          effect: 'READ',
          path: TOKEN_PATH,
          body: { kind: 'form', value: form },
        }),
      ),
    );
  }

  async blockCategories(target: ProviderTarget, http: ProviderHttpClient) {
    const auth = await this.authenticate(target, http);
    if (!auth.ok) return auth;
    return requestRickpanelBlocks(
      auth,
      'api/subscription/categories',
      rickpanelBlockCategoriesSchema,
    );
  }

  async userBlocks(
    target: ProviderTarget,
    http: ProviderHttpClient,
    username: string,
    categories?: readonly string[],
  ) {
    assertSendableProviderUsername(username);
    const auth = await this.authenticate(target, http);
    if (!auth.ok) return auth;
    return requestRickpanelBlocks(
      auth,
      `${USER_PATH}/${encodeURIComponent(username)}/blocks`,
      rickpanelUserBlocksSchema,
      categories,
    );
  }

  async adminBlocks(
    target: ProviderTarget,
    http: ProviderHttpClient,
    categories?: readonly string[],
  ) {
    if (
      target.credentials.shape !== 'USERNAME_PASSWORD' ||
      target.credentials.username === '.' ||
      target.credentials.username === '..' ||
      target.credentials.username.includes('/')
    ) {
      return { ok: false, failure: 'UNSUPPORTED_CAPABILITY', status: null } as const;
    }
    const auth = await this.authenticate(target, http);
    if (!auth.ok) return auth;
    return requestRickpanelBlocks(
      auth,
      `api/admin/${encodeURIComponent(target.credentials.username)}/blocks`,
      rickpanelAdminBlocksSchema,
      categories,
    );
  }

  async probe(target: ProviderTarget, http: ProviderHttpClient): Promise<ProviderProbeOutcome> {
    const auth = await this.authenticate(target, http);
    if (!auth.ok) return auth;

    const system = await auth.http.send({
      method: 'GET',
      path: SYSTEM_PATH,
      headers: { authorization: `Bearer ${auth.token}` },
    });

    // From here the credentials are known good, so nothing below may report an
    // authentication failure: it would send an operator to replace a password
    // that just worked. A panel that authenticates and cannot describe itself is
    // DEGRADED, which is a different remedy from UNREACHABLE.
    if (!system.ok) return { ok: true, providerVersion: null, degraded: true };
    if (system.status < 200 || system.status >= 300) {
      return { ok: true, providerVersion: null, degraded: true };
    }
    const info = parseJson(system.bodyText);
    if (info === null) return { ok: true, providerVersion: null, degraded: true };

    return { ok: true, providerVersion: safeVersion(info['version']), degraded: false };
  }

  /**
   * Create one RickPanel user, and do not claim a delivery until one exists.
   *
   * The payload carries the four things RickPanel acts on, plus the fixed
   * `proxies` seed the panel refuses a create without — see
   * `RICKPANEL_CREATE_PROXY_SEED` for what that seed is and, more importantly, what
   * it is not. There is no `inbounds`: the document says it is ignored, and sending
   * a value a panel throws away would leave an operator believing they had
   * configured something. There is no `status` either — `OQ-RP-02` records that
   * the create is not documented to take one, and a suspend is its own PUT.
   *
   * The entitlement is sent exactly as the order froze it. A panel that refuses it
   * refuses the order: this method never drops a traffic cap, adds a day or
   * rewrites a plan to find a request the panel will take.
   *
   * `username` is sent although `UserCreate` does not declare it. That is not an
   * invention and the audit says why: the created user is addressed as
   * `/api/user/{username}` immediately afterwards and a duplicate name answers
   * 409, neither of which is possible for a name the caller did not choose.
   *
   * ## The shape of the call
   *
   *   2xx  -> read the user back. The 200 is an acknowledgement; the record is
   *           the delivery, and until it is readable there is nothing to send a
   *           customer.
   *   409  -> `PROVIDER_REFUSED`, and never adopted. The name is taken and a
   *           match on name cannot prove the account is ours — see the branch.
   *   400  -> `PROVIDER_REFUSED`. A rule was hit and will be hit again.
   *   403  -> `PROVIDER_REFUSED`. The admin account may not do this.
   *   429  -> `RATE_LIMITED`, which is neither of the above.
   *   else -> `PROVIDER_ERROR`, which is UNKNOWN for a create and reconciles.
   *           422 included, deliberately: nobody has captured what this panel
   *           answers a body it will not parse, and `OQ-RP-06` keeps it
   *           unclassified until somebody does. UNKNOWN costs a READ; a wrong
   *           `PROVIDER_REFUSED` could refund an account the customer holds.
   */
  async createUser(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    input: CreateProviderUserInput,
  ): Promise<ProviderUserOutcome> {
    /*
     * The last check between a bad name and somebody else's machine.
     *
     * `assertSendable`, not `assertNew`: this method is also reached by a
     * RECONCILE-driven retry re-sending the name a service row already carries.
     * It runs before authentication, so it costs no request.
     */
    assertSendableProviderUsername(input.username);

    const auth = await this.authenticate(target, http);
    if (!auth.ok) return auth;

    const payload: Record<string, unknown> = {
      username: input.username,
      // Epoch SECONDS. Zero is the panel's own "never expires", which is also
      // what `UNLIMITED_DURATION_DAYS` means, so the unlimited case needs no
      // branch and must not grow one.
      expire: input.expiresAt === null ? 0 : Math.floor(input.expiresAt.getTime() / 1000),
      data_limit: Number(input.volumeBytes ?? 0n),
      data_limit_reset_strategy: 'no_reset',
      proxies: RICKPANEL_CREATE_PROXY_SEED,
    };

    const created = await auth.http.send({
      method: 'POST',
      path: USER_PATH,
      headers: { authorization: `Bearer ${auth.token}` },
      body: { kind: 'json', value: payload },
    });
    if (!created.ok) return outcomeFromTransport(created);
    if (created.status === 429) return { ok: false, failure: 'RATE_LIMITED', status: 429 };

    if (created.status === 409) {
      /*
       * The name is taken, and this create does not get to decide by whom.
       *
       * It used to read the user back and ADOPT it when the panel returned one,
       * on the reasoning that a name we asked for and were refused must be one
       * our own earlier create had landed. Codex C2 (P1) on PR #58 showed both
       * halves of that wrong.
       *
       * It is unsafe. A panel answers for every user ITS ADMIN owns, not for
       * every user WE made, and those are different sets the moment an operator
       * points Nexa at a panel that already has customers on it — which
       * `docs/providers/rickpanel.md` describes as the ordinary way to adopt
       * one. Our reservations only know names Nexa issued, so a customer typing
       * a CUSTOM name that already exists there would have been handed that
       * account's subscription URL and told it was theirs: somebody else's
       * credentials, delivered to the wrong person, and the service marked
       * successful.
       *
       * And it is unnecessary, which is what makes refusing cost nothing. A
       * CREATE is re-issued only after a failure in `SAFE_TO_REPLAY_FAILURE_KINDS`
       * — unreachable, TLS, blocked, auth, rate-limited — and every one of those
       * means the panel did not read the request. When the panel MIGHT have
       * acted (a timeout, an unreadable body, a 5xx) the outcome is `UNKNOWN`,
       * the service goes to `UNRECONCILED`, and a READ settles it. So "our own
       * earlier create landed" cannot reach this line, and adoption belongs to
       * the reconciliation path that exists for it.
       *
       * `PROVIDER_REFUSED`: the panel read the request and refused it by a rule.
       * Terminal on the first attempt, and the order is refunded in that
       * transaction rather than retried against a name that will never be free.
       * The remedy is a different username, which is the customer's to choose.
       */
      return { ok: false, failure: 'PROVIDER_REFUSED', status: 409 };
    }

    if (created.status === 400 || created.status === 403) {
      /*
       * A decision, not a fault.
       *
       * "Your user limit applies, and your service can refuse a user that is too
       * short, that has a data limit, or that is on hold; a rejection answers
       * 400 saying which rule was hit." Every one of those will be decided the
       * same way at every attempt, and the body that says WHICH is deliberately
       * not read — it is text a third party chose, and `failureNote` keeps the
       * operations record to a closed vocabulary and a number.
       *
       * `PROVIDER_REFUSED` is non-retryable and safe to replay, so the operation
       * fails once, terminally, and the automatic refund runs in that
       * transaction. Five attempts over seven minutes against a rule is the
       * production incident, reached by a second path.
       */
      return { ok: false, failure: 'PROVIDER_REFUSED', status: created.status };
    }

    if (created.status < 200 || created.status >= 300) {
      // Nothing after a good token exchange may report an authentication
      // failure. `PROVIDER_ERROR` is UNKNOWN for a create and routes to a READ,
      // which is right: a 5xx may have committed the user before failing.
      return { ok: false, failure: 'PROVIDER_ERROR', status: created.status };
    }

    /*
     * THE 200 IS NOT THE DELIVERY.
     *
     * "The response returns before the nodes have the user." The create response
     * is therefore not read for a subscription at all — not even as a fallback —
     * because a URL taken from it would be a link this installation cannot show
     * exists. The authoritative record is what `GET /api/user/{username}`
     * returns, and that is what the customer's link comes from.
     */
    const readBack = await this.readBack(
      target,
      auth.http,
      auth.token,
      input.username,
      this.readBackAttempts,
    );
    if (!readBack.ok) {
      /*
       * THE CREATE WAS ACCEPTED, so no failure of the read after it may say "safe to
       * replay" (WP15 H1, `docs/wp15-provider-hardening-audit.md`).
       *
       * `readBack` reports a transport failure or a 429 in the kinds that mean "the
       * panel did not read the request" — true of the GET, and false of the POST that
       * just answered 2xx. Returned as they were, a lost read-back after a successful
       * create made the PROVISION `FAILED` and retried; the retry met the account this
       * create made, answered 409, was refused, and the order was refunded while the
       * account stayed on the panel with nobody holding it.
       *
       * `MALFORMED_RESPONSE`, as for "accepted, not readable yet" below: UNKNOWN for a
       * create, so the service goes to `UNRECONCILED` and a READ adopts the account.
       * A read-back failure that is already UNKNOWN (a timeout, a 5xx, an unreadable
       * body) keeps its own kind, which is the more useful thing to show an operator.
       */
      //
      // Every failure from here on carries `accepted`: the panel answered the create
      // itself with a success, which is the one provenance a later READ may adopt on
      // (WP15 G7). A 409 never reaches this point.
      return (SAFE_TO_REPLAY_FAILURE_KINDS as readonly string[]).includes(readBack.failure)
        ? { ok: false, failure: 'MALFORMED_RESPONSE', status: created.status, accepted: true }
        : { ...readBack, accepted: true };
    }
    if (!readBack.found) {
      /*
       * Accepted, and not readable yet.
       *
       * `MALFORMED_RESPONSE` rather than a retryable kind, and the difference
       * matters more than the name does. A retryable kind on a PROVISION means
       * the CREATE runs again, which is a second account the customer did not
       * buy. This kind is non-retryable and not safe to replay, so the operation
       * becomes `UNKNOWN`, the service becomes `UNRECONCILED`, and `RECONCILE` —
       * a READ — adopts the account as soon as it appears. That is what
       * "propagation is retryable" has to mean for a create: the READ repeats,
       * never the create.
       */
      return { ok: false, failure: 'MALFORMED_RESPONSE', status: created.status, accepted: true };
    }
    return this.delivered(target, readBack.record, created.status);
  }

  /** An adopted or created record, as a user outcome. */
  private delivered(
    target: ProviderServiceTarget,
    record: Record<string, unknown>,
    status: number,
  ): ProviderUserOutcome {
    const url = subscriptionFrom(target.baseUrl, record);
    if (url === null) {
      /*
       * The account exists and this installation cannot deliver it.
       *
       * UNKNOWN for a mutating call, which is right: something is there, nothing
       * may be created again, and a READ is what resolves it. Reporting success
       * with no link would mark a service DELIVERED that no customer received.
       * `delivered` is reached only after an accepted create, so this is provenance.
       */
      return { ok: false, failure: 'MALFORMED_RESPONSE', status, accepted: true };
    }
    return {
      ok: true,
      /*
       * RickPanel keys users by name and its record carries no separate id that
       * outlives a rename, exactly as Marzban's does not. The username IS the
       * identity, so there is no second one to report and inventing a value for
       * this column would be worse than a null.
       */
      providerUserId: null,
      delivery: { kind: 'SUBSCRIPTION_LINK', url },
      usage: usageFromUser(record),
    };
  }

  /**
   * Read one user, up to `attempts` times, with a wait between tries.
   *
   * The wait is skipped after the LAST attempt, so a three-attempt poll costs two
   * waits rather than three: a worker that slept after learning its answer would
   * be holding a customer's order open for nothing.
   *
   * A failure that is not a 404 stops the poll immediately. Repeating a call that
   * a panel is answering with a 500 is not a propagation delay, and treating it
   * as one would turn one fault into three.
   */
  private async readBack(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    token: string,
    username: string,
    attempts: number,
    purpose: ReadPurpose = 'DELIVERY',
  ): Promise<ReadBack> {
    let last: ReadBack = { ok: true, found: false };
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) await this.sleep(this.readBackDelayMs);
      const read = await http.send({
        method: 'GET',
        path: `${USER_PATH}/${encodeURIComponent(username)}`,
        headers: { authorization: `Bearer ${token}` },
      });
      if (!read.ok) return outcomeFromTransport(read);
      if (read.status === 429) return { ok: false, failure: 'RATE_LIMITED', status: 429 };
      if (read.status === 404) {
        last = { ok: true, found: false };
        continue;
      }
      if (read.status < 200 || read.status >= 300) {
        return { ok: false, failure: 'PROVIDER_ERROR', status: read.status };
      }
      const record = parseJson(read.bodyText);
      // RickPanel has no documented GET response schema. An omitted echo is
      // compatible with an addressed read, but a contradictory one can never
      // authorize delivery or adoption. Import requires a positive match.
      if (
        record === null ||
        (purpose !== 'USAGE' &&
          (purpose === 'EXISTING' || Object.hasOwn(record, 'username')) &&
          record['username'] !== username)
      ) {
        return { ok: false, failure: 'MALFORMED_RESPONSE', status: read.status };
      }
      return { ok: true, found: true, record };
    }
    return last;
  }

  /**
   * Whether this panel holds a user with that name.
   *
   * 404 is the one status that means ABSENT, and it means it because the request
   * was authenticated — the token exchange already succeeded, so this is the
   * panel answering a question it understood. The document adds a second reading
   * of the same code: "a user you do not own answers 404, the same as one that
   * does not exist". Both are "this installation may not have it", which is what
   * the caller acts on.
   *
   * Every other failure leaves this installation not knowing, which is never
   * reported as absence — that collapse is how a timeout becomes a duplicate.
   */
  async lookupUser(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    ref: ProviderUserRef,
  ): Promise<ProviderLookupOutcome> {
    return this.lookupByName(target, http, ref.username, 'DELIVERY');
  }

  async lookupExistingUser(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    username: string,
    options: { readonly withDelivery?: boolean } = {},
  ): Promise<ProviderLookupOutcome> {
    return this.lookupByName(target, http, username, 'EXISTING', options.withDelivery === true);
  }

  private async lookupByName(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    username: string,
    purpose: ReadPurpose,
    withDelivery = purpose === 'DELIVERY',
  ): Promise<ProviderLookupOutcome> {
    const auth = await this.authenticate(target, http);
    if (!auth.ok) return auth;

    // One attempt, not the create path's poll: a lookup asks what is true now.
    const read = await this.readBack(target, auth.http, auth.token, username, 1, purpose);
    if (!read.ok) return read;
    if (!read.found) return { ok: true, found: false };

    // The record is THERE and its usage cannot be read: a different fact from "not
    // found", and the detail is what lets an operator tell the two apart (G5).
    const matchesAccount =
      !Object.hasOwn(read.record, 'username') || read.record['username'] === username;
    const usage = readRecordUsage(read.record, {
      lastSeen: matchesAccount ? RICKPANEL_USAGE.lastSeen : 'NOT_READ',
      includeDisabled: true,
    });
    if (!usage.ok) {
      return { ok: false, failure: 'MALFORMED_RESPONSE', status: null, detail: usage.detail };
    }
    const url = withDelivery ? subscriptionFrom(target.baseUrl, read.record) : null;
    const accountStatus =
      purpose === 'EXISTING' ? observedAccountStatus(read.record['status']) : undefined;
    return {
      ok: true,
      found: true,
      providerUserId: null,
      /*
       * A user that exists with no readable subscription is still a user that
       * exists. Reported as NONE rather than refused, because the adoption this
       * read exists for must not be blocked by a delivery detail — an operator
       * can see the service, and re-delivery is its own retryable act.
       */
      delivery: url === null ? { kind: 'NONE' } : { kind: 'SUBSCRIPTION_LINK', url },
      usage: usage.usage,
      ...(accountStatus === undefined ? {} : { accountStatus }),
    };
  }

  /**
   * Stop this account serving, or start it serving again.
   *
   * ONE implementation for both: the panel has one route, `PUT /api/user/{username}`,
   * and "saving the user as disabled, limited or expired removes them from every
   * core; any other status pushes the change instead".
   *
   * The body carries the status and NOTHING else, and that is load-bearing rather
   * than minimalism. An omitted field is no change, but a present one is applied,
   * so sending `expire` or `data_limit` here would make a suspend silently
   * rewrite the customer's allowance. A suspend changes one thing.
   *
   * `proxies` is absent for a second reason on this panel: "an edit that would
   * leave a user with no proxies answers 400", so an empty object sent out of
   * habit is a refusal, and a populated one would be this adapter inventing a
   * configuration the panel says it chooses itself.
   */
  private async setStatus(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    ref: ProviderUserRef,
    status: 'active' | 'disabled',
  ): Promise<ProviderStateChangeOutcome> {
    const auth = await this.authenticate(target, http);
    if (!auth.ok) return auth;

    const changed = await auth.http.send({
      method: 'PUT',
      path: `${USER_PATH}/${encodeURIComponent(ref.username)}`,
      headers: { authorization: `Bearer ${auth.token}` },
      body: { kind: 'json', value: { status } },
    });
    if (!changed.ok) return outcomeFromTransport(changed);
    // A 404 after a good token exchange is a POSITIVE statement: the panel does
    // not have this account, or this admin may not see it. Either way the caller
    // acts on it differently from a failure.
    if (changed.status === 404) return { ok: true, found: false };
    if (changed.status === 429) return { ok: false, failure: 'RATE_LIMITED', status: 429 };
    if (changed.status === 400 || changed.status === 403) {
      /*
       * "Re-enabling a disabled user can hit your user limit; either answers 400
       * or 403 with the reason." A rule again, and one an operator fixes on their
       * own panel rather than by waiting.
       */
      return { ok: false, failure: 'PROVIDER_REFUSED', status: changed.status };
    }
    if (changed.status < 200 || changed.status >= 300) {
      return { ok: false, failure: 'PROVIDER_ERROR', status: changed.status };
    }
    const record = parseJson(changed.bodyText);
    if (record === null) {
      return { ok: false, failure: 'MALFORMED_RESPONSE', status: changed.status };
    }
    /*
     * The panel's own word for what the account is NOW, checked rather than
     * assumed. A 200 whose record does not carry the status that was asked for is
     * a panel doing something this adapter does not model, and reporting success
     * would be reporting a suspension that did not happen.
     */
    if (record['status'] !== status) {
      return { ok: false, failure: 'MALFORMED_RESPONSE', status: changed.status };
    }
    return { ok: true, found: true, usage: usageFromUser(record) };
  }

  /**
   * Make this account's allowance read as the plan says. `RENEW_USER`,
   * `ADD_VOLUME` and `ADD_TIME` over the one route that performs them.
   *
   * The body carries exactly the fields the plan sets. An omitted key is no
   * change on this panel, and a key set to something read back a moment ago would
   * turn a replay into a different request — which is the whole basis on which
   * these three are in `IDEMPOTENT_MUTATIONS`.
   *
   * There is deliberately no `status` and no call to `POST /api/user/{name}/reset`
   * anywhere in this adapter. A reset would clear the usage counter, and replayed
   * after the customer had consumed more it would destroy real evidence of
   * consumption.
   *
   * Worth knowing and deliberately not acted on: "raising `data_limit` or pushing
   * `expire` out on an active user gives that user their one-time emergency
   * top-up back". That is the panel's own feature, it is a consequence of the
   * renewal the customer bought, and nothing here tries to suppress or trigger it.
   */
  async applyAllowance(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    ref: ProviderUserRef,
    plan: ProviderAllowancePlan,
  ): Promise<ProviderStateChangeOutcome> {
    if (plan.expiresAt === null && plan.trafficLimitBytes === null) {
      // A caller defect, not a provider one — and refused rather than sent,
      // because a request that asks for nothing and answers 200 would be recorded
      // as a renewal that succeeded.
      return { ok: false, failure: 'PROVIDER_ERROR', status: null };
    }

    const auth = await this.authenticate(target, http);
    if (!auth.ok) return auth;

    const body: Record<string, unknown> = {};
    if (plan.expiresAt !== null) {
      body['expire'] = Math.floor(plan.expiresAt.getTime() / 1000);
    }
    if (plan.trafficLimitBytes !== null) {
      // `0` is what this installation stores for "no limit" and what the panel
      // reads as one. The two sentinels agree, so no branch is needed and none
      // must be added: a branch skipping the key for zero would leave an
      // unlimited renewal quietly keeping the old cap.
      body['data_limit'] = Number(plan.trafficLimitBytes);
    }

    const changed = await auth.http.send({
      method: 'PUT',
      path: `${USER_PATH}/${encodeURIComponent(ref.username)}`,
      headers: { authorization: `Bearer ${auth.token}` },
      body: { kind: 'json', value: body },
    });
    if (!changed.ok) return outcomeFromTransport(changed);
    if (changed.status === 404) return { ok: true, found: false };
    if (changed.status === 429) return { ok: false, failure: 'RATE_LIMITED', status: 429 };
    if (changed.status === 400 || changed.status === 403) {
      return { ok: false, failure: 'PROVIDER_REFUSED', status: changed.status };
    }
    if (changed.status < 200 || changed.status >= 300) {
      return { ok: false, failure: 'PROVIDER_ERROR', status: changed.status };
    }
    const record = parseJson(changed.bodyText);
    if (record === null) {
      return { ok: false, failure: 'MALFORMED_RESPONSE', status: changed.status };
    }
    // Read from the RESPONSE rather than inferred from the request: a 200 whose record
    // still holds the old expiry is a panel doing something this adapter does not model,
    // and reporting success would tell a customer their service was renewed when it was not.
    const applied = planApplied(record, plan);
    if (applied === 'MALFORMED') {
      return {
        ok: false,
        failure: 'MALFORMED_RESPONSE',
        status: changed.status,
        detail: 'VALUE_MALFORMED',
      };
    }
    if (applied === 'DIFFERENT') {
      return { ok: false, failure: 'MALFORMED_RESPONSE', status: changed.status };
    }
    return { ok: true, found: true, usage: usageFromUser(record) };
  }

  /** Disable one account. `DISABLE_USER`. */
  async suspendUser(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    ref: ProviderUserRef,
  ): Promise<ProviderStateChangeOutcome> {
    return this.setStatus(target, http, ref, 'disabled');
  }

  /** Re-enable one account. `ENABLE_USER`. */
  async resumeUser(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    ref: ProviderUserRef,
  ): Promise<ProviderStateChangeOutcome> {
    return this.setStatus(target, http, ref, 'active');
  }

  /**
   * Delete one account. `DELETE_USER`.
   *
   * The 404 here is a SUCCESS, and it is the only place in this adapter where a
   * 404 means the work is done rather than that something is missing. A delete
   * replayed after a lost answer finds nothing the second time, and "this account
   * is not on this panel" — the whole of what a terminate asks for — holds either
   * way.
   *
   * The 403 is this panel's own, and it is NOT a success: "your service may only
   * allow deleting expired users, and a refusal answers 403". The account is
   * still there. `PROVIDER_REFUSED` says so and stops the retry, because a rule
   * about expiry does not change in thirty seconds.
   *
   * There is no confirmation step here and there must not be one. The decision to
   * destroy a service is made in a surface, before an operation is ever planned;
   * an adapter that re-asked would be a second, weaker gate that looks like a
   * safeguard.
   */
  async terminateUser(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    ref: ProviderUserRef,
  ): Promise<ProviderRemovalOutcome> {
    const auth = await this.authenticate(target, http);
    if (!auth.ok) return auth;

    const removed = await auth.http.send({
      method: 'DELETE',
      path: `${USER_PATH}/${encodeURIComponent(ref.username)}`,
      headers: { authorization: `Bearer ${auth.token}` },
    });
    if (!removed.ok) return outcomeFromTransport(removed);
    if (removed.status === 404) return { ok: true, wasPresent: false };
    if (removed.status === 429) return { ok: false, failure: 'RATE_LIMITED', status: 429 };
    if (removed.status === 403) {
      return { ok: false, failure: 'PROVIDER_REFUSED', status: 403 };
    }
    if (removed.status < 200 || removed.status >= 300) {
      return { ok: false, failure: 'PROVIDER_ERROR', status: removed.status };
    }
    /*
     * The body is deliberately NOT parsed. Reading a confirmation sentence would
     * make a string load-bearing — a locale, a proxy that rewrites bodies, or an
     * upstream wording change would each turn a completed delete into a failure.
     * Preserve the manual 2xx outcome. Only the documented 200 is a completion
     * receipt for automated callers. A 202 may merely have queued the request.
     */
    return removed.status === 200
      ? { ok: true, wasPresent: true }
      : { ok: true, wasPresent: true, unconfirmedStatus: removed.status };
  }

  /**
   * A new subscription link, minted by the panel and PROVEN by reading it back.
   *
   * `docs/rickpanel-rotate-audit.md` D4 is the table this implements. In short: the
   * rotation call's answer decides whether a read is needed, and the READ decides
   * whether a rotation happened — never the call's status alone.
   *
   *   - an authentication failure, a 400/403 rule, and a 429 are returned as they
   *     are: the panel answered, and did nothing;
   *   - 404 is the panel saying it has no such account;
   *   - anything else — a 2xx, a 5xx, any transport failure, an unreadable answer —
   *     is followed by a read-back, and the link the panel holds NOW is compared with `previousUrl`.
   *     Different: rotated, whatever the call said. The same after a 2xx: the panel
   *     claimed a rotation it did not make, `MALFORMED_RESPONSE`. The same after an
   *     ambiguous answer: provably not rotated, and the original failure is returned
   *     so the retry machinery can try again.
   *
   * The link comes from the READ and is never assembled from the rotation response,
   * for the reason the create does not trust its response either. It is returned to
   * the executor and to nothing else: this method logs nothing, and the outcome shape
   * has nowhere to put a link except the one field that goes to the service row.
   */
  async rotateSubscription(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    ref: ProviderUserRef,
    previousUrl: string | null,
  ): Promise<ProviderRotationOutcome> {
    const auth = await this.authenticate(target, http);
    if (!auth.ok) return auth;

    const rotated = await auth.http.send({
      method: 'POST',
      path: `${USER_PATH}/${encodeURIComponent(ref.username)}/${REVOKE_SUBSCRIPTION_SUFFIX}`,
      headers: { authorization: `Bearer ${auth.token}` },
    });

    /*
     * What the rotation call alone can decide. Everything it cannot decide falls
     * through to the read, carrying the failure to return if the read proves nothing
     * changed.
     */
    let unresolved: ProviderFailureResult | null = null;
    if (!rotated.ok) {
      /*
       * EVERY transport failure is read back, including the kinds the contract calls
       * safe to replay. The client reports a socket that died after the request was
       * written as UNREACHABLE, so "never read" is not something this answer can
       * promise about a rotation. The read costs nothing when the panel really is
       * unreachable — it fails the same way, and that failure is what is returned.
       */
      unresolved = outcomeFromTransport(rotated);
    } else if (rotated.status === 404) {
      return { ok: true, found: false };
    } else if (rotated.status === 429) {
      return { ok: false, failure: 'RATE_LIMITED', status: 429 };
    } else if (rotated.status === 400 || rotated.status === 403) {
      // A rule the panel applied, and one it will apply again: terminal.
      return { ok: false, failure: 'PROVIDER_REFUSED', status: rotated.status };
    } else if (rotated.status < 200 || rotated.status >= 300) {
      unresolved = { ok: false, failure: 'PROVIDER_ERROR', status: rotated.status };
    }

    /*
     * The read that decides. Bounded like the create's, and stopping at the first read
     * whose link differs: the panel wrote a new token and may be a moment from serving
     * it, and a courtesy poll is cheaper than a retry that mints ANOTHER one.
     */
    for (let attempt = 0; attempt < this.readBackAttempts; attempt += 1) {
      if (attempt > 0) await this.sleep(this.readBackDelayMs);
      const read = await this.readBack(target, auth.http, auth.token, ref.username, 1);
      if (!read.ok) return unresolved ?? read;
      if (!read.found) return { ok: true, found: false };
      const current = subscriptionFrom(target.baseUrl, read.record);
      if (current === null) {
        return unresolved ?? { ok: false, failure: 'MALFORMED_RESPONSE', status: null };
      }
      if (current !== previousUrl) return { ok: true, found: true, subscriptionUrl: current };
    }
    /*
     * The panel still serves the link we already had.
     *
     * After an ambiguous answer that is the proof no rotation happened, and the
     * original failure goes back so a retry can make the first one. After a 2xx it is
     * a panel claiming a rotation it did not make — reported, never stored as a new
     * link, and never retried into a loop against a panel that will say yes again.
     */
    return (
      unresolved ?? {
        ok: false,
        failure: 'MALFORMED_RESPONSE',
        status: rotated.ok ? rotated.status : null,
      }
    );
  }

  /**
   * The panel's ready-made connection files for one user (Package E,
   * `docs/package-e-rickpanel-files-audit.md`).
   *
   * One authenticated `GET`, never repeated here: the document limits the bytes to once a
   * minute per user, so a second call inside that window is a 429 this adapter would
   * have caused. The answer is decoded and bounded by `parseSubscriptionFiles`; the
   * whole body is already bounded by the client's response cap, which an adapter cannot
   * widen. `meta_only` is never asked for — whether files exist is the descriptor's
   * answer, and a tap that wants them wants the bytes.
   *
   *   - 404 is `found: false`: "a user you do not own answers 404, the same as one that
   *     does not exist".
   *   - 429 carries `retryAfterMs` from `Retry-After`, or the documented minute.
   *   - a 2xx that is not a list of files is `MALFORMED_RESPONSE`, never an empty list.
   */
  async fetchSubscriptionFiles(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    ref: ProviderUserRef,
  ): Promise<ProviderSubscriptionFilesOutcome> {
    const auth = await this.authenticate(target, http);
    if (!auth.ok) return auth;

    const read = await auth.http.send({
      method: 'GET',
      path: `${USER_PATH}/${encodeURIComponent(ref.username)}/${SUBSCRIPTION_FILES_SUFFIX}`,
      headers: { authorization: `Bearer ${auth.token}` },
    });
    if (!read.ok) return outcomeFromTransport(read);
    if (read.status === 429) {
      return {
        ok: false,
        failure: 'RATE_LIMITED',
        status: 429,
        retryAfterMs: retryAfterMs(read.headers['retry-after']),
      };
    }
    if (read.status === 404) return { ok: true, found: false };
    if (read.status < 200 || read.status >= 300) return outcomeFromStatus(read.status);
    const parsed = parseSubscriptionFiles(read.bodyText);
    if (parsed === null) {
      return { ok: false, failure: 'MALFORMED_RESPONSE', status: read.status };
    }
    return { ok: true, found: true, files: parsed.files, failed: parsed.failed };
  }

  /** One user's traffic. A read, so a failure is never `UNKNOWN`. */
  async readUsage(
    target: ProviderServiceTarget,
    http: ProviderHttpClient,
    ref: ProviderUserRef,
  ): Promise<ProviderUsageOutcome> {
    const found = await this.lookupByName(target, http, ref.username, 'USAGE');
    if (!found.ok) return found;
    if (!found.found) {
      // A service Nexa believes is ACTIVE whose account is gone from the panel is
      // a real divergence an operator has to see. Zero bytes used is what a brand
      // new account looks like, so reporting that instead would hide it.
      return { ok: false, failure: 'PROVIDER_ERROR', status: null };
    }
    if (found.usage === null) return { ok: false, failure: 'MALFORMED_RESPONSE', status: null };
    return { ok: true, usage: found.usage };
  }
}
