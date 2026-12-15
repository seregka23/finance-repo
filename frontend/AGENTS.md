# Frontend

Follow [root instructions](../AGENTS.md) for Angular skills and references.

See the [frontend map](../PROJECT_MAP.md#frontend) as needed.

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
