/** The text a customer typed, folded so a spelling or joiner variant matches the same term. */
export function foldCustomerText(text: string, preserveLineBreaks = false): string {
  return (
    text
      // NFKD then no combining marks: Persian diacritics and a Latin accent («réfund») alike.
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .normalize('NFC')
      .toLowerCase()
      .replace(/[\u064A\u0649]/gu, '\u06CC')
      .replace(/\u0643/gu, '\u06A9')
      .replace(/\u0629/gu, '\u0647')
      .replace(/[\u0623\u0625\u0671]/gu, '\u0627')
      .replace(/\u0640/gu, '')
      // B2: a ZWNJ separates the parts of a compound («کیف‌پولم», «پس‌بدید»): it becomes a space,
      // so a term at the start of a part still starts a word. Other zero-width marks go.
      .replace(/\u200C/gu, ' ')
      .replace(/[\u200B\u200D-\u200F\u2060\uFEFF]/gu, '')
      .replace(/\s+/gu, (space) => (preserveLineBreaks && /[\r\n]/u.test(space) ? '\n' : ' '))
  );
}
