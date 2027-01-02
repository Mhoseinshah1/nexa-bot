import { SUPPORT_ADMIN_MAX_REQUESTS, type SupportInstructionKind } from '@nexa/contracts';
import {
  NO_SCOPE,
  type OpsInterpretation,
  type OpsLifetime,
  type OpsRequest,
  type OpsRequestKind,
} from './interpretation.js';
import { toCustomerQuestion, toCustomerSentence } from './customer-wording.js';
import { hoursAgoIn, lifetimeIn, minutesIn } from './persian-time.js';
import { APP_ALIASES, fold, hasScope, mergeScope, scopeWords, withoutScope } from './words.js';

/**
 * The deterministic reader. It understands the sentences administrators actually repeat and
 * says so when it does not: anything it cannot place is returned as unused, never guessed.
 * Its vocabulary is closed, so it works with no provider, no budget and no network.
 */
interface Clause {
  readonly raw: string;
  readonly q: string;
}

const FILLER =
  /^(?:خب|خوب|سلام|درود|ممنون|مرسی|باشه|اوکی|بله|ok|لطفا|ببین|راستی|خسته نباشی|خسته نباشید|دمت گرم|هی|اهان|اره)(?: (?:خب|سلام|لطفا|ممنون))*$/u;
const LEAD = /^(?:خب|خوب|سلام|باشه|اوکی|راستی|ببین|لطفا|پس|بعد|بعدش|ولی|اما|البته|و)\s+/u;
const TROUBLE =
  /مشکل|قطع|اختلال|وصل نمی|وصل نیست|کار نمی|خراب|کند شده|کندی|پایین|داون|down|moshkel|ghat|دیسکانکت|disconnect|از دسترس خارج|پینگ ندار|(?:^| )کنده(?= |$)|نمی ?ش\S* وصل/u;
const HEALTHY =
  /سالم|مشکلی? ندار|مشکلی نیست|اوکیه|اوکی است|درسته|وصله|خوبه|قطع نیست|قطع نشد|کار میکنه|کار می کنه|کار میکند/u;
const SOLVED =
  /حل شد|رفع شد|درست شد|برطرف شد|اوکی شد|وصل شد|حلش کرد|رفعش کرد|hal shod|dorost shod|(?:قطعی|اختلال|مشکل) (?:تموم شد|تمام شد|پایان یافت)/u;
const NOT_SOLVED =
  /همچنان (?:برقرار|مشکل|قطع|اختلال)|(?:حل|رفع|درست|برطرف) نشد|(?:قطعی|اختلال|مشکل) (?:تموم نشد|تمام نشد|پایان نیافت)|هنوز (?:مشکل|قطع|اختلال|برقرار|هست|ادامه|باز)|ادامه داره|ادامه دارد/u;
export const statusQuestion = (q: string) =>
  /[؟?]|(?:^| )(?:ایا|یا نه|یا خیر|کی|چرا)(?= |$)/u.test(q) &&
  (SOLVED.test(q) || NOT_SOLVED.test(q) || TROUBLE.test(q) || HEALTHY.test(q)) &&
  !instructionKind(q);

/** Do not promote reported speech or a request for a private alert to a customer instruction.
 * Check before splitting: the quote and its retraction can be in separate clauses. */
export function needsContext(text: string): boolean {
  const { command } = labelled(text);
  const q = fold(command);
  const personal = /(?:^| )(?:بهم|به من|به خودم|به ما|بهمون) (?:بگو|خبر بده|اطلاع بده)(?= |$)/u;
  const reported =
    /(?:^| )(?:مشتری|کاربر)(?: ?ها|ا)? (?:گفت|گفته|گفتن|می ?گه|می ?گن|نوشت|نوشته|گزارش داد)(?= |:|$)/u;
  const conditional = /(?:^| )(?:اگر|اگه|هر وقت|هروقت|در صورتی که)(?= |$)/u.test(q);
  if (personal.test(q)) return true;
  if (conditional) return !instructionKind(q) || /[،,؛;]/u.test(command);
  return reported.test(q);
}
/** A guess is not a report. It is handed back as unread, so the administrator decides. */
const UNSURE =
  /(?:^| )(?:شاید|احتمالا|ممکنه|فکر (?:کنم|نکنم|میکنم)|گمونم|به نظرم|مطمئن نیستم)(?= |$)/u;
