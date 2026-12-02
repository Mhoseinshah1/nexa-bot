import {
  errors,
  isSystemContext,
  LEGACY_MIGRATION_APPROVAL_PHRASE,
  legacyMigrationDryRunInventoryIncomplete,
  LEGACY_MIGRATION_DECISIONS_MAX_BYTES,
  LEGACY_MIGRATION_PLAN_DIGEST_MISSING,
  LEGACY_MIGRATION_PROVIDER_INVENTORY_INCOMPLETE,
  LEGACY_MIGRATION_HTTP_ERROR_CODES,
  LEGACY_MIGRATION_PAGE_MAX,
  LEGACY_NXPKG_AUDIT_ACTIONS,
  PLATFORM_ERROR_CODES,
  legacyMigrationAdoptReportSchema,
  legacyMigrationApplyReportSchema,
  legacyMigrationApproveRequestSchema,
  legacyMigrationCommandRequestSchema,
  legacyMigrationDryRunReportSchema,
  legacyMigrationKeyRequestSchema,
  legacyMigrationPanelBindingsRequestSchema,
  legacyMigrationVerifyReportSchema,
  uuidV7Schema,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdGenerator,
  type IdempotencyStore,
  type LegacyMigrationCapabilitiesResponse,
  type LegacyMigrationImportListResponse,
  type LegacyMigrationImportView,
  type LegacyMigrationListQuery,
  type LegacyNxpkgImportStatus,
  type LegacyNxpkgKeyKind,
  type OperationalEventRecorder,
  type PermissionKey,
  type SecretCipher,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import { refuseImpersonatedSecretWrite } from '../../identity/application/impersonation.js';
import type { PermissionGuard } from '../../access/application/permission-guard.js';
import {
  assertSessionStillLive,
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../access/application/authorized-mutation.js';
import { rememberOnce } from '../../idempotency/application/remember-once.js';
import { hashRequest } from '../../idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SessionRepository } from '../../identity/application/ports.js';
import type { ScopeActivityReader } from '../../system/application/record-ping.service.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { sanitiseFilename } from '../../recovery/application/recovery.service.js';
import {
  digestsEqual,
  errorKind,
  LEGACY_MIGRATION_COMMAND_FROM,
} from '../domain/import-lifecycle.js';
import type {
  ImportCutoverApprovals,
  LegacyNxpkgImportPatch,
  LegacyNxpkgImportRepository,
  LegacyNxpkgImportRow,
  MigrationWorkspaces,
} from './ports.js';

export const LEGACY_MIGRATION_VIEW_PERMISSION = 'legacy.migration.view' satisfies PermissionKey;
export const LEGACY_MIGRATION_MANAGE_PERMISSION = 'legacy.migration.manage' satisfies PermissionKey;
export const LEGACY_MIGRATION_APPLY_PERMISSION = 'legacy.migration.apply' satisfies PermissionKey;
/** The cutover approval the restore page's approval also records (owner-only, CRITICAL). */
const LEGACY_CUTOVER_APPROVE_PERMISSION = 'legacy.cutover.approve' satisfies PermissionKey;

/** The reason the restore page's cutover approval is recorded with (Persian, as the owner reads it). */
export const LEGACY_MIGRATION_CUTOVER_REASON = 'تأیید بازیابی از صفحه بکاپ و بازیابی';

/** The purpose the package key is sealed under; the entity is the import row's id. */
export const LEGACY_MIGRATION_KEY_PURPOSE = 'legacy_migration.package_key' as const;

const ENTITY = 'LegacyNxpkgImport';
const CODES = LEGACY_MIGRATION_HTTP_ERROR_CODES;

export interface LegacyMigrationServiceDeps {
  readonly repository: LegacyNxpkgImportRepository;
  readonly workspaces: MigrationWorkspaces;
  readonly cipher: SecretCipher;
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly installationTenantId: () => string | null;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** `LEGACY_MIGRATION_ENABLED`. Off refuses every method, reads included. */
  readonly enabled: boolean;
  readonly maxUploadBytes: number;
  /** The importer's production guard, applied to this installation's own database. */
  readonly productionLikeTarget: boolean;
  /**
   * Production-like only: the target acknowledgement the `migration` process's environment
   * must carry for this tenant (a digest the guard itself prints; not a secret). Null otherwise.
   */
  readonly targetAcknowledgement: (tenantId: string) => string | null;
  /** Phase 7: the owner's cutover approval, recorded by the same approval. */
  readonly cutover: () => ImportCutoverApprovals;
  /**
   * Phase 7 — mutual exclusion: a disaster recovery is confirmed and not finished. Read
   * INSIDE the approval's transaction.
   */
  readonly recoveryActive: (tx: TransactionScope) => Promise<boolean>;
  readonly logger: {
    info(context: Record<string, unknown>, message: string): void;
    warn(context: Record<string, unknown>, message: string): void;
    error(context: Record<string, unknown>, message: string): void;
  };
}

/** An upload in flight: the directory exists, the row does not yet. */
export interface PendingPackageUpload {
  readonly importId: string;
  readonly packagePath: string;
  readonly fileName: string;
}

/** A decisions upload in flight. */
export interface PendingDecisionsUpload {
  readonly importId: string;
  readonly uploadPath: string;
}

/**
 * Mirza `.nxpkg` importer — the operator's half (`docs/legacy-migration/nxpkg-importer.md` §4,
 * §8). The Web Admin's only door to `legacy_nxpkg_imports`.
 *
 * NOTHING HERE OPENS A PACKAGE. Upload, key, panel bindings, decisions file, the dry-run
 * request, the approval and the cancel are rows and files; verification, the dry run and the
 * import are the `migration` process role's (`LegacyMigrationExecutor`), which polls this table
 * under a lease. No HTTP request decrypts, verifies or writes a customer — the recovery rule
 * (ADR-0028), for the same reason: a long, destructive job does not belong to a request.
 *
 * Permissions, each checked by the guard and, for a write, again INSIDE its transaction
 * (`runAuthorizedMutation`): `legacy.migration.view` to read, `legacy.migration.manage` (HIGH)
 * for every command but one, and the CRITICAL `legacy.migration.apply` for the approval, which
 * binds ONE dry run's digest. Every write reads scope activity inside its transaction, takes
 * an idempotency key (the uploads excepted: a raw body, and a re-upload is a new import or the
 * same content-addressed decisions file), and is audited with `LEGACY_NXPKG_AUDIT_ACTIONS` —
 * never with the key, a path or package content.
 *
 * THE KEY travels once: sealed with the installation keyring under
 * `legacy_migration.package_key` bound to the row, never logged, never returned, never audited,
 * never hashed into the idempotency store (the request hash covers the KIND only), and erased
 * by the repository in the same statement that makes the import terminal.
 */
export class LegacyMigrationService {
  private readonly pending = new WeakMap<
    PendingPackageUpload | PendingDecisionsUpload,
    { readonly tenantId: string; readonly actorId: string | null }
  >();

  constructor(private readonly deps: LegacyMigrationServiceDeps) {}

  // --- reads (legacy.migration.view) -------------------------------------------------------

  async capabilities(
    scope: TenantContext,
    actor: ActorContext,
  ): Promise<LegacyMigrationCapabilitiesResponse> {
    // Not refused when the flag is off: this is the document that SAYS it is off.
    await this.deps.guard.check(scope, actor, LEGACY_MIGRATION_VIEW_PERMISSION);
    const installation = this.isInstallation(scope);
    return {
      enabled: this.deps.enabled && installation,
      maxUploadBytes: this.deps.maxUploadBytes,
      maxDecisionsBytes: LEGACY_MIGRATION_DECISIONS_MAX_BYTES,
      approvalPhrase: LEGACY_MIGRATION_APPROVAL_PHRASE,
      productionLikeTarget: this.deps.productionLikeTarget,
      targetAcknowledgement: installation ? this.deps.targetAcknowledgement(scope.tenantId) : null,
    };
  }

  async list(
    scope: TenantContext,
    actor: ActorContext,
    query: LegacyMigrationListQuery,
  ): Promise<LegacyMigrationImportListResponse> {
    this.assertEnabled();
    await this.deps.guard.check(scope, actor, LEGACY_MIGRATION_VIEW_PERMISSION);
    const limit = query.limit ?? LEGACY_MIGRATION_PAGE_MAX;
    const rows = await this.deps.repository.page({
      tenantId: scope.tenantId,
      limit,
      before: query.after ?? null,
    });
    const page = rows.slice(0, limit);
    const now = this.deps.clock.now();
    return {
      imports: page.map((row) => legacyMigrationView(row, now)),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async detail(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
  ): Promise<LegacyMigrationImportView> {
    this.assertEnabled();
    await this.deps.guard.check(scope, actor, LEGACY_MIGRATION_VIEW_PERMISSION);
    return legacyMigrationView(await this.require(scope, id), this.deps.clock.now());
  }

  // --- the package upload (legacy.migration.manage) ----------------------------------------

  /**
   * Makes the private directory the bytes will be streamed into. Called BEFORE the stream is
   * read. The row is written by `completeUpload`, because the row's own CHECKs need the
   * server's digest and byte count, which do not exist until the bytes have arrived.
   */
  async beginUpload(
    scope: TenantContext,
    actor: ActorContext,
    input: { readonly fileName: string },
  ): Promise<PendingPackageUpload> {
    this.assertEnabled();
    await this.requirePermission(scope, actor, LEGACY_MIGRATION_MANAGE_PERMISSION, {
      action: LEGACY_NXPKG_AUDIT_ACTIONS.upload,
      entityId: null,
    });
    // An early refusal only, so a second package is not streamed for nothing; the partial
    // unique index decides at the insert.
    if ((await this.deps.repository.active(scope.tenantId)) !== null) {
      throw alreadyActive();
    }
    const importId = this.deps.ids.uuid();
    const files = await this.deps.workspaces.create(importId);
    const upload = Object.freeze({
      importId,
      packagePath: files.packagePath,
      fileName: sanitiseFilename(input.fileName),
    });
    this.pending.set(upload, { tenantId: scope.tenantId, actorId: actor.id });
    return upload;
  }

  /** Records what arrived: the SERVER's digest and count, never a client's. */
  async completeUpload(
    scope: TenantContext,
    actor: ActorContext,
    upload: PendingPackageUpload,
    input: { readonly bytes: number; readonly sha256: string },
  ): Promise<LegacyMigrationImportView> {
    const action = LEGACY_NXPKG_AUDIT_ACTIONS.upload;
    this.takePending(scope, actor, upload);
    try {
      const row = await runAuthorizedMutation(
        this.mutationDeps(),
        scope,
        actor,
        LEGACY_MIGRATION_MANAGE_PERMISSION,
        { action, entityType: ENTITY, entityId: upload.importId },
        async (tx) => {
          this.assertInstallation(scope, LEGACY_MIGRATION_MANAGE_PERMISSION);
          await this.assertScopeActive(scope, tx);
          const created = await this.deps.repository.insert(
            {
              id: upload.importId,
              tenantId: scope.tenantId,
              fileName: upload.fileName,
              filePath: upload.packagePath,
              fileSha256: input.sha256,
              fileBytes: BigInt(input.bytes),
              requestedByAdminId: adminIdOf(actor),
              now: this.deps.clock.now(),
            },
            tx,
          );
          await this.deps.audit.record(
            scope,
            actor,
            {
              action,
              entityType: ENTITY,
              entityId: created.id,
              before: null,
              after: {
                status: created.status,
                fileSha256: created.fileSha256,
                fileBytes: String(created.fileBytes),
              },
              result: 'SUCCESS',
            },
            tx,
          );
          return created;
        },
      );
      return legacyMigrationView(row, this.deps.clock.now());
    } catch (error) {
      await this.discardUpload(upload);
      throw error;
    }
  }

  /** Removes an upload's directory: a row never written leaves no file behind. */
  async failUpload(upload: PendingPackageUpload): Promise<void> {
    if (!this.pending.delete(upload)) return;
    await this.discardUpload(upload);
  }

  private async discardUpload(upload: PendingPackageUpload): Promise<void> {
    await this.deps.workspaces.discard(upload.importId).catch((error: unknown) => {
      this.deps.logger.error(
        // The type and code only: a filesystem error's message names the upload's path (L3).
        { importId: upload.importId, err: errorKind(error) },
        'an abandoned legacy migration upload could not be removed',
      );
    });
  }

  // --- configuration (legacy.migration.manage) ---------------------------------------------

  /**
   * The package key or passphrase, sealed. UPLOADED, before the worker takes it; or VERIFIED /
   * DRY_RUN_DONE while the import holds NO key — the `migration` role erased an idle one
   * (`LEGACY_MIGRATION_KEY_IDLE_MS`). A key held there is never replaced.
   */
  async setKey(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    body: unknown,
  ): Promise<LegacyMigrationImportView> {
    // Phase 6B «ورود به پنل»: an entered session never seals a secret (ADR-0039 § 9).
    refuseImpersonatedSecretWrite(actor, 'legacy_migration.package_key');
    const action = LEGACY_NXPKG_AUDIT_ACTIONS.configure;
    this.assertEnabled();
    await this.requirePermission(scope, actor, LEGACY_MIGRATION_MANAGE_PERMISSION, {
      action,
      entityId: id,
    });
    const parsed = legacyMigrationKeyRequestSchema.safeParse(body);
    // The refusal names no value: a schema message can echo what it refused.
    if (!parsed.success) {
      throw errors.validation(
        CODES.REQUEST_INVALID,
        'Give exactly one of a key file or a passphrase.',
      );
    }
    const command = parsed.data;
    const kind: LegacyNxpkgKeyKind = 'keyFileText' in command ? 'KEY_FILE' : 'PASSPHRASE';
    const secret = 'keyFileText' in command ? command.keyFileText : command.passphrase;
    // The KIND and the import, never the secret: no digest of a passphrase is stored.
    const requestHash = hashRequest({ action, item: 'key', importId: id, kind });
    return this.idempotent(
      scope,
      actor,
      { idempotencyKey: command.idempotencyKey, requestHash, id, action },
      async (tx) => {
        const row = await this.lockFor(scope, id, LEGACY_MIGRATION_COMMAND_FROM.setKey, tx);
        if (row.status !== 'UPLOADED' && row.keyCiphertext !== null) throw invalidState(row.status);
        const sealed = this.deps.cipher.encrypt(secret, {
          purpose: LEGACY_MIGRATION_KEY_PURPOSE,
          tenantId: scope.tenantId,
          entityId: row.id,
        });
        await this.mustPatch(
          {
            id: row.id,
            tenantId: scope.tenantId,
            from: LEGACY_MIGRATION_COMMAND_FROM.setKey,
            unowned: true,
            now: this.deps.clock.now(),
            patch: { keyCiphertext: sealed.ciphertext, keyKeyId: sealed.keyId, keyKind: kind },
          },
          tx,
        );
        await this.auditConfigure(scope, actor, row, { item: 'key', keyKind: kind }, tx);
      },
    );
  }

  /**
   * Package panel target → NEXA panel. Recorded as given; the `migration` role validates each
   * against the tenant's ACTIVE `rickpanel` panels at the dry run and again at the apply.
   * After a dry run, a change returns the import to VERIFIED and clears that dry run.
   */
  async setPanelBindings(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    body: unknown,
  ): Promise<LegacyMigrationImportView> {
    const action = LEGACY_NXPKG_AUDIT_ACTIONS.configure;
    this.assertEnabled();
    await this.requirePermission(scope, actor, LEGACY_MIGRATION_MANAGE_PERMISSION, {
      action,
      entityId: id,
    });
    const command = legacyMigrationPanelBindingsRequestSchema.parse(body);
    const bindings = command.bindings.map((binding) => ({
      codePanel: binding.codePanel,
      panelId: binding.panelId.toLowerCase(),
    }));
    const requestHash = hashRequest({ action, item: 'panel_bindings', importId: id, bindings });
    return this.idempotent(
      scope,
      actor,
      { idempotencyKey: command.idempotencyKey, requestHash, id, action },
      async (tx) => {
        const row = await this.lockFor(
          scope,
          id,
          LEGACY_MIGRATION_COMMAND_FROM.setPanelBindings,
          tx,
        );
        await this.reconfigure(scope, row, { panelBindings: bindings }, tx);
        await this.auditConfigure(
          scope,
          actor,
          row,
          { item: 'panel_bindings', bindings: bindings.length },
          tx,
        );
      },
    );
  }

  /** A path for the incoming decisions file. Refused early when the import cannot take one. */
  async beginDecisionsUpload(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
  ): Promise<PendingDecisionsUpload> {
    this.assertEnabled();
    await this.requirePermission(scope, actor, LEGACY_MIGRATION_MANAGE_PERMISSION, {
      action: LEGACY_NXPKG_AUDIT_ACTIONS.configure,
      entityId: id,
    });
    const row = await this.require(scope, id);
    if (!acceptsCommand(row, LEGACY_MIGRATION_COMMAND_FROM.uploadDecisions)) {
      throw invalidState(row.status);
    }
    const upload = Object.freeze({
      importId: row.id,
      uploadPath: this.deps.workspaces.decisionsUploadPath(row.id),
    });
    this.pending.set(upload, { tenantId: scope.tenantId, actorId: actor.id });
    return upload;
  }

  /**
   * Records the converter's `ownership-decisions.json` (design §7). Stored content-addressed
   * and verified by the `migration` role, never here: nothing in a request reads it.
   */
  async completeDecisionsUpload(
    scope: TenantContext,
    actor: ActorContext,
    upload: PendingDecisionsUpload,
    input: { readonly bytes: number; readonly sha256: string },
  ): Promise<LegacyMigrationImportView> {
    const action = LEGACY_NXPKG_AUDIT_ACTIONS.configure;
    this.takePending(scope, actor, upload);
    let previous: string | null = null;
    try {
      const finalPath = this.deps.workspaces.decisionsPath(upload.importId, input.sha256);
      await runAuthorizedMutation(
        this.mutationDeps(),
        scope,
        actor,
        LEGACY_MIGRATION_MANAGE_PERMISSION,
        { action, entityType: ENTITY, entityId: upload.importId },
        async (tx) => {
          this.assertInstallation(scope, LEGACY_MIGRATION_MANAGE_PERMISSION);
          await this.assertScopeActive(scope, tx);
          const row = await this.lockFor(
            scope,
            upload.importId,
            LEGACY_MIGRATION_COMMAND_FROM.uploadDecisions,
            tx,
          );
          // The filename belongs to this upload. A later upload of the same bytes cannot
          // reuse the path whose removal this commit may already have scheduled.
          await this.deps.workspaces.promote(upload.uploadPath, finalPath);
          previous = row.decisionsFilePath === finalPath ? null : row.decisionsFilePath;
          await this.reconfigure(
            scope,
            row,
            {
              decisionsFilePath: finalPath,
              decisionsSummary: { sha256: input.sha256, bytes: input.bytes },
            },
            tx,
          );
          await this.auditConfigure(
            scope,
            actor,
            row,
            { item: 'decisions', sha256: input.sha256, bytes: input.bytes },
            tx,
          );
        },
      );
    } catch (error) {
      await this.deps.workspaces.removeFile(upload.uploadPath).catch(() => undefined);
      throw error;
    }
    if (previous !== null) {
      await this.deps.workspaces.removeFile(previous).catch(() => undefined);
    }
    return this.detailUnchecked(scope, upload.importId);
  }

  /** Abandons a decisions upload's partial file. */
  async failDecisionsUpload(upload: PendingDecisionsUpload): Promise<void> {
    if (!this.pending.delete(upload)) return;
    await this.deps.workspaces.removeFile(upload.uploadPath).catch(() => undefined);
  }

  // --- the dry run, the approval, the cancel -------------------------------------------------

  async requestDryRun(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    body: unknown,
  ): Promise<LegacyMigrationImportView> {
    const action = LEGACY_NXPKG_AUDIT_ACTIONS.requestDryRun;
    this.assertEnabled();
    await this.requirePermission(scope, actor, LEGACY_MIGRATION_MANAGE_PERMISSION, {
      action,
      entityId: id,
    });
    const command = legacyMigrationCommandRequestSchema.parse(body);
    const requestHash = hashRequest({ action, importId: id });
    return this.idempotent(
      scope,
      actor,
      { idempotencyKey: command.idempotencyKey, requestHash, id, action },
      async (tx) => {
        const row = await this.lockFor(scope, id, LEGACY_MIGRATION_COMMAND_FROM.requestDryRun, tx);
        // An idle key was erased (L4): the dry run would wait for it unseen. Say so now.
        if (row.keyCiphertext === null) {
          throw errors.conflict(
            CODES.INVALID_STATE,
            'Give the package key again before a dry run: the idle one was erased.',
            { status: row.status, reason: 'PACKAGE_KEY_MISSING' },
          );
        }
        if (row.panelBindings === null || row.panelBindings.length === 0) {
          throw errors.conflict(
            CODES.INVALID_STATE,
            'Choose a NEXA panel for the package panels before a dry run.',
            { status: row.status, reason: 'PANEL_BINDINGS_MISSING' },
          );
        }
        const moved = await this.deps.repository.transition(
          {
            id: row.id,
            tenantId: scope.tenantId,
            from: LEGACY_MIGRATION_COMMAND_FROM.requestDryRun,
            to: 'DRY_RUN_REQUESTED',
            unowned: true,
            now: this.deps.clock.now(),
            // A new dry run starts its own count: the executor counts every start, from
            // DRY_RUN_REQUESTED on, against LEGACY_MIGRATION_MAX_STEP_ATTEMPTS.
            // SFR A2: and its own memory evidence — a reading from the run before is not this one's.
            patch: {
              ...CLEAR_DRY_RUN,
              progress: {
                ...row.progress,
                dryRunAttempts: 0,
                memoryPeak: null,
                attemptsExhaustedCause: null,
              },
            },
          },
          tx,
        );
        if (!moved) throw invalidState(row.status);
        await this.deps.audit.record(
          scope,
          actor,
          {
            action,
            entityType: ENTITY,
            entityId: row.id,
            before: { status: row.status },
            after: { status: 'DRY_RUN_REQUESTED', fileSha256: row.fileSha256 },
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
  }

  /**
   * The owner approves ONE dry run, by its digest, and the import starts.
   *
   * Three things, each required on top of the others: the CRITICAL `legacy.migration.apply`;
   * the typed phrase (a misclick defence, nothing more); and `dryRunSha256` equal to the
   * import's CURRENT `dry_run_sha256`, in the transaction AND in the UPDATE's predicate — so an
   * approval read off one report can never start an import computed from another. The
   * executor re-checks the binding and the package's SHA-256 before it writes anything.
   *
   * PHASE 7 — the restore page's ONE confirmation folds in the owner gates the CLI path asks
   * for elsewhere, so the page never sends anyone to another page or a server command:
   *
   * - production-like target: `targetAcknowledgement` must equal this installation's own
   *   (`TARGET_ACK_MISMATCH` otherwise), and is stored (`target_ack`) for the executor, which
   *   accepts it in place of the process environment's;
   * - the owner's CUTOVER approval of the dry run's seven values is recorded in the same
   *   transaction (`legacy.cutover.approve` is required too), in the owner's name, reused when
   *   an identical one exists;
   * - a confirmed, unfinished disaster recovery refuses the approval (`RECOVERY_ACTIVE`): one
   *   restore at a time, whichever came first.
   */
  async approve(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    body: unknown,
  ): Promise<LegacyMigrationImportView> {
    const action = LEGACY_NXPKG_AUDIT_ACTIONS.approve;
    this.assertEnabled();
    // The permission FIRST: a caller without it is audited DENIED and learns nothing else.
    await this.requirePermission(scope, actor, LEGACY_MIGRATION_APPLY_PERMISSION, {
      action,
      entityId: id,
    });
    // The cutover approval this call also records is the owner's too: asked up front, so a
    // caller without it is audited DENIED for exactly that permission.
    await this.requirePermission(scope, actor, LEGACY_CUTOVER_APPROVE_PERMISSION, {
      action,
      entityId: id,
    });
    const command = legacyMigrationApproveRequestSchema.parse(body);
    if (command.confirmation !== LEGACY_MIGRATION_APPROVAL_PHRASE) {
      throw errors.validation(
        CODES.CONFIRMATION_INVALID,
        'The confirmation phrase does not match. Nothing was approved.',
      );
    }
    // Production-like: the owner confirms THIS database and tenant — the value the
    // capabilities show — or nothing is approved. Elsewhere there is nothing to acknowledge.
    let targetAck: string | null = null;
    if (this.deps.productionLikeTarget) {
      const expected = this.deps.targetAcknowledgement(scope.tenantId);
      if (
        expected === null ||
        command.targetAcknowledgement === null ||
        !digestsEqual(command.targetAcknowledgement, expected)
      ) {
        throw errors.validation(
          CODES.TARGET_ACK_MISMATCH,
          'This approval does not acknowledge this installation’s database. Nothing was approved.',
        );
      }
      targetAck = expected;
    }
    const requestHash = hashRequest({
      action,
      importId: id,
      dryRunSha256: command.dryRunSha256,
      targetAcknowledgement: targetAck,
      ...(command.acknowledgedHeldServices === undefined
        ? {}
        : {
            acknowledgedHeldServices: command.acknowledgedHeldServices,
          }),
      ...(command.acknowledgedOwnershipRulesV1 === true
        ? { acknowledgedOwnershipRulesV1: true }
        : {}),
    });
    return this.idempotent(
      scope,
      actor,
      {
        idempotencyKey: command.idempotencyKey,
        requestHash,
        id,
        action,
        permission: LEGACY_MIGRATION_APPLY_PERMISSION,
        additionalPermission: LEGACY_CUTOVER_APPROVE_PERMISSION,
      },
      async (tx) => {
        const row = await this.lockFor(scope, id, LEGACY_MIGRATION_COMMAND_FROM.approve, tx);
        if (row.dryRunSha256 === null || !digestsEqual(row.dryRunSha256, command.dryRunSha256)) {
          throw errors.conflict(
            CODES.DIGEST_MISMATCH,
            'This approval names a dry run that is not the import’s current one. Nothing was approved.',
          );
        }
        if (row.keyCiphertext === null) throw invalidState(row.status);
        // Production-like: a dry run that planned on an incomplete live RickPanel inventory
        // is not approvable. The import reads the panel again; a plan made on a read that
        // did not hold is not one it can be compared with (DRY_RUN_MISMATCH), and which
        // accounts it would adopt is exactly what that read left undecided. The invoices the
        // report's inventory hold quarantines (a per-name read that held, a name it could not
        // decide) are not counted: they import as history and review, never adopted.
        if (
          this.deps.productionLikeTarget &&
          legacyMigrationDryRunInventoryIncomplete(
            row.dryRunReport?.warnings,
            row.dryRunReport?.inventoryHold,
          ) > 0
        ) {
          throw errors.conflict(
            CODES.INVALID_STATE,
            'This dry run planned on an incomplete RickPanel inventory. Run the dry run again until every production panel is read completely. Nothing was approved.',
            { status: row.status, reason: LEGACY_MIGRATION_PROVIDER_INVENTORY_INCOMPLETE },
          );
        }
        // Production-like: a dry run without the plan's digest cannot bind the import to it.
        // Not only `null`: the stored report is not re-parsed, and a row written by a release
        // before the field existed has no key at all — the import would then be given no
        // digest and compare nothing. Anything that is not the digest string is refused.
        if (
          this.deps.productionLikeTarget &&
          typeof row.dryRunReport?.planTalliesDigest !== 'string'
        ) {
          throw errors.conflict(
            CODES.INVALID_STATE,
            'This dry run reported no plan digest. Run the dry run again. Nothing was approved.',
            { status: row.status, reason: LEGACY_MIGRATION_PLAN_DIGEST_MISSING },
          );
        }
        const values = row.dryRunReport?.cutover;
        if (values === undefined || row.verifyReport === null) throw invalidState(row.status);
        if (await this.deps.recoveryActive(tx)) {
          throw errors.conflict(
            CODES.RECOVERY_ACTIVE,
            'A restore of this installation is confirmed and not finished. Nothing was approved.',
          );
        }
        // A9 (D9) after the restore interlock: a confirmed restore is the refusal an operator
        // must see first; either way nothing is approved without the held-count acknowledgement.
        if (this.deps.productionLikeTarget) {
          const held = row.dryRunReport?.heldLiveServices;
          if (!Number.isSafeInteger(held) || command.acknowledgedHeldServices !== held) {
            throw errors.conflict(
              CODES.INVALID_STATE,
              'Acknowledge the held service count from this dry run. Run a new dry run if the count is missing.',
            );
          }
          if (
            (row.verifyReport.ownershipRulesVersion ?? 1) < 2 &&
            command.acknowledgedOwnershipRulesV1 !== true
          ) {
            throw errors.conflict(
              CODES.INVALID_STATE,
              'Acknowledge that this package used the earlier ownership rules.',
            );
          }
        }
        const now = this.deps.clock.now();
        const moved = await this.deps.repository.transition(
          {
            id: row.id,
            tenantId: scope.tenantId,
            from: LEGACY_MIGRATION_COMMAND_FROM.approve,
            to: 'APPROVED',
            unowned: true,
            expectDryRunSha256: command.dryRunSha256,
            now,
            patch: {
              approvedDryRunSha256: command.dryRunSha256,
              approvedByAdminId: adminIdOf(actor),
              approvedAt: now,
              targetAck,
            },
          },
          tx,
        );
        if (!moved) throw invalidState(row.status);
        // The owner's cutover approval of the seven values the approved dry run recorded, in
        // the same transaction: both commit or neither does.
        const cutover = await this.deps.cutover().recordImportApproval(
          scope,
          actor,
          {
            importId: row.id,
            binding: values,
            synthetic: row.verifyReport.synthetic,
            reason: LEGACY_MIGRATION_CUTOVER_REASON,
          },
          tx,
        );
        await this.deps.audit.record(
          scope,
          actor,
          {
            action,
            entityType: ENTITY,
            entityId: row.id,
            before: { status: row.status },
            after: {
              status: 'APPROVED',
              fileSha256: row.fileSha256,
              dryRunSha256: command.dryRunSha256,
              packageSourceFingerprint: row.packageSourceFingerprint,
              targetAcknowledged: targetAck !== null,
              acknowledgedHeldServices: command.acknowledgedHeldServices ?? null,
              acknowledgedOwnershipRulesV1: command.acknowledgedOwnershipRulesV1 === true,
              cutoverApprovalId: cutover.approvalId,
            },
            reason: 'The owner approved a Mirza package dry run and started its import.',
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
  }

  /**
   * The "adopt approved" lane (`docs/legacy-migration/service-review.md` §4b): a VERIFIED
   * upload of a package whose import of this tenant already finished asks the `recovery` role
   * to execute the operators' ADOPT approvals of that source — instead of a dry run, which the
   * fresh-target guard refuses on an imported tenant.
   *
   * Charged on the CRITICAL `legacy.migration.apply` (audited as such): the lane writes
   * adoptions, which `legacy.migration.manage` promises never to do. Every approval it executes
   * was made under `legacy.services.decide`; the execution itself is the importer's, under
   * `maintenance.run`, with every guard of §4b. Refused here — nothing changes — without the
   * key or the panel bindings, for a source no finished import of this tenant came from
   * (`NO_COMPLETED_IMPORT`), and while a restore of the installation is confirmed.
   */
  async requestAdopt(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    body: unknown,
  ): Promise<LegacyMigrationImportView> {
    const action = LEGACY_NXPKG_AUDIT_ACTIONS.requestAdopt;
    this.assertEnabled();
    await this.requirePermission(scope, actor, LEGACY_MIGRATION_APPLY_PERMISSION, {
      action,
      entityId: id,
    });
    const command = legacyMigrationCommandRequestSchema.parse(body);
    const requestHash = hashRequest({ action, importId: id });
    return this.idempotent(
      scope,
      actor,
      {
        idempotencyKey: command.idempotencyKey,
        requestHash,
        id,
        action,
        permission: LEGACY_MIGRATION_APPLY_PERMISSION,
      },
      async (tx) => {
        const row = await this.lockFor(scope, id, LEGACY_MIGRATION_COMMAND_FROM.requestAdopt, tx);
        if (row.keyCiphertext === null) {
          throw errors.conflict(
            CODES.INVALID_STATE,
            'Give the package key again first: the idle one was erased.',
            { status: row.status, reason: 'PACKAGE_KEY_MISSING' },
          );
        }
        if (row.panelBindings === null || row.panelBindings.length === 0) {
          throw errors.conflict(
            CODES.INVALID_STATE,
            'Choose the NEXA panels for the package panels first (the same as its import).',
            { status: row.status, reason: 'PANEL_BINDINGS_MISSING' },
          );
        }
        const source = row.packageSourceFingerprint;
        if (source === null || row.verifyReport === null) throw invalidState(row.status);
        const imported = await this.deps.repository.latestCompletedOf(scope.tenantId, source, tx);
        if (imported === null) {
          throw errors.conflict(
            CODES.NO_COMPLETED_IMPORT,
            'No finished import of this package’s source exists on this tenant. Nothing changed.',
          );
        }
        if (await this.deps.recoveryActive(tx)) {
          throw errors.conflict(
            CODES.RECOVERY_ACTIVE,
            'A restore of this installation is confirmed and not finished. Nothing changed.',
          );
        }
        const moved = await this.deps.repository.transition(
          {
            id: row.id,
            tenantId: scope.tenantId,
            from: LEGACY_MIGRATION_COMMAND_FROM.requestAdopt,
            to: 'ADOPT_REQUESTED',
            unowned: true,
            now: this.deps.clock.now(),
            // A new request starts its own count (bounded like the dry run's).
            patch: {
              progress: { ...row.progress, phase: null, blocker: null, adoptAttempts: 0 },
            },
          },
          tx,
        );
        if (!moved) throw invalidState(row.status);
        await this.deps.audit.record(
          scope,
          actor,
          {
            action,
            entityType: ENTITY,
            entityId: row.id,
            before: { status: row.status },
            after: {
              status: 'ADOPT_REQUESTED',
              fileSha256: row.fileSha256,
              packageSourceFingerprint: source,
              importId: imported.id,
              importLegacyRunId: imported.applyLegacyRunId,
            },
            reason:
              'The owner asked to execute the approved adoptions of an imported Mirza source.',
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
  }

  /** Any non-terminal state but APPLYING (an apply in progress is finished, never abandoned). */
  async cancel(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    body: unknown,
  ): Promise<LegacyMigrationImportView> {
    const action = LEGACY_NXPKG_AUDIT_ACTIONS.cancel;
    this.assertEnabled();
    await this.requirePermission(scope, actor, LEGACY_MIGRATION_MANAGE_PERMISSION, {
      action,
      entityId: id,
    });
    const command = legacyMigrationCommandRequestSchema.parse(body);
    const requestHash = hashRequest({ action, importId: id });
    return this.idempotent(
      scope,
      actor,
      { idempotencyKey: command.idempotencyKey, requestHash, id, action },
      async (tx) => {
        const row = await this.lockFor(scope, id, LEGACY_MIGRATION_COMMAND_FROM.cancel, tx, {
          // A cancel does not wait for the worker: the worker's next lease-guarded write
          // matches nothing, and it stops (its heartbeat is refused, its step aborted).
          allowOwned: true,
        });
        const moved = await this.deps.repository.transition(
          {
            id: row.id,
            tenantId: scope.tenantId,
            from: LEGACY_MIGRATION_COMMAND_FROM.cancel,
            to: 'CANCELLED',
            now: this.deps.clock.now(),
            patch: { errorCode: 'CANCELLED' },
          },
          tx,
        );
        if (!moved) throw invalidState(row.status);
        await this.deps.audit.record(
          scope,
          actor,
          {
            action,
            entityType: ENTITY,
            entityId: row.id,
            before: { status: row.status },
            after: { status: 'CANCELLED', fileSha256: row.fileSha256 },
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
  }

  // --- internals --------------------------------------------------------------------------

  /**
   * One command: replay its stored answer if this key already ran, else run it inside an
   * authorized transaction that reads scope activity, then remember the key. The stored
   * result is the import id; the answer is the import as it stands.
   */
  private async idempotent(
    scope: TenantContext,
    actor: ActorContext,
    command: {
      readonly idempotencyKey: string;
      readonly requestHash: string;
      readonly id: string;
      readonly action: string;
      readonly permission?: PermissionKey;
      readonly additionalPermission?: PermissionKey;
    },
    fn: (tx: TransactionScope) => Promise<void>,
  ): Promise<LegacyMigrationImportView> {
    const { idempotencyKey, requestHash, id } = command;
    const permission = command.permission ?? LEGACY_MIGRATION_MANAGE_PERMISSION;
    const deps = this.mutationDeps();
    const denial = { action: command.action, entityType: ENTITY, entityId: id };
    const find = (tx: TransactionScope) =>
      this.deps.idempotency.find<{ importId: string }>(
        scope,
        actor.surface,
        idempotencyKey,
        requestHash,
        tx,
      );
    const checkScope = async (tx: TransactionScope): Promise<void> => {
      this.assertInstallation(scope, permission);
      if (command.additionalPermission !== undefined) {
        await deps.guard.check(scope, actor, command.additionalPermission, tx);
      }
    };
    // A replay is an authorized read, even while the original import holds the write gate.
    let replay: LegacyMigrationImportView | null;
    try {
      replay = await this.deps.uow.runSnapshot(scope, async (tx) => {
        const found = await find(tx);
        if (found === null) return null;
        await assertSessionStillLive(deps, scope, actor, tx);
        await deps.guard.check(scope, actor, permission, tx);
        await checkScope(tx);
        return this.detailUnchecked(scope, found.result.importId, tx);
      });
    } catch (error) {
      await recordMutationDenial(deps, scope, actor, permission, denial, error);
      if (command.additionalPermission !== undefined) {
        await recordMutationDenial(deps, scope, actor, command.additionalPermission, denial, error);
      }
      throw error;
    }
    if (replay !== null) return replay;
    try {
      await runAuthorizedMutation(deps, scope, actor, permission, denial, async (tx) => {
        await checkScope(tx);
        if ((await find(tx)) !== null) return;
        await this.assertScopeActive(scope, tx);
        await fn(tx);
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          idempotencyKey,
          requestHash,
          { importId: id },
          tx,
        );
      });
    } catch (error) {
      if (command.additionalPermission !== undefined) {
        await recordMutationDenial(deps, scope, actor, command.additionalPermission, denial, error);
      }
      throw error;
    }
    return this.detailUnchecked(scope, id);
  }

  /** Locks the row and checks it accepts a command from these states, with no live worker. */
  private async lockFor(
    scope: TenantContext,
    id: string,
    from: readonly LegacyNxpkgImportStatus[],
    tx: TransactionScope,
    options: { readonly allowOwned?: boolean } = {},
  ): Promise<LegacyNxpkgImportRow> {
    const row = await this.deps.repository.byId(scope.tenantId, validId(id), { tx, lock: true });
    if (row === null) throw notFound();
    if (!from.includes(row.status)) throw invalidState(row.status);
    if (options.allowOwned !== true && row.claimedBy !== null) throw invalidState(row.status);
    return row;
  }

  /**
   * Writes a configuration change. From DRY_RUN_DONE it is also a transition back to
   * VERIFIED that clears the dry run, so no approval can bind a report computed from inputs
   * the import no longer has.
   */
  private async reconfigure(
    scope: TenantContext,
    row: LegacyNxpkgImportRow,
    patch: LegacyNxpkgImportPatch,
    tx: TransactionScope,
  ): Promise<void> {
    const now = this.deps.clock.now();
    if (row.status === 'DRY_RUN_DONE') {
      const moved = await this.deps.repository.transition(
        {
          id: row.id,
          tenantId: scope.tenantId,
          from: ['DRY_RUN_DONE'],
          to: 'VERIFIED',
          unowned: true,
          now,
          patch: { ...patch, ...CLEAR_DRY_RUN },
        },
        tx,
      );
      if (!moved) throw invalidState(row.status);
      return;
    }
    await this.mustPatch(
      {
        id: row.id,
        tenantId: scope.tenantId,
        from: [row.status],
        unowned: true,
        now,
        patch,
      },
      tx,
    );
  }

  private async mustPatch(
    input: Parameters<LegacyNxpkgImportRepository['patch']>[0],
    tx: TransactionScope,
  ): Promise<void> {
    if (!(await this.deps.repository.patch(input, tx))) throw invalidState(null);
  }

  private async auditConfigure(
    scope: TenantContext,
    actor: ActorContext,
    row: LegacyNxpkgImportRow,
    after: Record<string, unknown>,
    tx: TransactionScope,
  ): Promise<void> {
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: LEGACY_NXPKG_AUDIT_ACTIONS.configure,
        entityType: ENTITY,
        entityId: row.id,
        before: { status: row.status },
        after,
        result: 'SUCCESS',
      },
      tx,
    );
  }

  private async detailUnchecked(
    scope: TenantContext,
    id: string,
    tx?: TransactionScope,
  ): Promise<LegacyMigrationImportView> {
    return legacyMigrationView(await this.require(scope, id, tx), this.deps.clock.now());
  }

  private async require(
    scope: TenantContext,
    id: string,
    tx?: TransactionScope,
  ): Promise<LegacyNxpkgImportRow> {
    const row = await this.deps.repository.byId(
      scope.tenantId,
      validId(id),
      tx === undefined ? undefined : { tx },
    );
    if (row === null) throw notFound();
    return row;
  }

  private assertEnabled(): void {
    if (!this.deps.enabled) {
      throw errors.preconditionFailed(
        CODES.DISABLED,
        'Mirza package import is turned off on this installation (LEGACY_MIGRATION_ENABLED).',
      );
    }
  }

  private async assertScopeActive(scope: TenantContext, tx: TransactionScope): Promise<void> {
    if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
      throw errors.conflict(CODES.SCOPE_STOPPED, 'This installation has stopped accepting work.');
    }
  }

  private isInstallation(scope: TenantContext): boolean {
    return (
      !isSystemContext(scope) &&
      scope.tenantId.toLowerCase() === this.deps.installationTenantId()?.toLowerCase()
    );
  }

  private assertInstallation(scope: TenantContext, permission: PermissionKey): void {
    if (!this.isInstallation(scope)) {
      throw errors.permissionDenied(
        PLATFORM_ERROR_CODES.PERMISSION_DENIED,
        'Legacy migration changes require the installation tenant.',
        { permission },
      );
    }
  }

  /** Only the caller that started a stream can finish it. Paths never come from a command. */
  private takePending(
    scope: TenantContext,
    actor: ActorContext,
    upload: PendingPackageUpload | PendingDecisionsUpload,
  ): void {
    const pending = this.pending.get(upload);
    if (pending?.tenantId !== scope.tenantId || pending.actorId !== actor.id) {
      throw errors.notFound(CODES.NOT_FOUND, 'No matching migration upload is in progress.');
    }
    this.pending.delete(upload);
  }

  /** An early check that leaves the same DENIED trace a refusal inside the transaction does. */
  private async requirePermission(
    scope: TenantContext,
    actor: ActorContext,
    permission: PermissionKey,
    denial: { readonly action: string; readonly entityId: string | null },
  ): Promise<void> {
    try {
      await this.deps.guard.check(scope, actor, permission);
      this.assertInstallation(scope, permission);
    } catch (error) {
      await recordMutationDenial(
        this.mutationDeps(),
        scope,
        actor,
        permission,
        { action: denial.action, entityType: ENTITY, entityId: denial.entityId },
        error,
      );
      throw error;
    }
  }

  private mutationDeps() {
    return {
      uow: this.deps.uow,
      guard: this.deps.guard,
      audit: this.deps.audit,
      opsLog: this.deps.opsLog,
      sessions: this.deps.sessions,
      clock: this.deps.clock,
    };
  }
}

/** What a reconfiguration or a new dry-run request clears. */
const CLEAR_DRY_RUN: LegacyNxpkgImportPatch = {
  dryRunReport: null,
  dryRunSha256: null,
  dryRunLegacyRunId: null,
};

function acceptsCommand(
  row: LegacyNxpkgImportRow,
  from: readonly LegacyNxpkgImportStatus[],
): boolean {
  return from.includes(row.status) && row.claimedBy === null;
}

/**
 * The ONLY thing that turns an import row into JSON. It does not carry `filePath`,
 * `decisionsFilePath`, `keyCiphertext`, `keyKeyId`, `manifestSummary` or `decisionsSummary`:
 * paths on the installation's disk, the sealed key and its keyring id are not a browser's
 * business. Whether a key is held is a boolean. Each report is re-validated against its
 * contract schema; one that does not match is shown as absent rather than passed through.
 */
export function legacyMigrationView(
  row: LegacyNxpkgImportRow,
  now: Date,
): LegacyMigrationImportView {
  const verify = legacyMigrationVerifyReportSchema.safeParse(row.verifyReport);
  const dryRun = legacyMigrationDryRunReportSchema.safeParse(row.dryRunReport);
  const apply = legacyMigrationApplyReportSchema.safeParse(row.applyReport);
  const adopt = legacyMigrationAdoptReportSchema.safeParse(row.adoptReport);
  return {
    id: row.id,
    status: row.status,
    errorCode: row.errorCode,
    fileName: row.fileName,
    fileSha256: row.fileSha256,
    fileBytes: String(row.fileBytes),
    packageImportId: row.packageImportId,
    packageSourceFingerprint: row.packageSourceFingerprint,
    packageSchemaVersion: row.packageSchemaVersion,
    converterVersion: row.converterVersion,
    keyPresent: row.keyCiphertext !== null,
    keyKind: row.keyKind,
    decisionsPresent: row.decisionsFilePath !== null,
    panelBindings:
      row.panelBindings === null
        ? null
        : row.panelBindings.map((binding) => ({
            codePanel: binding.codePanel,
            panelId: binding.panelId,
          })),
    verifyReport: verify.success ? verify.data : null,
    dryRunReport: dryRun.success ? dryRun.data : null,
    dryRunSha256: row.dryRunSha256,
    approvedDryRunSha256: row.approvedDryRunSha256,
    applyReport: apply.success ? apply.data : null,
    adoptReport: adopt.success ? adopt.data : null,
    dryRunLegacyRunId: row.dryRunLegacyRunId,
    applyLegacyRunId: row.applyLegacyRunId,
    adoptLegacyRunId: row.adoptLegacyRunId,
    backupRunId: row.backupRunId,
    preImportBackupRunId: row.preImportBackupRunId,
    progress: { ...row.progress },
    working:
      row.claimedBy !== null && row.leaseUntil !== null && row.leaseUntil.getTime() > now.getTime(),
    requestedByAdminId: row.requestedByAdminId,
    approvedByAdminId: row.approvedByAdminId,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

function validId(id: string): string {
  const parsed = uuidV7Schema.safeParse(id);
  // A malformed id is a not-found, never a 22P02 turned into a 500 by the database.
  if (!parsed.success) throw notFound();
  return parsed.data;
}

function adminIdOf(actor: ActorContext): string {
  // The guard decides WHO may act; this only names them. The column is an admin of this
  // tenant (composite foreign key), so a SYSTEM_JOB could not be named here anyway.
  if (actor.id === null || actor.type === 'SYSTEM_JOB' || actor.type === 'CUSTOMER') {
    throw errors.permissionDenied('platform.permission_denied', 'Only an administrator does this.');
  }
  return actor.id;
}

function notFound(): Error {
  return errors.notFound(CODES.NOT_FOUND, 'No such Mirza package import.');
}

function alreadyActive(): Error {
  return errors.conflict(
    CODES.ALREADY_ACTIVE,
    'Another Mirza package import of this installation is not finished. One at a time.',
  );
}

function invalidState(status: LegacyNxpkgImportStatus | null): Error {
  return errors.conflict(
    CODES.INVALID_STATE,
    'This import is not in a state that accepts this command. Nothing changed.',
    status === null ? {} : { status },
  );
}
