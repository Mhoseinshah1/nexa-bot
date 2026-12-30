# قیمت‌گذاری محصول و گونهٔ دیجیتال

در «خدمات مجازی ← محصولات و گونه‌ها»، «ویرایش محصول» را باز کنید و «قیمت پیش‌فرض محصول» را فعال کنید.
قیمت ثابت، مبلغ ارزی یا بهای تأمین را با ارز فروش و قاعدهٔ سود ثبت کنید. در حالت بهای تأمین، پیش‌نمایش هر گونه به هزینه و ارز ثبت‌شدهٔ همان گونه وابسته است.

- برای هر گونه‌ای که باید با قیمت محصول فروخته شود، «تبعیت از قیمت محصول» را انتخاب، پیش‌نمایش را بررسی و گونه را ذخیره کنید. بقیهٔ گونه‌ها و محصولات قیمت مستقل دارند.
- پیش از تغییر یا حذف پیش‌فرض، گونه‌های تابع را از انتشار خارج کنید. پس از تغییر، قیمت جدید را در ویرایش هر گونهٔ تابع بررسی و ذخیره و سپس منتشر کنید. نسخهٔ قدیمی با قیمتی متفاوت قابل انتشار نیست. اگر پیش‌فرض را حذف کردید، تبعیت را بردارید و قیمت مستقل را تأیید کنید. فاکتور و سفارش قبلی تغییر نمی‌کند.
- برای فروش فقط به نماینده بدون قیمت عمومی، مبلغ ثابت عمومی را صفر بگذارید و برای هر سطح مجاز قیمت مثبت مستقل یا قاعدهٔ ارزی تعیین کنید. تخفیف درصدی و نمایش مقایسه به قیمت مبنای معتبر نیاز دارند. برای تلگرام قیمت ستارهٔ هر سطح را جداگانه ثبت کنید.
- در گزارش ممیزی، نوع موجودیت `DigitalCatalog` و شناسهٔ محصول یا گونه را جست‌وجو کنید. فیلد `productPricing` سیاست محصول و `procurementBasis` مبلغ و ارز بهای تأمین در زمان ثبت قیمت هزینه‌محور را نشان می‌دهد. دیدن این جزئیات علاوه بر دسترسی ممیزی به مجوز ویرایش کاتالوگ دیجیتال نیاز دارد. مقادیر قدیمی که ثبت نشده‌اند قابل بازسازی نیستند.

## Pricing details

- **قیمت ثابت** keeps the original fixed minor-unit price and currency.
- **مبلغ ارزی** takes a decimal number of whole currency units, up to eight fractional
  digits. Central conversion accepts USDT only. A manual USD or USDT rate is the
  configured IRT or IRR amount per whole foreign unit. Supply observation and expiry
  times in UTC. The interval includes the start and excludes the end.
- **بهای تأمین ثبت‌شدهٔ گونه** uses the stored procurement cost. Enter that cost in
  minor units, including USD cents or millionths of USDT. Choose local for matching
  currencies, otherwise select a rate for the exact procurement asset.
- Enter the percentage in basis points. A value of 1000 adds ten percent. Fixed
  profit, fees, the floor and the rounding step use sale-currency minor units.
  The formula applies percentage profit to the converted base, adds fixed profit
  and fees, applies the floor, then rounds up once to the configured step.

Editors need digital catalogue edit access. The central quote preview also needs
payment gateway view access. It displays the rate, provider, fetch time and freshness.
The central service's last known quote is eligible only inside its stale window and
when the rule permits that. A missing, mismatched or expired conversion blocks the
affected sale. The stored fixed-price field can be zero for a calculated rule.
The checkout always recalculates and validates the displayed terms.

## Resellers

Use **قیمت و دسترسی نمایندگان** with reseller edit access. Leave tier restrictions
off for ordinary retail terms. Enabling restrictions keeps retail available and
allows only listed tiers to buy as resellers. Enable **فروش فقط به سطح‌های نمایندگی
انتخاب‌شده** to close retail. An empty selection then closes all sales.

Choose one fixed, independent foreign or percentage-discount price per tier.
A discount uses the calculated retail price and rounds up to a whole minor unit.
The tier minimum can raise the variant minimum. The comparison checkbox shows an
eligible reseller the retail reference and savings on the external web product page.
Telegram requires its separate Stars amount. A change to a fixed Stars price requires
a new revision. Digital offers never change VPN prices.

## History and rollback

Review digital catalogue create and update audit records for before/after pricing.
The order line freezes the unit amount, cost, buyer tier and applicable reseller tier.
Calculated sales also store the applicable rule, conversion and timestamp under
`dp_order_lines.fx_snapshot.digital`. Existing invoices use their confirmed terms.

Product defaults live in the nullable dp_products.product_pricing column. Keep this additive
column on rollback. Detach followers explicitly before rolling back, removing followProduct
from active policies with the current editor. The catalogue also stores optional fields
in the current variant policy JSON. Older strict
readers reject unknown fields. Before rolling application code back, suspend new
digital checkout and back up the database. Using the newer editor, unpublish affected
variants and replace calculated prices with verified fixed prices. Remove advanced
tier rules, minimums and comparison settings. Keep reseller-only products unpublished
while removing their restrictions to prevent opening them to retail. Check archived
variants and old idempotency records for incompatible policy JSON before restoring an
older release. If compatibility cannot be verified, keep checkout suspended and roll
forward with a compatible reader. Never rewrite historical order snapshots.
