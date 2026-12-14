import { describe, expect, it, vi } from 'vitest';
import { onlineManager } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  LearningCandidatesPage,
  ProposeKnowledgeButton,
  SupportKnowledgePage,
  contentOf,
} from '../../apps/web/src/pages/support-knowledge';
import { t } from '../../apps/web/src/i18n/web.fa';
import { NAV, resolve } from '../../apps/web/src/app';
import { renderPage, stubApi } from './harness';
import { openFilterPanel } from './ui-helpers';

/**
 * TB8 — the knowledge page, the learning-candidate queue and «پیشنهاد به‌عنوان دانش». Fixtures go
 * through the real API client and the contract's schemas.
 *
 * What this file defends: approve sends `edit: null` and the version read; «ویرایش و تأیید»
 * sends the EDITED text, not the proposal; reject sends no edit; a purged candidate cannot be
 * approved as is; an auto-rejected candidate names only the kinds found; review buttons are
 * not drawn without `support_knowledge.review`; an edit names the version it was opened from;
 * a create can be a draft; the filters reach the server; the propose button posts the reply.
 */

const ARTICLE_ID = '019500ab-cdef-7012-8345-6789abcdef01';
const CANDIDATE_ID = '019510ab-cdef-7012-8345-6789abcdef01';
const CHAT_ID = '019400ab-cdef-7012-8345-6789abcdef01';
const OUTBOUND_ID = '019410ab-cdef-7012-8345-6789abcdef01';

const article = (overrides: Record<string, unknown> = {}) => ({
  id: ARTICLE_ID,
  source: 'LEARNED',
  state: 'APPROVED',
  enabled: true,
  title: 'چطور لینک را وارد کنم؟',
  body: 'از «سرویس‌های من» کپی کنید.',
  category: 'APPS',
  tags: ['v2rayNG'],
  revision: 2,
  version: 4,
  createdAt: '2026-10-01T09:00:00.000Z',
  updatedAt: '2026-10-02T09:00:00.000Z',
  ...overrides,
});

const candidate = (overrides: Record<string, unknown> = {}) => ({
  id: CANDIDATE_ID,
  state: 'PENDING',
  title: 'پیشنهاد: اتصال در اندروید',
  body: 'برنامه را ببندید و باز کنید.',
  category: 'CONNECTION',
  tags: ['اندروید'],
  rationale: 'برای همه یکسان است.',
  confidence: 'HIGH',
  rejectReason: null,
  sensitiveKinds: [],
  conversationId: CHAT_ID,
  sourceCount: 2,
  provider: 'OPENAI',
  model: 'gpt-test',
  articleId: null,
  replacesArticleId: null,
  assisted: false,
  version: 3,
  createdAt: '2026-10-03T09:00:00.000Z',
  reviewedAt: null,
  ...overrides,
});

const calls = (api: ReturnType<typeof stubApi>, method: string, fragment: string) =>
  api.calls.filter((call) => call.method === method && call.url.includes(fragment));

