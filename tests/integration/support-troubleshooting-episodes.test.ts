import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  businessChatDetailResponseSchema,
  SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
  SUPPORT_AI_TROUBLESHOOTING_USAGE_AGE_KEY,
  SUPPORT_KNOWLEDGE_STEPS_IMPORT_SETTING_KEY,
  systemJobActor,
  type BotInstanceId,
  type CorrelationId,
} from '@nexa/contracts';
import { DrizzleUnitOfWork } from '../../apps/api/src/infrastructure/persistence/unit-of-work';
import { UNGATED } from '../../apps/api/src/infrastructure/persistence/write-gate';
import {
  DrizzleSupportTroubleshootingRepository,
  type TroubleshootingThread,
} from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-troubleshooting.repository';
import { DrizzleSupportAiTicketRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-ticket.repository';
import { SupportTroubleshootingObserver } from '../../apps/api/src/modules/control/support-ai/application/support-troubleshooting-observer';
import { SupportTroubleshootingOperatorViewService } from '../../apps/api/src/modules/control/support-ai/application/support-troubleshooting-operator-view';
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

describe('durable troubleshooting service selection', () => {
  let ctx: TestContext;
  let uow: DrizzleUnitOfWork;
  let fixture: AudienceFixtures;
  let customerId: string;
  let connectionId: string;
  let thread: TroubleshootingThread;
  let panelId: string;
  let repo: DrizzleSupportTroubleshootingRepository;

  function frozenOperatorView() {
    const { container: c } = ctx;
    const frozenUow = new DrizzleUnitOfWork(ctx.applicationDatabase.db, {
      quiescedBy: async () => 'synthetic-recovery',
    });
    const view = new SupportTroubleshootingOperatorViewService({
      reader: repo,
      settings: c.settingsResolver,
      guard: c.guard,
      uow: frozenUow,
      clock: c.clock,
    });
    return { view, frozenUow };
  }

  beforeAll(async () => {
    ctx = await createTestContext();
    uow = new DrizzleUnitOfWork(ctx.applicationDatabase.db, UNGATED);
    repo = new DrizzleSupportTroubleshootingRepository(
      new DrizzleSupportAiTicketRepository(ctx.applicationDatabase.db),
    );
  }, 120_000);
  beforeEach(async () => {
    await ctx.reset();
    fixture = new AudienceFixtures(ctx, SEED_IDS.tenantA);
    customerId = await fixture.customer({ telegramUserId: '791001' });
    panelId = await fixture.panel();
    connectionId = randomUUID();
    thread = { channel: 'BUSINESS', threadId: randomUUID(), customerId, epoch: 1 };
    const db = ctx.container.database.db;
    await db.execute(sql`
      INSERT INTO telegram_business_connections
        (id, tenant_id, bot_instance_id, connection_id, owner_telegram_user_id, owner_user_chat_id,
         is_enabled, rights, connected_at, last_confirmed_at)
      VALUES (${connectionId}, ${SEED_IDS.tenantA}, ${SEED_IDS.botA1}, ${connectionId},
              '501001', '501001', true, ARRAY['can_reply'], now(), now())
    `);
    await db.execute(sql`
      INSERT INTO business_conversations
        (id, tenant_id, bot_instance_id, owner_telegram_user_id, chat_id, connection_row_id,
         peer_telegram_user_id, customer_id, control_epoch)
      VALUES (${thread.threadId}, ${SEED_IDS.tenantA}, ${SEED_IDS.botA1}, '501001',
              '791001', ${connectionId}, '791001', ${customerId}, ${thread.epoch})
    `);
  });
  afterAll(async () => ctx?.close());

  it.each([
    {
      ownCount: 0,
      expired: false,
      missing: false,
      usageAge: null,
      maxAge: 0,
      account: 'NO_SELECTION',
      question: 'ACCOUNT',
    },
    {
      ownCount: 1,
      expired: false,
      missing: false,
      usageAge: null,
      maxAge: 0,
      account: 'UNKNOWN_USAGE',
      question: 'APP',
    },
    {
      ownCount: 1,
      expired: true,
      missing: false,
      usageAge: null,
      maxAge: 0,
      account: 'EXPIRED',
      question: 'ACCOUNT',
    },
    {
      ownCount: 2,
      expired: false,
      missing: false,
      usageAge: null,
      maxAge: 0,
      account: 'NO_SELECTION',
      question: 'CHOOSE_SERVICE',
    },
    {
      ownCount: 1,
      expired: false,
      missing: false,
      usageAge: 1,
      maxAge: 5,
      account: 'EXHAUSTED',
      question: 'ACCOUNT',
    },
    {
      ownCount: 1,
      expired: false,
      missing: true,
      usageAge: 1,
      maxAge: 5,
      account: 'UNKNOWN_USAGE',
      question: 'ACCOUNT',
    },
    {
      ownCount: 1,
      expired: false,
      missing: false,
      usageAge: 9,
      maxAge: 5,
      account: 'UNKNOWN_USAGE',
      question: 'APP',
    },
    {
      ownCount: 1,
      expired: false,
      missing: false,
      usageAge: -1,
      maxAge: 5,
      account: 'UNKNOWN_USAGE',
      question: 'APP',
    },
  ])(
    'records scoped shadow diagnosis without another send ($ownCount own, expired $expired, usage sample $usageAge, limit $maxAge, missing $missing)',
    async ({ ownCount, expired, missing, usageAge, maxAge, account, question }) => {
      const c = ctx.container;
      const db = c.database.db;
      const foreign = await fixture.customer({ telegramUserId: '791002' });
      await fixture.service({ customerId: foreign, panelId });
      const own = [];
      for (let i = 0; i < ownCount; i++) {
        own.push(
          await fixture.service({
            customerId,
            panelId,
            ...(expired ? { expiresAt: new Date(Date.now() - 60_000) } : {}),
          }),
        );
      }
      if (usageAge !== null) {
        await db.execute(sql`
          UPDATE services SET traffic_limit_bytes = 100, traffic_used_bytes = 100,
            usage_synced_at = clock_timestamp() - make_interval(mins => ${usageAge}::int),
            missing_on_panel_at = CASE WHEN ${missing} THEN clock_timestamp() ELSE NULL END
          WHERE id = ${own[0]}
        `);
      }
      const diagnoseApp = usageAge === 9;
      const appName = 'Nexa Demo Client';
      const text = diagnoseApp ? `روی اندروید با ${appName} وصل نمیشه` : 'روی اندروید وصل نمیشه';
      const expectedQuestion = diagnoseApp ? 'ERROR_TEXT' : question;
      const messageId = randomUUID();
      const jobId = randomUUID();
      const lease = new Date(Date.now() + 60_000);
      await db.execute(sql`
        INSERT INTO business_messages
          (id, tenant_id, conversation_id, telegram_message_id, origin, kind, text, sent_at, content_version)
        VALUES (${messageId}, ${SEED_IDS.tenantA}, ${thread.threadId}, 7, 'INBOUND', 'TEXT',
                ${text}, now(), 1)
      `);
      await db.execute(sql`
        INSERT INTO support_ai_jobs
          (id, tenant_id, conversation_id, kind, state, idempotency_key, trigger_telegram_message_id,
           trigger_content_version, control_epoch, due_at, attempts, claimed_until)
        VALUES (${jobId}, ${SEED_IDS.tenantA}, ${thread.threadId}, 'AUTO_DECISION', 'QUEUED',
                ${`shadow-selection:${jobId}`}, 7, 1, ${thread.epoch}, now(), 1,
                ${lease.toISOString()}::timestamptz)
      `);
      const owner = adminActorFor(
        await createAdmin(c, tenantA, { username: 'selection-owner', roleKeys: ['owner'] }),
      );
      await c.settingsService.set(tenantA, owner, {
        key: SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
        value: 'SHADOW',
        expectedVersion: null,
        idempotencyKey: randomUUID(),
      });
      if (maxAge > 0) {
        await c.settingsService.set(tenantA, owner, {
          key: SUPPORT_AI_TROUBLESHOOTING_USAGE_AGE_KEY,
          value: maxAge,
          expectedVersion: null,
          idempotencyKey: randomUUID(),
        });
      }
      const app = diagnoseApp
        ? await c.clientApps.create(tenantA, owner, {
            platform: 'ANDROID',
            name: appName,
            officialUrl: 'https://downloads.example.test/client',
            alternativeUrl: null,
            helpUrl: null,
            guide: 'راهنمای آزمایشی نصب برنامه',
            sortOrder: 10,
            idempotencyKey: randomUUID(),
          })
        : undefined;
      const observer = new SupportTroubleshootingObserver({
        repository: repo,
        settings: c.settingsResolver,
        activity: c.tenants,
        clock: c.clock,
        ids: c.ids,
        logger: { warn: () => undefined },
        uow,
      });
      await observer.observe(tenantA, {
        thread,
        jobId,
        messageId,
        attempts: 1,
        claimedUntil: lease,
        business: { telegramId: 7, version: 1 },
      });
      const { rows } = await db.execute<{ id: string }>(sql`SELECT id, selected_service_id, evidence
        FROM support_troubleshooting_episodes WHERE conversation_id = ${thread.threadId}`);
      expect(rows).toEqual([
        {
          id: expect.any(String),
          selected_service_id: null,
          evidence: {
            platform: 'ANDROID',
            symptom: 'NO_CONNECT',
            ownedServiceChoices: ['NONE', 'UNIQUE', 'MULTIPLE'][ownCount],
            shadowAssessment: { account, next: expectedQuestion },
            ...(app === undefined ? {} : { clientAppId: app.id }),
            customerTurn: { messageId, businessVersion: 1 },
          },
        },
      ]);
      const view = await c.supportTroubleshootingView.read(
        tenantA,
        owner,
        'BUSINESS',
        thread.threadId,
      );
      expect(view?.troubleshooting.nextCheck).toBe(expectedQuestion);
      if (app !== undefined) {
        expect(view?.troubleshooting.app).toBe(appName);
        await c.clientApps.setStatus(tenantA, owner, {
          id: app.id,
          status: 'DISABLED',
          expectedVersion: app.version,
          idempotencyKey: randomUUID(),
        });
        const afterDisable = await c.supportTroubleshootingView.read(
          tenantA,
          owner,
          'BUSINESS',
          thread.threadId,
        );
        expect(afterDisable?.troubleshooting.app).toBeUndefined();
        expect(afterDisable?.troubleshooting.nextCheck).toBe('APP');
      }
      if (account === 'NO_SELECTION') {
        expect(view?.troubleshootingAccount).toBeUndefined();
      } else {
        expect(view?.troubleshootingAccount).toEqual({
          status: missing ? 'MISSING_ON_PANEL' : account,
          ...(account === 'EXHAUSTED' ? { usageVerifiedAt: expect.any(String) } : {}),
        });
      }
      if (account === 'EXHAUSTED') {
        const role = await c.adminManagement.createRole(tenantA, owner, {
          key: 'ticket_chat_triage',
          name: 'Ticket and chat triage',
          permissions: ['business_chats.view', 'tickets.view'],
          reason: 'Restrict service records to the service desk.',
        });
        const triage = adminActorFor(
          await createAdmin(c, tenantA, { username: 'ticket-chat-triage', roleKeys: [role.key] }),
        );
        const limited = await c.supportTroubleshootingView.read(
          tenantA,
          triage,
          'BUSINESS',
          thread.threadId,
        );
        expect(limited?.troubleshooting).toEqual(view?.troubleshooting);
        expect(limited).not.toHaveProperty('troubleshootingAccount');
        // The preceding API shape has a strict nested view and strips new top-level fields.
        const precedingShape = businessChatDetailResponseSchema.pick({ troubleshooting: true });
        expect(precedingShape.parse(view)).toEqual({ troubleshooting: view?.troubleshooting });
      }
      const outbound = await db.execute(sql`
        SELECT id FROM business_outbound_messages WHERE conversation_id = ${thread.threadId}
      `);
      expect(outbound.rows).toEqual([]);
      const episodeId = rows[0]!.id;
      expect(
        (await uow.run(tenantA, (tx) => repo.selectedService(tenantA, thread, episodeId, tx)))?.id,
      ).toBe(ownCount === 1 ? own[0] : undefined);
      if (ownCount === 1) {
        expect(JSON.stringify(view)).not.toContain(own[0]);
        await fixture.service({ customerId, panelId });
        const after = await c.supportTroubleshootingView.read(
          tenantA,
          owner,
          'BUSINESS',
          thread.threadId,
        );
        expect(after?.troubleshootingAccount).toBeUndefined();
        expect(after?.troubleshooting.nextCheck).toBe('CHOOSE_SERVICE');
      }
    },
  );

  it.each([false, true])(
    'rechecks inferred service ownership when a second service appears (explicit: %s)',
    async (explicit) => {
      const first = await fixture.service({ customerId, panelId });
      const id = randomUUID();
      const now = new Date();
      await uow.run(tenantA, (tx) => repo.open(tenantA, thread, id, now, tx));
      const selected = () =>
        uow.run(tenantA, (tx) => repo.selectedService(tenantA, thread, id, tx));
      expect((await selected())?.id).toBe(first);
      if (explicit) {
        const offer = await uow.run(tenantA, (tx) => repo.offer(tenantA, thread, id, now, tx));
        expect(offer?.challenge).toEqual(expect.any(String));
        expect(
          await uow.run(tenantA, (tx) =>
            repo.choose(tenantA, thread, id, { challenge: offer!.challenge!, number: 1 }, now, tx),
          ),
        ).toBe(true);
      }
      await fixture.service({ customerId, panelId });
      if (explicit) expect((await selected())?.id).toBe(first);
      else expect(await selected()).toBeNull();
    },
  );

  it('records an explicit owned technical target and resets advice when the customer changes it', async () => {
    const first = await fixture.service({ customerId, panelId });
    const second = await fixture.service({ customerId, panelId });
    const stranger = await fixture.customer({ telegramUserId: '791002' });
    const foreign = await fixture.service({ customerId: stranger, panelId });
    const db = ctx.container.database.db;
    await db.execute(sql`UPDATE services SET provider_username = CASE id
      WHEN ${first}::uuid THEN 'first-service' WHEN ${second}::uuid THEN 'legacy.'
      ELSE 'other-customer' END WHERE id IN (${first}, ${second}, ${foreign})`);
    const id = randomUUID();
    const openedAt = new Date(Date.now() - 3_000);
    await uow.run(tenantA, (tx) => repo.open(tenantA, thread, id, openedAt, tx));
    const observe = async (telegramId: number, version: number, text: string) => {
      const messageId = randomUUID();
      const sentAt = new Date(openedAt.getTime() + telegramId * 100);
      await db.execute(sql`INSERT INTO business_messages (id, tenant_id, conversation_id,
        telegram_message_id, origin, kind, text, sent_at) VALUES (${messageId}, ${SEED_IDS.tenantA},
        ${thread.threadId}, ${telegramId}, 'INBOUND', 'TEXT', ${text}, ${sentAt})`);
      expect(
        await uow.run(tenantA, (tx) =>
          repo.recordCustomerTurn(
            tenantA,
            thread,
            id,
            { messageId, businessVersion: 1 },
            version,
            new Date(),
            tx,
          ),
        ),
      ).toBe(true);
      return (await repoEvidence())[0];
    };
    const repoEvidence = async () =>
      (
        await db.execute(sql`SELECT selected_service_id, evidence
      FROM support_troubleshooting_episodes WHERE id = ${id}`)
      ).rows;
    expect(await observe(1, 1, 'سرویس first-service روی اندروید وصل نمیشه')).toMatchObject({
      selected_service_id: first,
      evidence: { platform: 'ANDROID', symptom: 'NO_CONNECT' },
    });
    const changed = await observe(2, 2, 'سرویس legacy. مدام قطع میشه');
    expect(changed).toMatchObject({
      selected_service_id: second,
      evidence: { symptom: 'DISCONNECTS' },
    });
    expect(changed?.evidence).not.toHaveProperty('platform');
    expect(
      await observe(3, 3, 'سرویس first-service مورد نظر من نیست، مدام قطع میشه'),
    ).toMatchObject({ selected_service_id: second });
    expect(
      await observe(4, 4, 'سرویس first-service مدام قطع میشه؛سرویس legacy. وصل نمیشه'),
    ).toMatchObject({ selected_service_id: second });
    expect(await observe(5, 5, 'سرویس first-service not mine; very slow')).toMatchObject({
      selected_service_id: second,
    });
    expect(await observe(6, 6, 'سرویس first-service ،اگر روی اندروید وصل نمیشه')).toMatchObject({
      selected_service_id: second,
    });
    const unowned = await observe(7, 7, 'نام سرویس other-customer');
    expect(unowned).toMatchObject({
      selected_service_id: null,
      evidence: {
        shadowAssessment: { account: 'NO_SELECTION', next: 'CHOOSE_SERVICE' },
      },
    });
    expect(JSON.stringify(unowned?.evidence)).not.toContain('other-customer');
    expect(
      await uow.run(tenantA, (tx) => repo.selectedService(tenantA, thread, id, tx)),
    ).toBeNull();
    const otherPanel = await fixture.panel();
    const duplicate = await fixture.service({ customerId, panelId: otherPanel });
    await db.execute(
      sql`UPDATE services SET provider_username = 'first-service' WHERE id = ${duplicate}`,
    );
    expect(await observe(8, 8, 'نام سرویس first-service')).toMatchObject({
      selected_service_id: null,
    });
    // Removing ambiguity from the catalogue does not turn a rejected reply into a selection.
    for (const serviceId of [second, duplicate]) {
      await db.transaction(async (tx) => {
        const transfer = randomUUID();
        await tx.execute(sql`INSERT INTO service_ownership_transfers
          (id, tenant_id, service_id, from_customer_id, to_customer_id, bot_instance_id,
           idempotency_key, actor_type, correlation_id)
          VALUES (${transfer}, ${SEED_IDS.tenantA}, ${serviceId}, ${customerId}, ${stranger},
                  ${SEED_IDS.botA1}, ${transfer}, 'CUSTOMER', ${transfer})`);
        await tx.execute(
          sql`UPDATE services SET customer_id = ${stranger} WHERE id = ${serviceId}`,
        );
      });
    }
    expect(
      await uow.run(tenantA, (tx) => repo.selectedService(tenantA, thread, id, tx)),
    ).toBeNull();
    expect(await observe(9, 9, 'روی اندروید وصل نمیشه')).toMatchObject({
      selected_service_id: null,
      evidence: { shadowAssessment: { next: 'CHOOSE_SERVICE' } },
    });
    expect(await observe(10, 10, 'نام سرویس first-service')).toMatchObject({
      selected_service_id: first,
    });
    expect(
      await observe(11, 11, 'سرویس first-service مورد نظر من نیست، مدام قطع میشه'),
    ).toMatchObject({
      selected_service_id: null,
      evidence: { shadowAssessment: { next: 'CHOOSE_SERVICE', account: 'NO_SELECTION' } },
    });
    expect(
      await uow.run(tenantA, (tx) => repo.selectedService(tenantA, thread, id, tx)),
    ).toBeNull();
  });

  it('records shadow evidence only for the current verified Business job and owner mode', async () => {
    const c = ctx.container;
    const db = c.database.db;
    const messageId = randomUUID();
    const jobId = randomUUID();
    const text = 'روی اندروید وصل نمیشه';
    await db.execute(sql`
      INSERT INTO business_messages
        (id, tenant_id, conversation_id, telegram_message_id, origin, kind, text, sent_at, content_version)
      VALUES (${messageId}, ${SEED_IDS.tenantA}, ${thread.threadId}, 7, 'INBOUND', 'TEXT',
              ${text}, now(), 1)
    `);
    await db.execute(sql`
      INSERT INTO support_ai_jobs
        (id, tenant_id, conversation_id, kind, state, idempotency_key,
         trigger_telegram_message_id, trigger_content_version, control_epoch, due_at, attempts)
      VALUES (${jobId}, ${SEED_IDS.tenantA}, ${thread.threadId}, 'AUTO_DECISION', 'QUEUED',
              ${`shadow:${jobId}`}, 7, 1, ${thread.epoch}, now(), 1)
    `);
    const owner = adminActorFor(
      await createAdmin(c, tenantA, { username: 'shadow-owner', roleKeys: ['owner'] }),
    );
    const support = adminActorFor(
      await createAdmin(c, tenantA, { username: 'shadow-support', roleKeys: ['support'] }),
    );
    const setting = (value: 'OFF' | 'ON' | 'SHADOW', expectedVersion: number | null) => ({
      key: SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
      value,
      expectedVersion,
      idempotencyKey: randomUUID(),
    });
    await expect(
      c.settingsService.set(tenantA, support, setting('SHADOW', null)),
    ).rejects.toThrow();
    const lease = new Date(Date.now() + 60_000);
    const warnings: unknown[] = [];
    const observer = new SupportTroubleshootingObserver({
      repository: repo,
      settings: c.settingsResolver,
      activity: c.tenants,
      clock: c.clock,
      ids: c.ids,
      logger: { warn: (context) => warnings.push(context) },
      uow,
    });
    const input = {
      thread,
      jobId,
      messageId,
      attempts: 1,
      claimedUntil: lease,
      business: { telegramId: 7, version: 1 },
    };
    await observer.observe(tenantA, input);
    await c.settingsService.set(tenantA, owner, setting('ON', null));
    await observer.observe(tenantA, input);
    await c.settingsService.set(tenantA, owner, setting('SHADOW', 1));
    await observer.observe(tenantB, input);
    await observer.observe(tenantA, input);
    const expired = new Date(Date.now() - 1_000);
    const leaseAt = (value: Date) =>
      db.execute(sql`UPDATE support_ai_jobs SET claimed_until = ${value.toISOString()}::timestamptz
        WHERE id = ${jobId}`);
    await leaseAt(expired);
    await observer.observe(tenantA, { ...input, claimedUntil: expired });
    await leaseAt(lease);
    await observer.observe(tenantA, { ...input, claimedUntil: expired });
    await observer.observe(tenantA, { ...input, attempts: 2 });
    const differentMessage = randomUUID();
    await db.execute(sql`
      INSERT INTO business_messages
        (id, tenant_id, conversation_id, telegram_message_id, origin, kind, text, sent_at, content_version)
      VALUES (${differentMessage}, ${SEED_IDS.tenantA}, ${thread.threadId}, 8, 'INBOUND', 'TEXT',
              ${text}, now(), 1)
    `);
    await observer.observe(tenantA, { ...input, messageId: differentMessage });
    expect((await db.execute(sql`SELECT id FROM support_troubleshooting_episodes`)).rows).toEqual(
      [],
    );
    await db.execute(sql`DELETE FROM business_messages WHERE id = ${differentMessage}`);
    const forcedFailure = new SupportTroubleshootingObserver({
      repository: {
        lockShadowMode: repo.lockShadowMode.bind(repo),
        closeForNewQuestion: repo.closeForNewQuestion.bind(repo),
        lockObservationJob: repo.lockObservationJob.bind(repo),
        observationLeaseIsLive: repo.observationLeaseIsLive.bind(repo),
        active: async () => {
          throw new Error(`synthetic private evidence: ${messageId} ${text}`);
        },
        open: repo.open.bind(repo),
        recordCustomerTurn: repo.recordCustomerTurn.bind(repo),
      },
      settings: c.settingsResolver,
      activity: c.tenants,
      clock: c.clock,
      ids: c.ids,
      logger: { warn: (context) => warnings.push(context) },
      uow,
    });
    await forcedFailure.observe(tenantA, input);
    expect(warnings).toEqual([{ code: 'support.troubleshooting_observation_failed' }]);
    const shortLease = new Date(Date.now() + 3_000);
    let wroteBeforeExpiry = false;
    await leaseAt(shortLease);
    const expiresWhileRecording = new SupportTroubleshootingObserver({
      repository: {
        lockShadowMode: repo.lockShadowMode.bind(repo),
        closeForNewQuestion: repo.closeForNewQuestion.bind(repo),
        lockObservationJob: repo.lockObservationJob.bind(repo),
        observationLeaseIsLive: repo.observationLeaseIsLive.bind(repo),
        active: repo.active.bind(repo),
        open: repo.open.bind(repo),
        recordCustomerTurn: async (...args) => {
          const written = await repo.recordCustomerTurn(...args);
          expect(written).toBe(true);
          wroteBeforeExpiry = true;
          await new Promise((resolve) =>
            setTimeout(resolve, Math.max(0, shortLease.getTime() - Date.now()) + 10),
          );
          return written;
        },
      },
      settings: c.settingsResolver,
      activity: c.tenants,
      clock: c.clock,
      ids: c.ids,
      logger: { warn: (context) => warnings.push(context) },
      uow,
    });
    await expiresWhileRecording.observe(tenantA, { ...input, claimedUntil: shortLease });
    expect(wroteBeforeExpiry).toBe(true);
    await leaseAt(lease);
    expect(
      (await db.execute(sql`SELECT evidence FROM support_troubleshooting_episodes`)).rows,
    ).toEqual([]);
    await observer.observe(tenantA, input);
    expect(warnings).toHaveLength(1);
    const { rows } = await db.execute(sql`SELECT evidence FROM support_troubleshooting_episodes`);
    expect(rows).toEqual([
      {
        evidence: {
          platform: 'ANDROID',
          symptom: 'NO_CONNECT',
          ownedServiceChoices: 'NONE',
          shadowAssessment: { account: 'NO_SELECTION', next: 'ACCOUNT' },
          customerTurn: { messageId, businessVersion: 1 },
        },
      },
    ]);
    const read = () =>
      c.supportTroubleshootingView.read(tenantA, owner, 'BUSINESS', thread.threadId);
    expect(await read()).toEqual({
      troubleshooting: {
        observedAt: expect.any(String),
        platform: 'ANDROID',
        symptom: 'NO_CONNECT',
        nextCheck: 'ACCOUNT',
        steps: [],
        errorsMatched: 0,
      },
    });
    const frozen = frozenOperatorView();
    await expect(frozen.frozenUow.run(tenantA, async () => null)).rejects.toMatchObject({
      code: 'recovery.quiesced',
    });
    expect(await frozen.view.read(tenantA, owner, 'BUSINESS', thread.threadId)).toEqual(
      await read(),
    );
    const foreign = { ...tenantA, botInstanceId: randomUUID() as BotInstanceId };
    expect(
      await uow.run(foreign, (tx) =>
        repo.operatorEvidence(foreign, 'BUSINESS', thread.threadId, c.clock.now(), tx),
      ),
    ).toBeNull();
    expect(
      await uow.run(tenantB, (tx) =>
        repo.operatorEvidence(tenantB, 'BUSINESS', thread.threadId, c.clock.now(), tx),
      ),
    ).toBeNull();
    expect(
      await uow.run(tenantA, (tx) =>
        c.businessConversations.handOff(
          tenantA,
          thread.threadId,
          'AI_UNAVAILABLE',
          c.clock.now(),
          tx,
        ),
      ),
    ).toBe(true);
    expect(await read()).toMatchObject({
      troubleshooting: { platform: 'ANDROID', symptom: 'NO_CONNECT' },
    });
    await db.execute(sql`
      UPDATE business_messages SET content_version = 2, edited_at = now() WHERE id = ${messageId}
    `);
    expect(await read()).toBeUndefined();
    await c.settingsService.set(tenantA, owner, setting('OFF', 2));
    expect(await read()).toBeUndefined();
    const stalePreflight = new SupportTroubleshootingObserver({
      repository: repo,
      settings: { valueOf: async <T>() => 'SHADOW' as T },
      activity: c.tenants,
      clock: c.clock,
      ids: c.ids,
      logger: { warn: (context) => warnings.push(context) },
      uow,
    });
    await db.execute(sql`DELETE FROM support_troubleshooting_episodes`);
    await stalePreflight.observe(tenantA, input);
    expect(
      (await db.execute(sql`SELECT evidence FROM support_troubleshooting_episodes`)).rows,
    ).toEqual([]);
  });

  it('never opens or reads an episode from a different bot in the same tenant', async () => {
    const otherBot = { ...tenantA, botInstanceId: randomUUID() as BotInstanceId };
    const ownBot = { ...tenantA, botInstanceId: SEED_IDS.botA1 as BotInstanceId };
    const now = new Date();
    expect(
      await uow.run(otherBot, (tx) => repo.open(otherBot, thread, randomUUID(), now, tx)),
    ).toBeNull();
    expect(
      await uow.run(ownBot, (tx) => repo.open(ownBot, thread, randomUUID(), now, tx)),
    ).not.toBeNull();
    expect(await uow.run(otherBot, (tx) => repo.active(otherBot, thread, now, tx))).toBeNull();
  });

  it('AI-03: personal recovery closes the verified customer episode only', async () => {
    const episode = randomUUID(),
      id = randomUUID(),
      now = new Date();
    await uow.run(tenantA, (tx) => repo.open(tenantA, thread, episode, now, tx));
    await ctx.container.database.db.execute(sql`
     INSERT INTO business_messages (id,tenant_id,conversation_id,telegram_message_id,origin,kind,text,sent_at,content_version)
     VALUES (${id},${SEED_IDS.tenantA},${thread.threadId},3,'INBOUND','TEXT','مال من درست شد',${now.toISOString()}::timestamptz,1)`);
    const at = new Date(now.getTime() + 1000);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(
          tenantA,
          thread,
          episode,
          { messageId: id, businessVersion: 1 },
          1,
          at,
          tx,
        ),
      ),
    ).toBe(true);
    expect(await uow.run(tenantA, (tx) => repo.active(tenantA, thread, at, tx))).toBeNull();
  });

  it('records only structured evidence from the latest owned message at its exact revision', async () => {
    const episode = randomUUID();
    const now = new Date();
    await uow.run(tenantA, (tx) => repo.open(tenantA, thread, episode, now, tx));
    const db = ctx.container.database.db;
    const earlier = randomUUID();
    const latest = randomUUID();
    await db.execute(sql`
      INSERT INTO business_messages
        (id, tenant_id, conversation_id, telegram_message_id, origin, kind, text, sent_at, content_version)
      VALUES
        (${earlier}, ${SEED_IDS.tenantA}, ${thread.threadId}, 1, 'INBOUND', 'TEXT',
         'iOS', ${now.toISOString()}::timestamptz, 1),
        (${latest}, ${SEED_IDS.tenantA}, ${thread.threadId}, 2, 'INBOUND', 'TEXT',
         'اندروید، مرسی بازم قطع میشه. متن خصوصی آزمایشی', ${now.toISOString()}::timestamptz, 2)
    `);
    const earlierSource = { messageId: earlier, businessVersion: 1 };
    const actual = { messageId: latest, businessVersion: 2 };
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(tenantA, thread, episode, earlierSource, 1, now, tx),
      ),
    ).toBe(false);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(
          tenantA,
          thread,
          episode,
          { ...actual, businessVersion: 1 },
          1,
          now,
          tx,
        ),
      ),
    ).toBe(false);
    expect(
      await uow.run(tenantB, (tx) =>
        repo.recordCustomerTurn(tenantB, thread, episode, actual, 1, now, tx),
      ),
    ).toBe(false);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(tenantA, thread, episode, actual, 1, now, tx),
      ),
    ).toBe(true);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(tenantA, thread, episode, actual, 1, now, tx),
      ),
    ).toBe(false);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(
          tenantA,
          thread,
          episode,
          actual,
          2,
          new Date(now.getTime() + 1),
          tx,
        ),
      ),
    ).toBe(false);
    await db.execute(
      sql`UPDATE business_messages SET text = NULL, deleted_at = now() WHERE id = ${latest}`,
    );
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(tenantA, thread, episode, actual, 2, now, tx),
      ),
    ).toBe(false);
    const { rows } = await db.execute(sql`
      SELECT evidence, version FROM support_troubleshooting_episodes WHERE id = ${episode}
    `);
    expect(rows).toEqual([
      {
        evidence: {
          platform: 'ANDROID',
          symptom: 'DISCONNECTS',
          ownedServiceChoices: 'NONE',
          shadowAssessment: { account: 'NO_SELECTION', next: 'ACCOUNT' },
          customerTurn: actual,
        },
        version: 2,
      },
    ]);
    const sameSecond = { messageId: randomUUID(), businessVersion: 1 };
    await db.execute(sql`
      INSERT INTO business_messages
        (id, tenant_id, conversation_id, telegram_message_id, origin, kind, text, sent_at, content_version)
      VALUES (${sameSecond.messageId}, ${SEED_IDS.tenantA}, ${thread.threadId}, 3, 'INBOUND', 'TEXT',
              'روی وای‌فای', ${now.toISOString()}::timestamptz, 1)
    `);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(
          tenantA,
          thread,
          episode,
          sameSecond,
          2,
          new Date(now.getTime() + 5_000),
          tx,
        ),
      ),
    ).toBe(true);
  });

  it.each([
    'staff match',
    'deleted advice',
    'queued without echo',
    'intervening message',
    'accepted approved advice',
    'accepted unapproved finance advice',
  ])('attributes failure only to an adjacent delivered approved step (%s)', async (variant) => {
    const episodeId = randomUUID();
    const customerTurn = { messageId: randomUUID(), businessVersion: 1 };
    const advice = 'صفحه تنظیمات برنامه را دوباره باز کنید.';
    const db = ctx.container.database.db;
    const c = ctx.container;
    const owner = adminActorFor(
      await createAdmin(c, tenantA, { username: 'step-fixture-owner', roleKeys: ['owner'] }),
    );
    await c.settingsService.set(tenantA, owner, {
      key: SUPPORT_KNOWLEDGE_STEPS_IMPORT_SETTING_KEY,
      value: true,
      expectedVersion: null,
      idempotencyKey: randomUUID(),
    });
    await c.supportKnowledge.importDrafts(tenantA, owner, {
      document: {
        version: 1,
        articles: [
          {
            externalId: 'approved-step-fixture',
            content: {
              title: 'Synthetic step',
              body: 'Synthetic approved guidance',
              category: 'GENERAL',
              tags: [],
            },
            metadata: { automation: 'AUTOMATIC', steps: [{ no: 1, text: advice }] },
          },
        ],
      },
      rows: [0],
      idempotencyKey: randomUUID(),
    });
    const draft = (await c.supportKnowledge.listArticles(tenantA, owner, {})).find(
      ({ externalRef }) => externalRef === 'approved-step-fixture',
    );
    if (draft === undefined) throw new Error('Expected the review draft.');
    const approved = await c.supportKnowledge.publishArticle(tenantA, owner, draft.id, {
      idempotencyKey: randomUUID(),
      expectedVersion: draft.version,
    });
    const active = approved.enabled
      ? approved
      : await c.supportKnowledge.setEnabled(tenantA, owner, approved.id, {
          idempotencyKey: randomUUID(),
          expectedVersion: approved.version,
          enabled: true,
        });
    const articleId = active.id;
    const service = await fixture.service({ customerId, panelId });
    await db.execute(sql`UPDATE services SET usage_synced_at = now() WHERE id = ${service}`);
    const started = new Date();
    const advisedAt = new Date(started.getTime() + 1_000);
    const acceptedAt = new Date(advisedAt.getTime() + 100);
    const now = new Date(started.getTime() + 2_000);
    await uow.run(tenantA, (tx) => repo.open(tenantA, thread, episodeId, started, tx));
    const initial = randomUUID();
    await db.execute(sql`
        INSERT INTO business_messages (id, tenant_id, conversation_id, telegram_message_id, origin, kind, text, sent_at)
        VALUES (${initial}, ${SEED_IDS.tenantA}, ${thread.threadId}, 4, 'INBOUND', 'TEXT',
          'روی اندروید وصل نمیشه', ${started.toISOString()}::timestamptz)
      `);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(
          tenantA,
          thread,
          episodeId,
          { messageId: initial, businessVersion: 1 },
          1,
          started,
          tx,
        ),
      ),
    ).toBe(true);
    const accepted = variant.startsWith('accepted');
    const adviceText =
      variant === 'accepted unapproved finance advice' ? 'فرم بازپرداخت را باز کنید.' : advice;
    const origin = variant === 'queued without echo' || accepted ? 'OWN_ECHO' : 'HUMAN';
    if (accepted)
      await db.execute(sql`
      INSERT INTO business_outbound_messages
        (id, tenant_id, conversation_id, origin, control_epoch, idempotency_key, request_hash,
         state, attempts, body, telegram_message_id, created_at, send_started_at, resolved_at)
      VALUES (${randomUUID()}, ${SEED_IDS.tenantA}, ${thread.threadId}, 'AUTO', ${thread.epoch},
        ${randomUUID()}, ${randomUUID()}, 'DELIVERED', 1, ${adviceText}, 5, ${started.toISOString()}::timestamptz,
        ${started.toISOString()}::timestamptz, ${acceptedAt.toISOString()}::timestamptz)
    `);
    await db.execute(sql`
        INSERT INTO business_messages
          (id, tenant_id, conversation_id, telegram_message_id, origin, kind, text, sent_at, deleted_at)
        VALUES (${randomUUID()}, ${SEED_IDS.tenantA}, ${thread.threadId}, 5, ${origin},
          'TEXT', ${variant === 'deleted advice' ? null : adviceText}, ${advisedAt.toISOString()}::timestamptz,
          ${variant === 'deleted advice' ? now.toISOString() : null}::timestamptz)
      `);
    if (variant === 'intervening message') {
      await db.execute(sql`
          INSERT INTO business_messages
            (id, tenant_id, conversation_id, telegram_message_id, origin, kind, text, sent_at)
          VALUES (${randomUUID()}, ${SEED_IDS.tenantA}, ${thread.threadId}, 6, 'INBOUND',
            'TEXT', 'پیام دیگر', ${new Date(advisedAt.getTime() + 500).toISOString()}::timestamptz)
        `);
    }
    await db.execute(sql`
        INSERT INTO business_messages
          (id, tenant_id, conversation_id, telegram_message_id, origin, kind, text, sent_at)
        VALUES (${customerTurn.messageId}, ${SEED_IDS.tenantA}, ${thread.threadId}, 7, 'INBOUND',
          'TEXT', 'نشد', ${now.toISOString()}::timestamptz)
      `);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(tenantA, thread, episodeId, customerTurn, 2, now, tx),
      ),
    ).toBe(true);
    const repeats = (proposed: string, since: Date | null = null) =>
      uow.run(tenantA, (tx) =>
        repo.matchesCurrentFailedAdvice(tenantA, thread, customerTurn, proposed, since, now, tx),
      );
    expect(await repeats(advice)).toBe(variant === 'accepted approved advice');
    if (variant === 'accepted unapproved finance advice')
      expect(await repeats(adviceText)).toBe(true);
    expect(await repeats('برنامه را باز نکنید.')).toBe(false);
    expect(await repeats(advice, now)).toBe(false);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.verifiedTechnicalFollowup(tenantA, thread, customerTurn, started, 60_000, now, tx),
      ),
    ).toBe(variant === 'accepted approved advice');
    const [{ steps, failed_step_source: source } = {}] = (
      await db.execute(sql`
        SELECT evidence -> 'steps' AS steps, failed_step_source
        FROM support_troubleshooting_episodes WHERE id = ${episodeId}
      `)
    ).rows;
    expect(source).toEqual(
      variant === 'staff match' || variant === 'accepted approved advice'
        ? {
            articleId,
            revision: 1,
            number: 1,
            recordedAt: (accepted ? acceptedAt : advisedAt).toISOString(),
            ...customerTurn,
          }
        : null,
    );
    expect(steps).toEqual(
      variant === 'staff match' || variant === 'accepted approved advice'
        ? [
            {
              articleId,
              revision: 1,
              number: 1,
              author: variant === 'staff match' ? 'STAFF' : 'AI',
              result: 'FAILED',
              recordedAt: (accepted ? acceptedAt : advisedAt).toISOString(),
            },
          ]
        : null,
    );
  });

  it('keeps a native Ticket failure after accepted refund instructions on the configured model', async () => {
    const c = ctx.container;
    const db = c.database.db;
    const system = systemJobActor('support-technical-route-fixture', 'episode' as CorrelationId);
    await c.ticketCategories.ensureSeeded(tenantA);
    const [category] = await c.ticketCategories.activeForCustomer(tenantA);
    const botInstanceId = SEED_IDS.botA1 as BotInstanceId;
    const { ticket } = await c.tickets.openByCustomer(tenantA, system, {
      customerId: customerId as never,
      botInstanceId,
      categoryId: category!.id,
      text: 'روی ویندوز وصل نمیشه',
      file: null,
      idempotencyKey: randomUUID(),
    });
    const current = { channel: 'TICKET', threadId: ticket.id, customerId, epoch: 0 } as const;
    const service = await fixture.service({ customerId, panelId });
    await db.execute(sql`UPDATE services SET usage_synced_at = now() WHERE id = ${service}`);
    const [first] = (
      await db.execute<{ id: string }>(sql`
      SELECT id FROM ticket_messages WHERE ticket_id = ${ticket.id} AND sender_type = 'CUSTOMER'
    `)
    ).rows;
    const liveSince = new Date(c.clock.now().getTime() - 60_000);
    const episode = randomUUID();
    const scope = { ...tenantA, botInstanceId };
    await uow.run(scope, async (tx) => {
      const now = c.clock.now();
      expect(
        await repo.open(scope, current, episode, now, tx, { messageId: first!.id }),
      ).not.toBeNull();
      expect(
        await repo.recordCustomerTurn(
          scope,
          current,
          episode,
          { messageId: first!.id },
          1,
          now,
          tx,
        ),
      ).toBe(true);
    });
    const advice = 'فرم بازپرداخت را باز کنید.';
    const posted = await uow.run(scope, (tx) =>
      c.tickets.postAiReply(
        scope,
        {
          ticketId: ticket.id,
          customerId,
          body: advice,
          jobId: randomUUID(),
          now: c.clock.now(),
        },
        tx,
      ),
    );
    if (posted.outcome !== 'POSTED') throw new Error('Expected the synthetic Ticket reply.');
    const accepted = await db.execute(sql`
      UPDATE customer_notifications SET state = 'DELIVERED', resolved_at = statement_timestamp()
      WHERE tenant_id = ${tenantA.tenantId} AND subject_id = ${posted.message.id} AND kind = 'TICKET_REPLY'
      RETURNING id
    `);
    expect(accepted.rows).toHaveLength(1);
    const { message } = await c.tickets.replyByCustomer(tenantA, system, {
      customerId: customerId as never,
      botInstanceId,
      ticketId: ticket.id,
      text: 'نشد',
      file: null,
      idempotencyKey: randomUUID(),
    });
    const source = { messageId: message.id };
    await uow.run(scope, async (tx) => {
      const now = c.clock.now();
      expect(await repo.recordCustomerTurn(scope, current, episode, source, 2, now, tx)).toBe(true);
      expect(
        await repo.matchesCurrentFailedAdvice(scope, current, source, advice, null, now, tx),
      ).toBe(true);
      expect(
        await repo.verifiedTechnicalFollowup(scope, current, source, liveSince, 60_000, now, tx),
      ).toBe(false);
    });
  });

  it('uses the current ticket customer and refuses a turn after a staff reply or epoch change', async () => {
    const c = ctx.container;
    const system = systemJobActor('support-episode-test', 'episode' as CorrelationId);
    const openedAt = c.clock.now();
    await c.ticketCategories.ensureSeeded(tenantA);
    const [category] = await c.ticketCategories.activeForCustomer(tenantA);
    const { ticket } = await c.tickets.openByCustomer(tenantA, system, {
      customerId: customerId as never,
      botInstanceId: SEED_IDS.botA1 as BotInstanceId,
      categoryId: category!.id,
      text: 'روی ویندوز وصل نمیشه',
      file: null,
      idempotencyKey: `episode:${randomUUID()}`,
    });
    const current = { channel: 'TICKET', threadId: ticket.id, customerId, epoch: 0 } as const;
    const episode = randomUUID();
    const now = c.clock.now();
    await uow.run(tenantA, (tx) => repo.open(tenantA, current, episode, openedAt, tx));
    const db = c.database.db;
    const [first] = (
      await db.execute(sql`
      SELECT id FROM ticket_messages WHERE ticket_id = ${ticket.id} AND sender_type = 'CUSTOMER'
    `)
    ).rows as { id: string }[];
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(tenantA, current, episode, { messageId: first!.id }, 1, now, tx),
      ),
    ).toBe(true);
    const owner = adminActorFor(
      await createAdmin(c, tenantA, { username: 'episode-owner', roleKeys: ['owner'] }),
    );
    await c.settingsService.set(tenantA, owner, {
      key: SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
      value: 'SHADOW',
      expectedVersion: null,
      idempotencyKey: randomUUID(),
    });
    const read = () => c.supportTroubleshootingView.read(tenantA, owner, 'TICKET', ticket.id);
    expect(await read()).toMatchObject({
      troubleshooting: { platform: 'WINDOWS', symptom: 'NO_CONNECT', steps: [] },
    });
    expect(await frozenOperatorView().view.read(tenantA, owner, 'TICKET', ticket.id)).toEqual(
      await read(),
    );
    await c.tickets.reply(tenantA, owner, {
      ticketId: ticket.id,
      text: 'همکار پشتیبانی بررسی می‌کند.',
      idempotencyKey: `episode:${randomUUID()}`,
    });
    expect(await read()).toBeUndefined();
    const replyTime = c.clock.now();
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(
          tenantA,
          current,
          episode,
          { messageId: first!.id },
          2,
          replyTime,
          tx,
        ),
      ),
    ).toBe(false);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.recordCustomerTurn(
          tenantA,
          { ...current, epoch: 1 },
          episode,
          { messageId: first!.id },
          2,
          replyTime,
          tx,
        ),
      ),
    ).toBe(false);
    const { rows } = await db.execute(sql`
      SELECT evidence, version FROM support_troubleshooting_episodes WHERE id = ${episode}
    `);
    expect(rows).toEqual([
      {
        evidence: {
          platform: 'WINDOWS',
          symptom: 'NO_CONNECT',
          ownedServiceChoices: 'NONE',
          shadowAssessment: { account: 'NO_SELECTION', next: 'ACCOUNT' },
          customerTurn: { messageId: first!.id },
        },
        version: 2,
      },
    ]);
  });

  it('shows only owned real labels, pages choices, and fences replays and other tenants', async () => {
    const stranger = await fixture.customer({ telegramUserId: '791002' });
    await fixture.service({ customerId: stranger, panelId });
    for (let n = 0; n < 6; n += 1) {
      const serviceId = await fixture.service({
        customerId,
        panelId,
        state: n === 1 ? 'EXPIRED' : 'ACTIVE',
        ...(n === 2 ? { orderPurpose: 'TRIAL' } : {}),
      });
      // All six creation instants fall in one JavaScript millisecond.
      await ctx.container.database.db.execute(sql`
        UPDATE services SET created_at = '2026-01-02T00:00:00Z'::timestamptz + ${n + 1}::int * interval '100 microseconds',
          traffic_used_bytes = CASE WHEN ${n}::int IN (3, 4) THEN traffic_limit_bytes ELSE traffic_used_bytes END,
          usage_synced_at = CASE WHEN ${n}::int = 3 THEN now() WHEN ${n}::int = 4 THEN now() - interval '1 day' ELSE NULL END
        WHERE id = ${serviceId}
      `);
    }
    const id = randomUUID();
    const now = new Date();
    expect(await uow.run(tenantA, (tx) => repo.open(tenantA, thread, id, now, tx))).not.toBeNull();
    const page = await uow.run(tenantA, (tx) =>
      repo.offer(tenantA, thread, id, now, tx, { maximumUsageAgeMs: 600_000 }),
    );
    expect(page?.choices).toHaveLength(5);
    expect(page?.choices.map((one) => one.status)).toEqual(
      expect.arrayContaining(['EXHAUSTED', 'EXPIRED', 'UNKNOWN_USAGE']),
    );
    expect(page?.choices.some((one) => one.trial)).toBe(true);
    expect(page?.choices.every((one) => one.label.startsWith('nx') && one.plan === 'plan')).toBe(
      true,
    );
    expect(page?.cursor).not.toBeNull();
    const later = new Date(now.getTime() + 600_001);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.offer(tenantA, thread, id, later, tx, { before: page!.cursor! }),
      ),
    ).toBeNull();
    const renewed = await uow.run(tenantA, (tx) => repo.offer(tenantA, thread, id, later, tx));
    expect(renewed?.choices.map((one) => one.label)).toEqual(page?.choices.map((one) => one.label));
    expect(renewed?.cursor).not.toBe(page?.cursor);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.offer(tenantA, thread, id, later, tx, { before: page!.cursor! }),
      ),
    ).toBeNull();
    const next = await uow.run(tenantA, (tx) =>
      repo.offer(tenantA, thread, id, later, tx, { before: renewed!.cursor! }),
    );
    expect(next?.choices).toHaveLength(1);
    expect(page?.choices.map((one) => one.label)).not.toContain(next?.choices[0]?.label);
    const old = { challenge: page!.challenge!, number: 1 };
    expect(await uow.run(tenantA, (tx) => repo.choose(tenantA, thread, id, old, later, tx))).toBe(
      false,
    );
    const choice = { challenge: next!.challenge!, number: 1 };
    expect(
      await uow.run(tenantB, (tx) => repo.choose(tenantB, thread, id, choice, later, tx)),
    ).toBe(false);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.choose(tenantA, { ...thread, customerId: stranger }, id, choice, later, tx),
      ),
    ).toBe(false);
    const attempts = await Promise.all(
      Array.from({ length: 2 }, () =>
        uow.run(tenantA, (tx) => repo.choose(tenantA, thread, id, choice, later, tx)),
      ),
    );
    expect(attempts.sort()).toEqual([false, true]);
    const selected = await uow.run(tenantA, (tx) => repo.selectedService(tenantA, thread, id, tx));
    expect(selected?.state).toBe('ACTIVE');
  });

  it('returns no selection for an empty list, and expires a choice on the control epoch boundary', async () => {
    const id = randomUUID();
    const now = new Date();
    await uow.run(tenantA, (tx) => repo.open(tenantA, thread, id, now, tx));
    expect(await uow.run(tenantA, (tx) => repo.offer(tenantA, thread, id, now, tx))).toEqual({
      challenge: null,
      choices: [],
      cursor: null,
    });
    await fixture.service({ customerId, panelId });
    const page = await uow.run(tenantA, (tx) => repo.offer(tenantA, thread, id, now, tx));
    expect(page?.choices).toHaveLength(1);
    const expires = new Date(now.getTime() + 600_001);
    const choice = { challenge: page!.challenge!, number: 1 };
    expect(
      await uow.run(tenantA, (tx) => repo.choose(tenantA, thread, id, choice, expires, tx)),
    ).toBe(false);
    await ctx.container.database.db.execute(sql`
      UPDATE business_conversations SET control_epoch = control_epoch + 1 WHERE id = ${thread.threadId}
    `);
    expect(await uow.run(tenantA, (tx) => repo.choose(tenantA, thread, id, choice, now, tx))).toBe(
      false,
    );
    expect(await uow.run(tenantA, (tx) => repo.offer(tenantA, thread, id, now, tx))).toBeNull();
  });

  it('shows the current verified Mirza title and keeps the ordinary paid order snapshot', async () => {
    const productId = await fixture.product(panelId, 'Renamed Mirza plan');
    const adoptedOrder = randomUUID();
    const adoptedService = randomUUID();
    const db = ctx.container.database.db;
    await db.execute(sql`UPDATE products SET audience = 'HIDDEN' WHERE id = ${productId}`);
    await db.execute(sql`
      INSERT INTO legacy_product_shapes
        (id, tenant_id, shape_key, duration_days, traffic_bytes, is_custom, product_id)
      VALUES (${randomUUID()}, ${SEED_IDS.tenantA}, 'test-service-selection-shape', 30, 53687091200,
              false, ${productId})
    `);
    await db.execute(sql`
      INSERT INTO orders
        (id, tenant_id, customer_id, state, purpose, origin, product_id, panel_id, line_title,
         line_duration_days, line_traffic_bytes, line_unit_price_amount, line_quantity,
         subtotal_amount, discount_amount, total_amount, currency, quote, settled_at, confirmed_at,
         source, source_ref)
      VALUES (${adoptedOrder}, ${SEED_IDS.tenantA}, ${customerId}, 'PAID', 'NEW_SERVICE',
              'LEGACY_ADOPTION', ${productId}, ${panelId}, 'Original imported plan', 30,
              53687091200, 0, 1, 0, 0, 0, 'IRT', '{}'::jsonb, now(), now(), 'MIRZA', 'invoice:791003')
    `);
    await db.execute(sql`
      INSERT INTO services
        (id, tenant_id, customer_id, order_id, panel_id, product_id, provider_username, state,
         delivery_state, traffic_limit_bytes, traffic_used_bytes, expires_at, provisioned_at,
         delivered_at, source, source_ref)
      VALUES (${adoptedService}, ${SEED_IDS.tenantA}, ${customerId}, ${adoptedOrder}, ${panelId},
              ${productId}, 'mirza_owned', 'ACTIVE', 'DELIVERED', 53687091200, 0,
              now() + interval '10 days', now(), now(), 'MIRZA', 'invoice:791003')
    `);
    await fixture.service({ customerId, panelId, productId });
    const id = randomUUID();
    const now = new Date();
    await uow.run(tenantA, (tx) => repo.open(tenantA, thread, id, now, tx));
    const page = await uow.run(tenantA, (tx) => repo.offer(tenantA, thread, id, now, tx));
    expect(page?.choices).toHaveLength(2);
    expect(page?.choices.find((choice) => choice.label === 'mirza_owned')?.plan).toBe(
      'Renamed Mirza plan',
    );
    expect(page?.choices.find((choice) => choice.label.startsWith('nx'))?.plan).toBe('plan');
  });

  it('moves a transferable selection with service ownership and keeps the original order private', async () => {
    const recipient = await fixture.customer({ telegramUserId: '791004' });
    const productId = await fixture.product(panelId, 'Current product label');
    const serviceId = await fixture.service({ customerId, panelId, productId });
    const previousEpisode = randomUUID();
    const now = new Date();
    await uow.run(tenantA, (tx) => repo.open(tenantA, thread, previousEpisode, now, tx));
    const before = await uow.run(tenantA, (tx) =>
      repo.offer(tenantA, thread, previousEpisode, now, tx),
    );
    expect(before?.choices[0]?.plan).toBe('plan');
    const db = ctx.container.database.db;
    await db.transaction(async (tx) => {
      // Use the same durable ownership record required by the production transfer trigger.
      await tx.execute(sql`
        INSERT INTO service_ownership_transfers
          (id, tenant_id, service_id, from_customer_id, to_customer_id, bot_instance_id,
           idempotency_key, actor_type, correlation_id)
        VALUES (${randomUUID()}, ${SEED_IDS.tenantA}, ${serviceId}, ${customerId}, ${recipient},
                ${SEED_IDS.botA1}, 'test-selection-transfer', 'CUSTOMER', 'test-selection-transfer')
      `);
      await tx.execute(sql`UPDATE services SET customer_id = ${recipient} WHERE id = ${serviceId}`);
    });
    expect(
      await uow.run(tenantA, (tx) =>
        repo.choose(
          tenantA,
          thread,
          previousEpisode,
          {
            challenge: before!.challenge!,
            number: 1,
          },
          now,
          tx,
        ),
      ),
    ).toBe(false);
    expect(
      (await uow.run(tenantA, (tx) => repo.offer(tenantA, thread, previousEpisode, now, tx)))
        ?.choices,
    ).toEqual([]);
    const newThread = { ...thread, threadId: randomUUID(), customerId: recipient };
    await db.execute(sql`
      INSERT INTO business_conversations
        (id, tenant_id, bot_instance_id, owner_telegram_user_id, chat_id, connection_row_id,
         peer_telegram_user_id, customer_id, control_epoch)
      VALUES (${newThread.threadId}, ${SEED_IDS.tenantA}, ${SEED_IDS.botA1}, '501001',
              '791004', ${connectionId}, '791004', ${recipient}, ${thread.epoch})
    `);
    const episode = randomUUID();
    await uow.run(tenantA, (tx) => repo.open(tenantA, newThread, episode, now, tx));
    const offered = await uow.run(tenantA, (tx) =>
      repo.offer(tenantA, newThread, episode, now, tx),
    );
    expect(offered?.choices.map((one) => one.plan)).toEqual(['Current product label']);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.choose(
          tenantA,
          newThread,
          episode,
          {
            challenge: offered!.challenge!,
            number: 1,
          },
          now,
          tx,
        ),
      ),
    ).toBe(true);
    expect(
      (await uow.run(tenantA, (tx) => repo.selectedService(tenantA, newThread, episode, tx)))?.id,
    ).toBe(serviceId);
  });
});
