/**
 * The error taxonomy.
 *
 * Every failure carries a stable machine code. Both the Telegram surface and
 * the HTTP surface map from these codes, so one failure reads the same way in
 * both places — which is precisely what the legacy system's `کد خطا : 0`
 * (indistinguishable DNS, timeout, auth and HTTP failures) does not do.
 *
 * `catch {}` fails the build. A caught error is either handled or rethrown as
 * a typed error from this taxonomy.
 */

export const ERROR_KINDS = [
  'VALIDATION',
  'NOT_FOUND',
  'CONFLICT',
  'PERMISSION_DENIED',
  'UNAUTHENTICATED',
  'PRECONDITION_FAILED',
  'RATE_LIMITED',
  'UPSTREAM_UNAVAILABLE',
  'UPSTREAM_REJECTED',
  'TIMEOUT',
  'CONFIGURATION',
  'INTERNAL',
] as const;
export type ErrorKind = (typeof ERROR_KINDS)[number];

/** HTTP status per kind. Surfaces map from the kind, never from the message. */
export const ERROR_KIND_HTTP_STATUS: Readonly<Record<ErrorKind, number>> = {
  VALIDATION: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PERMISSION_DENIED: 403,
  UNAUTHENTICATED: 401,
  PRECONDITION_FAILED: 412,
  RATE_LIMITED: 429,
  UPSTREAM_UNAVAILABLE: 502,
  UPSTREAM_REJECTED: 502,
  TIMEOUT: 504,
  CONFIGURATION: 500,
  INTERNAL: 500,
};

export interface NexaErrorOptions {
  readonly kind: ErrorKind;
  readonly code: string;
  readonly message: string;
  /** Structured, non-sensitive context. Never put a credential here. */
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
  /** True when a retry with the same input could plausibly succeed. */
  readonly retryable?: boolean;
}

export class NexaError extends Error {
  readonly kind: ErrorKind;
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>>;
  readonly retryable: boolean;

  constructor(options: NexaErrorOptions) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'NexaError';
    this.kind = options.kind;
    this.code = options.code;
    this.details = options.details ?? {};
    this.retryable = options.retryable ?? DEFAULT_RETRYABLE.has(options.kind);
  }

  get httpStatus(): number {
    return ERROR_KIND_HTTP_STATUS[this.kind];
  }

  toJSON(): Record<string, unknown> {
    return {
      kind: this.kind,
      code: this.code,
      message: this.message,
      details: this.details,
      retryable: this.retryable,
    };
  }
}

const DEFAULT_RETRYABLE = new Set<ErrorKind>(['RATE_LIMITED', 'UPSTREAM_UNAVAILABLE', 'TIMEOUT']);

export function isNexaError(value: unknown): value is NexaError {
  return value instanceof NexaError;
}

/** Frequently used constructors, so call sites stay short and codes stay stable. */
export const errors = {
  validation: (code: string, message: string, details?: Record<string, unknown>) =>
    new NexaError({ kind: 'VALIDATION', code, message, ...(details ? { details } : {}) }),
  notFound: (code: string, message: string, details?: Record<string, unknown>) =>
    new NexaError({ kind: 'NOT_FOUND', code, message, ...(details ? { details } : {}) }),
  conflict: (code: string, message: string, details?: Record<string, unknown>) =>
    new NexaError({ kind: 'CONFLICT', code, message, ...(details ? { details } : {}) }),
  permissionDenied: (code: string, message: string, details?: Record<string, unknown>) =>
    new NexaError({ kind: 'PERMISSION_DENIED', code, message, ...(details ? { details } : {}) }),
  unauthenticated: (code: string, message: string) =>
    new NexaError({ kind: 'UNAUTHENTICATED', code, message }),
  /**
   * The request is well-formed and the thing it asks for is not currently
   * possible — an archived panel being edited, say. Distinct from CONFLICT,
   * which means somebody else changed the state underneath you: retrying a
   * conflict after re-reading can succeed, while retrying this cannot until
   * the precondition itself is changed.
   */
  preconditionFailed: (code: string, message: string, details?: Record<string, unknown>) =>
    new NexaError({ kind: 'PRECONDITION_FAILED', code, message, ...(details ? { details } : {}) }),
  configuration: (code: string, message: string, details?: Record<string, unknown>) =>
    new NexaError({ kind: 'CONFIGURATION', code, message, ...(details ? { details } : {}) }),
  internal: (code: string, message: string, cause?: unknown) =>
    new NexaError({ kind: 'INTERNAL', code, message, ...(cause !== undefined ? { cause } : {}) }),
} as const;

