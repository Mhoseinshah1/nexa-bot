import { createTranslator } from '@nexa/i18n';
import { createIncidentMessages } from '../../apps/api/src/modules/commerce/support-context/domain/incident-messages.js';
import { describe, expect, it } from 'vitest';
import type { SupportContextBuild } from '../../apps/api/src/modules/commerce/support-context/application/support-context.builder';
import {
  KNOWLEDGE_QUERY_MAX_TERMS,
  KNOWLEDGE_QUERY_RESERVED_TERMS,
  knowledgeScores,
  matchTerms,
  selectRelevantKnowledge,
  weightedQueryTerms,
} from '../../apps/api/src/modules/commerce/support-context/domain/knowledge-relevance';
import {
  KNOWLEDGE_QUERY_EPISODE_MESSAGES,
  KNOWLEDGE_QUERY_PRIOR_JOBS,
  KNOWLEDGE_QUERY_WEIGHTS,
  TOPIC_QUERY_TERMS,
  joinBounded,
  knowledgeQueryFor,
  troubleshootingState,
  type PriorDecisionFact,
} from '../../apps/api/src/modules/control/support-ai/domain/knowledge-query';
import type { SupportTranscriptLine } from '../../apps/api/src/modules/control/support-ai/domain/transcript';
import { TbSupportContextSource } from '../../apps/api/src/modules/control/support-ai/infrastructure/support-context-source';
import { SUPPORT_AI_SAFE_TOPICS, SUPPORT_CONTEXT_LIMITS } from '@nexa/contracts';
import { EVAL_ARTICLES } from '../../apps/api/src/modules/control/support-ai/eval/corpus';

/**
 * A8 — knowledge retrieval without embeddings: the query is the customer's latest words PLUS
 * what NEXA already knows about the conversation (the last intent and topic, the knowledge it
 * cited, an open troubleshooting episode), each part weighted; an entry the query does not match
 * is never sent; at most eight. Deterministic and bounded.
 */

type Line = Pick<SupportTranscriptLine, 'origin' | 'text'> & {
  readonly author?: SupportTranscriptLine['author'];
};
const customer = (text: string): Line => ({ origin: 'INBOUND', text });
const support = (text: string): Line => ({ origin: 'OWN_ECHO', author: 'AI_AUTO', text });

const prior = (over: Partial<PriorDecisionFact> = {}): PriorDecisionFact => ({
  decision: 'REPLY',
  topic: 'CONNECTION_TROUBLESHOOTING',
  intent: 'اتصال سرویس روی آیفون',
  knowledgeLabels: [],
  ...over,
});

/** Eight approved articles on different subjects; none mentions «نشد» or «انجام». */
const ARTICLES = [
  { title: 'تمدید سرویس', body: 'برای تمدید از منوی سرویس‌های من اقدام کنید.', tags: [] },
  { title: 'خرید سرویس جدید', body: 'از منوی خرید، پلن را انتخاب کنید.', tags: [] },
  { title: 'افزایش حجم', body: 'حجم اضافه از منوی سرویس خریداری می‌شود.', tags: [] },
  {
    title: 'وصل نمی‌شود روی آیفون',
    body: 'برنامه را ببندید، اینترنت را خاموش و روشن کنید و دوباره وصل شوید.',
    tags: ['اتصال', 'قطعی'],
  },
  { title: 'نصب روی ویندوز', body: 'برنامه را از لینک رسمی دانلود و نصب کنید.', tags: [] },
  {
    title: 'به‌روزرسانی لینک اشتراک',
    body: 'در برنامه، اشتراک را به‌روزرسانی کنید.',
    tags: ['اشتراک'],
  },
  { title: 'قوانین استفاده', body: 'استفاده هم‌زمان بیش از حد مجاز ممنوع است.', tags: [] },
  { title: 'زمان پشتیبانی', body: 'پاسخ‌گویی هر روز از ۹ تا ۲۴.', tags: [] },
] as const;

