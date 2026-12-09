import { SUPPORT_KNOWLEDGE_STEPS_IMPORT_SETTING_KEY } from '@nexa/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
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
