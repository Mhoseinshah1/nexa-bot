import {
  COMMERCE_ERROR_CODES,
  RICKPANEL_RESTRICTION_LOCK_LOST_CODE,
  errors,
  isSendableProviderUsername,
  type ActorContext,
  type AuditEntry,
  type AuditWriter,
  type Clock,
  type IdempotencyStore,
  type OperationalEventRecorder,
  type PermissionKey,
  type ProviderTarget,
  type TenantContext,
  type ServiceBlockChange,
  type UnitOfWork,
  type UserId,
} from '@nexa/contracts';
import type { SafeHttpClient } from '../../../../infrastructure/net/safe-http.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { PanelSettingsResolver } from '../../../control/settings/application/panel-settings-resolver.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
  type MutationDenial,
} from '../../../platform/access/application/authorized-mutation.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import { panelClient } from '../../../platform/panels/application/panel-http.js';
import type {
  PanelCredentialStore,
  PanelRepository,
  ProbeBudget,
} from '../../../platform/panels/application/ports.js';
import {
  panelAuthenticationScope,
  toProviderCredentials,
} from '../../../platform/panels/application/probe-core.js';
import {
  blockedCategoryRef,
  updateBlockedCategories,
  type CategoryUpdateResult,
} from '../../../platform/providers/application/blocked-category-update.js';
import type { PgBlockedCategoryLock } from '../../../platform/providers/infrastructure/pg-blocked-category-lock.js';
import type { RickpanelAdapter } from '../../../platform/providers/infrastructure/rickpanel.adapter.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { ServiceRecord, ServiceRepository } from './ports.js';
import type { ProvisioningService } from './provisioning.service.js';
import { serviceIdOrNotFound } from './service-id.js';

export const CUSTOMER_BLOCKS_SETTING = 'panel.rickpanel.customer_blocks';

interface ServiceBlocksDeps {
  readonly services: Pick<ProvisioningService, 'getForCustomer'>;
  readonly serviceRecords: Pick<ServiceRepository, 'findById' | 'findForCustomer'>;
  readonly panels: Pick<PanelRepository, 'find' | 'takeProbeBudget'>;
  readonly credentials: Pick<PanelCredentialStore, 'read'>;
  readonly settings: Pick<PanelSettingsResolver, 'resolve'>;
  readonly adapter: Pick<RickpanelAdapter, 'blockCategories' | 'userBlocks' | 'adminBlocks'>;
  readonly lock: Pick<PgBlockedCategoryLock, 'run'>;
  readonly http: Pick<SafeHttpClient, 'forBase'>;
  readonly budget: ProbeBudget;
  readonly budgetReserve: number;
  readonly guard: PermissionGuard;
  readonly activity: ScopeActivityReader;
  readonly ambiguousUsername: (serviceId: string, username: string) => Promise<boolean>;
  readonly mayWriteGlobal: (scope: TenantContext) => Promise<boolean>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly logger: { warn(fields: Record<string, unknown>, message: string): void };
  readonly idempotency: IdempotencyStore;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly clock: Clock;
  readonly sessions: SessionRepository;
}

type CategorySelector = { readonly category: string } | { readonly categoryRef: string };
type Change = { readonly blocked: boolean; readonly idempotencyKey: string };
type Batch = { readonly changes: readonly ServiceBlockChange[] };
type Command = (CategorySelector & Change) | (Batch & Pick<Change, 'idempotencyKey'>);
type AdminCommand = (ServiceBlockChange | Batch) &
  Pick<Change, 'idempotencyKey'> & { readonly confirmGlobal: true };

function orderedChanges(changes: readonly ServiceBlockChange[]): readonly ServiceBlockChange[] {
  return [...changes].sort((left, right) =>
    left.category < right.category ? -1 : left.category > right.category ? 1 : 0,
  );
}