/** Codes emitted by the Phase 0 foundation itself. */
export const PLATFORM_ERROR_CODES = {
  TENANT_CONTEXT_MISSING: 'platform.tenant_context_missing',
  TENANT_NOT_FOUND: 'platform.tenant_not_found',
  PERMISSION_DENIED: 'platform.permission_denied',
  IDEMPOTENCY_PAYLOAD_MISMATCH: 'platform.idempotency_payload_mismatch',
  /** Another request holding the same idempotency key committed first. */
  IDEMPOTENCY_IN_FLIGHT: 'platform.idempotency_in_flight',
  UNKNOWN_EVENT_TYPE: 'platform.unknown_event_type',
  CONFIG_INVALID: 'platform.config_invalid',
  /**
   * Authenticated decryption failed. ONE code for every cause.
   *
   * A wrong tenant, a wrong row, a wrong purpose, a flipped ciphertext bit and
   * an edited authentication tag are indistinguishable at the cryptographic
   * boundary, and they must stay that way: a code that said WHICH
   * authenticated field was wrong would be an oracle an attacker could query
   * one field at a time. The audit trail records the attempt; the caller is
   * told only that it failed.
   */
  SECRET_AUTH_FAILED: 'platform.secret_auth_failed',
  /** The envelope names a key this installation does not hold. */
  SECRET_KEY_UNKNOWN: 'platform.secret_key_unknown',
  /** The envelope version is not one this release can read. */
  SECRET_VERSION_UNSUPPORTED: 'platform.secret_version_unsupported',
  /**
   * The stored key id disagrees with the key id inside the envelope.
   *
   * Distinct from an authentication failure because it is not a cryptographic
   * outcome — it is a bookkeeping contradiction, and it matters operationally:
   * key retirement counts dependencies using the COLUMN, so a row whose column
   * lies could let a key be retired while a ciphertext still needs it.
   */
  SECRET_KEY_ID_MISMATCH: 'platform.secret_key_id_mismatch',
  TELEGRAM_BAD_SECRET_TOKEN: 'telegram.bad_secret_token',

  /*
   * The fresh-install bot bootstrap. SEVEN codes, and the split is the point:
   * each one has a DIFFERENT remedy, and collapsing them would tell an operator
   * standing at a half-finished install to try the same thing seven times.
   */

  /**
   * Telegram rejected the token. `getMe` answered, and its answer was no.
   *
   * Distinct from `TELEGRAM_BOOTSTRAP_UNREACHABLE` because the remedy is a new
   * token from BotFather rather than waiting: an installation that cannot reach
   * Telegram at all has a network to fix, and one holding a revoked token has a
   * credential to replace. Telling an operator to check their DNS when the token
   * is wrong is how an install stalls for an afternoon.
   */
  TELEGRAM_BOOTSTRAP_TOKEN_REJECTED: 'telegram.bootstrap_token_rejected',

  /**
   * Telegram could not be reached, or answered in a way that says try again.
   *
   * A timeout, a 5xx, a 429, an unreadable 2xx. The bot instance may well be
   * written already — see ADR-0029 decision 4 — so this is the code that means
   * "rerun this step", not "the install failed".
   */
  TELEGRAM_BOOTSTRAP_UNREACHABLE: 'telegram.bootstrap_unreachable',

  /**
   * The token names a DIFFERENT bot than the one this installation already has.
   *
   * Refused rather than applied, and never automatically resolved. Repointing an
   * installation at another bot leaves every stored `telegram_user_id` attached
   * to conversations that bot has never had, and every stored `chat_id`
   * addressed to a bot that cannot send to it. ADR-0029 decision 3 records the
   * reasoning; the check is on `telegram_bot_id`, because a username can be
   * changed in BotFather and a numeric id cannot.
   */
  TELEGRAM_BOOTSTRAP_DIFFERENT_BOT: 'telegram.bootstrap_different_bot',

  /**
   * This Telegram bot is already bound to ANOTHER tenant on this installation.
   *
   * Distinct from `TELEGRAM_BOOTSTRAP_DIFFERENT_BOT`, which is the same question
   * asked of one row: there the supplied token names a bot this tenant is not
   * bound to; here the token is fine and the BOT is already somebody else's.
   * Different remedy, so a different code.
   *
   * Telegram keeps one webhook per bot, so a second binding does not coexist with
   * the first — it MOVES the delivery, and the first installation goes on
   * reporting `ready` for a URL that receives nothing. `bot_instances_username_key`
   * looked like it prevented this and does not: a username is changed in BotFather
   * at will, and the stored copy goes stale the moment it is. The rule is the
   * partial unique index on `telegram_bot_id`; this is how it reaches an operator.
   */
  TELEGRAM_BOOTSTRAP_BOT_ALREADY_BOUND: 'telegram.bootstrap_bot_already_bound',

  /**
   * Another bot instance on this installation still stores that username.
   *
   * Its own code rather than a widening of the one above, and
   * `rethrowAlreadyBound` argued this before the code existed: answering
   * "already bound to another tenant" for a username collision "would be a
   * confident wrong answer about a genuinely different mistake".
   *
   * It IS a different mistake. `bot_instances_username_key` is not the identity
   * — a username is changed in BotFather at will and the stored copy goes stale
   * the moment it is — so this fires when a bot takes a name another row is
   * still holding, which is usually a rename nobody reconciled rather than one
   * bot bound twice. Until now it had no translation at all and surfaced as a
   * raw PostgreSQL 23505 (`OQ-TG-04` item 10).
   */
  TELEGRAM_BOOTSTRAP_USERNAME_TAKEN: 'telegram.bootstrap_username_taken',

  /**
   * The configured Telegram API base answered, and what came back is not a bot.
   *
   * The shape a wrong `TELEGRAM_API_BASE_URL` produces: a 2xx that parsed and does
   * not carry a numeric id and a username. `telegramGetMe` has always separated it
   * — `telegram.rejected.getme_shape` rather than `telegram.rejected.401` — and the
   * bootstrap gateway collapsed both into one rejection, so the operator was told
   * Telegram had refused their token and sent to BotFather to reissue a credential
   * that is fine (`OQ-TG-04` items 6 and 7).
   *
   * Distinct from `TELEGRAM_BOOTSTRAP_TOKEN_REJECTED` for the reason that code's
   * own docblock gives about `_UNREACHABLE`: a configuration change and a new
   * credential are not interchangeable remedies, and guessing between them is how
   * an install stalls for an afternoon.
   */
  TELEGRAM_BOOTSTRAP_API_BASE_INVALID: 'telegram.bootstrap_api_base_invalid',

  /**
   * The webhook could not be registered, though the bot instance is written.
   *
   * The one outcome that is deliberately NOT fatal to an install: DNS that has
   * not propagated and a certificate not yet issued both land here, and both are
   * fixed by waiting and rerunning rather than by undoing anything.
   *
   * TRANSIENT ONLY, which is what the code below exists to make true. It used to
   * carry both halves of `WebhookRegistration`, so a URL Telegram had LOOKED AT
   * and refused shared this code — and its one sentence, "rerun the installer to
   * retry the registration" — with the case that waiting actually fixes.
   */
  TELEGRAM_BOOTSTRAP_WEBHOOK_FAILED: 'telegram.bootstrap_webhook_failed',

  /**
   * Telegram looked at the webhook URL and refused it.
   *
   * Not https, a port it does not accept, a name it cannot resolve. An unchanged
   * rerun submits the same URL and is refused identically, which is why this is
   * not `_WEBHOOK_FAILED` (`OQ-TG-04` item 8): one remedy is to wait and the
   * other is to change something, and an operator cannot tell which they have
   * from a code that means both.
   *
   * Nothing is undone by it either. The bot instance and its encrypted token are
   * stored and correct; what is wrong is the URL they were registered against.
   */
  TELEGRAM_BOOTSTRAP_WEBHOOK_REFUSED: 'telegram.bootstrap_webhook_refused',

  /**
   * A backup archive failed authenticated decryption. ONE code, as above.
   *
   * Same argument as `SECRET_AUTH_FAILED`, and it needs restating because an
   * archive is a file somebody can hold: a wrong key, a modified byte, a
   * truncated download and an edited header are indistinguishable at the AEAD
   * boundary and must stay that way. A code that named which of the four had
   * failed would let whoever holds the archive tell how close their guess was.
   */
  BACKUP_ARCHIVE_AUTH_FAILED: 'backup.archive_auth_failed',
  /**
   * The archive is not readable AS AN ARCHIVE: wrong magic, an implausible
   * length, a future format version, a header that is not JSON.
   *
   * Deliberately NOT an authentication failure. Nothing has been decrypted at
   * this point and nothing has been trusted; a restore tool needs to be able to
   * say "this is not a Nexa backup" without implying it tried a key against it.
   */
  BACKUP_ARCHIVE_MALFORMED: 'backup.archive_malformed',
  /**
   * The archive decrypted, and the bytes that came out are not the bytes that
   * went in.
   *
   * Distinct from an authentication failure because it means something on OUR
   * side of the AEAD is wrong — the tag verified, so the ciphertext is intact.
   * It is also the check that stays meaningful years later, when the only thing
   * anyone has is a file and a manifest.
   */
  BACKUP_CHECKSUM_MISMATCH: 'backup.checksum_mismatch',
  /**
   * A real `pg_restore` into a real empty database did not produce a database.
   *
   * The stage that makes this a backup rather than a file. A run that reaches
   * it and fails deletes its archive rather than delivering it: an archive
   * nobody can restore is worse than none, because its existence stops somebody
   * looking for a real one.
   */
  BACKUP_VERIFICATION_FAILED: 'backup.verification_failed',
  /** `pg_dump`, `pg_restore` or `psql` could not be run, or did not succeed. */
  BACKUP_TOOL_FAILED: 'backup.tool_failed',
  /**
   * A backup tool (7-Zip, `pg_dump`) was ended by a signal it did not choose — SIGKILL, or exit
   * 137 — which on a small host is the kernel's out-of-memory killer. Distinct from
   * `BACKUP_TOOL_FAILED` because the remedy and the retry rule differ: a tool that failed may
   * succeed next tick, one the kernel killed for memory will be killed again at the same size,
   * so the scheduler does not start another run for an hour (and the card says «حافظه»).
   */
  BACKUP_TOOL_OOM_KILLED: 'backup.tool_oom_killed',
  /**
   * `pg_dump` ran past the dump watchdog (`BACKUP_DUMP_TIMEOUT_MS`, sized from the database's
   * size) and was killed with everything it started. Distinct from `BACKUP_TOOL_FAILED`
   * because a dump that never ends is a different fault from one that exits non-zero: the
   * run's failure text says what its PostgreSQL session was waiting on when it was stopped
   * (a lock, and who held it, or the client not reading), which is what an operator acts on.
   */
  BACKUP_DUMP_TIMEOUT: 'backup.dump_timeout',
  /**
   * `pg_dump` could not take its ACCESS SHARE lock on a table within `--lock-wait-timeout`:
   * another session held a conflicting (ACCESS EXCLUSIVE) lock — a TRUNCATE, DROP, ALTER,
   * VACUUM FULL or a migration. The dump fails fast with the table and the holder recorded
   * instead of waiting behind it for as long as it holds the lock.
   */
  BACKUP_DUMP_LOCK_TIMEOUT: 'backup.dump_lock_timeout',
  /**
   * The host had less free memory than the lowest 7-Zip compression level needs, so 7-Zip was
   * NOT started. Refused before spawning: a tool started with too little memory is killed by
   * the kernel part-way, which costs the whole dump and may take another process with it.
   */
  BACKUP_MEMORY_INSUFFICIENT: 'backup.memory_insufficient',
  /**
   * The backup volume had less free space than the run's estimate (dump plus archive plus the
   * verification's copy, plus headroom), so the run was refused BEFORE the dump started. A
   * dump started on a nearly full disk fails 30 seconds in and leaves a multi-gigabyte
   * fragment behind, which is how a full volume stayed full (Round 8, B3).
   */
  BACKUP_DISK_INSUFFICIENT: 'backup.disk_insufficient',
  /**
   * The backup archive password is stored and does not decrypt (NEXA-FIX-RESTORE-SECRETS
   * §2.7): its ciphertext fails authentication or names a key this installation does not hold.
   * The run is refused before the dump with the owner's reason, not the generic decrypt text,
   * because the remedy is to re-enter the password in «بکاپ و بازیابی».
   */
  BACKUP_PASSWORD_UNREADABLE: 'backup.password_unreadable',
  /**
   * A restore was aimed at the database this installation is running on.
   *
   * The one refusal here that exists to prevent a catastrophe rather than to
   * report one. A restore overwrites; there is no default target, and the live
   * one is refused even when named explicitly.
   */
  BACKUP_UNSAFE_RESTORE_TARGET: 'backup.unsafe_restore_target',
  /** A run finished and its own row could not be read back. */
  BACKUP_RUN_MISSING: 'backup.run_missing',
  /**
   * ADR-0039 F1: the installation's backup and recovery were asked for from a scope that is
   * not the installation tenant's (a hosted or reseller bot's Web Admin). Not-found, never
   * permission-denied: a denial for something that exists elsewhere is itself a disclosure.
   */
  BACKUP_INSTALLATION_ONLY: 'backup.installation_only',
  /**
   * A backup could not take the installation's lock.
   *
   * NOT the ordinary busy answer — that is a return value, because one backup
   * at a time is the invariant working rather than a failure. This is the
   * narrow race where the holder released the lock between our INSERT losing
   * and our reading who won, so there is no holder to name and inventing one
   * would be worse than saying so.
   */
  BACKUP_ALREADY_RUNNING: 'backup.already_running',
  /**
   * NEXA-BACKUP-DELIVERY: «ارسال دوبارهٔ بخش‌های نرسیده» was asked of a run that cannot be
   * re-delivered — still running, not verified, or kept on this server by design (a Mirza
   * import's backup, a server-move member). A run whose archive is gone is
   * `backup.run_missing`; one already delivered in full answers `DELIVERED`.
   */
  BACKUP_NOT_REDELIVERABLE: 'backup.not_redeliverable',
  /** E4: a backup password that 7-Zip could not be handed on one line (a control character). */
  BACKUP_ARCHIVE_PASSWORD_INVALID: 'backup.archive_password_invalid',
  /** E4: the account-password step-up for setting the backup password was not accepted. */
  /** E1: compaction needs a completed import and none in flight. */
  LEGACY_COMPACTION_UNAVAILABLE: 'legacy_compaction.unavailable',
  /** E1: the typed confirmation was not the phrase. */
  LEGACY_COMPACTION_PHRASE_INVALID: 'legacy_compaction.phrase_invalid',
  /** E1: a compaction is already running, or has completed (it is one-time). */
  LEGACY_COMPACTION_ACTIVE: 'legacy_compaction.active',
  BACKUP_ARCHIVE_PASSWORD_REAUTHENTICATION_FAILED:
    'backup.archive_password_reauthentication_failed',

  /**
   * A recovery refused something, and the response says only which class.
   *
   * ONE code at the HTTP boundary, with the specific `RECOVERY_FAILURE_CODES`
   * value on the recovery ROW where an authenticated operator reads it beside
   * the request it belongs to. The split matters because these endpoints are the
   * ones somebody probes: a distinct HTTP code per cause would let a caller
   * holding an archive learn, one request at a time, whether it was the key, the
   * format or the checksum that stopped them — which is the oracle
   * `BACKUP_ARCHIVE_AUTH_FAILED` exists to avoid, rebuilt at a different layer.
   */
  RECOVERY_REFUSED: 'recovery.refused',
  /**
   * A destructive recovery already holds the installation.
   *
   * A CONFLICT, not a validation error: the caller did nothing wrong, and one
   * destructive recovery at a time is the invariant working rather than a
   * failure. Raised from the partial unique index, so it is true across
   * processes and replicas.
   */
  RECOVERY_ALREADY_ACTIVE: 'recovery.already_active',
  /**
   * A Mirza `.nxpkg` import is APPROVED or APPLYING on this installation: a restore cannot be
   * confirmed until it finishes (Phase 7 — a migration is a restore from the operator's view,
   * and the two are mutually exclusive). A CONFLICT: retry once the import is done.
   */
  RECOVERY_LEGACY_MIGRATION_ACTIVE: 'recovery.legacy_migration_active',
  /**
   * The installation is refusing new durable writes while a recovery runs.
   *
   * Deliberately distinguishable from a stopped tenant. An operator who saw
   * "this tenant is not accepting work" during a restore would go and look at
   * the tenant, which is the one place the answer is not.
   */
  RECOVERY_QUIESCED: 'recovery.quiesced',
  /**
   * The typed confirmation is missing, wrong, expired, for another artifact, or
   * has already been spent.
   *
   * One code for all five. The differences are useful to an operator reading
   * their own recovery row, and to nobody else.
   */
  RECOVERY_CONFIRMATION_INVALID: 'recovery.confirmation_invalid',

  /**
   * R12 F2: one client address sent more anonymous requests (health probes, the payment
   * return, the sign-in form) in the current minute than this installation answers. Nothing
   * was done; `details.retryAfterSeconds` says when the window ends.
   */
  REQUEST_RATE_LIMITED: 'platform.request_rate_limited',
} as const;

/**
 * Codes emitted by identity, authentication and authorization.
 *
 * `AUTH_INVALID_CREDENTIALS` is deliberately the ONLY code a failed login can
 * produce. Unknown username, wrong password and disabled account all map to it,
 * so the response is not an account oracle; the audit row records which it was.
 */
export const IDENTITY_ERROR_CODES = {
  AUTH_INVALID_CREDENTIALS: 'auth.invalid_credentials',
  AUTH_RATE_LIMITED: 'auth.rate_limited',
  // One code for every way a session fails to authenticate: unknown, revoked,
  // expired. `auth.session_expired` used to sit here beside it and was emitted
  // by nothing — which was the only thing keeping it honest, because telling a
  // caller a session EXPIRED tells them it existed, and this block's whole
  // point is that the response is not an account oracle.
  AUTH_SESSION_INVALID: 'auth.session_invalid',
  /**
   * The session is fine; the INSTALLATION is paused.
   *
   * Distinct from `auth.session_invalid` because the two call for opposite
   * responses from a client: an invalid session means sign in again, a stopped
   * tenant means wait. Collapsing them showed an operator holding a perfectly
   * good cookie a sign-in form during every maintenance window, and invited
   * them to authenticate their way out of something authentication cannot fix.
   *
   * Not an oracle: it is only ever returned to a caller who already presented a
   * valid session, and it discloses that an installation they can already reach
   * is paused. The LOGIN path stays generic, and still reports this as the one
   * indistinguishable credential failure.
   */
  AUTH_TENANT_SUSPENDED: 'auth.tenant_suspended',
  AUTH_REQUIRED: 'auth.required',
  AUTH_ORIGIN_REJECTED: 'auth.origin_rejected',
  ADMIN_NOT_FOUND: 'admin.not_found',
  ADMIN_USERNAME_TAKEN: 'admin.username_taken',
  ADMIN_TELEGRAM_ID_TAKEN: 'admin.telegram_id_taken',
  ADMIN_SELF_MODIFICATION: 'admin.self_modification_denied',
  ADMIN_LAST_OWNER: 'admin.last_owner_protected',
  ADMIN_PRIVILEGE_ESCALATION: 'admin.privilege_escalation_denied',
  /** W16: an owner holds everything by definition; no override may add to or cut from it. */
  OVERRIDE_EXPIRY_INVALID: 'admin.override_expiry_invalid',
  ADMIN_OWNER_OVERRIDE_REFUSED: 'admin.owner_override_refused',
  ADMIN_PASSWORD_REUSED: 'admin.password_reused',
  ADMIN_PASSWORD_STALE: 'admin.password_stale',
  ROLE_NOT_FOUND: 'role.not_found',
  /*
   * Phase D3 — role management. `role.immutable` is the owner role (and a system role's
   * key or deletion); `role.in_use` is a delete of a role somebody still holds;
   * `role.permissions_incoherent` is an action stored without the read it needs
   * (`PERMISSION_REQUIRES`); `role.version_conflict` is an edit made from a stale read;
   * `role.confirmation_required` is a CRITICAL change without the typed role key.
   */
  ROLE_KEY_TAKEN: 'role.key_taken',
  ROLE_IMMUTABLE: 'role.immutable',
  ROLE_IN_USE: 'role.in_use',
  ROLE_PERMISSIONS_INCOHERENT: 'role.permissions_incoherent',
  ROLE_UNKNOWN_PERMISSION: 'role.unknown_permission',
  ROLE_VERSION_CONFLICT: 'role.version_conflict',
  ROLE_CONFIRMATION_REQUIRED: 'role.confirmation_required',
  BOOTSTRAP_ALREADY_DONE: 'bootstrap.already_completed',
  /*
   * Phase D2 — the second factor.
   *
   * `auth.second_factor_required` is what the password-only `login` reports for an
   * account whose sign-in owes a second factor; the HTTP surface never sees it, because
   * it calls the method that returns the challenge instead.
   *
   * `auth.second_factor_invalid` is the ONE failure a wrong, replayed, expired or
   * already-used code produces, for the reason `auth.invalid_credentials` is one code:
   * telling a guesser that a code was right but replayed tells them it was right.
   *
   * `auth.challenge_invalid` means the password step has to be repeated: the challenge
   * is unknown, expired, spent, or out of guesses.
   */
  AUTH_SECOND_FACTOR_REQUIRED: 'auth.second_factor_required',
  AUTH_SECOND_FACTOR_INVALID: 'auth.second_factor_invalid',
  AUTH_CHALLENGE_INVALID: 'auth.challenge_invalid',
  /*
   * Phase D2 review: a STEP-UP (the actor re-proving who they are for one sensitive
   * act) failed — wrong password, or a wrong, replayed or used code. One code for all of
   * them, a VALIDATION kind so a failed step-up does not sign the operator out of the
   * page. `auth.step_up_factor_required` says only that THIS actor's own factor is on and
   * no code was sent, so the page can ask for one.
   */
  AUTH_STEP_UP_FAILED: 'auth.step_up_failed',
  /**
   * W16: the act needs the operator's own password (and code, when their two-step sign-in is
   * on) and none was sent. Nothing was done; the page asks and sends the same command again.
   */
  AUTH_STEP_UP_REQUIRED: 'auth.step_up_required',
  AUTH_STEP_UP_FACTOR_REQUIRED: 'auth.step_up_factor_required',
  ADMIN_SECOND_FACTOR_ACTIVE: 'admin.second_factor_already_active',
  ADMIN_SECOND_FACTOR_NOT_ACTIVE: 'admin.second_factor_not_active',
  /** Activation with no enrolment waiting, or one older than `TOTP_ENROLMENT_TTL_SECONDS`. */
  ADMIN_SECOND_FACTOR_NOT_PENDING: 'admin.second_factor_not_pending',
  /** A session id that is not one of the caller's own. Another admin's reads the same. */
  ADMIN_SESSION_NOT_FOUND: 'admin.session_not_found',
  /**
   * Phase 6B «ورود به پنل» (ADR-0039 § 9 refinement 3): the installation owner, acting inside
   * a hosted tenant through an entered session, tried to seal a new secret (the bot token,
   * panel, gateway or support-AI credentials, a second factor, …) or change an account's
   * own security. Every secret writer refuses it; a permission alone could not.
   */
  IMPERSONATION_FORBIDDEN: 'identity.impersonation_forbidden',
} as const;

