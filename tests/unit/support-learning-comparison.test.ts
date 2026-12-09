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
