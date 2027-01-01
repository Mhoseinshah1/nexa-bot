import { normalizePersian } from './persian-text.js';

// Used for explicit names, never to assign a customer to a country by IP.
const regions = {
  DE: ['المان', 'germany', 'deutschland', 'alman', 'frankfurt', 'فرانکفورت'],
  NL: ['هلند', 'هالند', 'netherlands', 'holland', 'amsterdam', 'امستردام'],
  FR: ['فرانسه', 'france', 'paris', 'پاریس'],
  FI: ['فنلاند', 'finland', 'helsinki', 'هلسینکی'],
  SE: ['سوئد', 'سوید', 'sweden', 'stockholm'],
  US: ['امریکا', 'usa', 'united states'],
  CA: ['کانادا', 'canada'],
  TR: ['ترکیه', 'turkey', 'استانبول', 'istanbul'],
  GB: ['انگلستان', 'انگلیس', 'بریتانیا', 'london', 'لندن', 'england'],
  IR: ['ایران', 'iran'],
  AE: ['امارات', 'دبی', 'dubai', 'uae'],
  RU: ['روسیه', 'russia'],
  CH: ['سوئیس', 'سوییس', 'switzerland'],
  IT: ['ایتالیا', 'italy'],
  PL: ['لهستان', 'poland'],
  SG: ['سنگاپور', 'singapore'],
  JP: ['ژاپن', 'japan'],
  ES: ['اسپانیا', 'spain'],
};
const clients = {
  hiddify: ['هیدیفای', 'هیدی فای', 'hiddify'],
  v2rayng: ['v2rayng', 'v2ray ng', 'وی تو ری ان جی'],
  v2rayn: ['v2rayn', 'v2ray n'],
  streisand: ['streisand', 'استرایسند'],
  v2box: ['v2box', 'v2 box'],
  shadowrocket: ['shadowrocket', 'شدو راکت', 'شادوراکت'],
  nekobox: ['nekobox', 'نکوباکس'],
  singbox: ['sing box', 'singbox', 'سینگ باکس'],
  clash: ['clash', 'کلش'],
  napsternetv: ['napsternetv', 'نپسترنت'],
};
const networks = {
  MCI: ['همراه اول', 'همراهاول', 'mci'],
  IRANCELL: ['ایرانسل', 'irancell'],
  RIGHTEL: ['رایتل', 'rightel'],
  WIFI: ['وای فای', 'وایفای', 'wifi', 'wi fi'],
};
function dictionary(groups: Record<string, string[]>) {
  const aliases = new Map(
    Object.entries(groups).flatMap(([code, labels]) =>
      labels.map((label) => [normalizePersian(label), code] as const),
    ),
  );
  const lengths = new Map<string, number>();
  for (const label of aliases.keys()) {
    const words = label.split(' ');
    const first = words[0]!;
    lengths.set(first, Math.max(words.length, lengths.get(first) ?? 0));
  }
  return { aliases, lengths };
}
const dictionaries = [dictionary(regions), dictionary(clients), dictionary(networks)];
export function answerScope(text: string) {
  const groups = dictionaries.map(() => new Set<string>());
  // A half-space may separate two spoken parts of a client name. Keep the existing
  // joined spelling too. Only try longer phrases when the first token can match.
  for (const input of text.includes('\u200c') ? [text, text.replace(/\u200c/gu, ' ')] : [text]) {
    const words = normalizePersian(input)
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
      .split(' ');
    for (let i = 0; i < words.length; i++) {
      for (let k = 0; k < dictionaries.length; k++) {
        const { aliases, lengths } = dictionaries[k]!;
        const count = lengths.get(words[i]!);
        if (!count) continue;
        let phrase = '';
        for (let j = i; j < words.length && j < i + count; ++j) {
          phrase += (j === i ? '' : ' ') + words[j]!;
          const key = aliases.get(phrase);
          if (key) groups[k]!.add(key);
        }
      }
    }
  }
  return { countries: [...groups[0]!], apps: [...groups[1]!], networks: [...groups[2]!] };
}
export function compatibleScope(
  request: ReturnType<typeof answerScope>,
  article: ReturnType<typeof answerScope>,
) {
  return (['countries', 'apps', 'networks'] as const).every(
    (k) =>
      !request[k].length ||
      !article[k].length ||
      request[k].some((label) => article[k].includes(label)),
  );
}