/**
 * Codes emitted by the control plane — templates, settings, feature flags,
 * notifications and the operational-event surface.
 *
 * `VERSION_CONFLICT` is the one worth reading twice. It is returned when a write
 * carried an expectation about the row it was replacing and the row had already
 * moved. It is NOT an error the client should retry blindly: the change was
 * built on state that is now stale, so the correct response is to re-read and
 * decide again. The legacy alternative is that the second save silently
 * discards the first, with nothing anywhere to notice it by.
 */
export const CONTROL_ERROR_CODES = {
  UNKNOWN_KEY: 'control.unknown_key',
  INVALID_VALUE: 'control.invalid_value',
  REPORT_BUSY: 'control.report_busy',
  VERSION_CONFLICT: 'control.version_conflict',
  APPEARANCE_REVIEW_SESSION_CHANGED: 'control.appearance_review_session_changed',
  /** A template body that would ship a broken message to customers. */
  TEMPLATE_INVALID: 'control.template_invalid',
  /** A revert with nothing to revert: this tenant has no override of the key. */
  TEMPLATE_NOT_OVERRIDDEN: 'control.template_not_overridden',
  /** A notification asked for with no destination configured. */
  DESTINATION_NOT_CONFIGURED: 'control.destination_not_configured',
  NOTIFICATION_NOT_FOUND: 'control.notification_not_found',
  /**
   * Round T: no main-menu revision with this id in this tenant. Another tenant's revision
   * is answered the same way, so the id is not an oracle for which revisions exist.
   */
  MAIN_MENU_REVISION_NOT_FOUND: 'control.main_menu_revision_not_found',
  /**
   * An idempotency record names a notification that no longer exists.
   *
   * Distinct from NOT_FOUND on purpose. That one answers "no such notification
   * in this tenant" to somebody who asked for one; this one says a COMPLETED
   * command's record points at nothing, which is a corrupt store rather than a
   * bad request, and a client that could not tell them apart would retry the
   * one that cannot succeed.
   */
  NOTIFICATION_RECORD_ORPHANED: 'control.notification_record_orphaned',

  // --- WP-A10: client apps and connection guides ------------------------------------
  /** No client app entry with this id in this tenant. Another tenant's is answered the same way. */
  CLIENT_APP_NOT_FOUND: 'control.client_app_not_found',
  /** The entry moved since the client read it. Carries the current version. */
  CLIENT_APP_VERSION_CONFLICT: 'control.client_app_version_conflict',
  /** The tenant already holds `CLIENT_APP_MAX_ENTRIES`. */
  CLIENT_APP_LIMIT: 'control.client_app_limit',
  /**
   * UX Batch 01 item 6: a video can be sent from Telegram only by an administrator whose
   * account is bound to a Telegram id (`admins.telegram_user_id`) — that binding is how the
   * bot knows the video is theirs. Refused before any prompt is opened.
   */
  CLIENT_APP_VIDEO_TELEGRAM_UNLINKED: 'control.client_app_video_telegram_unlinked',
  /** The bot named is not one of this tenant's ACTIVE bots. */
  CLIENT_APP_VIDEO_BOT_UNAVAILABLE: 'control.client_app_video_bot_unavailable',
  /** No such video prompt of this administrator for this app. */
  CLIENT_APP_VIDEO_SESSION_NOT_FOUND: 'control.client_app_video_session_not_found',
  /** The isolated artwork decoder is busy or unavailable. Retry with the same image. */
  IMAGE_PROCESSOR_UNAVAILABLE: 'control.image_processor_unavailable',
} as const;

/**
 * Codes emitted by panels, providers and the outbound HTTP layer.
 *
 * `PANEL_NOT_FOUND` is deliberately the only answer to "that panel is not
 * yours". A tenant asking about another tenant's panel id gets exactly what it
 * gets for an id that never existed, because a distinguishable "forbidden"
 * turns any id into an oracle for whether it exists somewhere on the
 * installation.
 *
 * `PANEL_TARGET_BLOCKED` names a URL this installation refuses to call. It is a
 * VALIDATION failure rather than an upstream one: nothing was contacted, and
 * saying so is what stops an operator retrying a URL that will never be
 * allowed. What it must never say is WHICH rule matched or what the host
 * resolved to — a blocked-target message that names the resolved address is a
 * port scanner with a friendly error format.
 */
export const PANEL_ERROR_CODES = {
  /** The request body does not match its contract schema. */
  PANEL_REQUEST_INVALID: 'panel.request_invalid',
  PANEL_NOT_FOUND: 'panel.not_found',
  /** A name already used by another live panel of this tenant. */
  PANEL_NAME_TAKEN: 'panel.name_taken',
  /** The base URL is malformed, uses a scheme this installation will not call, or embeds credentials. */
  PANEL_URL_INVALID: 'panel.url_invalid',
  /** The URL is well-formed and resolves somewhere this installation refuses to call. */
  PANEL_TARGET_BLOCKED: 'panel.target_blocked',
  /** An operation that only makes sense on a live panel, asked of an archived one. */
  PANEL_ARCHIVED: 'panel.archived',
  /** Deleting refused: something still depends on the panel. The details name what. */
  PANEL_IN_USE: 'panel.in_use',
  /** An operation on a deleted panel other than recovering it. */
  PANEL_DELETED: 'panel.deleted',
  /** The name typed to confirm is not this panel's. */
  PANEL_NAME_MISMATCH: 'panel.name_mismatch',
  /** A probe was asked for on a panel with no credentials configured. */
  PANEL_CREDENTIALS_MISSING: 'panel.credentials_missing',
  /**
   * A credential field the provider's shape cannot use.
   *
   * Refused rather than stored. An API token on a `USERNAME_PASSWORD` provider
   * was accepted, encrypted and written, and then ignored by every probe — a
   * write that reported success and could never take effect.
   */
  PANEL_CREDENTIAL_UNSUPPORTED: 'panel.credential_unsupported',
  /**
   * This tenant has used its outbound-probe capacity for now.
   *
   * The per-panel cooldown is deliberately configuration-aware, so an
   * operator who corrects an address or a credential can test it at once.
   * That also means alternating two configurations retests on every change,
   * and the total number of real provider probes a tenant makes has to be
   * bounded by something that configuration cannot reset. This is that bound:
   * a token bucket per tenant, across every panel and every API process, that
   * counts only requests which were about to make a real outbound call. The
   * details carry a retry-after and nothing about any target.
   */
  PANEL_PROBE_LIMITED: 'panel.probe_limited',
  /**
   * Moving this panel to that address would collide with a username held there.
   *
   * A username reservation is unique per NAMESPACE — provider plus host, and
   * deliberately not per panel, because two panels pointing at one machine share
   * its account namespace. The key is frozen on the reservation row, so changing a
   * panel's address moves the panel out from under every name it is holding: the
   * holds keep counting in the namespace of the OLD host while settlement creates
   * accounts on the new one.
   *
   * So an address change carries its panel's reservations with it, and this is what
   * the operator is told when it cannot: some name this panel holds is already
   * reserved at the destination, by another panel that was already there. Refusing
   * the edit is the only answer that keeps the guarantee — the alternative is two
   * orders holding one name on one machine, discovered by the second provider create
   * after both customers have paid.
   */
  PANEL_NAMESPACE_CONFLICT: 'panel.namespace_conflict',
  /**
   * The panel changed while its connection test was in flight.
   *
   * A probe reads a panel's address and credentials, then spends as long as the
   * network takes. If a rotation or an address change commits in that window,
   * the answer describes a configuration that no longer exists — and writing it
   * as the panel's health would mark replacement credentials healthy on the
   * strength of a login the old ones performed, or bury the evidence that a
   * corrected panel now works. The result is refused rather than stored, and
   * the operator is asked to run the test again against what the panel is now.
   */
  PANEL_CONFIGURATION_CHANGED: 'panel.configuration_changed',
  /**
   * A panel policy names a customer action this panel's adapter cannot perform (WP-A8).
   *
   * Refused rather than stored: a policy may only restrict, and a setting over an action
   * that does not exist is a control that changes nothing — the write-only-setting defect
   * in a new place. The details name the actions.
   */
  PANEL_POLICY_CAPABILITY_UNSUPPORTED: 'panel.policy_capability_unsupported',
  /**
   * The policy changed since the operator read it (WP-A8). Their save would have replaced
   * a colleague's decision they never saw; they are asked to reload it instead.
   */
  PANEL_POLICY_STALE: 'panel.policy_stale',
  /**
   * R11 A4: «فقط فایل، بدون لینک ساب» was asked for a panel whose provider does not hand
   * over connection files.
   *
   * Refused rather than stored: with the link hidden and no files to send, a customer on
   * such a panel would be given nothing to connect with. Raised at the operator's save and
   * never deferred to a customer's purchase; the Web Admin does not draw the switch for such
   * a panel, so this is the server's own answer to a request that did not come from it.
   */
  PANEL_FILES_ONLY_UNSUPPORTED: 'panel.files_only_unsupported',
  /** Files-only requires the panel policy to allow the customer connection-files action. */
  PANEL_FILES_ONLY_POLICY_CONFLICT: 'panel.files_only_policy_conflict',
  /**
   * R11 A4: a QR kind other than the plain link (or a sing-box interval) was asked for a panel
   * that is not a RickPanel. Refused rather than stored: nothing would read it.
   */
  PANEL_QR_KIND_UNSUPPORTED: 'panel.qr_kind_unsupported',
  /**
   * Phase 2 item 5: the panel's post-delivery tutorial changed since the operator read it.
   * The panel trial's and the policy's rule: a reload, never a silent overwrite.
   */
  DELIVERY_TUTORIAL_STALE: 'panel.delivery_tutorial_stale',
  /**
   * A username policy that leaves a customer no way to name their service.
   *
   * Both modes off is not a strict configuration, it is a panel nothing can be bought
   * from — and it would fail at the customer's purchase rather than at the operator's
   * save, which is the class of defect `docs/conventions.md` calls a write-only setting.
   */
  PANEL_USERNAME_POLICY_EMPTY: 'panel.username_policy_empty',
  /**
   * The RANDOM template cannot produce a name this provider will accept.
   *
   * Raised at panel create and update, never deferred to a purchase. The detail carries
   * every issue at once — unknown token, no uniqueness token, illegal character, too
   * long — because an operator fixing one per round trip gives up.
   */
  PANEL_USERNAME_TEMPLATE_INVALID: 'panel.username_template_invalid',
  /**
   * The PREFIX_RANDOM prefix cannot produce a name inside the universal contract.
   *
   * Empty, containing something outside `[a-z0-9_-]`, not starting with an English
   * letter, or long enough to leave fewer than six random characters. Like the
   * template refusal it carries every issue at once, and like the template refusal it
   * is raised at the operator's save and never deferred to a customer's purchase.
   */
  PANEL_USERNAME_PREFIX_INVALID: 'panel.username_prefix_invalid',
  /**
   * The saved strategy and the configuration beside it do not describe one generator.
   *
   * `PREFIX_RANDOM` with no prefix, `CUSTOM_TEMPLATE` with no template, or either
   * carrying the other's configuration. It is a separate code from the two above
   * because the fix is different: those say "this value is wrong", this says "this
   * value is missing for the strategy you chose".
   */
  PANEL_USERNAME_STRATEGY_INVALID: 'panel.username_strategy_invalid',
  /**
   * A persisted provider type that this release has no adapter for.
   *
   * Reached only when a value gets past the CHECK constraint — a migration, a
   * direct database write, or a downgrade to a release that knows fewer
   * providers. It fails closed rather than falling back to a default adapter,
   * because the default would be operating somebody's production panel with the
   * wrong protocol.
   */
  PROVIDER_TYPE_UNSUPPORTED: 'panel.provider_type_unsupported',
  /**
   * There IS an adapter for this provider, and it does not perform this operation.
   *
   * Distinct from `PROVIDER_TYPE_UNSUPPORTED`, which means there is no adapter at
   * all, and the operator's next move differs: that one is "this release cannot
   * talk to this provider", this one is "this release talks to this provider and
   * cannot do this particular thing with it".
   *
   * Vacuous today — both registered providers declare `HEALTH_CHECK` — and the
   * reason it exists anyway is that the alternative was worse than vacuous. The
   * refusal had no branch, so it fell through to the cooldown case: the operator
   * pressed Test connection, the request returned 200 with `probed: false`, and
   * nothing anywhere said why. A silent no-op is the one outcome an operator
   * cannot debug.
   */
  PANEL_CAPABILITY_UNSUPPORTED: 'panel.capability_unsupported',
  /**
   * A panel was asked to be enabled without a connection test that vouches for
   * what it is now.
   *
   * Enabling is the act that puts a panel in front of customers: the monitor
   * begins probing it and the catalogue begins selling onto it. Doing that on
   * an address nobody has reached, or on credentials replaced since the last
   * green test, is how an installation comes to offer a product it cannot
   * deliver — and the customer finds out after paying, which is the one moment
   * at which this is expensive.
   *
   * A test that SUCCEEDED against a DIFFERENT configuration is the case this
   * exists for, and it is why the check is an identity comparison rather than
   * "has this panel ever been healthy". The remedy is always the same and the
   * message says it: run the connection test again.
   */
  PANEL_NOT_VALIDATED: 'panel.not_validated',
  /**
   * The API token is shorter than the provider's declared minimum (R10 C2).
   *
   * The `custom` provider's API token is the HMAC key every request is signed with and
   * every answer is verified against, so a short one is a guessable signature. Refused at
   * the save, where the operator can fix it, rather than discovered as a forged answer.
   * The minimum is the descriptor's `minimumApiTokenLength`.
   */
  PANEL_CREDENTIAL_TOO_SHORT: 'panel.credential_too_short',
} as const;