/** An order at the end of a clause: whatever it is, it is not a piece of an outage's scope. */
const ORDER = /(?:^| )(?:کن|بده|بزن|ببند|بردار|بفرست|بساز|بیار|برگردون|برگردان)$/u;
const SAME =
  /(?:^| )(?:همون|همان|همین|قبلی|قبلیه|اون مشکل|ان مشکل|اون اختلال|مشکل دیروز|مشکل صبح)(?= |$)/u;
const ONLY = /(?:^| )(?:فقط|صرفا|تنها)(?= |$)/u;
const EXCEPT = /(?<=^|\s)(?:به[\s\u200c]?جز|بجز|غیر از|غیراز|جز|منهای)(?=\s)/u;

/** Follow-up freezes the whole eligible list for one incident. It cannot filter that list. */
export function scopedFollowup(request: OpsRequest): boolean {
  const q = fold(request.spans.join(' '));
  if (
    ONLY.test(q) ||
    EXCEPT.test(q) ||
    hasScope(request.include) ||
    hasScope(request.exclude) ||
    request.excludedNames
  )
    return true;
  // Keep the words of the ordinary request, including «به اونایی که منتظر بودن خبر بده».
  // An extra name (a product, a saved group, a channel) needs clarification.
  return request.names
    .split(' ')
    .some(
      (word) =>
        word &&
        !/^(?:منتظر(?:ها|های|ا|ین|ان)?|اونایی|اونهایی|کسانی|بودن|بودند|موندن|مانده|پیام|داده|گرفتن|گرفته|خبر|اطلاع|رسانی|بده|بدید|بدین|بهشون|برطرف|رخداد)$/u.test(
          word,
        ),
    );
}

/** Splits on punctuation first and on a spoken «و» only when both sides stand on their own. */
export function clausesOf(text: string): Clause[] {
  const out: Clause[] = [];
  const push = (raw: string) => {
    const clean = raw.trim();
    if (clean) out.push({ raw: clean, q: fold(clean) });
  };
  // «آلمان قطعه به همه بگو …»: spoken without a pause, and still two requests.
  const spoken = (part: string) => {
    const at = part.search(
      /\s+به\s+(?:همه|منتظر|مشتری|اونا|اون\u200cها|کسایی|کسانی)\S*\s.*(?:بگو|بگید|بگین|خبر بده|اطلاع بده)/u,
    );
    return at > 0 && kindOf(fold(part.slice(0, at))) !== null
      ? [part.slice(0, at), part.slice(at)]
      : [part];
  };
  const parts = text.split(/[،,؛;\n]+|(?<=[.!؟?])\s+|\.(?=\s|$)|\s+(?:ولی|اما|بعدش)\s+/u);
  for (const part of parts.flatMap((one) => (one ? spoken(one) : []))) {
    if (!part) continue;
    let rest = part;
    for (;;) {
      let cut = -1;
      for (const m of rest.matchAll(/\s+و\s+/gu)) {
        const left = rest.slice(0, m.index);
        const right = rest.slice(m.index + m[0].length);
        if (standsAlone(fold(left)) && (standsAlone(fold(right)) || ordersElse(left, right))) {
          cut = m.index;
          push(left);
          rest = right;
          break;
        }
      }
      if (cut === -1) break;
    }
    push(rest);
  }
  return out;
}
/** «… و فروش رو ببند»: another order. «بگو ببندن و باز کنن» is still one sentence to say. */
const ordersElse = (left: string, right: string) =>
  ORDER.test(fold(right)) && !(instructionKind(fold(left)) === 'SAY' && !/ن$/u.test(fold(left)));
const standsAlone = (q: string) => kindOf(q) !== null || healthy(q);
/** «با چه برنامه‌ای کار می‌کنه» is a question to ask, not a report that something works. */
const healthy = (q: string) =>
  HEALTHY.test(q) && !SOLVED.test(q) && !statusQuestion(q) && instructionKind(q) === null;

/** «همون مشکل برگشت»، «#a1b2 را دوباره باز کن»: the same outage again, as a new record. */
export const RECURS = /(?:^| )(?:برگشت|برگشته|عود کرد\S*|دوباره|reopen)(?= |$)/u;
const REOPEN = /(?:^| )(?:reopen|دوباره بازش? کن|باز دوباره|از نو بازش? کن)(?= |$)/u;

