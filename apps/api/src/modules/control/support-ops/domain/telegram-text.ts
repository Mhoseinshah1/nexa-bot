/** A preview longer than one Telegram message is read in Web Admin; nothing is cut silently. */
const ASSISTANT_TEXT_MAX = 3_500;
export function assistantText(result: {
  readonly text: string;
  readonly unused?: readonly string[] | undefined;
}) {
  const unused =
    result.unused?.length && !result.text.includes('استفاده نشد')
      ? '\n\nاستفاده نشد:\n' + result.unused.map((u) => `• ${u}`).join('\n')
      : '';
  const text = result.text + unused;
  return text.length <= ASSISTANT_TEXT_MAX
    ? text
    : text.slice(0, ASSISTANT_TEXT_MAX) +
        '\n…\nمتن کامل طولانی است. پیش از تأیید، آن را در صفحهٔ «دستیار پشتیبانی» پنل وب بخوانید.';
}
