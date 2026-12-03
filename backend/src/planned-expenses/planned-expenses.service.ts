import { Inject, Injectable } from '@nestjs/common';
import { apiError, unavailable } from '../auth/auth.errors.js';
import type { Identity } from '../auth/auth.types.js';
import { DATABASE } from '../database/database.tokens.js';
import type { Database } from '../database/database.types.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  householdMonthForInstant,
  validateMonth,
} from '../finance/calendar.js';
import { parseMinor, sumMinor } from '../finance/money.js';
import { Prisma } from '../generated/prisma/client.js';
import { HouseholdAccessService } from '../households/household-access.service.js';
import {
  invalid,
  notFound as householdNotFound,
} from '../households/households.errors.js';
import {
  balanceRows,
  summarizeBalances,
  type BalanceRow,
} from '../reports/reports.js';
import type {
  CreatePlannedExpenseDto,
  PlannedExpensesQueryDto,
  UpdatePlannedExpenseDto,
} from './planned-expenses.dto.js';

function expenseNotFound() {
  return apiError(
    404,
    'PLANNED_EXPENSE_NOT_FOUND',
    'Planned expense not found',
  );
}

function month(value: string) {
  try {
    return validateMonth(value);
  } catch {
    throw invalid();
  }
}

function expenseInput(input: UpdatePlannedExpenseDto) {
  const title = input.title.trim();
  if (!title || title.length > 200 || title.includes('\0')) throw invalid();
  try {
    const amount = parseMinor(input.amountMinor);
    if (amount <= 0n) throw invalid();
    return { title, amountMinor: amount.toString() };
  } catch {
    throw invalid();
  }
}

export interface PlannedExpense {
  id: string;
  month: string;
  title: string;
  amountMinor: string;
}

type SnapshotRow =
  | { section: 'access' }
  | ({ section: 'expense' } & PlannedExpense)
  | ({ section: 'balance' } & BalanceRow);

@Injectable()
export class PlannedExpensesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly prisma: PrismaService,
    private readonly access: HouseholdAccessService,
  ) {}

  async list(
    identity: Identity,
    householdId: string,
    query: PlannedExpensesQueryDto,
  ) {
    const requestedMonth =
      query.month === undefined ? undefined : month(query.month);
    const { timeZone } = await this.access.get(identity, householdId);
    const currentMonth = householdMonthForInstant(
      new Date().toISOString(),
      timeZone,
    );
    const selectedMonth = requestedMonth ?? currentMonth;
    const current = selectedMonth === currentMonth;
    let rows: SnapshotRow[];
    try {
      rows = await this.prisma.$queryRaw(Prisma.sql`
        WITH authorized AS (
          SELECT h.id FROM households h
          JOIN household_members m ON m.household_id=h.id
          WHERE h.id=${householdId} AND h.status='active'
            AND m.identity_subject=${identity.subject} AND m.status='active'
        )
        SELECT 'access' AS section,NULL AS id,NULL AS month,NULL AS title,
          NULL AS amountMinor,NULL AS currency,NULL AS kind
        FROM authorized
        UNION ALL
        SELECT 'expense',p.id,p.month,p.title,CAST(p.amount_minor AS TEXT),NULL,NULL
        FROM planned_expenses p JOIN authorized a ON a.id=p.household_id
        WHERE p.month=${selectedMonth}
        ${
          current
            ? Prisma.sql`UNION ALL
          SELECT 'balance',NULL,NULL,NULL,b.amountMinor,b.currency,b.kind
          FROM (${balanceRows(householdId, null)}) b
          WHERE b.currency='RSD' AND EXISTS(SELECT 1 FROM authorized)`
            : Prisma.empty
        }
        ORDER BY section,id
      `);
    } catch {
      throw unavailable();
    }
    if (!rows.some(({ section }) => section === 'access'))
      throw householdNotFound();

    const items: PlannedExpense[] = [];
    const balances: BalanceRow[] = [];
    for (const row of rows) {
      if (row.section === 'expense') {
        const { id, month, title, amountMinor } = row;
        items.push({ id, month, title, amountMinor });
      } else if (row.section === 'balance') {
        balances.push(row);
      }
    }
    const total = sumMinor(items.map(({ amountMinor }) => BigInt(amountMinor)));
    const availableMinor = current
      ? (summarizeBalances(balances)[0]?.availableMinor ?? '0')
      : null;
    return {
      month: selectedMonth,
      items,
      totalMinor: total.toString(),
      availableMinor,
      remainingMinor:
        availableMinor === null
          ? null
          : (BigInt(availableMinor) - total).toString(),
    };
  }

  async create(
    identity: Identity,
    householdId: string,
    input: CreatePlannedExpenseDto,
  ) {
    const selectedMonth = month(input.month);
    const { title, amountMinor } = expenseInput(input);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const [, result] = await this.access.batch(
      identity,
      householdId,
      'member',
      [
        this.db
          .prepare(
            `INSERT INTO planned_expenses (id,household_id,month,title,amount_minor,created_at,updated_at)
         VALUES (?,?,?,?,CAST(? AS INTEGER),?,?)
         RETURNING id,month,title,CAST(amount_minor AS TEXT) AS amountMinor`,
          )
          .bind(id, householdId, selectedMonth, title, amountMinor, now, now),
      ],
    );
    const item = result.results[0] as PlannedExpense | undefined;
    if (!item) throw unavailable();
    return item;
  }

  async update(
    identity: Identity,
    householdId: string,
    id: string,
    input: UpdatePlannedExpenseDto,
  ) {
    const { title, amountMinor } = expenseInput(input);
    const [, result] = await this.access.batch(
      identity,
      householdId,
      'member',
      [
        this.db
          .prepare(
            `UPDATE planned_expenses SET title=?,amount_minor=CAST(? AS INTEGER),updated_at=?
         WHERE household_id=? AND id=?
         RETURNING id,month,title,CAST(amount_minor AS TEXT) AS amountMinor`,
          )
          .bind(title, amountMinor, new Date().toISOString(), householdId, id),
      ],
    );
    const item = result.results[0] as PlannedExpense | undefined;
    if (!item) throw expenseNotFound();
    return item;
  }

  async remove(identity: Identity, householdId: string, id: string) {
    const [, result] = await this.access.batch(
      identity,
      householdId,
      'member',
      [
        this.db
          .prepare(
            'DELETE FROM planned_expenses WHERE household_id=? AND id=? RETURNING id',
          )
          .bind(householdId, id),
      ],
    );
    if (!result.results.length) throw expenseNotFound();
  }
}