/**
 * Phase 4 — commerce, settlement and provisioning.
 *
 * One family rather than five, because the distinction an error code family draws is
 * "which module owns the remedy", and for all of these it is the same surface and the
 * same operator. Splitting them would mean a customer-facing refusal whose prefix told
 * a reader which of our modules refused, which is not information they have.
 *
 * Every code here is a statement a surface can safely render the template for. None of
 * them carries a value, a balance or a provider response: `errors.ts` already fixes
 * that, and `docs/open-questions.md` records customer-supplied text reaching an
 * operational projection as the Phase 4 hazard.
 */
export const COMMERCE_ERROR_CODES = {
  /** The request body does not match its contract schema. */
  COMMERCE_REQUEST_INVALID: 'commerce.request_invalid',

  CUSTOMER_NOT_FOUND: 'commerce.customer_not_found',
  /**
   * The customer exists and an operator has blocked them.
   *
   * Distinct from absent, and deliberately so: a block is a decision somebody made and
   * can explain, and collapsing it into "unknown customer" is how the legacy system
   * leaves an operator unable to tell a mistake from a moderation action.
   */
  CUSTOMER_BLOCKED: 'commerce.customer_blocked',
  /**
   * A block was asked for without a reason (WP10G, closing OQ-WP10F-03).
   *
   * A customer cannot be blocked silently: the reason is trimmed, must be non-empty and at
   * most `CUSTOMER_BLOCK_REASON_MAX_LENGTH` code points, is stored on the customer's row and is
   * the sentence they are shown. Refused before any record is written, so the same idempotency
   * key can carry the corrected request. An unblock never requires one.
   */
  CUSTOMER_BLOCK_REASON_REQUIRED: 'commerce.customer_block_reason_required',

  /**
   * A reseller change that suspends the reseller, changes their tier (a demotion to a normal
   * customer is a tier change saved with the form) or changes their credit limit was sent
   * without a written reason (NEXA-FIX-V096 PR-4, closing OQ-V095-01). The reason is trimmed
   * and must be `RESELLER_REASON_MIN_LENGTH` to `RESELLER_REASON_MAX_LENGTH` characters; it is
   * written to the audit row. Refused before anything is written, after the idempotent replay
   * lookup, so the same key can carry the corrected request.
   */
  RESELLER_REASON_REQUIRED: 'commerce.reseller_reason_required',

  PRODUCT_NOT_FOUND: 'commerce.product_not_found',
  /**
   * «ارسال توضیح از تلگرام»: the administrator has no Telegram account bound, so nothing they
   * send could ever be theirs. Refused before any request is opened.
   */
  PRODUCT_DESCRIPTION_CAPTURE_TELEGRAM_UNLINKED:
    'commerce.product_description_capture_telegram_unlinked',
  /** The tenant has no active bot to send the description to. */
  PRODUCT_DESCRIPTION_CAPTURE_NO_BOT: 'commerce.product_description_capture_no_bot',
  /** No such capture request, or one that belongs to another administrator or product. */
  PRODUCT_DESCRIPTION_CAPTURE_NOT_FOUND: 'commerce.product_description_capture_not_found',
  /** The product exists and is withdrawn from sale. Not the same as absent. */
  PRODUCT_NOT_PURCHASABLE: 'commerce.product_not_purchasable',
  /**
   * The product is priced for an audience this customer is not in.
   *
   * `RESELLERS_ONLY` today, and only that: there is no reseller entitlement in this
   * release, so the audience is refused outright rather than checked. Distinct from
   * NOT_PURCHASABLE because the product IS purchasable — by somebody else — and the
   * operational log has to tell a misconfiguration from a correct refusal.
   */
  PRODUCT_NOT_FOR_AUDIENCE: 'commerce.product_not_for_audience',
  /**
   * The price is in a currency this tenant does not sell in.
   *
   * `sales.currency` is the one unit a tenant prices in. A catalogue holding two
   * currencies is the legacy defect made durable: the same `{price}` placeholder
   * rendered تومان on one template and ریال on its twin, a factor of ten apart.
   * Named rather than folded into a request-invalid, because the operator's fix is
   * to change one field and the message has to say which.
   */
  PRODUCT_CURRENCY_UNSUPPORTED: 'commerce.product_currency_unsupported',
  /** No price pair. `catalog.ts`: an absent price means unsellable, never free. */
  PRODUCT_NOT_PRICED: 'commerce.product_not_priced',
  /** No panel bound, so nothing could deliver it. Named rather than hidden. */
  PRODUCT_NOT_FULFILLABLE: 'commerce.product_not_fulfillable',
  /**
   * The product is filed under no category, so nothing can list or sell it.
   *
   * Distinct from `PRODUCT_NOT_FULFILLABLE`, which means no PANEL. A product can be
   * perfectly deliverable and still unreachable: migration 0097 gave every product a
   * category, so this state means one was deleted out from under it or a path created a
   * product without one. An operator needs to know which of the two gaps to fix.
   */
  PRODUCT_NOT_CATEGORISED: 'commerce.product_not_categorised',
  /**
   * The category is INACTIVE — the operator has withdrawn the whole group.
   *
   * Deliberately NOT raised for a HIDDEN category. Hidden means unlisted and still
   * sellable through a direct reference, exactly as it does on a product; collapsing the
   * two would delete the distinction `catalog.ts` exists to draw. A separate code from
   * `PRODUCT_NOT_PURCHASABLE` because the customer's answer differs: nothing is wrong
   * with the product, and every other product in a different category is still for sale.
   */
  CATEGORY_NOT_PURCHASABLE: 'commerce.category_not_purchasable',

  /** No such category in this tenant. Another tenant's is answered the same way. */
  CATEGORY_NOT_FOUND: 'commerce.category_not_found',
  /**
   * The category still holds products, so it cannot be deleted.
   *
   * A refusal rather than a cascade, and rather than an "uncategorise these first"
   * silently performed on the operator's behalf. Deleting a category that holds
   * products would either strand them uncategorised — unsellable, by
   * `PRODUCT_NOT_CATEGORISED` — or delete them, and neither is what somebody tidying
   * a list meant. The detail carries the count, because "you cannot" without "there
   * are eleven" leaves the operator hunting.
   *
   * The database agrees independently: `products_tenant_category_fk` is
   * `ON DELETE NO ACTION`. This code exists so the operator meets a sentence rather
   * than a constraint name.
   */
  CATEGORY_NOT_EMPTY: 'commerce.category_not_empty',

  ORDER_NOT_FOUND: 'commerce.order_not_found',
  /** The order is not in the state this command needs. The machine refused it. */
  ORDER_STATE_INVALID: 'commerce.order_state_invalid',
  /** The draft's own deadline passed before it was confirmed. */
  ORDER_EXPIRED: 'commerce.order_expired',

  /**
   * The wallet does not hold enough to cover this debit.
   *
   * A refusal rather than an overdraft: `WALLET_ALLOWS_NEGATIVE_BALANCE` is `false`,
   * and `payment.ts` records that it is a constant so the reseller credit line in 4F
   * has to change data rather than code. The detail carries the SHORTFALL and not the
   * balance — `bot.wallet.insufficient` declares exactly that one placeholder, because
   * the shortfall is the number a customer can act on.
   */
  WALLET_INSUFFICIENT_FUNDS: 'commerce.wallet_insufficient_funds',
  /**
   * An amount in a currency this installation does not sell in.
   *
   * The same rule `PRODUCT_CURRENCY_UNSUPPORTED` states for a price, applied to a
   * balance: a wallet credited in a currency no order can be priced in is money that
   * can never be spent. `sales.currency` is the one denomination, and no conversion
   * exists anywhere to rescue an amount from the wrong one.
   */
  WALLET_CURRENCY_UNSUPPORTED: 'commerce.wallet_currency_unsupported',
  /**
   * The customer's wallet balance is below zero, so nothing may be bought until it is
   * topped up (owner decision 2026-10-17). Only the Mirza import's DEBIT opening can take a
   * wallet below zero; a top-up is never refused by it, and nets against it.
   */
  WALLET_NEGATIVE_TOP_UP_REQUIRED: 'commerce.wallet_negative_top_up_required',

  /**
   * A top-up amount this tenant does not offer.
   *
   * The amount travels in the tap — `callback_data` is client-supplied text — so it is
   * MATCHED against `wallet.topup.presets` rather than believed. A customer whose keyboard
   * is older than the configuration gets this rather than an invoice for an amount nobody
   * offers, and a modified client gets it rather than an amount of its own choosing.
   */
  TOPUP_NOT_OFFERED: 'commerce.topup_not_offered',
  /**
   * The amount is below `wallet.topup.minimum`.
   *
   * Its own code rather than `TOPUP_NOT_OFFERED`, because the two are different facts and
   * the customer can act on only one of them: a preset below the minimum is a
   * MISCONFIGURATION the operator must fix, and answering it as "not offered" would send
   * the customer looking for a button that is right there on their screen.
   */
  TOPUP_BELOW_MINIMUM: 'commerce.topup_below_minimum',
  /**
   * Nothing this installation has can fund a top-up right now.
   *
   * No preset is configured, or no enabled payment account exists to transfer to. The
   * same rule `requestManualTransfer` already applies to an order: a destination that
   * cannot be rendered is a refusal, never an invoice with a blank card number.
   */
  TOPUP_UNAVAILABLE: 'commerce.topup_unavailable',

  PAYMENT_NOT_FOUND: 'commerce.payment_not_found',
  /**
   * The payment is not in the state this command needs. `PAYMENT_MACHINE` refused it.
   *
   * A confirmation of something already CONFIRMED is NOT this: that is the end state
   * the caller asked for, and it is answered with the payment. This is a confirmation
   * of something FAILED, CANCELLED, EXPIRED or UNKNOWN — states from which the machine
   * has no `CONFIRM` edge, and the last of which is an absence of an outcome rather
   * than one.
   *
   * It is also the answer the LOSER of a receipt's three dispositions gets (Payment File
   * 02 §11, D2): approve, reject and credit-to-wallet each take the payment from PENDING
   * through one conditional UPDATE, so the second of any two is told the payment was
   * already resolved, with the standing `state` — and, when a credit won,
   * `disposition: 'CREDITED_TO_WALLET'` — in the details. Nothing of the loser's commits.
   * A credit asked of a transfer that carries no receipt is refused here too, with
   * `reason: 'NO_RECEIPT'`.
   */
  PAYMENT_STATE_INVALID: 'commerce.payment_state_invalid',
  /**
   * A rail this installation cannot actually perform.
   *
   * `GATEWAY`, and only that, because `SELF_CONTAINED_PAYMENT_METHODS` is the pair
   * that needs no third party. `provider.ts` records the rule this follows: Marzban's
   * descriptor advertising fourteen operations no code could perform was rejected,
   * because what a product publishes is how it tells an operator what it can do. A
   * simulated gateway would be that defect with money attached.
   */
  PAYMENT_METHOD_UNAVAILABLE: 'commerce.payment_method_unavailable',
  /**
   * A confirmed payment does not fund this order, so the order does not settle.
   *
   * `settlementIsFunded` refused, and the `reason` detail says which of its checks —
   * a mismatched amount, a mismatched currency, another customer's payment, an order
   * no longer awaiting one. Never a conversion and never a partial credit: this is a
   * refusal, and `LGR-BR-003`'s split payment is deferred for want of a second rail.
   */
  SETTLEMENT_NOT_FUNDED: 'commerce.settlement_not_funded',

  SERVICE_NOT_FOUND: 'commerce.service_not_found',
  /**
   * This installation does not know whether a provider user exists for this service.
   *
   * The refusal `SERVICE_MACHINE` encodes as the absence of an edge, surfaced. An
   * `UNRECONCILED` service is one whose create timed out or answered with a 5xx: the
   * panel may hold an account, and asking for another one is how a customer ends up
   * paying for one service and occupying two. The remedy is a READ — reconciliation —
   * and it is not something a customer can ask for, so the message says an operator has
   * been told rather than inviting a retry.
   */
  SERVICE_UNRECONCILED: 'commerce.service_unreconciled',
  /**
   * The service has nothing to re-send, or is not in a state where sending means
   * anything.
   *
   * Distinct from `SERVICE_NOT_FOUND` because the service is real and the customer owns
   * it — it simply has no subscription link yet, or it is terminated. Naming it is what
   * stops a "re-send my config" button from answering with an empty message that reads
   * like a delivery.
   */
  SERVICE_NOT_DELIVERABLE: 'commerce.service_not_deliverable',
  /**
   * The panel this order was promised on cannot be operated.
   *
   * One code for four situations that share one remedy — an operator must fix the panel
   * or the product's binding: the panel is `DISABLED`, its provider type resolves to no
   * registered adapter, that adapter does not declare the capability the operation
   * needs, or a field the provider requires before it can be used is unset. The `reason`
   * detail carries which. Not folded into `PRODUCT_NOT_FULFILLABLE`, which means no
   * panel is bound at all: "nothing was chosen" and "what was chosen cannot be used" send
   * an operator to two different screens.
   */
  PANEL_NOT_OPERABLE: 'commerce.panel_not_operable',

  /**
   * The panel this order was promised on may not be SOLD onto right now.
   *
   * A different question from `PANEL_NOT_OPERABLE`, and the two disagree in both
   * directions. Operability asks whether one operation can run against a panel —
   * the adapter, the capability, the activation — and deliberately ignores health.
   * This asks whether the installation may take money for a NEW account on it, and
   * ignores capabilities: a panel that is archived, that is confirmed unreachable,
   * or that is full is perfectly capable of performing an operation and must not be
   * sold.
   *
   * The `reason` detail carries which of the four it is
   * (`PANEL_INELIGIBILITY_REASONS`), because the operator's next move differs for
   * each: restore it, enable it, fix it, or raise the cap. The customer is told
   * only that the product is unavailable — a capacity figure is an operational
   * fact about somebody's machine and not something a buyer is owed.
   */
  PANEL_NOT_ELIGIBLE: 'commerce.panel_not_eligible',

  /**
   * The service exists, the customer owns it, and this action cannot be taken on it
   * in the state it is in.
   *
   * Phase 4E answered this with `ORDER_STATE_INVALID` — a code named for orders, on a
   * path that has no order — because there was nothing better and every caller was a
   * management action rather than a purchase. 4F makes the path one a customer pays
   * through, and a refusal a customer is shown has to name the thing they were looking
   * at. The `state` detail says which state it was refused from.
   */
  SERVICE_ACTION_NOT_ALLOWED: 'commerce.service_action_not_allowed',

  /**
   * The action is real and this installation cannot currently sell it.
   *
   * Distinct from NOT_ALLOWED, which is about the service, and from
   * `PANEL_NOT_OPERABLE`, which is about the panel. This one is about CONFIGURATION:
   * no add-on of that kind is offered, or the product a renewal would be priced from
   * has been withdrawn, is unpriced, or is priced in a currency the tenant does not
   * sell in.
   *
   * Named rather than folded into a not-found, because the operator's fix is to
   * configure something and the message has to say so. `catalog.ts` states the rule
   * this enforces: an absent price means unsellable, never free.
   */
  SERVICE_ACTION_UNAVAILABLE: 'commerce.service_action_unavailable',

  /** No add-on with that id for this tenant. */
  ADDON_NOT_FOUND: 'commerce.addon_not_found',
  /** The add-on exists and is withdrawn. Not the same as absent. */
  ADDON_NOT_PURCHASABLE: 'commerce.addon_not_purchasable',

  /**
   * This service already has a commercial action the panel has not applied yet.
   *
   * A TRANSIENT refusal, and the only one in this group — everything else here says
   * "not for you" or "not offered", and this says "not yet".
   *
   * It exists because a commercial target is ABSOLUTE and computed once, from the
   * service as it stood when the money moved. Two purchases settling before the first
   * reaches the panel both read the same allowance, so both plan the same number: two
   * five-gigabyte packages against a ten-gigabyte service each plan fifteen, the
   * customer is charged twice and the account ends at fifteen. Serialising is what makes
   * "an absolute target is safe to replay" also true across DIFFERENT purchases, and it
   * is enforced by `provisioning_operations_open_commercial_key` rather than by this
   * check alone.
   */
  SERVICE_ACTION_IN_PROGRESS: 'commerce.service_action_in_progress',
  /**
   * The customer rotated this service's link too recently to rotate it again (WP6-C).
   *
   * Carries `availableAt`, the first instant another rotation would be accepted, so the
   * customer is told WHEN rather than "later". Counted from the customer's own
   * rotations that SUCCEEDED; a failed or abandoned one changed nothing they hold and
   * does not count (`docs/wp6c-audit.md` C2).
   */
  SERVICE_ROTATION_COOLDOWN: 'commerce.service_rotation_cooldown',
  /**
   * The customer asked for a username mode this panel does not offer.
   *
   * Checked server-side even though the surface only draws the buttons the policy
   * allows, for the reason `CLAUDE.md` states about never enforcing by not drawing a
   * button: a callback is a string somebody can send twice, or send after the operator
   * turned that mode off.
   */
  SERVICE_USERNAME_MODE_UNAVAILABLE: 'commerce.service_username_mode_unavailable',
  /**
   * A typed username that does not satisfy the CUSTOM baseline.
   *
   * 4 to 20 characters from `A-Z`, `a-z`, `0-9`, `-` and `_`, with at least one letter
   * and at least one digit. Case is not distinguished — `Ali_2026` is accepted and
   * stored as `ali_2026` — and nothing else is altered: whitespace is refused rather
   * than trimmed.
   *
   * The refusal deliberately does NOT name which clause failed. The whole rule is shown
   * before the customer types, so a per-clause answer adds nothing they did not have
   * and turns the refusal into a probe. Nothing is reserved and no payment is started.
   */
  SERVICE_USERNAME_INVALID: 'commerce.service_username_invalid',
  /**
   * The name is legal and somebody else has it, or is part-way through buying it.
   *
   * Raised BEFORE any debit and before a manual transfer is requested. A RANDOM
   * candidate that collides is regenerated up to `RANDOM_USERNAME_MAX_ATTEMPTS` times
   * before this is raised; a CUSTOM one is raised at once, because there is nothing to
   * regenerate and the customer is the only one who can choose again.
   */
  SERVICE_USERNAME_TAKEN: 'commerce.service_username_taken',
  /**
   * The order is being confirmed and no username has been chosen for it.
   *
   * Reachable in exactly one situation: a panel that offers CUSTOM and nothing else,
   * and an order whose username step was skipped — a DRAFT created before this feature
   * shipped and confirmed after, or a confirm callback replayed from before the step
   * existed. Where RANDOM is allowed the confirmation allocates one instead of raising
   * this, because a customer who is already at the confirm button should not be sent
   * back for something the installation can decide itself.
   *
   * It is a REFUSAL rather than a silently generated name: on a CUSTOM-only panel the
   * operator has said the customer chooses, and choosing for them would be this
   * product's own version of the legacy defect where an admin's name was baked into
   * thirteen thousand customers' records.
   */
  SERVICE_USERNAME_REQUIRED: 'commerce.service_username_required',
  /**
   * The panel's automatic strategy cannot render a legal name for THIS purchase.
   *
   * Distinct from `SERVICE_USERNAME_TAKEN`, and the difference is who can act.
   * `TAKEN` means the names are legal and occupied, so a redraw or a different typed
   * name resolves it. This means no redraw can help: `TELEGRAM_ID_RANDOM` for a
   * Telegram id long enough to push the render past twenty characters, or a strategy
   * whose stored configuration went stale. It is raised BEFORE any debit, and the
   * operator is the one who fixes it.
   */
  SERVICE_USERNAME_UNGENERATABLE: 'commerce.service_username_ungeneratable',
  /**
   * The automatic generator drew its bounded number of candidates and every one was
   * held.
   *
   * Distinct from `SERVICE_USERNAME_TAKEN`, and the difference is whose problem it is.
   * `TAKEN` answers a name the CUSTOMER chose, so "choose another" is the remedy. This
   * answers a name they never saw, so there is nothing for them to choose differently
   * and telling them to try again at a different name would be advice they cannot
   * follow. Raised BEFORE any debit.
   */
  SERVICE_USERNAME_EXHAUSTED: 'commerce.service_username_exhausted',
  /**
   * An UNFUNDED draft is holding a name that the current contract would not mint.
   *
   * A draft frozen before the four-to-twenty contract, or before a panel's strategy
   * changed. The reservation is released and the customer chooses again — safe
   * precisely because no money has moved. A FUNDED or provider-ambiguous name is never
   * touched by this: it belongs to an account that may exist, and the answer there is
   * reconciliation or the automatic refund, never a rename.
   */
  SERVICE_USERNAME_STALE: 'commerce.service_username_stale',

  /**
   * There is not enough of the order's own window left to pay out of band inside it.
   *
   * Before Phase 4G a short window was survivable: nothing expired, and an operator
   * confirming a transfer that arrived after the deadline was deliberately exempt so
   * that money already in the bank was not stranded by a slow review queue. 4G's sweep
   * closes the payment AND the order, and a confirmation is then refused for good — so
   * handing a customer bank instructions thirty seconds before their order dies is
   * handing them a reference nobody will ever be able to honour.
   *
   * The floor is `PAYMENT_WINDOW_MINUTES_MIN`, whose own docblock states the rule this
   * enforces: a window shorter than the time it takes to open a banking app expires the
   * payment underneath the customer. That bound used to constrain only the SETTING; the
   * order's own remaining time could still be shorter than any of it.
   *
   * Distinct from `ORDER_EXPIRED`, which says the window has already closed. This one
   * says it is about to, and the customer's next step is different: place the order
   * again rather than wonder what went wrong.
   */
  PAYMENT_WINDOW_TOO_SHORT: 'commerce.payment_window_too_short',
  /**
   * The customer asked to cancel an order whose transfer they have SAID they sent.
   *
   * 4H gives a customer two new actions on the same message: "I have sent it" and
   * "cancel this order". Between them there is one combination that must not be
   * performed — cancelling an order after claiming to have paid for it. The claim says
   * money may already be in flight, and cancelling would close the payment it was
   * against while a bank transfer is on its way to a reference nobody is holding open.
   *
   * Distinct from `ORDER_STATE_INVALID`, which says the order can no longer be acted
   * on at all. This one says the order is perfectly live and the customer's own earlier
   * claim is what stops them: the remedy is to wait for the review they asked for, and
   * the sentence has to say so or the customer taps again.
   *
   * It is deliberately NOT a permission failure and not a not-found. Both would hide a
   * live order from the person who placed it.
   *
   * WP10 P2 gives it a second producer, for the same fact: `settleFromWallet` refuses to
   * debit a wallet for an order whose transfer the customer has said they sent. A wallet
   * payment and an open transfer cannot both settle one order, and only a reviewer may
   * decide the transfer — so nothing is debited, and the customer is told to wait for
   * the review rather than to top up.
   *
   * Payment File 02 §9 (D1) gives it a third: `withdrawPending` refuses to withdraw a
   * transfer the customer sent a receipt for. A submitted receipt has no timer and leaves
   * review only through a reviewer's decision.
   */
  ORDER_TRANSFER_UNDER_REVIEW: 'commerce.order_transfer_under_review',

  /**
   * A Telegram Stars pre-checkout was approved for this payment moments ago (Package A,
   * Codex review of #85). Telegram charges the customer right after it, so the payment
   * is money in flight: it may not be cancelled, withdrawn or replaced by a wallet
   * payment until the hold lapses or the charge settles it. The customer is asked to wait
   * a moment — never told the order is gone.
   */
  PAYMENT_CHECKOUT_IN_PROGRESS: 'commerce.payment_checkout_in_progress',

  /** No manual-transfer account with that id for this tenant. */
  PAYMENT_ACCOUNT_NOT_FOUND: 'commerce.payment_account_not_found',
  /**
   * Another ENABLED account of this tenant already holds that card number.
   *
   * Scoped to enabled ones on purpose, and the partial unique index says the same thing
   * one layer down. A tenant re-adding a card they disabled last month is doing something
   * ordinary; two live accounts for one card is not, because the two then differ only in
   * a holder name or a label and nothing decides which a customer is shown.
   */
  PAYMENT_ACCOUNT_DUPLICATE: 'commerce.payment_account_duplicate',
  /**
   * A disabled account cannot be made the default, and a default cannot be disabled.
   *
   * One code for both because they are one rule read from two ends: the default is what a
   * new payment is issued against, and `DISABLED` is an operator saying stop using this.
   * A row that was both would defeat the second by way of the first. The remedy is the
   * same from either direction — promote another account — so the message is too.
   */
  PAYMENT_ACCOUNT_DISABLED: 'commerce.payment_account_disabled',
  /**
   * The tenant has no enabled account, so there is nowhere for a transfer to go.
   *
   * A REFUSAL rather than a payment with blank instructions, and the reason is the one
   * `PAYMENT_METHOD_UNAVAILABLE` gives for a gateway with no adapter: what a product
   * offers is how it tells a customer what it can do. A manual-transfer payment with no
   * destination is a reference number and an amount with no way to pay them.
   *
   * The Telegram surface does not draw the button when this would be the answer, so a
   * customer normally never sees it. It is still thrown, because the button is drawn from
   * a read that can be a moment stale and the last enabled account can be disabled in
   * between.
   */
  PAYMENT_DESTINATION_UNCONFIGURED: 'commerce.payment_destination_unconfigured',
  /**
   * The tenant is at `PAYMENT_ACCOUNT_MAX_PER_TENANT`.
   *
   * The rail that makes the account list complete by construction rather than paginated.
   * Named rather than folded into a request-invalid because the operator's remedy is to
   * disable something, and a validation error would not say that.
   */
  PAYMENT_ACCOUNT_LIMIT_REACHED: 'commerce.payment_account_limit_reached',
  /**
   * Two operators promoted different accounts at once, and this one lost.
   *
   * `payment_accounts_tenant_default_key` allows one default per tenant, so the loser's
   * INSERT-side of clear-then-set meets it. Its own code, NOT
   * `PAYMENT_ACCOUNT_DUPLICATE`: that one is documented as another enabled account
   * holding the same CARD NUMBER, a client branching on it would be branching on the
   * wrong fact, and the two constraints are already told apart by name one layer down.
   *
   * It is the one refusal in this family that is plainly RETRYABLE — nothing about the
   * request was wrong, another operator simply committed first — and the message says
   * so, because a refusal an operator cannot act on is the one they report as a bug.
   */
  PAYMENT_ACCOUNT_DEFAULT_CONFLICT: 'commerce.payment_account_default_conflict',

  /** No refund with that id for this tenant. */
  REFUND_NOT_FOUND: 'commerce.refund_not_found',
  /**
   * The payment cannot be refunded at all.
   *
   * Three facts, one code, and the `reason` detail separates them for the operator: the
   * payment never settled (only a CONFIRMED payment took money), its method has no
   * refund channel this release can perform (`GATEWAY`, per `REFUND_METHOD_SUPPORT`), or
   * it is already refunded in full. None of the three is something a different amount
   * would fix, which is what distinguishes this from `REFUND_EXCEEDS_REFUNDABLE`.
   *
   * The `reason` detail is a `REFUND_REFUSAL_REASONS` member. WP10 P3 adds
   * `DELIVERY_IN_PROGRESS`: the order's purchase operation is not terminal, and the
   * refund waits until what the customer holds is known.
   */
  REFUND_NOT_PERMITTED: 'commerce.refund_not_permitted',
  /**
   * The amount asked for is more than the payment has left to give back.
   *
   * Its own code because it is the ONE refund refusal a different request would satisfy,
   * and the detail carries the refundable figure so an operator can act without a second
   * screen. The bound is computed server-side inside the transaction, under a lock —
   * `refundFitsWithin` is the rule and a browser's arithmetic is a suggestion.
   *
   * A refund can never create money, and this is the code that says so.
   */
  REFUND_EXCEEDS_REFUNDABLE: 'commerce.refund_exceeds_refundable',
  /**
   * The refund is not in a state from which this command is possible.
   *
   * `REFUND_TRANSITIONS` refused. A completion of something already COMPLETED is NOT
   * this — that is the end state the caller asked for, and it is answered with the
   * refund, for the reason `PAYMENT_STATE_INVALID` states about a confirmation. This is
   * a completion of something FAILED, or an attempt to revive a terminal refund.
   */
  REFUND_STATE_INVALID: 'commerce.refund_state_invalid',

  /**
   * No configured route of that kind for this tenant.
   *
   * A route is addressed by `(tenant, provider)` and the provider comes off a closed
   * enum, so this is a route nobody has configured yet rather than a malformed
   * identifier — the malformed case never reaches a service, because
   * `paymentGatewayProviderSchema` refuses it at the boundary.
   */
  PAYMENT_GATEWAY_NOT_FOUND: 'commerce.payment_gateway_not_found',
  /**
   * No route can carry this payment for this customer, right now.
   *
   * Deliberately ONE code for four different underlying facts — the route is switched
   * off, or the customer has too few payments, too many, or too young an account — and
   * the split is the opposite of `TOPUP_BELOW_MINIMUM`'s. There the distinction reached
   * a customer who could act on it. Here none of the four is the customer's to act on,
   * and naming which threshold refused them tells whoever holds that chat how this
   * installation's payment gating is configured. The `reason` detail carries it for the
   * operator, through the operational log, which is where an operator looks.
   */
  PAYMENT_GATEWAY_UNAVAILABLE: 'commerce.payment_gateway_unavailable',
  /**
   * The amount is outside what this route accepts.
   *
   * Its own code rather than `PAYMENT_GATEWAY_UNAVAILABLE`, on the same argument that
   * separates `TOPUP_BELOW_MINIMUM` from `TOPUP_NOT_OFFERED`: a bound an operator set on
   * a route is a MISCONFIGURATION when a preset falls outside it, and answering it as
   * "no route available" sends the operator looking at eligibility thresholds instead of
   * at the two numbers that actually refused. The detail says which side it fell on.
   */
  PAYMENT_GATEWAY_AMOUNT_REJECTED: 'commerce.payment_gateway_amount_rejected',

  /**
   * A file arrived and no upload window is open for this customer on this bot.
   *
   * The refusal that keeps the receipt flow from becoming a prompt capture.
   * `INCIDENT-FIN-001` is what the legacy system did with an ordinary message that
   * happened to arrive while a prompt was outstanding: it consumed it and overwrote a
   * production gateway setting. Here a photo with no window open is refused BY NAME
   * rather than attached to whatever payment the customer most recently had, and a
   * customer who sent a screenshot at random is told nothing was expected.
   */
  RECEIPT_NOT_EXPECTED: 'commerce.receipt_not_expected',
  /**
   * The window was open when the customer tapped and had closed by the time the file
   * arrived.
   *
   * Distinct from `RECEIPT_NOT_EXPECTED` because the remedy differs: here the customer
   * did exactly what they were asked and took too long, so they are told to tap the
   * button again. `RECEIPT_CAPTURE_MINUTES` and the payment's own deadline both bound
   * the window and whichever is sooner wins.
   */
  RECEIPT_WINDOW_EXPIRED: 'commerce.receipt_window_expired',
  /**
   * The payment already holds `PAYMENT_RECEIPT_MAX_PER_PAYMENT` receipts.
   *
   * A rail, and named rather than silent for the reason `PAYMENT_ACCOUNT_LIMIT_REACHED`
   * is: a customer who keeps sending screenshots has to learn that the ones already
   * sent are what the reviewer will look at, or they send more.
   */
  RECEIPT_LIMIT_REACHED: 'commerce.receipt_limit_reached',
  /** No receipt with that id for this tenant. */
  RECEIPT_NOT_FOUND: 'commerce.receipt_not_found',
  /**
   * The receipt row exists and Telegram will not produce the bytes.
   *
   * The honest name for the limitation `packages/contracts/src/payment-receipts.ts`
   * states rather than discovers: this installation stores the BINDING and Telegram
   * stores the file, so a rotated bot token or a file Telegram has aged out leaves a row
   * whose image cannot be fetched. A reviewer meeting this is told the file is no longer
   * retrievable — not shown an empty frame, and not told the receipt does not exist.
   */
  RECEIPT_UNAVAILABLE: 'commerce.receipt_unavailable',
  /**
   * A global trial reset whose preview no longer describes it (ADR-0010 step 3).
   *
   * The operator confirmed a count, and when the reset ran it would have stamped a
   * different number of grants — a trial was taken or given back in between, or another
   * reset ran first. Nothing was written. `docs/wp6-audit.md` B3.
   */
  TRIAL_RESET_STALE: 'commerce.trial_reset_stale',
  /**
   * A global trial reset with nothing to reset. Refused rather than recorded: a history
   * row that changed nothing is an entry an operator has to read past.
   */
  TRIAL_RESET_NOTHING: 'commerce.trial_reset_nothing',
  /**
   * R1: a panel's trial configuration changed since the form was drawn. Nothing was written;
   * the operator reloads and decides again — the panel policy's rule (WP-A8).
   */
  TRIAL_CONFIG_STALE: 'commerce.trial_config_stale',
  /**
   * An entered discount code that will not be applied — for EVERY reason.
   *
   * Unknown, inactive, out of its window, out of scope, exhausted, or skipped by the
   * stacking rule: one error code. Raw reasons stay internal. A separate customerReason
   * may be shown only for a personally used or individually assigned discount.
   */
  DISCOUNT_CODE_REJECTED: 'commerce.discount_code_rejected',
  /**
   * A discount the confirmed quote relied on no longer holds at confirmation.
   *
   * Deactivated, out of its window, or its last use taken by another order since the
   * customer saw the summary. The order is NOT re-priced — that would charge a number
   * the customer never saw — it is refused, and the customer starts it again and sees the
   * quote as it now stands. P6.
   */
  DISCOUNT_NO_LONGER_VALID: 'commerce.discount_no_longer_valid',
  /** An operator's discount rule id that names nothing in this tenant. */
  DISCOUNT_NOT_FOUND: 'commerce.discount_not_found',
  /** A `CODE` rule whose code another rule of this tenant already uses, in any case. */
  DISCOUNT_CODE_TAKEN: 'commerce.discount_code_taken',
  /** An operator's cashback rule id that names nothing in this tenant. */
  CASHBACK_RULE_NOT_FOUND: 'commerce.cashback_rule_not_found',
  /**
   * An ACTIVE reseller asked for a commercial action their tier does not grant
   * (`docs/wp9-reseller-audit.md` R5, R6). The failing dimension is in the details, for
   * the audit row; the customer is told `bot.order.unavailable`, the same sentence as a
   * product outside their audience, so the bot does not enumerate a tier's grants.
   */
  RESELLER_NOT_ENTITLED: 'commerce.reseller_not_entitled',
  /**
   * A reseller's pricing changed between the quote and its confirmation (R9). Like
   * `DISCOUNT_NO_LONGER_VALID`, the order is refused rather than re-priced.
   */
  RESELLER_TERMS_CHANGED: 'commerce.reseller_terms_changed',
  /** An operator's reseller id — a customer id — that names no reseller in this tenant. */
  RESELLER_NOT_FOUND: 'commerce.reseller_not_found',
  /** A customer who is already a reseller, registered again. */
  RESELLER_ALREADY_REGISTERED: 'commerce.reseller_already_registered',
  /** An operator's reseller tier id that names nothing in this tenant. */
  RESELLER_TIER_NOT_FOUND: 'commerce.reseller_tier_not_found',

  // --- Customer UX completion (docs/customer-ux-completion-audit.md) ---------------
  /** The typed top-up amount is above `wallet.topup.maximum`. */
  TOPUP_ABOVE_MAXIMUM: 'commerce.topup_above_maximum',
  /** The capture behind a tapped button is gone: expired, superseded or another customer's. */
  CAPTURE_NOT_OPEN: 'commerce.capture_not_open',
  /** The typed text is not something the open capture can read (an amount, a note, a search term). */
  CAPTURE_INPUT_INVALID: 'commerce.capture_input_invalid',
  /** A usage read landed within `CUSTOMER_SYNC_MIN_INTERVAL_MS`; nothing new is queued. */
  SERVICE_SYNC_TOO_SOON: 'commerce.service_sync_too_soon',
  /** The signup gift flag is off or its terms are incomplete. */
  REFERRAL_GIFT_DISABLED: 'commerce.referral_gift_disabled',

  // --- Gift cards (R10 D4) ----------------------------------------------------------------
  /**
   * The `gift_cards` flag is off: a redemption, or a batch's creation, is refused. A refused
   * redemption of a code that exists, was used or expired is NOT an error — it is the
   * `REJECTED` outcome, one sentence for every reason, so the endpoint is no oracle.
   */
  GIFT_CARDS_DISABLED: 'commerce.gift_cards_disabled',
  /** No gift card batch with this id in this tenant. Another tenant's is answered the same way. */
  GIFT_CARD_BATCH_NOT_FOUND: 'commerce.gift_card_batch_not_found',
  /**
   * A batch the service refuses to mint: the currency is not the wallet's (`sales.currency`),
   * the expiry is closer than an hour or further than five years, or the face value is over
   * the payment ceiling. `details.problem` names which.
   */
  GIFT_CARD_BATCH_INVALID: 'commerce.gift_card_batch_invalid',
  /**
   * The confirmation does not match: the typed count or the face total of a creation, or the
   * unredeemed count of a disable, which has changed since the operator's preview.
   */
  GIFT_CARD_CONFIRMATION_MISMATCH: 'commerce.gift_card_confirmation_mismatch',
  /** The batch's codes can no longer be downloaded: the 24-hour export has expired or was purged. */
  GIFT_CARD_EXPORT_GONE: 'commerce.gift_card_export_gone',
  /** No such FAQ entry in this tenant. Another tenant's is answered the same way. */
  SUPPORT_FAQ_NOT_FOUND: 'commerce.support_faq_not_found',
  /** The FAQ row moved since the client read it. Carries the current version. */
  SUPPORT_FAQ_VERSION_CONFLICT: 'commerce.support_faq_version_conflict',
  /** The tenant already holds `SUPPORT_FAQ_MAX_ENTRIES`. */
  SUPPORT_FAQ_LIMIT: 'commerce.support_faq_limit',
  /**
   * The uploaded banner is not a PNG/JPEG under the size bound, or is not what it claims.
   * HF-A10: also a client app's image, whose `details.reason` adds `UNREADABLE` and
   * `DIMENSIONS` to the banner's `EMPTY`, `TOO_LARGE` and `TYPE_MISMATCH`.
   */
  MEDIA_INVALID: 'commerce.media_invalid',
  /** The gift shares do not total 100 while the flag is (or is being turned) on. */
  REFERRAL_GIFT_TERMS_INVALID: 'commerce.referral_gift_terms_invalid',
  /**
   * WP19. No service refund request with this id in this tenant — or not one the asking
   * customer owns. Another tenant's is answered the same way.
   */
  SERVICE_REFUND_REQUEST_NOT_FOUND: 'commerce.service_refund_request_not_found',
  /**
   * WP19. A refund request cannot be filed, or approved, for this service now. The `reason`
   * detail is a `SERVICE_REFUND_INELIGIBILITY_REASONS` member. A customer is told one
   * sentence for every reason.
   */
  SERVICE_REFUND_NOT_ELIGIBLE: 'commerce.service_refund_not_eligible',
  /**
   * WP19. The request is not OPEN any more: another administrator decided it, or it is
   * executing or finished. Carries the current `state`. Nothing was changed.
   */
  SERVICE_REFUND_REQUEST_STATE_INVALID: 'commerce.service_refund_request_state_invalid',

  // --- Package D: the custom service (docs/package-d-custom-service-audit.md) --------
  /** The `custom_service` flag is off. Nothing new is drafted or confirmed. */
  CUSTOM_SERVICE_DISABLED: 'commerce.custom_service_disabled',
  /**
   * This request cannot be priced or sold: the location is not offered, its panel is not
   * eligible, or no VOLUME or no TIME rule prices this customer for it. The `reason`
   * detail says which, for the audit row; the customer is told one sentence.
   */
  CUSTOM_SERVICE_UNAVAILABLE: 'commerce.custom_service_unavailable',
  /**
   * A rule the quote was priced by changed, was disabled or was deleted, or a different
   * rule would now be selected, between the quote and its confirmation. Refused rather
   * than re-priced, like `RESELLER_TERMS_CHANGED`.
   */
  CUSTOM_SERVICE_TERMS_CHANGED: 'commerce.custom_service_terms_changed',
  /**
   * RENEW, ADD_TRAFFIC or ADD_TIME on a custom service. Renewal re-prices a product and a
   * custom service has none (`OQ-PKG-D-01`).
   */
  CUSTOM_SERVICE_NOT_EXTENDABLE: 'commerce.custom_service_not_extendable',
  /** No custom-service price rule with this id in this tenant. */
  CUSTOM_SERVICE_RULE_NOT_FOUND: 'commerce.custom_service_rule_not_found',
  /**
   * The rule would overlap an enabled rule of the same dimension at the same specificity.
   * Carries the other rule's id.
   */
  CUSTOM_SERVICE_RULE_OVERLAP: 'commerce.custom_service_rule_overlap',
  /**
   * The rule names something this tenant does not have (a panel, a customer or a tier),
   * or is priced in a currency other than `sales.currency`. The `field` detail names it.
   */
  CUSTOM_SERVICE_RULE_INVALID: 'commerce.custom_service_rule_invalid',
  /** No custom-service location for this panel in this tenant. */
  CUSTOM_SERVICE_LOCATION_NOT_FOUND: 'commerce.custom_service_location_not_found',

  // --- Package F: service transfer (docs/package-f-service-transfer-audit.md) ---------
  /**
   * The recipient named for a transfer cannot be given the service. The `refusal` detail is
   * a `SERVICE_TRANSFER_RECIPIENT_REFUSALS` member. Nothing was written.
   */
  SERVICE_TRANSFER_RECIPIENT_REFUSED: 'commerce.service_transfer_recipient_refused',
  /**
   * The service cannot change hands now. The `reason` detail is a
   * `SERVICE_TRANSFER_INELIGIBILITY_REASONS` member; a customer is told one sentence for
   * every reason. Nothing was written.
   */
  SERVICE_NOT_TRANSFERABLE: 'commerce.service_not_transferable',

  // --- Round 10, D1: automatic renewal (تمدید خودکار) ---------------------------------
  /**
   * Automatic renewal is switched off for this installation (`service_auto_renew`), so it
   * cannot be switched ON for a service. Switching it off is always accepted. Nothing was
   * written.
   */
  AUTO_RENEW_DISABLED: 'commerce.auto_renew_disabled',
  /**
   * This service cannot be renewed automatically: it is imported (its renewal is a panel plan
   * chosen at the time), has no deadline, is a custom service, or cannot be renewed at all
   * right now. Nothing was written.
   */
  AUTO_RENEW_NOT_AVAILABLE: 'commerce.auto_renew_not_available',

  // --- WP-A6: service location change ------------------------------------------------
  /**
   * The chosen target is the location the service is already in. Nothing was written, and
   * nothing is charged for a move that would change nothing.
   */
  LOCATION_CHANGE_SAME_LOCATION: 'commerce.location_change_same_location',
  /** The configured cooldown since this service's last change has not elapsed. */
  LOCATION_CHANGE_COOLDOWN: 'commerce.location_change_cooldown',
  /** This service already had the configured number of changes in the rolling period. */
  LOCATION_CHANGE_LIMIT_REACHED: 'commerce.location_change_limit_reached',
  /** No configured location with this id in this tenant. Another tenant's is answered the same way. */
  SERVICE_LOCATION_NOT_FOUND: 'commerce.service_location_not_found',
  /**
   * The location cannot be written as asked: its panel or product is not this tenant's, its
   * product is not on its panel, it would be a second initial location for the panel, it
   * duplicates a key, its price is in a currency this installation does not sell in, the
   * panel or the tenant already holds the most locations it may, or a change request still
   * names it and it cannot be deleted. The `reason` detail says which.
   */
  SERVICE_LOCATION_INVALID: 'commerce.service_location_invalid',

  // --- Customer 360 (docs/customer-account-transfer-audit.md) --------------------------
  /**
   * The account transfer cannot run now. The `blockers` detail lists
   * `CUSTOMER_TRANSFER_BLOCKERS` members. Nothing was written.
   */
  CUSTOMER_TRANSFER_REFUSED: 'commerce.customer_transfer_refused',
  /**
   * What would move is no longer what the confirmed preview showed: a service, an order or
   * the balance changed in between. Nothing was written; preview again.
   */
  CUSTOMER_TRANSFER_PREVIEW_STALE: 'commerce.customer_transfer_preview_stale',
  /** The typed confirmation does not name the destination's Telegram numeric id. */
  CUSTOMER_TRANSFER_CONFIRMATION_MISMATCH: 'commerce.customer_transfer_confirmation_mismatch',
  /** Not a phone number this installation can store. */
  CUSTOMER_PHONE_INVALID: 'commerce.customer_phone_invalid',
  /**
   * R11 B7: the payment route the customer chose requires a phone number they verified, and
   * theirs is not verified (and they are not exempt). NEXA v095 PR-4 C: raised whenever the
   * route has the rule, whatever `phone_verification` says, before any payment exists; the bot
   * answers it with the contact keyboard and continues to the route after verification.
   */
  PHONE_VERIFICATION_REQUIRED: 'commerce.phone_verification_required',
  /**
   * R11 B7: a shared contact that is not the sender's OWN number — another person's
   * contact, or a contact forwarded from somewhere else. Nothing was stored.
   */
  PHONE_CONTACT_NOT_OWN: 'commerce.phone_contact_not_own',
  /**
   * NEXA v095 PR-4 B: `phone_verification.allowed_numbers` is IRAN_ONLY and the customer's
   * own number is not a +98 one. Nothing was stored.
   */
  PHONE_NOT_IRANIAN: 'commerce.phone_not_iranian',

  // --- Customer notes and tags (program §8, docs/customer-notes-tags.md) ---------------
  /** No such tag in this tenant. */
  CUSTOMER_TAG_NOT_FOUND: 'commerce.customer_tag_not_found',
  /** Another ACTIVE tag of this tenant already has this name, compared case-insensitively. */
  CUSTOMER_TAG_NAME_TAKEN: 'commerce.customer_tag_name_taken',
  /** The tag is archived: it stays where it is assigned and cannot be newly assigned. */
  CUSTOMER_TAG_ARCHIVED: 'commerce.customer_tag_archived',
  /** The tenant already defines `CUSTOMER_TAGS_PER_TENANT_MAX` tags. */
  CUSTOMER_TAG_LIMIT: 'commerce.customer_tag_limit',
} as const;

