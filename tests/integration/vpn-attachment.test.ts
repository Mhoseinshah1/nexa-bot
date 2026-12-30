import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BYTES_PER_GB,
  EMPTY_PRODUCT_DISPLAY,
  SALE_ORDER_ORIGINS,
  customerVpnAttachResponseSchema,
  money,
  type ActorContext,
  type CorrelationId,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
  type ProviderUsage,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import type { ExistingPanelAccountRead } from '../../apps/api/src/modules/commerce/provisioning/application/service-refresh.service';
import {
  VpnAttachmentService,
  type VpnAttachmentDeps,
} from '../../apps/api/src/modules/commerce/provisioning/application/vpn-attachment.service';
import { configurationFingerprint } from '../../apps/api/src/modules/platform/panels/application/probe-core';
import { seedArchivedInvoice, seedFinishedImport } from '../support/legacy-archive-seed';
import { AudienceFixtures } from './audience-fixtures';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  SEED_IDS,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

/**
 * Attaching a VPN account that already exists on the panel. The panel is a synthetic answer
 * given to `readExistingPanelAccount`; everything after it is the shipped code on PostgreSQL.
 */
const GB = BYTES_PER_GB;
const DAY_MS = 86_400_000;
const UNSEEN = { kind: 'NOT_READ' } as unknown as ProviderUsage['lastSeen'];
const LINK = 'https://sub.rp.example.test/sub/opaque-token-value';

