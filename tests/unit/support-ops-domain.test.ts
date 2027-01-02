import { describe, expect, it } from 'vitest';
import { interpretByRules } from '../../apps/api/src/modules/control/support-ops/domain/rules';
import {
  atLocal,
  lifetimeIn,
  minutesIn,
  startOfDay,
} from '../../apps/api/src/modules/control/support-ops/domain/persian-time';
import {
  toCustomerQuestion,
  toCustomerSentence,
} from '../../apps/api/src/modules/control/support-ops/domain/customer-wording';
import { customerOutcome } from '../../apps/api/src/modules/control/support-ops/domain/followup-eligibility';
import { assistantText } from '../../apps/api/src/modules/control/support-ops/domain/telegram-text';
import { fold } from '../../apps/api/src/modules/control/support-ops/domain/words';
import {
  emergencyRefusal,
  entitlementKeyOf,
  reportsDisconnection,
} from '../../apps/api/src/modules/commerce/rickpanel-support/application/emergency-recharge.service';
import {
  attachmentAllowed,
  isCustomerMessage,
  signatureMatches,
} from '../../apps/api/src/modules/commerce/rickpanel-support/application/rickpanel-ticket-rules';
import {
  exactPhrase,
  sameSubscription,
  subscriptionTokenOf,
} from '../../apps/api/src/modules/platform/providers/infrastructure/rickpanel-support.adapter';

const NOW = new Date('2027-01-01T10:00:00Z');
const ZONE = 'Asia/Tehran';
const read = (text: string) => interpretByRules(text, NOW, ZONE);

describe('reading an administrator sentence without a model', () => {
  it('reads the example sentence as one outage with an exception and one instruction', () => {
    const { requests, unused } = read(
      'الان مولتی لوکیشن فقط روی همراه اول مشکل داره، ایرانسل سالمه، فعلاً به مشتری‌ها بگو تنظیمات رو تغییر ندن',
    );
    expect(unused).toEqual([]);
    expect(requests.map((r) => r.kind)).toEqual(['INCIDENT_REPORT', 'INSTRUCTION']);
    expect(requests[0]).toMatchObject({
      names: 'مولتی لوکیشن',
      include: { networks: ['MCI'] },
      exclude: { networks: ['IRANCELL'] },
    });
    expect(requests[1]).toMatchObject({
      instruction: { kind: 'SAY', text: 'لطفاً تنظیمات را تغییر ندهید.' },
      lifetime: { kind: 'INCIDENT' },
    });
  });

  it('shows every clause it did not use, and keeps an unrelated order out of the scope', () => {
    expect(read('هلند قطعه، قیمت سه ماهه رو هم ارزون کن')).toMatchObject({
      requests: [{ include: { countries: ['NL'], months: [] } }],
      unused: ['قیمت سه ماهه رو هم ارزون کن'],
    });
    expect(read('همراه اول قطعه و فروش رو ببند').unused).toEqual(['فروش رو ببند']);
    expect(read('شاید آلمان مشکل داشته باشه')).toMatchObject({ requests: [] });
  });

  it('what customers are told never becomes who is told', () => {
    const scope = (text: string) => read(text).requests[0]!.include;
    expect(scope('به مشتری‌ها بگو از وای فای استفاده کنن').networks).toEqual([]);
    expect(scope('به مشتری‌های آلمان بگو صبر کنن').countries).toEqual(['DE']);
    expect(scope('بگو به مشتری‌های آلمان صبر کنن').countries).toEqual(['DE']);
  });

  it('something healthy first is an exception; one place both well and broken is a question', () => {
    expect(read('ایرانسل سالمه، آلمان قطعه').requests).toMatchObject([
      {
        kind: 'INCIDENT_REPORT',
        include: { countries: ['DE'] },
        exclude: { networks: ['IRANCELL'] },
      },
    ]);
    expect(read('آلمان با وای فای مشکلی نداره ولی با دیتا قطعه')).toMatchObject({
      requests: [],
    });
  });

  it('keeps at most five requests and hands the rest back', () => {
    const result = read(
      'آلمان قطعه. هلند قطعه. فرانسه قطعه. ترکیه قطعه. سوئد قطعه. فنلاند قطعه. کانادا قطعه',
    );
    expect(result.requests).toHaveLength(5);
    expect(result.overflow).toHaveLength(2);
  });
});