function requestedChanges(changes: readonly ServiceBlockChange[]) {
  const [first] = changes;
  return changes.length === 1 && first !== undefined ? first : { changes };
}
type MutationRequest = { readonly key: string; readonly hash: string };
type Selection = MutationRequest & { readonly category: string };
type State = Extract<Awaited<ReturnType<RickpanelAdapter['userBlocks']>>, { ok: true }>['value'];
type Category = { readonly key: string; readonly name: string };
type AdminState = Extract<
  Awaited<ReturnType<RickpanelAdapter['adminBlocks']>>,
  { ok: true }
>['value'];
type Catalog = Awaited<ReturnType<RickpanelAdapter['blockCategories']>>;
type Outcome<T = State> =
  | {
      readonly outcome: 'READY' | 'CHANGED' | 'UNCHANGED' | 'LOCKED' | 'RATE_LIMITED';
      readonly categories: readonly Category[];
      readonly state: T;
      readonly globalWriteAllowed?: boolean;
    }
  | { readonly outcome: 'UNAVAILABLE' | 'BUSY' | 'UNCONFIRMED' }
  | { readonly outcome: 'REFUSED'; readonly status: number | null };

export class ServiceBlocksService {
  private readonly discovered = new Map<string, { value: Catalog; expiry: number }>();
  private readonly discovering = new Map<string, Promise<Catalog | null>>();
  constructor(private readonly deps: ServiceBlocksDeps) {}

