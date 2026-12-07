import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API_PREFIX,
  APPEARANCE_ERROR_CODES,
  APPEARANCE_REVIEW_SESSION_HEADER,
  APPEARANCE_ROUTES,
  APPEARANCE_SLOTS,
  APPEARANCE_TEST_REPLY_PREFIX,
  BROADCAST_ROUTES,
  BROADCAST_EMOJI_USAGE_PAGE,
  appearanceDeliveryResponseSchema,
  broadcastEmojiUsageResponseSchema,
  AUTH_ROUTES,
  BOT_MENU_BUILDER_ROUTES,
  CONTROL_ERROR_CODES,
  CONTROL_ROUTES,
  DEFAULT_EXPLICIT_MAIN_MENU,
  SESSION_COOKIE_NAME,
  appearanceResponseSchema,
  appearanceSlotMutationResponseSchema,
  appearanceTestResponseSchema,
  botMenuBuilderResponseSchema,
  sessionResponseSchema,
  type BotInstanceId,
  type TenantContext,
} from '@nexa/contracts';
import { CATALOGUE_FA } from '@nexa/i18n';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { seed, SEED_IDS } from '../../apps/api/src/infrastructure/persistence/seed';
import { customerText } from '../support/customer-text';
import { appearanceFallbackText } from '../../apps/api/src/modules/commerce/messaging/application/appearance-render';
import {
  APPEARANCE_PROBE_BLOCK,
  TelegramCustomerMessenger,
} from '../../apps/api/src/modules/commerce/messaging/infrastructure/telegram-customer-messenger';
import {
  CachedAppearanceReader,
  DrizzleAppearanceRepository,
} from '../../apps/api/src/modules/control/appearance/infrastructure/drizzle-appearance.repository';
import { DrizzleOperationalConditionReader } from '../../apps/api/src/modules/platform/opslog/infrastructure/drizzle-operational-event.reader';
import {
  createApiApp,
  adminActorFor,
  createAdmin,
  migrateOnce,
  resetDatabase,
  tenantA,
  tenantB,
  testConfig,
  type SeededAdmin,
} from './harness';

/**
 * Premium UI end to end (`docs/premium-ui-audit.md`): the appearance slots over HTTP, the
 * test message through the real transport to a Telegram-shaped server, the verdict recorded
 * per bot, and the customer messenger decorating only after that verdict — through the real
 * repository, the real renderer and the real transport. What Telegram actually answers a bot
 * that may or may not use custom emoji is the operator acceptance's to prove.
 */

const ORIGIN = 'https://admin.example.test';
const OPERATOR_TELEGRAM_ID = '424242';
const ID = '5368324170671202286';
const BOT_A1 = SEED_IDS.botA1 as BotInstanceId;
const BOT_A2 = SEED_IDS.botA2 as BotInstanceId;
const BOT_B1 = SEED_IDS.botB1 as BotInstanceId;

interface Call {
  readonly method: string;
  readonly body: Record<string, unknown>;
}