describe('A8 — the weighted query', () => {
  it('with no earlier decision, it is the customer’s latest words alone', () => {
    const parts = knowledgeQueryFor([customer('سلام'), customer('وصل نمیشه')], []);
    expect(parts).toEqual([
      { text: 'سلام\nوصل نمیشه', weight: KNOWLEDGE_QUERY_WEIGHTS.latestCustomer },
    ]);
  });

  it('adds the last intent, the knowledge it cited and the last topic, each at its weight', () => {
    const parts = knowledgeQueryFor(
      [customer('باز هم نشد')],
      [
        prior({ topic: 'APP_SETUP', decision: 'HANDOFF', knowledgeLabels: ['نصب روی ویندوز'] }),
        prior({ intent: 'older intent', knowledgeLabels: ['تمدید سرویس'] }),
        prior({ knowledgeLabels: ['third — never read'] }),
      ],
    );
    expect(parts).toEqual([
      { text: 'باز هم نشد', weight: KNOWLEDGE_QUERY_WEIGHTS.latestCustomer },
      { text: 'اتصال سرویس روی آیفون', weight: KNOWLEDGE_QUERY_WEIGHTS.intent },
      { text: 'نصب روی ویندوز\nتمدید سرویس', weight: KNOWLEDGE_QUERY_WEIGHTS.citedTitles },
      {
        text: TOPIC_QUERY_TERMS.APP_SETUP,
        weight: KNOWLEDGE_QUERY_WEIGHTS.topic,
        titleAndTagsOnly: true,
      },
    ]);
  });

  it('an open troubleshooting episode brings the earlier description back', () => {
    const transcript = [
      customer('سلام، روی آیفون وصل نمیشه'),
      support('برنامه را ببندید'),
      customer('بستم'),
      support('اینترنت را خاموش و روشن کنید'),
      customer('انجام دادم'),
      customer('باز هم نشد'),
      customer('هنوز'),
    ];
    // Two AI steps in the transcript: two troubleshooting decisions in a row.
    const open = knowledgeQueryFor(transcript, [prior(), prior()]);
    expect(open.find((p) => p.weight === KNOWLEDGE_QUERY_WEIGHTS.troubleshooting)?.text).toBe(
      'سلام، روی آیفون وصل نمیشه\nبستم',
    );
    // Closed: the last decision handed off, or was about a topic that is not troubleshooting.
    for (const last of [prior({ decision: 'HANDOFF' }), prior({ topic: 'PLAN_INFO' })]) {
      const parts = knowledgeQueryFor(transcript, [last]);
      expect(parts.some((p) => p.text.includes('سلام، روی آیفون'))).toBe(false);
    }
  });

  it('PR #244 CX2: the episode stops at its own boundary; an older, unrelated problem stays out', () => {
    const transcript = [
      customer('سرویسم رو چطور تمدید کنم؟ قبلی تموم شد'),
      support('از منوی سرویس‌های من، تمدید را بزنید.'),
      customer('ممنون، تمدید شد'),
      customer('حالا روی آیفون وصل نمیشه'),
      support('برنامه را کامل ببندید و دوباره باز کنید.'),
      customer('بستم'),
      customer('انجام دادم'),
      customer('باز هم نشد'),
    ];
    // One troubleshooting step: the episode is that step and the description before it.
    const episode = knowledgeQueryFor(transcript, [prior()]).find(
      (part) => part.weight === KNOWLEDGE_QUERY_WEIGHTS.troubleshooting,
    );
    expect(episode?.text).toBe('ممنون، تمدید شد\nحالا روی آیفون وصل نمیشه');
    expect(episode?.text).not.toContain('تمدید کنم');
    // A person's line is a boundary too: nothing before it joins the episode.
    const withStaff = [
      customer('وصل نمیشه روی ویندوز'),
      { origin: 'HUMAN' as const, author: 'STAFF' as const, text: 'بررسی کردم' },
      customer('هنوز مشکل دارم'),
      support('برنامه را ببندید.'),
      customer('a1'),
      customer('a2'),
      customer('a3'),
    ];
    const afterStaff = knowledgeQueryFor(withStaff, [prior(), prior()]).find(
      (part) => part.weight === KNOWLEDGE_QUERY_WEIGHTS.troubleshooting,
    );
    expect(afterStaff?.text).toBe('هنوز مشکل دارم');
    // Review of PR #248, CX6: an AI draft a person reviewed and sent is a person's answer — the
    // same boundary, so the customer's words before it stay out of the automatic episode.
    const withAssist = [
      customer('وصل نمیشه روی ویندوز'),
      { origin: 'OWN_ECHO' as const, author: 'AI_ASSIST' as const, text: 'تنظیمات را بررسی کنید' },
      customer('هنوز مشکل دارم'),
      support('برنامه را ببندید.'),
      customer('a1'),
      customer('a2'),
      customer('a3'),
    ];
    const afterAssist = knowledgeQueryFor(withAssist, [prior(), prior()]).find(
      (part) => part.weight === KNOWLEDGE_QUERY_WEIGHTS.troubleshooting,
    );
    expect(afterAssist?.text).toBe('هنوز مشکل دارم');
  });

  it('troubleshooting is open only after a step or a question on a troubleshooting topic', () => {
    expect(troubleshootingState([])).toEqual({ open: false, topic: null, steps: 0 });
    expect(troubleshootingState([prior(), prior(), prior({ topic: 'PLAN_INFO' })]).steps).toBe(2);
    expect(troubleshootingState([prior()]).open).toBe(true);
    expect(troubleshootingState([prior({ decision: 'ASK_CLARIFYING_QUESTION' })]).open).toBe(true);
    expect(troubleshootingState([prior({ decision: 'NO_ACTION' })]).open).toBe(false);
    expect(troubleshootingState([prior({ topic: 'REFUND' })]).open).toBe(false);
    // Only the LATEST decision decides.
    expect(troubleshootingState([prior({ decision: 'HANDOFF' }), prior()]).open).toBe(false);
  });

  it('a purged intent and a topic with no vocabulary add nothing', () => {
    const parts = knowledgeQueryFor(
      [customer('x1')],
      [prior({ intent: null, topic: 'REFUND', decision: 'HANDOFF' })],
    );
    expect(parts).toEqual([{ text: 'x1', weight: 1 }]);
    // Every safe topic but the greeting (and, Phase 4 PR-1, a polite refusal, which no article
    // answers) has words; no handoff topic has any.
    for (const topic of SUPPORT_AI_SAFE_TOPICS) {
      expect(TOPIC_QUERY_TERMS[topic] !== undefined, topic).toBe(
        topic !== 'GREETING' && topic !== 'POLICY_REFUSAL',
      );
    }
  });

  it('is bounded: every part is clipped, and at most three jobs and six earlier messages are read', () => {
    const long = 'ب'.repeat(20_000);
    const transcript = Array.from({ length: 30 }, (_, i) => customer(`${long}${String(i)}`));
    const parts = knowledgeQueryFor(
      transcript,
      Array.from({ length: 10 }, () => prior({ intent: long, knowledgeLabels: [long, long] })),
    );
    const total = parts.reduce((sum, p) => sum + p.text.length, 0);
    expect(total).toBeLessThanOrEqual(4_500 + 160 + 1_200 + 3_000 + 200);
    expect(KNOWLEDGE_QUERY_PRIOR_JOBS).toBe(3);
    expect(KNOWLEDGE_QUERY_EPISODE_MESSAGES).toBe(6);
  });
});