  async access(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId | null,
    serviceId: string,
    command?: Command,
  ): Promise<Outcome> {
    const permission =
      customerId !== null
        ? 'maintenance.run'
        : command === undefined
          ? 'services.view'
          : 'services.edit';
    const denial = {
      action: 'service.rickpanel_blocks',
      entityType: 'Service',
      entityId: serviceId,
    };
    await this.checkPermission(
      scope,
      actor,
      permission,
      command === undefined ? undefined : denial,
    );
    const service =
      customerId === null
        ? await this.deps.serviceRecords.findById(scope, serviceIdOrNotFound(serviceId))
        : await this.deps.services.getForCustomer(scope, customerId, serviceId);
    if (service === null)
      throw errors.notFound(COMMERCE_ERROR_CODES.SERVICE_NOT_FOUND, 'Unknown service.');
    const connection = await this.eligibleConnection(scope, service, customerId !== null);
    if (connection === null) return { outcome: 'UNAVAILABLE' };
    const { target, http } = connection;
    const read = () => this.deps.adapter.userBlocks(target, http, service.providerUsername);
    if (command === undefined) {
      const catalog = await this.actionCategories(scope, connection);
      if (!('categories' in catalog)) return catalog;
      const answer = await read();
      return answer.ok
        ? { outcome: 'READY', state: answer.value, categories: catalog.categories }
        : { outcome: 'REFUSED', status: answer.status };
    }
    const key = 'service-blocks:' + hashRequest({ key: command.idempotencyKey });
    const identity = { serviceId, customerId, actorId: actor.id };
    const batch = 'changes' in command ? orderedChanges(command.changes) : undefined;
    const hashFor = (category: string) =>
      hashRequest({
        ...identity,
        category,
        blocked: 'blocked' in command ? command.blocked : undefined,
      });
    const reference =
      'categoryRef' in command
        ? {
            key: `${key}:selector`,
            hash: hashRequest({
              ...identity,
              blocked: command.blocked,
              categoryRef: command.categoryRef,
            }),
          }
        : undefined;
    const previousCategory =
      'category' in command
        ? command.category
        : reference === undefined
          ? undefined
          : (
              await this.deps.idempotency.find<{ category: string }>(
                scope,
                actor.surface,
                reference.key,
                reference.hash,
              )
            )?.result.category;
    const previousHash =
      batch !== undefined
        ? hashRequest({ ...identity, changes: batch })
        : previousCategory === undefined
          ? undefined
          : hashFor(previousCategory);
    const enabled = async (tx: TransactionScope) => {
      const current =
        customerId === null
          ? await this.deps.serviceRecords.findById(scope, service.id, tx)
          : await this.deps.serviceRecords.findForCustomer(scope, customerId, service.id, tx);
      return (
        current !== null &&
        current.panelId === service.panelId &&
        current.providerUsername === service.providerUsername &&
        ['ACTIVE', 'EXPIRED', 'SUSPENDED'].includes(current.state) &&
        (customerId === null || (await this.enabled(scope, service.panelId, tx))) &&
        (await this.samePanel(scope, service.panelId, target, tx))
      );
    };
    if (previousHash !== undefined) {
      const replay = await this.replayBeforeDiscovery<Outcome>(
        scope,
        actor,
        permission,
        denial,
        { key, hash: previousHash },
        enabled,
      );
      if (replay !== null) return replay;
    }
    const result = await this.deps.lock.run(
      target.baseUrl,
      { kind: 'user', username: service.providerUsername },
      async (holdsLock): Promise<Outcome> => {
        const catalog = await this.actionCategories(scope, connection, true);
        if (!('categories' in catalog)) return catalog;
        const { categories } = catalog;
        let changes = batch;
        let selection: Selection | undefined;
        let hash = previousHash;
        if (changes === undefined && 'blocked' in command) {
          const matching = categories.filter(({ key }) =>
            'category' in command
              ? key === command.category
              : blockedCategoryRef(key) === command.categoryRef,
          );
          const selected = matching.length === 1 ? matching[0] : undefined;
          if (selected === undefined) return { outcome: 'UNAVAILABLE' };
          const category = selected.key;
          changes = [{ category, blocked: command.blocked }];
          hash = hashFor(category);
          selection = reference === undefined ? undefined : { ...reference, category };
        }
        if (
          changes === undefined ||
          hash === undefined ||
          !this.validChanges(changes, categories)
        ) {
          return { outcome: 'UNAVAILABLE' };
        }
        const replay = await this.claim<Outcome>(
          scope,
          actor,
          permission,
          { key, hash },
          catalog.admitOnClaim,
          denial,
          {
            action: 'service.rickpanel_blocks.requested',
            entityType: 'Service',
            entityId: service.id,
            before: null,
            after: requestedChanges(changes),
            result: 'SUCCESS',
          },
          enabled,
          selection,
        );
        if (replay !== null) return replay;
        let prior: State | undefined;
        const updated = await updateBlockedCategories({
          changes,
          read: async () => {
            const result = await read();
            if (result.ok && prior === undefined) prior = result.value;
            return result;
          },
          replace: (replacement) =>
            this.deps.adapter.userBlocks(target, http, service.providerUsername, replacement),
          holdsLock,
          mayReplace: async () =>
            !(await this.deps.ambiguousUsername(service.id, service.providerUsername)),
        });
        return this.completeMutation(
          scope,
          actor,
          denial,
          { key, hash, changes },
          prior,
          updated,
          categories,
        );
      },
    );
    return result ?? { outcome: 'BUSY' };
  }

  async offered(scope: TenantContext, service: ServiceRecord, customer = true): Promise<boolean> {
    const connection = await this.eligibleConnection(scope, service, customer);
    if (connection === null) return false;
    return (await this.discover(connection, () => this.admit(scope)))?.ok === true;
  }