/*
 * The rest of the family arrives WITH its producer, one subphase at a time.
 *
 * This file carried twenty-seven more codes for one commit — the whole of 4B through 4F —
 * and `scripts/check-boundaries.sh` rejected them, correctly and for a reason it records
 * in its own words: reserving a code keeps a dead name in a FROZEN spec, which is what
 * `CLAUDE.md` means by "no placeholder abstractions". Its `RESERVED_CODES` list is empty
 * deliberately.
 *
 * So `PRODUCT_NOT_PRICED` lands in the commit that refuses an unpriced product,
 * `WALLET_INSUFFICIENT_FUNDS` in the one that refuses a debit, `SERVICE_UNRECONCILED` in
 * the one that refuses to retry after an unknown outcome, and so on. Each is a one-line
 * contract commit beside the path that throws it, which is also the only way a reader can
 * tell a live code from an aspiration.
 */

/**
 * WP13 — managing a bot instance from the Web Admin (`docs/wp13-bots-management-audit.md`).
 *
 * Nine codes, one remedy each. The token refusals are split for the reason the
 * bootstrap's are: a token for another bot, a token Telegram refuses, a Telegram that
 * cannot be reached and a `TELEGRAM_API_BASE_URL` that is not Telegram are four
 * different afternoons, and one "token invalid" would send an operator to BotFather
 * for three of them.
 */
