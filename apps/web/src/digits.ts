import { isResellerPath } from './reseller/route';
import { t } from './i18n/web.fa';

/**
 * Digit shapes, at the display boundary only (owner decision, 2026-12-31, Web Admin R11 —
 * it reverses the earlier "Latin digits everywhere").
 *
 * Counts, amounts, dates, times, decimals and percentages are DRAWN with Persian digits. Ids,
 * public codes, technical names, URLs, versions, typed values, exports and every payload stay
 * as they are. So nothing here is applied to a rendered page as a whole: each formatter, or the
 * component that draws a quantity, asks for the shape itself.
 */
const ZERO = 0x06f0;

/** A quantity a formatter already wrote (`1,250.5%`, `1405/07/14 19:30`) in Persian shapes. */
export function persianDigits(text: string): string {
  // The reseller panel uses the same component kit, but has its own numeric convention.
  if (typeof window !== 'undefined' && isResellerPath(window.location.pathname)) return text;
  return digitShapes(text)
    .replace(/([\u06f0-\u06f9])\.(?=[\u06f0-\u06f9])/gu, '$1\u066b')
    .replace(/([\u06f0-\u06f9]),(?=[\u06f0-\u06f9])/gu, '$1\u066c')
    .replace(/%/gu, '\u066a');
}

/** Only the digit shapes, no separator touched: a typed date keeps the marks it was typed with. */
export function digitShapes(text: string): string {
  return text.replace(/[0-9]/gu, (digit) => String.fromCharCode(ZERO + Number(digit)));
}

/** A drawn figure back in Latin shapes, for text that leaves the page (a copy, an export). */
export function latinFigures(text: string): string {
  return text
    .replace(/[\u06f0-\u06f9]/gu, (digit) => String(digit.charCodeAt(0) - ZERO))
    .replace(/\u066c/gu, ',')
    .replace(/\u066b/gu, '.')
    .replace(/\u066a/gu, '%');
}

/**
 * A figure an operator typed to confirm a count: Persian or Latin digits, grouped or not, as the
 * page shows it or as the keyboard gives it. Compared with `String(count)`, never drawn.
 */
export function typedFigure(text: string): string | null {
  const digits = text
    .trim()
    .replace(/[\u06f0-\u06f9]/gu, (digit) => String(digit.charCodeAt(0) - ZERO))
    .replace(/[\u0660-\u0669]/gu, (digit) => String(digit.charCodeAt(0) - 0x0660));
  if (/^\d+$/u.test(digits)) return digits;
  // Exactly one kind of separator and three digits per group, including the last.
  if (!/^\d{1,3}([,\u066c])\d{3}(?:\1\d{3})*$/u.test(digits)) return null;
  return digits.replace(/[,\u066c]/gu, '');
}

/** Only the exact preview count can leave the form. Never coerce an invalid answer to zero. */
export function confirmedCount(text: string, expected: number | undefined): number | null {
  return expected !== undefined &&
    Number.isSafeInteger(expected) &&
    expected >= 0 &&
    typedFigure(text) === String(expected)
    ? expected
    : null;
}

const QUANTITY = /^[\s\u2066-\u2069\d\u06f0-\u06f9.,%\u066a-\u066c+\-−–:/×x·]+$/u;

/**
 * A string that MAY be a quantity: converted only when it is nothing but a figure. An address
 * (`10.0.0.1`), a version (`1.2.3`) or anything with a letter in it is returned as given.
 */
export function quantityText(text: string): string {
  if (!QUANTITY.test(text) || /\d+\.\d+\.\d+/u.test(text)) return text;
  return persianDigits(text);
}

const UNIT = t('web.title_units');
const MEASURED = new RegExp(
  String.raw`(^|[\s(\u060c\u061b\u061f\u00ab])((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?=\s*(?:${UNIT})(?![\p{L}\p{M}\p{N}_]))`,
  'gu',
);

/**
 * A NAME the shop typed (`کارت 25 واحدی`, `20,000 تومان اعتبار`), drawn: only a figure directly
 * followed by a unit changes, so a model name, a code or a host inside it does not. The stored
 * name is untouched — a form, a copy or an export reads the original.
 */
export function titleText(title: string): string {
  return title.replace(
    MEASURED,
    (_, before: string, figure: string) => `${before}${persianDigits(figure)}`,
  );
}
