import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import {
  API_PREFIX,
  DIGITAL_CATALOG_ROUTES,
  digitalCatalogEntitySchema,
  digitalCatalogPageSchema,
  type DigitalCatalogCommand,
  type DigitalCatalogResource,
  type DigitalFormField,
} from '@nexa/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminActorFor, createAdmin } from './harness';
import { buildWorld, ORIGIN, type TenantWorld, type World } from './isolation-proof/fixtures';

type CategoryCreate = Extract<DigitalCatalogCommand, { action: 'CREATE_CATEGORY' }>;
type VariantCreate = Extract<DigitalCatalogCommand, { action: 'CREATE_VARIANT' }>;

const field: DigitalFormField = {
  key: 'player',
  titleFa: 'شناسه آزمایشی',
  titleEn: 'Synthetic account',
  helpFa: null,
  helpEn: null,
  kind: 'GAME_PLAYER_ID',
  classification: 'PUBLIC_IDENTIFIER',
  required: true,
  requiresWhen: null,
  options: [],
  playerId: { characters: 'ALPHANUMERIC', min: 4, max: 30 },
};

describe('digital catalogue HTTP on the isolated tenant database', () => {
  let world: World;
  beforeAll(async () => {
    world = await buildWorld();
  }, 120_000);
  afterAll(async () => world?.close());

  function mutate(actor: TenantWorld, payload: DigitalCatalogCommand) {
    return world.inject({
      method: 'POST',
      url: API_PREFIX + DIGITAL_CATALOG_ROUTES.mutate,
      headers: { origin: ORIGIN, cookie: actor.cookie },
      payload,
    });
  }

  function page(actor: TenantWorld, resource: DigitalCatalogResource) {
    return world.inject({
      method: 'GET',
      url: API_PREFIX + DIGITAL_CATALOG_ROUTES.list.replace(':resource', resource),
      headers: { origin: ORIGIN, cookie: actor.cookie },
    });
  }

  async function save(actor: TenantWorld, command: DigitalCatalogCommand) {
    const response = await mutate(actor, command);
    expect(response.statusCode, response.body).toBe(201);
    return digitalCatalogEntitySchema.parse(response.json());
  }

  it('backfills digital catalog permissions only for existing system owners', async () => {
    const owner = world.tenants.HOSTED_1;
    const { db } = world.api.container.database;
    const migration = readFileSync(
      new URL('../../apps/api/drizzle/0417_r1_digital_catalog_permissions.sql', import.meta.url),
      'utf8',
    );
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        delete from role_permissions where tenant_id = ${owner.tenantId}
        and permission_key in ('digital.catalog.edit', 'digital.catalog.view')
      `);
      await tx.execute(sql.raw(migration));
      await tx.execute(sql.raw(migration));
      const grants = await tx.execute(sql`
        select r.key, p.permission_key
        from roles r join role_permissions p on p.role_id = r.id and p.tenant_id = r.tenant_id
        where r.tenant_id = ${owner.tenantId}
          and p.permission_key in ('digital.catalog.edit', 'digital.catalog.view')
        order by p.permission_key
      `);
      expect(grants.rows).toEqual([
        { key: 'owner', permission_key: 'digital.catalog.edit' },
        { key: 'owner', permission_key: 'digital.catalog.view' },
      ]);
    });
  });

  it('manages a synthetic form and variant with independent tenant boundaries and revision checks', async () => {
    const owner = world.tenants.HOSTED_1;
    const outsider = world.tenants.HOSTED_2;
    const noSession = await world.inject({
      method: 'GET',
      url: API_PREFIX + DIGITAL_CATALOG_ROUTES.list.replace(':resource', 'categories'),
    });
    expect(noSession.statusCode).toBe(401);

    const root: CategoryCreate = {
      action: 'CREATE_CATEGORY',
      idempotencyKey: world.key(),
      draft: { titleFa: 'دسته آزمایشی', titleEn: null, sortOrder: 0, parentId: null },
    };
    const category = await save(owner, root);
    expect(await save(owner, root)).toEqual(category);
    const child = await save(owner, {
      ...root,
      idempotencyKey: world.key(),
      draft: { ...root.draft, parentId: category.id },
    });
    const nested = await save(owner, {
      ...root,
      idempotencyKey: world.key(),
      draft: { ...root.draft, parentId: child.id },
    });
    const tooDeep = await mutate(owner, {
      ...root,
      idempotencyKey: world.key(),
      draft: { ...root.draft, parentId: nested.id },
    });
    expect(tooDeep.statusCode).toBe(409);

    const newProduct = {
      action: 'CREATE_PRODUCT' as const,
      idempotencyKey: world.key(),
      draft: {
        titleFa: 'محصول آزمایشی',
        titleEn: null,
        descriptionFa: null,
        categoryId: nested.id,
        sortOrder: 0,
        mediaFileIds: ['synthetic_AQE'],
      },
    };
    expect((await mutate(outsider, newProduct)).statusCode).toBe(404);
    const product = await save(owner, newProduct);
    const revisedCategoryTitle = 'دستهٔ به‌روز آزمایشی';
    await save(owner, {
      action: 'UPDATE_CATEGORY',
      idempotencyKey: world.key(),
      id: category.id,
      draft: { titleFa: revisedCategoryTitle, titleEn: null, sortOrder: 0 },
    });
    const newMedia = 'synthetic_replacement_AQE';
    await save(owner, {
      action: 'UPDATE_PRODUCT',
      idempotencyKey: world.key(),
      id: product.id,
      draft: { ...newProduct.draft, mediaFileIds: [newMedia] },
    });
    const form = await save(owner, {
      action: 'CREATE_FORM',
      idempotencyKey: world.key(),
      fields: [field],
    });

    const rejectedLabel = 'باز‌یابی عبارت ورود؛ recovery phrase';
    const rejected = await mutate(owner, {
      action: 'CREATE_FORM',
      idempotencyKey: world.key(),
      fields: [{ ...field, titleFa: rejectedLabel }],
    });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.body).not.toContain(rejectedLabel);

    const candidate: VariantCreate = {
      action: 'CREATE_VARIANT',
      idempotencyKey: world.key(),
      draft: {
        titleFa: 'گونه آزمایشی',
        titleEn: null,
        productId: product.id,
        durationDays: 30,
        periodStart: 'DELIVERY',
        reminderDays: null,
        denomination: null,
        region: null,
        minQuantity: 1,
        maxQuantity: 2,
        price: { amountMinor: '1000', currency: 'IRT' },
        fixedStars: '15',
        cost: { amountMinor: '100', currency: 'IRT' },
        form: { id: form.id, version: 1 },
        availability: { startsAt: null, endsAt: null },
        purchaseLimits: { perCustomer: 2 },
        policy: { termsFa: 'فقط برای تمرین', warrantyDays: null },
        fulfillmentPlan: {
          strategy: 'INVENTORY_THEN_MANUAL',
          revealAfter: 'COMPLETION',
          steps: [
            { kind: 'ALLOCATE_INVENTORY' },
            { kind: 'MANUAL_ACTION', instructionsFa: 'نمونه آزمایشی' },
          ],
        },
      },
    };
    expect((await mutate(outsider, candidate)).statusCode).toBe(404);
    const sku = await save(owner, candidate);
    expect(sku).toMatchObject({ status: 'DRAFT', publishable: true, revision: 1 });
    const publish = (expectedRevision: number) =>
      mutate(owner, {
        action: 'SET_VARIANT_STATUS',
        idempotencyKey: world.key(),
        id: sku.id,
        expectedRevision,
        expectedStatus: 'DRAFT',
        status: 'PUBLISHED',
      });
    // Only the revision the operator saw goes on sale, and it goes under their name.
    expect((await publish(2)).statusCode).toBe(409);
    expect((await publish(1)).json()).toMatchObject({ status: 'PUBLISHED', revision: 1 });
    const activated = await world.api.container.database.db.execute(
      sql`SELECT revision, admin_id FROM dp_activation_records WHERE variant_id = ${sku.id}`,
    );
    expect(activated.rows).toEqual([{ revision: 1, admin_id: expect.any(String) }]);

    const change = {
      action: 'REVISE_FORM' as const,
      id: form.id,
      expectedVersion: 1,
      fields: [{ ...field, titleFa: 'شناسه اصلاح‌شده' }],
    };
    const attempts = await Promise.all([
      mutate(owner, { ...change, idempotencyKey: world.key() }),
      mutate(owner, { ...change, idempotencyKey: world.key() }),
    ]);
    expect(attempts.map(({ statusCode }) => statusCode).sort()).toEqual([201, 409]);

    const current = digitalCatalogPageSchema.parse((await page(owner, 'forms')).json());
    expect(current.items).toMatchObject([{ id: form.id, version: 2 }]);
    expect(
      digitalCatalogPageSchema.parse((await page(owner, 'variants')).json()).items,
    ).toMatchObject([{ id: sku.id, form: { id: form.id, version: 1 } }]);
    for (const resource of ['categories', 'products', 'forms', 'variants'] as const) {
      expect(digitalCatalogPageSchema.parse((await page(outsider, resource)).json()).items).toEqual(
        [],
      );
    }

    const { container } = world.api;
    // The catalog schema permits importing the same UUID in independent tenants.
    await container.database.db.execute(sql`
      insert into dp_categories (tenant_id, id, title_fa, created_at)
      values (${outsider.tenantId}, ${category.id}, 'دستهٔ مستقل آزمایشی', now())
    `);
    await save(outsider, {
      action: 'UPDATE_CATEGORY',
      idempotencyKey: world.key(),
      id: category.id,
      draft: { titleFa: 'دستهٔ مستقل ویرایش‌شده', titleEn: null, sortOrder: 0 },
    });
    await container.adminManagement.createRole(owner.scope, owner.ownerActor, {
      key: 'digital_viewer',
      name: 'Digital viewer',
      permissions: ['digital.catalog.view'],
      reason: 'Synthetic read-only assertion',
    });
    const viewer = adminActorFor(
      await createAdmin(container, owner.scope, {
        username: 'digital-viewer',
        roleKeys: ['digital_viewer'],
      }),
    );
    expect(
      (await container.digitalCatalog.page(owner.scope, viewer, 'variants', {})).items,
    ).toMatchObject([{ id: sku.id, cost: null, price: candidate.draft.price }]);
    await expect(
      container.digitalCatalog.mutate(owner.scope, viewer, {
        ...root,
        idempotencyKey: world.key(),
      }),
    ).rejects.toMatchObject({ code: 'platform.permission_denied' });

    await container.adminManagement.createRole(owner.scope, owner.ownerActor, {
      key: 'digital_editor',
      name: 'Digital editor',
      permissions: ['digital.catalog.view', 'digital.catalog.edit'],
      reason: 'Synthetic catalog editor without reseller permission',
    });
    const editor = adminActorFor(
      await createAdmin(container, owner.scope, {
        username: 'digital-editor',
        roleKeys: ['digital_editor'],
      }),
    );
    await expect(
      container.digitalCatalog.mutate(owner.scope, editor, {
        ...candidate,
        idempotencyKey: world.key(),
        draft: { ...candidate.draft, policy: { ...candidate.draft.policy, resellerOffers: [] } },
      }),
    ).rejects.toMatchObject({
      code: 'platform.permission_denied',
      details: { permission: 'resellers.edit' },
    });
    const deniedOffers = await container.database.db.execute(sql`
      select after from audit_logs where tenant_id = ${owner.tenantId}
        and action = 'digital.catalog.create_variant' and result = 'DENIED'
    `);
    expect(deniedOffers.rows).toContainEqual({
      after: { deniedPermission: 'resellers.edit', reason: 'platform.permission_denied' },
    });

    const persisted = await container.database.db.execute(sql`
      select version, fields from dp_input_schemas
      where tenant_id = ${owner.tenantId} and id = ${form.id} order by version
    `);
    expect(persisted.rows).toMatchObject([{ version: 1, fields: [field] }, { version: 2 }]);
    const ownerAggregate = `${owner.tenantId}:${category.id}`;
    const outsiderAggregate = `${outsider.tenantId}:${category.id}`;
    const events = await container.database.db.execute(sql`
      select tenant_id, aggregate_id, sequence::int, payload from outbox_messages
      where event_type = 'DigitalCatalogChanged'
        and aggregate_id in (${ownerAggregate}, ${outsiderAggregate}, ${category.id})
      order by aggregate_id, sequence
    `);
    expect(events.rows).toEqual([
      {
        tenant_id: owner.tenantId,
        aggregate_id: ownerAggregate,
        sequence: 1,
        payload: { recordId: category.id },
      },
      {
        tenant_id: owner.tenantId,
        aggregate_id: ownerAggregate,
        sequence: 2,
        payload: { recordId: category.id },
      },
      {
        tenant_id: outsider.tenantId,
        aggregate_id: outsiderAggregate,
        sequence: 1,
        payload: { recordId: category.id },
      },
    ]);
    const audits = await container.database.db.execute(sql`
      select after from audit_logs where tenant_id = ${owner.tenantId}
        and entity_id = ${form.id} and result = 'SUCCESS' order by occurred_at
    `);
    expect(audits.rows).toMatchObject([
      { after: { id: form.id, version: 1, fieldCount: 1 } },
      { after: { id: form.id, version: 2, fieldCount: 1 } },
    ]);
    expect(JSON.stringify(audits.rows)).not.toContain(field.titleFa);
    const catalogAudits = await container.database.db.execute(sql`
      select action, before, after from audit_logs where tenant_id = ${owner.tenantId}
        and entity_id in (${category.id}, ${product.id}) and result = 'SUCCESS'
        and action in ('digital.catalog.update_category', 'digital.catalog.update_product')
      order by action
    `);
    expect(catalogAudits.rows).toMatchObject([
      {
        before: { titleFa: root.draft.titleFa },
        after: { titleFa: revisedCategoryTitle },
      },
      {
        before: { mediaFingerprints: [expect.any(String)] },
        after: { mediaFingerprints: [expect.any(String)] },
      },
    ]);
    const mediaAudit = catalogAudits.rows[1];
    expect(mediaAudit?.['before']).not.toEqual(mediaAudit?.['after']);
    expect(JSON.stringify(mediaAudit)).not.toContain('synthetic_AQE');
    expect(JSON.stringify(mediaAudit)).not.toContain(newMedia);
    const skuAudit = await container.database.db.execute(sql`
      select after from audit_logs where tenant_id = ${owner.tenantId}
        and entity_id = ${sku.id} and result = 'SUCCESS' order by occurred_at, id
    `);
    expect(skuAudit.rows).toMatchObject([
      { after: { id: sku.id, revision: 1, status: 'DRAFT' } },
      { after: { id: sku.id, revision: 1, status: 'PUBLISHED' } },
    ]);
    expect(skuAudit.rows[0]?.['after']).not.toHaveProperty('cost');
    expect(JSON.stringify(skuAudit.rows)).not.toContain(candidate.draft.policy.termsFa);
    expect(JSON.stringify(skuAudit.rows)).not.toContain('نمونه آزمایشی');

    // Only legacy rows can retain a nonzero fixed placeholder alongside a rule.
    // The viewer must never mistake it for the computed price or receive the rule.
    const pricing = {
      amount: null,
      conversion: null,
      markupBps: '100',
      fixedMinor: '0',
      feesMinor: '0',
      minimumMinor: '0',
      roundToMinor: '1',
    };
    const ambiguous = await mutate(owner, {
      ...candidate,
      idempotencyKey: world.key(),
      draft: { ...candidate.draft, policy: { ...candidate.draft.policy, pricing } },
    });
    expect(ambiguous.statusCode).toBe(400);
    const calculated = await save(owner, {
      ...candidate,
      idempotencyKey: world.key(),
      draft: {
        ...candidate.draft,
        titleFa: 'گونهٔ محاسباتی',
        price: { ...candidate.draft.price, amountMinor: '0' },
        policy: { ...candidate.draft.policy, pricing },
      },
    });
    await container.database.db.execute(
      sql`update dp_variants set price_amount=1000 where tenant_id=${owner.tenantId} and id=${calculated.id}`,
    );
    const readVariant = async (actor: typeof viewer) =>
      (await container.digitalCatalog.page(owner.scope, actor, 'variants', {})).items.find(
        (v) => v.id === calculated.id,
      );
    const visible = await readVariant(viewer);
    expect(visible).toMatchObject({ cost: null, price: { amountMinor: '0', currency: 'IRT' } });
    expect(visible).not.toHaveProperty('policy.pricing');
    expect(await readVariant(editor)).toMatchObject({
      policy: { pricing },
      cost: candidate.draft.cost,
    });
    const query = { entityType: 'DigitalCatalog', entityId: calculated.id };
    const history = await container.auditLog.list(owner.scope, owner.ownerActor, query, {});
    expect(history.entries[0]?.after).toMatchObject({
      procurementBasis: candidate.draft.cost,
      policy: { pricing },
    });
    await container.adminManagement.createRole(owner.scope, owner.ownerActor, {
      key: 'digital_auditor',
      name: 'Digital auditor',
      permissions: ['audit.view', 'audit.export'],
      reason: 'Synthetic audit projection',
    });
    const auditor = adminActorFor(
      await createAdmin(container, owner.scope, {
        username: 'digital-auditor',
        roleKeys: ['digital_auditor'],
      }),
    );
    const restricted = await container.auditLog.list(owner.scope, auditor, query, {});
    expect(restricted.entries[0]?.after).not.toHaveProperty('procurementBasis');
    expect(restricted.entries[0]?.after).not.toHaveProperty('policy.pricing');
    expect(
      Buffer.from((await container.auditLog.export(owner.scope, auditor, query)).bytes).toString(),
    ).not.toContain('procurementBasis');

    const productPricing = { price: { amountMinor: '0', currency: 'IRT' as const }, pricing };
    const changeProduct = {
      action: 'UPDATE_PRODUCT' as const,
      id: product.id,
      idempotencyKey: world.key(),
      draft: { ...newProduct.draft, mediaFileIds: [newMedia], productPricing },
    };
    await save(owner, changeProduct);
    const publicProduct = await container.digitalCatalog.page(owner.scope, viewer, 'products', {});
    expect(publicProduct.items[0]).not.toHaveProperty('productPricing');
    const inherited = {
      ...candidate.draft,
      price: productPricing.price,
      policy: { ...candidate.draft.policy, followProduct: true, pricing },
    };
    const follower = await save(owner, {
      ...candidate,
      idempotencyKey: world.key(),
      draft: inherited,
    });
    const activation = {
      action: 'SET_VARIANT_STATUS' as const,
      id: follower.id,
      expectedRevision: 1,
      expectedStatus: 'DRAFT' as const,
      status: 'PUBLISHED' as const,
      idempotencyKey: world.key(),
    };
    await save(owner, activation);
    const fixed = { price: { amountMinor: '2550', currency: 'IRT' as const }, pricing: null };
    const reprice = {
      ...changeProduct,
      idempotencyKey: world.key(),
      expectedProductPricing: productPricing,
      draft: { ...changeProduct.draft, productPricing: fixed },
    };
    expect((await mutate(owner, reprice)).statusCode).toBe(409);
    await save(owner, {
      ...activation,
      idempotencyKey: world.key(),
      expectedStatus: 'PUBLISHED',
      status: 'UNPUBLISHED',
    });
    await save(owner, { ...reprice, idempotencyKey: world.key() });
    expect(
      (
        await mutate(owner, {
          ...activation,
          idempotencyKey: world.key(),
          expectedStatus: 'UNPUBLISHED',
        })
      ).statusCode,
    ).toBe(409);
    const revised = await save(owner, {
      action: 'UPDATE_VARIANT',
      id: follower.id,
      expectedRevision: 1,
      idempotencyKey: world.key(),
      draft: { ...inherited, price: fixed.price, policy: { ...inherited.policy, pricing: null } },
    });
    expect(revised).toMatchObject({
      revision: 2,
      price: fixed.price,
      policy: { followProduct: true },
    });
    await save(owner, {
      ...activation,
      idempotencyKey: world.key(),
      expectedStatus: 'UNPUBLISHED',
      expectedRevision: 2,
    });
    const independent = (
      await container.digitalCatalog.page(owner.scope, editor, 'variants', {})
    ).items.find((v) => v.id === sku.id);
    expect(independent).toMatchObject({
      revision: 1,
      price: candidate.draft.price,
      status: 'PUBLISHED',
    });
  }, 20_000);
});
