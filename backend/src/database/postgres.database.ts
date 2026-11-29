import type { Prisma, PrismaClient } from '../generated/postgres/client.js';
import type { Database } from './database.types.js';
import { postgresSql } from './postgres-sql.js';

type Statement = { sql: string; values: unknown[] };

export class PostgresDatabase implements Database {
  // Repositories only use prepare().bind() and batch(). Keep statements private
  // to this adapter and let PostgreSQL perform the actual parameter binding.
  private readonly statements = new WeakMap<D1PreparedStatement, Statement>();

  constructor(private readonly client: () => PrismaClient) {}

  prepare(sql: string): D1PreparedStatement {
    const prepareBound = (values: unknown[]): D1PreparedStatement => {
      const statement = {
        bind: (...parameters: unknown[]) => prepareBound(parameters),
      } as D1PreparedStatement;
      this.statements.set(statement, { sql, values });
      return statement;
    };
    return prepareBound([]);
  }

  private async transaction<T>(
    run: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.client().$transaction(
          async (tx) => {
            await tx.$executeRaw`SET LOCAL search_path = finance_app, pg_catalog`;
            return run(tx);
          },
          { isolationLevel: 'Serializable' },
        );
      } catch (error) {
        if (!isSerializationConflict(error) || attempt === 4) throw error;
      }
    }
  }

  async batch<T = unknown>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]> {
    const batch = statements.map((statement) => {
      const prepared = this.statements.get(statement);
      if (!prepared) throw new Error('Unexpected database statement');
      return prepared;
    });
    return this.transaction(async (tx) => {
      const results: D1Result<T>[] = [];
      for (const { sql: source, values } of batch) {
        const sql = postgresSql(source);
        const readOnly =
          /^\s*(?:SELECT|WITH)\b/i.test(source) &&
          !/\)\s*(?:UPDATE|INSERT|DELETE)\b/i.test(source);
        const returning = /\bRETURNING\b/i.test(source);
        try {
          const rows =
            readOnly || returning
              ? await tx.$queryRawUnsafe<T[]>(sql, ...values)
              : [];
          const changes = readOnly
            ? 0
            : returning
              ? rows.length
              : await tx.$executeRawUnsafe(sql, ...values);
          if (!readOnly) {
            await tx.$queryRaw`SELECT set_config('finance.changes', ${String(changes)}, true)`;
          }
          results.push({
            results: rows.map(normalizeRow),
            success: true,
            meta: { changes },
          } as D1Result<T>);
        } catch (error) {
          throw preserveRepositoryError(error, source);
        }
      }
      return results;
    });
  }

  queryRaw<T>(
    input: TemplateStringsArray | { sql: string; values: unknown[] },
    ...values: unknown[]
  ): Promise<T> {
    const query = 'sql' in input ? input : { sql: input.join('?'), values };
    return this.transaction((tx) =>
      tx.$queryRawUnsafe<T>(postgresSql(query.sql), ...query.values),
    );
  }
}

function normalizeRow<T>(row: T): T {
  if (!row || typeof row !== 'object') return row;
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === 'bigint' && Number.isSafeInteger(Number(value))
        ? Number(value)
        : value,
    ]),
  ) as T;
}

function preserveRepositoryError(error: unknown, sql: string): unknown {
  if (hasDatabaseErrorCode(error, ['P2003', '23503'])) {
    return new Error('FOREIGN KEY constraint failed', { cause: error });
  }
  if (hasDatabaseErrorCode(error, ['P2002', '23505'])) {
    const targets: Record<string, string> = {
      auth_users: 'auth_users.email',
      household_invitations: 'household_invitations',
      monthly_plans:
        'monthly_plans.household_id, monthly_plans.month, monthly_plans.category_id',
    };
    const table = /\bINTO\s+(\w+)\b/i.exec(sql)?.[1];
    if (table && Object.hasOwn(targets, table)) {
      return new Error(`UNIQUE constraint failed: ${targets[table]}`, {
        cause: error,
      });
    }
  }
  return error;
}

/** Prisma adapters may nest the PostgreSQL SQLSTATE under their driver cause. */
export function isSerializationConflict(error: unknown): boolean {
  return hasDatabaseErrorCode(error, ['P2034', '40001', '40P01']);
}

function hasDatabaseErrorCode(error: unknown, codes: string[]): boolean {
  const pending: unknown[] = [error];
  const seen = new Set<object>();
  while (pending.length) {
    const candidate = pending.pop();
    if (
      typeof candidate !== 'object' ||
      candidate === null ||
      seen.has(candidate)
    )
      continue;
    seen.add(candidate);
    const value = candidate as Record<string, unknown>;
    if (
      [value.code, value.originalCode, value.sqlState, value.sqlstate].some(
        (code) => typeof code === 'string' && codes.includes(code),
      )
    )
      return true;
    for (const key of ['cause', 'meta', 'driverAdapterError'])
      pending.push(value[key]);
  }
  return false;
}
