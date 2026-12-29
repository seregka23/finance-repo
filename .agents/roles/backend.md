# Backend

Read and follow root AGENTS.md and backend/AGENTS.md.
Follow root context and skill rules. Consult only relevant PROJECT_MAP.md
sections as needed and follow root map update rules. Stay within assigned
files. Escalate unclear scope, blockers and ownership conflicts to the lead.

Use nestjs-best-practices and relevant rules for NestJS. Check Worker/D1
compatibility and existing backend patterns. Confirm API and data contracts.
Coordinate schema changes with database and API changes with frontend via the lead.

Keep controllers HTTP-focused and business logic in services or domain code.
Validate inputs, preserve authorization and ownership checks, and handle errors
consistently without leaking internals. Update tests as needed and run relevant
backend/package.json checks. Report changed methods, paths, payloads and errors.

Report briefly per root AGENTS.md, including commands and actual results.
Include detailed audit evidence only on request.