export const BOT_ERROR_CODES = {
  /** No bot with that id in this tenant. Another tenant's bot is answered the same way. */
  BOT_NOT_FOUND: 'bot.not_found',
  /** The bot is DISABLED, which the Web Admin neither sets nor clears (`OQ-WP13-01`). */
  BOT_STATUS_NOT_MANAGED: 'bot.status_not_managed',
  /** A live check asked of a bot that is not ACTIVE; a stopped bot's token is not used. */
  BOT_NOT_ACTIVE: 'bot.not_active',
  /** The replacement is not `<bot id>:<secret>`. Nothing was sent anywhere. */
  BOT_TOKEN_MALFORMED: 'bot.token_malformed',
  /**
   * The replacement belongs to a different bot — by its own claim before any call, or by
   * Telegram's answer after one. A replacement never repoints (ADR-0029).
   */
  BOT_TOKEN_DIFFERENT_BOT: 'bot.token_different_bot',
  /** The row has no recorded Telegram id to compare against; `botctl telegram register` records it. */
  BOT_IDENTITY_UNKNOWN: 'bot.identity_unknown',
  /** Telegram answered `getMe`, and the answer was no. A new token is the remedy. */
  BOT_TOKEN_REJECTED: 'bot.token_rejected',
  /** Telegram could not be asked. Nothing was written; trying again later is the remedy. */
  BOT_TELEGRAM_UNREACHABLE: 'bot.telegram_unreachable',
  /** The configured Telegram API base answered with something that is not a bot. */
  BOT_TELEGRAM_API_INVALID: 'bot.telegram_api_invalid',
  /*
   * R4 (item 12) — a token replacement registers and verifies the webhook before the new
   * token is stored. Each code below is a different remedy, and the four after the first
   * two are reached only AFTER Telegram was asked to change something, so each carries
   * what was done to put it back (`BotReplacementFailureDetails`).
   */
  /**
   * The webhook route is not served by this installation (`TELEGRAM_WEBHOOK_ENABLED` or
   * `TELEGRAM_WEBHOOK_SECRET`), so no webhook could be registered that would work. Nothing
   * was sent to Telegram.
   */
  BOT_WEBHOOK_ROUTE_UNAVAILABLE: 'bot.webhook_route_unavailable',
  /**
   * This installation has never recorded the public origin it serves the webhook on — the
   * installer's registration is where it comes from — so the API cannot build the one URL
   * it would have to register. `botctl telegram register` records it. Nothing was sent.
   */
  BOT_WEBHOOK_ORIGIN_UNKNOWN: 'bot.webhook_origin_unknown',
  /** Another replacement of this bot's token is running. Nothing was sent by this one. */
  BOT_TOKEN_REPLACEMENT_IN_PROGRESS: 'bot.token_replacement_in_progress',
  /** Telegram looked at the webhook URL and refused it. The token was not stored. */
  BOT_WEBHOOK_REFUSED: 'bot.webhook_refused',
  /**
   * `setWebhook` could not be confirmed (no answer, a 5xx, a rate limit). It may or may not
   * have taken effect; the token was not stored and the prior state was put back.
   */
  BOT_WEBHOOK_SETUP_FAILED: 'bot.webhook_setup_failed',
  /**
   * Telegram accepted `setWebhook`, and reading the registration back did not show exactly
   * this installation's URL. The token was not stored and the prior state was put back.
   */
  BOT_WEBHOOK_VERIFICATION_FAILED: 'bot.webhook_verification_failed',
  /**
   * The webhook was registered and verified, and storing the new token did not complete.
   * The prior Telegram state was put back where that is possible; submitting the same
   * token again is the remedy.
   */
  BOT_TOKEN_ACTIVATION_FAILED: 'bot.token_activation_failed',
} as const;

