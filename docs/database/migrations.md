# D1 migration and recovery guide

## Creating migrations

Use versioned SQL files with Wrangler's native migration workflow so D1 records
which files have been applied. Keep released migration files immutable. Do not
run an applied file manually, erase migration history, or use automatic schema
synchronization to conceal drift.

Make changes additive where practical. Preserve existing records and constraints
unless an approved data transformation requires otherwise. Keep schema changes
and the Worker version that depends on them compatible during rollout. Document
any period when old and new Worker versions cannot safely use the same schema.

## Local checks

From the repository root, install dependencies and run both checks.

```sh
npm ci
npm run verify:schema
npm run verify:local
```

These verification commands use disposable local databases and do not migrate
the regular local store or a remote database. To apply migrations to the actual
local Worker database, run the following command.

```sh
npm run db:migrate:local
```

Before copying a local backup, stop processes using the database and copy the
full persistence directory, including SQLite sidecar files.

## Staging and remote rollout

Before applying a remote migration, complete these checks.

1. Review the SQL, target account, database and Wrangler environment. Confirm
   the binding points to the intended database.
2. Inspect migration history and the current schema. Resolve unexpected drift
   before applying anything.
3. Rehearse the migration with representative data in isolated staging. Check
   affected queries, constraints, record counts and `PRAGMA foreign_key_check`.
4. Make a recoverable D1 Time Travel bookmark or suitable backup and confirm the
   recovery procedure for the target.
5. Deploy and migrate in the order required by the compatibility window. This
   command targets the test environment.

   ```sh
   npx wrangler d1 migrations apply DB --env test --remote
   ```

6. Verify migration history, application health and affected records before
   reopening writes or moving traffic to the new version.

Production migrations require explicit authorization and real production
configuration. A Worker deployment does not apply D1 migrations. Keep readers
and writers on a Worker version compatible with the current schema. For authentication schema changes, configure and verify mail delivery and follow the additional account
preflight and rollout safeguards in [authentication rollout](../authentication.md).

## Failure and recovery

If a migration or application fails, inspect D1 migration history and schema
before retrying. Do not assume a failed command left the database unchanged.
Keep the application on a version compatible with the observed schema while
investigating.

Prefer a reviewed forward migration to correct a schema defect. Do not drop
tables, recreate them or delete migration history as a routine rollback. Once
records have been written, those actions can destroy data. Rolling back Worker
code does not roll back D1 schema or data, and may make the Worker incompatible
with the current schema.

If forward correction cannot preserve integrity, use the agreed backup or Time
Travel recovery procedure for that database. Reconcile writes made after the
recovery point before reopening access. Verify the restored schema, migration
history and application behavior before resuming normal traffic.