describe('A8 — PR #236 review: memory survives a long message, generic topic words stay weak', () => {
  it('N3: a long customer message leaves terms for the intent, the titles cited and the topic', () => {
    const words = Array.from({ length: 100 }, (_, i) => `خطای${String(i)}x`).join(' ');
    const parts = knowledgeQueryFor(
      [customer(words)],
      [prior({ intent: 'نصب برنامه آیفون', knowledgeLabels: ['به‌روزرسانی لینک اشتراک'] })],
    );
    const terms = weightedQueryTerms(parts);
    expect(terms.size).toBe(KNOWLEDGE_QUERY_MAX_TERMS);
    const term = (word: string) => [...matchTerms(word)][0] ?? '';
    expect(terms.get(term('آیفون'))).toBe(KNOWLEDGE_QUERY_WEIGHTS.intent);
    expect(terms.get(term('اشتراک'))).toBe(KNOWLEDGE_QUERY_WEIGHTS.citedTitles);
    expect(terms.get(term('اتصال'))).toBe(KNOWLEDGE_QUERY_WEIGHTS.topic);
    // The customer's own words still hold most of the budget, and take back what is unused.
    expect([...terms.values()].filter((w) => w === 1).length).toBeGreaterThanOrEqual(
      KNOWLEDGE_QUERY_MAX_TERMS - KNOWLEDGE_QUERY_RESERVED_TERMS,
    );
  });

  it('N4: after a vague «باز هم نشد», a topic word matches a title, never a body', () => {
    const articles = [
      { title: 'تمدید سرویس', body: 'از منوی ربات اقدام کنید.', tags: [] },
      { title: 'قوانین استفاده', body: 'این سرویس فقط برای استفاده شخصی است.', tags: [] },
      { title: 'زمان پشتیبانی', body: 'هر روز.', tags: ['سرویس'] },
    ];
    const query = knowledgeQueryFor(
      [customer('باز هم نشد')],
      [prior({ decision: 'REPLY', topic: 'SERVICE_INFO', intent: null, knowledgeLabels: [] })],
    );
    expect(selectRelevantKnowledge(articles, query, 8).map((a) => a.title)).toEqual([
      'تمدید سرویس',
      'زمان پشتیبانی',
    ]);
    // The same word from the CUSTOMER still counts in a body.
    expect(selectRelevantKnowledge(articles, 'سرویس', 8).map((a) => a.title)).toContain(
      'قوانین استفاده',
    );
  });
});

