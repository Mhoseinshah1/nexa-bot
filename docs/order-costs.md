# Order costs (W12, first part)

The [profit report](financial-reports.md) and each order read the effective costs from the same
evidence. Recording costs does not move money.

## What is recorded

| Table                     | What a row is                                                                             |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| `cost_rules`              | One statement by the owner: a component of a product's or panel's cost, from a moment on. |
| `order_cost_snapshots`    | That a settled sale was captured, and how much of its cost was known.                     |
| `order_cost_lines`        | The statements in force at that moment, their amounts and the exchange rate used.         |
| `order_cost_observations` | What was really charged, read from an invoice, a statement or a provider's report.        |

All four refuse UPDATE and DELETE in the database. A changed cost is a new statement. A wrong
charge is a later observation that names it, and withdraws or replaces it.

## Digital supplier statements

For newly reconciled purchases the owner records the confirmed statement total in
the purchase currency. A `PROCUREMENT` observation uses the intent UUID as its
original id and carries the statement reference. The order and supplier audit
records, observation, outbox event and reconciliation commit together. The
supplier's identity is frozen by the purchase audit entry. A subsequent correction
uses the normal order-cost supersession chain. A new review is required for the
corrected observation. The simulation cannot post a charge. See
[the supplier reconciliation guide](digital-supplier-report.fa.md).

## Rules

- **Unknown is not zero.** No default cost exists. An order without a statement is `UNKNOWN`; an
  order settled before this feature is `NOT_CAPTURED`. Neither is backfilled.
- **Both settlement paths, once.** `PaymentService` (VPN) and `DigitalStarsLifecycle` (digital)
  call `CostCaptureService.orderSettled` in the settling transaction. The snapshot's key is the
  order. Trials, wheel prizes, top-ups, adopted and attached services never reach either call.
- **It cannot stop a settlement.** Capture runs in a savepoint; a failure leaves `NOT_CAPTURED`.
- **One statement per component.** A product's own statement replaces its panel's of the same
  component; different components add up.
- **Only what was sold is measured.** Extra traffic uses only a price per GB and extra time only a
  price per day. A cost per order belongs to the service itself.
- **A digital product's cost stays on its variant.** It is copied to the order line at
  confirmation, and from there to the snapshot.
- **Exchange rates are evidence.** The rate, its source and its time are kept with the figure. Only
  the installation's stored USDT quote is used, and only while it is fresh. Without one the amount
  stays in its own currency and the order is `PARTIAL`.
- **Actual replaces estimated, per component.** The two are never added.
- **A payment fee is independent of delivery.** A verified fee replaces the gateway estimate.
- **Other money keeps its own name.** Discounts, refunds, cashback, commissions and the fee the
  customer paid are shown beside the cost, each from its own record, and are not costs.

Reading and writing both need the owner role: `reports.view` to read, `settings.edit` to write.

## راهنمای مالک برای بررسی هزینه‌های نامعلوم

در گزارش سود، بازه، بخش و ارز را انتخاب کنید و فهرست هزینه‌های نامعلوم را باز کنید.
سرویس آزمایشی رایگان نِکسا پس از تحویل موفق در همین فهرست می‌آید. درآمد و تعداد فروش
با تحویل آزمایشی تغییر نمی‌کنند. برای ثبت هزینه، مبلغ واقعی و مرجع سند را وارد کنید.
فقط وقتی سند نشان می‌دهد که تأمین‌کننده مبلغی نگرفته است، صفر وارد کنید. بدون سند،
هزینه را نامعلوم بگذارید. پس از ثبت کامل، ردیف از فهرست «موارد با هزینهٔ نامعلوم» خارج می‌شود.
برای مشاهده یا اصلاح مبلغ، در «سفارش‌ها» جزئیات همان سفارش را باز کنید و در کارت
«هزینهٔ سفارش» سند جاری را بررسی کنید. اصلاح، سابقهٔ قبلی را حفظ می‌کند.

اگر تحویل انجام نشود و سامانه مبلغ سفارش را خودکار برگرداند، برآورد اولیه در سابقه
می‌ماند و در سود محاسبه نمی‌شود. در نبود سند هزینه، سود همان سفارش نامعلوم است.
در بازه‌ای که فروش و برگشت کامل هر دو ثبت شده‌اند، سهم این سفارش از سود ناخالص صفر
است. کارمزد و هزینهٔ واقعی تأمین همچنان اثر دارند. اگر سند هزینه را پس بگیرید،
برآورد نامعتبر دوباره وارد سود نمی‌شود. برگشت وجه به درخواست مدیر پس از تحویل،
برآورد تأمین را حذف نمی‌کند. برآورد خودکار سفارش‌های آینده در حالت پیش‌فرض خاموش است.