export type CommerceErrorCode = (typeof COMMERCE_ERROR_CODES)[keyof typeof COMMERCE_ERROR_CODES];

/**
 * Program §6 — the terms and rules. A version of another tenant and one that does not exist
 * are both `TERMS_VERSION_NOT_FOUND`, so the answer is not an oracle for which ids exist.
 */
export const TERMS_ERROR_CODES = {
  TERMS_VERSION_NOT_FOUND: 'terms.version_not_found',
  /** A second draft was asked for while one exists: there is at most one, and it is edited. */
  TERMS_DRAFT_EXISTS: 'terms.draft_exists',
  /**
   * The draft moved since it was read — another edit, or it was published. Nothing was
   * written; the `currentRevision` detail names where it stands now (null: no longer a draft).
   */
  TERMS_DRAFT_CONFLICT: 'terms.draft_conflict',
  /** The version is published, and a published version is never edited or published again. */
  TERMS_VERSION_PUBLISHED: 'terms.version_published',
} as const;

/**
 * WP-A7 — support tickets (`docs/wp-a7-tickets-audit.md`). One remedy each; a ticket of
 * another tenant, another customer's ticket and a ticket that does not exist are all
 * `TICKET_NOT_FOUND`, so the answer is not an oracle for which ids exist.
 */
