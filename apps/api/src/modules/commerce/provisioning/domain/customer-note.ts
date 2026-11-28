import { SERVICE_NOTE_MAX_LENGTH } from '@nexa/contracts';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const arabicLetter = String.raw`(?=\p{Script_Extensions=Arabic})\p{L}`;
// Match the joiner before looking around it so long runs of combining marks are scanned once.
const persianJoiner = String.raw`\u200c(?<=${arabicLetter}\p{M}*\u200c)(?=\p{M}*${arabicLetter})`;
const emojiJoiner =
  String.raw`\u200d(?<=\p{Extended_Pictographic}(?:(?!\p{Cf})[\p{Grapheme_Extend}\p{Emoji_Modifier}])*\u200d)` +
  String.raw`(?=\p{Extended_Pictographic})`;
const unsafeCharacters = new RegExp(
  String.raw`(${persianJoiner}|${emojiJoiner})|[\p{Cc}\p{Cf}\p{Cs}]`,
  'gu',
);

/** Flatten a note while retaining the joiners that shape Persian words and emoji. */
export function cleanCustomerNote(raw: string): string {
  return raw
    .replace(unsafeCharacters, (_matched, validJoiner: string | undefined) => validJoiner ?? ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** PostgreSQL bounds the stored note in code points. Keep complete graphemes at the limit. */
export function normaliseCustomerNote(raw: string): string {
  const cleaned = cleanCustomerNote(raw);
  if ([...cleaned].length <= SERVICE_NOTE_MAX_LENGTH) return cleaned;
  let remaining = SERVICE_NOTE_MAX_LENGTH;
  let end = 0;
  for (const { segment, index } of graphemes.segment(cleaned)) {
    remaining -= [...segment].length;
    if (remaining < 0) break;
    end = index + segment.length;
  }
  return cleanCustomerNote(cleaned.slice(0, end));
}

/** A compact label preview, bounded without splitting a joined Persian or emoji character. */
export function customerNotePreview(raw: string): string {
  const cleaned = cleanCustomerNote(raw);
  let count = 0;
  for (const { index } of graphemes.segment(cleaned)) {
    if (count === 24) return `${cleanCustomerNote(cleaned.slice(0, index))}…`;
    count += 1;
  }
  return cleaned;
}
