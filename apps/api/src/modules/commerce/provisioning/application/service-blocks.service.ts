import {
  COMMERCE_ERROR_CODES,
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
import { updateBlockedCategory } from '../../../platform/providers/application/blocked-category-update.js';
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
  readonly guard: PermissionGuard;
  readonly activity: ScopeActivityReader;
  readonly ambiguousUsername: (serviceId: string, username: string) => Promise<boolean>;
  readonly mayWriteGlobal: (scope: TenantContext) => Promise<boolean>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly idempotency: IdempotencyStore;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly clock: Clock;
  readonly sessions: SessionRepository;
}

type Command = {
  readonly category: string;
  readonly blocked: boolean;
  readonly idempotencyKey: string;
};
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
    if (
      !['ACTIVE', 'EXPIRED', 'SUSPENDED'].includes(service.state) ||
      !isSendableProviderUsername(service.providerUsername)
    )
      return { outcome: 'UNAVAILABLE' };

    if (customerId !== null && !(await this.enabled(scope, service.panelId))) {
      return { outcome: 'UNAVAILABLE' };
    }
    const connection = await this.connect(scope, service.panelId);
    if (
      connection === null ||
      (await this.deps.ambiguousUsername(service.id, service.providerUsername))
    ) {
      return { outcome: 'UNAVAILABLE' };
    }
    const { target, http } = connection;
    if (!(await this.admit(scope))) return { outcome: 'BUSY' };

    const read = () => this.deps.adapter.userBlocks(target, http, service.providerUsername);
    const catalog = await this.discover(connection, command !== undefined);
    if (!catalog.ok) {
      return catalog.status === 404
        ? { outcome: 'UNAVAILABLE' }
        : { outcome: 'REFUSED', status: catalog.status };
    }
    const categories = [...catalog.value]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(({ key, name }) => ({ key, name }));
    if (command === undefined) {
      const answer = await read();
      return answer.ok
        ? { outcome: 'READY', state: answer.value, categories }
        : { outcome: 'REFUSED', status: answer.status };
    }
    if (!categories.some(({ key }) => key === command.category)) return { outcome: 'UNAVAILABLE' };
    const result = await this.deps.lock.run(
      target.baseUrl,
      { kind: 'user', username: service.providerUsername },
      async (holdsLock): Promise<Outcome> => {
        const hash = hashRequest({
          serviceId,
          customerId,
          actorId: actor.id,
          category: command.category,
          blocked: command.blocked,
        });
        const key = 'service-blocks:' + hashRequest({ key: command.idempotencyKey });
        const replay = await this.claim<Outcome>(
          scope,
          actor,
          permission,
          key,
          hash,
          denial,
          {
            action: 'service.rickpanel_blocks.requested',
            entityType: 'Service',
            entityId: service.id,
            before: null,
            after: { category: command.category, blocked: command.blocked },
            result: 'SUCCESS',
          },
          async (tx) => {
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
          },
        );
        if (replay !== null) return replay;
        let prior: State | undefined;
        const updated = await updateBlockedCategory({
          category: command.category,
          blocked: command.blocked,
          read: async () => {
            const result = await read();
            if (result.ok && prior === undefined) prior = result.value;
            return result;
          },
          replace: (replacement) =>
            this.deps.adapter.userBlocks(target, http, service.providerUsername, replacement),
          holdsLock: async () =>
            !(await this.deps.ambiguousUsername(service.id, service.providerUsername)) &&
            (await holdsLock()),
        });
        const outcome: Outcome = 'state' in updated ? { ...updated, categories } : updated;
        await this.deps.uow.run(scope, async (tx) => {
          await this.deps.audit.record(
            scope,
            actor,
            {
              action: 'service.rickpanel_blocks',
              entityType: 'Service',
              entityId: service.id,
              before: prior === undefined ? null : { categories: prior.categories },
              after: {
                operation: outcome.outcome,
                category: command.category,
                blocked: command.blocked,
                ...('state' in outcome ? { categories: outcome.state.categories } : {}),
              },
              result:
                outcome.outcome === 'CHANGED' || outcome.outcome === 'UNCHANGED'
                  ? 'SUCCESS'
                  : 'FAILED',
            },
            tx,
          );
          await this.deps.idempotency.remember(
            scope,
            actor.surface,
            `${key}:result`,
            hash,
            outcome,
            tx,
          );
        });
        return outcome;
      },
    );
    return result ?? { outcome: 'BUSY' };
  }

  async offered(scope: TenantContext, service: ServiceRecord, customer = true): Promise<boolean> {
    if (
      !['ACTIVE', 'EXPIRED', 'SUSPENDED'].includes(service.state) ||
      !isSendableProviderUsername(service.providerUsername) ||
      (customer && !(await this.enabled(scope, service.panelId)))
    )
      return false;
    const connection = await this.connect(scope, service.panelId);
    if (connection === null) return false;
    const cached = this.cached(connection);
    if (cached !== undefined) return cached.ok;
    if (!(await this.admit(scope))) return false;
    return (await this.discover(connection, false)).ok;
  }

  async adminAccess(
    scope: TenantContext,
    actor: ActorContext,
    panelId: string,
    command?: Command & { readonly confirmGlobal: true },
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
    const connection = await this.connect(scope, panelId);
    if (connection === null) return { outcome: 'UNAVAILABLE' };
    if (!(await this.admit(scope))) return { outcome: 'BUSY' };
    const { target, http } = connection;
    const catalog = await this.discover(connection, true);
    if (!catalog.ok) return { outcome: 'REFUSED', status: catalog.status };
    const categories = [...catalog.value]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(({ key, name }) => ({ key, name }));
    const read = () => this.deps.adapter.adminBlocks(target, http);
    if (command === undefined) {
      const current = await read();
      return current.ok
        ? {
            outcome: 'READY',
            state: current.value,
            categories,
            globalWriteAllowed: await this.deps.mayWriteGlobal(scope),
          }
        : { outcome: 'REFUSED', status: current.status };
    }
    if (
      !categories.some(({ key }) => key === command.category) ||
      target.credentials.shape !== 'USERNAME_PASSWORD'
    )
      return { outcome: 'UNAVAILABLE' };
    const result = await this.deps.lock.run(
      target.baseUrl,
      { kind: 'admin', username: target.credentials.username },
      async (holdsLock): Promise<Outcome<AdminState>> => {
        const hash = hashRequest({
          panelId,
          category: command.category,
          blocked: command.blocked,
          actorId: actor.id,
        });
        const key = 'admin-blocks:' + hashRequest({ key: command.idempotencyKey });
        const replay = await this.claim<Outcome<AdminState>>(
          scope,
          actor,
          'panels.credentials.rotate',
          key,
          hash,
          denial,
          {
            action: 'panel.rickpanel_global_blocks.requested',
            entityType: 'Panel',
            entityId: panelId,
            before: null,
            after: { category: command.category, blocked: command.blocked },
            reason: 'Confirmed upstream-wide effect',
            result: 'SUCCESS',
          },
          (tx) => this.samePanel(scope, panelId, target, tx),
        );
        if (replay !== null) return replay;
        let before: AdminState | undefined;
        const updated = await updateBlockedCategory({
          category: command.category,
          blocked: command.blocked,
          read: async () => {
            const current = await read();
            if (current.ok && before === undefined) before = current.value;
            return current;
          },
          replace: (next) => this.deps.adapter.adminBlocks(target, http, next),
          holdsLock: async () => (await this.deps.mayWriteGlobal(scope)) && (await holdsLock()),
        });
        const outcome: Outcome<AdminState> =
          'state' in updated ? { ...updated, categories } : updated;
        await this.deps.uow.run(scope, async (tx) => {
          await this.deps.audit.record(
            scope,
            actor,
            {
              action: 'panel.rickpanel_global_blocks',
              entityType: 'Panel',
              entityId: panelId,
              before: before === undefined ? null : { categories: before.categories },
              after: {
                category: command.category,
                blocked: command.blocked,
                operation: outcome.outcome,
                ...('state' in outcome ? { categories: outcome.state.categories } : {}),
              },
              reason: 'Confirmed upstream-wide effect',
              result:
                outcome.outcome === 'CHANGED' || outcome.outcome === 'UNCHANGED'
                  ? 'SUCCESS'
                  : 'FAILED',
            },
            tx,
          );
          await this.deps.idempotency.remember(
            scope,
            actor.surface,
            `${key}:result`,
            hash,
            outcome,
            tx,
          );
        });
        return outcome;
      },
    );
    return result ?? { outcome: 'BUSY' };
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
      await this.deps.credentials.read(scope, view.panel.id),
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
      http: panelClient(this.deps.http, view.panel),
    };
  }

  private cached(connection: { readonly key: string }) {
    const cached = this.discovered.get(connection.key);
    return cached !== undefined && cached.expiry > this.deps.clock.now().getTime()
      ? cached.value
      : undefined;
  }

  private async discover(
    connection: NonNullable<Awaited<ReturnType<ServiceBlocksService['connect']>>>,
    fresh: boolean,
  ) {
    const cached = fresh ? undefined : this.cached(connection);
    if (cached !== undefined) return cached;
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

  private async admit(scope: TenantContext): Promise<boolean> {
    const budget = await this.deps.uow.run(scope, (tx) =>
      this.deps.panels.takeProbeBudget(scope, this.deps.budget, this.deps.clock.now(), tx, 0),
    );
    return budget.permitted;
  }

  private async claim<T>(
    scope: TenantContext,
    actor: ActorContext,
    permission: PermissionKey,
    key: string,
    hash: string,
    denial: MutationDenial,
    intent: AuditEntry,
    enabled: (tx: TransactionScope) => Promise<boolean>,
  ): Promise<T | { readonly outcome: 'UNAVAILABLE' | 'UNCONFIRMED' | 'BUSY' } | null> {
    return runAuthorizedMutation(this.deps, scope, actor, permission, denial, async (tx) => {
      if (!(await this.deps.activity.scopeIsActive(scope, tx)) || !(await enabled(tx))) {
        return { outcome: 'UNAVAILABLE' };
      }
      const previous = await this.deps.idempotency.find(scope, actor.surface, key, hash, tx);
      if (previous !== null) {
        const published = await this.deps.idempotency.find<T>(
          scope,
          actor.surface,
          `${key}:result`,
          hash,
          tx,
        );
        return published?.result ?? { outcome: 'UNCONFIRMED' };
      }
      const marked = await this.deps.idempotency.remember(
        scope,
        actor.surface,
        key,
        hash,
        { outcome: 'UNCONFIRMED' },
        tx,
      );
      if (!marked) return { outcome: 'BUSY' };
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
