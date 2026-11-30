# Angular Material pilot

[Issue #74](https://github.com/seregka23/finance-repo/issues/74) introduces
Angular Material and CDK 22.3.0 on the lazy-loaded Budgets route. The shared
[theme](../../frontend/src/material-theme.scss) uses the Family Finance indigo,
ink, white surfaces, terracotta error color and font stack. Density `-1` gives
outlined fields a 52 px container and buttons a 36 px visual height with
Material's 48 px touch target. Feature layouts and breakpoint rules stay in
their respective stylesheets.

## Budgets component choices

| Control | Component | Behavior |
| --- | --- | --- |
| Month filter | `MatFormField` and `MatInput` wrapping `input[type="month"]` | The browser provides the picker and the control keeps the API's `YYYY-MM` string through month changes. Picker language and presentation follow browser and OS support. Chromium can render the native value in its own language even when the app label and `lang` attribute are localized. |
| Category | `MatFormField` and `matNativeControl` on `select` | Native keyboard and mobile selection for a simple list. The reactive form retains the category ID, and the edit dialog shows the saved category as read-only text. |
| Amount | `MatInput` text field with `inputmode="decimal"` | The RSD suffix stays visible. The existing parser converts the string to exact minor units and accepts the locale's decimal separator. Edit values display with the app locale's separator. |
| Add, edit and delete | `MatDialog` and `MatButton` | The editor focuses its title and the delete confirmation starts on Cancel. Focus stays inside the overlay. Dismissal returns focus to the opener when available and to the page heading if the action disappears or is disabled. |
| Utilization | Determinate `MatProgressBar` | The bar clamps to 0–100. Visible text and `aria-valuetext` keep the exact localized percentage. Incomplete FX data and zero limits keep their explanatory text. |

## Choices for follow-up screens

| Screen | Component choices |
| --- | --- |
| Accounts and Reserves | Use outlined `MatFormField` for text and localized amounts, native selects for simple currency/account choices, and `MatDialog` for mutations and confirmations. Keep the responsive rows and currency presentation. |
| Transactions | Use `MatInput` and native selects in the responsive filters and editor. Evaluate `MatAutocomplete` for a genuinely searchable account or category field. Keep the transaction list's mobile layout and use dialogs for focused actions. |
| Dashboard and Reports | Use `MatProgressBar` for determinate budget utilization and outlined filters where applicable. Keep tailored charts, cash-flow summaries, and responsive report layouts. |
| Categories and Settings | Use `MatFormField`, `MatButton`, and `MatDialog` for editing and confirmations. Use a Material checkbox or slide toggle where the underlying state maps to a single Boolean. |

Import these components from the lazy feature that uses them. Keep the shared
theme registered globally so CDK overlays inherit the same tokens. Recheck
focus, long localized labels, touch targets, and production size for each route.

## Production bundle

Measured with `npm --prefix frontend run build` under Node 24.22.1 and
Angular CLI 22.2.7, comparing the pilot to base commit `f809139`.

| Chunk | Baseline raw / transfer | Pilot raw / transfer | Change raw / transfer |
| --- | ---: | ---: | ---: |
| Initial total | 448.03 / 112.16 kB | 473.17 / 117.28 kB | +25.14 / +5.12 kB |
| Named Budgets lazy chunk | 15.62 / 4.45 kB | 242.08 / 44.64 kB | +226.46 / +40.19 kB |

Transfer sizes are Angular CLI estimates. The named chunk excludes shared
chunks. The initial total stays below the configured 500 kB warning threshold
and is 25.67 kB above the 447.5 kB historical baseline recorded in [issue #73](https://github.com/seregka23/finance-repo/issues/73).

## Pilot verification

The Budgets tests exercise the Material editor and delete confirmation in
English, Russian and Serbian Latin, asserting exact request values and the
progress bar's clamped value and localized percentage. A Chromium check of the
production build used stubbed API replies at 1440 × 800 and 375 × 800 in each
language. It covered create, edit, remove, keyboard focus and Escape, and ran
axe-core on the populated page, editor and confirmation.

## Navigation and household forms

[Issue #75](https://github.com/seregka23/finance-repo/issues/75) applies the shared
theme to outlined form fields and Material buttons for sign-in, registration,
settings, categories and feedback. Settings and categories keep their inline
forms. Category and shell selectors retain native keyboard and touch behavior.
Feedback uses a Material dialog and retains unsent text when the dialog closes.
The navigation keeps native router links, with a Material ripple, an active
indicator, and a two-row layout on narrow phones.

Sign-in and feedback controls load through Angular deferred views. The
production build measures 451.63 kB raw and 111.33 kB estimated transfer
initially, compared with the pilot's 473.17 kB and 117.28 kB. The deferred
components share Material code with the lazy routes.

Chromium verification against a disposable Worker and D1 database covers
registration, sign-in, settings and invitations, category actions, and
feedback draft recovery. The navigation checks exercise keyboard activation,
route heading focus, and small-screen layout. Axe scans cover the sign-in,
registration, settings, categories, navigation, and feedback states.

## Accounts and Reserves

[Issue #76](https://github.com/seregka23/finance-repo/issues/76) moves account
creation and editing into Material dialogs. The account status filter,
reconciliation form, and reserve account picker use outlined fields. Currency
and date controls retain native value semantics, and amount inputs continue to
submit decimal text through the existing exact minor-unit parser.

Reserves use the same dialog pattern for creation, allocation, and release.
The responsive account balances and movement histories retain their existing
layout and currency presentation.

The initial production bundle measures 451.63 kB raw and 111.31 kB estimated
transfer. The named Accounts and Reserves lazy chunks measure 26.65 kB and
14.76 kB raw, respectively.

The navigation verifier exercises account creation, editing, archiving,
restoring, and dated balance changes alongside reserve creation, allocation,
and release. It checks exact ledger amounts, dates, and currency display at
1440 px and 320 px and scans the affected controls with axe. To run those
checks alone after building the app, use
`node scripts/verify-navigation.mjs --accounts-reserves`.

## Dashboard and Reports

[Issue #77](https://github.com/seregka23/finance-repo/issues/77) applies outlined
Material cards to the existing balance, cash-flow, activity, and breakdown
layouts. Reports use outlined fields around the native month and category
controls and the merchant input. The month value stays in `YYYY-MM` form,
and clearing category and merchant filters keeps the selected month.

The Dashboard transaction chooser uses a Material dialog with title focus,
keyboard containment, Escape dismissal, and focus restoration. Its manual,
SMS, and image entry links retain their routes and query parameters.

The production build measures 451.63 kB raw and 111.27 kB estimated transfer
initially. The named finance lazy chunk measures 29.31 kB raw and 6.74 kB
estimated transfer.

The browser verifier compares the displayed balances, totals, and category
breakdowns with the Worker and D1 fixtures. It exercises month changes,
category and merchant filters, localized activity dates, and the loading,
empty, and retry states.

## Transactions

[Issue #78](https://github.com/seregka23/finance-repo/issues/78) migrates the
search and advanced filters, editor fields, and action buttons to Material.
The list retains its responsive layout and cursor pagination. Date and
selection values use native controls, and amount fields retain the existing
exact decimal parsing. Transfer amounts and fees show their currencies
alongside the inputs.

The creation dialog keeps its actions visible while the form scrolls.
Escape, Cancel, and backdrop clicks go through the draft confirmation
when the form has changes. Keeping the draft returns focus to the form.
Closing the dialog restores focus to its opener.

The initial production bundle measures 451.81 kB raw and 111.31 kB estimated
transfer. The named Transactions lazy chunk measures 68.77 kB raw and
13.58 kB estimated transfer.

The browser verifier covers posting, editing, and voiding all four transaction
types, including cross-currency transfers with fees and refunds linked to a
purchase. It also checks stale-edit recovery, draft confirmation, focus,
and CSV export using the applied mobile filters.

## Receipt and SMS import

[Issue #79](https://github.com/seregka23/finance-repo/issues/79) applies
outlined Material cards and fields to the source form, saved drafts, and review
panel. Material radio buttons present duplicate handling choices, and the receipt
line editor stacks its fields on narrow phones. Image selection and camera capture
use native file inputs.

The initial production bundle measures 452.07 kB raw and 111.38 kB estimated
transfer. The named Import review lazy chunk measures 99.71 kB raw and
17.50 kB estimated transfer.

The browser verifier exercises SMS correction, failed recognition and retry,
image replacement, and reopening a saved draft. It edits receipt lines at 320 px
and checks the values stored in D1, the existing transaction ID, and the account
balance after attachment. Axe scans cover the mobile review and receipt editor.

## Final migration verification

[Issue #80](https://github.com/seregka23/finance-repo/issues/80) removes the
unused native dialog helper and styles. The budget retry and empty-results reset
actions now use Material buttons. Native date and month picker indicators use
one rule in the shared theme.

The Dashboard's quick-add account link now opens the dialog after the URL is
cleaned up. This keeps focus on the dialog title through navigation. Escape
returns focus to the Add account button on the Accounts page.

| Initial production bundle | Raw size |
| --- | ---: |
| Historical baseline from issue #73 | 447.50 kB |
| Final build | 450.72 kB |
| Change from baseline | +3.22 kB |
| Configured warning threshold | 500.00 kB |
| Headroom below warning | 49.28 kB |

The final estimated transfer size is 111.08 kB. The localization verifier
checks sign-in, registration, Dashboard, Accounts, Transactions, Budgets,
Reserves, Reports, Settings, Categories, Import, and the Feedback dialog in
English, Russian, and Serbian Latin at 1440 px and 320 px. It checks localized
accessible names, keyboard focus, dialog dismissal and restoration, horizontal
reflow, and WCAG A/AA axe scans on the production build. It also compares exact
localized amounts and checks the minor-unit payload for balance changes.

The navigation verifier covers saved account changes, all four transaction
types, and receipt recognition, editing, and attachment against the disposable
Worker and D1 fixture. Run `npm run verify:localization` and
`npm run verify:navigation` to repeat both suites.