  async adminAccess(
    scope: TenantContext,
    actor: ActorContext,
    panelId: string,
    command?: AdminCommand,
  ): Promise<Outcome<AdminState>> {
    const denial = {
      action: 'panel.rickpanel_global_blocks',
      entityType: 'Panel',
      entityId: panelId,
    };
    await this.checkPermission(
      scope,
      actor,
      'panels.view',
      command === undefined ? undefined : denial,
    );
    if (command !== undefined) {
      await this.checkPermission(scope, actor, 'panels.credentials.rotate', denial);
      if (!(await this.deps.mayWriteGlobal(scope))) {
        await this.deps.audit.record(scope, actor, {
          ...denial,
          before: null,
          after: { reason: 'UPSTREAM_ACCOUNT_EXCLUSIVITY_REQUIRED' },
          result: 'DENIED',
        });
        return { outcome: 'REFUSED', status: 403 };
      }
    }
    if (!this.hasBudgetHeadroom()) return { outcome: 'UNAVAILABLE' };
    const connection = await this.connect(scope, panelId);
    if (connection === null) return { outcome: 'UNAVAILABLE' };
    const { target, http } = connection;
    const read = () => this.deps.adapter.adminBlocks(target, http);
    if (command === undefined) {
      const catalog = await this.actionCategories(scope, connection);
      if (!('categories' in catalog)) return catalog;
      const current = await read();
      return current.ok
        ? {
            outcome: 'READY',
            state: current.value,
            categories: catalog.categories,
            globalWriteAllowed: await this.deps.mayWriteGlobal(scope),
          }
        : { outcome: 'REFUSED', status: current.status };
    }
    if (target.credentials.shape !== 'USERNAME_PASSWORD') return { outcome: 'UNAVAILABLE' };
    const key = 'admin-blocks:' + hashRequest({ key: command.idempotencyKey });
    const changes =
      'changes' in command
        ? orderedChanges(command.changes)
        : [{ category: command.category, blocked: command.blocked }];
    const hash = hashRequest({
      panelId,
      actorId: actor.id,
      ...('changes' in command ? { changes } : requestedChanges(changes)),
    });
    const enabled = (tx: TransactionScope) => this.samePanel(scope, panelId, target, tx);
    const prior = await this.replayBeforeDiscovery<Outcome<AdminState>>(
      scope,
      actor,
      'panels.credentials.rotate',
      denial,
      { key, hash },
      enabled,
    );
    if (prior !== null) return prior;
    const result = await this.deps.lock.run(
      target.baseUrl,
      { kind: 'admin', username: target.credentials.username },
      async (holdsLock): Promise<Outcome<AdminState>> => {
        const catalog = await this.actionCategories(scope, connection, true);
        if (!('categories' in catalog)) return catalog;
        const { categories } = catalog;
        if (!this.validChanges(changes, categories)) {
          return { outcome: 'UNAVAILABLE' };
        }
        const replay = await this.claim<Outcome<AdminState>>(
          scope,
          actor,
          'panels.credentials.rotate',
          { key, hash },
          catalog.admitOnClaim,
          denial,
          {
            action: 'panel.rickpanel_global_blocks.requested',
            entityType: 'Panel',
            entityId: panelId,
            before: null,
            after: requestedChanges(changes),
            reason: 'Confirmed upstream-wide effect',
            result: 'SUCCESS',
          },
          enabled,
        );
        if (replay !== null) return replay;
        let before: AdminState | undefined;
        const updated = await updateBlockedCategories({
          changes,
          read: async () => {
            const current = await read();
            if (current.ok && before === undefined) before = current.value;
            return current;
          },
          replace: (next) => this.deps.adapter.adminBlocks(target, http, next),
          holdsLock,
          mayReplace: () => this.deps.mayWriteGlobal(scope),
        });
        return this.completeMutation(
          scope,
          actor,
          denial,
          { key, hash, changes },
          before,
          updated,
          categories,
          true,
        );
      },
    );
    return result ?? { outcome: 'BUSY' };
  }

  private async eligibleConnection(
    scope: TenantContext,
    service: ServiceRecord,
    customer: boolean,
  ) {
    if (
      !this.hasBudgetHeadroom() ||
      !['ACTIVE', 'EXPIRED', 'SUSPENDED'].includes(service.state) ||
      !isSendableProviderUsername(service.providerUsername) ||
      (customer && !(await this.enabled(scope, service.panelId)))
    ) {
      return null;
    }
    const connection = await this.connect(scope, service.panelId);
    if (
      connection === null ||
      (await this.deps.ambiguousUsername(service.id, service.providerUsername))
    ) {
      return null;
    }
    return connection;
  }