describe('A8 — the latest question always survives the bound (PR #236 review)', () => {
  it('three long messages never push the newest one out of the customer part', () => {
    const long = 'ب'.repeat(5_000);
    const parts = knowledgeQueryFor(
      [customer(long), customer(long), customer('آیفون وصل نمیشه')],
      [],
    );
    const latest = parts[0];
    expect(latest?.weight).toBe(KNOWLEDGE_QUERY_WEIGHTS.latestCustomer);
    expect(latest?.text.endsWith('آیفون وصل نمیشه')).toBe(true);
    expect(latest?.text.length).toBeLessThanOrEqual(4_500);
    // And it is what the selection is decided by.
    expect(selectRelevantKnowledge(ARTICLES, parts, 8)[0]?.title).toBe('وصل نمی‌شود روی آیفون');
  });

  it('every message keeps an equal share; a short one is kept whole', () => {
    expect(joinBounded(['aaaa', 'bb', 'c'], 8)).toBe('aa\nbb\nc');
    expect(joinBounded([], 10)).toBe('');
    expect(joinBounded(['x'.repeat(50)], 10)).toBe('x'.repeat(10));
  });

  it('the troubleshooting episode is bounded the same way', () => {
    const long = 'پ'.repeat(5_000);
    const transcript = [
      customer('روی ویندوز نصب کردم'),
      customer(long),
      customer('a1'),
      customer('a2'),
      customer('a3'),
    ];
    const episode = knowledgeQueryFor(transcript, [prior()]).find(
      (part) => part.weight === KNOWLEDGE_QUERY_WEIGHTS.troubleshooting,
    );
    expect(episode?.text.startsWith('روی ویندوز نصب کردم')).toBe(true);
    expect(episode?.text.length).toBeLessThanOrEqual(3_000);
  });
});

