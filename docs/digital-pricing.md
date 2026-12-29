# Digital variant pricing

Open **خدمات مجازی → محصولات و گونه‌ها**, select the product, and edit each sellable
variant under **روش قیمت‌گذاری**. Unpublish a live variant before editing it. The product
groups its variants, each with its own sales currency and rule. To update a group, edit
each variant explicitly. Publish the tested revision when ready.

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

The catalogue stores optional fields in the current variant policy JSON. Older strict
readers reject unknown fields. Before rolling application code back, suspend new
digital checkout and back up the database. Using the newer editor, unpublish affected
variants and replace calculated prices with verified fixed prices. Remove advanced
tier rules, minimums and comparison settings. Keep reseller-only products unpublished
while removing their restrictions to prevent opening them to retail. Check archived
variants and old idempotency records for incompatible policy JSON before restoring an
older release. If compatibility cannot be verified, keep checkout suspended and roll
forward with a compatible reader. Never rewrite historical order snapshots.