  private validChanges(
    changes: readonly ServiceBlockChange[],
    categories: readonly Category[],
  ): boolean {
    if (changes.length === 0) return false;
    const keys = new Set(categories.map(({ key }) => key));
    const selected = new Set(changes.map(({ category }) => category));
    return selected.size === changes.length && changes.every(({ category }) => keys.has(category));
  }

  private async completeMutation<T extends { readonly categories: readonly string[] }>(
    scope: TenantContext,
    actor: ActorContext,
    entity: MutationDenial,
    request: MutationRequest & Batch,
    prior: T | undefined,
    updated: CategoryUpdateResult<T>,
    categories: readonly Category[],
    globalWriteAllowed?: true,
  ): Promise<Outcome<T>> {
    const outcome: Outcome<T> =
      updated.outcome === 'LOCK_LOST'
        ? { outcome: 'UNCONFIRMED' }
        : 'state' in updated
          ? { ...updated, categories, ...(globalWriteAllowed ? { globalWriteAllowed } : {}) }
          : updated;
    try {
      await this.deps.uow.run(scope, async (tx) => {
        await this.deps.audit.record(
          scope,
          actor,
          {
            ...entity,
            before: prior === undefined ? null : { categories: prior.categories },
            after: {
              operation: outcome.outcome,
              ...requestedChanges(request.changes),
              ...('state' in outcome ? { categories: outcome.state.categories } : {}),
              ...(updated.outcome === 'LOCK_LOST' && updated.observed !== undefined
                ? { observedCategories: updated.observed.categories }
                : {}),
            },
            ...(globalWriteAllowed ? { reason: 'Confirmed upstream-wide effect' } : {}),
            result:
              outcome.outcome === 'CHANGED' || outcome.outcome === 'UNCHANGED'
                ? 'SUCCESS'
                : 'FAILED',
          },
          tx,
        );
        if (updated.outcome === 'LOCK_LOST') {
          await this.deps.opsLog.record(
            scope,
            {
              code: RICKPANEL_RESTRICTION_LOCK_LOST_CODE,
              severity: 'WARN',
              message:
                'RickPanel restriction change could not be confirmed after losing its database lock.',
              context: { entityType: entity.entityType, entityId: entity.entityId },
              dedupeKey: `${RICKPANEL_RESTRICTION_LOCK_LOST_CODE}:${entity.entityType}:${entity.entityId}`,
            },
            tx,
          );
        }
        await this.deps.idempotency.remember(
          scope,
          actor.surface,
          `${request.key}:result`,
          request.hash,
          outcome,
          tx,
        );
      });
    } catch (error) {
      if (updated.outcome !== 'LOCK_LOST') throw error;
      // The claim already carries UNCONFIRMED if the database cannot store a final result.
      this.deps.logger.warn(
        { ...entity, err: error },
        'RickPanel restriction lock lost and result could not be stored',
      );
    }
    return outcome;
  }

  private async connect(scope: TenantContext, panelId: string) {
    const view = await this.deps.panels.find(scope, panelId);
    if (
      view === null ||
      view.panel.providerType !== 'rickpanel' ||
      view.panel.status !== 'ACTIVE' ||
      view.panel.archivedAt !== null
    )
      return null;
    const credentials = toProviderCredentials(
      await this.deps.credentials.read(scope, view.panel.id, view.panel.baseUrl),
      'USERNAME_PASSWORD',
    );
    if (credentials === null) return null;
    const auth = panelAuthenticationScope(scope, view);
    return {
      key: JSON.stringify([
        scope.tenantId,
        view.panel.id,
        view.panel.baseUrl,
        auth.authenticationScope?.credentialRevision,
      ]),
      target: {
        baseUrl: view.panel.baseUrl,
        credentials,
        activation: view.panel.activation,
        ...auth,
      },
      http: panelClient(this.deps.http, view.panel, scope.tenantId),
    };
  }

