# Frontend

Follow [root instructions](../AGENTS.md) for Angular skills and references.

## Map

- `src/app/app.routes.ts`, `app.config.ts` and `app.ts` — routes, providers and shell.
- `src/app/core/` — API types and transport, session, workspace and `i18n/`.
- `src/app/shared/` — reusable `ui/` and `formatters/`.
- `public/` — static assets. `tests/` — viewport checks. Unit specs sit beside source.

### `src/app/features/`

- `accounts/` — account list and forms.
- `auth/` — authentication panel.
- `budgets/` — budget screen.
- `categories/` — category management.
- `feedback/` — feedback form.
- `finance/` — finance overview.
- `import-review/` — imported data review.
- `reserves/` — reserve management.
- `settings/` — app settings.
- `transactions/` — transaction screen.

## UI work

Apply [Impeccable](../.agents/skills/impeccable/SKILL.md) and relevant references
alongside Angular guidance. Once per session from the root, substitute the
affected file or route in
`.agents/skills/impeccable/scripts/impeccable context --target '<path>'`.
If unavailable, follow the skill fallback and read design context directly.

Read [DESIGN.md](../DESIGN.md) and follow the [HTML template](../docs/design/family-finance-design.html)
for visuals and responsive layout. Use real requirements and API contracts
for behavior. Never ship demo data, calculations or scripts. Pass AXE and
WCAG AA, including focus, contrast and ARIA.

## Angular and TypeScript

- Use strict typing and inference. Prefer `unknown` over `any`.
- Keep components small and standalone. Omit default `standalone: true` and
  explicit OnPush. Lazy-load features. Use `host` instead of host decorators.
- Use `input()`, `output()` and `model()` for two-way binding. Keep state
  in signals, derive with `computed()`, synchronize with `linkedSignal()`.
  Keep transformations pure. Use `set` or `update`, never `mutate`.
- Prefer Signal Forms for new forms, then Reactive Forms.
- Prefer short inline templates. Resolve external templates and styles relative
  to component TS. Use native control flow, class/style bindings and async
  pipe. Import individual directives and pipes. Avoid CommonModule, ngClass,
  ngStyle, complex expressions and assumed globals.
- Use NgOptimizedImage for static images except inline base64.
- Keep services focused. Prefer `@Service` for new root singletons, otherwise
  use `providedIn: 'root'`. Use `inject()` for dependencies.
