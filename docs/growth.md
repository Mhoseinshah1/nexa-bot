# Funnel, campaign links and purchase recovery (W09, W10, W11)

Three parts of one tab, «قیف و کمپین» on the reports page. Owner only: the owner role and
`reports.view` to read, `settings.edit` as well to change.

**Everything is off and no figure has a default.** `growth_settings` has no row until the owner saves
one. The contract, the service and a database check all refuse a switch whose figures are missing.

| Switch              | Needs first                                                                         |
| ------------------- | ----------------------------------------------------------------------------------- |
| Collect the funnel  | how many days to keep observations                                                  |
| Attribute purchases | the same, and how many hours a visit counts                                         |
| Send recovery       | how many messages in how many days, and at least one kind with its delay and window |

## Funnel

| Stage                              | Where it comes from                                                 |
| ---------------------------------- | ------------------------------------------------------------------- |
| Entry, product view, plan selected | `funnel_observations`: one row per customer, stage, surface and day |
| Quote, checkout, payment started   | `orders.created_at`, `confirmed_at`, and the order's payments       |
| Payment confirmed, fulfilled       | `orders.settled_at`; a succeeded PROVISION, or a digital delivery   |
| Abandoned                          | never settled, and now EXPIRED or CANCELLED                         |

- The order stages follow one set: shop purchases (new service, custom service, digital product)
  **made** in the period. Renewals, add-ons, trials, prizes, imported and attached services are out.
- The period is cut to the time since collection was last switched on, and to what is still kept.
  The page says from when it counts. Nothing earlier is estimated.
- An observation holds the customer's id, the stage, the surface and the time. Not what was looked at.

## Campaign links

`https://t.me/<bot>?start=cmp-<code>` and, while the Mini App is on, `?startapp=cmp-<code>`. A link
belongs to one bot of one shop. The Mini App's code is read from Telegram's signed launch data.

**Last touch.** When an order is paid, the last link the customer opened before the order was made,
and inside the window, takes the whole order. The order is the primary key of `order_attributions`,
so it counts once. The window that applied is kept with it; changing the setting later moves nothing.
A refunded order stays counted and is shown as refunded.

This is **attributed**, not **incremental**. Whether the customer would have bought anyway needs a group
that was held back. Nothing here does that, so the report always says it was not measured.

`ref-` links, referrals, discounts and customer identity are untouched. Attribution runs in a savepoint
of the settling transaction: a failure is logged and the payment stands.

## Purchase recovery

| Kind      | The order it is about          | Clock starts at |
| --------- | ------------------------------ | --------------- |
| Selection | a draft never confirmed        | made            |
| Checkout  | confirmed, unpaid, not expired | confirmed       |
| Expired   | confirmed, unpaid, expired     | expired         |
| Inactive  | the customer's last paid order | paid            |

A sweep in the worker queues at most one message per order and kind on the customer notification lane.
One rule (`DrizzleGrowthRepository.recoverable`) decides it, and **the same rule is asked again
before every attempt to send**: still switched on, still inside delay and window, order still in that
state, plan still sold, no payment under way, nothing bought and nothing newer begun, customer active and
not opted out of marketing, bot known, limit not reached. If any answer changed the message is dropped
for good.

Quiet hours, the emergency pause and the per-minute ceiling are the lane's own. After an unclear answer
from Telegram the lane never sends again. The limit counts the four kinds together; broadcasts and
the older payment reminders (`payment_pending_reminders`) are separate, so an owner who uses both will
want the Checkout delay to be the longer one.

## بازیابی خرید دیجیتال

در تنظیمات رشد، ابتدا سقف پیام و دوره را مشخص کنید. برای هر نوع یادآور، تأخیر و پنجرهٔ ارسال را تعیین کنید و مبدأ سفارش را جداگانه انتخاب کنید. همهٔ مبدأهای دیجیتال در ابتدا خاموش‌اند، حتی اگر یادآوری VPN روشن باشد. زمان و سقف پیام بین این دو فروشگاه مشترک است. پیام از طریق ربات مرتبط با مشتری فرستاده می‌شود. در بخش قالب‌ها چهار متن مستقل برای بازیابی دیجیتال در دسترس است.

- برای انتخاب نیمه‌کاره، تنها آخرین انتخاب صریح در ربات و بدون فرم ورودی نگه داشته می‌شود. اطلاعات فرم ذخیره نمی‌شود. پس از پایان پنجره یا خاموش شدن قابلیت، پاک‌سازی دوره‌ای این رکورد را حذف می‌کند. در وب و مینی‌اپ، ثبت سفارش اولین نشانهٔ معتبر خرید است.
- برای سفارش باز، دکمه به همان سفارش می‌رود. برای سفارش منقضی، انتخاب نیمه‌کاره و مشتری غیرفعال، دکمه فروشگاه را باز می‌کند. دعوت مشتری غیرفعال به خرید دیجیتال، تحویل موفق آخرین سفارش را لازم دارد.
- پیش از صف و ارسال، وضعیت مشتری، دسترسی فروشگاه، خرید جدید، پرداخت در جریان و سوابق مالی بررسی می‌شود. ابهام در نتیجهٔ پرداخت سفارش، یادآوری آن را متوقف می‌کند. پنجرهٔ سکوت، توقف اضطراری و لغو تبلیغات در مسیر عادی اعلان‌ها رعایت می‌شود.
- پیش از ارسال یادآوری انتخاب یا سفارش منقضی، امکان خرید همان گونه در فروشگاه مشتری با کانال اصلی، سطح فعلی، قیمت و موجودی جاری بررسی می‌شود. در صورت ابهام پیام ارسال نمی‌شود. قیمت سفارش باز همچنان تابع شرایط ثبت‌شدهٔ همان سفارش است.
- این انتخاب‌ها به شمارندهٔ قیف یا انتساب کمپین اضافه نمی‌شوند. فروش منتسب به یک کمپین به‌تنهایی افزایش فروش ناشی از آن را ثابت نمی‌کند.

## Limits

- A link shows the bot's stored username. After a rename in BotFather it is wrong until the bot's record
  is refreshed.
- Views in the Mini App are counted per request for the shop's category pages.