describe('the knowledge page', () => {
  function page(
    mayReview = true,
    rows = [
      article(),
      article({
        id: `${ARTICLE_ID.slice(0, -2)}02`,
        state: 'DRAFT',
        revision: 0,
        version: 1,
        source: 'MANUAL',
        title: 'پیش‌نویس',
      }),
    ],
    mayRunModel = false,
  ) {
    const revisionAt = '2026-10-02T09:00:00.000Z';
    const empty = {
      start: revisionAt,
      end: revisionAt,
      recordedOffers: 0,
      recordedRuns: 0,
      eligibleRuns: 0,
      acceptedCitations: 0,
      businessPositive: 0,
      businessNegative: 0,
      ticketOutcomes: [],
    };
    const api = stubApi([
      { url: '/support-knowledge/articles', method: 'GET', body: { articles: rows } },
      { url: '/support-knowledge/articles', method: 'POST', body: article({ source: 'MANUAL' }) },
      {
        url: `/support-knowledge/articles/${ARTICLE_ID}`,
        method: 'PUT',
        body: article({ revision: 3, version: 5 }),
      },
      { url: '/publish', method: 'POST', body: article() },
      { url: '/retire', method: 'POST', body: article({ state: 'RETIRED' }) },
      { url: '/enabled', method: 'POST', body: article({ enabled: false }) },
      {
        url: `/support-knowledge/articles/${ARTICLE_ID}/effectiveness`,
        body: {
          revision: 2,
          revisionAt,
          asOf: '2026-10-03T09:00:00.000Z',
          before: {
            ...empty,
            start: '2026-09-02T09:00:00.000Z',
            recordedOffers: 2,
            recordedRuns: 3,
            eligibleRuns: 7,
          },
          after: { ...empty, end: '2026-10-03T09:00:00.000Z', acceptedCitations: 1 },
        },
      },
      {
        url: `/support-knowledge/articles/${ARTICLE_ID}/revisions`,
        body: {
          revisions: [
            {
              revision: 2,
              origin: 'MANUAL',
              title: 'دوم',
              body: 'b2',
              category: 'APPS',
              tags: [],
              reviewerAdminId: null,
              createdAt: '2026-10-02T09:00:00.000Z',
            },
            {
              revision: 1,
              origin: 'CANDIDATE',
              title: 'اول',
              body: 'b1',
              category: 'APPS',
              tags: [],
              reviewerAdminId: null,
              createdAt: '2026-10-01T09:00:00.000Z',
            },
          ],
        },
      },
    ]);
    renderPage(
      <SupportKnowledgePage denied={false} mayReview={mayReview} mayRunModel={mayRunModel} />,
    );
    return api;
  }

  it('lists articles with source, state and the live revision, and says only approved reaches customers', async () => {
    page();
    expect(await screen.findByText('چطور لینک را وارد کنم؟')).toBeInTheDocument();
    expect(screen.getByText(t('web.sk_only_approved'))).toBeInTheDocument();
    expect(screen.getAllByText(t('web.sk_source_learned')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(t('web.sk_state_draft')).length).toBeGreaterThan(0);
  });

  it('shows recorded coverage beside revision outcomes for a permitted operator', async () => {
    page(false, [article()], true);
    fireEvent.click(await screen.findByRole('button', { name: t('web.sk_revisions') }));
    const report = await screen.findByRole('table', { name: t('web.sk_effectiveness') });
    const coverage = within(report).getByText(t('web.sk_effectiveness_coverage')).closest('tr');
    expect(coverage).toBeTruthy();
    expect(coverage?.textContent).toContain('3 / 7');
    expect(within(report).getByText(t('web.sk_effectiveness_citations'))).toBeVisible();
  });

  it('filters for approved articles due for review without changing the server query', async () => {
    const api = page(false, [
      article({ reviewDue: true, reviewSuggestion: { count: 3, at: '2026-10-04T09:00:00Z' } }),
      article({ id: `${ARTICLE_ID.slice(0, -2)}02`, title: 'مقاله بازبینی شده', reviewDue: false }),
    ]);
    expect(await screen.findByText('مقاله بازبینی شده')).toBeInTheDocument();
    fireEvent.change(
      within(openFilterPanel()).getByRole('combobox', { name: t('web.sk_review_filter') }),
      { target: { value: 'DUE' } },
    );
    expect(screen.getByText('چطور لینک را وارد کنم؟')).toBeInTheDocument();
    expect(screen.queryByText('مقاله بازبینی شده')).not.toBeInTheDocument();
    expect(calls(api, 'GET', '/support-knowledge/articles')).toHaveLength(1);
  });

  it('previews Persian JSON and submits only the selected draft rows', async () => {
    const api = stubApi([
      { url: '/support-knowledge/articles', method: 'GET', body: { articles: [] } },
      {
        url: '/support-knowledge/import/preview',
        method: 'POST',
        body: {
          rows: [
            { row: 0, title: 'ویندوز', status: 'NEW' },
            { row: 1, title: 'اندروید', status: 'NEW' },
          ],
        },
      },
      {
        url: '/support-knowledge/import',
        method: 'POST',
        body: { rows: [{ row: 0, title: 'ویندوز', status: 'IMPORTED' }] },
      },
    ]);
    renderPage(<SupportKnowledgePage denied={false} mayReview />);
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_import_json') }));
    const dialog = within(screen.getByRole('dialog'));
    const document = ['ویندوز', 'اندروید'].map((title, index) => ({
      idempotencyKey: `legacy-article-${index}`,
      content: { title, body: 'متن راهنما', category: 'CONNECTION', tags: [] },
      publish: true,
    }));
    fireEvent.change(dialog.getByLabelText(t('web.sk_import_json')), {
      target: { value: JSON.stringify(document) },
    });
    fireEvent.click(dialog.getByRole('button', { name: t('web.sk_import_preview') }));
    const choices = await dialog.findAllByRole('checkbox');
    expect(api.calls.some(({ url }) => url.endsWith('/support-knowledge/import'))).toBe(false);
    fireEvent.click(choices[1]!);
    fireEvent.click(dialog.getByRole('button', { name: t('web.sk_import_commit') }));
    await waitFor(() => {
      const request = api.calls.find(({ url }) => url.endsWith('/support-knowledge/import'));
      expect(request?.body).toMatchObject({ rows: [0], document });
    });
  });

  it('the filters reach the server', async () => {
    const api = page();
    await screen.findByText('چطور لینک را وارد کنم؟');
    openFilterPanel();
    fireEvent.change(screen.getByLabelText(t('web.sk_col_source')), {
      target: { value: 'NEXA_BUILD' },
    });
    fireEvent.change(screen.getByLabelText(t('web.sk_col_state'), { selector: 'select' }), {
      target: { value: 'RETIRED' },
    });
    await waitFor(() =>
      expect(calls(api, 'GET', 'source=NEXA_BUILD&state=RETIRED')).toHaveLength(1),
    );
  });

  it('W1.8: draws the list ten at a time', async () => {
    const many = Array.from({ length: 13 }, (_, index) =>
      article({
        id: `${ARTICLE_ID.slice(0, -2)}${String(10 + index)}`,
        title: `مطلب ${String(index)}`,
      }),
    );
    page(true, many);
    const table = await screen.findByRole('table', { name: t('web.sk_title') });
    expect(within(table).getAllByRole('row')).toHaveLength(11);
    fireEvent.click(screen.getByRole('button', { name: t('web.page_next') }));
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(4));
  });

  it('an edit names the version it was opened from, and warns it is a new revision', async () => {
    const api = page();
    await screen.findByText('چطور لینک را وارد کنم؟');
    fireEvent.click(screen.getAllByRole('button', { name: t('web.sk_edit') })[0]!);
    expect(await screen.findByText(t('web.sk_edit_new_revision'))).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(t('web.sk_field_body')), {
      target: { value: 'متن تازه' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_save') }));
    await waitFor(() => expect(calls(api, 'PUT', ARTICLE_ID)).toHaveLength(1));
    expect(calls(api, 'PUT', ARTICLE_ID)[0]!.body).toMatchObject({
      expectedVersion: 4,
      content: {
        title: 'چطور لینک را وارد کنم؟',
        body: 'متن تازه',
        category: 'APPS',
        tags: ['v2rayNG'],
      },
    });
  });

  it('a new article can be saved as a draft', async () => {
    const api = page();
    await screen.findByText('چطور لینک را وارد کنم؟');
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_new') }));
    fireEvent.change(screen.getByLabelText(t('web.sk_field_title')), {
      target: { value: 'عنوان' },
    });
    fireEvent.change(screen.getByLabelText(t('web.sk_field_body')), { target: { value: 'متن' } });
    fireEvent.change(screen.getByLabelText(t('web.sk_field_tags')), {
      target: { value: 'یک، two' },
    });
    fireEvent.click(screen.getByLabelText(t('web.sk_publish_now')));
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_save') }));
    await waitFor(() => expect(calls(api, 'POST', '/support-knowledge/articles')).toHaveLength(1));
    expect(calls(api, 'POST', '/support-knowledge/articles')[0]!.body).toMatchObject({
      publish: false,
      content: { title: 'عنوان', body: 'متن', category: 'GENERAL', tags: ['یک', 'two'] },
    });
  });

  it('publish, disable and retire name the version; revisions are listed', async () => {
    const api = page();
    await screen.findByText('چطور لینک را وارد کنم؟');
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_publish') }));
    await waitFor(() => expect(calls(api, 'POST', '/publish')).toHaveLength(1));
    expect(calls(api, 'POST', '/publish')[0]!.body).toMatchObject({ expectedVersion: 1 });
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_disable') }));
    await waitFor(() => expect(calls(api, 'POST', '/enabled')).toHaveLength(1));
    expect(calls(api, 'POST', '/enabled')[0]!.body).toMatchObject({
      enabled: false,
      expectedVersion: 4,
    });
    fireEvent.click(screen.getAllByRole('button', { name: t('web.sk_revisions') })[0]!);
    const list = await screen.findByRole('list', { name: t('web.sk_revisions') });
    expect(within(list).getByText('دوم')).toBeInTheDocument();
    expect(within(list).getByText(t('web.sk_live_revision'))).toBeInTheDocument();
  });

  it('keeps a control failure on screen through the retry, until a control succeeds', async () => {
    // The banner leaving the moment a retry started moved the list under the operator (no-scroll).
    const refusal = {
      url: '/enabled',
      method: 'POST',
      status: 409,
      body: { error: { kind: 'conflict', code: 'x.stale', message: 'stale', correlationId: 'c' } },
    };
    page();
    stubApi([
      { url: '/support-knowledge/articles', method: 'GET', body: { articles: [article()] } },
      refusal,
    ]);
    await screen.findByText('چطور لینک را وارد کنم؟');
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_disable') }));
    await screen.findByRole('alert');
    // The retry is in flight and has no answer yet: the failure it is retrying stays drawn.
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_disable') }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('draws no write control without the review permission', async () => {
    page(false);
    await screen.findByText('چطور لینک را وارد کنم؟');
    for (const key of [
      'web.sk_new',
      'web.sk_edit',
      'web.sk_publish',
      'web.sk_retire',
      'web.sk_disable',
    ] as const) {
      expect(screen.queryByRole('button', { name: t(key) })).toBeNull();
    }
  });

  it('contentOf refuses an empty or over-long form and splits Persian commas', () => {
    expect(contentOf({ title: ' ', body: 'b', category: 'GENERAL', tags: '' })).toBeNull();
    expect(
      contentOf({ title: 'x'.repeat(201), body: 'b', category: 'GENERAL', tags: '' }),
    ).toBeNull();
    expect(contentOf({ title: 't', body: 'b', category: 'APPS', tags: 'a، b, c' })).toEqual({
      title: 't',
      body: 'b',
      category: 'APPS',
      tags: ['a', 'b', 'c'],
    });
  });
});

describe('the learning-candidate queue', () => {
  function queue(mayReview = true, rows: unknown[] = [candidate()], comparison: unknown = null) {
    const api = stubApi([
      {
        url: `/support-knowledge/candidates/${CANDIDATE_ID}/comparison`,
        method: 'GET',
        body: { comparison },
      },
      { url: '/support-knowledge/candidates', method: 'GET', body: { candidates: rows } },
      {
        url: '/approve',
        method: 'POST',
        body: candidate({
          state: 'APPROVED',
          articleId: ARTICLE_ID,
          reviewedAt: '2026-10-04T09:00:00.000Z',
        }),
      },
      {
        url: '/reject',
        method: 'POST',
        body: candidate({
          state: 'REJECTED',
          rejectReason: 'REVIEWER',
          reviewedAt: '2026-10-04T09:00:00.000Z',
        }),
      },
      { url: '/support-knowledge/articles', method: 'GET', body: { articles: [] } },
    ]);
    renderPage(<LearningCandidatesPage denied={false} mayReview={mayReview} />);
    return api;
  }

  it('asks for PENDING by default and says nothing is active without approval', async () => {
    const api = queue();
    expect(await screen.findByText('پیشنهاد: اتصال در اندروید')).toBeInTheDocument();
    expect(screen.getByText(t('web.sk_cand_nothing_active'))).toBeInTheDocument();
    expect(calls(api, 'GET', 'state=PENDING')).toHaveLength(1);
  });

  it('displays the related published body beside the proposal and leaves publishing to the reviewer', async () => {
    const api = queue(true, [candidate()], {
      articleId: ARTICLE_ID,
      title: 'راهنمای فعلی',
      body: 'متن تأییدشده برای این خطا',
      differentApp: true,
    });
    expect(calls(api, 'GET', '/comparison')).toHaveLength(0);
    await screen.findByText('پیشنهاد: اتصال در اندروید');
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_approve') }));
    expect(await screen.findByText('متن تأییدشده برای این خطا')).toBeInTheDocument();
    expect(screen.getByText(t('web.sk_candidate_different_app'))).toBeInTheDocument();
    expect(calls(api, 'POST', '/approve')).toHaveLength(0);
  });

  it('approve sends edit null and the version the reviewer read', async () => {
    const api = queue();
    await screen.findByText('پیشنهاد: اتصال در اندروید');
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_approve') }));
    expect(calls(api, 'POST', '/approve')).toHaveLength(0);
    const confirm = within(await screen.findByRole('dialog')).getByRole('button', {
      name: t('web.sk_approve'),
    });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(calls(api, 'POST', '/approve')).toHaveLength(1));
    expect(calls(api, 'POST', '/approve')[0]!.body).toMatchObject({
      expectedVersion: 3,
      edit: null,
    });
    expect(calls(api, 'POST', '/approve')[0]!.url).toContain(CANDIDATE_ID);
  });

  it('cannot submit approval while the comparison request is paused offline', async () => {
    const api = queue();
    await screen.findByText('پیشنهاد: اتصال در اندروید');
    onlineManager.setOnline(false);
    try {
      fireEvent.click(screen.getByRole('button', { name: t('web.sk_approve') }));
      expect(await screen.findByText(t('web.sk_comparison_loading'))).toBeInTheDocument();
      const dialog = within(await screen.findByRole('dialog'));
      expect(dialog.getByRole('button', { name: t('web.sk_approve') })).toBeDisabled();
      expect(calls(api, 'POST', '/approve')).toHaveLength(0);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('edit then approve sends the EDITED text, not the proposal', async () => {
    const api = queue();
    await screen.findByText('پیشنهاد: اتصال در اندروید');
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_edit_approve') }));
    fireEvent.change(await screen.findByLabelText(t('web.sk_field_body')), {
      target: { value: 'متن بازبینی‌شده' },
    });
    const confirm = screen.getByRole('button', { name: t('web.sk_approve_edited') });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(calls(api, 'POST', '/approve')).toHaveLength(1));
    expect(calls(api, 'POST', '/approve')[0]!.body).toMatchObject({
      expectedVersion: 3,
      edit: {
        title: 'پیشنهاد: اتصال در اندروید',
        body: 'متن بازبینی‌شده',
        category: 'CONNECTION',
        tags: ['اندروید'],
      },
    });
  });

  it('reject sends no edit, and never the approve route', async () => {
    const api = queue();
    await screen.findByText('پیشنهاد: اتصال در اندروید');
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_reject') }));
    await waitFor(() => expect(calls(api, 'POST', '/reject')).toHaveLength(1));
    expect(calls(api, 'POST', '/reject')[0]!.body).toMatchObject({ expectedVersion: 3 });
    expect(calls(api, 'POST', '/approve')).toHaveLength(0);
  });

  it('a purged candidate cannot be approved as is; an auto-rejected one names only kinds', async () => {
    queue(true, [
      candidate({ body: null, rationale: null }),
      candidate({
        id: `${CANDIDATE_ID.slice(0, -2)}02`,
        state: 'REJECTED',
        rejectReason: 'SENSITIVE_CONTENT',
        sensitiveKinds: ['PHONE', 'CARD'],
        title: 'دیگری',
        reviewedAt: '2026-10-03T10:00:00.000Z',
      }),
    ]);
    await screen.findByText(t('web.sk_cand_purged'));
    expect(screen.getByRole('button', { name: t('web.sk_approve') })).toBeDisabled();
    expect(screen.getByText(t('web.sk_cand_auto_rejected'))).toBeInTheDocument();
    expect(
      screen.getByText(`${t('web.sk_kind_phone')}، ${t('web.sk_kind_card')}`),
    ).toBeInTheDocument();
  });

  it('the server’s sensitive-content refusal is shown as that', async () => {
    stubApi([
      {
        url: `/support-knowledge/candidates/${CANDIDATE_ID}/comparison`,
        method: 'GET',
        body: { comparison: null },
      },
      { url: '/support-knowledge/candidates', method: 'GET', body: { candidates: [candidate()] } },
      {
        url: '/approve',
        method: 'POST',
        status: 409,
        body: {
          error: {
            kind: 'CONFLICT',
            code: 'support_knowledge.sensitive_content',
            message: 'x',
            details: {},
            correlationId: 'c',
          },
        },
      },
    ]);
    renderPage(<LearningCandidatesPage denied={false} mayReview />);
    await screen.findByText('پیشنهاد: اتصال در اندروید');
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_approve') }));
    const confirm = within(await screen.findByRole('dialog')).getByRole('button', {
      name: t('web.sk_approve'),
    });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    expect(await screen.findByText(t('web.sk_fault_sensitive'))).toBeInTheDocument();
  });

  it('draws no review control without the review permission', async () => {
    queue(false);
    await screen.findByText('پیشنهاد: اتصال در اندروید');
    expect(screen.queryByRole('button', { name: t('web.sk_approve') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('web.sk_reject') })).toBeNull();
  });
});

describe('«پیشنهاد به‌عنوان دانش»', () => {
  it('posts the reply with a fresh key, and names the rate-limit refusal', async () => {
    const api = stubApi([
      { url: '/knowledge-proposals', method: 'POST', body: { jobId: 'j1', state: 'QUEUED' } },
    ]);
    renderPage(<ProposeKnowledgeButton conversationId={CHAT_ID} outboundId={OUTBOUND_ID} />);
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_propose') }));
    await waitFor(() => expect(calls(api, 'POST', '/knowledge-proposals')).toHaveLength(1));
    const body = calls(api, 'POST', '/knowledge-proposals')[0]!.body as Record<string, string>;
    expect(body['outboundId']).toBe(OUTBOUND_ID);
    expect(body['idempotencyKey']?.length).toBeGreaterThanOrEqual(8);
    expect(calls(api, 'POST', CHAT_ID)).toHaveLength(1);
  });

  it('shows the window refusal in Persian', async () => {
    stubApi([
      {
        url: '/knowledge-proposals',
        method: 'POST',
        status: 409,
        body: {
          error: {
            kind: 'CONFLICT',
            code: 'support_knowledge.learning_rate_limited',
            message: 'x',
            details: {},
            correlationId: 'c',
          },
        },
      },
    ]);
    renderPage(<ProposeKnowledgeButton conversationId={CHAT_ID} outboundId={OUTBOUND_ID} />);
    fireEvent.click(screen.getByRole('button', { name: t('web.sk_propose') }));
    expect(await screen.findByText(t('web.sk_propose_fault_rate'))).toBeInTheDocument();
  });
});

describe('navigation', () => {
  it('the knowledge pages are in the nav under support_knowledge.view and resolve', () => {
    const ids = NAV.filter((entry) => entry.permission === 'support_knowledge.view').map(
      (e) => e.id,
    );
    expect(ids).toEqual(['support-knowledge', 'learning-candidates', 'knowledge-build']);
    const view = ['support_knowledge.view'] as const;
    expect(resolve({ path: '/support-knowledge', query: new URLSearchParams() }, view).title).toBe(
      t('web.sk_title'),
    );
    const element = resolve({ path: '/support-learning', query: new URLSearchParams() }, view)
      .element as { props: { denied: boolean; mayReview: boolean } };
    expect(element.props).toMatchObject({ denied: false, mayReview: false });
  });
});

describe('demo parity: the state is a filter of the panel', () => {
  it('sends the chosen state to the server from a chip, and keeps the intro in a fold', async () => {
    const api = stubApi([
      { url: '/support-knowledge/articles', method: 'GET', body: { articles: [article()] } },
    ]);
    renderPage(<SupportKnowledgePage denied={false} mayReview />);
    await screen.findByText('چطور لینک را وارد کنم؟');
    expect(screen.getByText(t('web.sk_about_fold'))).toBeInTheDocument();
    // Demo parity: no chip row; the state is a select in the «فیلترها» panel.
    expect(screen.queryByRole('group', { name: t('web.sk_col_state') })).toBeNull();
    fireEvent.change(
      within(openFilterPanel()).getByRole('combobox', { name: t('web.sk_col_state') }),
      { target: { value: 'RETIRED' } },
    );
    await waitFor(() => expect(calls(api, 'GET', 'state=RETIRED')).toHaveLength(1));
  });
});

it('shows an overdue article and requires confirmation of its exact current revision', async () => {
  const row = article({ reviewedAt: '2026-10-01T09:00:00.000Z', reviewDue: true });
  const api = stubApi([
    { url: '/support-knowledge/articles', method: 'GET', body: { articles: [row] } },
    { url: '/review', method: 'POST', body: article({ ...row, reviewDue: false, version: 5 }) },
  ]);
  renderPage(<SupportKnowledgePage denied={false} mayReview />);
  expect(await screen.findByText(t('web.sk_review_due'))).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: t('web.sk_confirm_review') }));
  expect(calls(api, 'POST', '/review')).toHaveLength(0);
  const form = within(screen.getByRole('dialog'));
  expect(form.getByText(row.body)).toBeInTheDocument();
  fireEvent.click(form.getByRole('button', { name: t('web.sk_still_correct') }));
  await waitFor(() => expect(calls(api, 'POST', '/review')).toHaveLength(1));
  expect(calls(api, 'POST', '/review')[0]?.body).toEqual({
    expectedVersion: row.version,
    idempotencyKey: expect.any(String),
  });
});

