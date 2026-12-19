# Project map

Paths are relative to the repository root.

## Repository

- `backend/` — NestJS API, Cloudflare Worker and D1.
- `frontend/` — Angular client.
- `docs/` — contracts in `docs/api/` and `docs/database/`, rules in `docs/finance/`, UI specs
  and examples in `docs/ui/` and `docs/design/`, evidence in `docs/verification/`.
- `scripts/` — context graph, focused verification scripts and historical trials. `verify:auth` covers browser auth flows. `verify:access` runs migration-backed Worker auth and household checks.
- `.github/workflows/` — Prisma CI and security checks. `.github/security/` — isolated security lint configuration. `.github/dependabot.yml` — dependency updates. Root Wrangler configs cover deployment and migrations.

## Agents

- `.codex/agents/backend.toml` — implements NestJS backend features, API endpoints and business logic.
- `.codex/agents/critical_reviewer.toml` — independently reviews high-risk changes.
- `.codex/agents/database.toml` — implements database schema, migrations, queries and data integrity changes.
- `.codex/agents/documentation.toml` — maintains routine documentation and this project map.
- `.codex/agents/frontend.toml` — implements Angular features, user interfaces and client-side behavior.
- `.codex/agents/reviewer.toml` — reviews changes for correctness, security, integration risks and maintainability.
- `.codex/agents/security_reviewer.toml` — conducts independent defensive security reviews.
- `.codex/agents/tester.toml` — runs routine read-only validation, reproductions and diff triage.

## Skills

- `.agents/skills/` — local skills for Angular, NestJS and frontend design work.

## Backend

- `backend/src/main.ts` and `backend/src/worker.ts` — server and Worker entry points.
- `backend/src/app.module.ts` and `backend/src/worker.module.ts` — module wiring.
- `backend/migrations/` — D1 SQL changes, including `0015_email_verification.sql`. `backend/prisma/` — Prisma schema.
- `backend/cloudflare/` — optional package shim. `backend/test/` — end-to-end tests.
  Unit specs sit beside source files.

### Domains

- `backend/src/accounts/` — account API and storage.
- `backend/src/auth/` — email-code registration and verification, sign-in, password recovery, sessions and API guards. Migration `0015` supports verification challenges and password-change session revocation.
- `backend/src/categories/` — transaction categories.
- `backend/src/database/` — database bindings and Prisma service.
- `backend/src/decisions/` — category selection rules.
- `backend/src/feedback/` — GitHub feedback and screenshots.
- `backend/src/finance/` — money, exchange rates and calendar logic.
- `backend/src/households/` — household API and access control.
- `backend/src/imports/` — extraction and import review.
- `backend/src/plans/` — financial plans.
- `backend/src/reports/` — financial reports.
- `backend/src/reserves/` — reserve management.
- `backend/src/transactions/` — postings, refunds and CSV export.
- `backend/src/validation/` — request DTO validation.
- `backend/src/workspace/` — workspace logic.

## Frontend

- `frontend/src/app/app.routes.ts`, `frontend/src/app/app.config.ts` and `frontend/src/app/app.ts` — routes, providers and shell.
- `frontend/src/app/core/` — API types and transport, session and workspace.
- `frontend/src/app/core/i18n/` — localization.
- `frontend/src/app/shared/` — reusable code.
- `frontend/src/app/shared/ui/` — shared UI components.
- `frontend/src/app/shared/formatters/` — display formatting.
- `frontend/public/` — static assets. `frontend/tests/` — viewport checks. Unit specs sit beside source.

### Features

- `frontend/src/app/features/accounts/` — account list and forms.
- `frontend/src/app/features/auth/` — email-code registration, sign-in, verification and password-recovery panel.
- `frontend/src/app/features/budgets/` — budget screen.
- `frontend/src/app/features/categories/` — category management.
- `frontend/src/app/features/feedback/` — feedback form.
- `frontend/src/app/features/finance/` — finance overview.
- `frontend/src/app/features/import-review/` — imported data review.
- `frontend/src/app/features/reserves/` — reserve management.
- `frontend/src/app/features/settings/` — app settings.
- `frontend/src/app/features/transactions/` — transaction screen.
