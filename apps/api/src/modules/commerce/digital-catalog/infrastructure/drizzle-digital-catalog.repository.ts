import {
  COMMERCE_ERROR_CODES,
  digitalFormFieldsSchema,
  digitalCatalogCommandSchema,
  digitalVariantSchema,
  digitalProductSchema,
  errors,
  type DigitalCatalogCommand,
  type DigitalCatalogEntity,
  type DigitalCatalogPage,
  type DigitalCatalogResource,
  type DigitalVariant,
  type TenantContext,
} from '@nexa/contracts';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  dpActivationRecords,
  dpCategories,
  dpInputSchemas,
  dpProducts,
  dpVariants,
} from '../../../../infrastructure/persistence/schema/digital-products.js';
import { resellerTiers } from '../../../../infrastructure/persistence/schema/resellers.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { DigitalCatalogRepository } from '../application/ports.js';

const pageSize = 50;

function category({
  tenantId: _tenantId,
  parentDepth: _parentDepth,
  createdAt,
  ...record
}: typeof dpCategories.$inferSelect) {
  return { ...record, createdAt: createdAt.toISOString() };
}

function product({ tenantId: _tenantId, createdAt, ...record }: typeof dpProducts.$inferSelect) {
  return digitalProductSchema.parse({ ...record, createdAt: createdAt.toISOString() });
}