export const TICKET_ERROR_CODES = {
  TICKET_NOT_FOUND: 'ticket.not_found',
  /** A message to a CLOSED ticket. Support reopens it; a customer opens a new one. */
  TICKET_CLOSED: 'ticket.closed',
  /** The status change has no edge from where the ticket stands (`TICKET_MACHINE`). */
  TICKET_TRANSITION_INVALID: 'ticket.transition_invalid',
  /** The text is empty with nothing attached, or longer than `TICKET_MESSAGE_MAX_LENGTH`. */
  TICKET_MESSAGE_INVALID: 'ticket.message_invalid',
  /**
   * The file is refused; the `refusal` detail is a `TICKET_ATTACHMENT_REFUSALS` member for a
   * customer's file, and a `TICKET_REPLY_FILE_REFUSALS` member for support's (HF-A7).
   */
  TICKET_ATTACHMENT_REFUSED: 'ticket.attachment_refused',
  /** The customer already has `TICKET_OPEN_MAX_PER_CUSTOMER` open tickets. */
  TICKET_OPEN_LIMIT: 'ticket.open_limit',
  /** An open ticket about the same order exists: its request belongs there. */
  TICKET_ORDER_OPEN: 'ticket.order_open',
  /** The ticket already holds `TICKET_MESSAGES_MAX_PER_TICKET` messages. */
  TICKET_MESSAGE_LIMIT: 'ticket.message_limit',
  /** No ACTIVE category with that id in this tenant. */
  TICKET_CATEGORY_NOT_FOUND: 'ticket.category_not_found',
  /** The title is empty, longer than its bound, or already used by another category. */
  TICKET_CATEGORY_INVALID: 'ticket.category_invalid',
  /** The tenant already has `TICKET_CATEGORY_MAX` categories. */
  TICKET_CATEGORY_LIMIT: 'ticket.category_limit',
  /** The assignee is not an ACTIVE administrator of this tenant who may read tickets. */
  TICKET_ASSIGNEE_INVALID: 'ticket.assignee_invalid',
  /** A linked service, order or payment is not the ticket's customer's own. */
  TICKET_LINK_INVALID: 'ticket.link_invalid',
  /** The message has no attachment, or its file can no longer be fetched from Telegram. */
  TICKET_ATTACHMENT_UNAVAILABLE: 'ticket.attachment_unavailable',
  /**
   * HF-A7: support's file would take the tenant's undelivered files past
   * `TICKET_REPLY_FILE_STAGED_MAX_BYTES`. Nothing is written; it clears as Telegram accepts
   * the files already waiting.
   */
  TICKET_ATTACHMENT_STORAGE_FULL: 'ticket.attachment_storage_full',
  /** The customer wrote from RickPanel, and that ticket is closed, unlinked or refuses the file. */
  TICKET_CHANNEL_REFUSED: 'ticket.channel_refused',
} as const;

/**
 * Round 9, C5 — the customer's Telegram Mini App surface (`apps/api/src/surfaces/miniapp`).
 *
 * The authentication codes answer a request that carried no usable identity. They are
 * deliberately coarse: `MINIAPP_INIT_DATA_INVALID` covers a tampered hash, a hash made with
 * another bot's token, a missing field and a malformed user alike, so the answer is not an
 * oracle for which part of a forged `initData` was wrong. Expiry and a replay are their own
 * codes because the remedy differs — reopen the mini app from Telegram — and neither says
 * anything an attacker did not already know.
 */
export const MINIAPP_ERROR_CODES = {
  /** The mini app is switched off for this tenant (feature `mini_app`), or the bot is unknown. */
  MINIAPP_UNAVAILABLE: 'miniapp.unavailable',
  /** `initData` failed verification: bad or missing hash, wrong bot, malformed fields. */
  MINIAPP_INIT_DATA_INVALID: 'miniapp.init_data_invalid',
  /** `initData`'s `auth_date` is outside `miniapp.init_data_max_age_seconds` (or in the future). */
  MINIAPP_INIT_DATA_EXPIRED: 'miniapp.init_data_expired',
  /** This `initData` already minted a session: one `initData`, one session, never a second. */
  MINIAPP_INIT_DATA_REPLAYED: 'miniapp.init_data_replayed',
  /** No bearer token, an unknown one, an expired one, or one whose bot or tenant stopped. */
  MINIAPP_SESSION_INVALID: 'miniapp.session_invalid',
  /**
   * A gate the bot applies before any action applies here too. The `gate` detail is
   * `BLOCKED`, `CHANNELS` or `TERMS`; the customer's `/me` says what to show.
   */
  MINIAPP_GATE_REQUIRED: 'miniapp.gate_required',
  /** Too many requests from this customer (or, before a session exists, this address). */
  MINIAPP_RATE_LIMITED: 'miniapp.rate_limited',
  /** The request does not match its contract schema, or names an id that is not one. */
  MINIAPP_REQUEST_INVALID: 'miniapp.request_invalid',
  /**
   * The thing asked about is not this customer's, or does not exist — one answer for both,
   * so an id is not an oracle. The services' own not-found codes are answered as they are.
   */
  MINIAPP_NOT_FOUND: 'miniapp.not_found',
  /** The payment route asked for is not offered for this order or amount right now. */
  MINIAPP_ROUTE_UNAVAILABLE: 'miniapp.route_unavailable',
  /**
   * A receipt image is refused before anything is written: empty, larger than
   * `MINIAPP_RECEIPT_MAX_BYTES`, not a JPEG/PNG/WebP by its bytes, a declared type the bytes
   * contradict, or no receipt is expected for the payment. The `reason` detail says which.
   */
  MINIAPP_RECEIPT_REFUSED: 'miniapp.receipt_refused',
  /** Telegram did not take the image from the bot (e.g. the customer never started the bot). */
  MINIAPP_RECEIPT_UPLOAD_FAILED: 'miniapp.receipt_upload_failed',
} as const;

/**
 * PR-4 — the reseller web panel (`/api/reseller/v1`). Coarse on purpose where an answer
 * could be an oracle: one `SESSION_INVALID` for no cookie, an unknown, ended, expired or
 * suspended-reseller session; one `NOT_FOUND` for "not yours" and "does not exist". The
 * link's codes are distinct because the page says something different for each: a used link
 * («این لینک قبلاً باز شده است…») is not a broken one.
 */
export const RESELLER_WEB_ERROR_CODES = {
  /** The panel is switched off for this tenant (`reseller_web_panel`): answered as a 404. */
  UNAVAILABLE: 'reseller_web.unavailable',
  /** The link is unknown, malformed, for another tenant or address, or its reseller is not ACTIVE. */
  LINK_INVALID: 'reseller_web.link_invalid',
  /** The link was already opened once. */
  LINK_USED: 'reseller_web.link_used',
  /** The link's ten minutes are over. */
  LINK_EXPIRED: 'reseller_web.link_expired',
  /** No usable session: none, unknown, ended, expired, or the reseller is no longer ACTIVE. */
  SESSION_INVALID: 'reseller_web.session_invalid',
  /** The session waits for its second-factor code and may do nothing else yet. */
  SECOND_FACTOR_REQUIRED: 'reseller_web.second_factor_required',
  /** The code is wrong or already used. */
  SECOND_FACTOR_INVALID: 'reseller_web.second_factor_invalid',
  /** Two-step sign-in is already on (enrol) or off (disable). */
  SECOND_FACTOR_STATE: 'reseller_web.second_factor_state',
  /** Too many sign-in attempts from this address, or too many file fetches for this service. */
  RATE_LIMITED: 'reseller_web.rate_limited',
  /** The request does not match its contract schema. */
  REQUEST_INVALID: 'reseller_web.request_invalid',
  /** Not this reseller's, or does not exist — one answer for both. */
  NOT_FOUND: 'reseller_web.not_found',
  /** The panel cannot hand over connection files now (unreachable, refused, or none in this state). */
  FILES_UNAVAILABLE: 'reseller_web.files_unavailable',
  /** The bot could not deliver to the reseller's own chat (e.g. the bot was blocked). */
  TELEGRAM_UNDELIVERED: 'reseller_web.telegram_undelivered',
  /** The panel's provider cannot issue a fresh link for this service. */
  ROTATE_UNAVAILABLE: 'reseller_web.rotate_unavailable',
  /** PR-5: a «دلخواه» username was asked for more than one service; only quantity 1 may. */
  CUSTOM_USERNAME_SINGLE: 'reseller_web.custom_username_single',
  /** PR-5: «سرویس تست» is off, not configured, or today's quota is used up. */
  TRIAL_UNAVAILABLE: 'reseller_web.trial_unavailable',
  /** PR-5: an imported service's auto-renew needs the plan to renew into, chosen at opt-in. */
  AUTO_RENEW_PLAN_REQUIRED: 'reseller_web.auto_renew_plan_required',
} as const;
