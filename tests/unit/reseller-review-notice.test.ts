import { describe, expect, it } from 'vitest';
import { resellerReviewPages } from '../../apps/api/src/modules/commerce/reseller-requests/application/reseller-review-notice';

describe('reseller review notice pages', () => {
  it('keeps every configured answer without splitting a Unicode character at a page boundary', () => {
    const first = `${'آ'.repeat(1499)}🔑${'ب'.repeat(499)}`;
    const second = 'شرح تکمیلی';
    const result = resellerReviewPages(
      {
        answers: [
          { questionId: 'q1', text: 'پرسش نخست', required: true, maxLength: 2000, answer: first },
          { questionId: 'q2', text: 'پرسش دوم', required: false, maxLength: 2000, answer: second },
        ],
      },
      [],
      null,
      '—',
    );
    expect(result.length).toBeGreaterThan(1);
    expect(result.every((page) => page.length <= 1800)).toBe(true);
    expect(result.join('')).toBe(`۱. پرسش نخست\n↪️ ${first}\n\n۲. پرسش دوم\n↪️ ${second}`);
  });

  it('includes the reply and recent history without including newer messages', () => {
    const result = resellerReviewPages(
      { answers: [] },
      [
        { id: 'old', senderType: 'CUSTOMER', body: 'پاسخ قدیمی' },
        { id: 'a', senderType: 'ADMIN', body: 'سؤال بررسی' },
        { id: 'b', senderType: 'ADMIN', body: 'توضیح سؤال' },
        { id: 'reply', senderType: 'CUSTOMER', body: 'پاسخ متقاضی' },
        { id: 'later', senderType: 'ADMIN', body: 'پیام بعدی' },
      ],
      'reply',
      '—',
    );
    expect(result).toEqual(['🛠 سؤال بررسی\n\n🛠 توضیح سؤال\n\n👤 پاسخ متقاضی']);
  });
});