function kindOf(q: string): OpsRequestKind | null {
  const asks =
    /[؟?]|(?:^| )(?:چه|چند|کدوم|کدام|چیا|ایا)(?= |$)|(?:نشون|نشان) بده|لیست|بگو (?:چند|چه|کدوم)/u.test(
      q,
    );
  const orders =
    /(?:^| )(?:بگو|بگید|بگین) (?!چند|چه|کدوم)|بپرس|پیشنهاد (?:نده|ندید|نکن|بده)|معرفی نکن|توصیه نکن|خبر بده/u.test(
      q,
    );
  if (asks && !orders) {
    if (/دستور|قانون|قاعده/u.test(q)) return 'QUERY_INSTRUCTIONS';
    if (/منتظر|درگیر|تحت تاثیر/u.test(q)) return 'QUERY_WAITING';
    if (/بیشتر|پرتکرار|امار|موضوع|چه مشکلی داشتن|چه مشکلاتی/u.test(q)) return 'QUERY_TOPICS';
    if (/مشکل|اختلال|رخداد|قطع|باز|وضعیت/u.test(q)) return 'QUERY_INCIDENTS';
  }
  if (statusQuestion(q)) return 'QUERY_INCIDENTS';
  if (REOPEN.test(q)) return 'INCIDENT_REPORT';
  if (/^(?:مشکلات|رخدادها?ی?|اختلال ?ها?ی?|موارد)(?: های?)? (?:باز|فعال)|^وضعیت|^چه خبر/u.test(q))
    return 'QUERY_INCIDENTS';
  if (/^(?:دستور ?ها?ی?|قوانین)(?: های?)? فعال/u.test(q)) return 'QUERY_INSTRUCTIONS';
  if (/(?:پاسخ|جواب)(?: های?)? ?(?:خودکار|اتوماتیک|ربات|دستیار)|دستیار|ربات/u.test(q)) {
    if (/متوقف کن|قطع کن|خاموش کن|نگه دار|نگهدار|استاپ|جواب نده/u.test(q))
      return 'AUTOMATION_PAUSE';
    if (/ادامه بده|روشن کن|(?:^| )فعال کن|دوباره (?:شروع|فعال)|از سر بگیر/u.test(q))
      return 'AUTOMATION_RESUME';
  }
  if (/(?:^| )خودت .{0,24}جواب نده/u.test(q)) return 'AUTOMATION_PAUSE';
  if (/منتظر\S* (?:.{0,12} )?بگو/u.test(q)) return 'NOTIFY_WAITING';
  if (
    /(?:دستور|قانون|قاعده|اون چیزی|متن).*(?:لغو کن|بردار|حذف کن|پاک کن|دیگه لازم نیست|تموم کن)|(?:لغو|بردار).*(?:دستور|قانون)/u.test(
      q,
    )
  )
    return 'INSTRUCTION_WITHDRAW';
  if (/(?:خبر|اطلاع) (?:بده|بدید|بدین|رسانی کن)|اطلاع رسانی کن|بهشون بگو (?:حل|رفع|درست)/u.test(q))
    return 'NOTIFY_WAITING';
  if (
    /(?:اموزش|مقاله|راهنما|متن).*(?:جایگزین|عوض|اصلاح|ویرایش|تغییر بده)|به ?جا ?ی? ?(?:اون|ان) (?:اموزش|راهنما)/u.test(
      q,
    )
  )
    return 'KNOWLEDGE_REPLACE';
  if (/(?:اموزش|مقاله|راهنما).*(?:کنار بذار|کنار بگذار|بازنشسته|حذف کن|استفاده نکن|بردار)/u.test(q))
    return 'KNOWLEDGE_RETIRE';
  if (/(?:اموزش|مقاله|راهنما|نسخه).*(?:برگردون|برگردان|بازگردون|نسخه قبل)/u.test(q))
    return 'KNOWLEDGE_RESTORE';
  if (/^(?:یاد بگیر|اینو یاد بگیر|این رو یاد بگیر|اموزش جدید|این اموزش)/u.test(q))
    return 'KNOWLEDGE_TEACH';
  if (/(?:منظورم|منظور).*(?:یعنی|همون|است)|(?:یادت باشه|یادت بمونه) .* یعنی/u.test(q))
    return 'ALIAS_SAVE';
  if (instructionKind(q)) return 'INSTRUCTION';
  if (
    /(?:بعدا|دیرتر) (?:بررسی|چک|یاداوری|نگاه)|یاداوری کن|(?:ساعت|دقیقه) (?:دیگه|دیگر|بعد) (?:یاداوری|بپرس|خبر|چک|بررسی)/u.test(
      q,
    )
  )
    return 'INCIDENT_SNOOZE';
  if (UNSURE.test(q)) return null;
  if (NOT_SOLVED.test(q)) return 'INCIDENT_STILL_ACTIVE';
  if (SOLVED.test(q) && !/نمی ?ش\S* وصل/u.test(q)) return 'INCIDENT_RESOLVE';
  if (TROUBLE.test(q) && !healthy(q)) return 'INCIDENT_REPORT';
  return null;
}

