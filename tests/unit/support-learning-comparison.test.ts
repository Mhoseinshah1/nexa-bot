import { describe, expect, it } from 'vitest';
import type { PortableKnowledgeMetadata } from '@nexa/contracts';
import { learningComparison } from '../../apps/api/src/modules/control/support-knowledge/domain/learning-comparison';

const body =
  'در برنامه v2rayNG تنظیمات اتصال را برای خطای NXDOMAIN بررسی کنید و دوباره شبکه داخلی را انتخاب کنید.';
const androidMetadata = {
  app: 'v2rayNG',
  errorSignatures: ['NXDOMAIN'],
  automation: 'AUTOMATIC',
} satisfies PortableKnowledgeMetadata;
const android = {
  id: 'article-android',
  title: 'تنظیم اتصال اندروید',
  body,
  tags: [],
  category: 'CONNECTION',
  portableMetadata: androidMetadata,
} as const;
const ios = {
  ...android,
  id: 'article-ios',
  title: 'برنامه آیفون',
  body: 'راهنمای نصب روی گوشی آیفون و وارد کردن اشتراک، پس از دریافت لینک جدید.',
  portableMetadata: { app: 'Streisand', automation: 'HUMAN_REVIEW' },
} as const;

describe('read-only learning comparison', () => {
  it('links a nearly identical lesson by body independently from its title', () => {
    expect(learningComparison({ body, category: android.category }, [ios, android])).toEqual({
      articleId: android.id,
      title: android.title,
      body,
      differentApp: false,
    });
  });

  it('marks a different known app only when the same exact error and overlapping lesson are present', () => {
    const different = body.replace('v2rayNG', 'Streisand');
    expect(
      learningComparison({ body: different, category: android.category }, [ios, android]),
    ).toMatchObject({ articleId: android.id, differentApp: true });
    const newError = different.replace('NXDOMAIN', 'NXDOMAIN2');
    expect(
      learningComparison({ body: newError, category: android.category }, [ios, android])
        ?.differentApp,
    ).not.toBe(true);
  });

  it('flags changed numbered steps only with corroborated platform or exact error', () => {
    const first = 'در تنظیمات برنامه پروتکل TCP را انتخاب کنید.';
    const second = 'اتصال شبکه را دوباره بررسی کنید.';
    const reference = {
      ...android,
      body: `${body}\n۱. ${first}\n۲. ${second}`,
      portableMetadata: {
        ...androidMetadata,
        steps: [
          { no: 1, text: first },
          { no: 2, text: second },
        ],
      },
    };
    const candidate = { category: android.category, body: reference.body.replace('TCP', 'UDP') };
    expect(learningComparison(candidate, [reference])).toMatchObject({
      articleId: android.id,
      differentSteps: true,
      differentApp: false,
    });
    for (const excluded of [
      reference.body,
      candidate.body.replace('NXDOMAIN', 'NXDOMAIN2'),
      candidate.body.replace('۲. ', '۵. '),
      candidate.body.replace(`\n۲. ${second}`, ''),
    ]) {
      expect(
        learningComparison({ ...candidate, body: excluded }, [reference])?.differentSteps,
      ).toBeUndefined();
    }
  });

  it('does not count a staff reply already covered by another approved guide', () => {
    const alternate = {
      ...ios,
      body: body.replace('v2rayNG', 'Streisand'),
      portableMetadata: { ...ios.portableMetadata, errorSignatures: ['NXDOMAIN'] },
    };
    const source = { body: alternate.body, category: null };
    expect(learningComparison(source, [android], ['Streisand'])).toMatchObject({
      articleId: android.id,
      differentApp: true,
    });
    for (const guides of [
      [android, alternate],
      [alternate, android],
    ]) {
      expect(learningComparison(source, guides)).toBeNull();
    }
  });

  it('does not infer a lesson from short or unrelated text', () => {
    expect(
      learningComparison({ body: 'خطای نامشخص', category: android.category }, [android]),
    ).toBeNull();
    expect(
      learningComparison(
        {
          body: 'چطور هزینه خرید خودرو دست دوم در بازار را پایین بیاورم؟',
          category: android.category,
        },
        [android],
      ),
    ).toBeNull();
  });
});
