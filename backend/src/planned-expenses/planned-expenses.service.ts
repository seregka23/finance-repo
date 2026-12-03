import { Injectable } from '@nestjs/common';
import { apiError, unavailable } from '../auth/auth.errors.js';
import type { Identity } from '../auth/auth.types.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  householdMonthForInstant,
  validateMonth,
} from '../finance/calendar.js';
import { parseMinor, sumMinor } from '../finance/money.js';
import { HouseholdAccessService } from '../households/household-access.service.js';
import {
  invalid,
  notFound as householdNotFound,
} from '../households/households.errors.js';
import type {
  CreatePlannedExpenseDto,
  PlannedExpensesQueryDto,
  UpdatePlannedExpenseDto,
} from './planned-expenses.dto.js';

const expenseFields = {
  id: true,
  month: true,
  title: true,
  amountMinor: true,
} as const;

function expenseNotFound() {
  return apiError(
    404,
    'PLANNED_EXPENSE_NOT_FOUND',
    'Planned expense not found',
  );
}

function activeHousehold(identity: Identity) {
  return {
    status: 'active',
    members: { some: { identitySubject: identity.subject, status: 'active' } },
  };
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

  let amountMinor: bigint;
  try {
    amountMinor = parseMinor(input.amountMinor);
  } catch {
    throw invalid();
  }
  if (amountMinor <= 0n) throw invalid();
  return { title, amountMinor };
}

export interface PlannedExpense {
  id: string;
  month: string;
  title: string;
  amountMinor: string;
}

function serializeExpense(
  expense: Omit<PlannedExpense, 'amountMinor'> & { amountMinor: bigint },
): PlannedExpense {
  return { ...expense, amountMinor: expense.amountMinor.toString() };
}

@Injectable()
export class PlannedExpensesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: HouseholdAccessService,
  ) {}

  private async availableBalance(identity: Identity, householdId: string) {
    const where = {
      householdId,
      account: { currency: 'RSD', household: activeHousehold(identity) },
    };
    const [movements, reserves] = await Promise.all([
      this.prisma.accountMovement.findMany({
        where,
        select: { amountMinor: true },
      }),
      this.prisma.reserveMovement.findMany({
        where,
        select: { amountMinor: true },
      }),
    ]);
    return (
      sumMinor(movements.map(({ amountMinor }) => amountMinor)) -
      sumMinor(reserves.map(({ amountMinor }) => amountMinor))
    );
  }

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
    const [items, available] = await Promise.all([
      this.prisma.plannedExpense.findMany({
        where: {
          householdId,
          month: selectedMonth,
          household: activeHousehold(identity),
        },
        orderBy: { id: 'asc' },
        select: expenseFields,
      }),
      selectedMonth === currentMonth
        ? this.availableBalance(identity, householdId)
        : Promise.resolve(null),
    ]).catch(() => {
      throw unavailable();
    });

    // Each query filters by active membership. Recheck access so an empty
    // result after revocation is reported as a missing household.
    await this.access.get(identity, householdId);
    const total = sumMinor(items.map(({ amountMinor }) => amountMinor));
    return {
      month: selectedMonth,
      items: items.map(serializeExpense),
      totalMinor: total.toString(),
      availableMinor: available?.toString() ?? null,
      remainingMinor:
        available === null ? null : (available - total).toString(),
    };
  }

  async create(
    identity: Identity,
    householdId: string,
    input: CreatePlannedExpenseDto,
  ) {
    const selectedMonth = month(input.month);
    const values = expenseInput(input);
    const { memberId } = await this.access.get(identity, householdId);
    const now = new Date().toISOString();
    try {
      const expense = await this.prisma.plannedExpense.create({
        data: {
          ...values,
          id: crypto.randomUUID(),
          householdId,
          month: selectedMonth,
          createdByMemberId: memberId,
          createdAt: now,
          updatedAt: now,
        },
        select: expenseFields,
      });
      return serializeExpense(expense);
    } catch (error) {
      if (String(error).includes('household_access_denied'))
        throw householdNotFound();
      throw unavailable();
    }
  }

  async update(
    identity: Identity,
    householdId: string,
    id: string,
    input: UpdatePlannedExpenseDto,
  ) {
    const values = expenseInput(input);
    const [expense] = await this.prisma.plannedExpense
      .updateManyAndReturn({
        where: { id, householdId, household: activeHousehold(identity) },
        data: { ...values, updatedAt: new Date().toISOString() },
        select: expenseFields,
      })
      .catch(() => {
        throw unavailable();
      });
    if (!expense) {
      await this.access.get(identity, householdId);
      throw expenseNotFound();
    }
    return serializeExpense(expense);
  }

  async remove(identity: Identity, householdId: string, id: string) {
    const { count } = await this.prisma.plannedExpense
      .deleteMany({
        where: { id, householdId, household: activeHousehold(identity) },
      })
      .catch(() => {
        throw unavailable();
      });
    if (!count) {
      await this.access.get(identity, householdId);
      throw expenseNotFound();
    }
  }
}
