import {
  PANEL_ERROR_CODES,
  PLATFORM_ERROR_CODES,
  errors,
  type ActorContext,
  type IdempotencyStore,
  type PanelDeletionBlocker,
  type PanelDeletionCommand,
  type PanelDeletionReport,
  type PermissionKey,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../access/application/authorized-mutation.js';
import { rememberOnce } from '../../idempotency/application/remember-once.js';
import { hashRequest } from '../../idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../system/application/record-ping.service.js';
import type { PanelCredentialStore } from './ports.js';

export interface PanelDeletionFacts {
  readonly name: string;
  readonly status: string;
  readonly deletedAt: Date | null;
  readonly deletedBy: string | null;
  readonly hasCredentials: boolean;
  readonly liveServices: number;
  readonly openOrders: number;
  readonly products: number;
  readonly services: number;
  readonly orders: number;
}

export interface PanelDeletionRepository {
  /** The panel and everything that leans on it; `lock` holds the row for the decision. */
  facts(
    scope: TenantContext,
    panelId: string,
    now: Date,
    lock: boolean,
    tx: TransactionScope,
  ): Promise<PanelDeletionFacts | null>;
  mark(
    scope: TenantContext,
    panelId: string,
    deleted: { readonly at: Date; readonly by: string } | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<void>;
}

const PERMISSION = {
  DELETE: 'panels.edit',
  RECOVER: 'panels.edit',
  ERASE_CREDENTIALS: 'panels.credentials.rotate',
} as const satisfies Record<PanelDeletionCommand['action'], PermissionKey>;
const AUDIT = {
  DELETE: 'panel.delete',
  RECOVER: 'panel.recover',
  ERASE_CREDENTIALS: 'panel.credentials.erase',
} as const;

function blockersOf(facts: PanelDeletionFacts): { kind: PanelDeletionBlocker; count: number }[] {
  return (
    [
      ['NOT_ARCHIVED', facts.status === 'ARCHIVED' ? 0 : 1],
      ['LIVE_SERVICES', facts.liveServices],
      ['OPEN_ORDERS', facts.openOrders],
      ['PRODUCTS', facts.products],
    ] as const
  ).flatMap(([kind, count]) => (count === 0 ? [] : [{ kind, count }]));
}

/**
 * Deleting a panel is hiding it. Every service sold on it, the orders and the money keep their
 * row and its name; nothing is asked of the provider. It is refused while anything live still
 * needs the panel, and until its connection keys are erased, recovering it loses nothing.
 */
export class PanelDeletionService {
  constructor(
    private readonly deps: AuthorizedMutationDeps & {
      readonly repository: PanelDeletionRepository;
      readonly credentials: Pick<PanelCredentialStore, 'write'>;
      readonly scopeActivity: ScopeActivityReader;
      readonly idempotency: IdempotencyStore;
    },
  ) {}

  async report(
    scope: TenantContext,
    actor: ActorContext,
    panelId: string,
  ): Promise<PanelDeletionReport> {
    await this.deps.guard.check(scope, actor, 'panels.view');
    return this.deps.uow.run(scope, async (tx) =>
      this.view(await this.read(scope, panelId, false, tx)),
    );
  }

  async execute(
    scope: TenantContext,
    actor: ActorContext,
    panelId: string,
    command: PanelDeletionCommand,
  ): Promise<PanelDeletionReport> {
    const { idempotencyKey, ...rest } = command;
    const requestHash = hashRequest({ panelId, ...rest });
    const action = AUDIT[command.action];
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      PERMISSION[command.action],
      { action, entityType: 'Panel', entityId: panelId },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.notFound(
            PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
            'This scope is not accepting work.',
          );
        }
        const before = await this.read(scope, panelId, true, tx);
        const replay = await this.deps.idempotency.find(
          scope,
          actor.surface,
          idempotencyKey,
          requestHash,
          tx,
        );
        if (replay !== null) return this.view(before);
        await this.apply(scope, actor, panelId, command, before, tx);
        await this.deps.audit.record(
          scope,
          actor,
          {
            action,
            entityType: 'Panel',
            entityId: panelId,
            before: { name: before.name, deletedAt: before.deletedAt?.toISOString() ?? null },
            after: { kept: { services: before.services, orders: before.orders } },
            result: 'SUCCESS',
          },
          tx,
        );
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          idempotencyKey,
          requestHash,
          { panelId },
          tx,
        );
        return this.view(await this.read(scope, panelId, false, tx));
      },
    );
  }

  private async apply(
    scope: TenantContext,
    actor: ActorContext,
    panelId: string,
    command: PanelDeletionCommand,
    before: PanelDeletionFacts,
    tx: TransactionScope,
  ): Promise<void> {
    const now = this.deps.clock.now();
    if (command.action !== 'RECOVER' && command.confirmName !== before.name) {
      throw errors.validation(PANEL_ERROR_CODES.PANEL_NAME_MISMATCH, 'Not this panel’s name.');
    }
    if (command.action === 'DELETE') {
      if (before.deletedAt !== null) throw deleted('This panel is already deleted.');
      const blockers = blockersOf(before);
      if (blockers.length > 0) {
        throw errors.conflict(PANEL_ERROR_CODES.PANEL_IN_USE, 'This panel is still in use.', {
          blockers,
        });
      }
      if (actor.id === null) {
        throw errors.permissionDenied(PANEL_ERROR_CODES.PANEL_REQUEST_INVALID, 'Not a person.');
      }
      await this.deps.repository.mark(scope, panelId, { at: now, by: actor.id }, now, tx);
      return;
    }
    if (before.deletedAt === null) {
      throw errors.conflict(PANEL_ERROR_CODES.PANEL_REQUEST_INVALID, 'This panel is not deleted.');
    }
    if (command.action === 'RECOVER') {
      await this.deps.repository.mark(scope, panelId, null, now, tx);
      return;
    }
    const nothing = { username: null, password: null, apiToken: null };
    await this.deps.credentials.write(scope, panelId, nothing, now, tx);
  }

  private async read(scope: TenantContext, panelId: string, lock: boolean, tx: TransactionScope) {
    const facts = await this.deps.repository.facts(scope, panelId, this.deps.clock.now(), lock, tx);
    if (facts === null) {
      throw errors.notFound(PANEL_ERROR_CODES.PANEL_NOT_FOUND, 'No such panel.');
    }
    return facts;
  }

  private view(facts: PanelDeletionFacts): PanelDeletionReport {
    return {
      deletedAt: facts.deletedAt?.toISOString() ?? null,
      deletedBy: facts.deletedBy,
      blockers: facts.deletedAt === null ? blockersOf(facts) : [],
      kept: { services: facts.services, orders: facts.orders },
      hasCredentials: facts.hasCredentials,
    };
  }
}

const deleted = (message: string) =>
  errors.preconditionFailed(PANEL_ERROR_CODES.PANEL_DELETED, message);
