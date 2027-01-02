import { describe, expect, it } from 'vitest';
import { NO_SCOPE } from '../../apps/api/src/modules/control/support-ops/domain/interpretation';
import { readingFrom } from '../../apps/api/src/modules/control/support-ops/domain/model-reading';
import {
  interpretByRules,
  scopedFollowup,
} from '../../apps/api/src/modules/control/support-ops/domain/rules';

const at = new Date('2027-01-02T10:00:00Z');
const zone = 'Asia/Tehran';
const read = (text: string) => interpretByRules(text, at, zone);

describe('Persian incident intent and audience boundaries', () => {
  it.each(['رفع شد یا خیر', 'برطرف شد؟', 'آیا رایتل سالمه؟', 'اختلال تموم شد؟'])(
    'keeps the status question read-only: %s',
    (text) => {
      expect(read(text).requests.map((r) => r.kind)).toEqual(['QUERY_INCIDENTS']);
    },
  );

  it('distinguishes recovery, ongoing trouble and unrelated expiry', () => {
    expect(read('اختلال تمام شد').requests).toMatchObject([{ kind: 'INCIDENT_RESOLVE' }]);
    expect(read('قطعی تموم نشده').requests).toMatchObject([{ kind: 'INCIDENT_STILL_ACTIVE' }]);
    expect(read('اشتراک تموم شد').requests).toEqual([]);
  });

  it.each([
    'کاربر گفت «هلند قطعه» اما الان بررسی کردم و هلند سالمه',
    'اگر هلند قطع شد به من خبر بده',
    'اگه مشکل رفع شد، بهم بگو',
    'اگر دوباره قطع شد',
  ])('asks for context without proposing a change: %s', (text) => {
    expect(read(text)).toMatchObject({ requests: [], unused: [text] });
  });

  it('keeps an explicit troubleshooting instruction actionable', () => {
    expect(
      read('اگر مشتری گفت ساب مشکل داره اول بپرس با چه برنامه‌ای وصل میشه').requests,
    ).toMatchObject([{ kind: 'INSTRUCTION', instruction: { kind: 'ASK_FIRST' } }]);
  });

  it('keeps the panel name out of geography without dropping a separate location', () => {
    expect(read('پنل لندن قطعه').requests).toMatchObject([
      { names: 'لندن', include: { countries: [] } },
    ]);
    expect(read('پنل لندن برای هلند مشکل داره').requests).toMatchObject([
      { include: { countries: ['NL'] } },
    ]);
  });

  it('retains the explicitly affected operator and both healthy exclusions', () => {
    expect(read('هلند روی ایرانسل قطعه، همراه اول و رایتل سالمن').requests).toMatchObject([
      {
        kind: 'INCIDENT_REPORT',
        include: { countries: ['NL'], networks: ['IRANCELL'] },
        exclude: { networks: ['MCI', 'RIGHTEL'] },
        excludedNames: '',
      },
    ]);
  });

  it.each([
    'به منتظرها خبر بده',
    'به اونایی که منتظر بودن خبر بده',
    'به مشتری‌های منتظر اطلاع بده',
    'به منتظرها بگو وصل شد',
    'به کسانی که پیام داده بودن خبر بده حل شده',
    'به کسایی که منتظر بودن خبر بده',
    '#abc12345 به منتظرها خبر بده',
  ])('keeps ordinary whole-list requests available: %s', (sentence) => {
    const [request] = read(sentence).requests;
    expect(request?.kind).toBe('NOTIFY_WAITING');
    expect(scopedFollowup(request!)).toBe(false);
  });

  it.each([
    ['NOTIFY_WAITING', 'به منتظرها به جز ایرانسل خبر بده', 'خبر بده'],
    ['INCIDENT_RESOLVE', 'ایرانسل حل شد', 'حل شد'],
  ])('keeps the original scope even if the model drops it for %s', (kind, sentence, short) => {
    const parse = (span: string) =>
      readingFrom(
        {
          requests: [
            {
              kind,
              spans: [span],
              names: '',
              include: NO_SCOPE,
              exclude: NO_SCOPE,
              excludedNames: '',
              lifetime: 'INCIDENT',
              instruction: null,
              samePrevious: false,
            },
          ],
        },
        sentence,
        at,
        zone,
      );
    expect(parse(short)?.requests).toEqual([]);
    const request = parse(sentence)?.requests[0];
    if (kind === 'NOTIFY_WAITING') expect(request?.exclude.networks).toEqual(['IRANCELL']);
    else expect(request?.include.networks).toEqual(['IRANCELL']);
  });

  it('rejects model spans that omit the question or the source of a quote', () => {
    const output = {
      requests: [
        {
          kind: 'INCIDENT_RESOLVE',
          spans: ['رفع شد'],
          names: '',
          include: NO_SCOPE,
          exclude: NO_SCOPE,
          excludedNames: '',
          lifetime: 'INCIDENT',
          instruction: null,
          samePrevious: false,
        },
      ],
    };
    expect(readingFrom(output, 'رفع شد', at, zone)?.requests).toHaveLength(1);
    expect(readingFrom(output, 'رفع شد یا خیر؟', at, zone)?.requests).toEqual([]);
    expect(readingFrom(output, 'مشتری نوشته «رفع شد» اما هنوز مشکل داریم', at, zone)).toBeNull();
  });
});
