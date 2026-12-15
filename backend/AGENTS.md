# Backend

Follow [root instructions](../AGENTS.md). For NestJS work read
[nestjs-best-practices](../.agents/skills/nestjs-best-practices/SKILL.md)
and applicable rules. Check compatibility with installed NestJS, Workers and D1.

## Map

- `src/main.ts` and `src/worker.ts` — server and Worker entry points.
- `src/app.module.ts` and `src/worker.module.ts` — module wiring.
- `migrations/` — D1 SQL changes. `prisma/` — Prisma schema.
- `cloudflare/` — optional package shim. `test/` — end-to-end tests.
  Unit specs sit beside source files.

### `src/`

- `accounts/` — account API and storage.
- `auth/` — authentication and API guards.
- `categories/` — transaction categories.
- `database/` — database bindings and Prisma service.
- `decisions/` — category selection rules.
- `feedback/` — GitHub feedback and screenshots.
- `finance/` — money, exchange rates and calendar logic.
- `households/` — household API and access control.
- `imports/` — extraction and import review.
- `plans/` — financial plans.
- `reports/` — financial reports.
- `reserves/` — reserve management.
- `transactions/` — postings, refunds and CSV export.
- `validation/` — request DTO validation.
- `workspace/` — workspace logic.

## Conventions

Use ESM, relative `.js` imports, `import.meta.dirname` and Vitest (`vi.fn()`).
Check [Nest documentation](https://docs.nestjs.com/llms.txt) and first-party
packages before adding libraries or custom infrastructure. Match existing
validation and HTTP adapter patterns.

For production issues, use available traces, logs and metrics. If NestJS
Observe is configured, use its MCP or dashboard export. Report evidence gaps.
