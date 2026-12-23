# Glass admin (V5): what was built, and where it differs from the reference

The owner approved the optimized view of the V5 standalone reference in December 2026,
to be built on the finished post-v1.11.0 fixes. This is a presentation change of `apps/web`. It
adds no endpoint, permission, setting, migration or dependency, and changes no price, payment,
backup or delivery rule. The reference file itself is not in the repository.

## What an operator sees

| Group              | Built                                                                                                                                                                                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell              | Glass surfaces in both themes, a search in the menu, pinned and recent pages, «page sections» (Alt+J), group counts on a closed group                                                                                            |
| Lists              | One search, the usual states as a switch on the page, everything else in a side panel, removable chips, optional columns and row spacing, export of the chosen rows. A column that does not fit moves into the row's own details |
| Dashboard, reports | Urgent items first with the rest one press away, a section rail, one range picker with a comparison switch, cost entry in a side panel                                                                                           |
| Payments           | One row per method with its key and limits, a page per method (summary, connection, button look, late payment, health, cards), the exchange rate and its sources                                                                 |
| Support            | Tickets with the customer search on the bar and categories under a fold, knowledge actions in a menu, learning suggestions as a switch                                                                                           |
| Catalogue          | One category's icon at a time in a side panel; digital catalogue, stock, orders and payments as tables with forms in side panels                                                                                                 |
| Marketing          | Price preview answered by the server's own engine, referrer lookup by Telegram id, gift-card CSV and Excel, wheel in five panes with a preview animation                                                                         |
| Resellers          | Goal against sales in the list, grants and panels readable from the plan table, tier form in a side panel                                                                                                                        |
| Bot, operations    | Appearance and button tools in one layout, delivery attempts in a side panel over the list, alerts and inbox in one switch                                                                                                       |
| Backup             | Five views: backups, schedule, password, restore, advanced. Upload, server verification, typed confirmation, download, re-delivery and step-up are the existing endpoints                                                        |

Preferences (pins, columns, spacing, the attention queue) stay in the browser, per host and
administrator. Nothing in them reaches the server or widens what a session may open.

## Where production differs from the reference, on purpose

- **Panel delete and undo are not drawn.** The API has no such operation; the reference kept them
  in memory only. Archive and re-activate are what exist.
- **Digital payments and receipts have no search and show no product name or order amount.** The
  API returns neither. Digital orders keep their real filter form (code, product, state, delivery,
  customer, dates).
- **A digital method shows one state.** The reference's channel policy and blockers are not back.
- **Custom add-on amounts have no step.** Any whole number between the bounds.
- **Reseller report rows and referral analytics show no name.** The API sends an id. The referral
  row offers «show this referrer's referrals».
- **The reseller list has no «direct / own bot» split**, and the delivery log's state switch has no
  counts: the server sends neither, and a page is never counted as a total. That switch filters the
  page in view and says so in its accessible name.
- **The wheel preview is an animation.** It sends nothing and awards nothing. Trying the published
  wheel is still the server's.
- **Excel is the server's CSV rewritten as a workbook in the browser**, so it holds the same codes
  under the same permission. It asks for the export again, so an Excel download is a second audited
  export. Every cell is text, never a formula.
- **Numbers and dates use Latin digits** (owner decision R11).
- **Paging always reads «قبلی / بعدی».** The former «newer / older» wording is gone.
- **Page introductions are gone.** Kept, in fewer words or behind a fold: what each late-payment
  policy does, what a missed reseller minimum costs, that a rejected suggestion is final, that no
  button marks a payment paid, and what the alerts page does not hold.
- The custom-emoji list draws the first 60 matches and says so; the search covers all of them.

## Checks

- `tests/web/glass-admin.test.tsx` covers the new parts: the workbook, the gift-card files, the
  referrer lookup, the preview animation, the stored preferences and the column rules.
- `tests/web/shots/fixtures/coverage-d.ts` gives the digital, wheel, cost, rate and export pages
  their first screenshot fixtures.
- `pnpm web:sweep` also reports `/settings` for the CAPTCHA preview image, which the fixture server
  cannot answer. It did so before this change.
- `pnpm web:responsive` still names targets it named before this change: the 24px row checkboxes,
  the inline «view» links and the «more» toggles.
- `pnpm web:no-scroll` exits 1 on purpose-built movement: the overview's «نمودارها» and «وضعیت سامانه»
  go to their section, and the preview button on `/discounts` goes to the preview's first field. Its
  other findings (`/reports` funnel tab without a fixture, removing the last broadcast button, the
  «پیش‌فرض کردن» refusal on `/payment-accounts`, `/support`, the category switch) come from fixtures
  or shorter content and are of the same kind on the pages before this change.
