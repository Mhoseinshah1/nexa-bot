import { describe, expect, it } from 'vitest';
import {
  autoHumanRequestGuard,
  isFailureFeedback,
  moneyMatterOf,
  mentionsMoneyTopic,
  repeatsEarlierAdvice,
} from '../../apps/api/src/modules/control/support-ai/domain/auto-reply-guards';
import { assertsNetworkHealth } from '../../apps/api/src/modules/control/support-ai/domain/output-policy';
import {
  recordedTroubleshootingStepResult,
  repeatsFailedAdvice,
} from '../../apps/api/src/modules/control/support-ai/domain/troubleshooting';

describe('AI-02: the model cannot announce live network state', () => {
  it.each([
    'اختلال ایرانسل رفع شده',
    'همهٔ سرورها وصل شدند',
    'تا ۱۰ دقیقه دیگر حتماً وصل می‌شوید',
    'اختلال شبکه گزارش شده است.',
    'درگاه پرداخت دچار اختلال شده',
    'سرورهای آلمان فعلاً قطع هستند',
    'The outage has been resolved.',
  ])('%s', (text) => expect(assertsNetworkHealth(text)).toBe(true));
});
describe('AI-06: explicit requests precede the model', () => {
  it.each([
    'پشتیبان انسانی می‌خوام',
    'منو به پشتیبان وصل کن',
    'می‌خوام با پشتیبان صحبت کنم',
    'لطفا منو وصل کن به اپراتور',
    'به ادمین وصلم کنید',
    'وصل کن به پشتیبان انسانی',
    'پشتیبان میخوام',
    'میخوام با ادمین حرف بزنم',
    'poshtiban mikham',
    'گفت‌وگو با پشتیبان',
  ])('%s', (text) =>
    expect(autoHumanRequestGuard([text])).toMatchObject({ pass: false, reason: 'HUMAN_REQUESTED' }),
  );
  it.each([
    'پشتیبان نمی‌خوام',
    'نمی‌خوام با پشتیبان صحبت کنم',
    'گفته «پشتیبان میخوام» ولی من نه',
    'به پشتیبان وصل نکن',
    'poshtiban nemikham',
  ])('not requested: %s', (text) => expect(autoHumanRequestGuard([text]).pass).toBe(true));
});
describe('AI-08: previously tried advice', () => {
  it.each(['هنوز قطعه', 'بازم قطعه', 'مشکل پابرجاست', 'هنوز وصل نمی‌شم', 'bazam ghate'])(
    '%s',
    (text) => {
      expect(isFailureFeedback(text)).toBe(true);
      expect(recordedTroubleshootingStepResult(text)).toBe('FAILED');
    },
  );
  it('ignores politeness but preserves negation and parameters', () => {
    const text = 'برنامه را یک بار ببندید و باز کنید';
    for (const similar of [
      repeatsEarlierAdvice('لطفاً ' + text + '.', [text]),
      repeatsFailedAdvice('لطفا ' + text + '!', text),
    ])
      expect(similar).toBe(true);
    expect(repeatsEarlierAdvice('لطفاً برنامه را به‌روز نکنید', ['برنامه را به‌روز کنید'])).toBe(
      false,
    );
    expect(
      repeatsEarlierAdvice('گزینه شماره ۲ را امتحان کنید', ['گزینه شماره ۳ را امتحان کنید']),
    ).toBe(false);
  });
});
describe('AI-09: data allowance and money', () => {
  it.each(['چرا حجمم کسر شد؟', 'از ترافیکم کسر شده', 'حجم مصرفی من کم شد'])('%s', (text) => {
    expect(moneyMatterOf([text])).toBe('NONE');
    expect(mentionsMoneyTopic(text)).toBe(false);
  });
  it.each([
    'پول کم شد ولی اشتراک نیومد',
    'پرداخت کردم ولی حجم اضافه نشد',
    'حجمم کسر شد و از حسابم کسر شد',
    'از حجمم کم شد، مبلغ کسر شد',
  ])('%s', (text) => expect(moneyMatterOf([text])).toBe('PAID_NOT_RECEIVED'));
});