describe('A8 — scoring and selection', () => {
  it('a term counts once, at the highest weight of the parts it appears in', () => {
    // The higher weight comes FIRST, so a last-write-wins rule would lower it.
    const weights = weightedQueryTerms([
      { text: 'آیفون', weight: 1 },
      { text: 'اتصال آیفون', weight: 0.4 },
    ]);
    const term = (word: string) => [...matchTerms(word)][0] ?? '';
    expect(weights.get(term('آیفون'))).toBe(1);
    expect(weights.get(term('اتصال'))).toBe(0.4);
  });

  it('the term bound keeps the highest-priority part’s terms', () => {
    const many = Array.from({ length: 200 }, (_, i) => `واژه${String(i)}x`).join(' ');
    const weights = weightedQueryTerms([
      { text: 'آیفون', weight: 1 },
      { text: many, weight: 0.5 },
    ]);
    expect(weights.size).toBe(KNOWLEDGE_QUERY_MAX_TERMS);
    expect(weights.get([...matchTerms('آیفون')][0] ?? '')).toBe(1);
  });

  it('a weighted part scores less than the same words from the customer', () => {
    const [strong] = knowledgeScores([ARTICLES[3]], [{ text: 'آیفون', weight: 1 }]);
    const [weak] = knowledgeScores([ARTICLES[3]], [{ text: 'آیفون', weight: 0.4 }]);
    expect(strong).toBeGreaterThan(weak ?? 0);
    expect(weak).toBeGreaterThan(0);
    // A plain string is the same as one part at weight 1.
    expect(knowledgeScores(ARTICLES, 'آیفون')).toEqual(
      knowledgeScores(ARTICLES, [{ text: 'آیفون', weight: 1 }]),
    );
  });

  it('a zero or negative weight contributes nothing', () => {
    expect(weightedQueryTerms([{ text: 'آیفون', weight: 0 }]).size).toBe(0);
    expect(weightedQueryTerms([{ text: 'آیفون', weight: -1 }]).size).toBe(0);
  });

  it('REPEATED FAILURE: «باز هم نشد» alone finds nothing; with the episode it finds the article', () => {
    const transcript = [
      customer('سلام، سرویس روی آیفون وصل نمیشه'),
      support('برنامه را ببندید و دوباره باز کنید'),
      customer('بستم'),
      customer('انجام دادم'),
      customer('باز هم نشد'),
    ];
    const plain = knowledgeQueryFor(transcript, []);
    expect(selectRelevantKnowledge(ARTICLES, plain, 8)).toEqual([]);
    const withMemory = knowledgeQueryFor(transcript, [
      prior({ intent: null, knowledgeLabels: [] }),
    ]);
    expect(selectRelevantKnowledge(ARTICLES, withMemory, 8)[0]?.title).toBe(
      'وصل نمی‌شود روی آیفون',
    );
  });

  it('THE EPISODE: the earlier description, not the topic alone, picks the article', () => {
    const transcript = [
      customer('برنامه ویندوز رو نصب کردم ولی خطا میده'),
      support('برنامه را ببندید و دوباره باز کنید'),
      customer('بستم'),
      customer('انجام دادم'),
      customer('باز هم نشد'),
    ];
    const last = prior({ topic: 'KNOWN_ERROR', intent: null, knowledgeLabels: [] });
    // Without the episode only the topic's word («خطا») is left, and no article has it.
    const topicOnly = knowledgeQueryFor(transcript, [last]).filter(
      (part) => part.weight !== KNOWLEDGE_QUERY_WEIGHTS.troubleshooting,
    );
    expect(selectRelevantKnowledge(ARTICLES, topicOnly, 8)).toEqual([]);
    expect(
      selectRelevantKnowledge(ARTICLES, knowledgeQueryFor(transcript, [last]), 8)[0]?.title,
    ).toBe('نصب روی ویندوز');
  });

  it('CONTINUITY: the article cited before stays ahead when the customer only answers «yes»', () => {
    // No topic vocabulary and no intent: only the title cited before can find it.
    const query = knowledgeQueryFor(
      [customer('بله')],
      [prior({ topic: null, intent: null, knowledgeLabels: ['به‌روزرسانی لینک اشتراک'] })],
    );
    expect(selectRelevantKnowledge(ARTICLES, query, 8)[0]?.title).toBe('به‌روزرسانی لینک اشتراک');
    expect(selectRelevantKnowledge(ARTICLES, knowledgeQueryFor([customer('بله')], []), 8)).toEqual(
      [],
    );
  });

  it('the customer’s own new subject outranks the memory of the old one', () => {
    const query = knowledgeQueryFor(
      [customer('می‌خواهم سرویس را تمدید کنم')],
      [prior({ intent: null, knowledgeLabels: ['وصل نمی‌شود روی آیفون'] })],
    );
    expect(selectRelevantKnowledge(ARTICLES, query, 8)[0]?.title).toBe('تمدید سرویس');
  });

  it('never more than the limit, never an unmatched entry, and the same answer every time', () => {
    const query = knowledgeQueryFor(
      [customer('سرویس')],
      [prior({ knowledgeLabels: ['نصب روی ویندوز'] })],
    );
    const once = selectRelevantKnowledge(ARTICLES, query, SUPPORT_CONTEXT_LIMITS.knowledge);
    expect(once.length).toBeLessThanOrEqual(SUPPORT_CONTEXT_LIMITS.knowledge);
    const scores = knowledgeScores(ARTICLES, query);
    for (const entry of once) {
      expect(scores[ARTICLES.indexOf(entry)]).toBeGreaterThan(0);
    }
    expect(once.map((e) => e.title)).not.toContain('زمان پشتیبانی');
    expect(selectRelevantKnowledge(ARTICLES, query, SUPPORT_CONTEXT_LIMITS.knowledge)).toEqual(
      once,
    );
    expect(SUPPORT_CONTEXT_LIMITS.knowledge).toBe(8);
  });

  it('a greeting matches nothing and carries no knowledge', () => {
    expect(matchTerms('سلام')).toEqual(new Set());
    // The greeting «وقت بخیر» is removed as a phrase (PR #244, MAJOR-1).
    expect(matchTerms('سلام وقت بخیر، درود')).toEqual(new Set());
    expect(matchTerms('وقتتون بخیر')).toEqual(new Set());
  });

  /*
   * PR #244, MAJOR-1: «وقت» is how a customer says a service's remaining time. Making it a stop
   * word (to keep a greeting off the expiry article) killed every one of these; the greeting is
   * removed as a phrase instead, and «وقت» counts again.
   */
  it.each(['وقتم تموم شد', 'چقدر وقت دارم', 'وقت سرویسم کی تموم میشه؟', 'چطور وقت اضافه بخرم'])(
    '«%s» ranks the expiry article first',
    (question) => {
      const ranked = selectRelevantKnowledge(
        EVAL_ARTICLES.map((a) => ({ ...a, tags: a.tags ?? [] })),
        knowledgeQueryFor([customer(question)], []),
        8,
      );
      expect(ranked[0]?.title).toBe('تمام شدن حجم یا زمان');
    },
  );

  it('«سلام وقت بخیر» still selects nothing', () => {
    expect(
      selectRelevantKnowledge(
        EVAL_ARTICLES.map((a) => ({ ...a, tags: a.tags ?? [] })),
        knowledgeQueryFor([customer('سلام وقت بخیر')], []),
        8,
      ),
    ).toEqual([]);
    expect(matchTerms('وقتی حجم تمام شود').has('وقت')).toBe(true);
    expect(selectRelevantKnowledge(ARTICLES, knowledgeQueryFor([customer('سلام')], []), 8)).toEqual(
      [],
    );
  });
});

