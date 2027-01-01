# Web Admin redesign — status

| Field              | Value                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| State              | **APPROVED** — the owner approved the Web Admin demo (`nexa-admin-demo-polish.html`)           |
| Since              | 2026-10-16 (owner instruction; previously paused since 2026-10-12)                             |
| Approved reference | the owner's implementation pack (demo + `spec/*.md`); kept OUTSIDE the repository              |
| Allowed now        | the changes the pack's specs list (W1–W6), implemented on `feat/web-admin-demo-implementation` |

## What the approved reference covers (2026-10-16)

- **Routes:** every route in `nav.ts` plus the detail routes, grouped as core, svc, sup, cat,
  mkt, fin, lgr, bot, inf and sys in the pack's `spec/` files.
- **It decides (presentation only):** compact filter bars and local saved filters, Jalali date
  fields, a Persian file picker, action panels, tabs and drawers instead of in-page scroll
  jumps, layout without holes, 10 rows per page, Persian errors, and removed meta notes.
- **`main` keeps deciding:** function, data, wire formats, permissions and security — the
  demo was built from the real code, and where they disagree on a capability the code wins.
- **Not carried over:** the quick receipt review (on hold), rich-message bot buttons, shared
  («all admins») saved filters, the demo's state bar and its sample-scenario boxes, and any
  figure the API has no field for (e.g. saved-filter result counts).

## Theme: Liquid Glass «mono» — APPROVED (2026-10-18)

| Field              | Value                                                                                                            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| State              | **APPROVED** — the owner approved the Liquid Glass «mono» theme of `nexa-admin-demo-polish.html`, dark and light |
| Since              | 2026-10-18 (owner instruction)                                                                                   |
| Approved reference | the owner's glass-theme pack (the demo + its `skin.css` and mono palette); kept OUTSIDE the repository           |
| Allowed now        | the theme change on `feat/web-admin-glass-theme`; side-by-side evidence in `docs/web-redesign/glass-theme/`      |

- **It decides (presentation only):** the mono palette (black and white UI; status colours kept
  coloured for meaning; charts kept coloured), the glass shell (mesh background, floating glass
  sidebar and top bar, the phone's glass bottom-navigation capsule), capsule controls (buttons,
  icon buttons, search, chips, toggles, segmented controls, tab rails), card styles (solid
  legible panels on work pages, glass cards on the dashboard), radii (20px cards, 12px inputs,
  999px controls, 24–26px drawers and dialogs) and motion (press scale, drawer easing), with
  `prefers-reduced-transparency` and `prefers-reduced-motion` honoured.
- **`main` keeps deciding:** function, data, wire formats, permissions and security. No page
  logic, request, route, gate, idempotency key, confirmation or text key changes with the theme.
- **Not carried over:** the demo's other palettes, its palette and identity switchers, its state
  bar and sample-scenario boxes, and its sample data.
- The rules of `SKILL.md` still bind the theme: colours through `tokens.css` only, no `style=`
  attributes (CSP `style-src 'self'`), logical properties, 44px touch targets, and AA contrast
  pinned by `tests/unit/web-token-contrast.test.ts` (glass surfaces over the mesh included).

## When a reference is approved

The owner will supply it. Record here, in the same commit that adds it:

- where the reference lives (path under this directory, or a link) and its
  approval date;
- which routes or page families it covers;
- what it decides (presentation only) versus what `main` keeps deciding
  (function, data, permissions, security — as in the previous wave,
  `docs/web-redesign/foundation.md` §0/§6);
- anything the reference shows that NEXA has no data for — listed as
  "not carried over", never drawn with sample values.

Do not add unapproved design files here.

## Demo parity: layout and composition — APPROVED (2026-10-18)

| Field              | Value                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| State              | **APPROVED** — the owner's master prompt (2026-10-18): the approved demo is the specification for layout |
| Since              | 2026-10-18 (owner instruction)                                                                           |
| Approved reference | `docs/web-redesign/demo-parity/reference/` (the demo HTML and its screenshots) and `DIFFS.md`            |
| Allowed now        | the composition changes `DIFFS.md` lists (95 MAJOR, 116 MINOR, X1–X11), on `feat/web-admin-demo-parity`  |

- **It decides (presentation only):** composition, order, sizes and placement on every route — the shell (top
  bar, page header with breadcrumb, sidebar), the dashboard's blocks, and each page's layout, not only colours.
- **`main` keeps deciding:** function, data, wire formats, permissions and security. Where `DIFFS.md`
  conflicts with a tested rule of `SKILL.md` (counted pagers without a server total, client-side paging or
  counts, sample data, `style=` attributes), the rule wins and `AUDIT.md` records the item as ⛔ with the rule.
