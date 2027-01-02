import { type KNOWLEDGE_PLATFORMS } from '@nexa/contracts';
import { answerScope } from '../../../commerce/support-context/domain/answer-scope.js';
import { normalizePersian } from '../../../commerce/support-context/domain/persian-text.js';
import { knowledgePlatformInText } from '../../../commerce/support-context/domain/knowledge-relevance.js';
import type { OpsScopeWords } from './interpretation.js';
import { NUMBER_WORD, numberOf } from './persian-time.js';

/** Folded for matching only. A half-space is a space here, so «سه‌ماهه» and «سه ماهه» agree. */
export function fold(text: string): string {
  return normalizePersian(text.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/gu, ' '))
    .replace(/[^\p{L}\p{N}#:؟?]+/gu, ' ')
    .trim();
}
export const compact = (text: string) => fold(text).replace(/\s+/gu, '');

/** Everyday short forms, closed on purpose. «اول» alone never means the operator. */
const NETWORK_WORDS: readonly [RegExp, string][] = [
  [/(?:^| )(?:همراه ?اول|همراهاول|mci|hamrah ?aval)(?= |$)/u, 'MCI'],
  [/(?:^| )(?:همراه)(?! اول)(?= |$)/u, 'MCI'],
  [/(?:^| )(?:ایران ?سل|irancell|mtn)(?= |$)/u, 'IRANCELL'],
  [/(?:^| )(?:رایتل|رایت ل|rightel)(?= |$)/u, 'RIGHTEL'],
  [/(?:^| )(?:وای ?فای|wifi|wi fi|مخابرات|شاتل|adsl|اینترنت خانگی)(?= |$)/u, 'WIFI'],
];
export const NETWORK_LABELS: Readonly<Record<string, string>> = {
  MCI: 'همراه اول',
  IRANCELL: 'ایرانسل',
  RIGHTEL: 'رایتل',
  WIFI: 'وای‌فای',
};
export const ALL_NETWORKS = Object.keys(NETWORK_LABELS);
export const PLATFORM_LABELS: Readonly<Record<string, string>> = {
  WINDOWS: 'ویندوز',
  MACOS: 'مک',
  LINUX: 'لینوکس',
  ANDROID: 'اندروید',
  IOS: 'آیفون و آیپد',
};
export const APP_LABELS: Readonly<Record<string, string>> = {
  hiddify: 'هیدیفای',
  v2rayng: 'v2rayNG',
  v2rayn: 'v2rayN',
  streisand: 'Streisand',
  v2box: 'V2Box',
  shadowrocket: 'Shadowrocket',
  nekobox: 'NekoBox',
  singbox: 'sing-box',
  clash: 'Clash',
  napsternetv: 'NapsternetV',
};
/** Every spelling a hard rule about an application must catch in an answer or an article. */
export const APP_ALIASES: Readonly<Record<string, readonly string[]>> = {
  hiddify: ['هیدیفای', 'هیدی فای', 'هایدیفای', 'hiddify', 'hidify'],
  v2rayng: ['v2rayng', 'v2ray ng', 'وی تو ری ان جی'],
  v2rayn: ['v2rayn', 'v2ray n'],
  streisand: ['streisand', 'استرایسند', 'استریسند'],
  v2box: ['v2box', 'v2 box', 'وی تو باکس'],
  shadowrocket: ['shadowrocket', 'شدو راکت', 'شادوراکت', 'شدوراکت'],
  nekobox: ['nekobox', 'نکوباکس', 'نکو باکس'],
  singbox: ['sing box', 'singbox', 'سینگ باکس'],
  clash: ['clash', 'کلش'],
  napsternetv: ['napsternetv', 'نپسترنت'],
};

const PLATFORM_WORDS: readonly [RegExp, (typeof KNOWLEDGE_PLATFORMS)[number]][] = [
  [/ویندوز|windows/u, 'WINDOWS'],
  [/(?:^| )مک(?: ?بوک)?(?= |$)|macos/u, 'MACOS'],
  [/لینوکس|linux/u, 'LINUX'],
  [/اندروید|android/u, 'ANDROID'],
  [/ایفون|ایپد|اپل|ای ?او ?اس|(?:^| )ios|iphone/u, 'IOS'],
];

/** «آلمانیا»، «همراهی‌ها»: the people of a place or an operator, for finding its name only. */
const stems = (text: string) =>
  text.replace(/(\p{L}{4,}?)(?:\u200c?ی?\u200c?ها|یا)(?=\s|$)/gu, '$1');

export function scopeWords(typed: string): OpsScopeWords {
  const text = `${typed} ${stems(typed)}`;
  const q = fold(text);
  const known = answerScope(text);
  // A city immediately naming a panel is part of its catalogue name. Keep any geography
  // stated separately (for example «پنل لندن برای آلمان»), and preserve the original span.
  const places = q.replace(/(?:^| )(?:پنل|panel) [\p{L}\p{N}]+/gu, ' ');
  const platforms = PLATFORM_WORDS.filter(([p]) => p.test(q)).map(([, code]) => code as string);
  const single = knowledgePlatformInText(text);
  if (single && !platforms.includes(single)) platforms.push(single);
  const apps = new Set(known.apps);
  for (const [code, names] of Object.entries(APP_ALIASES))
    if (names.some((name) => (' ' + q + ' ').includes(' ' + fold(name) + ' '))) apps.add(code);
  const months = [...q.matchAll(new RegExp(`(?:^| )(${NUMBER_WORD}) ?ماهه?(?= |$)`, 'gu'))].map(
    (m) => numberOf(m[1]!),
  );
  return {
    countries: places === q ? known.countries : answerScope(places).countries,
    networks: NETWORK_WORDS.filter(([p]) => p.test(q)).map(([, code]) => code),
    apps: [...apps],
    platforms,
    months: [...new Set(months)],
  };
}
export const hasScope = (s: OpsScopeWords) =>
  s.countries.length + s.networks.length + s.apps.length + s.platforms.length + s.months.length > 0;
export function mergeScope(a: OpsScopeWords, b: OpsScopeWords): OpsScopeWords {
  const join = <T>(x: readonly T[], y: readonly T[]) => [...new Set([...x, ...y])];
  return {
    countries: join(a.countries, b.countries),
    networks: join(a.networks, b.networks),
    apps: join(a.apps, b.apps),
    platforms: join(a.platforms, b.platforms),
    months: join(a.months, b.months),
  };
}
export function withoutScope(a: OpsScopeWords, b: OpsScopeWords): OpsScopeWords {
  const minus = <T>(x: readonly T[], y: readonly T[]) => x.filter((v) => !y.includes(v));
  return {
    countries: minus(a.countries, b.countries),
    networks: minus(a.networks, b.networks),
    apps: minus(a.apps, b.apps),
    platforms: minus(a.platforms, b.platforms),
    months: minus(a.months, b.months),
  };
}
export function scopeLabels(s: OpsScopeWords): string[] {
  return [
    ...s.countries,
    ...s.networks.map((n) => NETWORK_LABELS[n] ?? n),
    ...s.apps.map((a) => APP_LABELS[a] ?? a),
    ...s.platforms.map((p) => PLATFORM_LABELS[p] ?? p),
    ...s.months.map((m) => `${String(m)} ماهه`),
  ];
}
