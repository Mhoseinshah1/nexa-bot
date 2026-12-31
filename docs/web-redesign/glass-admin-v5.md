# Glass admin (V5): what was built, and where it differs from the reference

The owner approved the optimized view of the V5 standalone reference in December 2026,
to be built on the finished post-v1.11.0 fixes. The first delivery was a presentation change of
`apps/web` alone. The second gave the pages the reads and operations the reference assumed and the
API lacked: panel deletion, digital payment search, names in reports, the reseller split and the
delivery counts. The digital shop itself is in `docs/digital-commerce.md`. The reference file is not
in the repository.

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

- **A panel is deleted from the archive only**, never while it has live services, open orders or
  products, and the page names what stands in the way. The record stays: it can be brought back to
  the archive. Erasing its credentials is a separate, irreversible step. Both ask for the panel's
  name and the password. The reference deleted in memory and offered a timed undo.
- **A digital method shows one state.** The reference's channel policy and blockers are not back.
- **Custom add-on amounts have no step.** Any whole number between the bounds.
- **Counts come from the server**, for the delivery log and the digital orders, over every row the
  other filters match. A page is never counted as a total.
- **The wheel preview is an animation.** It sends nothing and awards nothing. Trying the published
  wheel is still the server's.
- **Excel is the server's CSV rewritten as a workbook in the browser**, so it holds the same codes
  under the same permission. It asks for the export again, so an Excel download is a second audited
  export. Every cell is text, never a formula.
- **Numbers and dates use Persian digits when drawn** (owner decision, Web Admin R11, 2026-12-31;
  it reverses the earlier Latin-digit choice). Ids, codes, versions and exports stay Latin.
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

## Approved scrolling

No button may move the page to another section. The owner approved three exceptions, and
`APPROVED_SCROLLS` in `scripts/web-shots/no-scroll.mjs` names them by route and exact label:

| Page         | Button           | Goes to                   |
| ------------ | ---------------- | ------------------------- |
| `/`          | «نمودارها»       | the charts                |
| `/`          | «وضعیت سامانه»   | the system's state        |
| `/discounts` | «پیش‌نمایش قیمت» | the preview's first field |

An entry whose button is gone fails the check, so an approval cannot outlive its button.
