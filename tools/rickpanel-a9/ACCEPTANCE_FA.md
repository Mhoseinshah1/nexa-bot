# پذیرش فقط‌خواندنی RickPanel برای #619

سر بررسی‌شده `e7206ceb5dd639ad0b530ff6495a9255fab43617` و پایهٔ main برابر `7a518864f4d4e800b506c149b9dc584358422d63` است. CI همین سر ۳۲ job موفق و ۲ skip ثبت کرد. بازبینی مستقل همین commit بدون یافتهٔ باز کامل شد. آخرین انتشار رسمی `v1.8.5` است. [CI](https://github.com/Mhoseinshah1/nexa-bot/actions/runs/49546168591) · [بازبینی مستقل](https://github.com/Mhoseinshah1/nexa-bot/pull/619#pullrequestreview-6351557189) · [انتشار رسمی](https://github.com/Mhoseinshah1/nexa-bot/releases/tag/v1.8.5)

## تطبیق معیار A9

| معیار | شاهد و وضعیت |
|---|---|
| پاسخ واقعی تک‌حساب برای حساب تازه، با `online_at` حاضر و `null` صریح | پوشش داده شد. هر ۲۴ خواندن حساب FRESH همین شکل را داشتند. |
| پاسخ واقعی تک‌حساب برای حساب دارای ترافیک در پنجرهٔ ±۱۲۰ ثانیه و رد تفسیر تهران | پوشش داده شد. هر هشت نمونهٔ ACTIVE با UTC صحیح بود، ۱۱ تا ۵۵ ثانیه عقب‌تر از ساعت مشاهده. تفسیر تهران ۱۲٬۶۱۱ تا ۱۲٬۶۵۵ ثانیه اختلاف داشت. چهار نمونه افزایش ترافیک داشتند. |
| مسیر `RickpanelAdapter.readUsage` روی همان سر برای حساب تازه و حساب فعال، با خروجی `NEVER` و `AT` | در خواندن واقعی مالک اجرا نشده است. خروجی ضمیمه شکل wire را می‌سنجد. آزمون همراه با مسیر واقعی آداپتور روی fixture محلی UTC موفق و روی fixture تهران رد شد. |
| رفتار هنگام بیکاری و refresh اشتراک | هشت نمونهٔ IDLE مقدار ثابت و بدون افزایش ترافیک داشتند. زمان اشتراک FRESH تغییر کرد و `online_at` صریحاً null ماند. این شاهد برای آزمایش تاریخچهٔ اتصال همان نصب معتبر است. |
| قرارداد واقعی grouped/paginated | همچنان نامعلوم است. تشخیص A9 تک‌حساب به آن وابسته نیست. بند جداگانهٔ Issue #608 دربارهٔ قرارداد grouped باز می‌ماند و مسیر فعلی بر آن تکیه نمی‌کند. |

SHA-256 فایل ضمیمه `622d9a4be9be750008722d281e6563f67b0790a8452ae1e2a493fcb197af25e8` با #608 هم‌خوان است. فایل ۴۰ خواندن HTTP 200 به‌علاوهٔ یک ورود و صفر درخواست گروهی را نشان می‌دهد. وضعیت formal A9 در PR همچنان `NOT RUN` است. استفاده از روش زیر برای بستن گیت نیازمند پذیرش صریح مسیر معادل توسط مالک و نتیجهٔ واقعی روی دو حساب کنترل‌شده است. [شاهد مالک در #608](https://github.com/Mhoseinshah1/nexa-bot/issues/608#issuecomment-7734398046) · [تعریف رسمی A9](https://github.com/Mhoseinshah1/nexa-bot/blob/e7206ceb5dd639ad0b530ff6495a9255fab43617/tests/acceptance/real-panel-rickpanel.test.ts#L141)

## یک اجرای محدود توسط مالک

۱. از یک RickPanel ایزوله یا دو حساب آزمایشی موجود تحت اختیار مالک روی نصب دارای مجوز جداگانه استفاده کنید. حساب FRESH باید هرگز تونل نزده باشد و حساب ACTIVE در تمام سه نمونهٔ تقریباً یک دقیقه‌ای ترافیک واقعی آزمایشی داشته باشد. ثبت کنید این دو حساب آزمایشی‌اند و ساعت میزبان آزمایش با UTC همگام است. از حساب مشتری و اعتبارنامهٔ ارائه‌شده در چت استفاده نکنید. اگر حساب مناسب موجود نیست، اجرای مسیر فقط‌خواندنی به محیط تستی که مالک جداگانه آماده می‌کند وابسته است.

۲. فایل [read-only-a9.mjs](read-only-a9.mjs) را روی ماشین مجاز، بیرون از checkout یا در مسیری بدون اثر روی فایل‌های tracked قرار دهید. Node 22 و وابستگی‌های نصب‌شدهٔ checkout تمیز `e7206ceb5dd639ad0b530ff6495a9255fab43617` لازم‌اند. از ریشهٔ مخزن اجرا کنید. TLS معتبر و URL دقیق HTTPS را استفاده کنید. رمز در اجرای تعاملی با echo خاموش وارد می‌شود.

```bash
(
  set +x
  umask 077
  export NEXA_A9_OWNER_TEST=1
  read -r -p 'Authorized HTTPS test-panel URL: ' NEXA_A9_URL
  read -r -p 'Panel username: ' NEXA_A9_USERNAME
  read -r -p 'Existing never-connected test account: ' NEXA_A9_FRESH_USER
  read -r -p 'Existing active test account: ' NEXA_A9_ACTIVE_USER
  read -rs -p 'Panel password: ' NEXA_A9_PASSWORD
  printf '\n'
  export NEXA_A9_URL NEXA_A9_USERNAME NEXA_A9_FRESH_USER NEXA_A9_ACTIVE_USER NEXA_A9_PASSWORD
  apps/api/node_modules/.bin/tsx /path/to/read-only-a9.mjs --owner-run > rickpanel-a9-read-only.json
)
```

۳. تنها JSON پاک‌سازی‌شده و تأیید مالک مبنی بر آزمایشی‌بودن حساب‌ها، بازهٔ زمانی و پذیرش این مسیر برای معادل A9 را در اختیار تیم قرار دهید. خروجی موفق شامل `READ_ONLY_CHECKS_PASSED`، `NEVER`، `AT`، offset در حد ±۱۲۰ ثانیه و افزایش ترافیک است. اجرا حداکثر چهار ورود برای گرفتن token و چهار GET تک‌حساب دارد. redirect دنبال نمی‌شود. سقف پاسخ و timeout دارد. GET گروهی، PUT، DELETE و POST حساب پیش از شبکه رد می‌شوند. اگر ترافیک در پنجره ثبت نشد، دلیل را بررسی کنید و فقط همان روش را روی حساب آزمایشی تکرار کنید. اجرای کامل acceptance suite برای یک نصب حامل مشتری مجاز نیست.

هیچ پنل یک‌بارمصرف یا اتصال مجاز RickPanel در محیط اجرا پیدا نشد. خروجی [خودآزمایی محلی](self-test.jsonl) گواه عملکرد ابزار و رد fixture تهران است. آزمون روی پنل مالک باقی مانده است.