describe('the bot appearance over HTTP and the messenger (Premium UI)', () => {
  let api: ApiApp;
  let telegram: Server;
  let calls: Call[];
  /** What the fake answers `sendMessage` with next: Telegram's own shapes. */
  let sendAnswer: { status: number; body: Record<string, unknown> };
  /** When set, decides each `sendMessage` answer in turn; cleared before every test. */
  let answerSend: (() => { status: number; body: Record<string, unknown> }) | null;
  let ownerB: SeededAdmin;
  let serveThumbnail = false;
  const thumbnailBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX3sAAAAASUVORK5CYII=',
    'base64',
  );

  const inject = (options: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(options as never);

  function answer(
    request: IncomingMessage,
    response: ServerResponse,
    body: Record<string, unknown>,
  ) {
    const method = (request.url ?? '').split('/').pop() ?? '';
    calls.push({ method, body });
    if (method === 'sendMessage') {
      const answered = answerSend === null ? sendAnswer : answerSend();
      response.writeHead(answered.status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(answered.body));
      return;
    }
    if (method === 'getCustomEmojiStickers') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          ok: true,
          result: [
            {
              custom_emoji_id: ID,
              ...(serveThumbnail
                ? { thumbnail: { file_id: 'static-fixture', width: 1, height: 1 } }
                : {}),
            },
          ],
        }),
      );
      return;
    }
    if (serveThumbnail && method === 'getFile') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          ok: true,
          result: { file_path: 'stickers/test-preview.png', file_size: thumbnailBytes.length },
        }),
      );
      return;
    }
    if (serveThumbnail && method === 'test-preview.png') {
      response.writeHead(200, { 'content-type': 'image/png' });
      response.end(thumbnailBytes);
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, result: true }));
  }

  beforeAll(async () => {
    telegram = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        answer(
          request,
          response,
          raw === ''
            ? {}
            : request.headers['content-type']?.startsWith('multipart/form-data')
              ? { multipart: raw }
              : (JSON.parse(raw) as Record<string, unknown>),
        );
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    const config = testConfig({
      WEB_ADMIN_ORIGINS: ORIGIN,
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
    });
    await migrateOnce(config.DATABASE_URL);
    api = await createApiApp(config);
  }, 120_000);

  afterAll(async () => {
    await api?.close();
    await new Promise<void>((resolve) => telegram.close(() => resolve()));
  });

  beforeEach(async () => {
    calls = [];
    sendAnswer = { status: 200, body: { ok: true, result: { message_id: 1 } } };
    answerSend = null;
    serveThumbnail = false;
    await resetDatabase(api.container.database.db);
    await seed(api.container.database.db, api.container.cipher);
    api.container.setInstallationTenant(tenantA.tenantId);
    await createAdmin(api.container, tenantA, {
      username: 'owner',
      password: 'the-owners-real-password',
      roleKeys: ['owner'],
      telegramUserId: OPERATOR_TELEGRAM_ID,
    });
    await createAdmin(api.container, tenantA, {
      username: 'unbound',
      password: 'the-unbound-password',
      roleKeys: ['owner'],
    });
    await createAdmin(api.container, tenantA, {
      username: 'observer',
      password: 'the-observer-password',
      roleKeys: ['observer'],
    });
    ownerB = await createAdmin(api.container, tenantB, {
      username: 'owner-b',
      password: 'the-other-owners-password',
      roleKeys: ['owner'],
      telegramUserId: '777',
    });
  });

  async function cookieFor(username: string, password: string): Promise<string> {
    const response = await inject({
      method: 'POST',
      url: `${API_PREFIX}${AUTH_ROUTES.login}`,
      headers: { origin: ORIGIN },
      payload: { username, password },
    });
    const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(
      String(response.headers['set-cookie'] ?? ''),
    );
    if (match === null) throw new Error(`No session for ${username}.`);
    return `${SESSION_COOKIE_NAME}=${match[1] as string}`;
  }

  const get = (path: string, cookie: string) =>
    inject({ method: 'GET', url: `${API_PREFIX}${path}`, headers: { cookie, origin: ORIGIN } });
  const post = (path: string, cookie: string, payload: unknown) =>
    inject({
      method: 'POST',
      url: `${API_PREFIX}${path}`,
      headers: { cookie, origin: ORIGIN },
      payload: payload as never,
    });
  const view = async (cookie: string) =>
    appearanceResponseSchema.parse((await get(APPEARANCE_ROUTES.view, cookie)).json());
  const save = (cookie: string, slot: string, body: Record<string, unknown>) =>
    post(APPEARANCE_ROUTES.slot(slot), cookie, {
      idempotencyKey: `save-${slot}-${String(body.expectedVersion)}-${String(body.customEmojiId)}-${String(body.enabled)}`,
      ...body,
    });

  /** The real messenger over the real appearance rows, as the container builds it. */
  function messenger(scope: TenantContext, iconSlot: 'success' | 'wallet' = 'success') {
    const db = api.container.database.db;
    const reader = new CachedAppearanceReader(
      new DrizzleAppearanceRepository(db),
      api.container.clock,
    );
    const built = new TelegramCustomerMessenger(
      api.container.templateResolver,
      api.container.botInstances,
      api.container.opsLog,
      new DrizzleOperationalConditionReader(db),
      api.container.config.TELEGRAM_API_BASE_URL,
      api.container.config.NOTIFICATION_SEND_TIMEOUT_MS,
      { keyboardFor: async () => [[{ text: 'کیف پول', iconSlot, style: 'success' }]] },
      reader,
    );
    return {
      send: (botInstanceId: BotInstanceId, showMenu = false) =>
        built.send(scope, {
          chatId: '9',
          botInstanceId,
          templateKey: 'bot.order.settled',
          values: {},
          ...(showMenu ? { keyboard: 'MAIN_MENU' as const } : {}),
        }),
    };
  }

  it('delivers selected unsaved appearances to the linked administrator without changing settings or eligibility', async () => {
    const cookie = await cookieFor('owner', 'the-owners-real-password');
    const before = await view(cookie);
    const session = sessionResponseSchema.parse((await get(AUTH_ROUTES.session, cookie)).json());
    const headers = {
      origin: ORIGIN,
      cookie,
      [APPEARANCE_REVIEW_SESSION_HEADER]: session.appearanceReviewSession,
    };
    const send = (payload: unknown, chosenHeaders = headers) =>
      inject({
        method: 'POST',
        url: `${API_PREFIX}${APPEARANCE_ROUTES.deliverPreview}`,
        headers: chosenHeaders,
        payload,
      });
    const label = {
      premium: 'خرید',
      ordinary: '⚡ خرید',
      customEmojiId: ID,
      buttonStyle: 'primary',
    };
    const inline = { kind: 'inline', rows: [[label]] };
    const request = {
      idempotencyKey: 'appearance-draft-inline-1',
      botInstanceId: BOT_A1,
      ordinary: false,
      preview: inline,
    };
    const replacement = await cookieFor('owner', 'the-owners-real-password');
    expect((await send(request, { ...headers, cookie: replacement })).statusCode).toBe(403);
    expect((await send({ ...request, botInstanceId: BOT_B1 })).statusCode).toBe(412);
    expect((await send({ ...request, chatId: '900' })).statusCode).toBe(400);
    expect(calls).toEqual([]);

    await api.container.database.db.execute(sql`
      UPDATE bot_instances SET keyboard_emoji_eligible = true WHERE id = ${BOT_A1}
    `);
    const first = await send(request);
    expect(appearanceDeliveryResponseSchema.parse(first.json())).toEqual({
      outcome: 'SENT',
      ordinary: false,
    });
    expect(calls[0]?.body).toMatchObject({
      chat_id: OPERATOR_TELEGRAM_ID,
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: 'خرید',
              icon_custom_emoji_id: ID,
              style: 'primary',
              copy_text: { text: expect.any(String) },
            },
          ],
        ],
      },
    });
    expect(JSON.stringify(calls[0])).not.toContain('callback_data');
    expect((await send(request)).json()).toEqual(first.json());
    expect((await send({ ...request, ordinary: true })).statusCode).toBe(409);
    expect(calls).toHaveLength(1);

    const reply = await send({
      ...request,
      idempotencyKey: 'appearance-draft-reply-1',
      ordinary: true,
      preview: { ...inline, kind: 'reply' },
    });
    expect(appearanceDeliveryResponseSchema.parse(reply.json())).toMatchObject({
      outcome: 'SENT',
      ordinary: true,
    });
    expect(calls[1]?.body).toMatchObject({
      reply_markup: {
        is_persistent: false,
        keyboard: [
          [
            {
              text: `${APPEARANCE_TEST_REPLY_PREFIX}⚡ خرید`,
              style: 'primary',
            },
          ],
        ],
      },
    });
    expect(JSON.stringify(calls[1])).not.toContain('icon_custom_emoji_id');

    const template = {
      kind: 'template',
      key: 'bot.start.welcome',
      body: `🎁 {firstName} {icon:${ID}:⚡}`,
    };
    const welcome = await send({
      ...request,
      idempotencyKey: 'appearance-draft-welcome-1',
      preview: template,
    });
    expect(appearanceDeliveryResponseSchema.parse(welcome.json())).toEqual({
      outcome: 'SENT',
      ordinary: true,
    });
    expect(calls[2]?.body.text).toContain('🎁 نمونه ⚡');
    expect(calls[2]?.body).not.toHaveProperty('entities');
    const caption = await send({
      ...request,
      idempotencyKey: 'appearance-draft-caption-1',
      preview: { ...template, caption: true },
    });
    expect(appearanceDeliveryResponseSchema.parse(caption.json())).toEqual({
      outcome: 'SENT',
      ordinary: true,
    });
    expect(calls[3]?.method).toBe('sendDocument');
    expect(calls[3]?.body.multipart).toContain('appearance-preview.txt');
    expect(calls[3]?.body.multipart).toContain('🎁 نمونه ⚡');
    const after = await view(cookie);
    expect(after.slots).toEqual(before.slots);
    expect(after.bots.find(({ id }) => id === BOT_A1)).toMatchObject({
      customEmojiTest: null,
      keyboardEmojiEligible: true,
    });
  });

  it('finds specific saved draft caption and button references after a full empty page with tenant isolation', async () => {
    const cookie = await cookieFor('owner', 'the-owners-real-password');
    await save(cookie, 'payment', { customEmojiId: ID, enabled: true, expectedVersion: null });
    const payload = {
      idempotencyKey: 'appearance-usage-draft-local-1',
      title: 'Visible draft',
      contentKind: 'PHOTO',
      body: `{icon:${ID}:⚡}`,
      buttons: [
        {
          label: 'Stored slot',
          action: 'CATALOG',
          appearanceSlot: 'payment',
          customEmojiId: '4996984691283199142',
        },
        { label: 'Stored id', url: 'https://example.test', customEmojiId: ID },
      ],
      audience: { version: 1 },
    } as const;
    const created = await post(BROADCAST_ROUTES.create, cookie, payload);
    expect(created.statusCode).toBe(201);
    const draftId = created.json().broadcast.id as string;
    await api.container.broadcasts.create(tenantB, adminActorFor(ownerB), {
      ...payload,
      idempotencyKey: 'appearance-usage-draft-foreign-1',
      title: 'Other tenant',
    });
    await api.container.database.db.execute(sql`
      INSERT INTO broadcasts (id, tenant_id, title, state, content_kind, body, buttons,
        audience_definition, audience_hash, version, created_at, updated_at)
      SELECT ('00000000-0000-7000-8000-' || lpad(serial::text, 12, '0'))::uuid,
        tenant_id, 'Other draft', 'DRAFT', 'TEXT', 'Nothing to match', '[]'::jsonb,
        audience_definition, audience_hash, 1, now(), now()
      FROM broadcasts CROSS JOIN generate_series(1, ${BROADCAST_EMOJI_USAGE_PAGE}) AS serial
      WHERE id = ${draftId}
    `);
    const url = `${BROADCAST_ROUTES.emojiUsage}?id=${ID}`;
    const first = broadcastEmojiUsageResponseSchema.parse((await get(url, cookie)).json());
    expect(first).toMatchObject({ drafts: [], next: expect.any(String) });
    expect(
      broadcastEmojiUsageResponseSchema.parse(
        (await get(`${url}&after=${first.next}`, cookie)).json(),
      ),
    ).toEqual({
      drafts: [
        {
          id: draftId,
          title: payload.title,
          body: 'CAPTION',
          buttons: [
            { index: 1, label: 'Stored slot' },
            { index: 2, label: 'Stored id' },
          ],
        },
      ],
      next: null,
    });
    expect((await get(`${BROADCAST_ROUTES.emojiUsage}?id=foo`, cookie)).statusCode).toBe(400);
    expect(calls).toEqual([]);
  });

  it('refuses all four appearance workbench writes when a different cookie replaces the reviewed session', async () => {
    const cookie = await cookieFor('owner', 'the-owners-real-password');
    // Same actor, tenant and permissions. Only the authenticated session changed.
    const replacement = await cookieFor('owner', 'the-owners-real-password');
    const session = sessionResponseSchema.parse((await get(AUTH_ROUTES.session, cookie)).json());
    const next = sessionResponseSchema.parse((await get(AUTH_ROUTES.session, replacement)).json());
    expect(next.admin.id).toBe(session.admin.id);
    expect(next.appearanceReviewSession).toMatch(/^[0-9a-f]{64}$/u);
    expect(session.appearanceReviewSession).toMatch(/^[0-9a-f]{64}$/u);
    expect(next.appearanceReviewSession).not.toBe(session.appearanceReviewSession);
    const { draft } = botMenuBuilderResponseSchema.parse(
      (await get(BOT_MENU_BUILDER_ROUTES.view, cookie)).json(),
    );

    const writes = [
      {
        method: 'POST',
        path: APPEARANCE_ROUTES.slot('payment'),
        body: { customEmojiId: ID, enabled: true, expectedVersion: null },
      },
      {
        method: 'POST',
        path: CONTROL_ROUTES.setting('bot.inline_buttons'),
        body: { value: { 'wallet.open': 'primary' }, expectedVersion: null },
      },
      {
        method: 'PUT',
        path: BOT_MENU_BUILDER_ROUTES.draft,
        body: {
          layout: {
            ...DEFAULT_EXPLICIT_MAIN_MENU,
            buttons: DEFAULT_EXPLICIT_MAIN_MENU.buttons.map((button) =>
              button.button === 'wallet' ? { ...button, style: 'danger' } : button,
            ),
          },
          expectedDraftVersion: draft.version,
          legacyBaselineVersion: draft.legacyBaselineVersion,
        },
      },
      {
        method: 'POST',
        path: CONTROL_ROUTES.template('bot.order.settled'),
        body: { body: 'پرداخت شما تأیید شد.', expectedVersion: null, expectedRevision: null },
      },
    ];
    for (const [index, { method, path, body }] of writes.entries()) {
      const request = (sessionCookie: string) =>
        inject({
          method,
          url: `${API_PREFIX}${path}`,
          headers: {
            origin: ORIGIN,
            cookie: sessionCookie,
            [APPEARANCE_REVIEW_SESSION_HEADER]: session.appearanceReviewSession,
          },
          payload: { ...body, idempotencyKey: `appearance-reviewed-session-${index}` },
        });
      const refused = await request(replacement);
      expect(refused.statusCode, path).toBe(403);
      expect(refused.json()).toMatchObject({
        error: { code: CONTROL_ERROR_CODES.APPEARANCE_REVIEW_SESSION_CHANGED },
      });
      const saved = await request(cookie);
      expect(saved.statusCode, `${path} ${saved.body}`).toBeLessThan(300);
      expect(saved.json()).toMatchObject({ changed: true });
    }
  });

  it('lists every slot as the catalogue fallback, saves one against its version, refuses a stale save, and resets it', async () => {
    const owner = await cookieFor('owner', 'the-owners-real-password');
    const before = await view(owner);
    expect(before.slots.map((slot) => slot.slot)).toEqual([...APPEARANCE_SLOTS]);
    expect(
      before.slots.every(
        (slot) => slot.customEmojiId === null && slot.enabled && slot.version === null,
      ),
    ).toBe(true);
    expect(before.bots.map((bot) => bot.id)).toEqual([BOT_A1, BOT_A2]);
    expect(before.bots.every((bot) => bot.customEmojiTest === null)).toBe(true);
    expect(before.operatorTelegramBound).toBe(true);

    const saved = appearanceSlotMutationResponseSchema.parse(
      (
        await save(owner, 'payment', { customEmojiId: ID, enabled: true, expectedVersion: null })
      ).json(),
    );
    expect(saved).toMatchObject({
      changed: true,
      slot: { slot: 'payment', customEmojiId: ID, version: 1 },
    });
    // Saved again unchanged: no change, no version bump.
    const again = appearanceSlotMutationResponseSchema.parse(
      (
        await save(owner, 'payment', { customEmojiId: ID, enabled: true, expectedVersion: 1 })
      ).json(),
    );
    expect(again).toMatchObject({ changed: false, slot: { version: 1 } });
    // A save built on the version before the last one is a conflict, never an overwrite.
    const stale = await save(owner, 'payment', {
      customEmojiId: '1',
      enabled: false,
      expectedVersion: null,
    });
    expect(stale.statusCode).toBe(409);
    expect((stale.json() as { error: { code: string } }).error.code).toBe(
      CONTROL_ERROR_CODES.VERSION_CONFLICT,
    );
    // A malformed id is refused at the schema.
    expect(
      (await save(owner, 'payment', { customEmojiId: '<b>', enabled: true, expectedVersion: 1 }))
        .statusCode,
    ).toBe(400);
    // An unknown slot is not found.
    expect(
      (await save(owner, 'sparkle', { customEmojiId: ID, enabled: true, expectedVersion: null }))
        .statusCode,
    ).toBe(404);

    // A reset built on a stale read is a conflict, never the deletion of a newer row.
    const staleReset = await post(APPEARANCE_ROUTES.slotReset('payment'), owner, {
      idempotencyKey: 'reset-payment-stale',
      expectedVersion: null,
    });
    expect(staleReset.statusCode).toBe(409);
    expect((await view(owner)).slots.find((slot) => slot.slot === 'payment')?.customEmojiId).toBe(
      ID,
    );
    const reset = appearanceSlotMutationResponseSchema.parse(
      (
        await post(APPEARANCE_ROUTES.slotReset('payment'), owner, {
          idempotencyKey: 'reset-payment-1',
          expectedVersion: 1,
        })
      ).json(),
    );
    expect(reset).toMatchObject({ changed: true, slot: { customEmojiId: null, version: null } });
    const audited = (await api.container.database.db.execute(
      sql`SELECT action FROM audit_logs WHERE entity_type = 'AppearanceSlot' ORDER BY occurred_at`,
    )) as unknown as { rows: { action: string }[] };
    expect(audited.rows.map((row) => row.action)).toEqual([
      'appearance.slot.set',
      'appearance.slot.reset',
    ]);
  });

  it('lets the second of two first saves lose at the insert, and a stale update or delete miss', async () => {
    const repository = new DrizzleAppearanceRepository(api.container.database.db);
    const now = api.container.clock.now();
    const fields = {
      slot: 'payment' as const,
      customEmojiId: ID,
      enabled: true,
      now,
      updatedByAdminId: null,
    };
    const first = await repository.insertSlot(
      tenantA,
      { id: api.container.ids.uuid(), ...fields },
      undefined,
    );
    expect(first?.version).toBe(1);
    // The row that did not exist locked nothing: the second first-save meets the first here.
    expect(
      await repository.insertSlot(
        tenantA,
        { id: api.container.ids.uuid(), ...fields, customEmojiId: '1' },
        undefined,
      ),
    ).toBeNull();
    expect((await repository.findSlot(tenantA, 'payment'))?.customEmojiId).toBe(ID);
    expect(
      await repository.updateSlot(
        tenantA,
        { ...fields, expectedVersion: 2, customEmojiId: '1' },
        undefined,
      ),
    ).toBeNull();
    expect(
      (
        await repository.updateSlot(
          tenantA,
          { ...fields, expectedVersion: 1, customEmojiId: '1' },
          undefined,
        )
      )?.version,
    ).toBe(2);
    expect(await repository.deleteSlot(tenantA, 'payment', 1, undefined)).toBe(false);
    expect(await repository.deleteSlot(tenantA, 'payment', 2, undefined)).toBe(true);
  });

  it('closes a bot’s refused-decoration condition when the last custom emoji is removed', async () => {
    const owner = await cookieFor('owner', 'the-owners-real-password');
    const saved = appearanceSlotMutationResponseSchema.parse(
      (
        await save(owner, 'success', { customEmojiId: ID, enabled: true, expectedVersion: null })
      ).json(),
    );
    await post(APPEARANCE_ROUTES.test, owner, {
      idempotencyKey: 'test-a1-open',
      botInstanceId: BOT_A1,
    });
    // A customer message: decorated and refused, then accepted plain — the condition opens.
    let sends = 0;
    answerSend = () => {
      sends += 1;
      return sends === 1
        ? {
            status: 400,
            body: { ok: false, error_code: 400, description: 'Bad Request: CUSTOM_EMOJI_INVALID' },
          }
        : { status: 200, body: { ok: true, result: { message_id: 3 } } };
    };
    await messenger(tenantA).send(BOT_A1);
    const open = async () =>
      (
        (await api.container.database.db.execute(
          sql`SELECT resolved_at FROM operational_events WHERE code = 'telegram.appearance_decoration_failed' AND dedupe_key = ${`telegram.appearance_decoration_failed:${BOT_A1}`}`,
        )) as unknown as { rows: { resolved_at: Date | null }[] }
      ).rows;
    expect((await open()).map((row) => row.resolved_at)).toEqual([null]);
    // Nothing left to test: the probe refuses, so the reset is what closes the condition.
    await post(APPEARANCE_ROUTES.slotReset('success'), owner, {
      idempotencyKey: 'reset-success-last',
      expectedVersion: saved.slot.version,
    });
    expect((await open())[0]?.resolved_at).not.toBeNull();
  });

  it('charges settings.view for the read and settings.edit for every write', async () => {
    const observer = await cookieFor('observer', 'the-observer-password');
    expect((await get(APPEARANCE_ROUTES.view, observer)).statusCode).toBe(200);
    expect(
      (await save(observer, 'payment', { customEmojiId: ID, enabled: true, expectedVersion: null }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await post(APPEARANCE_ROUTES.test, observer, {
          idempotencyKey: 'test-observer-1',
          botInstanceId: BOT_A1,
        })
      ).statusCode,
    ).toBe(403);
  });

  it('keeps one tenant’s slots and bots from another, and refuses a test through another tenant’s bot', async () => {
    const ownerA = await cookieFor('owner', 'the-owners-real-password');
    await save(ownerA, 'payment', { customEmojiId: ID, enabled: true, expectedVersion: null });
    // The HTTP session belongs to the installation tenant; tenant B is read through the
    // same service the controller calls, as its own administrator.
    const seenByB = await api.container.appearance.view(tenantB, adminActorFor(ownerB));
    expect(seenByB.slots.find((slot) => slot.slot === 'payment')?.customEmojiId).toBeNull();
    expect(seenByB.bots.map((bot) => bot.id)).toEqual([BOT_B1]);
    const crossed = await post(APPEARANCE_ROUTES.test, ownerA, {
      idempotencyKey: 'test-cross-1',
      botInstanceId: BOT_B1,
    });
    expect(crossed.statusCode).toBe(412);
    expect((crossed.json() as { error: { code: string } }).error.code).toBe(
      APPEARANCE_ERROR_CODES.BOT_NOT_ACTIVE,
    );
    expect(calls.filter((call) => call.method === 'sendMessage')).toHaveLength(0);
  });

  it('checks only this tenant’s keyboard emoji IDs without messaging or recording eligibility', async () => {
    const unbound = await cookieFor('unbound', 'the-unbound-password');
    const missing = '5368324170671202290';
    const saved = await post(CONTROL_ROUTES.setting('bot.inline_button_icons'), unbound, {
      idempotencyKey: 'raw-keyboard-config',
      value: { main_menu: ID, 'wallet.open': missing },
      expectedVersion: null,
    });
    expect(saved.statusCode).toBe(201);
    expect(await view(unbound)).toMatchObject({
      operatorTelegramBound: false,
      hasKeyboardEmojiIds: true,
    });
    expect(await api.container.appearance.view(tenantB, adminActorFor(ownerB))).not.toHaveProperty(
      'hasKeyboardEmojiIds',
    );

    const payload = {
      idempotencyKey: 'raw-keyboard-test',
      botInstanceId: BOT_A1,
      verifyEmojiIds: true,
    };
    const result = await post(APPEARANCE_ROUTES.test, unbound, payload);
    expect(result.statusCode).toBe(201);
    expect(appearanceTestResponseSchema.parse(result.json())).toMatchObject({
      bot: { id: BOT_A1, customEmojiTest: null },
      decoratedSlots: 0,
      emojiIdCheck: {
        status: 'CHECKED',
        keyboardIdsOnly: true,
        missingSlots: [],
        missingButtonIds: [missing],
      },
    });
    expect((await post(APPEARANCE_ROUTES.test, unbound, payload)).json()).toEqual(result.json());
    expect((await view(unbound)).bots.find((bot) => bot.id === BOT_A1)?.customEmojiTest).toBeNull();
    expect(calls).toEqual([
      { method: 'getCustomEmojiStickers', body: { custom_emoji_ids: [ID, missing] } },
    ]);
  });

  it('proxies only this tenant’s saved thumbnails and reuses a bounded cached response', async () => {
    const cookie = await cookieFor('owner', 'the-owners-real-password');
    const entries = [
      ...Array.from({ length: 499 }, (_, i) => ({ id: String(i), name: 'قدیمی', fallback: '⚡' })),
      { id: ID, name: 'نمونه', fallback: '⚡️' },
    ];
    const saved = await post(CONTROL_ROUTES.setting('bot.custom_emoji_library'), cookie, {
      expectedVersion: null,
      idempotencyKey: 'appearance-thumb-settings',
      value: entries,
    });
    expect(saved.statusCode).toBeLessThan(300);
    expect(calls).toEqual([]);
    const overCapacity = await post(CONTROL_ROUTES.setting('bot.custom_emoji_library'), cookie, {
      expectedVersion: 1,
      idempotencyKey: 'appearance-thumb-over-capacity',
      value: [...entries, { id: '499', name: 'اضافی', fallback: '⚡' }],
    });
    expect(overCapacity.statusCode).toBe(400);
    serveThumbnail = true;
    const request = { ids: [ID, '4996984691283199142'] };
    const first = await post(APPEARANCE_ROUTES.previews, cookie, request);
    expect(first.json()).toEqual({
      previews: [
        {
          id: ID,
          mimeType: 'image/png',
          contentBase64: thumbnailBytes.toString('base64'),
        },
      ],
    });
    expect(first.body).not.toContain('static-fixture');
    expect(first.body).not.toContain('test-preview.png');
    expect((await post(APPEARANCE_ROUTES.previews, cookie, request)).json()).toEqual(first.json());
    expect(
      await api.container.appearance.previewEmoji(tenantB, adminActorFor(ownerB), request),
    ).toEqual({ previews: [] });
    expect(calls.map(({ method }) => method)).toEqual([
      'getCustomEmojiStickers',
      'getFile',
      'test-preview.png',
    ]);
    expect(calls[0]?.body).toEqual({ custom_emoji_ids: [ID] });
  });

  it('validates payment icon ids and makes them available to the keyboard probe', async () => {
    const owner = await cookieFor('unbound', 'the-unbound-password');
    const path = CONTROL_ROUTES.setting('bot.payment_method_appearance');
    const key = 'payment-appearance';
    expect(
      (
        await post(path, owner, {
          idempotencyKey: key,
          expectedVersion: null,
          value: { TETRAPAY: { customEmojiId: 32 } },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await post(path, owner, {
          idempotencyKey: key,
          expectedVersion: null,
          value: {
            TETRAPAY: { customEmojiId: ID, buttonStyle: 'success' },
            TELEGRAM_STARS: { customEmojiId: null, buttonStyle: 'default' },
          },
        })
      ).statusCode,
    ).toBe(201);

    const verification = await post(APPEARANCE_ROUTES.test, owner, {
      idempotencyKey: 'payment-keyboard-ids',
      botInstanceId: BOT_A1,
      verifyEmojiIds: true,
    });
    expect(verification.statusCode).toBe(201);
    expect(calls).toEqual([{ method: 'getCustomEmojiStickers', body: { custom_emoji_ids: [ID] } }]);
    expect(await api.container.appearance.view(tenantB, adminActorFor(ownerB))).not.toHaveProperty(
      'hasKeyboardEmojiIds',
    );
  });

  it('uses a library entry to test text eligibility without assigning an appearance slot', async () => {
    const owner = await cookieFor('owner', 'the-owners-real-password');
    const saved = await post(CONTROL_ROUTES.setting('bot.custom_emoji_library'), owner, {
      idempotencyKey: 'appearance-library-id',
      expectedVersion: null,
      value: [{ id: ID, name: 'جشن', fallback: '🎉' }],
    });
    expect(saved.statusCode).toBe(201);
    expect(await view(owner)).toMatchObject({ hasLibraryEmoji: true, hasKeyboardEmojiIds: true });
    expect(await api.container.appearance.view(tenantB, adminActorFor(ownerB))).not.toHaveProperty(
      'hasLibraryEmoji',
    );

    const unbound = await cookieFor('unbound', 'the-unbound-password');
    const lookup = await post(APPEARANCE_ROUTES.test, unbound, {
      idempotencyKey: 'appearance-library-lookup',
      botInstanceId: BOT_A1,
      verifyEmojiIds: true,
    });
    expect(lookup.statusCode).toBe(201);
    expect(appearanceTestResponseSchema.parse(lookup.json())).toMatchObject({
      bot: { id: BOT_A1, customEmojiTest: null },
      emojiIdCheck: { status: 'CHECKED', keyboardIdsOnly: true },
    });
    expect(calls).toEqual([{ method: 'getCustomEmojiStickers', body: { custom_emoji_ids: [ID] } }]);

    const result = await post(APPEARANCE_ROUTES.test, owner, {
      idempotencyKey: 'appearance-library-probe',
      botInstanceId: BOT_A1,
    });
    expect(result.statusCode).toBe(201);
    expect(appearanceTestResponseSchema.parse(result.json())).toMatchObject({
      bot: { id: BOT_A1, customEmojiTest: { outcome: 'SENT' } },
      decoratedSlots: 1,
    });
    expect(calls.find(({ method }) => method === 'sendMessage')?.body).toMatchObject({
      entities: [{ custom_emoji_id: ID, length: 2 }],
    });
  });

  it('requires an echoed keyboard icon, preserves the text verdict and scopes the proof to one bot', async () => {
    const owner = await cookieFor('owner', 'the-owners-real-password');
    const unbound = await cookieFor('unbound', 'the-unbound-password');
    await save(owner, 'success', { customEmojiId: ID, enabled: true, expectedVersion: null });
    const probe = { botInstanceId: BOT_A1, keyboardProbe: true };

    const blocked = await post(APPEARANCE_ROUTES.test, unbound, {
      ...probe,
      idempotencyKey: 'keyboard-unbound',
    });
    expect(blocked.statusCode).toBe(412);
    expect(calls).toEqual([]);

    const stripped = await post(APPEARANCE_ROUTES.test, owner, {
      ...probe,
      idempotencyKey: 'keyboard-stripped',
    });
    expect(appearanceTestResponseSchema.parse(stripped.json())).toMatchObject({
      keyboardProbe: 'UNCONFIRMED',
    });
    expect((await view(owner)).bots[0]).not.toHaveProperty('keyboardEmojiEligible');

    answerSend = () => ({
      status: 200,
      body: { ok: true, result: { message_id: 3, reply_markup: calls.at(-1)?.body.reply_markup } },
    });
    const payload = { ...probe, idempotencyKey: 'keyboard-confirmed' };
    const verified = await post(APPEARANCE_ROUTES.test, owner, payload);
    expect(appearanceTestResponseSchema.parse(verified.json())).toMatchObject({
      bot: { id: BOT_A1, customEmojiTest: null, keyboardEmojiEligible: true },
      keyboardProbe: 'VERIFIED',
      decoratedSlots: 0,
    });
    expect((await post(APPEARANCE_ROUTES.test, owner, payload)).json()).toEqual(verified.json());
    expect(calls).toHaveLength(2);
    expect(calls.at(-1)?.body).toMatchObject({
      chat_id: OPERATOR_TELEGRAM_ID,
      reply_markup: {
        inline_keyboard: [[{ icon_custom_emoji_id: ID, copy_text: { text: expect.any(String) } }]],
      },
    });
    expect(calls.at(-1)?.body).not.toHaveProperty('entities');

    const fresh = messenger(tenantA);
    await fresh.send(BOT_A1, true);
    const accepted = calls.at(-1)?.body;
    expect(accepted).toMatchObject({
      reply_markup: {
        keyboard: [[{ text: 'کیف پول', style: 'success', icon_custom_emoji_id: ID }]],
      },
    });
    expect(accepted).not.toHaveProperty('entities');
    await api.container.database.db.execute(
      sql`UPDATE bot_instances SET status = 'ACTIVE' WHERE id = ${BOT_A2}`,
    );
    expect(await fresh.send(BOT_A2, true)).toMatchObject({ outcome: 'DELIVERED' });
    expect(calls.at(-1)?.body).toMatchObject({
      reply_markup: { keyboard: [[{ text: 'کیف پول', style: 'success' }]] },
    });
    expect(JSON.stringify(calls.at(-1)?.body)).not.toContain('icon_custom_emoji_id');
    expect(
      (await api.container.appearance.view(tenantB, adminActorFor(ownerB))).bots[0],
    ).not.toHaveProperty('keyboardEmojiEligible');
  });

  it('turns off a definitively denied keyboard icon after a successful plain retry without disabling text emoji', async () => {
    const owner = await cookieFor('owner', 'the-owners-real-password');
    // Use distinct slots so this send carries a custom button icon with an ordinary text body.
    await save(owner, 'success', { customEmojiId: ID, enabled: true, expectedVersion: null });
    const tested = await post(APPEARANCE_ROUTES.test, owner, {
      botInstanceId: BOT_A1,
      idempotencyKey: 'text-test-accepted',
    });
    expect(appearanceTestResponseSchema.parse(tested.json()).bot.customEmojiTest?.outcome).toBe(
      'SENT',
    );
    answerSend = () => ({
      status: 200,
      body: { ok: true, result: { message_id: 3, reply_markup: calls.at(-1)?.body.reply_markup } },
    });
    const keyboard = await post(APPEARANCE_ROUTES.test, owner, {
      botInstanceId: BOT_A1,
      keyboardProbe: true,
      idempotencyKey: 'keyboard-test-accepted',
    });
    expect(appearanceTestResponseSchema.parse(keyboard.json()).keyboardProbe).toBe('VERIFIED');
    await save(owner, 'success', { customEmojiId: null, enabled: true, expectedVersion: 1 });
    await save(owner, 'wallet', { customEmojiId: ID, enabled: true, expectedVersion: null });
    calls = [];
    answerSend = () =>
      JSON.stringify(calls.at(-1)?.body).includes('icon_custom_emoji_id')
        ? {
            status: 400,
            body: { ok: false, error_code: 400, description: 'Bad Request: CUSTOM_EMOJI_INVALID' },
          }
        : { status: 200, body: { ok: true, result: { message_id: 4 } } };
    const fresh = messenger(tenantA, 'wallet');
    expect(await fresh.send(BOT_A1, true)).toMatchObject({ outcome: 'DELIVERED' });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.body).toMatchObject({
      reply_markup: { keyboard: [[{ icon_custom_emoji_id: ID }]] },
    });
    expect(calls[1]?.body).toMatchObject({
      reply_markup: { keyboard: [[{ text: 'کیف پول', style: 'success' }]] },
    });
    expect(JSON.stringify(calls[1]?.body)).not.toContain('icon_custom_emoji_id');
    await fresh.send(BOT_A1, true);
    expect(calls).toHaveLength(3);
    const first = (await view(owner)).bots[0];
    expect(first).toMatchObject({
      customEmojiTest: { outcome: 'SENT' },
      keyboardEmojiEligible: false,
    });
  });

  it('sends a real decorated test to the operator’s own chat, records Telegram’s answer on THAT bot, and only then decorates', async () => {
    const owner = await cookieFor('owner', 'the-owners-real-password');
    // Nothing configured: the test would prove nothing, and is refused before a request.
    const nothing = await post(APPEARANCE_ROUTES.test, owner, {
      idempotencyKey: 'test-nothing-1',
      botInstanceId: BOT_A1,
    });
    expect(nothing.statusCode).toBe(412);
    expect((nothing.json() as { error: { code: string } }).error.code).toBe(
      APPEARANCE_ERROR_CODES.NOTHING_TO_TEST,
    );

    // `success` is what `bot.order.settled` names; `payment` is configured but switched OFF.
    await save(owner, 'success', { customEmojiId: ID, enabled: true, expectedVersion: null });
    await save(owner, 'payment', { customEmojiId: '77', enabled: false, expectedVersion: null });

    // Before any test: the messenger decorates nothing for either bot.
    const send = messenger(tenantA);
    await send.send(BOT_A1);
    const untested = calls.filter((call) => call.method === 'sendMessage').at(-1);
    expect(untested?.body['text']).toBe(customerText(CATALOGUE_FA['bot.order.settled']));
    expect(untested?.body).not.toHaveProperty('entities');

    // An administrator with no Telegram bound has nowhere to receive the test.
    const unbound = await cookieFor('unbound', 'the-unbound-password');
    const noChat = await post(APPEARANCE_ROUTES.test, unbound, {
      idempotencyKey: 'test-unbound-1',
      botInstanceId: BOT_A1,
    });
    expect(noChat.statusCode).toBe(412);
    expect((noChat.json() as { error: { code: string } }).error.code).toBe(
      APPEARANCE_ERROR_CODES.ADMIN_NOT_BOUND,
    );

    calls = [];
    const tested = appearanceTestResponseSchema.parse(
      (
        await post(APPEARANCE_ROUTES.test, owner, {
          idempotencyKey: 'test-a1-1',
          botInstanceId: BOT_A1,
        })
      ).json(),
    );
    expect(tested.bot.customEmojiTest).toMatchObject({ outcome: 'SENT', errorCode: null });
    // The one decorated slot: `payment` is switched off and stays the fallback.
    expect(tested.decoratedSlots).toBe(1);
    const probe = calls.find((call) => call.method === 'sendMessage');
    expect(probe?.body['chat_id']).toBe(OPERATOR_TELEGRAM_ID);
    // The editable copy as fallback, then the fixed block naming every slot.
    expect(probe?.body['text']).toBe(
      `${appearanceFallbackText(CATALOGUE_FA['bot.appearance.test_message'])}\n\n${appearanceFallbackText(APPEARANCE_PROBE_BLOCK)}`,
    );
    const entities = probe?.body['entities'] as {
      offset: number;
      length: number;
      custom_emoji_id: string;
    }[];
    expect(entities).toHaveLength(1);
    expect(entities[0]?.custom_emoji_id).toBe(ID);
    expect(
      String(probe?.body['text']).slice(
        entities[0]!.offset,
        entities[0]!.offset + entities[0]!.length,
      ),
    ).toBe('✅');
    // A replay answers the recorded result and sends nothing again.
    const replayed = await post(APPEARANCE_ROUTES.test, owner, {
      idempotencyKey: 'test-a1-1',
      botInstanceId: BOT_A1,
    });
    expect(replayed.statusCode).toBe(201);
    expect(calls.filter((call) => call.method === 'sendMessage')).toHaveLength(1);

    // Now the tested bot decorates; its untested sibling still does not (bot isolation).
    await api.container.database.db.execute(
      sql`UPDATE bot_instances SET status = 'ACTIVE' WHERE id = ${BOT_A2}`,
    );
    calls = [];
    const fresh = messenger(tenantA);
    await fresh.send(BOT_A1);
    await fresh.send(BOT_A2);
    const [decorated, plain] = calls.filter((call) => call.method === 'sendMessage');
    expect(decorated?.body['entities']).toEqual([
      // Offset 1: the line starts with the RIGHT-TO-LEFT MARK (B2), then the emoji it decorates.
      { type: 'custom_emoji', offset: 1, length: 1, custom_emoji_id: ID },
    ]);
    expect(String(decorated?.body['text']).startsWith('\u200F✅')).toBe(true);
    expect(String(decorated?.body['text'])).toBe(customerText(CATALOGUE_FA['bot.order.settled']));
    expect(plain?.body['text']).toBe(decorated?.body['text']);
    expect(plain?.body).not.toHaveProperty('entities');
  });

  it('records a refusal as the bot’s verdict, keeps decoration off, and never rewrites a tenant’s own body', async () => {
    const owner = await cookieFor('owner', 'the-owners-real-password');
    await save(owner, 'success', { customEmojiId: ID, enabled: true, expectedVersion: null });
    sendAnswer = {
      status: 400,
      body: { ok: false, error_code: 400, description: 'Bad Request: CUSTOM_EMOJI_INVALID' },
    };
    const rejected = appearanceTestResponseSchema.parse(
      (
        await post(APPEARANCE_ROUTES.test, owner, {
          idempotencyKey: 'test-a1-rejected',
          botInstanceId: BOT_A1,
        })
      ).json(),
    );
    expect(rejected.bot.customEmojiTest).toMatchObject({
      outcome: 'REJECTED',
      errorCode: 'appearance.custom_emoji_refused',
    });
    const stored = (await api.container.database.db.execute(
      sql`SELECT custom_emoji_test_outcome AS outcome, custom_emoji_test_error_code AS code FROM bot_instances WHERE id = ${BOT_A1}`,
    )) as unknown as { rows: { outcome: string; code: string }[] };
    expect(stored.rows[0]).toEqual({
      outcome: 'REJECTED',
      code: 'appearance.custom_emoji_refused',
    });

    sendAnswer = { status: 200, body: { ok: true, result: { message_id: 2 } } };
    calls = [];
    await messenger(tenantA).send(BOT_A1);
    expect(calls.at(-1)?.body).not.toHaveProperty('entities');

    // Accepted on the next test: the verdict moves to SENT.
    const accepted = appearanceTestResponseSchema.parse(
      (
        await post(APPEARANCE_ROUTES.test, owner, {
          idempotencyKey: 'test-a1-accepted',
          botInstanceId: BOT_A1,
        })
      ).json(),
    );
    expect(accepted.bot.customEmojiTest?.outcome).toBe('SENT');

    // A tenant-authored body with no marker is sent exactly as written — no emoji, no entity —
    // even though the bot is eligible and the slot is configured.
    const custom = 'پرداخت شما تأیید شد. سپاس.';
    const overridden = await inject({
      method: 'POST',
      url: `${API_PREFIX}${CONTROL_ROUTES.template('bot.order.settled')}`,
      headers: { cookie: owner, origin: ORIGIN },
      payload: {
        idempotencyKey: 'override-settled-1',
        body: custom,
        expectedVersion: null,
        expectedRevision: null,
      },
    });
    expect(overridden.statusCode).toBeLessThan(300);
    calls = [];
    await messenger(tenantA).send(BOT_A1);
    const sent = calls.at(-1);
    expect(sent?.body['text']).toBe(custom);
    expect(sent?.body).not.toHaveProperty('entities');
    // And a preview of the DEFAULT body shows the fallback emoji, never the marker.
    const preview = await inject({
      method: 'POST',
      url: `${API_PREFIX}${CONTROL_ROUTES.templatePreview('bot.order.settled')}`,
      headers: { cookie: owner, origin: ORIGIN },
      payload: { body: CATALOGUE_FA['bot.order.settled'], values: {} },
    });
    expect((preview.json() as { rendered: string }).rendered).toBe(
      appearanceFallbackText(CATALOGUE_FA['bot.order.settled']),
    );
  });
});
