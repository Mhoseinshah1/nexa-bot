/**
 * «بگو تنظیمات رو تغییر ندن» is an instruction to staff. The customer must read a polite
 * sentence addressed to them. Only verbs in this closed list are converted; any other ending
 * is reported as unpolished so the administrator edits it instead of a customer seeing it.
 */
const STEMS = [
  'کن',
  'ده',
  'د',
  'زن',
  'ذار',
  'گذار',
  'گیر',
  'فرست',
  'خر',
  'باش',
  'ر',
  'ش',
  'بند',
  'ساز',
  'مون',
  'مان',
  'خواه',
  'نویس',
  'آر',
  'ار',
  'بر',
  'خون',
  'خوان',
];
const PRONOUNS: readonly [RegExp, string][] = [
  [/(^|\s)(?:رو)(?=\s|$)/gu, '$1را'],
  [/(^|\s)(?:خودشون|خودشان)(?=\s|$)/gu, '$1خودتان'],
  [/(^|\s)(?:واسه|برا)(?=\s)/gu, '$1برای'],
  [/(^|\s)(?:دیگه)(?=\s|$)/gu, '$1دیگر'],
  [/(^|\s)(?:یه)(?=\s)/gu, '$1یک'],
  [/(^|\s)(?:الان)(?=\s|$)/gu, '$1اکنون'],
  [/(^|\s)(?:اپشون)(?=\s|$)/gu, '$1برنامه‌تان'],
];

const FORMAL: readonly [RegExp, string][] = [
  [/^(ن|ب)دن$/u, '$1دهید'],
  [/^(ن|ب)ذارن$/u, '$1گذارید'],
  [/^(ن|ب)رن$/u, '$1روید'],
  [/^(ن|ب)شن$/u, '$1شوید'],
  [/^(ن|ب)مونن$/u, '$1مانید'],
  [/^(ن|ب)خونن$/u, '$1خوانید'],
  [/^(ن|ب)گن$/u, '$1گویید'],
  [/^بدن$/u, 'بدهید'],
  [/^ندن$/u, 'ندهید'],
];

export function toCustomerSentence(raw: string): { text: string; polished: boolean } {
  let text = raw
    .trim()
    .replace(/^(?:که|اینکه|این که)\s+/u, '')
    .replace(/[.،؛\s]+$/u, '');
  let converted = /(?:ید|یید)(?=\s|[.،!؟]|$)/u.test(text);
  const words = text.split(/(\s+)/u);
  for (let i = 0; i < words.length; i += 1) {
    const bare = words[i]!.replace(/[.،؛!]+$/u, '');
    const tail = words[i]!.slice(bare.length);
    const special = FORMAL.find(([pattern]) => pattern.test(bare));
    if (special) {
      words[i] = bare.replace(special[0], special[1]) + tail;
      if (bare === 'بدن') words[i] = 'بدهید' + tail;
      if (bare === 'ندن') words[i] = 'ندهید' + tail;
      converted = true;
      continue;
    }
    const plural = /^(ن|ب|می|نمی)?(\p{L}+?)ن$/u.exec(bare);
    if (
      plural &&
      STEMS.includes(plural[2]!) &&
      (plural[1] || plural[2] === 'کن' || plural[2] === 'باش')
    ) {
      words[i] = (plural[1] ?? '') + plural[2]! + 'ید' + tail;
      converted = true;
    }
  }
  text = words.join('');
  for (const [pattern, next] of PRONOUNS) text = text.replace(pattern, next);
  text = text.replace(/\s+/gu, ' ').trim();
  if (!text) return { text: '', polished: false };
  const question = /[؟?]\s*$/u.test(raw);
  if (converted && !question && !/^لطفا/u.test(text)) text = 'لطفاً ' + text;
  return {
    text: text + (/[.!؟?]$/u.test(text) ? '' : question ? '؟' : '.'),
    polished: converted || question,
  };
}

/** «با چه برنامه‌ای کار می‌کنه» → «با چه برنامه‌ای کار می‌کنید؟» */
export function toCustomerQuestion(raw: string): { text: string; polished: boolean } {
  const text = raw
    .trim()
    .replace(/^(?:که|ازش|ازشون|ازشان)\s+/u, '')
    .replace(/[.،؛؟?\s]+$/u, '')
    .replace(/(^|\s)(?:رو)(?=\s|$)/gu, '$1را')
    .replace(/(^|\s)چیه$/u, '$1چیست');
  const next = text
    .replace(/می[\s\u200c]?کن(?:ه|د|ن|ند)$/u, 'می‌کنید')
    .replace(/دار(?:ه|د|ن|ند)$/u, 'دارید')
    .replace(/می[\s\u200c]?گیر(?:ه|د|ن|ند)$/u, 'می‌گیرید')
    .replace(/می[\s\u200c]?بین(?:ه|د|ن|ند)$/u, 'می‌بینید')
    .replace(/وصل می[\s\u200c]?ش(?:ه|ود|ن|وند)$/u, 'وصل می‌شوید')
    .replace(/هست(?:ه|ن|ند)?$/u, 'هستید');
  return {
    text: next ? next + '؟' : '',
    polished: next !== text || /(?:چیست|ید)$/u.test(next),
  };
}
