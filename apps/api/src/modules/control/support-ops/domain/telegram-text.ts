/** What one private Telegram message can show. A longer preview offers no confirmation there. */
export const ASSISTANT_TEXT_MAX = 3_500;
export const ASSISTANT_TOO_LONG =
  'این پیش‌نمایش برای یک پیام تلگرام طولانی است و اینجا کامل دیده نمی‌شود، برای همین از تلگرام تأیید نمی‌شود و چیزی ثبت نشده است. همین درخواست را در صفحهٔ «دستیار پشتیبانی» پنل وب بنویسید و آنجا بعد از خواندن کامل تأیید کنید.';
const withUnused = (result: {
  readonly text: string;
  readonly unused?: readonly string[] | undefined;
}) =>
  result.text +
  (result.unused?.length && !result.text.includes('استفاده نشد')
    ? '\n\nاستفاده نشد:\n' + result.unused.map((u) => `• ${u}`).join('\n')
    : '');
export function assistantText(result: Parameters<typeof withUnused>[0]): string {
  const text = withUnused(result);
  return text.length <= ASSISTANT_TEXT_MAX
    ? text
    : text.slice(0, ASSISTANT_TEXT_MAX) + '\n…\n(ادامهٔ متن در پنل وب دیده می‌شود.)';
}