describe('attaching an existing VPN account', () => {
  let ctx: TestContext;
  let fx: AudienceFixtures;
  let owner: ActorContext;
  let customer: UserId;
  let panel: string;
  let product: ProductId;
  let answer: ExistingPanelAccountRead;
  let reads: number;
  let afterPanelRead: (() => Promise<void>) | undefined;
  const revisions = new Map<string, string>();
  const panelRepo = () =>
    (ctx.container.vpnAttachments as unknown as { deps: VpnAttachmentDeps }).deps.panels;
  let service: VpnAttachmentService;
  let n = 0;
  const next = () => (n += 1);
  const expiresAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 20 * DAY_MS);

  const rows = async <R>(query: ReturnType<typeof sql>): Promise<R[]> =>
    (await ctx.container.database.db.execute(query)).rows as R[];
  const count = async (table: string): Promise<number> =>
    Number(
      (await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}`))[0]
        ?.n,
    );

  beforeAll(async () => {
    ctx = await createTestContext();
  }, 600_000);
  afterAll(async () => {
    await ctx?.close();
  });

  async function newPanel(scope: TenantContext, baseUrl: string): Promise<string> {
    const id = ctx.container.ids.uuid();
    await ctx.container.database.db.execute(sql`
      INSERT INTO panels (id, tenant_id, name, provider_type, base_url, status, max_services)
      VALUES (${id}, ${scope.tenantId}, ${`rp-${id.slice(-6)}`}, 'rickpanel', ${baseUrl}, 'ACTIVE', NULL)`);
    const view = await panelRepo().find(scope, id);
    if (view === null) throw new Error('Missing fixture panel');
    revisions.set(id, configurationFingerprint(view));
    return id;
  }

  async function newProduct(scope = tenantA, onPanel = panel): Promise<ProductId> {
    const products = new DrizzleProductRepository(ctx.container.database.db);
    const created = await products.create(scope, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن پنجاه گیگ',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: onPanel as PanelId,
        categoryId: (scope === tenantA
          ? SEED_IDS.categoryA
          : SEED_IDS.categoryB) as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: 50n * GB, deviceLimit: null },
        price: money(250_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: ctx.container.clock.now(),
    });
    await products.setStatus(scope, created.id, 'INACTIVE', 'ACTIVE', ctx.container.clock.now());
    return created.id;
  }

  beforeEach(async () => {
    await ctx.reset();
    revisions.clear();
    afterPanelRead = undefined;
    fx = new AudienceFixtures(ctx, tenantA.tenantId as string);
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'owner-att', roleKeys: ['owner'] }),
    );
    panel = await newPanel(tenantA, 'https://rp.example.test');
    product = await newProduct();
    customer = (await fx.customer({ telegramUserId: `52000${next()}` })) as UserId;
    reads = 0;
    answer = {
      outcome: 'FOUND',
      panelRevision: '0'.repeat(64),
      status: 'ACTIVE',
      usage: { usedBytes: 41n * GB, totalBytes: 80n * GB, expiresAt, lastSeen: UNSEEN },
      subscriptionUrl: LINK,
    };
    const deps = (ctx.container.vpnAttachments as unknown as { deps: VpnAttachmentDeps }).deps;
    service = new VpnAttachmentService({
      ...deps,
      account: {
        readExistingPanelAccount: async (scope, panelId) => {
          reads += 1;
          if (answer.outcome !== 'FOUND') return answer;
          const view = await deps.panels.find(scope, panelId);
          if (view === null) return { outcome: 'UNAVAILABLE' };
          const read = { ...answer, panelRevision: configurationFingerprint(view) };
          await afterPanelRead?.();
          return read;
        },
      },
    });
  });

  const body = (over: Record<string, unknown> = {}) => ({
    productId: product,
    panelId: panel,
    username: 'Existing_Ali7',
    idempotencyKey: `attach-${next()}-key`,
    confirmed: {
      panelRevision:
        revisions.get(typeof over['panelId'] === 'string' ? over['panelId'] : panel) ??
        '0'.repeat(64),
      status: 'ACTIVE',
      totalBytes: (80n * GB).toString(),
      expiresAt: expiresAt.toISOString(),
    },
    reason: 'سرویس قبلی مشتری',
    ...over,
  });
  const attach = (request: unknown = body(), to: string = customer, scope = tenantA, as = owner) =>
    service.attach(scope, as, to, request);
  const written = async () => ({
    orders: await count('orders'),
    services: await count('services'),
    holds: await count('service_username_reservations'),
  });
  const nothing = { orders: 0, services: 0, holds: 0 };

  it('keeps the account exactly as the panel has it, and writes no money and no panel work', async () => {
    const result = customerVpnAttachResponseSchema.parse(await attach());
    expect(result).toMatchObject({ outcome: 'ATTACHED', state: 'ACTIVE', hasLink: true });
    const [row] = await rows<Record<string, unknown>>(sql`
      SELECT s.state, s.provider_username, s.subscription_url, s.expires_at, s.traffic_limit_bytes,
             s.traffic_used_bytes, s.delivery_state, s.customer_id, s.product_id, s.panel_id,
             o.origin, o.state AS order_state, o.total_amount, o.source
        FROM services s JOIN orders o ON o.id = s.order_id`);
    expect(row).toMatchObject({
      state: 'ACTIVE',
      provider_username: 'Existing_Ali7',
      subscription_url: LINK,
      traffic_limit_bytes: 80n * GB,
      traffic_used_bytes: 41n * GB,
      delivery_state: 'DELIVERED',
      customer_id: customer,
      product_id: product,
      panel_id: panel,
      origin: 'SERVICE_ATTACHMENT',
      order_state: 'PAID',
      total_amount: 0n,
      source: 'NEXA',
    });
    expect(new Date(row?.['expires_at'] as string).getTime()).toBe(expiresAt.getTime());
    for (const table of [
      'payments',
      'wallet_entries',
      'provisioning_operations',
      'order_cashback',
      'order_referral_commissions',
      'discount_redemptions',
      'customer_notifications',
    ]) {
      expect(await count(table), table).toBe(0);
    }
  });

  it('is audited with its reason and never with the link, the username or a secret', async () => {
    await attach();
    const audits = await rows<{ after: Record<string, unknown> }>(
      sql`SELECT after FROM audit_logs WHERE action = 'service.attach' AND result = 'SUCCESS'`,
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]?.after).toMatchObject({ reason: 'سرویس قبلی مشتری', hasLink: true });
    const events = await rows<{ event_type: string; payload: unknown }>(
      sql`SELECT event_type, payload FROM outbox_messages WHERE event_type LIKE 'Service%'`,
    );
    expect(events.map((one) => one.event_type)).toEqual(['ServiceAttached']);
    const said = JSON.stringify([audits, events]);
    expect(said).not.toContain('opaque-token-value');
    expect(said).not.toContain('Existing_Ali7');
  });

  it('answers a repeated confirmation from the first, without asking the panel again', async () => {
    const request = body();
    const first = await attach(request);
    expect(await attach(request)).toEqual(first);
    expect(reads).toBe(1);
    expect(await written()).toEqual({ orders: 1, services: 1, holds: 1 });
  });

  it('two operators attaching one account at once: one service, one owner', async () => {
    const other = (await fx.customer({ telegramUserId: `52000${next()}` })) as UserId;
    const results = await Promise.all([
      attach(body(), customer),
      attach(body({ username: 'existing_ali7' }), other),
      attach(body(), customer),
    ]);
    expect(results.map((one) => one.outcome).sort()).toEqual([
      'ATTACHED',
      'UNAVAILABLE',
      'UNAVAILABLE',
    ]);
    expect(await written()).toEqual({ orders: 1, services: 1, holds: 1 });
  });

  it('never attaches one account twice through another host name, another case or another tenant', async () => {
    await attach();
    const alias = await newPanel(tenantA, 'https://10.0.0.9.example.test');
    expect(await attach(body({ panelId: alias, username: 'EXISTING_ALI7' }))).toEqual({
      outcome: 'UNAVAILABLE',
      reason: 'NAME_HELD',
    });
    expect(await attach(body({ username: 'EXISTING_ALI7' }))).toEqual({
      outcome: 'UNAVAILABLE',
      reason: 'ALREADY_ATTACHED',
    });
    const theirs = await newPanel(tenantB, 'https://rp-b.example.test');
    const stranger = adminActorFor(
      await createAdmin(ctx.container, tenantB, { username: 'owner-b', roleKeys: ['owner'] }),
    );
    const fxB = new AudienceFixtures(ctx, tenantB.tenantId as string);
    const customerB = await fxB.customer({ telegramUserId: `52000${next()}` });
    const productB = await newProduct(tenantB, theirs);
    expect(
      await attach(body({ panelId: theirs, productId: productB }), customerB, tenantB, stranger),
    ).toEqual({
      outcome: 'UNAVAILABLE',
      // Another shop has it, and this one is told no more than that it is held.
      reason: 'NAME_HELD',
    });
    expect((await written()).services).toBe(1);
  });

  it('refuses another tenant’s customer, panel and plan', async () => {
    const theirs = await newPanel(tenantB, 'https://rp-b.example.test');
    const stranger = await new AudienceFixtures(ctx, tenantB.tenantId as string).customer({
      telegramUserId: `52000${next()}`,
    });
    expect(await attach(body({ panelId: theirs }))).toEqual({ outcome: 'UNAVAILABLE' });
    expect(await attach(body(), stranger)).toEqual({
      outcome: 'UNAVAILABLE',
      reason: 'CUSTOMER_INACTIVE',
    });
    expect(await attach(body({ productId: ctx.container.ids.uuid() }))).toEqual({
      outcome: 'UNAVAILABLE',
      reason: 'PRODUCT_INACTIVE',
    });
    expect(await written()).toEqual(nothing);
  });

  it('writes nothing when the panel no longer says what the operator confirmed', async () => {
    for (const now of [
      { status: 'DISABLED' as const },
      { usage: { usedBytes: 41n * GB, totalBytes: 60n * GB, expiresAt, lastSeen: UNSEEN } },
      { usage: { usedBytes: 41n * GB, totalBytes: 80n * GB, expiresAt: null, lastSeen: UNSEEN } },
    ]) {
      const before = answer;
      answer = { ...(answer as Extract<ExistingPanelAccountRead, { outcome: 'FOUND' }>), ...now };
      expect(await attach()).toEqual({ outcome: 'CHANGED' });
      answer = before;
    }
    // More usage since the preview is the account being used, not a different account.
    answer = {
      outcome: 'FOUND',
      panelRevision: '0'.repeat(64),
      status: 'ACTIVE',
      usage: { usedBytes: 42n * GB, totalBytes: 80n * GB, expiresAt, lastSeen: UNSEEN },
      subscriptionUrl: LINK,
    };
    expect(await written()).toEqual(nothing);
    expect(await attach()).toMatchObject({ outcome: 'ATTACHED' });
  });

  it.each(['before', 'during'])(
    'requires a new preview when the panel changes %s the read',
    async (when) => {
      const request = body();
      const changePanel = async () => {
        await ctx.container.database.db.execute(sql`
        UPDATE panels SET base_url = 'https://other.example.test', updated_at = clock_timestamp()
        WHERE id = ${panel}
      `);
      };
      if (when === 'before') await changePanel();
      else afterPanelRead = changePanel;
      expect(await attach(request)).toEqual({ outcome: 'CHANGED' });
      expect(await written()).toEqual(nothing);
    },
  );

  it('audits a required permission revoked while the panel is being read', async () => {
    const role = ctx.container.ids.uuid();
    await ctx.container.database.db.execute(sql`
      INSERT INTO roles (id, tenant_id, key, name, is_system)
      VALUES (${role}, ${tenantA.tenantId}, 'attachment_operator', 'Attachment operator', false)
    `);
    await ctx.container.database.db.execute(sql`
      INSERT INTO role_permissions (tenant_id, role_id, permission_key)
      SELECT ${tenantA.tenantId}, ${role}, unnest(ARRAY[
        'users.view', 'services.view', 'services.edit', 'catalog.view', 'panels.view', 'services.grant'
      ])
    `);
    const operator = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'operator-att',
        roleKeys: ['attachment_operator'],
      }),
    );
    afterPanelRead = async () => {
      await ctx.container.database.db.execute(sql`
        DELETE FROM role_permissions WHERE role_id = ${role} AND permission_key = 'panels.view'
      `);
    };
    await expect(attach(body(), customer, tenantA, operator)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
      details: { permission: 'panels.view' },
    });
    expect(reads).toBe(1);
    expect(await written()).toEqual(nothing);
    expect(
      await rows(sql`
      SELECT after->>'deniedPermission' AS permission FROM audit_logs
      WHERE action = 'service.attach' AND result = 'DENIED'
    `),
    ).toEqual([{ permission: 'panels.view' }]);
  });

  it('writes nothing when the panel is away, has no such account, or says too little', async () => {
    const found = answer as Extract<ExistingPanelAccountRead, { outcome: 'FOUND' }>;
    for (const [said, outcome] of [
      [{ outcome: 'UNAVAILABLE' }, 'UNAVAILABLE'],
      [{ outcome: 'NOT_FOUND' }, 'NOT_FOUND'],
      [{ outcome: 'UNSUPPORTED' }, 'UNSUPPORTED'],
      [{ ...found, status: null }, 'INCOMPLETE'],
      [{ ...found, status: 'ON_HOLD' }, 'INCOMPLETE'],
      [
        { ...found, usage: { ...found.usage, omittedAllowanceFields: ['expiresAt'] } },
        'INCOMPLETE',
      ],
    ] as [ExistingPanelAccountRead, string][]) {
      answer = said;
      expect(await attach()).toEqual({ outcome });
    }
    expect(await written()).toEqual(nothing);
  });

  it('keeps a disabled, an expired and an unlimited account as they are', async () => {
    const past = new Date(expiresAt.getTime() - 40 * DAY_MS);
    for (const [status, state, totalBytes, ends] of [
      ['DISABLED', 'SUSPENDED', 80n * GB, expiresAt],
      ['EXPIRED', 'EXPIRED', 80n * GB, past],
      ['ACTIVE', 'ACTIVE', null, null],
    ] as const) {
      answer = {
        outcome: 'FOUND',
        panelRevision: '0'.repeat(64),
        status,
        usage: { usedBytes: GB, totalBytes, expiresAt: ends, lastSeen: UNSEEN },
        subscriptionUrl: null,
      };
      const username = `kept_${status.toLowerCase()}`;
      const result = await attach(
        body({
          username,
          confirmed: {
            panelRevision: revisions.get(panel),
            status,
            totalBytes: totalBytes?.toString() ?? null,
            expiresAt: ends?.toISOString() ?? null,
          },
        }),
      );
      expect(result).toMatchObject({ outcome: 'ATTACHED', state, hasLink: false });
      const [row] = await rows<Record<string, unknown>>(sql`
        SELECT state, expires_at, traffic_limit_bytes, subscription_url, auto_delete_legacy,
               nexa_deletion_clock(s,'TIME') AS due FROM services s
         WHERE provider_username = ${username}`);
      expect(row).toMatchObject({
        state,
        auto_delete_legacy: true,
        due: null,
        traffic_limit_bytes: totalBytes ?? 0n,
        subscription_url: null,
      });
    }
  });

  it('needs every permission, asks the panel nothing without them, and records the denial', async () => {
    const clerk = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'clerk-att', roleKeys: ['support'] }),
    );
    await expect(attach(body(), customer, tenantA, clerk)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
    expect(reads).toBe(0);
    expect(await written()).toEqual(nothing);
    expect(
      await rows(
        sql`SELECT 1 FROM audit_logs WHERE action = 'service.attach' AND result = 'DENIED'`,
      ),
    ).toHaveLength(1);
  });

  it('the database keeps an attachment free, paid and never refunded, whoever writes it', async () => {
    await attach();
    for (const change of [
      sql`total_amount = 5, subtotal_amount = 5`,
      sql`state = 'REFUNDED', refunded_at = now()`,
      sql`origin = 'STANDARD'`,
    ]) {
      await expect(
        ctx.container.database.db.execute(sql`UPDATE orders SET ${change}`),
      ).rejects.toThrow();
    }
  });

  it('is an ordinary service afterwards: the customer sees it and renews the chosen plan at its price', async () => {
    const created = await ctx.container.panels.create(tenantA, owner, {
      name: 'RP renew',
      providerType: 'rickpanel',
      baseUrl: 'https://rp-renew.example.test',
      credentials: { username: 'nexa', password: 'not-a-real-password' },
      activation: {},
      idempotencyKey: 'panel-attach-renew',
    });
    panel = created.view.panel.id;
    revisions.set(panel, configurationFingerprint(created.view));
    product = await newProduct();
    const result = await attach(body({ productId: product, panelId: panel }));
    if (result.outcome !== 'ATTACHED') throw new Error(result.outcome);
    const { items: services } = await ctx.container.provisioning.listForCustomer(tenantA, customer);
    expect(services.map((one) => one.id)).toEqual([result.serviceId]);
    const bot = (correlationId: string) => ({
      type: 'SYSTEM_JOB' as const,
      id: null,
      label: 'telegram-update:test',
      surface: 'TELEGRAM' as const,
      correlationId: correlationId as CorrelationId,
    });
    expect(
      await ctx.container.commercialActions.availableFor(tenantA, bot('offer'), services[0]!),
    ).toContain('RENEW');
    const { order } = await ctx.container.commercialActions.draft(
      tenantA,
      bot('renew-attached'),
      customer,
      { serviceId: result.serviceId, kind: 'RENEW', idempotencyKey: 'renew-attached' },
    );
    expect(order.totals.total.amountMinor).toBe(250_000n);
    expect(order.origin).toBe('STANDARD');
    // The attachment itself is in no list of sales.
    expect(SALE_ORDER_ORIGINS).toEqual(['STANDARD']);
  });

  /*
   * Production acceptance of v1.11.0: an account sold by the old bot was found on the panel and
   * refused, because the imported archive holds its name (`nexa_legacy_name_held_anywhere`).
   */
  describe('an account the old bot sold', () => {
    const OWNER_ID = '7000000301';
    const db = () => ctx.container.database.db;
    let rightful: UserId;
    let importer: string;
    const archived = (
      over: Partial<Parameters<typeof seedArchivedInvoice>[2]> = {},
      scope = tenantA,
    ) =>
      seedArchivedInvoice(db(), scope.tenantId as string, {
        key: 'ab12cd34',
        username: 'Existing_Ali7',
        owner: OWNER_ID,
        ...over,
      });
    const held = async () =>
      (
        await rows<{ held: boolean }>(
          sql`SELECT nexa_legacy_name_held_anywhere('existing_ali7') AS held`,
        )
      )[0]?.held;
    const refused = (reason: string) => ({ outcome: 'UNAVAILABLE', reason });

    beforeEach(async () => {
      importer = (
        await createAdmin(ctx.container, tenantA, { username: 'importer-a', roleKeys: ['owner'] })
      ).id;
      await seedFinishedImport(db(), tenantA.tenantId as string, importer, { rp1: panel });
      rightful = (await fx.customer({ telegramUserId: OWNER_ID })) as UserId;
    });

    it('is attached to its rightful customer, as it is on the panel, and linked to its invoice', async () => {
      await archived();
      expect(await held()).toBe(true);
      const result = await attach(body(), rightful);
      expect(result).toMatchObject({ outcome: 'ATTACHED', state: 'ACTIVE' });
      const [row] = await rows<Record<string, unknown>>(sql`
        SELECT s.provider_username, s.subscription_url, s.traffic_limit_bytes, s.traffic_used_bytes,
               s.product_id, s.source, s.source_ref, o.origin, o.source AS order_source,
               o.total_amount
          FROM services s JOIN orders o ON o.id = s.order_id`);
      expect(row).toMatchObject({
        provider_username: 'Existing_Ali7',
        subscription_url: LINK,
        traffic_limit_bytes: 80n * GB,
        traffic_used_bytes: 41n * GB,
        product_id: product,
        source: 'MIRZA',
        source_ref: 'invoice:ab12cd34',
        origin: 'SERVICE_ATTACHMENT',
        order_source: 'NEXA',
        total_amount: 0n,
      });
      for (const table of [
        'payments',
        'wallet_entries',
        'provisioning_operations',
        'order_cashback',
        'order_referral_commissions',
        'customer_notifications',
      ]) {
        expect(await count(table), table).toBe(0);
      }
      const [audit] = await rows<{ after: Record<string, unknown> }>(
        sql`SELECT after FROM audit_logs WHERE action = 'service.attach' AND result = 'SUCCESS'`,
      );
      expect(audit?.after['legacyInvoice']).toMatchObject({ invoiceKey: 'ab12cd34' });
      // The archive lets go of the name because a live service now carries its invoice.
      expect(await held()).toBe(false);
      expect(await attach(body(), rightful)).toEqual(refused('ALREADY_ATTACHED'));
    });

    it('is refused for anybody but the owner the archive names', async () => {
      await archived();
      expect(await attach()).toEqual(refused('LEGACY_OTHER_OWNER'));
      expect(await written()).toEqual(nothing);
      expect(await held()).toBe(true);
    });

    it('is refused while another customer’s live invoice claims the same name', async () => {
      await archived();
      await archived({ key: 'ef56ab78', owner: '7000000302', username: 'EXISTING_ali7' });
      expect(await attach(body(), rightful)).toEqual(refused('LEGACY_AMBIGUOUS'));
      expect(await written()).toEqual(nothing);
    });

    it('reads the newest revision of the invoice, and follows a change of owner', async () => {
      await archived({ owner: '7000000302' });
      await archived({ revision: 2 });
      expect(await attach(body(), rightful)).toMatchObject({ outcome: 'ATTACHED' });
    });

    it('is refused on a panel the import mapped to another one', async () => {
      const elsewhere = await newPanel(tenantA, 'https://rp-other.example.test');
      await archived();
      expect(await attach(body({ panelId: elsewhere }), rightful)).toEqual(
        refused('LEGACY_OTHER_PANEL'),
      );
      expect(await written()).toEqual(nothing);
    });

    it('is refused when another shop’s archive holds the name too, without saying so', async () => {
      await archived();
      const adminB = await createAdmin(ctx.container, tenantB, {
        username: 'importer-b',
        roleKeys: ['owner'],
      });
      await seedFinishedImport(db(), tenantB.tenantId as string, adminB.id);
      await archived({}, tenantB);
      expect(await attach(body(), rightful)).toEqual(refused('NAME_HELD'));
      expect(await written()).toEqual(nothing);
    });

    it('never tells a shop which other shop holds a name, whichever one it names', async () => {
      const adminB = await createAdmin(ctx.container, tenantB, {
        username: 'importer-b',
        roleKeys: ['owner'],
      });
      await seedFinishedImport(db(), tenantB.tenantId as string, adminB.id);
      await archived({}, tenantB);
      /** The question as the application's own role asks it, bound to `session`. */
      const ask = async (session: string | null, named: string) => {
        const client = await ctx.applicationDatabase.pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
            session ?? '',
          ]);
          const { rows: answers } = await client.query<{ held: boolean }>(
            'SELECT public.nexa_legacy_name_held_elsewhere($1, $2::uuid) AS held',
            ['existing_ali7', named],
          );
          return answers[0]?.held;
        } finally {
          await client.query('ROLLBACK');
          client.release();
        }
      };
      const [a, b] = [String(tenantA.tenantId), String(tenantB.tenantId)];
      expect(await ask(a, a)).toBe(true);
      // Naming the shop that holds it answers the same as naming any other.
      expect(await ask(a, b)).toBe(true);
      expect(await ask(a, ctx.container.ids.uuid())).toBe(true);
      expect(await ask(null, b)).toBe(true);
      // The holder itself reads its own archive, so its own name is left out.
      expect(await ask(b, b)).toBe(false);
    });

    it('is refused where this shop already has an ended service of that name', async () => {
      await archived();
      const ended = await fx.service({ customerId: rightful, panelId: panel, productId: product });
      await db().execute(
        sql`UPDATE services SET provider_username = 'existing_ali7', state = 'TERMINATED',
                   terminated_at = now() WHERE id = ${ended}`,
      );
      expect(await attach(body(), rightful)).toEqual(refused('SERVICE_ENDED'));
    });

    it('is attached once however many operators confirm it at once', async () => {
      await archived();
      const results = await Promise.all([
        attach(body(), rightful),
        attach(body(), rightful),
        attach(body(), customer),
      ]);
      expect(results.filter(({ outcome }) => outcome === 'ATTACHED')).toHaveLength(1);
      expect(await written()).toEqual({ orders: 1, services: 1, holds: 1 });
    });

    it('still writes nothing when the panel changed since the preview', async () => {
      await archived();
      answer = {
        ...(answer as Extract<ExistingPanelAccountRead, { outcome: 'FOUND' }>),
        status: 'DISABLED',
      };
      expect(await attach(body(), rightful)).toEqual({ outcome: 'CHANGED' });
      expect(await written()).toEqual(nothing);
    });

    describe('with a row in the review queue', () => {
      const candidate = async (state: 'OPEN' | 'KEPT_AS_HISTORY') => {
        const run = ctx.container.ids.uuid();
        const hash = 'a'.repeat(64);
        await db().execute(sql`
          INSERT INTO legacy_import_runs (id, tenant_id, mode, status, source_fingerprint,
            started_at, last_progress_at, finished_at)
          VALUES (${run}, ${tenantA.tenantId}, 'APPLY', 'COMPLETED', ${hash}, now(), now(), now())`);
        await db().execute(sql`
          INSERT INTO legacy_import_map (tenant_id, legacy_table, legacy_id, run_id, checksum,
            status, reason_code, review_state, created_at, updated_at)
          VALUES (${tenantA.tenantId}, 'invoice', 'ab12cd34', ${run}, ${hash}, 'MANUAL_REVIEW',
            'PROVIDER_MISSING', 'OPEN', now(), now())`);
        const decided = state === 'OPEN' ? null : importer;
        await db().execute(sql`
          INSERT INTO legacy_service_candidates (id, tenant_id, invoice_key, run_id,
            source_fingerprint, synthetic, invoice_checksum, outcome, blocker, evidence,
            evidence_hash, panel_code, archive_id, review_state, first_decided_at, updated_at,
            decided_by_admin_id, decided_at, decision_reason)
          SELECT ${ctx.container.ids.uuid()}, tenant_id, invoice_key, ${run}, ${hash}, true, ${hash},
                 'PROVIDER_MISSING', NULL, jsonb_build_object('mappedPanelId', ${panel}::text),
                 ${hash}, 'rp1', id, ${state}, now(), now(), ${decided}::uuid,
                 CASE WHEN ${decided}::uuid IS NULL THEN NULL ELSE now() END,
                 CASE WHEN ${decided}::uuid IS NULL THEN NULL ELSE 'synthetic' END
            FROM legacy_invoice_archive WHERE invoice_key = 'ab12cd34'`);
      };

      it('answers it, so the same account is never offered for adoption again', async () => {
        await archived();
        await candidate('OPEN');
        const result = await attach(body(), rightful);
        expect(result.outcome).toBe('ATTACHED');
        expect(
          await rows(sql`SELECT outcome, review_state, service_id FROM legacy_service_candidates`),
        ).toEqual([
          {
            outcome: 'ALREADY_ADOPTED',
            review_state: 'ADOPTED',
            service_id: (result as { serviceId: string }).serviceId,
          },
        ]);
        expect(
          await rows(sql`SELECT status, entity_type, entity_id FROM legacy_import_map`),
        ).toEqual([
          {
            status: 'IMPORTED',
            entity_type: 'SERVICE',
            entity_id: (result as { serviceId: string }).serviceId,
          },
        ]);
      });

      it('respects a person’s decision to keep it as history', async () => {
        await archived();
        await candidate('KEPT_AS_HISTORY');
        expect(await attach(body(), rightful)).toEqual(refused('LEGACY_REVIEW'));
      });
    });
  });
});
