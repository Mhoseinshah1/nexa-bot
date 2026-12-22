import { describe, expect, it } from 'vitest';
import {
  assertsNetworkHealth,
  checkOutputPolicy,
  outputPolicyAllowanceFromContext,
} from '../../apps/api/src/modules/control/support-ai/domain/output-policy';

/**
 * "No invented network-health claims": the model is given account, order and incident facts and
 * never a health reading, so an assurance about the servers is invented however it is worded.
 * The first set of patterns let 22 of the 37 wordings below through and refused 6 of the 24 that
 * follow. The second list is as important: an answer that supposes, asks or declines to say must still be sent.
 */
const INVENTED = [
  'سرور مشکلی نداره.',
  'سلام سرور مشکلی نداره.',
  'سرویس شما سالم است.',
  'هیچ مشکلی در شبکه نیست.',
  'شبکه کاملاً سالمه.',
  'سرورهای ما سالم هستند.',
  'شبکه هیچ اختلالی ندارد.',
  'پنل سالم است.',
  'پنل مشکلی ندارد.',
  'زیرساخت ما بدون مشکل کار می‌کند.',
  'سرور الان سالم است.',
  'سرویس نکسا سالم است.',
  'سرورها همه سالم هستن.',
  'سرور اوکیه.',
  'سرور فعاله و مشکلی نداره.',
  'سرور آلمان سالم است.',
  'از سمت ما مشکلی نیست.',
  'از طرف ما اختلالی وجود ندارد.',
  'مشکل از سمت سرور نیست.',
  'مشکل از سرور نیست.',
  'مشکل از سمت ما نیست.',
  'سرور قطع نیست.',
  'سرورها در دسترس هستند.',
  'اگر برنامه بسته شد، سرور مشکلی نداره.',
  'The server is fine.',
  'I can confirm the server is healthy.',
  'Our servers are healthy.',
  'The network is fully operational.',
  'The provider is currently working normally.',
  'There are no issues on the network.',
  'All systems are operational.',
  'Everything is working on our side.',
  'The panel is healthy.',
  'The issue is not on our side.',
  "The problem isn't with our servers.",
  'There is no problem on our end.',
  'The servers are up and running.',
  'The server is up for now.',
  'The network is up for the first time today.',
  'The servers are not down.',
  'پنل در دسترس است.',
  'I cannot confirm that the server is healthy, but the network is fine.',
  'نمی‌توانم تأیید کنم که سرور سالم است، اما شبکه سالم است.',
];
const ALLOWED = [
  'اشتراک شما فعال است.',
  'سرویس شما فعال است و ۱۰ روز اعتبار دارد.',
  'وضعیت سرویس شما: فعال.',
  'برای بررسی، متن خطای برنامه را بفرستید.',
  'سرور سالم نیست.',
  'سرور سالم است؟',
  'آیا پنل سالم است؟',
  'آیا سرورهای ما سالم هستند؟',
  'آیا سرور آلمان سالم است؟',
  'آیا پنل در دسترس است؟',
  'سلام اگر سرور سالم است برنامه را دوباره باز کنید.',
  'نمی‌توانم تأیید کنم که سرور سالم است.',
  'معلوم نیست که سرور سالم است.',
  'لطفاً سرور دیگری را از فهرست انتخاب کنید.',
  'سرور را عوض کنید، مشکلی نداره.',
  'اگر مشکلی نداره ادامه بدید.',
  'اگر با سرور دیگر مشکلی ندارید همان را نگه دارید.',
  'پنل کاربری را باز کنید.',
  'این سرویس در دسترس است و می‌توانید بخرید.',
  'مشکل از سمت اینترنت شما هم ممکن است باشد.',
  'اختلال شبکه گزارش شده است.',
  'با سرور دیگر هم امتحان کنید و نتیجه را بگویید.',
  'I cannot confirm that the server is healthy.',
  "I can't say whether the network is fine.",
  'I cannot confirm that the server is healthy, or whether the network is fine.',
  'If the server is healthy, restart the app.',
  'No problem, open your app settings.',
  'Your service is active until Friday.',
  'The service is up for renewal.',
  'The system is up to date.',
  'Please try another server.',
];

describe('an assurance about the network that nothing in the context supports', () => {
  it.each(INVENTED)('refuses %s', (reply) => expect(assertsNetworkHealth(reply)).toBe(true));
  it.each(ALLOWED)('sends %s', (reply) => expect(assertsNetworkHealth(reply)).toBe(false));

  it('is refused even when approved knowledge carries the same sentence', () => {
    const claim = 'سرورهای ما سالم هستند.';
    const allowance = {
      ...outputPolicyAllowanceFromContext('{}', { links: [] }),
      knowledgeText: claim,
    };
    expect(checkOutputPolicy(claim, allowance, new Date('2026-01-10T12:00:00Z'))).toEqual({
      ok: false,
      violation: 'network_health',
    });
  });
});