function instructionKind(q: string): SupportInstructionKind | null {
  if (/(?:اول|قبلش|قبل از هر چیز) .{0,24}بپرس|بپرس .{0,40}(?:چه|کدوم|چی)/u.test(q))
    return 'ASK_FIRST';
  if (
    /(?:پیشنهاد|معرفی|توصیه) (?:نده|ندید|ندین|نکن|نکنید|نکنین)|(?:دیگه|اصلا|هیچوقت) .{0,40}(?:نگو|نفرست|نده|نکن)|(?:^| )نگو(?= |$)/u.test(
      q,
    )
  )
    return 'AVOID';
  if (
    /ترجیح (?:بده|بدید)|(?:بهتره|ترجیحا) .{0,40}(?:پیشنهاد|معرفی)|اول .{0,40}(?:پیشنهاد|معرفی) (?:بده|کن)|بیشتر .{0,40}پیشنهاد بده/u.test(
      q,
    )
  )
    return 'PREFER';
  if (
    /لحن|رسمی(?: ?تر)? (?:باش|جواب|حرف)|صمیمی(?: ?تر)? (?:باش|جواب|حرف)|کوتاه(?: ?تر)? جواب|مودب/u.test(
      q,
    )
  )
    return 'STYLE';
  if (/(?:^| )(?:بگو|بگید|بگین|اعلام کن|بنویس)(?= |$)/u.test(q)) return 'SAY';
  return null;
}

/** «… متن: …» and «… یادداشت: …» are explicit fields; neither is read as a command. */
function labelled(text: string) {
  const parts = text.split(
    /(?:^|\s|[،.])(متن\s*(?:عمومی|مشتری|پیام|جدید)?|یادداشت\s*(?:داخلی)?)\s*[:：]\s*/gu,
  );
  let command = parts[0]!;
  let body: string | undefined;
  let note: string | undefined;
  for (let i = 1; i < parts.length; i += 2) {
    const value = parts[i + 1]?.trim();
    if (!value) continue;
    if (parts[i]!.startsWith('یادداشت')) note = value.slice(0, 900);
    else body = value.slice(0, 3000);
  }
  if (body === undefined) {
    const teach = /^\s*(?:این\s*(?:رو|و)\s*)?یاد بگیر\s*[:：]?\s*(.+)$/su.exec(command);
    if (teach) {
      body = teach[1]!.trim();
      command = 'یاد بگیر';
    }
  }
  return { command, body, note };
}

