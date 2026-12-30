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
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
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
  const labels = { id: row.id, titleFa: row.titleFa, titleEn: row.titleEn };
  if ('revision' in row)
    return {
      ...labels,
      revision: row.revision,
      status: row.status,
      publishable: row.publishable,
      productId: row.productId,
      durationDays: row.durationDays,
      denomination: row.denomination,
      region: row.region,
      minQuantity: row.minQuantity,
      maxQuantity: row.maxQuantity,
      form: row.form,
      price: row.price,
      ...(row.policy.pricing?.amount === null ? { procurementBasis: row.cost } : {}),
      fixedStars: row.fixedStars,
      availability: row.availability,
      purchaseLimits: row.purchaseLimits,
      policy: {
        warrantyDays: row.policy.warrantyDays,
        ...(row.policy.followProduct ? { followProduct: true } : {}),
        ...(row.policy.pricing === undefined ? {} : { pricing: row.policy.pricing }),
        ...(row.policy.resellerOnly === undefined ? {} : { resellerOnly: row.policy.resellerOnly }),
        termsFingerprint: hashRequest(row.policy.termsFa),
        ...(row.policy.resellerOffers === undefined
          ? {}
          : { resellerOffers: row.policy.resellerOffers }),
      },
      fulfillmentPlan: {
        strategy: row.fulfillmentPlan.strategy,
        revealAfter: row.fulfillmentPlan.revealAfter,
        steps: row.fulfillmentPlan.steps.map((step) =>
          step.kind === 'MANUAL_ACTION'
            ? { kind: step.kind, instructionsFingerprint: hashRequest(step.instructionsFa) }
            : { kind: step.kind },
        ),
      },
    };
  if ('categoryId' in row)
    return {
      ...labels,
      categoryId: row.categoryId,
      productPricing: row.productPricing ?? null,
      descriptionFa: row.descriptionFa,
      sortOrder: row.sortOrder,
      // Preserve list order and substitutions without placing usable media references in audit.
      mediaFingerprints: row.mediaFileIds.map(hashRequest),
    };
  return { ...labels, parentId: row.parentId, depth: row.depth, sortOrder: row.sortOrder };
}

/** Putting a product on sale names a person; a job never does it. */
function operatorId(actor: ActorContext): string {
  if (actor.type === 'SYSTEM_JOB' || actor.id === null) {
    throw errors.permissionDenied(
      COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
      'The digital catalog is changed by an administrator.',
    );
  }
  return actor.id;
}

const VIEW = 'digital.catalog.view';
const EDIT = 'digital.catalog.edit';
const VIEW_RESELLERS = 'resellers.view';
const EDIT_RESELLERS = 'resellers.edit';
const ENTITY = 'DigitalCatalog';

function visibleVariant(row: DigitalCatalogEntity, cost: boolean, offers: boolean) {
  if ('categoryId' in row && !cost) {
    const { productPricing: _private, ...publicProduct } = row;
    return publicProduct;
  }
  if (!('cost' in row)) return row;
  const { resellerOffers, resellerOnly, pricing, ...retailTerms } = row.policy;
  return {
    ...row,
    // A calculated variant has no fixed price. Readers without rule access
    // must not see an older fixed amount as the current sale price.
    price: !cost && pricing ? { ...row.price, amountMinor: '0' } : row.price,
    cost: cost ? row.cost : null,
    policy: {
      ...retailTerms,
      ...(cost && pricing !== undefined ? { pricing } : {}),
      ...(offers && resellerOffers !== undefined ? { resellerOffers } : {}),
      ...(offers && resellerOnly !== undefined ? { resellerOnly } : {}),
    },
  };
}

export class DigitalCatalogService {
  constructor(private readonly deps: DigitalCatalogDeps) {}

  async page(scope: TenantContext, actor: ActorContext, resource: unknown, query: unknown) {
    await this.deps.guard.check(scope, actor, VIEW);
    const page = await this.deps.repository.page(
      scope,
      digitalCatalogResourceSchema.parse(resource),
      digitalCatalogQuerySchema.parse(query).after,
    );
    if (resource !== 'variants' && resource !== 'products') return page;
    const [cost, offers] = await Promise.all([
      this.deps.guard.has(scope, actor, EDIT),
      this.deps.guard.has(scope, actor, VIEW_RESELLERS),
    ]);
    return {
      ...page,
      items: page.items.map((row) => visibleVariant(row, cost, offers)),
    };
  }

  async mutate(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<DigitalCatalogEntity> {
    const requested = { action: 'digital.catalog.write', entityType: ENTITY, entityId: null };
    try {
      await this.deps.guard.check(scope, actor, EDIT);
    } catch (error) {
      await recordMutationDenial(this.deps, scope, actor, EDIT, requested, error);
      throw error;
    }
    const command = digitalCatalogCommandSchema.parse(input);
    const { idempotencyKey, ...payload } = command;
    const action = `digital.catalog.${command.action.toLowerCase()}`;
    const entityId = 'id' in command ? command.id : null;
    const requestHash = hashRequest({ entityType: ENTITY, actor: actor.id, payload });

    const denial = {
      action,
      entityType: ENTITY,
      entityId,
      relatedPermissions: [EDIT_RESELLERS] as const,
    };
    return runAuthorizedMutation(this.deps, scope, actor, EDIT, denial, async (tx) => {
      if (
        'draft' in command &&
        'policy' in command.draft &&
        (command.draft.policy.resellerOffers !== undefined ||
          command.draft.policy.resellerOnly !== undefined)
      ) {
        await this.deps.guard.check(scope, actor, EDIT_RESELLERS, tx);
      }
      const offers = await this.deps.guard.has(scope, actor, VIEW_RESELLERS, tx);
      const replay = await this.deps.idempotency.find<DigitalCatalogEntity>(
        scope,
        'WEB',
        idempotencyKey,
        requestHash,
        tx,
      );
      if (replay !== null) return visibleVariant(replay.result, true, offers);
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
        operatorId(actor),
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
        // Catalog UUIDs are unique per tenant, but the outbox sequence key is global.
        aggregateId: `${requireTenantId(scope)}:${result.after.id}`,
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
      return visibleVariant(result.after, true, offers);
    });
  }
}