describe('bulk draft review', () => {
  function drafts(count: number) {
    return Array.from({ length: count }, (_, index) =>
      article({
        id: `019500ab-cdef-7012-8345-${String(index + 1).padStart(12, '0')}`,
        source: 'MANUAL',
        state: 'DRAFT',
        automation: index === 0 ? 'OPERATOR_ONLY' : 'HUMAN_REVIEW',
        revision: 0,
        version: 3,
        title: `پیش‌نویس ${index + 1}`,
      }),
    );
  }

  async function openReview() {
    fireEvent.click(await screen.findByRole('button', { name: t('web.sk_review_selected') }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: t('web.sk_review_select_all') }));
    const publish = dialog.getByRole('button', { name: t('web.sk_publish_reviewed') });
    expect(publish).toBeDisabled();
    return { dialog, publish };
  }

  it.each([46, 101])(
    'selects and publishes %i filtered drafts across the page boundary',
    async (count) => {
      const rows = drafts(count);
      const api = stubApi([
        { url: '/support-knowledge/articles', method: 'GET', body: { articles: rows } },
        { url: '/publish', method: 'POST', body: article() },
      ]);
      renderPage(<SupportKnowledgePage denied={false} mayReview />);
      await screen.findByText('پیش‌نویس 1');
      const { dialog, publish } = await openReview();
      expect(calls(api, 'POST', '/publish')).toHaveLength(0);
      fireEvent.click(dialog.getByRole('checkbox', { name: t('web.sk_review_confirm') }));
      fireEvent.click(publish);
      await waitFor(() => expect(calls(api, 'POST', '/publish')).toHaveLength(count));
      const requests = calls(api, 'POST', '/publish');
      for (const [index, call] of requests.entries()) {
        expect(call.url).toContain(`/${rows[index]?.id}/publish`);
        expect(call.body).toEqual({ expectedVersion: 3, idempotencyKey: expect.any(String) });
      }
    },
  );

  it('retries only the failed publication and reuses the ambiguous request key', async () => {
    const rows = drafts(2);
    const failingUrl = `/${rows[0]?.id}/publish`;
    const failure = {
      url: failingUrl,
      method: 'POST',
      status: 503,
      body: { error: { code: 'fixture.unavailable', message: 'unavailable' } } as unknown,
    };
    const api = stubApi([
      { url: '/support-knowledge/articles', method: 'GET', body: { articles: rows } },
      { url: '/publish', method: 'POST', body: article() },
      failure,
    ]);
    renderPage(<SupportKnowledgePage denied={false} mayReview />);
    await screen.findByText('پیش‌نویس 1');
    const { dialog, publish } = await openReview();
    fireEvent.click(dialog.getByRole('checkbox', { name: t('web.sk_review_confirm') }));
    fireEvent.click(publish);
    await waitFor(() => expect(calls(api, 'POST', '/publish')).toHaveLength(2));
    const retry = await dialog.findByRole('button', { name: t('web.sk_review_retry_failed') });
    const confirm = dialog.getByRole('checkbox', { name: t('web.sk_review_confirm') });
    await waitFor(() => expect(confirm).toBeEnabled());
    failure.status = 200;
    failure.body = article();
    fireEvent.click(confirm);
    fireEvent.click(retry);
    await waitFor(() => expect(calls(api, 'POST', '/publish')).toHaveLength(3));
    const attempts = calls(api, 'POST', failingUrl);
    expect(attempts.map(({ body }) => body)).toEqual([attempts[0]?.body, attempts[0]?.body]);
  });

  it('keeps an ambiguous request key when the drawer closes and reopens', async () => {
    const rows = drafts(1);
    const failure = {
      url: '/publish',
      method: 'POST',
      status: 503,
      body: { error: { code: 'fixture.unavailable', message: 'unavailable' } } as unknown,
    };
    const api = stubApi([
      { url: '/support-knowledge/articles', method: 'GET', body: { articles: rows } },
      failure,
    ]);
    renderPage(<SupportKnowledgePage denied={false} mayReview />);
    const { dialog, publish } = await openReview();
    fireEvent.click(dialog.getByRole('checkbox', { name: t('web.sk_review_confirm') }));
    fireEvent.click(publish);
    const retryName = { name: t('web.sk_review_retry_failed') };
    await waitFor(() =>
      expect(dialog.getByRole('checkbox', { name: t('web.sk_review_confirm') })).toBeEnabled(),
    );
    expect(await dialog.findByRole('button', retryName)).toBeDisabled();
    fireEvent.click(dialog.getByRole('button', { name: t('web.close') }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    failure.status = 200;
    failure.body = article();
    const reopened = (await openReview()).dialog;
    expect(reopened.getByRole('button', retryName)).toBeDisabled();
    fireEvent.click(reopened.getByRole('checkbox', { name: t('web.sk_review_confirm') }));
    fireEvent.click(reopened.getByRole('button', retryName));
    await waitFor(() => expect(calls(api, 'POST', '/publish')).toHaveLength(2));
    const attempts = calls(api, 'POST', '/publish');
    expect(attempts[1]?.body).toEqual(attempts[0]?.body);
  });

  it('omits enabled drafts with unknown automation policy from bulk publication', async () => {
    const rows = drafts(3);
    const unknown = article({ ...rows[0], automation: undefined });
    const disabled = article({ ...rows[1], automation: undefined, enabled: false });
    const api = stubApi([
      {
        url: '/support-knowledge/articles',
        method: 'GET',
        body: { articles: [unknown, disabled, rows[2]] },
      },
      { url: '/publish', method: 'POST', body: article() },
    ]);
    renderPage(<SupportKnowledgePage denied={false} mayReview />);
    const { dialog, publish } = await openReview();
    expect(dialog.getByText(new RegExp(t('web.sk_review_legacy_withheld')))).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('checkbox', { name: t('web.sk_review_confirm') }));
    fireEvent.click(publish);
    await waitFor(() => expect(calls(api, 'POST', '/publish')).toHaveLength(2));
    expect(calls(api, 'POST', `/${unknown.id}/publish`)).toHaveLength(0);
    expect(calls(api, 'POST', `/${disabled.id}/publish`)).toHaveLength(1);
  });
  it('stops before the next write while preserving the unpublished selection', async () => {
    const rows = drafts(3);
    const api = stubApi([
      { url: '/support-knowledge/articles', method: 'GET', body: { articles: rows } },
      { url: '/publish', method: 'POST', body: article() },
    ]);
    const fetch = globalThis.fetch;
    let resumeFirst: () => void = () => undefined;
    const firstWrite = new Promise<void>((resolve) => {
      resumeFirst = resolve;
    });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = fetch(input, init);
      if (String(input).endsWith('/publish') && calls(api, 'POST', '/publish').length === 1) {
        await firstWrite;
      }
      return response;
    });
    renderPage(<SupportKnowledgePage denied={false} mayReview />);
    await screen.findByText('پیش‌نویس 1');
    const { dialog, publish } = await openReview();
    expect(dialog.getByText(t('web.sk_automation_operator'))).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('checkbox', { name: t('web.sk_review_confirm') }));
    fireEvent.click(publish);
    await waitFor(() => expect(calls(api, 'POST', '/publish')).toHaveLength(1));
    fireEvent.click(dialog.getByRole('button', { name: t('web.sk_review_cancel_remaining') }));
    resumeFirst();
    await waitFor(() =>
      expect(dialog.getByRole('checkbox', { name: t('web.sk_review_confirm') })).toBeEnabled(),
    );
    expect(calls(api, 'POST', '/publish')).toHaveLength(1);
    expect(publish).toBeDisabled();
    fireEvent.click(dialog.getByRole('checkbox', { name: t('web.sk_review_confirm') }));
    fireEvent.click(publish);
    await waitFor(() => expect(calls(api, 'POST', '/publish')).toHaveLength(3));
  });
  it('requires fresh confirmation after a version conflict', async () => {
    const rows = drafts(1);
    const list = { url: '/support-knowledge/articles', method: 'GET', body: { articles: rows } };
    const conflict = {
      url: '/publish',
      method: 'POST',
      status: 409,
      body: { error: { code: 'fixture.conflict', message: 'conflict' } } as unknown,
    };
    const api = stubApi([list, conflict]);
    renderPage(<SupportKnowledgePage denied={false} mayReview />);
    await screen.findByText('پیش‌نویس 1');
    const { dialog, publish } = await openReview();
    fireEvent.click(dialog.getByRole('checkbox', { name: t('web.sk_review_confirm') }));
    list.body = { articles: [article({ ...rows[0], version: 4, title: 'نسخهٔ جدید' })] };
    fireEvent.click(publish);
    expect(await dialog.findByText(t('web.sk_review_changed'))).toBeInTheDocument();
    expect(publish).toBeDisabled();
    expect(calls(api, 'POST', '/publish')).toHaveLength(1);
    conflict.status = 200;
    conflict.body = article();
    fireEvent.click(dialog.getByRole('button', { name: t('web.sk_review_select_all') }));
    expect(publish).toBeDisabled();
    expect(
      dialog.queryByRole('button', { name: t('web.sk_review_retry_failed') }),
    ).not.toBeInTheDocument();
    expect(dialog.getByText(t('web.sk_review_previous_version'))).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('checkbox', { name: t('web.sk_review_confirm') }));
    fireEvent.click(publish);
    await waitFor(() => expect(calls(api, 'POST', '/publish')).toHaveLength(2));
    expect(calls(api, 'POST', '/publish').map(({ body }) => body)).toEqual([
      { expectedVersion: 3, idempotencyKey: expect.any(String) },
      { expectedVersion: 4, idempotencyKey: expect.any(String) },
    ]);
  });
});
