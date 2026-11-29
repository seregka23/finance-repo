import { isDeepStrictEqual } from "node:util";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";

const [sourcePath] = process.argv.slice(2);
const connectionString = process.env.FINANCE_POSTGRES_IMPORT_URL;
if (!sourcePath || !connectionString || process.argv.length !== 3) {
  console.error(
    "Usage: set FINANCE_POSTGRES_IMPORT_URL for an empty PostgreSQL target and run node scripts/copy-d1-to-postgres.mjs <snapshot.sqlite>",
  );
  process.exit(2);
}

const requireBackend = createRequire(
  new URL("../backend/package.json", import.meta.url),
);
const { Client } = requireBackend("pg");
const postgres = new Client({ connectionString });
const sqlite = new DatabaseSync(sourcePath, { readOnly: true });
const tables = [
  "infrastructure_probe",
  "auth_users",
  "auth_sessions",
  "auth_throttles",
  "households",
  "household_members",
  "household_invitations",
  "accounts",
  "categories",
  "monthly_plans",
  "transactions",
  "posting_requests",
  "posting_details",
  "transfer_details",
  "refund_details",
  "account_movements",
  "reserves",
  "reserve_funding_managed",
  "reserve_movements",
  "audit_events",
  "import_drafts",
  "receipt_items",
  "import_references",
  "idempotency_keys",
];
const sourceMetadataTables = new Set([
  "d1_migrations",
  "_cf_KV",
  "sqlite_sequence",
]);
const schema = "finance_app";
const identifier = (value) => '"' + value.replaceAll('"', '""') + '"';
const qualified = (name) => `${schema}.${identifier(name)}`;

function prepare(sql) {
  const statement = sqlite.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
}
function normalize(value) {
  return typeof value === "bigint" || typeof value === "number"
    ? String(value)
    : value;
}

let table = "";
let phase = "inspect source";
let transactionStarted = false;
const report = [];
try {
  sqlite.exec("BEGIN");
  const integrity = sqlite.prepare("PRAGMA quick_check").all();
  if (
    integrity.length !== 1 ||
    integrity[0].quick_check !== "ok" ||
    sqlite.prepare("PRAGMA foreign_key_check").get()
  ) {
    throw new Error("Invalid SQLite snapshot");
  }
  const sourceTables = sqlite
    .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
    .all()
    .map(({ name }) => name)
    .filter((name) => !sourceMetadataTables.has(name))
    .sort();
  if (!isDeepStrictEqual(sourceTables, [...tables].sort())) {
    throw new Error("Unexpected D1 tables");
  }

  phase = "initialize target";
  await postgres.connect();
  await postgres.query("BEGIN");
  transactionStarted = true;
  await postgres.query("SET LOCAL lock_timeout = '10s'");
  const targetTables = (
    await postgres.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema=$1 AND table_type='BASE TABLE'",
      [schema],
    )
  ).rows
    .map(({ table_name }) => table_name)
    .sort();
  if (!isDeepStrictEqual(targetTables, [...tables].sort())) {
    throw new Error("Unexpected PostgreSQL tables");
  }
  await postgres.query(
    `LOCK TABLE ${tables.map(qualified).join(", ")} IN ACCESS EXCLUSIVE MODE`,
  );
  for (table of tables) {
    const { rows } = await postgres.query(
      `SELECT 1 FROM ${qualified(table)} LIMIT 1`,
    );
    if (rows.length) throw new Error("Target database must be empty");
  }

  // These two guards check historical transitions. The snapshot already
  // contains their final states. Foreign keys and constraints remain active.
  await postgres.query(`
    ALTER TABLE finance_app.import_drafts DISABLE TRIGGER import_drafts_write_guard;
    ALTER TABLE finance_app.reserve_funding_managed DISABLE TRIGGER reserve_funding_managed_guard;
  `);

  phase = "copy and compare rows";
  for (table of tables) {
    const columns = sqlite
      .prepare(`PRAGMA table_info(${identifier(table)})`)
      .all();
    const names = columns.map(({ name }) => name);
    const targetColumns = (
      await postgres.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2",
        [schema, table],
      )
    ).rows.map(({ column_name }) => column_name);
    if (!isDeepStrictEqual(targetColumns.sort(), [...names].sort())) {
      throw new Error("Source and target have different columns");
    }
    const primaryKey = columns
      .filter(({ pk }) => pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map(({ name }) => name);
    if (!primaryKey.length) throw new Error("Missing primary key");
    const projection = names.map(identifier).join(", ");
    const select = `SELECT ${projection} FROM ${identifier(table)}`;
    // Self-referencing refund and fee rows follow their parent transactions.
    const data =
      table === "transactions"
        ? prepare(
            `WITH RECURSIVE family(id, level) AS (
          SELECT id, 0 FROM transactions WHERE parent_transaction_id IS NULL
          UNION ALL SELECT t.id, family.level + 1 FROM transactions t JOIN family
          ON t.parent_transaction_id = family.id
        ) SELECT ${names.map((name) => `t.${identifier(name)}`).join(", ")}
        FROM transactions t JOIN family ON t.id = family.id ORDER BY family.level, t.id`,
          )
        : prepare(select);

    let batch = [];
    let copied = 0;
    async function flush() {
      const values = [];
      const placeholders = batch.map(
        (row) =>
          "(" +
          names.map((name) => "$" + values.push(row[name])).join(", ") +
          ")",
      );
      await postgres.query(
        `INSERT INTO ${qualified(table)} (${projection}) VALUES ${placeholders.join(", ")}`,
        values,
      );
      copied += batch.length;
      batch = [];
    }
    for (const row of data.iterate()) {
      batch.push(row);
      if (batch.length === 100) await flush();
    }
    if (batch.length) await flush();
    const key = `ORDER BY ${primaryKey.map((name) => identifier(name) + " COLLATE binary").join(", ")}`;
    const pgKey = key.replaceAll("COLLATE binary", 'COLLATE "C"');
    const { rows: actual } = await postgres.query(
      `SELECT ${projection} FROM ${qualified(table)} ${pgKey}`,
    );
    let confirmed = 0;
    for (const expected of prepare(`${select} ${key}`).iterate()) {
      const row = actual[confirmed++];
      if (
        !row ||
        names.some(
          (name) => !Object.is(normalize(row[name]), normalize(expected[name])),
        )
      ) {
        throw new Error("Snapshot comparison failed");
      }
    }
    if (confirmed !== copied || actual.length !== copied)
      throw new Error("Snapshot row count mismatch");
    report.push({ table, rows: copied });
  }

  phase = "check restored data";
  await postgres.query(`
    ALTER TABLE finance_app.import_drafts ENABLE TRIGGER import_drafts_write_guard;
    ALTER TABLE finance_app.reserve_funding_managed ENABLE TRIGGER reserve_funding_managed_guard;
    SET CONSTRAINTS ALL IMMEDIATE;
  `);
  await postgres.query("COMMIT");
  transactionStarted = false;
  console.table(report);
} catch (error) {
  if (transactionStarted) {
    await postgres.query("ROLLBACK").catch(() => undefined);
  }
  // Driver errors can contain password hashes or financial row details.
  const code = /^[A-Z0-9]{5}$/.test(error.code ?? "") ? ` (${error.code})` : "";
  console.error(
    `Copy failed during ${phase}${table ? ` for ${table}` : ""}${code}. Target transaction rolled back.`,
  );
  process.exitCode = 1;
} finally {
  sqlite.close();
  await postgres.end();
}