- **Not carried over:** the quick receipt review banner (on hold), the demo-only state bar and «داده نمونه»
  badge, the incident banner's sample content, and any figure the API has no field for.
- Every item's outcome is in `docs/web-redesign/demo-parity/AUDIT.md`. Do not merge without the owner's
  visual review.
- **Digits:** the "Latin digits everywhere" choice recorded here was reversed by the owner on
  2026-12-31. See "Web Admin R11" below.

## v0.9.5 approved demo: four screens, layout and behaviour only — APPROVED (2026-11-02)

| Field              | Value                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------ |
| State              | **APPROVED** — the owner's NEXA-FIX-V095 round prompt (the demo approved 2026-11-02)       |
| Approved reference | `docs/web-redesign/v095/approved-demo.html`, byte-identical to the file the owner approved |
| Allowed now        | the four screens below, in the v0.9.5 fix-round PRs, and nothing else                      |

It is the reference for the **layout and behaviour** of exactly these four screens:

1. the Features page — **model 1 only** («دسته‌ها کنار», categories as bordered items);
2. the custom-panel form;
3. the phone-verification settings and the gateway rule;
4. the reseller edit page with its allowed-products tab.

- **It is NOT a CSS source.** It uses a `prefers-color-scheme` block, `style=` widths and physical
  properties, all of which the repo forbids. Build with the kit, the tokens, `data-theme`, logical
  properties and `Meter`/`Progress` (CSP: no `style=`).
- **Its texts are drafts.** Real texts must describe what the code actually does.
- **Anything the API has no field for is not drawn**, even where the demo draws it; a field is added
  only where the round prompt's item says so.
- The file must stay byte-identical (`.prettierignore` lists it). Do not edit it; a new approval
  is a new file.

## Glass R3

Owner-approved reference supplied for the 2026-12-28 integration round, retained with
the owner's request. The two attachments are identified by their SHA-256 digests.

- `NEXA_Web_Admin_Glass_R3 (3).html` — `fea506220f1aa0bfb0f4329edd2e8b5254a41b7f77972f4fc3701b1b3952cc3c`
- `NEXA_Admin_UI_R3_Review_6135f15c.zip` — `fbd53ce84812e28eaf512fc848733e9161ba815513f3d57afed41739ff414e4d`

The full patch from `6135f15c` covers the dashboard, reports, customers, services,
orders, payments and gateways, support, catalogue, marketing, reseller management,
bot and Mini App settings, panels, operations, backups and hosting. R3 governs
presentation and interaction. The running application supplies data, capability
checks, permissions and financial controls, including the newer payment workflows
in `v1.16.1`. The demo adapter, sample values, fixed dates and simulated access
stay outside the application. Lucky Wheel keeps its existing implementation.

## Web Admin R11 — APPROVED (2026-12-31)

| Field              | Value                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| State              | **APPROVED** — the owner's R11 implementation brief and go-ahead (2026-12-31)                     |
| Approved reference | `NEXA_Admin_R11.html`, SHA-256 `6ac015f415723066b8795e62ef2fcb7c675e1f0bb2b07d5c913ab929b7f322cd` |
| Decides            | look and interaction; `main` keeps deciding data, permissions, security and business rules        |

- **Digits.** Counts, amounts, dates, times and percentages are DRAWN with Persian digits, by the
  formatters in `format.ts` and `digits.ts` and never by rewriting a rendered page. Ids, codes,
  technical names, URLs, versions, revision numbers, raw values, exports and payloads stay Latin.
  Figures keep their natural width on cards and equal widths in tables (`styles/numerals.css`).
  `tests/web/persian-digits.test.tsx` pins the sources; `tests/web/setup.ts` fails any web test
  that draws a grouped figure or a Jalali date in Latin digits.
- **Palettes.** `styles/palettes.css` is the only place an accent is defined. Status colours,
  words and marks are the same in every palette. A continuous value (a custom colour, an
  intensity, the flyout's place) goes through `appearance/runtime-vars.ts`, a constructed
  stylesheet: never a `style` attribute, which the document policy refuses.
- **Preferences** are per administrator and per host, on the device only
  (`nexa.appearance.v1:<host>:<admin id>`). Nothing is sent to the server.
- **Two menus, one navigation.** `nav.ts` is the only list of pages. `task-nav-map.ts` says where
  each entry sits in the task-based menu (the default); a new entry must be placed there too
  (`tests/web/task-nav.test.tsx`). Both menus and the command search share one matcher.
- **Not carried over:** the demo's sample sales figures in the preview, its sample accounts, and
  «مرا به خاطر بسپار» (the server has one session policy and no such choice).
