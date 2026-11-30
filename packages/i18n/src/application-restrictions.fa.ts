const names = new Map<string, string>([
  ['ads', 'تبلیغات'],
  ['advertisements', 'تبلیغات'],
  ['adult', 'محتوای بزرگسالان'],
  ['apple', 'اپل'],
  ['bing', 'بینگ'],
  ['discord', 'دیسکورد'],
  ['facebook', 'فیسبوک'],
  ['gaming', 'بازی‌ها'],
  ['google', 'گوگل'],
  ['instagram', 'اینستاگرام'],
  ['malware', 'بدافزار و فیشینگ'],
  ['malware-and-phishing', 'بدافزار و فیشینگ'],
  ['malware-phishing', 'بدافزار و فیشینگ'],
  ['messengers', 'پیام‌رسان‌ها'],
  ['netflix', 'نتفلیکس'],
  ['reddit', 'ردیت'],
  ['social', 'شبکه‌های اجتماعی'],
  ['social-media', 'شبکه‌های اجتماعی'],
  ['spotify', 'اسپاتیفای'],
  ['streaming', 'پخش آنلاین'],
  ['telegram', 'تلگرام'],
  ['tiktok', 'تیک‌تاک'],
  ['torrent', 'تورنت'],
  ['twitter', 'توییتر'],
  ['whatsapp', 'واتس‌اپ'],
  ['youtube', 'یوتیوب'],
]);

export function restrictionCategoryFa(key: string, providerName: string): string {
  return (
    names.get(key.toLowerCase().replaceAll('_', '-')) ??
    names.get(providerName.trim().toLowerCase()) ??
    providerName
  );
}

const number = new Intl.NumberFormat('fa-IR');

/** Round up so a category with seconds remaining is never labelled as unlocked. */
export function restrictionCooldownFa(seconds: number): string {
  const minutes = Math.max(0, Math.ceil(seconds / 60));
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours === 0) return `${number.format(remainder)} دقیقه`;
  const wholeHours = `${number.format(hours)} ساعت`;
  return remainder === 0 ? wholeHours : `${wholeHours} و ${number.format(remainder)} دقیقه`;
}

export const restrictionCopyFa = {
  allowed: 'آزاد',
  blocked: 'مسدود',
  inherited: 'محدودیت اعمال‌شده توسط مدیریت',
  cooldownHeading: '⏳ زمان باقی‌مانده تا امکان تغییر مجدد:',
  back: 'بازگشت به مشخصات سرویس',
  backPending: 'برای بازگشت، ابتدا تغییرات را ثبت یا لغو کنید.',
  cooldown: 'محدودیت موقت',
  save: 'ثبت تغییرات',
  cancel: 'لغو تغییرات',
  discardLocked: 'لغو انتخاب‌های قفل‌شده',
  legend: '🟢 آزاد | 🔴 مسدود | 🔒 غیرقابل تغییر',
  instructions: 'دسته‌های موردنظر خود را انتخاب کرده و در پایان تغییرات را ثبت کنید.',
  refreshSubscription: 'پس از ثبت تغییرات، اشتراک خود را در برنامه اتصال به‌روزرسانی کنید.',
  changed: '✅ تغییرات با موفقیت ثبت شد.',
  updated: 'تنظیمات دسترسی برنامه‌های سرویس شما به‌روزرسانی شد.',
  successReminder: '⚠️ برای اعمال تغییرات، لطفاً اشتراک خود را در برنامه اتصال به‌روزرسانی کنید.',
  unchanged: 'وضعیت دسته‌های انتخاب‌شده از قبل مطابق درخواست است.',
  locked: 'تغییرات ثبت نشد. وضعیت دسته‌های قفل‌شده را بررسی کنید.',
  unconfirmed: 'نتیجهٔ تغییر تأیید نشد. وضعیت را دوباره بخوانید.',
  busy: 'ظرفیت پردازش پر است. کمی بعد دوباره تلاش کنید.',
  refused: 'ریک‌پنل این تغییر را نپذیرفت.',
} as const;