describe('A8 — the context source builds the query', () => {
  const build = {
    payload: {
      services: [],
      orders: [],
      payments: [],
      knowledge: [],
      catalogue: [],
      addons: [],
      flags: { identityLinked: false },
    },
    knowledgeAvailable: 0,
    references: { services: new Map(), orders: new Map(), payments: new Map() },
  } as unknown as SupportContextBuild;
  const scope = { tenantId: 't', botInstanceId: null } as never;

  it('reads the conversation’s latest decisions and passes the weighted query on', async () => {
    const asked: unknown[] = [];
    const read: unknown[] = [];
    const source = new TbSupportContextSource(
      {
        incidentMessages: createIncidentMessages(createTranslator()),
        build: async (_scope, _customer, options) => {
          asked.push(options?.query);
          return build;
        },
      },
      {
        priorDecisions: async (_scope, conversationId, limit) => {
          read.push([conversationId, limit]);
          return [prior({ intent: 'اتصال', knowledgeLabels: [] })];
        },
      },
    );
    const transcript = [
      {
        id: 'm1',
        origin: 'INBOUND',
        author: 'CUSTOMER',
        kind: 'TEXT',
        text: 'وصل نمیشه',
        sentAt: new Date(0),
      },
    ] as const;
    await source.build(scope, 'c', { conversationId: 'conv-1', transcript });
    expect(read).toEqual([['conv-1', KNOWLEDGE_QUERY_PRIOR_JOBS]]);
    expect(asked).toEqual([
      [
        { text: 'وصل نمیشه', weight: 1 },
        { text: 'اتصال', weight: KNOWLEDGE_QUERY_WEIGHTS.intent },
        { text: TOPIC_QUERY_TERMS.CONNECTION_TROUBLESHOOTING, weight: 0.4, titleAndTagsOnly: true },
      ],
    ]);
  });

  it('without a transcript it passes the plain query, and reads no decision', async () => {
    const asked: unknown[] = [];
    const source = new TbSupportContextSource(
      {
        incidentMessages: createIncidentMessages(createTranslator()),
        build: async (_scope, _customer, options) => {
          asked.push(options?.query);
          return build;
        },
      },
      {
        priorDecisions: async () => {
          throw new Error('must not be read');
        },
      },
    );
    await source.build(scope, 'c', { query: 'وصل' });
    await source.build(scope, 'c');
    expect(asked).toEqual(['وصل', null]);
  });
});
