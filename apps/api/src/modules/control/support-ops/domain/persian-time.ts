import type { OpsLifetime } from './interpretation.js';

const NUMBERS: Record<string, number> = {
  یک: 1,
  یه: 1,
  دو: 2,
  سه: 3,
  چهار: 4,
  پنج: 5,
  شش: 6,
  شیش: 6,
  هفت: 7,
  هشت: 8,
  نه: 9,
  ده: 10,
  نیم: 0.5,
  دوازده: 12,
  بیست: 20,
  سی: 30,
};
export const NUMBER_WORD = '\\d{1,3}|' + Object.keys(NUMBERS).join('|');
export const numberOf = (word: string) => NUMBERS[word] ?? Number(word);

interface Local {
  y: number;
  m: number;
  d: number;
  h: number;
  min: number;
}
function local(at: Date, zone: string): Local {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB-u-ca-gregory', {
      timeZone: zone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((p) => [p.type, Number(p.value)]),
  );
  return {
    y: parts['year']!,
    m: parts['month']!,
    d: parts['day']!,
    h: parts['hour']!,
    min: parts['minute']!,
  };
}
/** The instant a store-local wall clock names. Two passes settle an offset change. */
export function atLocal(now: Date, zone: string, days: number, hour: number, minute = 0): Date {
  const today = local(now, zone);
  const wanted = Date.UTC(today.y, today.m - 1, today.d + days, hour, minute);
  let guess = wanted;
  for (let i = 0; i < 2; i += 1) {
    const seen = local(new Date(guess), zone);
    guess += wanted - Date.UTC(seen.y, seen.m - 1, seen.d, seen.h, seen.min);
  }
  return new Date(guess);
}
export function startOfDay(now: Date, zone: string, days = 0): Date {
  return atLocal(now, zone, days, 0);
}

/** Reads how long something lasts from already-normalised Persian. Unclear words stay unclear. */
export function lifetimeIn(q: string, now: Date, zone: string): OpsLifetime | null {
  if (/(?:برای همیشه|همیشه|همیشگی|دایم|دائم|از این به بعد|کلا دیگه)/u.test(q))
    return { kind: 'PERMANENT' };
  if (
    /تا (?:وقتی|زمانی|موقعی)?\s*(?:که )?(?:حل|رفع|درست|وصل|اوکی)|تا (?:پایان|اخر) (?:اختلال|مشکل)|تا رفع/u.test(
      q,
    )
  )
    return { kind: 'INCIDENT' };
  const clock = /تا ساعت (\d{1,2})(?::(\d{2}))?(?: (صبح|ظهر|عصر|شب))?/u.exec(q);
  if (clock) {
    let hour = Number(clock[1]);
    const part = clock[3];
    if (hour <= 23) {
      if (hour < 12 && (part === 'عصر' || part === 'شب' || (part === 'ظهر' && hour < 6)))
        hour += 12;
      if (hour === 12 && part === 'شب') hour = 24;
      const minute = Number(clock[2] ?? 0);
      let at = atLocal(now, zone, /فردا/u.test(q) ? 1 : 0, hour, minute);
      // «تا ساعت ۸» said at noon can only be this evening. Said at night, it is the morning.
      if (at <= now && !part && hour < 12) at = atLocal(now, zone, 0, hour + 12, minute);
      if (at <= now) at = atLocal(now, zone, 1, hour, minute);
      return { kind: 'UNTIL', at: at.toISOString() };
    }
  }
  const span = new RegExp(
    `(?:تا|برای) (${NUMBER_WORD}) (دقیقه|ساعت|روز|هفته|ماه)(?: (?:دیگه|دیگر|اینده|بعد))?`,
    'u',
  ).exec(q);
  if (span) {
    const unit = { دقیقه: 1, ساعت: 60, روز: 1440, هفته: 10_080, ماه: 43_200 }[span[2] as 'روز'];
    return {
      kind: 'UNTIL',
      at: new Date(now.getTime() + numberOf(span[1]!) * unit * 60_000).toISOString(),
    };
  }
  if (/تا (?:امشب|اخر شب|شب)/u.test(q))
    return { kind: 'UNTIL', at: atLocal(now, zone, 1, 0).toISOString() };
  if (/تا فردا شب/u.test(q)) return { kind: 'UNTIL', at: atLocal(now, zone, 2, 0).toISOString() };
  if (/تا فردا(?: صبح)?/u.test(q))
    return { kind: 'UNTIL', at: atLocal(now, zone, 1, 9).toISOString() };
  if (/تا پس ?فردا/u.test(q)) return { kind: 'UNTIL', at: atLocal(now, zone, 2, 9).toISOString() };
  if (/تا (?:اخر|پایان) هفته/u.test(q)) {
    const day = new Date(atLocal(now, zone, 0, 12)).getUTCDay(); // Friday closes the Iranian week.
    const left = (5 - day + 7) % 7;
    return { kind: 'UNTIL', at: atLocal(now, zone, left + 1, 0).toISOString() };
  }
  return null;
}

export function hoursAgoIn(q: string): number | null {
  const m = new RegExp(`(${NUMBER_WORD}) ساعت (?:پیش|قبل)`, 'u').exec(q);
  return m ? numberOf(m[1]!) : null;
}
/** A reminder or snooze length, in minutes. */
export function minutesIn(q: string): number | null {
  const m = new RegExp(`(${NUMBER_WORD}) (دقیقه|ساعت)`, 'u').exec(q);
  return m
    ? Math.round(numberOf(m[1]!) * (m[2] === 'ساعت' ? 60 : 1))
    : /نیم ساعت/u.test(q)
      ? 30
      : null;
}
