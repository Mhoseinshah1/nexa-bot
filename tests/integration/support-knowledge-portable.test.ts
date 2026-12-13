import { SUPPORT_KNOWLEDGE_STEPS_IMPORT_SETTING_KEY } from '@nexa/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { withDatabaseScope } from '../../apps/api/src/infrastructure/persistence/database-scope';
import { DrizzleSupportKnowledgeRepository } from '../../apps/api/src/modules/control/support-knowledge/infrastructure/drizzle-support-knowledge.repository';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

describe('portable support knowledge', () => {
  let context: TestContext;
  let owner: ReturnType<typeof adminActorFor>;
  let ownerB: ReturnType<typeof adminActorFor>;
  const service = () => context.container.supportKnowledge;
  const row = {
    idempotencyKey: 'nexa-demo-win-01',
    content: {
      title: 'ویندوز: خطای Element not found',
      body: 'نسخهٔ برنامه و متن خطا را بررسی کنید.',
      category: 'CONNECTION',
      tags: ['IPv6', 'ویندوز'],
    },
    publish: true,
  };
  beforeAll(async () => {
    context = await createTestContext();
  }, 120_000);
  beforeEach(async () => {
    await context.reset();
    owner = adminActorFor(
      await createAdmin(context.container, tenantA, { username: 'kb-owner', roleKeys: ['owner'] }),
    );
    ownerB = adminActorFor(
      await createAdmin(context.container, tenantB, {
        username: 'kb-owner-b',
        roleKeys: ['owner'],
      }),
    );
  });
  afterAll(async () => {
    await context?.close();
  });

  it('advances scoped knowledge generations on articles and on FAQ writes from older paths', async () => {
    const db = context.applicationDatabase.db;
    const repo = new DrizzleSupportKnowledgeRepository(db);
    const generation = (scope: typeof tenantA) =>
      withDatabaseScope(scope, () => repo.generationForContext(scope));
    const before = await generation(tenantA);
    const other = await generation(tenantB);
    const created = await service().createArticle(tenantA, owner, {
      idempotencyKey: 'generation-article-create',
      content: row.content,
      publish: true,
    });
    const afterCreate = await generation(tenantA);
    expect(afterCreate).toBeGreaterThan(before);
    await service().setEnabled(tenantA, owner, created.id, {
      idempotencyKey: 'generation-article-disable',
      expectedVersion: created.version,
      enabled: false,
    });
    const afterDisable = await generation(tenantA);
    expect(afterDisable).toBe(afterCreate + 1n);

    const first = randomUUID();
    const second = randomUUID();
    const putFaq = (id: string) =>
      withDatabaseScope(tenantA, () =>
        db.execute(sql`
      INSERT INTO support_faqs (id, tenant_id, question, answer)
      VALUES (${id}, ${tenantA.tenantId}, 'سؤال آزمایشی', 'پاسخ آزمایشی')
    `),
      );
    await Promise.all([putFaq(first), putFaq(second)]);
    expect(await generation(tenantA)).toBe(afterDisable + 2n);
    expect(await generation(tenantB)).toBe(other);

    await expect(
      withDatabaseScope(tenantA, () =>
        db.transaction(async (tx) => {
          await tx.execute(sql`DELETE FROM support_faqs WHERE id = ${first}`);
          throw new Error('rollback the FAQ mutation');
        }),
      ),
    ).rejects.toThrow('rollback the FAQ mutation');
    expect(await generation(tenantA)).toBe(afterDisable + 2n);
    await withDatabaseScope(tenantA, () =>
      db.execute(sql`DELETE FROM support_faqs WHERE id = ${first}`),
    );
    expect(await generation(tenantA)).toBe(afterDisable + 3n);
    const cross = await withDatabaseScope(tenantB, () =>
      db.execute(sql`
      SELECT generation FROM support_knowledge_generations WHERE tenant_id = ${tenantA.tenantId}
    `),
    );
    expect(cross.rows).toEqual([]);
  });

  it('allows a single edit to commit while an earlier bulk edit holds another article', async () => {
    const db = context.applicationDatabase.db;
    const createArticle = (suffix: string) =>
      service().createArticle(tenantA, owner, {
        idempotencyKey: `generation-bulk-${suffix}`,
        content: { ...row.content, title: `${row.content.title} ${suffix}` },
        publish: true,
      });
    const first = await createArticle('first');
    const second = await createArticle('second');
    const repository = new DrizzleSupportKnowledgeRepository(db);
    const generation = () =>
      withDatabaseScope(tenantA, () => repository.generationForContext(tenantA));
    const before = await generation();
    let firstUpdated!: () => void;
    let rejectFirstUpdate!: (reason: unknown) => void;
    const firstUpdate = new Promise<void>((resolve, reject) => {
      firstUpdated = resolve;
      rejectFirstUpdate = reject;
    });
    let continueBulk!: () => void;
    const otherEdit = new Promise<void>((resolve) => {
      continueBulk = resolve;
    });

    const bulk = withDatabaseScope(tenantA, () =>
      db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
        await tx.execute(
          sql`UPDATE support_knowledge_articles SET body = 'bulk first' WHERE id = ${first.id}`,
        );
        firstUpdated();
        await otherEdit;
        await tx.execute(
          sql`UPDATE support_knowledge_articles SET body = 'bulk second' WHERE id = ${second.id}`,
        );
      }),
    );
    void bulk.catch(rejectFirstUpdate);

    try {
      await firstUpdate;
      await withDatabaseScope(tenantA, () =>
        db.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
          await tx.execute(
            sql`UPDATE support_knowledge_articles SET body = 'single second' WHERE id = ${second.id}`,
          );
        }),
      );
      expect(await generation()).toBe(before + 1n);
    } finally {
      continueBulk();
      await bulk;
    }
    expect(await generation()).toBe(before + 3n);
  });

  it('uses only matched rows after warming the knowledge cache and drops changed revisions at hydration', async () => {
    const c = context.container;
    await c.settingsService.set(tenantA, owner, {
      idempotencyKey: 'enable-cache-in-isolated-test',
      key: 'support.knowledge.cache_enabled',
      value: true,
      expectedVersion: null,
    });
    const source = await service().createArticle(tenantA, owner, {
      idempotencyKey: 'cached-sing-box-source',
      content: row.content,
      publish: true,
    });
    const subject = c.supportContext;
    const repository = subject['deps'].knowledge;
    const read = () => subject.build(tenantA, null, { query: row.content.title });
    const full = vi.spyOn(repository, 'activeForContext');
    const readById = repository.activeForContextIds!.bind(repository);
    const hydrate = vi.spyOn(repository, 'activeForContextIds');
    try {
      const cold = await read();
      const warm = await read();
      expect(cold.payload.knowledge).toEqual(warm.payload.knowledge);
      expect(warm.knowledgeVersions).toEqual([
        { source: 'KNOWLEDGE', id: source.id, version: source.version },
      ]);
      expect(full.mock.calls.filter((call) => call.length === 2)).toHaveLength(1);
      expect(hydrate).toHaveBeenLastCalledWith(tenantA, [source.id]);
      expect(
        (await subject.build(tenantB, null, { query: row.content.title })).payload.knowledge,
      ).toEqual([]);

      hydrate.mockImplementationOnce(async (scope, ids) => {
        await service().setEnabled(tenantA, owner, source.id, {
          idempotencyKey: 'disable-cache-source',
          expectedVersion: source.version,
          enabled: false,
        });
        return readById(scope, ids);
      });
      expect((await read()).payload.knowledge).toEqual([]);
      expect((await read()).payload.knowledge).toEqual([]);
    } finally {
      hydrate.mockRestore();
      full.mockRestore();
    }
  });

  it('keeps deployed PostgreSQL-format legacy FAQ IDs in the send-time provenance', async () => {
    const c = context.container;
    const id = '12345678-1234-1234-1234-123456789abc';
    await c.database.db.execute(sql`
      INSERT INTO support_faqs (id, tenant_id, question, answer, status)
      VALUES (${id}, ${tenantA.tenantId}, 'خطای آزمایشی 0x999888', 'پاسخ آزمایشی', 'ACTIVE')
    `);
    const snapshot = await c.supportContext.build(tenantA, null, { query: '0x999888' });
    expect(snapshot.knowledgeVersions).toEqual([{ source: 'FAQ', id, version: 1 }]);
    await expect(snapshot.knowledgeStillCurrent?.()).resolves.toBe(true);
    await c.database.db.execute(
      sql`UPDATE support_faqs SET version = version + 1 WHERE id = ${id}`,
    );
    await expect(snapshot.knowledgeStillCurrent?.()).resolves.toBe(false);
  });

  it('excludes overdue knowledge from automatic context and reaffirms the same revision', async () => {
    const c = context.container;
    const original = await service().createArticle(tenantA, owner, {
      idempotencyKey: 'reviewable-app-reference',
      content: { ...row.content, category: 'APPS' },
      publish: true,
    });
    expect(original).toMatchObject({ reviewedRevision: 1, reviewIntervalDays: 30 });
    const before = await c.supportContext.build(tenantA, null, { query: original.title });
    expect(before.payload.knowledge).toHaveLength(1);
    await c.database.db.execute(sql`
      UPDATE support_knowledge_articles SET reviewed_at = now() - interval '31 days' WHERE id = ${original.id}
    `);
    expect(
      (await c.supportContext.build(tenantA, null, { query: original.title })).payload.knowledge,
    ).toEqual([]);
    await expect(before.knowledgeStillCurrent?.()).resolves.toBe(false);
    const draft = await c.supportContext.build(tenantA, null, {
      query: original.title,
      assist: true,
    });
    expect(draft.payload.knowledge).toMatchObject([{ question: original.title, reviewDue: true }]);
    await expect(draft.knowledgeStillCurrent?.()).resolves.toBe(true);

    const input = { idempotencyKey: 'reaffirm-app-reference', expectedVersion: original.version };
    const confirmed = await service().confirmArticleReview(tenantA, owner, original.id, input);
    expect(confirmed).toMatchObject({
      revision: original.revision,
      reviewedRevision: original.revision,
      version: original.version + 1,
    });
    expect(await service().confirmArticleReview(tenantA, owner, original.id, input)).toEqual(
      confirmed,
    );
    await expect(
      service().confirmArticleReview(tenantA, owner, original.id, {
        ...input,
        idempotencyKey: 'stale-reaffirm-app-reference',
      }),
    ).rejects.toMatchObject({ code: 'support_knowledge.version_conflict' });
    expect(
      (await c.supportContext.build(tenantA, null, { query: original.title })).payload.knowledge,
    ).toHaveLength(1);
    const history = await c.database.db.execute(
      sql`SELECT count(*)::int AS count FROM support_knowledge_revisions WHERE article_id = ${original.id}`,
    );
    expect(history.rows).toEqual([{ count: 1 }]);
  });

  it('takes the bounded fallback when an approved FAQ contains a credential or price', async () => {
    const c = context.container;
    await c.settingsService.set(tenantA, owner, {
      idempotencyKey: 'enable-cache-sensitive-faq-test',
      key: 'support.knowledge.cache_enabled',
      value: true,
      expectedVersion: null,
    });
    await c.database.db.execute(sql`
      INSERT INTO support_faqs (id, tenant_id, question, answer, status)
      VALUES (${randomUUID()}, ${tenantA.tenantId}, 'اندروید راهنما', 'password is syntheticcredential987 and 1234567 تومان', 'ACTIVE')
    `);
    const repo = c.supportContext['deps'].faqs;
    const hydrate = vi.spyOn(repo, 'activeForContextIds');
    const fallback = vi.spyOn(repo, 'prefilterForContext');
    try {
      const read = () =>
        c.supportContext.build(tenantA, null, { query: 'اندروید علی@example.test 02155501234' });
      await read();
      await read();
      expect(hydrate).not.toHaveBeenCalled();
      expect(fallback).toHaveBeenCalledTimes(2);
      expect(fallback).toHaveBeenLastCalledWith(tenantA, ['اندروید', 'android'], 20);
    } finally {
      fallback.mockRestore();
      hydrate.mockRestore();
    }
  });

  it('recalculates the review interval when published content moves to payment guidance', async () => {
    const general = await service().createArticle(tenantA, owner, {
      idempotencyKey: 'review-general',
      content: { ...row.content, category: 'GENERAL' },
      publish: true,
    });
    expect(general.reviewIntervalDays).toBe(90);
    const payment = await service().updateArticle(tenantA, owner, general.id, {
      idempotencyKey: 'review-payment',
      expectedVersion: general.version,
      content: {
        ...row.content,
        category: 'PAYMENTS',
        title: 'راهنمای پرداخت',
        body: 'روش پرداخت را از ربات بررسی کنید.',
      },
    });
    expect(payment).toMatchObject({ revision: 2, reviewedRevision: 2, reviewIntervalDays: 30 });
  });

  it('previews legacy rows, keeps publish:true a draft, and classifies retries and conflicts', async () => {
    const document = [
      row,
      { ...row, content: { ...row.content, category: 'CUSTOM' } },
      { ...row, content: { ...row.content, body: 'vless://synthetic-private.example/auth' } },
    ];
    const preview = await service().previewImport(tenantA, owner, document);
    expect(preview.rows.map(({ status }) => status)).toEqual(['NEW', 'INVALID', 'INVALID']);
    const request = { document, rows: [0, 2], idempotencyKey: 'kb-import-first' };
    const imported = await service().importDrafts(tenantA, owner, request);
    expect(imported.rows.map(({ status }) => status)).toEqual(['IMPORTED', 'INVALID']);
    expect(await service().importDrafts(tenantA, owner, request)).toEqual(imported);
    expect(
      (
        await service().importDrafts(tenantA, owner, {
          ...request,
          idempotencyKey: 'kb-import-second',
        })
      ).rows[0]?.status,
    ).toBe('UNCHANGED');
    const [article] = await service().listArticles(tenantA, owner, {});
    expect(article).toMatchObject({
      title: row.content.title,
      state: 'DRAFT',
      revision: 0,
      enabled: false,
    });
    expect(
      await service().previewMatches(tenantA, owner, { question: 'Element not found' }),
    ).toMatchObject({ matches: [] });
    expect(
      await service().previewMatches(tenantA, owner, {
        question: 'Element not found',
        draftIds: [article!.id],
      }),
    ).toMatchObject({ matches: [{ state: 'DRAFT', automation: 'HUMAN_REVIEW' }] });
    expect(
      (
        await service().previewImport(tenantA, owner, [
          { ...row, content: { ...row.content, body: 'گام تازه' } },
        ])
      ).rows[0]?.status,
    ).toBe('CONFLICT');
    await expect(
      service().previewMatches(tenantB, ownerB, {
        question: 'Element not found',
        draftIds: [article!.id],
      }),
    ).rejects.toMatchObject({ code: 'support_knowledge.not_found' });
    expect(await service().exportArticles(tenantB, ownerB, { ids: [article!.id] })).toEqual({
      version: 1,
      articles: [],
    });
  });

  it('imports all 46 legacy-shaped rows as drafts and preserves the operator restriction after review', async () => {
    const subjects = `QuillRelay amber birch comet dune elm fern gable harbor iris jade kelp linen
      maple nebula olive pearl quartz reed spruce tulip umber violet willow yarrow zinc alder
      brook cloud delta ember frost grove hazel island jasmine lantern meadow orbit pebble
      ridge saffron thunder upland valley zephyr`.split(/\s+/u);
    const restrictedTitle = 'خطای آزمایشی QuillRelay';
    const document = subjects.map((subject, index) => {
      const category = index < 27 ? 'CONNECTION' : index < 45 ? 'APPS' : 'GENERAL';
      return {
        idempotencyKey: `kb-legacy-fixture-${index}`,
        publish: true,
        content: {
          title: index === 0 ? restrictedTitle : `نمونه ${subject}`,
          body:
            index === 0
              ? 'فقط برای اپراتور: تنظیمات خطای QuillRelay را بررسی کنید.'
              : `گزینه آزمایشی ${subject} را در صفحه تنظیمات بررسی کنید.`,
          category,
          tags: [category.toLowerCase(), 'آزمایشی'],
        },
      };
    });
    const rows = document.map((_, index) => index);
    const imported = await service().importDrafts(tenantA, owner, {
      document,
      rows,
      idempotencyKey: 'import-legacy-46',
    });
    expect(imported.rows).toHaveLength(46);
    expect(imported.rows.filter(({ status }) => status !== 'IMPORTED')).toEqual([]);

    const drafts = await service().listArticles(tenantA, owner, {});
    expect(drafts).toHaveLength(46);
    expect(await service().listArticles(tenantB, ownerB, {})).toEqual([]);
    const byTitle = new Map(document.map(({ content }) => [content.title, content]));
    for (const draft of drafts) {
      expect(byTitle.has(draft.title)).toBe(true);
      expect(draft).toMatchObject({ ...byTitle.get(draft.title), state: 'DRAFT', enabled: false });
      await service().publishArticle(tenantA, owner, draft.id, {
        idempotencyKey: `review-legacy-${draft.id}`,
        expectedVersion: draft.version,
      });
    }
    const approved = await service().listArticles(tenantA, owner, {});
    expect(approved.filter(({ state }) => state === 'APPROVED')).toHaveLength(46);
    const preview = await service().previewMatches(tenantA, owner, { question: 'QuillRelay' });
    expect(approved.find(({ title }) => title === restrictedTitle)).toMatchObject({
      externalRef: document[0]?.idempotencyKey,
      portableMetadata: { automation: 'HUMAN_REVIEW' },
    });
    expect(preview.matches).toEqual([]);
  });

  it('rejects private links, identifiers and invalid Unicode without aborting selected valid rows', async () => {
    const content = row.content;
    const document = {
      version: 1,
      articles: [
        {
          externalId: 'zed-kb-20261205-win-01',
          content: {
            ...content,
            body: 'راهنمای https://support.apple.com/guide/iphone/ و https://support.google.com/chrome/answer/95414 و https://support.microsoft.com/en-us/windows/fix-network-7a46d995-a9aa-4235-8eca-584c1643aa88 را ببینید. ⚡️',
          },
        },
        {
          externalId: 'WIN-02',
          content: { ...content, body: 'https://support.apple.com/guide/iphone/#credential' },
        },
        {
          externalId: 'WIN-03',
          content: { ...content, body: 'https://support.apple.com/private/access' },
        },
        { externalId: '01900000-0000-7000-8000-000000000001', content },
        { externalId: 'WIN-05', content, metadata: { related: ['ghp_syntheticcredential'] } },
        { externalId: 'WIN-06', content: { ...content, body: 'متن\0معیوب' } },
        { externalId: 'WIN-07', content, metadata: { aliases: ['invalid\ud800'] } },
        {
          externalId: 'WIN-08',
          content: { ...content, body: 'https://support.apple.com/private/%2e%2e/guide' },
        },
      ],
    };
    const result = await service().importDrafts(tenantA, owner, {
      document,
      rows: [0, 1, 2, 3, 4, 5, 6, 7],
      idempotencyKey: 'privacy-and-unicode',
    });
    expect(result.rows.map(({ status, fields }) => ({ status, fields }))).toEqual([
      { status: 'IMPORTED', fields: undefined },
      ...Array.from({ length: 4 }, () => ({ status: 'INVALID', fields: ['privacy'] })),
      ...Array.from({ length: 2 }, () => ({ status: 'INVALID', fields: ['unicode'] })),
      { status: 'INVALID', fields: ['privacy'] },
    ]);
    expect((await service().exportArticles(tenantA, owner, {})).articles).toHaveLength(1);
  });

  it('keeps an approved legacy operator marker out of automatic retrieval', async () => {
    const restricted = await service().createArticle(tenantA, owner, {
      idempotencyKey: 'legacy-operator-marker',
      content: { ...row.content, body: 'فقط\u200cبرای اپراتور: تنظیمات این خطا را بررسی کنید.' },
      publish: true,
    });
    const safe = await service().createArticle(tenantA, owner, {
      idempotencyKey: 'legacy-approved-safe',
      content: row.content,
      publish: true,
    });
    expect(restricted).toMatchObject({ state: 'APPROVED' });
    expect(restricted.portableMetadata).toBeUndefined();
    const preview = await service().previewMatches(tenantA, owner, {
      question: 'Windows Element not found',
    });
    expect(preview.matches.map((match) => match.reference)).toEqual([safe.id]);
    const listed = await service().listArticles(tenantA, owner, {});
    expect(listed.find((article) => article.id === restricted.id)).toMatchObject({
      body: restricted.body,
      state: 'APPROVED',
    });
  });

  it('reviews, validates and versions troubleshooting step metadata with portable knowledge', async () => {
    const safeText = 'صفحه تنظیمات برنامه را باز کنید.';
    const content = row.content;
    const valid = {
      externalId: 'approved-steps',
      content,
      metadata: { steps: [{ no: 1, text: safeText }] },
    };
    const documents = [
      valid,
      {
        externalId: 'private-step',
        content,
        metadata: { steps: [{ no: 1, text: 'https://support.apple.com/private/access' }] },
      },
      { externalId: 'out-of-order', content, metadata: { steps: [{ no: 2, text: safeText }] } },
      {
        externalId: 'review-step',
        content: { ...content, title: 'مراحل بازبینی دیگر' },
        metadata: { steps: [{ no: 1, text: 'Execute netsh winsock reset.' }] },
      },
      {
        externalId: 'operator-step',
        content: { ...content, title: 'راهنمای دیگر شبکه' },
        metadata: {
          automation: 'AUTOMATIC',
          steps: [{ no: 1, text: 'Execute netsh winsock reset.' }],
        },
      },
    ];
    expect(
      await service().previewImport(tenantA, owner, { version: 1, articles: [valid] }),
    ).toMatchObject({ rows: [{ status: 'INVALID', fields: ['metadata.steps'] }] });
    expect(
      await service().importDrafts(tenantA, owner, {
        document: { version: 1, articles: [valid] },
        rows: [0],
        idempotencyKey: 'steps-read-first',
      }),
    ).toMatchObject({ rows: [{ status: 'INVALID', fields: ['metadata.steps'] }] });
    expect(await service().listArticles(tenantA, owner, {})).toEqual([]);
    await context.container.settingsService.set(tenantA, owner, {
      key: SUPPORT_KNOWLEDGE_STEPS_IMPORT_SETTING_KEY,
      value: true,
      expectedVersion: null,
      idempotencyKey: 'steps-reader-floor-enabled',
    });
    const result = await service().importDrafts(tenantA, owner, {
      document: { version: 1, articles: documents },
      rows: [0, 1, 2, 3, 4],
      idempotencyKey: 'steps-review',
    });
    expect(result.rows.map(({ status }) => status)).toEqual([
      'IMPORTED',
      'INVALID',
      'INVALID',
      'IMPORTED',
      'IMPORTED',
    ]);
    expect(result.rows[1]?.fields).toEqual(['privacy']);
    const drafts = await service().listArticles(tenantA, owner, {});
    expect(drafts.find(({ externalRef }) => externalRef === 'operator-step')).toMatchObject({
      state: 'DRAFT',
      portableMetadata: { automation: 'OPERATOR_ONLY' },
    });
    const unsafeDraft = drafts.find(({ externalRef }) => externalRef === 'review-step');
    if (unsafeDraft === undefined) throw new Error('Expected the human-review step draft.');
    await expect(
      service().updateArticle(tenantA, owner, unsafeDraft.id, {
        idempotencyKey: 'promote-risky-step',
        expectedVersion: unsafeDraft.version,
        content: { ...content, title: unsafeDraft.title },
        automation: 'AUTOMATIC',
      }),
    ).rejects.toThrow('This knowledge requires human handling.');
    const draft = drafts.find(({ externalRef }) => externalRef === valid.externalId);
    expect(draft).toMatchObject({
      state: 'DRAFT',
      portableMetadata: { steps: valid.metadata.steps },
    });
    if (draft === undefined) throw new Error('Expected the review draft.');
    await service().publishArticle(tenantA, owner, draft.id, {
      idempotencyKey: 'approve-steps',
      expectedVersion: draft.version,
    });
    const exported = await service().exportArticles(tenantA, owner, { state: 'APPROVED' });
    expect(exported.articles).toMatchObject([
      { externalId: valid.externalId, metadata: { steps: valid.metadata.steps } },
    ]);
    const preview = await service().previewImport(tenantA, owner, {
      version: 1,
      articles: [
        { ...valid, metadata: { steps: [{ no: 1, text: 'صفحه برنامه را دوباره بررسی کنید.' }] } },
      ],
    });
    expect(preview.rows[0]).toMatchObject({ status: 'CONFLICT' });
  });

  it('round-trips approved knowledge as a draft and enforces review policies immediately', async () => {
    const document = {
      version: 1,
      articles: [
        {
          externalId: 'WIN-01',
          content: {
            ...row.content,
            body: 'متن خطا را با راهنمای https://support.microsoft.com/windows مقایسه کنید.',
          },
          metadata: {
            reference: 'WIN-01',
            platform: 'WINDOWS',
            errorSignatures: ['Element not found'],
            automation: 'AUTOMATIC',
          },
        },
        {
          externalId: 'WIN-02',
          content: {
            ...row.content,
            title: 'حذف تنظیمات شبکه در ویندوز',
            body: 'Execute netsh winsock reset.',
          },
          metadata: { reference: 'WIN-02', platform: 'WINDOWS', automation: 'AUTOMATIC' },
        },
      ],
    };
    await service().importDrafts(tenantA, owner, {
      document,
      rows: [0, 1],
      idempotencyKey: 'round-trip-v1',
    });
    const articles = await service().listArticles(tenantA, owner, {});
    const safe = articles.find(({ externalRef }) => externalRef === 'WIN-01')!;
    const restricted = articles.find(({ externalRef }) => externalRef === 'WIN-02')!;
    expect(safe.state).toBe('DRAFT');
    expect(restricted).toMatchObject({
      enabled: false,
      portableMetadata: { automation: 'OPERATOR_ONLY' },
    });
    const approved = await service().publishArticle(tenantA, owner, safe.id, {
      idempotencyKey: 'approve-win-01',
      expectedVersion: safe.version,
    });
    await service().publishArticle(tenantA, owner, restricted.id, {
      idempotencyKey: 'approve-win-02',
      expectedVersion: restricted.version,
    });
    expect(
      await service().previewMatches(tenantA, owner, { question: 'Windows Element not found' }),
    ).toMatchObject({ matches: [{ reference: 'WIN-01', reason: 'EXACT_SIGNATURE' }] });
    expect(
      await service().previewMatches(tenantA, owner, { question: 'iOS Element not found' }),
    ).toMatchObject({ matches: [] });
    const exported = await service().exportArticles(tenantA, owner, { state: 'APPROVED' });
    expect(exported.articles).toHaveLength(2);
    const snapshot = await context.container.supportContext.build(tenantA, null, {
      query: 'Windows Element not found',
    });
    expect(snapshot.payload.knowledge).toEqual([
      expect.objectContaining({ source: 'KNOWLEDGE', question: row.content.title }),
    ]);
    await expect(snapshot.knowledgeStillCurrent?.()).resolves.toBe(true);
    await service().importDrafts(tenantB, ownerB, {
      document: exported,
      rows: [0, 1],
      idempotencyKey: 'import-round-trip',
    });
    expect((await service().listArticles(tenantB, ownerB, {})).map(({ state }) => state)).toEqual([
      'DRAFT',
      'DRAFT',
    ]);
    await service().setEnabled(tenantA, owner, safe.id, {
      idempotencyKey: 'disable-win-01',
      expectedVersion: approved.version,
      enabled: false,
    });
    await expect(snapshot.knowledgeStillCurrent?.()).resolves.toBe(false);
    expect(
      await service().previewMatches(tenantA, owner, { question: 'Windows Element not found' }),
    ).toMatchObject({ matches: [] });
  });

  it('serializes imports and enforces the quota on the same tenant snapshot', async () => {
    await context.container.database.db.execute(sql`
      INSERT INTO support_knowledge_articles (id, tenant_id, source, state, title, body, category)
      SELECT gen_random_uuid(), ${tenantA.tenantId}::uuid, 'MANUAL', 'DRAFT',
        'Fixture ' || n, 'Fixture documentation.', 'GENERAL'
      FROM generate_series(1, 999) n
    `);
    const results = await Promise.all(
      ['kb-concurrent-a', 'kb-concurrent-b'].map((idempotencyKey) =>
        service().importDrafts(tenantA, owner, { document: [row], rows: [0], idempotencyKey }),
      ),
    );
    expect(results.flatMap(({ rows }) => rows.map(({ status }) => status)).sort()).toEqual([
      'IMPORTED',
      'UNCHANGED',
    ]);
    const fresh = {
      ...row,
      idempotencyKey: 'kb-nexa-cap',
      content: { ...row.content, title: 'عیب‌یابی سیستم دیگر' },
    };
    expect(
      (
        await service().importDrafts(tenantA, owner, {
          document: [fresh],
          rows: [0],
          idempotencyKey: 'kb-cap-reached',
        })
      ).rows[0]?.status,
    ).toBe('LIMIT');
  });

  it('keeps the approved revision until an explicit, version-checked replacement review', async () => {
    const first = await service().importDrafts(tenantA, owner, {
      document: [row],
      rows: [0],
      idempotencyKey: 'replacement-base',
    });
    const id = first.rows[0]?.articleId;
    if (id === undefined) throw new Error('Missing fixture article');
    const original = await service().publishArticle(tenantA, owner, id, {
      idempotencyKey: 'replacement-publish-base',
      expectedVersion: 1,
    });
    async function propose(body: string, key: string) {
      const document = [{ ...row, content: { ...row.content, body } }];
      const preview = (await service().previewImport(tenantA, owner, document)).rows[0];
      expect(preview).toMatchObject({
        status: 'CONFLICT',
        articleId: id,
        expectedVersion: original.version,
      });
      const result = await service().importDrafts(tenantA, owner, {
        document,
        rows: [0],
        idempotencyKey: key,
        replacements: [{ row: 0, articleId: id, expectedVersion: original.version }],
      });
      const proposalId = result.rows[0]?.articleId;
      if (proposalId === undefined || proposalId === id)
        throw new Error('Missing replacement draft');
      return proposalId;
    }
    const replacement = await propose(
      'متن راهنمای بررسی به‌روزشده را ببینید.',
      'replacement-first-draft',
    );
    const stale = await propose('اول نسخهٔ نرم‌افزار را بخوانید.', 'replacement-second-draft');
    const before = await service().revisions(tenantA, owner, id);
    expect(before.map(({ revision }) => revision)).toEqual([1]);
    expect(before[0]?.body).toBe(row.content.body);
    const result = await service().publishArticle(tenantA, owner, replacement, {
      idempotencyKey: 'replacement-publish-new',
      expectedVersion: 1,
    });
    expect(result).toMatchObject({ id, revision: 2, state: 'APPROVED' });
    await expect(
      service().publishArticle(tenantA, owner, stale, {
        idempotencyKey: 'replacement-publish-stale',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'support_knowledge.version_conflict' });
    const after = await service().revisions(tenantA, owner, id);
    expect(after.map(({ revision }) => revision)).toEqual([2, 1]);
    expect(after[1]?.body).toBe(row.content.body);
  });
});
