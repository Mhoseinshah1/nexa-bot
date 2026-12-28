# ممیزی آمار و گزارش‌های NEXA

مبنای مقایسه کامیت انتشار `v1.14.2` روی `main` است. این گزارش وضعیت بررسی کد و آزمون را ثبت می‌کند. به پایگاه Production اتصال برقرار نشده است.

## فهرست مسیرهای گزارش

| حوزه | مسیر رابط، API و منبع داده | وضعیت اولیه |
| --- | --- | --- |
| فروش، تعداد، نمودارها و سهم روش پرداخت داشبورد | `pages/dashboard.tsx` ← `dashboard.controller.ts` ← `ReportingService.dashboard` ← `salesTotals`، `trend`، `salesTrendByPurpose` و `paymentGroups` | در حال بازتولید |
| خلاصه، روند، محصولات، ریز فروش و CSV/XLSX | `pages/business.tsx` ← `reports.controller.ts` ← `ReportingService` و `report-export-writer` ← `drizzle-reporting.repository.ts` | در حال بررسی |
| سود، هزینه و خرید مشتریان | تب‌های گزارش و `customer-purchases.tsx` ← `reports.controller.ts` ← `profit-statement.ts` و `customer-purchases.service.ts` ← `drizzle-profit.reader.ts`، `drizzle-expense.repository.ts` و `drizzle-customer-purchases.reader.ts` | شناسایی |
| صورت مالی، بازگشت وجه، دیرکرد، کارمزد و گردش کیف پول | صورت مالی و گزارش پرداخت و کیف پول ← `reports.controller.ts` ← `financial-statement.ts` ← `financialSales`، `financialRefunds`، `financialCash`، `financialLedger`، `paymentGroups` و `walletReasons` | شناسایی |
| فروش دیجیتال، پرداخت، تأمین و تقاضای بازگشت | آمار فروش دیجیتال، صفحات عملیاتی دیجیتال ← کنترلرهای `digital-admin-orders`، `digital-payments`، `digital-refunds` و `digital-inventory` | شناسایی |
| مشتری و خرید تاریخی | گزارش خلاصه، خریدهای مشتری، پروندهٔ ۳۶۰ و تاریخچهٔ Mirza ← گزارش‌ها، کنترلرهای مشتری و `legacy-history.controller.ts` | شناسایی |
| سرویس، انقضا، وضعیت و ترافیک | تب سرویس و عملیات داشبورد ← `newServices`، `serviceStates`، `purposeFigures`، `trafficSold` و `drizzle-operations-overview.repository.ts` | شناسایی |
| نمایندگان و سطح فروش | گزارش نمایندگان، پنل وب نماینده و داشبورد سطح ← `reseller-web-dashboard.service.ts`، `resellers`، `resellerSalesIn` و `resellerSalesOf` | شناسایی |
| کمپین، ارجاع، تخفیف و کارت هدیه | تب رشد و صفحات عملیاتی ← کنترلرهای `campaigns`، `growth`، `referrals` و `gift-cards` و گروه‌بندی‌های دفتر کیف پول | شناسایی |
| تیکت، رخداد، ارائه‌دهنده، پنل و تطبیق | صف پشتیبانی، گزارش زیرساخت و خطا و مدیریت درگاه ← کنترلرهای `tickets`، `reports`، `dashboard`، `payment-gateways` و `refunds` | شناسایی |
| Mini App | موجودی، گردش، پرداخت و عودت شخصی، سرویس و نمودار مصرف، معرفی، خرید دیجیتال و تیکت ← `surfaces/miniapp` و سرویس‌های دارای محدودهٔ مشتری | شناسایی |
| تلگرام | کیف پول، خرید و سرویس، ارجاع، وضعیت پرداخت و پیام‌های عملیاتی ← `surfaces/telegram/runtime` و سرویس‌های مشترک سفارش، پرداخت، مشتری و ارجاع | شناسایی |
| خروجی‌های خارج از تب گزارش | خروجی داده، تهیهٔ نسخهٔ پشتیبان، تاریخچهٔ ممیزی و ریزهای تطبیق مهاجرت ← `data-export.controller.ts`، کنترلرهای پشتیبان و مهاجرت | شناسایی |

## مشاهدات قطعی در مبنا

- مبلغ فروش داشبورد مجموع `orders.total_amount` سفارش تجاری `PAID` با مبدأ `STANDARD` در حوزهٔ VPN و بازهٔ نیمه‌باز `settled_at` است. شارژ کیف پول و آرشیو فروش Mirza وارد این جمع نمی‌شوند. فروش مالی با فروش داشبورد تعریف یکسانی ندارد. صورت مالی فروش بعداً عودت‌شده را در تاریخ تسویه نگه می‌دارد و عودت را در زمان تکمیل جدا نشان می‌دهد.
- مبلغ ۸۶۵٬۸۱۲٬۵۰۰ و رشد نمایش‌داده‌شدهٔ ۶۴۰۹٫۸٪ مخرجی تقریباً برابر ۱۳٬۳۰۰٬۰۰۰ تومان دارند. این نسبت از نظر حسابی ممکن است. مبلغ و زمان دقیق مبنا، منطقهٔ زمانی و پوشش تاریخچه در گزارش Production ثبت نشده‌اند.
- دستورالعمل مهاجرت `docs/legacy-migration/reconciliation.md` اعتبار افتتاحیه را از موجودی Mirza می‌گیرد و تاریخچهٔ پرداخت را به‌عنوان تراکنش NEXA بازپخش نمی‌کند. `legacy-history.ts` آرشیوهای فقط‌خواندنی را از رویدادهای عملیاتی و مالی جدا نگه می‌دارد.
- داشبورد و گزارش خلاصه در مبنا هیچ نشانهٔ پوشش تاریخچه برای نسبت رشد ندارند. وقتی دورهٔ مقایسه فقط بخشی از فروش Native را پوشش دهد، مقادیر با واحد یکسان‌اند اما پوشش یکسانی ندارند. علت عدد ثبت‌شدهٔ Production باید با تجمیع امن همان بازه‌ها اثبات شود.
- برش دورهٔ قبل در مبنا با زمان سپری‌شدهٔ UTC محاسبه می‌شود. در تغییر ساعت، ساعت محلی دو برش یکسان نیست. در بازهٔ کاملاً آینده، سمت جاری خالی است ولی سمت قبل تا انتهای دوره خوانده می‌شود.
