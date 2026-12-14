# Balance adjustment audit — issue #99

Scope: `/accounts`, [#99](https://github.com/seregka23/finance-repo/issues/99), shared matrix [#81](https://github.com/seregka23/finance-repo/issues/81).

Tested production frontend built from `e249b61`, 2026-12-14, Chromium 156.0.8078.79 on Linux. All records and API responses are synthetic. This is a frontend audit, not backend/database verification. No production code changes were necessary for the previously reported defects.

## Reproduce

1. Install locked root and frontend dependencies (`npm ci --ignore-scripts`, `npm ci --prefix frontend`).
2. Run `npm run build --prefix frontend` and serve `frontend/dist/frontend/browser` with SPA fallback to `index.html` on port 4200.
3. Run `node scripts/verify-balance-adjustment-ui.mjs`. Override `BALANCE_AUDIT_URL` and `CHROMIUM_EXECUTABLE_PATH` if needed.
4. Inspect `.cloudflare/balance-adjustment-audit/results.json` and the language/width PNGs (including populated review captures). These ignored artifacts contain only synthetic data and regenerate on each run.

The runner intercepts `/api/v1/**`, rejects unexpected endpoints, and never calls a real household API. Stop any local server after use.

## Results

EN, RU and SR each pass at **1440×1000, 320×1000, 390×1000 and 430×1000 CSS px** (12 combinations). Phone widths are desktop Chromium viewport emulation, not physical devices. Normal motion is retained.

Every combination checks:

- Enter zero and review: no write; an inline `mat-error` appears for the signed amount, `aria-invalid=true`, focus moves to the amount field. After a valid amount, the inline error disappears.
- Enter `+1234.56` (EN) or `+1234,56` (RU/SR), date `2026-11-24`, and review: no write; localized amount and date appear in a status message.
- Edit the amount: review disappears; reviewing again still sends no write. Edit the date: review disappears. Enter Unicode-minus `−83.03`, review, then confirm using Enter. The pending button is disabled; dispatching another submit while pending still sends exactly one request: `amountMinor: "-8303"`, `movementDate: "2026-11-23"`, `version: 7`.
- Release the response: the amount clears and receives focus. Submit a new positive review/confirmation: exact `amountMinor: "123456"`, `movementDate: "2026-11-24"`, `version: 8`; focus returns to the cleared amount again.
- Start another amount on EUR account A, switch to RSD account B: the amount clears. No horizontal document overflow at any tested width.
- Form-scoped axe WCAG A/AA checks: zero violations; no page errors.

| Language | Zero amount message                                                   | Positive review amount/date      |
| -------- | --------------------------------------------------------------------- | -------------------------------- |
| EN       | Enter a nonzero change with at most two decimal places.               | +1,234.56 EUR / Nov 24, 2026     |
| RU       | Введите ненулевое изменение с точностью до двух знаков после запятой. | +1 234,56 EUR / 24 нояб. 2026 г. |
| SR       | Unesite promenu različitu od nule sa najviše dve decimale.            | +1.234,56 EUR / 24. 11. 2026.    |

## Existing defects retested

| Separate issue                                               | Original impact / audit priority                                 | Current evidence                                               |
| ------------------------------------------------------------ | ---------------------------------------------------------------- | -------------------------------------------------------------- |
| [#142](https://github.com/seregka23/finance-repo/issues/142) | P1: draft carries to another account/currency                    | Switching A→B clears the amount in all 12 combinations.        |
| [#143](https://github.com/seregka23/finance-repo/issues/143) | P1: invalid amount error outside viewport/stale after correction | Inline invalid state, focus and error clearing verified.       |
| [#144](https://github.com/seregka23/finance-repo/issues/144) | P1: successful confirmation loses keyboard focus                 | Focus returns to cleared amount after both signed submissions. |
| [#148](https://github.com/seregka23/finance-repo/issues/148) | P2: review number/date localization                              | Grouping, decimal comma and date punctuation verified.         |
| [#149](https://github.com/seregka23/finance-repo/issues/149) | P2: guidance's Unicode minus rejected                            | Unicode-minus negative input submits `-8303`.                  |

Priorities above describe audit impact, not a mutation of issue labels. No new defect established in these checks. Source: `frontend/src/app/features/accounts/accounts.ts` (`adjust`, `selectAccount`), `accounts.html` (adjustment form), and shared formatters.

## Checks and limits

- `npm run build --prefix frontend`: passed.
- `npm test --prefix frontend -- --watch=false --include=src/app/features/accounts/accounts.spec.ts`: 23 tests passed.
- `node scripts/verify-balance-adjustment-ui.mjs`: 12 combinations passed.
- `node --check scripts/verify-balance-adjustment-ui.mjs`, `git diff --check`: passed.

Desktop EN, narrow SR and populated-review EN 320px screenshots were inspected. The repeatable runner asserts localized date punctuation as well as localized amounts. The narrow empty Material label truncates visually; the complete accessible label remains available. Native date control rendering follows Chromium's browser locale; the review date follows application language. No full-screen accessibility certification is claimed by the form-scoped scan. Safari/WebKit, physical phone/IME, screen-reader speech, 200% zoom, shortened keyboard geometry, network error/retry and member-role variants remain unverified in this run. Existing component coverage supplements the browser scenarios but does not replace those device checks. No overall audit health score is assigned from this bounded form check.

## Execution and context

Frontend specialist `/root/frontend`: model, reasoning and token usage unavailable from runtime metadata. Recorded interval ends with the final handoff; complete start timing unavailable. Tool execution and waits are included in observed work. Applied `.agents/skills/angular-developer/SKILL.md` (installed Angular conventions), its `references/testing-fundamentals.md` and `references/e2e-testing.md` (asynchronous checks and reuse of existing Playwright), and excerpts of `references/reactive-forms.md` and `references/http-client.md` (existing form/HTTP contract). Applied `.agents/skills/impeccable/SKILL.md` and `reference/audit.md` (measured responsive/accessibility results, scope limits). No UI edit, so craft-floor was not required. Impeccable context failed because its engine cache was unavailable; fallback was announced and DESIGN.md read. Detector/storage engine unavailable; no retry.

Files read for context by frontend (full unless noted): `AGENTS.md`, `frontend/AGENTS.md`, both skill indexes and the references above (`audit.md` and combined instruction output truncated), `DESIGN.md`, `docs/design/family-finance-design.html` (targeted responsive/accounts excerpts), `package.json`, `frontend/package.json`, `scripts/verify-accounts-ui.mjs` (excerpt), `docs/verification/issue-144-focus-report.md`, `frontend/src/app/features/accounts/accounts.spec.ts` (excerpts), `frontend/src/app/features/accounts/accounts.ts` (excerpts), `frontend/src/app/features/accounts/accounts.html` (excerpt), `frontend/src/app/features/accounts/account.model.ts`, `frontend/src/app/core/session-state.ts`, `frontend/src/app/core/workspace.ts`, `frontend/src/app/core/api-types.ts`, `frontend/src/app/core/i18n/localization.ts`, `frontend/src/app/core/api-transport.ts`, `frontend/src/app/app.ts` (startup excerpts). Initial instructions and issue descriptions also inherited from parent, distinct from these tool reads.

Context discovery: `npm run context:files -- frontend/src/app/features/accounts/accounts.html dependents 1 20` initially failed without `ts-morph`; after dependency installation it returned `accounts.ts`, no truncation, warnings only for ungenerated backend Prisma imports. Targeted account/model/session/localization searches supplied fixture contracts. Context expansion: core API/session/workspace/app startup files were read to build a faithful isolated API fixture; package scripts and existing verification report/runner were read to reuse project verification conventions. No backend implementation read or changed.

Root orchestrator `/root` supplied this execution record: model, reasoning, tokens and complete task timing unavailable. Root read `AGENTS.md`, `frontend/AGENTS.md`, `package.json`, `.agents/skills/angular-developer/SKILL.md` in full; `.agents/skills/impeccable/SKILL.md` in truncated combined output; and the audit script in full. Root applied `skill://plugin_connector_1p_c5b7d5df5d7081918f2c4be5a633ed5d/cloud-environment-runtime/SKILL.md` and its repositories reference for runtime/repository handling. Root used direct issue paths and configuration discovery, with no broad source reading or context expansion. Root coordinated the specialist and reviewed the deliverables.
