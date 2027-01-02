import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_PREFIX,
  AUTH_ROUTES,
  RICKPANEL_SUPPORT_ROUTES,
  SESSION_COOKIE_NAME,
  SUPPORT_OPS_ROUTES,
  SUPPORT_OPS_SETTING_KEYS,
  affectedListSchema,
  aliasListSchema,
  followupViewSchema,
  instructionListSchema,
  opsOverviewSchema,
  opsReplySchema,
  opsReportSchema,
  opsSimulationResultSchema,
  opsWhySchema,
  rickpanelTicketListSchema,
  type OpsSimulation,
} from '@nexa/contracts';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { seed } from '../../apps/api/src/infrastructure/persistence/seed';
import {
  adminActorFor,
  createApiApp,
  createAdmin,
  migrateOnce,
  resetDatabase,
  tenantA,
  tenantB,
  testConfig,
  type SeededAdmin,
} from './harness';

/** The administrator surface over HTTP: shapes, permissions, store isolation and no side effects. */
const ORIGIN = 'https://admin.example.test';
const MISSING = '01900000-0000-7000-8000-0000000000ff';

describe('support operations HTTP surface', () => {
  let api: ApiApp;
  let owner: string;
  let support: string;
  let sales: string;
  let foreign: string;
  let ownerAdmin: SeededAdmin;
  let n = 0;
  const key = () => `ops-http-${String((n += 1))}`;
  const inject = (options: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(options as never);
  const get = (path: string, cookie = owner) =>
    inject({ method: 'GET', url: `${API_PREFIX}${path}`, headers: { cookie, origin: ORIGIN } });
  const post = (path: string, payload: unknown, cookie = owner) =>
    inject({
      method: 'POST',
      url: `${API_PREFIX}${path}`,
      headers: { cookie, origin: ORIGIN },
      payload,
    });

  beforeAll(async () => {
    const config = testConfig({ WEB_ADMIN_ORIGINS: ORIGIN });
    await migrateOnce(config.DATABASE_URL);
    api = await createApiApp(config);
  }, 120_000);
  afterAll(async () => {
    await api?.close();
  });
  async function cookieFor(username: string): Promise<string> {
    const response = await inject({
      method: 'POST',
      url: `${API_PREFIX}${AUTH_ROUTES.login}`,
      headers: { origin: ORIGIN },
      payload: { username, password: `the-${username}-password` },
    });
    const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(
      String(response.headers['set-cookie'] ?? ''),
    );
    if (match === null) throw new Error(`No session cookie for ${username}: ${response.body}`);
    return `${SESSION_COOKIE_NAME}=${match[1] as string}`;
  }
  beforeEach(async () => {
    const { container } = api;
    await resetDatabase(container.database.db);
    await seed(container.database.db, container.cipher);
    container.setInstallationTenant(tenantA.tenantId);
    const make = (username: string, role: string, scope = tenantA) =>
      createAdmin(container, scope, {
        username,
        password: `the-${username}-password`,
        roleKeys: [role],
      });
    ownerAdmin = await make('owner', 'owner');
    await make('support', 'support');
    await make('sales', 'sales');
    await make('foreign', 'owner', tenantB);
    owner = await cookieFor('owner');
    support = await cookieFor('support');
    sales = await cookieFor('sales');
    container.setInstallationTenant(tenantB.tenantId);
    foreign = await cookieFor('foreign');
    container.setInstallationTenant(tenantA.tenantId);
    const current = await container.settingsService.get(
      tenantA,
      adminActorFor(ownerAdmin),
      'support.ai.admin_chat_enabled' as never,
    );
    await container.settingsService.set(tenantA, adminActorFor(ownerAdmin), {
      key: 'support.ai.admin_chat_enabled',
      value: true,
      expectedVersion: current.version,
      idempotencyKey: key(),
    } as never);
    const ai = await container.supportAiConfig.view(tenantA as never, adminActorFor(ownerAdmin));
    await container.supportAiConfig.update(tenantA as never, adminActorFor(ownerAdmin), {
      idempotencyKey: key(),
      expectedVersion: ai.version === 0 ? null : ai.version,
      config: {
        ...ai.config,
        primary: { provider: 'OPENAI', model: 'gpt-5.4-mini-2026-03-17' },
        autoTopics: ['CONNECTION_TROUBLESHOOTING', 'GREETING', 'SERVICE_INFO'],
      },
    } as never);
  });

  const say = (text: string, cookie = owner, tenantId = tenantA.tenantId) =>
    post(SUPPORT_OPS_ROUTES.turn, { tenantId, turn: { kind: 'ASK', text } }, cookie);

  it('returns a follow-up view for both a new count challenge and the approved batch', async () => {
    const { ids, settingsService, database } = api.container;
    const actor = adminActorFor(ownerAdmin);
    const configure = async (name: string, value: boolean | number) => {
      const current = await settingsService.get(tenantA, actor, name);
      await settingsService.set(tenantA, actor, {
        key: name,
        value,
        expectedVersion: current.version,
        idempotencyKey: key(),
      });
    };
    await configure(SUPPORT_OPS_SETTING_KEYS.followup, true);
    const incidentId = ids.uuid();
    const id = ids.uuid();
    const tenantId = tenantA.tenantId;
    // One frozen recipient. This test exercises the HTTP approval without running a sender.
    await database.db.execute(sql`
      INSERT INTO incidents (id, tenant_id, kind, severity, status, title, started_at,
        resolved_at, created_at, updated_at)
      VALUES (${incidentId}, ${tenantId}, 'INCIDENT', 'MAJOR', 'RESOLVED', 'اختلال اتصال',
        now() - interval '1 hour', now(), now() - interval '1 hour', now())`);
    await database.db.execute(sql`
      INSERT INTO incident_followups (id, tenant_id, incident_id, incident_version, round, body,
        body_hash, recipient_count, state, created_by_admin_id, created_at, expires_at)
      VALUES (${id}, ${tenantId}, ${incidentId}, 1, 1, 'اختلال برطرف شد', 'fixture',
        1, 'PREVIEW', ${ownerAdmin.id}, now(), now() + interval '10 minutes')`);
    await database.db.execute(sql`
      WITH person AS (
        INSERT INTO customers (id, tenant_id, telegram_user_id)
        VALUES (${ids.uuid()}, ${tenantId}, '783342') RETURNING id, tenant_id
      )
      INSERT INTO incident_followup_recipients (id, tenant_id, followup_id, incident_id,
        customer_id, round, channel, thread_id, updated_at)
      SELECT ${ids.uuid()}, tenant_id, ${id}, ${incidentId}, id, 1, 'TICKET', ${ids.uuid()}, now()
      FROM person`);
    const initial = followupViewSchema.parse((await get(SUPPORT_OPS_ROUTES.followup(id))).json());
    expect(initial).toMatchObject({ state: 'PREVIEW', recipients: 1, secondCount: false });
    await configure(SUPPORT_OPS_SETTING_KEYS.followupSecondCount, 1);
    const approve = async (count?: number) => {
      const response = await post(SUPPORT_OPS_ROUTES.followupApprove(id), {
        idempotencyKey: key(),
        count,
      });
      expect(response.statusCode, response.body).toBe(200);
      return followupViewSchema.parse(response.json());
    };
    expect(await approve()).toMatchObject({ id, state: 'PREVIEW', secondCount: true });
    expect(await approve(1)).toMatchObject({ id, state: 'RUNNING', results: { queued: 1 } });
  });

  it('previews, confirms and lists an instruction, then withdraws it by version', async () => {
    const overview = opsOverviewSchema.parse((await get(SUPPORT_OPS_ROUTES.overview)).json());
    expect(overview).toMatchObject({ enabled: true, adminAi: false, budget: null });
    const asked = await say('از این به بعد برای ویندوز هیدیفای پیشنهاد نده');
    expect(asked.statusCode, asked.body).toBe(200);
    const reply = opsReplySchema.parse(asked.json());
    expect(reply.proposal).toBeDefined();
    expect(reply.preview).toHaveLength(1);
    const confirmed = await post(SUPPORT_OPS_ROUTES.turn, {
      tenantId: tenantA.tenantId,
      turn: { kind: 'CONFIRM', token: reply.proposal!.token },
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const list = async () =>
      instructionListSchema.parse((await get(SUPPORT_OPS_ROUTES.instructions)).json()).instructions;
    const [rule] = await list();
    expect(rule).toMatchObject({ kind: 'AVOID', hard: true, state: 'ACTIVE' });
    const stale = await post(SUPPORT_OPS_ROUTES.withdraw(rule!.id), {
      idempotencyKey: key(),
      expectedVersion: 9,
    });
    expect(stale.statusCode).toBe(409);
    expect(
      (
        await post(SUPPORT_OPS_ROUTES.withdraw(rule!.id), {
          idempotencyKey: key(),
          expectedVersion: rule!.version,
        })
      ).statusCode,
    ).toBe(204);
    expect((await list())[0]!.state).toBe('WITHDRAWN');
  });

  it('refuses another role, another store and a store that changed on the page', async () => {
    for (const path of [
      SUPPORT_OPS_ROUTES.overview,
      SUPPORT_OPS_ROUTES.instructions,
      SUPPORT_OPS_ROUTES.report,
      SUPPORT_OPS_ROUTES.why('TICKET', MISSING),
    ])
      expect((await get(path, sales)).statusCode, path).toBe(403);
    expect((await say('وضعیت', foreign)).statusCode).toBe(403);
    expect(
      (
        await post(
          SUPPORT_OPS_ROUTES.aliases,
          { idempotencyKey: key(), name: 'فرانسه', targets: [{ kind: 'PANEL', ref: MISSING }] },
          support,
        )
      ).statusCode,
    ).toBe(403);
    expect((await get(SUPPORT_OPS_ROUTES.request(MISSING))).statusCode).toBe(404);
    expect((await get(SUPPORT_OPS_ROUTES.request('x'))).statusCode).toBe(404);
  });

  it('answers the lists, the report and the reason with their contracts when nothing exists', async () => {
    aliasListSchema.parse((await get(SUPPORT_OPS_ROUTES.aliases)).json());
    const report = opsReportSchema.parse((await get(`${SUPPORT_OPS_ROUTES.report}?days=7`)).json());
    expect(report).toMatchObject({ sample: 0, costMicros: null, channels: [] });
    const why = opsWhySchema.parse((await get(SUPPORT_OPS_ROUTES.why('TICKET', MISSING))).json());
    expect(why.found).toBe(false);
    affectedListSchema.parse((await get(SUPPORT_OPS_ROUTES.affected(MISSING))).json());
    rickpanelTicketListSchema.parse((await get(RICKPANEL_SUPPORT_ROUTES.tickets)).json());
    expect((await get(RICKPANEL_SUPPORT_ROUTES.configs)).json()).toEqual({ panels: [] });
    expect((await get(RICKPANEL_SUPPORT_ROUTES.ticket(MISSING))).statusCode).toBe(404);
    expect(
      (await post(RICKPANEL_SUPPORT_ROUTES.emergency(MISSING), { idempotencyKey: key() }))
        .statusCode,
    ).toBe(400);
  });

  describe('the simulator', () => {
    const simulate = async (input: OpsSimulation) => {
      const response = await post(SUPPORT_OPS_ROUTES.simulate, input);
      expect(response.statusCode, response.body).toBe(200);
      return opsSimulationResultSchema.parse(response.json());
    };
    const counts = async () =>
      (
        await api.container.database.db.execute(sql`SELECT
          (SELECT count(*) FROM tickets)::int AS tickets, (SELECT count(*) FROM ticket_messages)::int AS messages,
          (SELECT count(*) FROM support_ai_runs)::int AS runs, (SELECT count(*) FROM support_ai_ticket_jobs)::int AS jobs,
          (SELECT count(*) FROM incident_customers)::int AS affected, (SELECT count(*) FROM customer_notifications)::int AS told`)
      ).rows[0];

    it('follows the real reply path and leaves nothing behind', async () => {
      const before = await counts();
      const fetched = vi.spyOn(globalThis, 'fetch');
      const active = await simulate({
        service: 'HEALTHY',
        incident: 'ACTIVE',
        turns: ['وصل نمیشم', 'می‌خوام با پشتیبان صحبت کنم', 'الو؟'],
      });
      expect(active.map((t) => t.current.action)).toEqual(['ANSWER', 'HANDOFF', 'SILENT']);
      expect(active[0]!.current.text).toContain('اختلال');
      const expired = await simulate({
        service: 'EXPIRED',
        incident: 'ACTIVE',
        turns: ['وصل نمیشم'],
      });
      expect(expired[0]!.current.text).not.toContain('اختلال');
      const overdue = await simulate({
        service: 'HEALTHY',
        incident: 'OVERDUE',
        turns: ['وصل نمیشم'],
      });
      expect(overdue[0]!.current.action).toBe('HANDOFF');
      expect(overdue[0]!.current.text).toContain('هنوز تأیید نشده');
      const money = await simulate({
        service: 'HEALTHY',
        incident: 'NONE',
        turns: ['پولم کم شده ولی شارژ نشده'],
      });
      expect(money[0]!.current.action).toBe('HANDOFF');
      const plain = await simulate({
        service: 'HEALTHY',
        incident: 'NONE',
        turns: ['چطور برنامه رو نصب کنم؟'],
      });
      expect(plain[0]!.current.action).toBe('MODEL');
      expect(fetched).not.toHaveBeenCalled();
      fetched.mockRestore();
      expect(await counts()).toEqual(before);
    });

    it('compares the current answer with a proposed instruction', async () => {
      const [turn] = await simulate({
        service: 'HEALTHY',
        incident: 'NONE',
        turns: ['وصل نمیشم'],
        instruction: { kind: 'ASK_FIRST', text: 'از کدام اپراتور استفاده می‌کنید؟' },
      });
      expect(turn!.current.action).toBe('MODEL');
      expect(turn!.proposed).toMatchObject({
        action: 'ASK',
        text: 'از کدام اپراتور استفاده می‌کنید؟',
      });
      expect(
        instructionListSchema.parse((await get(SUPPORT_OPS_ROUTES.instructions)).json())
          .instructions,
      ).toEqual([]);
    });
  });
});
