import {
  COMMERCE_ERROR_CODES,
  digitalCatalogCommandSchema,
  digitalCatalogQuerySchema,
  digitalCatalogResourceSchema,
  errors,
  type ActorContext,
  type DigitalCatalogEntity,
  type IdGenerator,
  type IdempotencyStore,
  type TenantContext,
} from '@nexa/contracts';
import {
  recordMutationDenial,
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { DigitalCatalogRepository } from './ports.js';

interface DigitalCatalogDeps extends AuthorizedMutationDeps {
  readonly repository: DigitalCatalogRepository;
  readonly scopeActivity: ScopeActivityReader;
  readonly ids: IdGenerator;
  readonly outbox: OutboxWriter;
  readonly idempotency: IdempotencyStore;
}

function auditView(row: DigitalCatalogEntity | null): Record<string, unknown> | null {
  if (row === null) return null;
  if ('fields' in row) return { id: row.id, version: row.version, fieldCount: row.fields.length };
  if ('revision' in row)
    return {
      id: row.id,
      revision: row.revision,
      status: row.status,
      productId: row.productId,
      form: row.form,
      price: row.price,
    };
  if ('categoryId' in row)
    return {
      id: row.id,
      categoryId: row.categoryId,
      sortOrder: row.sortOrder,
      mediaCount: row.mediaFileIds.length,
    };
  return { id: row.id, parentId: row.parentId, depth: row.depth, sortOrder: row.sortOrder };
}

const VIEW = 'digital.catalog.view';
const EDIT = 'digital.catalog.edit';
const ENTITY = 'DigitalCatalog';

export class DigitalCatalogService {
  constructor(private readonly deps: DigitalCatalogDeps) {}

  async page(scope: TenantContext, actor: ActorContext, resource: unknown, query: unknown) {
    await this.deps.guard.check(scope, actor, VIEW);
    const page = await this.deps.repository.page(
      scope,
      digitalCatalogResourceSchema.parse(resource),
      digitalCatalogQuerySchema.parse(query).after,
    );
    if (resource !== 'variants' || (await this.deps.guard.has(scope, actor, EDIT))) {
      return page;
    }
    return {
      ...page,
      items: page.items.map((row) => ('cost' in row ? { ...row, cost: null } : row)),
    };
  }

  async mutate(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<DigitalCatalogEntity> {
    const requested = { action: 'digital.catalog.write', entityType: ENTITY, entityId: null };
    try {
      await this.deps.guard.check(scope, actor, VIEW);
      await this.deps.guard.check(scope, actor, EDIT);
    } catch (error) {
      await recordMutationDenial(this.deps, scope, actor, VIEW, requested, error);
      await recordMutationDenial(this.deps, scope, actor, EDIT, requested, error);
      throw error;
    }
    const command = digitalCatalogCommandSchema.parse(input);
    const { idempotencyKey, ...payload } = command;
    const action = `digital.catalog.${command.action.toLowerCase()}`;
    const entityId = 'id' in command ? command.id : null;
    const requestHash = hashRequest({ entityType: ENTITY, actor: actor.id, payload });

    const denial = { action, entityType: ENTITY, entityId };
    const persist = async (tx: TransactionScope) => {
      await this.deps.guard.check(scope, actor, VIEW, tx);
      const replay = await this.deps.idempotency.find<DigitalCatalogEntity>(
        scope,
        'WEB',
        idempotencyKey,
        requestHash,
        tx,
      );
      if (replay !== null) return replay.result;
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
          'This installation has stopped accepting work.',
        );
      }
      const result = await this.deps.repository.apply(
        scope,
        command,
        this.deps.ids.uuid(),
        this.deps.clock.now(),
        tx,
      );
      await this.deps.audit.record(
        scope,
        actor,
        {
          action,
          entityType: ENTITY,
          entityId: result.after.id,
          before: auditView(result.before),
          after: auditView(result.after),
          result: 'SUCCESS',
        },
        tx,
      );
      await this.deps.outbox.write(tx, actor, {
        eventType: 'DigitalCatalogChanged',
        aggregateType: ENTITY,
        aggregateId: result.after.id,
        payload: { recordId: result.after.id },
      });
      await rememberOnce(
        this.deps.idempotency,
        scope,
        'WEB',
        idempotencyKey,
        requestHash,
        result.after,
        tx,
      );
      return result.after;
    };
    try {
      return await runAuthorizedMutation(this.deps, scope, actor, EDIT, denial, persist);
    } catch (error) {
      await recordMutationDenial(this.deps, scope, actor, VIEW, denial, error);
      throw error;
    }
  }
}