  private cached(connection: { readonly key: string }) {
    const cached = this.discovered.get(connection.key);
    return cached !== undefined && cached.expiry > this.deps.clock.now().getTime()
      ? cached.value
      : undefined;
  }

  private async actionCategories(
    scope: TenantContext,
    connection: NonNullable<Awaited<ReturnType<ServiceBlocksService['connect']>>>,
    mutation = false,
  ): Promise<
    | { categories: readonly Category[]; admitOnClaim: boolean }
    | { outcome: 'BUSY' | 'UNAVAILABLE' }
    | { outcome: 'REFUSED'; status: number | null }
  > {
    // Warm mutations can check their durable replay before charging the bucket.
    // A cache miss needs admission before discovery makes a provider request.
    const cached = mutation ? this.cached(connection) : undefined;
    if (cached === undefined && !(await this.admit(scope))) return { outcome: 'BUSY' };
    const catalog = cached ?? (await this.discover(connection));
    if (catalog === null) return { outcome: 'BUSY' };
    if (!catalog.ok) {
      return catalog.status === 404
        ? { outcome: 'UNAVAILABLE' }
        : { outcome: 'REFUSED', status: catalog.status };
    }
    return {
      admitOnClaim: cached !== undefined,
      categories: [...catalog.value]
        .sort((a, b) => a.sort_order - b.sort_order)
        .map(({ key, name }) => ({ key, name })),
    };
  }

  private async discover(
    connection: NonNullable<Awaited<ReturnType<ServiceBlocksService['connect']>>>,
    admitForDiscovery?: () => Promise<boolean>,
  ): Promise<Catalog | null> {
    const cached = this.cached(connection);
    if (cached !== undefined) return cached;
    const pending = this.discovering.get(connection.key);
    if (pending !== undefined) return pending;
    if (this.discovering.size >= 256) return null;
    const loaded = this.loadCategories(connection, admitForDiscovery);
    this.discovering.set(connection.key, loaded);
    try {
      return await loaded;
    } finally {
      this.discovering.delete(connection.key);
    }
  }

  private async loadCategories(
    connection: NonNullable<Awaited<ReturnType<ServiceBlocksService['connect']>>>,
    admitForDiscovery?: () => Promise<boolean>,
  ): Promise<Catalog | null> {
    if (admitForDiscovery !== undefined && !(await admitForDiscovery())) return null;
    const value = await this.deps.adapter.blockCategories(connection.target, connection.http);
    if (!value.ok) this.discovered.delete(connection.key);
    if (value.ok || value.status === 404) {
      if (this.discovered.size >= 256) {
        const oldest = this.discovered.keys().next().value;
        if (oldest !== undefined) this.discovered.delete(oldest);
      }
      this.discovered.set(connection.key, {
        value,
        expiry: this.deps.clock.now().getTime() + 60_000,
      });
    }
    return value;
  }

  private async samePanel(
    scope: TenantContext,
    panelId: string,
    target: ProviderTarget,
    tx: TransactionScope,
  ): Promise<boolean> {
    const current = await this.deps.panels.find(scope, panelId, tx);
    return (
      current !== null &&
      current.panel.providerType === 'rickpanel' &&
      current.panel.status === 'ACTIVE' &&
      current.panel.archivedAt === null &&
      current.panel.baseUrl === target.baseUrl &&
      panelAuthenticationScope(scope, current).authenticationScope?.credentialRevision ===
        target.authenticationScope?.credentialRevision
    );
  }

  private hasBudgetHeadroom(): boolean {
    return this.deps.budget.capacity > this.deps.budgetReserve;
  }

