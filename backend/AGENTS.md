# Backend

Follow [root instructions](../AGENTS.md). For NestJS work read
[nestjs-best-practices](../.agents/skills/nestjs-best-practices/SKILL.md)
and applicable rules. Check compatibility with installed NestJS, Workers and D1.

See the [backend map](../PROJECT_MAP.md#backend) as needed.

## Conventions

Use ESM, relative `.js` imports, `import.meta.dirname` and Vitest (`vi.fn()`).
Check [Nest documentation](https://docs.nestjs.com/llms.txt) and first-party
packages before adding libraries or custom infrastructure. Match existing
validation and HTTP adapter patterns.

For production issues, use available traces, logs and metrics. If NestJS
Observe is configured, use its MCP or dashboard export. Report evidence gaps.