/** Words that describe a problem, a time or a polite request, and never name a target. */
const COMMON = new Set(
  `الان الانه امروز امشب دیشب دیروز فردا فعلا از این اون ان روی رو در با به برای واسه که را هم همه تمام
   کل بعضی چند تا فقط صرفا تنها مشکل مشکلی مشکلات اختلال اختلالی قطعی قطع قطعه قطعن شده شدن شد است داره دارند
   دارن دارد هست هستن نیست وصل وصله نمیشه نمیشن نمی شه شن میشه اتصال اتصالی کار نمیکنه نمیکنن کنه کنن میکنه میکنن سرویس
   سرویسا سرویسها سرور سرورا سرورها محصول محصولات پلن پلنها پنل درگاه لوکیشنها لوکیشنای موقعیت اپراتور شبکه اینترنت
   مشتری مشتریا مشتریها ها های هاش ای بود بوده ثبت کن کنید جدید دیگه دیگر باز دوباره خب لطفا بررسی میکنیم می کنیم
   داریم زمان رفع نداریم و یه یک یکی ساعت دقیقه پیش قبل قبلی همون همان همین حل درست اوکی سالم سالمه نداره ندارن بگو بگید
   توی تو ایراد خراب خرابه کند کنده کندی خیلی هنوز مدت شروع اعلام جز بجز غیر ماهه ماه شماره شناسه ویرایش محدود برگشت
   عود کرد بعضیا چنتا تعدادی چه چیه کسی کسایی افراد کاربرا کاربر دچار دارای نفر سه دو چهار شش دوازده
   سالمن سالمند تموم پایان یافت میخوره پایین پایینه moshkel ghat down service server`.split(/\s+/u),
);
/** The words of a clause that could name something the store configured. */
export function nameWords(q: string): string {
  return q
    .replace(/#\S+|[:؟?]/gu, ' ')
    .split(/\s+/u)
    .filter((word) => word && !COMMON.has(word) && !/^\d{1,2}$/u.test(word))
    .join(' ');
}

function instructionOf(clause: Clause): OpsRequest['instruction'] {
  const kind = instructionKind(clause.q)!;
  const raw = clause.raw.replace(/[\u200c]/gu, '\u200c').trim();
  if (kind === 'SAY') {
    const said =
      /(?:^|\s)(?:بگو|بگید|بگین|اعلام کن|بنویس)\s+(?:به\s*(?:مشتری\S*|همه|اونا|اون‌ها)\s+)?(.+)$/su.exec(
        raw,
      )?.[1] ?? raw.replace(/(?:^|\s)(?:بگو|بگید|بگین|اعلام کن|بنویس)(?=\s|$)/gu, ' ');
    const clean = said
      .replace(/^(?:به\s+)?مشتری\S*\s+(?:که\s+)?/u, '')
      .replace(/^(?:فعلا|فعلاً)\s+به\s+مشتری\S*\s+/u, '');
    const sentence = toCustomerSentence(withoutLifetime(clean));
    return { kind, ...sentence, terms: [] };
  }
  if (kind === 'ASK_FIRST') {
    const asked =
      /بپرس(?:ید|ین)?\s+(?:که\s+|ازش\s+|ازشون\s+)*(.+)$/su.exec(raw)?.[1] ??
      raw.replace(/(?:اول|قبلش)?\s*(?:ازش|ازشون)?\s*بپرس/gu, ' ');
    const question = toCustomerQuestion(asked);
    return { kind, ...question, terms: [] };
  }
  const apps = scopeWords(clause.raw).apps;
  const terms = apps.flatMap((app) => APP_ALIASES[app] ?? [app]).map(fold);
  return {
    kind,
    text: raw.replace(/^(?:فعلا|فعلاً|دیگه|دیگر)\s+/u, '').slice(0, 400),
    polished: kind === 'STYLE' || apps.length > 0,
    terms: [...new Set(terms)],
  };
}

/** «تا ساعت ۸» says how long the rule lasts. Telling customers would be a promise. */
function withoutLifetime(raw: string): string {
  return raw
    .replace(/(?:^|\s)(?:فعلاً|فعلا|موقتاً|موقتا)(?=\s|$)/gu, (word, at: number) =>
      at === 0 ? '' : word,
    )
    .replace(
      /\s+تا\s+(?:ساعت\s+[\d۰-۹:]+(?:\s+(?:صبح|ظهر|عصر|شب))?|(?:امشب|شب|فردا|پس‌?فردا)(?:\s+(?:صبح|شب))?|(?:پایان|آخر)\s+(?:هفته|شب|اختلال)|[\d۰-۹]+\s+(?:ساعت|روز|دقیقه|هفته)(?:\s+(?:دیگه|دیگر))?|(?:وقتی|زمانی)?\s*(?:که\s+)?(?:حل|رفع|درست)\s+\S+|اطلاع ثانوی)\s*$/u,
      '',
    );
}
/** Who a «بگو» is for: the words before it, or the «به …» that directly follows it. */
function audienceOf(raw: string): string {
  const [, before = '', after = ''] =
    /^(.*?)(?:^|\s)(?:بگو|بگید|بگین|اعلام کن|بنویس)(?:\s+(.*))?$/su.exec(raw) ?? [];
  // «بگو به مشتری‌ها X»: everything after «مشتری‌ها» is the message, not who it is for.
  const everyone =
    /^(?:به|برای)\s+(?:همه|مشتری[\s\u200c]?(?:ها|هام|هامون|ا)?|اونا|اون[\s\u200c]?ها)\s/u.test(
      after,
    );
  const named = /^(?:به|برای)\s+مشتری[\s\u200c]?(?:های|ای)\s+(?:\S+\s+){1,3}/u.exec(after)?.[0];
  return [
    before,
    named ?? (everyone ? '' : (/^(?:به|برای)\s+(?:\S+\s+){1,4}/u.exec(after)?.[0] ?? '')),
  ].join(' ');
}
/** Whom a rule is for: «به مشتری‌های X بگو …», «برای X دیگه … پیشنهاد نده». */
function ruleFor(q: string, raw: string): string {
  if (instructionKind(q) === 'SAY') return fold(audienceOf(raw)).replace(AUDIENCE, ' ');
  const who =
    /(?:^| )(?:برای|واسه) (.+?)(?= (?:دیگه|دیگر|اول|قبلش|همیشه|فعلا|اصلا|پیشنهاد|معرفی|توصیه|بیشتر|لحن|رسمی|کوتاه|بپرس|نگو)(?: |$)|$)/u.exec(
      fold(raw),
    )?.[1] ?? '';
  return who.replace(AUDIENCE, ' ');
}
const AUDIENCE =
  /(?<=^| )(?:به|مشتری\S*|اونا\S*|اون ها|اونهایی|کسایی|کسانی|هرکی|هر کی|منتظر\S*|دارن|دارند|گرفتن|پرسید\S*|میپرس\S*|نصب|تمدید|پرداخت|خرید|اتصال|ساب|لینک|اشتراک|برنامه|اپ|مشکل)(?= |$)/gu;
const onlyHealthy = (r: OpsRequest) => !hasScope(r.include) && !r.names && hasScope(r.exclude);

function instructionTopics(q: string): string[] {
  const out: string[] = [];
  if (/ساب(?:سکریپشن)?(?= |$)|لینک|اشتراک/u.test(q)) out.push('SUBSCRIPTION_UPDATE');
  if (/نصب|اپ |برنامه|راه ?اندازی/u.test(q) && !/بپرس/u.test(q)) out.push('APP_SETUP');
  if (/وصل|اتصال|قطع|کندی|سرعت/u.test(q)) out.push('CONNECTION_TROUBLESHOOTING');
  if (/پرداخت|واریز|درگاه/u.test(q)) out.push('PAYMENT_HOWTO');
  return out;
}

export function interpretByRules(text: string, now: Date, zone: string): OpsInterpretation {
  const { command, body, note } = labelled(text);
  const whole = fold(command);
  if (needsContext(text)) return { requests: [], overflow: [], unused: [text], source: 'RULES' };
  const clauses = clausesOf(command);
  const requests: OpsRequest[] = [];
  const unused: string[] = [];
  const patch = (next: OpsRequest) => {
    requests[requests.length - 1] = next;
  };
  const overall = lifetimeIn(whole, now, zone);
  for (const source of clauses) {
    let { raw, q } = source;
    for (let i = 0; i < 3 && LEAD.test(q); i += 1) {
      q = q.replace(LEAD, '');
      raw = raw.replace(/^\S+\s+/u, '');
    }
    const clause = { raw, q };
    if (FILLER.test(q) || !q) continue;
    const last = requests.at(-1);
    const previousIncident =
      last && ['INCIDENT_REPORT', 'INCIDENT_NARROW', 'INCIDENT_RESOLVE'].includes(last.kind)
        ? last
        : undefined;
    const scope = scopeWords(raw);
    // «ایرانسل سالمه» excludes. It is never a second outage and never silently dropped.
    if (healthy(q)) {
      const names = nameWords(q);
      if (
        last &&
        ['INCIDENT_REPORT', 'INCIDENT_NARROW'].includes(last.kind) &&
        (hasScope(scope) || names)
      ) {
        patch({
          ...last,
          spans: [...last.spans, source.raw],
          include: withoutScope(last.include, scope),
          exclude: mergeScope(last.exclude, scope),
          excludedNames: [last.excludedNames, stripScope(names)].filter(Boolean).join(' '),
        });
        continue;
      }
      if (hasScope(scope) && !last) {
        requests.push({ ...blank('INCIDENT_NARROW', source.raw), exclude: scope });
        continue;
      }
      unused.push(source.raw);
      continue;
    }
    let kind = kindOf(q);
    if (kind === null && last?.kind === 'NOTIFY_WAITING' && (ONLY.test(q) || EXCEPT.test(q))) {
      // «به منتظرها خبر بده، فقط ایرانسل» qualifies the recipients, not an open incident.
      patch({ ...last, spans: [...last.spans, source.raw] });
      continue;
    }
    if (kind === null && (UNSURE.test(q) || ORDER.test(q))) {
      unused.push(source.raw);
      continue;
    }
    if (kind === 'INCIDENT_REPORT' && ONLY.test(q) && SAME.test(q)) kind = 'INCIDENT_NARROW';
    if (kind === null && ONLY.test(q) && (hasScope(scope) || nameWords(q))) {
      if (previousIncident && previousIncident.kind !== 'INCIDENT_RESOLVE') {
        patch({
          ...previousIncident,
          spans: [...previousIncident.spans, source.raw],
          include: mergeScope(previousIncident.include, scope),
          names: [previousIncident.names, stripScope(nameWords(q))].filter(Boolean).join(' '),
        });
        continue;
      }
      kind = 'INCIDENT_NARROW';
    }
    if (kind === null) {
      const life = lifetimeIn(q, now, zone);
      if (life && last && last.kind === 'INSTRUCTION') {
        patch({ ...last, spans: [...last.spans, source.raw], lifetime: life });
        continue;
      }
      // Words beside the scope mean something else was asked. They are shown, never absorbed.
      if (((hasScope(scope) && !stripScope(nameWords(q))) || q.includes('#')) && last) {
        patch({
          ...last,
          spans: [...last.spans, source.raw],
          include: mergeScope(last.include, scope),
          ...(q.includes('#') ? { reference: referenceOf(q) } : {}),
        });
        continue;
      }
      if (
        /(?:^| )(?:داریم|دارن) (?:بررسی|پیگیری)|بررسی میکنیم|بررسی می کنیم|زمان رفع نداریم|معلوم نیست کی/u.test(
          q,
        ) &&
        previousIncident
      ) {
        // «داریم بررسی می‌کنیم» is a promise to customers. It is kept for staff, not published.
        patch({
          ...previousIncident,
          spans: [...previousIncident.spans, source.raw],
          note: [previousIncident.note, source.raw].filter(Boolean).join('، '),
        });
        continue;
      }
      unused.push(source.raw);
      continue;
    }
    const [inclusive, exclusive] = splitExcept(raw);
    // What customers are told is not who is told: «بگو از وای‌فای …» is for everyone.
    const include = scopeWords(
      kind === 'INSTRUCTION' && instructionKind(q) === 'SAY' ? audienceOf(inclusive) : inclusive,
    );
    const exclude = exclusive ? scopeWords(exclusive) : NO_SCOPE;
    const request: OpsRequest = {
      ...blank(kind, source.raw),
      include,
      exclude,
      names: stripScope(
        nameWords(kind === 'INSTRUCTION' ? ruleFor(q, inclusive) : fold(inclusive)),
      ),
      excludedNames: exclusive ? stripScope(nameWords(fold(exclusive))) : '',
      reference: referenceOf(q),
      day: /دیروز|دیشب/u.test(q) ? 'YESTERDAY' : /امروز|امشب/u.test(q) ? 'TODAY' : null,
    };
    if (kind === 'INSTRUCTION') {
      const instruction = instructionOf(clause)!;
      const fresh = lifetimeIn(q, now, zone) ?? overall;
      const linked = requests.some(
        (r) => r.kind === 'INCIDENT_REPORT' || r.kind === 'INCIDENT_STILL_ACTIVE',
      );
      // «فعلاً» is never permanent. Beside an outage it lasts as long as the outage; alone it
      // has no end yet, so the administrator is asked «تا کی؟».
      const lifetime: OpsLifetime =
        fresh ??
        (linked && instruction.kind === 'SAY'
          ? { kind: 'INCIDENT' }
          : /(?:^| )(?:دیگه|دیگر|همیشه|اگر|اگه|هر وقت|هروقت)(?= |$)/u.test(q) &&
              !/فعلا|الان|موقت/u.test(q)
            ? { kind: 'PERMANENT' }
            : { kind: 'UNCLEAR' });
      requests.push({
        ...request,
        instruction,
        lifetime,
        // The application a rule is about belongs to the rule, not to who it applies to.
        include:
          instruction.kind === 'AVOID' || instruction.kind === 'PREFER'
            ? { ...include, apps: [] }
            : include,
        ...(instruction.kind === 'ASK_FIRST' ? { text: instructionTopics(q).join(',') } : {}),
      });
      continue;
    }
    if (kind === 'INCIDENT_SNOOZE') {
      requests.push({ ...request, minutes: minutesIn(q) ?? 60 });
      continue;
    }
    if (kind === 'NOTIFY_WAITING') {
      requests.push(request);
      continue;
    }
    if (kind === 'INCIDENT_REPORT' && (SAME.test(q) || q.includes('#')) && RECURS.test(q)) {
      requests.push(request);
      continue;
    }
    // «ایرانسل سالمه، مولتی قطعه»: what was healthy first is an exception to what follows.
    if (kind === 'INCIDENT_REPORT' && last?.kind === 'INCIDENT_NARROW' && onlyHealthy(last)) {
      requests.pop();
      if (last.exclude.countries.length && last.exclude.networks.length) {
        // «آلمان با وای‌فای خوبه ولی با دیتا قطعه» names one place as both well and broken.
        unused.push(...last.spans, source.raw);
        continue;
      }
      requests.push({
        ...request,
        spans: [...last.spans, ...request.spans],
        exclude: mergeScope(request.exclude, last.exclude),
      });
      continue;
    }
    requests.push(request);
  }
  if (body !== undefined || note !== undefined) {
    const at = requests.findLastIndex((r) =>
      [
        'INCIDENT_REPORT',
        'INCIDENT_NARROW',
        'NOTIFY_WAITING',
        'KNOWLEDGE_TEACH',
        'KNOWLEDGE_REPLACE',
      ].includes(r.kind),
    );
    if (at >= 0) {
      requests[at] = {
        ...requests[at]!,
        ...(body === undefined ? {} : { text: body }),
        ...(note === undefined ? {} : { note }),
      };
    } else if (body !== undefined) unused.push('متن: ' + body);
  }
  return {
    requests: requests.slice(0, SUPPORT_ADMIN_MAX_REQUESTS),
    overflow: requests.slice(SUPPORT_ADMIN_MAX_REQUESTS).flatMap((r) => r.spans),
    unused,
    source: 'RULES',
  };
}

function blank(kind: OpsRequestKind, span: string): OpsRequest {
  return {
    kind,
    spans: [span],
    names: '',
    include: NO_SCOPE,
    exclude: NO_SCOPE,
    excludedNames: '',
    lifetime: { kind: 'INCIDENT' },
  };
}
function splitExcept(raw: string): [string, string | null] {
  const m = EXCEPT.exec(raw);
  if (!m) return [raw, null];
  const before = raw.slice(0, m.index);
  const after = raw.slice(m.index + m[0].length);
  // «به جز ایرانسل همه مشکل دارن»: the exception is the named part only.
  const words = after.trim().split(/\s+/u);
  let take = words.length;
  for (let i = 1; i <= words.length; i += 1) {
    if (
      /^(?:همه|بقیه|تمام|مشکل|قطع|اختلال|بگو|بگید|بگین|اعلام|بنویس|دیگه|دیگر|پیشنهاد|معرفی|توصیه)/u.test(
        words[i - 1]!,
      )
    ) {
      take = i - 1;
      break;
    }
  }
  return [before + ' ' + words.slice(take).join(' '), words.slice(0, take).join(' ')];
}
function referenceOf(q: string): NonNullable<OpsRequest['reference']> {
  return {
    same: SAME.test(q),
    code: /#(\S+)/u.exec(q)?.[1]?.toLowerCase() ?? null,
    hoursAgo: hoursAgoIn(q),
  };
}
/** Dictionary words are scope, not names. What remains may name a product or a group. */
function stripScope(names: string): string {
  let out = ' ' + names + ' ';
  const known = [
    'همراه اول',
    'همراهاول',
    'همراه',
    'ایرانسل',
    'ایران سل',
    'رایتل',
    'وای فای',
    'وایفای',
    'اندروید',
    'ایفون',
    'ویندوز',
    'مک',
    'لینوکس',
    'mci',
    'irancell',
    'rightel',
    'wifi',
    'ios',
    'android',
    'windows',
    ...Object.values(APP_ALIASES).flat().map(fold),
  ];
  for (const word of known) out = out.split(' ' + word + ' ').join(' ');
  return out.replace(/\s+/gu, ' ').trim();
}