  private async admit(scope: TenantContext, tx?: TransactionScope): Promise<boolean> {
    const take = (transaction: TransactionScope) =>
      this.deps.panels.takeProbeBudget(
        scope,
        this.deps.budget,
        this.deps.clock.now(),
        transaction,
        this.deps.budgetReserve,
      );
    const budget = tx === undefined ? await this.deps.uow.run(scope, take) : await take(tx);
    return budget.permitted;
  }

  private async replayBeforeDiscovery<T>(
    scope: TenantContext,
    actor: ActorContext,
    permission: PermissionKey,
    denial: MutationDenial,
    request: MutationRequest,
    enabled: (tx: TransactionScope) => Promise<boolean>,
  ): Promise<T | { readonly outcome: 'UNAVAILABLE' | 'UNCONFIRMED' } | null> {
    const previous = await this.deps.idempotency.find(
      scope,
      actor.surface,
      request.key,
      request.hash,
    );
    if (previous === null) return null;
    return runAuthorizedMutation(this.deps, scope, actor, permission, denial, async (tx) => {
      if (!(await this.deps.activity.scopeIsActive(scope, tx)) || !(await enabled(tx))) {
        return { outcome: 'UNAVAILABLE' };
      }
      return this.publishedResult<T>(scope, actor, request, tx);
    });
  }

  private async publishedResult<T>(
    scope: TenantContext,
    actor: ActorContext,
    { key, hash }: MutationRequest,
    tx: TransactionScope,
  ): Promise<T | { readonly outcome: 'UNCONFIRMED' }> {
    const published = await this.deps.idempotency.find<T>(
      scope,
      actor.surface,
      `${key}:result`,
      hash,
      tx,
    );
    return published?.result ?? { outcome: 'UNCONFIRMED' };
  }

  private async claim<T>(
    scope: TenantContext,
    actor: ActorContext,
    permission: PermissionKey,
    request: MutationRequest,
    admitOnClaim: boolean,
    denial: MutationDenial,
    intent: AuditEntry,
    enabled: (tx: TransactionScope) => Promise<boolean>,
    selection?: Selection,
  ): Promise<T | { readonly outcome: 'UNAVAILABLE' | 'UNCONFIRMED' | 'BUSY' } | null> {
    return runAuthorizedMutation(this.deps, scope, actor, permission, denial, async (tx) => {
      if (!(await this.deps.activity.scopeIsActive(scope, tx)) || !(await enabled(tx))) {
        return { outcome: 'UNAVAILABLE' };
      }
      const { key, hash } = request;
      const previous = await this.deps.idempotency.find(scope, actor.surface, key, hash, tx);
      if (previous !== null) {
        return this.publishedResult<T>(scope, actor, request, tx);
      }
      if (admitOnClaim && !(await this.admit(scope, tx))) return { outcome: 'BUSY' };
      const marked = await this.deps.idempotency.remember(
        scope,
        actor.surface,
        key,
        hash,
        { outcome: 'UNCONFIRMED' },
        tx,
      );
      if (!marked) return { outcome: 'BUSY' };
      if (selection !== undefined) {
        // The original canonical hash is kept for older versions. The reference
        // lets Telegram replays find that hash without fetching a provider catalogue.
        await this.deps.idempotency.remember(
          scope,
          actor.surface,
          selection.key,
          selection.hash,
          { category: selection.category },
          tx,
        );
      }
      await this.deps.audit.record(scope, actor, intent, tx);
      return null;
    });
  }

  private async checkPermission(
    scope: TenantContext,
    actor: ActorContext,
    permission: PermissionKey,
    denial?: MutationDenial,
  ): Promise<void> {
    try {
      await this.deps.guard.check(scope, actor, permission);
    } catch (error) {
      if (denial !== undefined) {
        await recordMutationDenial(this.deps, scope, actor, permission, denial, error);
      }
      throw error;
    }
  }

  private async enabled(scope: TenantContext, panelId: string, tx?: TransactionScope) {
    return (
      (await this.deps.settings.resolve(scope, panelId, CUSTOMER_BLOCKS_SETTING, tx)).value === true
    );
  }
}
