# Supabase PostgreSQL

The Supabase configuration serves the established Angular app and NestJS API
from `worker-postgres.ts`. Supabase hosts the PostgreSQL database. NestJS
continues to manage existing user accounts, password hashes, sessions, and
household membership.

The PostgreSQL worker supplies the Prisma PostgreSQL driver to
`PrismaService`. Compound writes through the service run in a serializable
Prisma transaction. PostgreSQL constraints and triggers
verify ledger, audit, membership, and idempotency invariants before commit.
Serialization failures and deadlocks restart the entire database batch.

The default Cloudflare deployment still uses `wrangler.jsonc` and D1. The
separate Supabase configuration can be tested before redirecting any traffic.

## Local verification

Use Node.js 24 and a disposable PostgreSQL 17 server. Create an empty database
named `finance_supabase_verify` and use a local login that can create the
schema and a temporary login role. The test creates the schema, runs the SQL
checks, starts the local Worker with the temporary login, exercises the API,
and removes the temporary login. Recreate the database before repeating the
test.

```sh
npm ci
npm run build
FINANCE_POSTGRES_TEST_URL=postgresql://postgres:local-password@127.0.0.1:5432/finance_supabase_verify \
  node scripts/verify-postgres.mjs
```

For a longer development session, initialize a separate local development
database using `psql -v ON_ERROR_STOP=1 -f backend/postgres/migrations/0001_initial.sql`.
Put `SUPABASE_DATABASE_URL` in a local, ignored secrets file and run
`npx wrangler dev --config wrangler.supabase.jsonc --local --env-file <file>`.
The connection URL fallback is enabled for the local environment.

## Hosted rehearsal

1. Use a separate Supabase project for rehearsal. Apply
   [the initial PostgreSQL migration](../../backend/postgres/migrations/0001_initial.sql)
   as the schema owner. Run the migration as a single file so DDL and its
   privilege changes commit together. Prisma generates the client from the
   model schema. Versioned SQL owns the database constraints and triggers.
2. Create a dedicated PostgreSQL login for the Worker and keep its
   password in a secrets manager. Grant access as the schema owner. Substitute
   the actual login for `finance_runtime`.

   ```sql
   GRANT USAGE ON SCHEMA finance_app TO finance_runtime;
   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA finance_app
     TO finance_runtime;
   GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA finance_app TO finance_runtime;
   ```

   Include grants for new objects in later migrations. Keep `finance_app`
   outside the Supabase Data API exposed schema list.

3. Configure Cloudflare Hyperdrive with the dedicated database login. Follow
   the [Supabase integration guide](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/supabase/).
   Disable Hyperdrive query caching for this application so balance and
   authorization checks see fresh reads.
4. In a deployment configuration based on `wrangler.supabase.jsonc`, set an
   environment-specific Worker name, set `vars.APP_ENVIRONMENT` to `test`,
   set `vars.INFRASTRUCTURE_PROBE_ENABLED` to `false`, and add the
   environment-specific Hyperdrive ID. Keep database credentials in
   Hyperdrive.

   ```jsonc
   "hyperdrive": [
     { "binding": "FINANCE_POSTGRES", "id": "<rehearsal-hyperdrive-id>" }
   ]
   ```

5. Build with `npm run build`. Use `npx wrangler deploy --config <file> --dry-run`
   to inspect the bundle. Deploy the separate Worker with
   `npx wrangler deploy --config <file>` and route only the rehearsal hostname
   to it. Validate registration, sign-in, household isolation, expenses,
   transfers, refunds, reserves, imports, plans, and reports before cutover.

## Existing data and cutover

Applying the PostgreSQL schema creates an empty database. Existing D1 data
requires a separate, rehearsed copy. Use a consistent D1 snapshot taken while
writes are paused. Export D1 with its schema and data, then materialize the
trusted SQL export as a local SQLite database in a private directory outside
the repository. The snapshot contains password hashes, session digests, and
financial records.

```sh
umask 077
sqlite3 -bail snapshot.sqlite < d1-export.sql
node scripts/copy-d1-to-postgres.mjs snapshot.sqlite
```

Set `FINANCE_POSTGRES_IMPORT_URL` from your secrets manager before running the
copy. Use the schema owner on the empty, migrated PostgreSQL database. The
script preserves the persisted application rows, including sessions, compares
every copied column, and rolls back if the schema, constraints, or data differ.
Reconcile financial totals per account and currency and sample audit and
receipt histories before moving traffic. Keep the snapshot protected and
follow your project's retention rules.

Switch the application route after the copy and reconciliation pass. Define
how writes accepted by PostgreSQL would be recovered before switching traffic
back to D1. A route rollback alone would leave those writes in PostgreSQL.