describe('times, wording and outcomes', () => {
  it('reads local times across a day boundary and never turns «فعلاً» into for ever', () => {
    expect(atLocal(NOW, ZONE, 0, 20).toISOString()).toBe('2027-01-01T16:30:00.000Z');
    expect(startOfDay(NOW, ZONE).toISOString()).toBe('2026-12-31T20:30:00.000Z');
    expect(lifetimeIn(fold('تا ساعت ۸ شب'), NOW, ZONE)).toEqual({
      kind: 'UNTIL',
      at: '2027-01-01T16:30:00.000Z',
    });
    expect(lifetimeIn(fold('فعلاً'), NOW, ZONE)?.kind).not.toBe('PERMANENT');
    expect(lifetimeIn(fold('از این به بعد'), NOW, ZONE)).toEqual({ kind: 'PERMANENT' });
    expect(minutesIn(fold('نیم ساعت دیگه'))).toBe(30);
  });

  it('turns an order into a polite sentence and a question into one question', () => {
    expect(toCustomerSentence('تنظیمات رو تغییر ندن').text).toBe('لطفاً تنظیمات را تغییر ندهید.');
    expect(toCustomerQuestion('با چه برنامه‌ای کار می‌کنه').text).toBe(
      'با چه برنامه‌ای کار می‌کنید؟',
    );
  });

  it('counts only an explicit recovery, never thanks or a question', () => {
    expect(customerOutcome('وصل شد ممنون')).toBe('RECOVERED');
    for (const text of ['ممنون', 'باشه', 'وصل شد؟', 'هنوز وصل نشده'])
      expect(customerOutcome(text), text).not.toBe('RECOVERED');
    expect(customerOutcome('خبر نده')).toBe('OPT_OUT');
  });

  it('a long Telegram preview says where the rest is, and lists what was not used once', () => {
    const long = assistantText({ text: 'الف'.repeat(3_000), unused: ['ب'] });
    expect(long.length).toBeLessThan(4_096);
    expect(long).toContain('پنل وب');
    expect(assistantText({ text: 'متن', unused: ['ب'] })).toContain('• ب');
  });
});

describe('RickPanel rules', () => {
  const account = {
    username: 'a',
    status: 'limited' as const,
    used_traffic: 1,
    created_at: '2026-01-01T00:00:00',
    sub_token: 'token-0001',
  };
  it('reads a link’s token from either route and matches it only exactly', () => {
    expect(subscriptionTokenOf('https://p.example/sub/a/token-0001')).toBe('token-0001');
    expect(subscriptionTokenOf('https://p.example/sub/token-0001')).toBe('token-0001');
    expect(subscriptionTokenOf('/sub/a/token-0001')).toBe('token-0001');
    expect(subscriptionTokenOf('https://p.example/')).toBeNull();
    expect(sameSubscription(account, 'https://p.example/sub/a/token-0001')).toBe(true);
    expect(sameSubscription(account, 'https://p.example/sub/a/token-0002')).toBe(false);
    expect(sameSubscription({ ...account, sub_token: null }, null)).toBe(false);
  });

  it('missing eligibility is unknown, and a new period needs the panel’s own numbers to change', () => {
    expect(emergencyRefusal({ ...account, emergency_eligible: true })).toBeNull();
    expect(emergencyRefusal(account)).toBe('ELIGIBILITY_UNKNOWN');
    expect(emergencyRefusal({ ...account, emergency_eligible: false })).toBe('NOT_ELIGIBLE');
    expect(emergencyRefusal({ ...account, status: 'on_hold', emergency_eligible: true })).toBe(
      'STATE_NOT_ELIGIBLE',
    );
    expect(entitlementKeyOf(account)).toBe(entitlementKeyOf({ ...account, used_traffic: 9 }));
    expect(entitlementKeyOf(account)).not.toBe(entitlementKeyOf({ ...account, expire: 5 }));
  });

  it('only a stated disconnection can start the automatic mode', () => {
    for (const text of ['وصل نمیشه', 'اینترنتم قطع شده', 'کار نمی‌کنه', 'اینترنت ندارم'])
      expect(reportsDisconnection(text), text).toBe(true);
    for (const text of ['چطور وصل بشم؟', 'قیمت تمدید چنده؟', 'سلام', 'وصل شد ممنون'])
      expect(reportsDisconnection(text), text).toBe(false);
  });

  it('takes ten words in the panel’s order or none', () => {
    const address = ['n', 'h', 'c', 's'];
    const own = ['r', 'l', 't', 'p', 'g', 'x'];
    const good = { phrase: [...address, ...own].join(' '), words: own, address_words: address };
    expect(exactPhrase({ ...good, phrase: ` ${good.phrase.replace(' ', '  ')} ` })).toBe(
      good.phrase,
    );
    expect(exactPhrase({ ...good, phrase: own.join(' ') })).toBeNull();
    expect(exactPhrase({ ...good, words: [...own.slice(0, 5), 'zz'] })).toBeNull();
    expect(exactPhrase({ ...good, address_words: [] })).toBeNull();
  });

  it('an unknown sender is staff, so the assistant stays silent', () => {
    const message = { id: 1, body: '', created_at: NOW, sender_admin_username: null };
    expect(isCustomerMessage({ ...message, sender: 'user' })).toBe(true);
    expect(isCustomerMessage({ ...message, sender: 'robot' })).toBe(false);
    expect(isCustomerMessage({ ...message, sender: 'user', sender_admin_username: 'x' })).toBe(
      false,
    );
  });

  it('allows a file by extension, type and size together, and reads its signature', () => {
    const file = { filename: 'a.png', contentType: 'image/png', size: 10 };
    expect(attachmentAllowed(file)).toBe(true);
    expect(attachmentAllowed({ ...file, filename: 'a.html' })).toBe(false);
    expect(attachmentAllowed({ ...file, contentType: 'text/html' })).toBe(false);
    expect(attachmentAllowed({ ...file, size: 2 * 1024 * 1024 + 1 })).toBe(false);
    expect(attachmentAllowed({ ...file, size: 0 })).toBe(false);
    expect(signatureMatches('image/png', new Uint8Array([0x3c, 0x73]))).toBe(false);
    expect(signatureMatches('text/plain', new Uint8Array([0x61, 0]))).toBe(false);
  });
});
