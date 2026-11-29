import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const url = new URL(
  process.env.FINANCE_POSTGRES_TEST_URL ||
    "postgresql://127.0.0.1/finance_supabase_verify",
);
assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
assert.ok(
  ["127.0.0.1", "localhost"].includes(url.hostname),
  "Use a disposable local database",
);
assert.equal(
  url.pathname,
  "/finance_supabase_verify",
  "Use the dedicated verification database",
);
assert.equal(url.search, "", "Use a plain local connection URL");
const root = new URL("../", import.meta.url);
const requireBackend = createRequire(new URL("backend/package.json", root));
const { Client } = requireBackend("pg");
const database = new Client({ connectionString: url.href });

const probe = createServer();
await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
const { port } = probe.address();
await new Promise((resolve) => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const temporary = await mkdtemp(join(tmpdir(), "finance-postgres-verify-"));
const copiedUser = {
  email: "copied-user@example.invalid",
  password: "D1-fixture-password-2026!",
};

let worker;
let runtimeRole;
let log = "";

try {
  await database.connect();
  const schema = await database.query(
    "SELECT to_regnamespace('finance_app') AS schema",
  );
  assert.equal(
    schema.rows[0].schema,
    null,
    "Recreate the disposable database before a verification run",
  );
  const migration = await readFile(
    new URL("backend/postgres/migrations/0001_initial.sql", root),
    "utf8",
  );
  await database.query(migration);
  const verifySchema = await readFile(
    new URL("backend/postgres/verify-initial.sql", root),
    "utf8",
  );
  await database.query(verifySchema);
  await verifyD1Copy();
  const workerUser = `finance_fixture_${randomUUID().replaceAll("-", "")}`;
  const workerPassword = randomUUID();
  await database.query(
    `CREATE ROLE ${workerUser} LOGIN PASSWORD '${workerPassword}'`,
  );
  runtimeRole = workerUser;
  await database.query(`
    GRANT USAGE ON SCHEMA finance_app TO ${workerUser};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA finance_app TO ${workerUser};
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA finance_app TO ${workerUser};
  `);
  const workerUrl = new URL(url);
  workerUrl.username = workerUser;
  workerUrl.password = workerPassword;
  await writeFile(
    join(temporary, "vars"),
    `SUPABASE_DATABASE_URL=${workerUrl.href}\n`,
    { mode: 0o600 },
  );
  worker = spawn(
    process.execPath,
    [
      fileURLToPath(new URL("node_modules/wrangler/bin/wrangler.js", root)),
      "dev",
      "--config",
      "wrangler.supabase.jsonc",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--env-file",
      join(temporary, "vars"),
      "--persist-to",
      join(temporary, "state"),
    ],
    {
      cwd: fileURLToPath(root),
      detached: process.platform !== "win32",
      env: {
        PATH: process.env.PATH,
        CI: "1",
        NO_COLOR: "1",
        WRANGLER_SEND_METRICS: "false",
        XDG_CONFIG_HOME: temporary,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  for (const stream of [worker.stdout, worker.stderr]) {
    stream.on("data", (chunk) => {
      log = (log + chunk).slice(-12000);
    });
  }
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline && !log.includes("Ready on")) {
    assert.equal(worker.exitCode, null, log);
    await delay(100);
  }
  assert.match(log, /Ready on/, "Local Worker failed to start");
  await verify();
} catch (error) {
  if (log) console.error(log);
  throw error;
} finally {
  if (worker && worker.exitCode === null && worker.signalCode === null) {
    process.kill(
      process.platform === "win32" ? worker.pid : -worker.pid,
      "SIGTERM",
    );
    await new Promise((resolve) => worker.once("exit", resolve));
  }
  try {
    if (runtimeRole) {
      await database.query(
        `DROP OWNED BY ${runtimeRole}; DROP ROLE ${runtimeRole};`,
      );
    }
  } finally {
    await database.end();
    await rm(temporary, { recursive: true, force: true });
  }
}

async function verify() {
  const credentials = {
    email: `${randomUUID()}@example.invalid`,
    password: "Fixture-password-2026!",
  };

  let cookie;
  async function request(
    path,
    status,
    { body, key, method = body ? "POST" : "GET", authenticated = true } = {},
  ) {
    const response = await fetch(origin + path, {
      method,
      headers: {
        Origin: origin,
        ...(body && { "Content-Type": "application/json" }),
        ...(key && { "Idempotency-Key": key }),
        ...(authenticated && cookie && { Cookie: cookie }),
      },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(
      response.status,
      status,
      `${method} ${path} ${JSON.stringify(data)}`,
    );
    const header = response.headers.get("set-cookie");
    if (header) cookie = header.split(";")[0];
    return data;
  }
  await request("/api/health", 200);
  await request("/api/v1/auth/login", 200, {
    body: copiedUser,
    authenticated: false,
  });
  const copied = await request("/api/v1/households/copy-household", 200);
  assert.equal(copied.name, "D1 fixture");
  console.log(
    "Verified copied user can sign in and access the copied household",
  );
  await request("/api/v1/auth/register", 201, {
    body: credentials,
    authenticated: false,
  });
  await request("/api/v1/auth/login", 200, {
    body: credentials,
    authenticated: false,
  });
  await request("/api/v1/households/copy-household", 404);
  const household = await request("/api/v1/households", 201, {
    body: { name: "Rehearsal" },
  });
  const base = `/api/v1/households/${household.id}`;
  const category = await request(base + "/categories", 201, {
    body: { name: "Groceries", type: "expense" },
  });
  const createAccount = (name, openingBalanceMinor) =>
    request(base + "/accounts", 201, {
      body: {
        name,
        type: "cash",
        currency: "RSD",
        ownerMemberId: null,
        designation: "personal",
        openingBalanceMinor,
        openingDate: "2026-01-01",
      },
    });
  const [originAccount, targetAccount] = [
    await createAccount("Source", "100000"),
    await createAccount("Target", "0"),
  ];

  const transactionPath = base + "/transactions";
  const expense = {
    type: "expense",
    transactionDate: "2026-01-02",
    accountId: originAccount.id,
    categoryId: category.id,
    amountMinor: "10000",
    currency: "RSD",
    exchangeRate: null,
    exchangeRateSource: null,
    merchant: null,
    note: null,
  };
  const key = randomUUID();
  const purchase = await request(transactionPath, 201, { body: expense, key });
  console.log("Expense posted");
  const repeated = await request(transactionPath, 201, { body: expense, key });
  assert.equal(repeated.id, purchase.id);

  const transferInput = {
    type: "transfer",
    transactionDate: "2026-01-03",
    fromAccountId: originAccount.id,
    toAccountId: targetAccount.id,
    debitCurrency: "RSD",
    debitAmountMinor: "50000",
    creditCurrency: "RSD",
    creditAmountMinor: "50000",
    fee: { amountMinor: "1000", categoryId: category.id },
    merchant: null,
    note: null,
  };
  const transfer = await request(transactionPath, 201, {
    key: randomUUID(),
    body: transferInput,
  });
  console.log("Transfer posted");
  const refundInput = {
    type: "refund",
    transactionDate: "2026-01-04",
    purchaseTransactionId: purchase.id,
    accountId: originAccount.id,
    amountMinor: "5000",
    merchant: null,
    note: null,
  };
  const refund = await request(transactionPath, 201, {
    key: randomUUID(),
    body: refundInput,
  });
  console.log("Refund posted");

  assert.equal(
    (await request(base + "/accounts/" + originAccount.id, 200)).balanceMinor,
    "44000",
  );
  assert.equal(
    (await request(base + "/accounts/" + targetAccount.id, 200)).balanceMinor,
    "50000",
  );
  console.log("Verified balances");

  // Suppress a ledger write after the transaction and detail have been inserted.
  // The database postcondition must reject the operation and undo the prior writes.
  await database.query(`
  CREATE FUNCTION finance_app.fixture_skip_movement() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RETURN NULL; END $$;
  CREATE TRIGGER fixture_skip_movement BEFORE INSERT ON finance_app.account_movements
  FOR EACH ROW WHEN (NEW.amount_minor = -12345)
  EXECUTE FUNCTION finance_app.fixture_skip_movement();
`);
  const rollbackError = await request(transactionPath, 503, {
    body: { ...expense, amountMinor: "12345" },
    key: randomUUID(),
  });
  assert.equal(rollbackError.error.code, "DATABASE_UNAVAILABLE");
  const { rows } = await database.query(
    `SELECT count(*)::int AS count FROM finance_app.posting_details
   WHERE household_id = $1 AND amount_minor = 12345`,
    [household.id],
  );
  assert.equal(rows[0].count, 0);
  assert.equal(
    (await request(base + "/accounts/" + originAccount.id, 200)).balanceMinor,
    "44000",
  );
  console.log("Verified rollback after a suppressed ledger write");

  const patch = (record, body) =>
    request(`${transactionPath}/${record.id}`, 200, {
      method: "PATCH",
      body: { ...body, version: record.version },
    });
  const voidRecord = (record) =>
    request(`${transactionPath}/${record.id}/void`, 200, {
      body: { version: record.version },
    });
  const updatedTransfer = await patch(transfer, {
    ...transferInput,
    debitAmountMinor: "30000",
    creditAmountMinor: "30000",
    fee: null,
  });
  const updatedRefund = await patch(refund, {
    ...refundInput,
    amountMinor: "7000",
  });
  await voidRecord(updatedTransfer);
  await voidRecord(updatedRefund);
  assert.equal(
    (await request(base + "/accounts/" + originAccount.id, 200)).balanceMinor,
    "90000",
  );
  assert.equal(
    (await request(base + "/accounts/" + targetAccount.id, 200)).balanceMinor,
    "0",
  );
  const report = await request(base + "/reports/monthly?month=2026-01", 200);
  assert.equal(report.totals.expenseMinor, "10000");
  console.log("Verified transfer/refund edits, voids and monthly reports");

  const plan = {
    month: "2026-01",
    categoryId: category.id,
    limitMinor: "100000",
  };
  await request(base + "/plans", 201, { body: plan });
  await request(base + "/plans", 409, { body: plan });
  console.log("Verified duplicate monthly plan conflict");

  const draft = randomUUID();
  await database.query(
    `INSERT INTO finance_app.import_drafts
     (id, household_id, author_member_id, source_type, source_hash, extracted_fields_json, created_at, updated_at)
     SELECT $1, household_id, id, 'image', $1, $2, 'now', 'now'
     FROM finance_app.household_members WHERE household_id=$3 AND role='owner'`,
    [
      draft,
      JSON.stringify({
        sourceLabel: "receipt",
        draft: { type: "expense", status: "posted" },
        categoryDecision: {},
        reviewFlags: [],
      }),
      household.id,
    ],
  );
  const confirmed = await request(base + `/imports/${draft}/confirm`, 200, {
    body: {
      mode: "attach",
      transactionId: purchase.id,
      items: [
        {
          name: "Milk",
          quantity: "1.5",
          unitPriceMinor: "100",
          amountMinor: "150",
        },
      ],
    },
  });
  assert.equal(confirmed.transactionId, purchase.id);
  const receipt = await database.query(
    "SELECT name, quantity, line_total_minor FROM finance_app.receipt_items WHERE import_draft_id=$1",
    [draft],
  );
  assert.deepEqual(receipt.rows, [
    { name: "Milk", quantity: "1.5", line_total_minor: "150" },
  ]);
  console.log("Verified receipt confirmation and exact receipt line values");

  const contested = await createAccount("Contested account", "100000");
  const responses = await Promise.all(
    Array.from({ length: 2 }, () =>
      fetch(origin + transactionPath, {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: cookie,
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        },
        body: JSON.stringify({
          ...expense,
          accountId: contested.id,
          amountMinor: "80000",
        }),
      }),
    ),
  );
  assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
  assert.equal(
    (await request(base + "/accounts/" + contested.id, 200)).balanceMinor,
    "20000",
  );
  console.log("Verified that concurrent requests cannot overdraw an account");
}

async function verifyD1Copy() {
  const snapshot = join(temporary, "d1-fixture.sqlite");
  const sqlite = new DatabaseSync(snapshot);
  try {
    const migrations = new URL("backend/migrations/", root);
    for (const name of (await readdir(migrations)).sort()) {
      if (name.endsWith(".sql")) {
        sqlite.exec(await readFile(new URL(name, migrations), "utf8"));
      }
    }
    sqlite.exec(`
      INSERT INTO households(id, name, created_at, updated_at)
        VALUES ('copy-household', 'D1 fixture', 'now', 'now');
      INSERT INTO household_members(id, household_id, identity_subject, email, role, status, created_at, updated_at)
        VALUES ('copy-member', 'copy-household', 'user:copy-user', 'copied-user@example.invalid', 'owner', 'active', 'now', 'now');
      INSERT INTO accounts(id, household_id, name, type, currency, designation, created_at, updated_at)
        VALUES ('copy-account', 'copy-household', 'Cash', 'cash', 'RSD', 'personal', 'now', 'now');
      INSERT INTO account_movements(id, household_id, account_id, type, movement_date, amount_minor, currency, created_at)
        VALUES ('copy-opening', 'copy-household', 'copy-account', 'opening_balance', '2026-01-01', 9007199254740991, 'RSD', 'now');
    `);
    const salt = randomBytes(16);
    const hash = scryptSync(copiedUser.password, salt, 32, {
      N: 16384,
      r: 8,
      p: 5,
      maxmem: 33554432,
    });
    sqlite
      .prepare(
        `INSERT INTO auth_users (id, email, password_algorithm, password_salt, password_hash, created_at)
                    VALUES ('copy-user', ?, 'scrypt-16384-8-5-v1', ?, ?, 100)`,
      )
      .run(copiedUser.email, salt.toString("hex"), hash.toString("hex"));
  } finally {
    sqlite.close();
  }
  const copy = () =>
    promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL("scripts/copy-d1-to-postgres.mjs", root)),
        snapshot,
      ],
      { env: { FINANCE_POSTGRES_IMPORT_URL: url.href } },
    );
  await copy();
  const { rows } = await database.query(
    "SELECT amount_minor FROM finance_app.account_movements WHERE id='copy-opening'",
  );
  assert.equal(rows[0].amount_minor, "9007199254740991");
  await assert.rejects(copy(), /Target transaction rolled back/);
  console.log("Verified exact D1 snapshot copy and populated target rejection");
}
