import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { expect, it } from 'vitest';
import type { Database } from '../database/database.types.js';
import { PrismaService } from '../database/prisma.service.js';
import { HouseholdAccessService } from '../households/household-access.service.js';
import { PlannedExpensesService } from './planned-expenses.service.js';

it('prevents each planned-expense write when membership is revoked before its SQL executes', async () => {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of [
    '0002_household_finance_schema.sql',
    '0003_household_access.sql',
    '0014_planned_expenses.sql',
    '0015_planned_expense_create_access.sql',
  ])
    sqlite.exec(
      readFileSync(
        new URL(`../../migrations/${file}`, import.meta.url),
        'utf8',
      ),
    );
  sqlite.exec(`
    INSERT INTO households (id,name,created_at,updated_at) VALUES ('home','Test','now','now');
    INSERT INTO household_members (id,household_id,identity_subject,role,status,created_at,updated_at)
      VALUES ('member','home','subject','member','active','now','now');
  `);

  let revokeOn = '';
  const mutations: string[] = [];
  const binding = {
    prepare(sql: string) {
      if (
        /^(INSERT|UPDATE|DELETE)\b/.test(sql) &&
        sql.includes('planned_expenses')
      ) {
        mutations.push(sql);
        if (revokeOn && sql.startsWith(revokeOn))
          sqlite.exec(
            "UPDATE household_members SET status='revoked' WHERE id='member'",
          );
      }
      const statement = sqlite.prepare(sql);
      let params: SQLInputValue[] = [];
      return {
        bind(...args: SQLInputValue[]) {
          params = args;
          return this;
        },
        async raw({ columnNames = false } = {}) {
          const columns = statement.columns().map(({ name }) => name);
          let rows;
          try {
            rows = statement.all(...params);
          } catch (error) {
            // D1 wraps SQLite errors with a binding-level message.
            throw new Error(
              `D1_ERROR: ${(error as Error).message}: SQLITE_CONSTRAINT`,
            );
          }
          const values = rows.map((row) => columns.map((name) => row[name]));
          return columnNames ? [columns, ...values] : values;
        },
        async run() {
          const result = statement.run(...params);
          return { meta: { changes: Number(result.changes) } };
        },
      };
    },
  };
  const prisma = new PrismaService(binding as unknown as D1Database);
  const access = new HouseholdAccessService(
    binding as unknown as Database,
    prisma,
  );
  const service = new PlannedExpensesService(prisma, access);
  const identity = { subject: 'subject', email: 'subject@example.invalid' };
  const body = {
    month: '2026-12',
    title: 'Original title',
    amountMinor: '9007199254740991',
  };

  try {
    const item = await service.create(identity, 'home', body);
    expect(item.amountMinor).toBe(body.amountMinor);
    const operations = [
      ['INSERT', () => service.create(identity, 'home', body)],
      [
        'UPDATE',
        () =>
          service.update(identity, 'home', item.id, {
            title: 'Changed',
            amountMinor: '1',
          }),
      ],
      ['DELETE', () => service.remove(identity, 'home', item.id)],
    ] as const;
    for (const [verb, operation] of operations) {
      revokeOn = verb;
      const previousMutations = mutations.length;
      await expect(operation()).rejects.toMatchObject({
        status: 404,
        response: { error: { code: 'HOUSEHOLD_NOT_FOUND' } },
      });
      expect(mutations.length - previousMutations).toBe(1);
      expect(
        sqlite.prepare('SELECT title FROM planned_expenses').all(),
      ).toEqual([{ title: body.title }]);
      sqlite.exec(
        "UPDATE household_members SET status='active' WHERE id='member'",
      );
    }
  } finally {
    await prisma.$disconnect();
    sqlite.close();
  }
});