function form(row: typeof dpInputSchemas.$inferSelect) {
  return {
    id: row.id,
    version: row.version,
    fields: digitalFormFieldsSchema.parse(row.fields),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Whether a revision can be sold as it stands. The contract has checked the rest — terms, a plan
 * with its steps, a form that exists; a price is what a draft may still be missing.
 */
function readyToSell(row: Pick<typeof dpVariants.$inferSelect, 'priceAmount' | 'policy'>): boolean {
  const { pricing, resellerOnly, resellerOffers } = digitalVariantSchema.shape.policy.parse(
    row.policy,
  );
  if (row.priceAmount > 0n || pricing) return true;
  return (
    !!resellerOnly &&
    !!resellerOffers?.length &&
    resellerOffers.every((offer) => !offer.discountBps)
  );
}

function variant(row: typeof dpVariants.$inferSelect) {
  return digitalVariantSchema.parse({
    id: row.id,
    productId: row.productId,
    titleFa: row.titleFa,
    titleEn: row.titleEn,
    durationDays: row.durationDays,
    periodStart: row.periodStart,
    reminderDays: row.reminderDays,
    denomination: row.denomination,
    region: row.region,
    minQuantity: row.minQuantity,
    maxQuantity: row.maxQuantity,
    status: row.status,
    price: { amountMinor: row.priceAmount.toString(), currency: row.currency },
    fixedStars: row.fixedStars?.toString() ?? null,
    cost:
      row.costAmount === null
        ? null
        : { amountMinor: row.costAmount.toString(), currency: row.costCurrency },
    form: row.formId === null ? null : { id: row.formId, version: row.formVersion },
    availability: row.availability,
    purchaseLimits: row.purchaseLimits,
    policy: row.policy,
    fulfillmentPlan: row.fulfillmentPlan,
    publishable: readyToSell(row),
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
  });
}

function absent(): never {
  throw errors.notFound(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    'Digital catalog record was not found.',
  );
}

function conflict(message: string): never {
  throw errors.conflict(COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID, message);
}

type VariantEdit = Extract<DigitalCatalogCommand, { action: 'CREATE_VARIANT' | 'UPDATE_VARIANT' }>;

// A revision carries its exact retail terms, including inherited ones. Never
// activate a revision against a different default from the one the editor saw.
async function checkProduct(
  tx: Executor,
  tenantId: string,
  draft: Pick<DigitalVariant, 'productId' | 'policy' | 'price'>,
) {
  const owner = expectRow(
    await tx
      .select({ productPricing: dpProducts.productPricing })
      .from(dpProducts)
      .where(and(eq(dpProducts.tenantId, tenantId), eq(dpProducts.id, draft.productId)))
      .for('share'),
  );
  if (
    draft.policy.followProduct &&
    hashRequest(owner.productPricing) !==
      hashRequest({ price: draft.price, pricing: draft.policy.pricing ?? null })
  )
    conflict('Review the current product price and save a new variant revision.');
}

async function variantValues(tx: Executor, tenantId: string, { draft }: VariantEdit) {
  const { price, fixedStars, cost, form: formRef, ...details } = draft;
  await checkProduct(tx, tenantId, draft);
  const tierIds = draft.policy.resellerOffers?.map(({ tierId }) => tierId) ?? [];
  if (tierIds.length > 0) {
    const tiers = await tx
      .select({ id: resellerTiers.id })
      .from(resellerTiers)
      .where(and(eq(resellerTiers.tenantId, tenantId), inArray(resellerTiers.id, tierIds)))
      .for('share');
    if (tiers.length !== tierIds.length) absent();
  }
  if (formRef !== null) {
    const [existing] = await tx
      .select({ id: dpInputSchemas.id })
      .from(dpInputSchemas)
      .where(
        and(
          eq(dpInputSchemas.tenantId, tenantId),
          eq(dpInputSchemas.id, formRef.id),
          eq(dpInputSchemas.version, formRef.version),
        ),
      );
    if (existing === undefined) absent();
  }
  return {
    ...details,
    priceAmount: BigInt(price.amountMinor),
    currency: price.currency,
    fixedStars: fixedStars === null ? null : BigInt(fixedStars),
    costAmount: cost === null ? null : BigInt(cost.amountMinor),
    costCurrency: cost?.currency ?? null,
    formId: formRef?.id ?? null,
    formVersion: formRef?.version ?? null,
    stockSource: details.fulfillmentPlan.strategy === 'MANUAL' ? null : 'INVENTORY',
  };
}

/** Compare the persisted projection using the same stable JSON representation as request keys. */
function requireChange<T extends object>(before: T, draft: Partial<T>) {
  const values = Object.fromEntries(
    (Object.keys(draft) as (keyof T)[]).map((field) => [field, before[field]]),
  );
  if (hashRequest(values) === hashRequest(draft)) {
    conflict('The digital catalog record has no changes.');
  }
}

function expectRow<T>(rows: readonly T[]): T {
  return rows[0] ?? absent();
}

@ScopeBound()
export class DrizzleDigitalCatalogRepository implements DigitalCatalogRepository {
  constructor(private readonly db: Database) {}

  async page(
    scope: TenantContext,
    resource: DigitalCatalogResource,
    after?: string,
  ): Promise<DigitalCatalogPage> {
    const tenantId = requireTenantId(scope);
    let result: DigitalCatalogEntity[];
    switch (resource) {
      case 'categories':
        result = (
          await this.db
            .select()
            .from(dpCategories)
            .where(
              and(
                eq(dpCategories.tenantId, tenantId),
                after === undefined ? undefined : gt(dpCategories.id, after),
              ),
            )
            .orderBy(asc(dpCategories.id))
            .limit(pageSize + 1)
        ).map(category);
        break;
      case 'products':
        result = (
          await this.db
            .select()
            .from(dpProducts)
            .where(
              and(
                eq(dpProducts.tenantId, tenantId),
                after === undefined ? undefined : gt(dpProducts.id, after),
              ),
            )
            .orderBy(asc(dpProducts.id))
            .limit(pageSize + 1)
        ).map(product);
        break;
      case 'variants':
        result = (
          await this.db
            .select()
            .from(dpVariants)
            .where(
              and(
                eq(dpVariants.tenantId, tenantId),
                after === undefined ? undefined : gt(dpVariants.id, after),
              ),
            )
            .orderBy(asc(dpVariants.id))
            .limit(pageSize + 1)
        ).map(variant);
        break;
      case 'forms':
        result = (
          await this.db
            .selectDistinctOn([dpInputSchemas.id])
            .from(dpInputSchemas)
            .where(
              and(
                eq(dpInputSchemas.tenantId, tenantId),
                after === undefined ? undefined : gt(dpInputSchemas.id, after),
              ),
            )
            .orderBy(asc(dpInputSchemas.id), desc(dpInputSchemas.version))
            .limit(pageSize + 1)
        ).map(form);
        break;
    }
    const items = result.slice(0, pageSize);
    return { items, next: result.length > pageSize ? (items.at(-1)?.id ?? null) : null };
  }

  async apply(
    scope: TenantContext,
    command: DigitalCatalogCommand,
    createdId: string,
    adminId: string,
    now: Date,
    scopeTx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const tx = scopeTx.tx;
    switch (command.action) {
      case 'CREATE_CATEGORY': {
        const { draft } = command;
        const parent =
          draft.parentId === null
            ? null
            : expectRow(
                await tx
                  .select({ depth: dpCategories.depth })
                  .from(dpCategories)
                  .where(
                    and(eq(dpCategories.tenantId, tenantId), eq(dpCategories.id, draft.parentId)),
                  ),
              );
        const depth = parent === null ? 0 : parent.depth + 1;
        if (depth > 2) conflict('The digital category depth limit is two.');
        const rows = await tx
          .insert(dpCategories)
          .values({
            ...draft,
            id: createdId,
            tenantId,
            depth,
            parentDepth: parent?.depth ?? null,
            createdAt: now,
          })
          .returning();
        return { before: null, after: category(expectRow(rows)) };
      }
      case 'UPDATE_CATEGORY': {
        const where = and(eq(dpCategories.tenantId, tenantId), eq(dpCategories.id, command.id));
        const before = category(
          expectRow(await tx.select().from(dpCategories).where(where).for('update')),
        );
        requireChange(before, command.draft);
        const after = category(
          expectRow(await tx.update(dpCategories).set(command.draft).where(where).returning()),
        );
        return { before, after };
      }
      case 'CREATE_PRODUCT':
      case 'UPDATE_PRODUCT': {
        const { draft } = command;
        expectRow(
          await tx
            .select({ id: dpCategories.id })
            .from(dpCategories)
            .where(and(eq(dpCategories.tenantId, tenantId), eq(dpCategories.id, draft.categoryId))),
        );
        if (command.action === 'CREATE_PRODUCT') {
          const rows = await tx
            .insert(dpProducts)
            .values({ ...draft, id: createdId, tenantId, createdAt: now })
            .returning();
          return { before: null, after: product(expectRow(rows)) };
        }
        const where = and(eq(dpProducts.tenantId, tenantId), eq(dpProducts.id, command.id));
        const before = product(
          expectRow(await tx.select().from(dpProducts).where(where).for('update')),
        );
        requireChange(before, draft);
        if (
          draft.productPricing !== undefined &&
          hashRequest(draft.productPricing) !== hashRequest(before.productPricing ?? null)
        ) {
          if (
            hashRequest(command.expectedProductPricing ?? null) !==
            hashRequest(before.productPricing ?? null)
          )
            conflict('The product price has changed.');
          // The product lock serializes this check with saving or publishing a follower.
          const [live] = await tx
            .select({ id: dpVariants.id })
            .from(dpVariants)
            .where(
              and(
                eq(dpVariants.tenantId, tenantId),
                eq(dpVariants.productId, command.id),
                eq(dpVariants.status, 'PUBLISHED'),
                sql`${dpVariants.policy}->>'followProduct' = 'true'`,
              ),
            )
            .limit(1);
          if (live) conflict('Unpublish dependent variants before changing this price.');
        }
        const after = product(
          expectRow(await tx.update(dpProducts).set(draft).where(where).returning()),
        );
        return { before, after };
      }
      case 'CREATE_FORM':
      case 'REVISE_FORM': {
        const id = command.action === 'CREATE_FORM' ? createdId : command.id;
        let before: ReturnType<typeof form> | null = null;
        if (command.action === 'REVISE_FORM') {
          const where = and(eq(dpInputSchemas.tenantId, tenantId), eq(dpInputSchemas.id, id));
          // Every append locks the same first version. Re-read the latest after acquiring it.
          expectRow(
            await tx
              .select({ version: dpInputSchemas.version })
              .from(dpInputSchemas)
              .where(and(where, eq(dpInputSchemas.version, 1)))
              .for('update'),
          );
          before = form(
            expectRow(
              await tx
                .select()
                .from(dpInputSchemas)
                .where(where)
                .orderBy(desc(dpInputSchemas.version))
                .limit(1),
            ),
          );
          if (before.version !== command.expectedVersion) conflict('The form version has changed.');
          requireChange(before, { fields: command.fields });
        }
        const rows = await tx
          .insert(dpInputSchemas)
          .values({
            tenantId,
            id,
            fields: command.fields,
            version: (before?.version ?? 0) + 1,
            createdAt: now,
          })
          .returning();
        return { before, after: form(expectRow(rows)) };
      }
      case 'CREATE_VARIANT': {
        const values = await variantValues(tx, tenantId, command);
        const rows = await tx
          .insert(dpVariants)
          .values({ ...values, tenantId, id: createdId, createdAt: now })
          .returning();
        return { before: null, after: variant(expectRow(rows)) };
      }
      case 'UPDATE_VARIANT':
      case 'SET_VARIANT_STATUS': {
        const where = and(eq(dpVariants.tenantId, tenantId), eq(dpVariants.id, command.id));
        const before = variant(
          expectRow(await tx.select().from(dpVariants).where(where).for('update')),
        );
        if (before.revision !== command.expectedRevision)
          conflict('The variant revision has changed.');
        if (command.action === 'UPDATE_VARIANT') {
          if (before.status !== 'DRAFT' && before.status !== 'UNPUBLISHED')
            conflict('Only a draft or an unpublished variant can be edited.');
          if (
            before.price.currency !== command.draft.price.currency &&
            (before.policy.resellerOffers?.length ?? 0) > 0 &&
            command.draft.policy.resellerOffers === undefined
          ) {
            conflict('Confirm the reseller prices explicitly when changing the sale currency.');
          }
          // An old editor must never silently discard pricing or open a restricted variant.
          if (before.policy.followProduct && command.draft.policy.followProduct === undefined)
            conflict('Confirm whether this variant follows its product price.');
          if (before.policy.pricing && command.draft.policy.pricing === undefined)
            conflict('Confirm the pricing rule explicitly.');
          if (
            command.draft.policy.resellerOffers !== undefined &&
            command.pricingVersion !== 1 &&
            before.policy.resellerOffers?.some(
              (offer) =>
                offer.pricing || offer.minQuantity || offer.discountBps || offer.compareRetail,
            )
          )
            conflict('Reload the tier pricing editor before replacing these offers.');
          const draft = { ...command.draft, policy: { ...before.policy, ...command.draft.policy } };
          if (draft.policy.pricing === null) delete draft.policy.pricing;
          if (draft.policy.resellerOnly === false) delete draft.policy.resellerOnly;
          if (draft.policy.followProduct === false) delete draft.policy.followProduct;
          // Validate inherited legacy offers without rewriting their ignored fixed fields.
          const offers = draft.policy.resellerOffers;
          digitalCatalogCommandSchema.parse({
            ...command,
            draft: !offers
              ? draft
              : {
                  ...draft,
                  policy: {
                    ...draft.policy,
                    resellerOffers: offers.map((o) =>
                      o.pricing || o.discountBps ? { ...o, amountMinor: '0' } : o,
                    ),
                  },
                },
          });
          requireChange(before, draft);
          const values = await variantValues(tx, tenantId, { ...command, draft });
          const rows = await tx
            .update(dpVariants)
            .set({ ...values, policy: draft.policy, revision: before.revision + 1 })
            .where(where)
            .returning();
          return { before, after: variant(expectRow(rows)) };
        }
        if (before.status !== command.expectedStatus) conflict('The variant status has changed.');
        if (command.status === 'PUBLISHED') {
          if ((before.status !== 'DRAFT' && before.status !== 'UNPUBLISHED') || !before.publishable)
            conflict('This variant is not ready to be sold.');
          if (before.policy.followProduct) await checkProduct(tx, tenantId, before);
          // Who put this exact revision on sale. A checkout sells no revision without one.
          await tx
            .insert(dpActivationRecords)
            .values({
              tenantId,
              variantId: before.id,
              revision: before.revision,
              adminId,
              activatedAt: now,
            })
            .onConflictDoNothing();
        } else if (
          command.status === 'UNPUBLISHED'
            ? before.status !== 'PUBLISHED'
            : before.status !== 'UNPUBLISHED' && before.status !== 'DRAFT'
        ) {
          conflict('That variant status transition is not allowed.');
        }
        const rows = await tx
          .update(dpVariants)
          .set({
            status: command.status,
            ...(command.status === 'PUBLISHED' ? { publishable: true } : {}),
          })
          .where(where)
          .returning();
        return { before, after: variant(expectRow(rows)) };
      }
    }
  }
}
