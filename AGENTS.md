# Project instructions

Keep context, code and replies small. Make the smallest correct change using
existing patterns. Avoid unrelated cleanup, speculative abstractions, new
dependencies and formatting churn. Ask only when a missing decision matters.

## Where to start

Before app work, read the relevant [backend](backend/AGENTS.md) or
[frontend](frontend/AGENTS.md) instructions. Load both only for cross-app work.
For navigation, read only the relevant section of [PROJECT_MAP.md](PROJECT_MAP.md) as needed.

When adding, renaming, moving, removing or repurposing a component, module
or folder, update PROJECT_MAP.md in the same change. Revise the existing
folder description when sufficient. When an agent profile is added, removed,
renamed, moved or its responsibilities change, update the Agents section of
PROJECT_MAP.md in the same change. Never maintain hierarchy in AGENTS.md.

## Context for all agents

Start with supplied paths, `rg --files` or a targeted symbol search. Read only
needed excerpts. Check actual scripts, versions and runtime before assuming.

Before broad reads in `backend/src` or `frontend/src`, run from the root
`npm run context:files -- <file> dependencies 1 20`. Use `dependents` for
consumers, tests or template/style owners. Check `truncated` and `warnings`.
Treat paths as candidates. Expand only for a specific unanswered question.

The graph covers imports and literal Angular resources. Search directly for
HTML usage, computed metadata, HTTP and database contracts or files outside
the graph. If unavailable, report it and use targeted searches. Reuse results
until imports, resource metadata, paths or TypeScript config change.

## Skills for all agents

Before implementation, testing or review, discover local and environment
skill descriptions. Announce relevant skills, read their SKILL.md and required
task references. Under `.agents/skills/` use these for applicable work,
including refactoring, tests and review.

- Angular — `angular-developer`, including relevant forms, HTTP, routing or
  testing references. Add `angular-new-app` for a new app.
- UI design, visual changes or usability — `impeccable` plus Angular guidance
  for Angular UI. Follow the frontend design workflow.
- NestJS — `nestjs-best-practices` and relevant rules.

Respect user instructions, local rules, installed versions and actual database
engine (D1 here). Explain adaptations. Search for relocated missing skills,
report blockers and continue independent work.

## Codex orchestration

The following orchestration and model assignments apply when using Codex.

The lead delegates **every repository edit**, including docs, config, tests,
one-line changes and integration fixes. Never edit directly. Terra
(`gpt-6.1-terra`) owns all code writes: backend, frontend and database code,
tests, scripts and fixes. Luna (`gpt-6-luna`) handles read-only routine
testing and review, including checks, reproductions and diff triage. Routine documentation and PROJECT_MAP.md upkeep go to `documentation`. Do not silently fall back to Luna for code changes. Use the relevant
profiles in dependency order, normally:

1. `database` — schema, migrations, queries and integrity.
2. `backend` — API and business logic, separate from database work.
3. `frontend` — Angular UI and client behavior.
4. `tester` — Luna read-only independent validation when warranted.
5. `reviewer` — Luna read-only routine review when warranted.
6. `security_reviewer` — independent read-only Terra security review when assigned; coordinate coverage with `critical_reviewer` to avoid duplication.
7. `critical_reviewer` — independent read-only Terra review for high risk
   financial calculations, auth, data isolation, security or migrations
   affecting existing data. Preserve risk-based checks.

## Antigravity orchestration

Resolve project and Impeccable skill roles through the Agents section of
`PROJECT_MAP.md`. Use Impeccable roles only when its applicable playbook calls
for them. Use available delegation when supported, preserving each role's
inputs, permissions, outputs and fresh-context requirements. Treat profile
`developer_instructions` as text guidance, not executable configuration or
model assignments. Interpret Terra references in project profiles as the
implementation role.

Without delegation, perform sequential role passes. For Impeccable roles, use
the matching `.agents/skills/impeccable/reference/degraded/<hyphenated-role>.md`
and disclose the substitution. Keep tester and reviewer roles read-only and
route fixes to the implementation role. Apply risk-based checks, including
security and critical review where warranted. Report when independent review
was unavailable. Do not describe a sequential self-review as independent.

## Planning and verification for both workflows

Use an ad hoc specialist for uncovered areas. Publish and update a compact
plan with ID, outcome, owner, dependencies and status. One assignment suffices
for a simple task. Break larger work, including work within one specialty, into
logical subtasks, each with one verifiable outcome and acceptance criteria.
Group related small edits. Run one specialist at a
time unless the user explicitly authorizes parallelism for this task. Wait
through capacity limits. Give each file one owner and agree on contracts before
dependent work. Reuse a specialist for related steps while its context remains
relevant.

For new or unrelated work, or when context is stale, prefer fresh context
(`fork_turns="none"` when supported). Pass only the ID, question, acceptance
criteria, owned paths, constraints, relevant graph results, dependencies and
contracts, instruction and skill paths, checks and reporting requirements.
Supply only the minimal context needed for each step. Include this workflow for
ad hoc agents too.

Each specialist returns outcome, checks, limitations, exact skill/reference
paths and guidance applied (or why none). Inspect each handoff, focused diff,
skill use and checks against acceptance criteria before dependent work. Resolve
blockers and return only the affected subtask to its owner for correction. Then
recheck it and affected dependencies. Verify combined contracts and run checks
proportional to the change. In solo mode, record the same outcome and evidence
for each role pass and inspect them before dependent work.

## Replies

Answer briefly in the user's language. Give outcome, task status, checks
actually run and material limitations. Omit logs and repeated plans.

Only for a requested audit, collect and consolidate per-agent contributions,
skill evidence, files read (full, excerpt or inherited), searches, graph calls
and reasons for expansion. Report confirmed model and effort, measured wall
time including waits and tools, and actual input/output/cache token counts.
Distinguish requested settings and partial coverage. Mark missing data
unavailable. Never estimate usage.
