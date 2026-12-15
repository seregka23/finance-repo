import { Injectable } from '@nestjs/common';
import { apiError, unavailable } from '../auth/auth.errors.js';
import type { Identity } from '../auth/auth.types.js';
import { PrismaService } from '../database/prisma.service.js';
import { householdDateForInstant } from '../finance/calendar.js';
import { recordConversion } from '../finance/fx.js';
import { parseMinor } from '../finance/money.js';
import { HouseholdAccessService } from '../households/household-access.service.js';
import {
  invalid,
  notFound as householdNotFound,
} from '../households/households.errors.js';
import { firstMonthlyDate, nextMonthlyDate } from './recurring-calendar.js';
import type {
  CreateRecurringTransactionDto,
  UpdateRecurringTransactionDto,
} from './recurring-transactions.dto.js';

export const RECURRING_RATE_SOURCE = 'recurring-rule';

const fields = {
  id: true,
  disabledAt: true,
  type: true,
  version: true,
  title: true,
  accountId: true,
  categoryId: true,
  amountMinor: true,
  currency: true,
  exchangeRate: true,
  dayOfMonth: true,
  nextDate: true,
  lastError: true,
} as const;

export interface RecurringTransaction {
  id: string;
  disabledAt: string | null;
  type: string;
  version: number;
  title: string;
  accountId: string;
  accountName: string;
  categoryId: string;
  categoryName: string;
  amountMinor: string;
  currency: string;
  exchangeRate: string | null;
  dayOfMonth: number;
  nextDate: string;
  lastError: string | null;
}

function serializeRule({
  amountMinor,
  version,
  account,
  category,
  ...rule
}: Omit<
  RecurringTransaction,
  'amountMinor' | 'version' | 'accountName' | 'categoryName'
> & {
  amountMinor: bigint;
  version: bigint;
  account: { name: string };
  category: { name: string };
}): RecurringTransaction {
  return {
    ...rule,
    amountMinor: amountMinor.toString(),
    version: Number(version),
    accountName: account.name,
    categoryName: category.name,
  };
}

function text(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || trimmed.includes('\0'))
    throw invalid();
  return trimmed;
}

function amount(value: string): bigint {
  let minor: bigint;
  try {
    minor = parseMinor(value);
  } catch {
    throw invalid();
  }
  if (minor <= 0n) throw invalid();
  return minor;
}

function fixedRate(
  currency: string,
  amountMinor: bigint,
  value?: string | null,
) {
  if (currency === 'RSD') {
    if (value != null) throw invalid();
    return null;
  }
  const rate = value?.trim();
  if (!rate) throw invalid();
  try {
    recordConversion(amountMinor, currency, rate, RECURRING_RATE_SOURCE);
  } catch {
    throw invalid();
  }
  return rate;
}

function activeHousehold(identity: Identity) {
  return {
    status: 'active',
    members: { some: { identitySubject: identity.subject, status: 'active' } },
  };
}

@Injectable()
export class RecurringTransactionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: HouseholdAccessService,
  ) {}

  async list(identity: Identity, householdId: string) {
    const items = await this.prisma.recurringTransaction
      .findMany({
        where: {
          householdId,
          disabledAt: null,
          household: activeHousehold(identity),
        },
        select: {
          ...fields,
          account: { select: { name: true } },
          category: { select: { name: true } },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
      .catch(() => {
        throw unavailable();
      });
    await this.access.get(identity, householdId);
    return { items: items.map(serializeRule) };
  }

  private async input(
    identity: Identity,
    householdId: string,
    body: CreateRecurringTransactionDto,
  ) {
    const type = body.type ?? 'expense';
    const title = text(body.title);
    const accountId = text(body.accountId);
    const categoryId = text(body.categoryId);
    const amountMinor = amount(body.amountMinor);
    const { memberId, timeZone } = await this.access.get(identity, householdId);
    const [account, category] = await Promise.all([
      this.prisma.account.findFirst({
        where: { id: accountId, householdId, status: 'active' },
        select: { name: true, currency: true },
      }),
      this.prisma.category.findFirst({
        where: {
          id: categoryId,
          householdId,
          status: 'active',
          type,
        },
        select: { name: true },
      }),
    ]).catch(() => {
      throw unavailable();
    });
    if (!account)
      throw apiError(409, 'ACCOUNT_NOT_ELIGIBLE', 'Account is not eligible');
    if (!category)
      throw apiError(409, 'CATEGORY_NOT_ELIGIBLE', 'Category is not eligible');
    const exchangeRate = fixedRate(
      account.currency,
      amountMinor,
      body.exchangeRate,
    );
    return {
      values: {
        title,
        type,
        accountId,
        categoryId,
        amountMinor,
        currency: account.currency,
        exchangeRate,
      },
      account,
      category,
      memberId,
      timeZone,
    };
  }

  async get(identity: Identity, householdId: string, id: string) {
    const row = await this.prisma.recurringTransaction.findFirst({
      where: { id, householdId, household: activeHousehold(identity) },
      select: {
        ...fields,
        disabledAt: true,
        account: { select: { name: true } },
        category: { select: { name: true } },
      },
    });
    if (!row)
      throw apiError(
        404,
        'RECURRING_TRANSACTION_NOT_FOUND',
        'Recurring transaction not found',
      );
    return serializeRule(row);
  }

  async update(
    identity: Identity,
    householdId: string,
    id: string,
    body: UpdateRecurringTransactionDto,
  ) {
    const { values, timeZone } = await this.input(identity, householdId, body);
    const existing = await this.prisma.recurringTransaction.findFirst({
      where: {
        id,
        householdId,
        disabledAt: null,
        household: activeHousehold(identity),
      },
      select: {
        nextDate: true,
        dayOfMonth: true,
        occurrences: {
          orderBy: { scheduledDate: 'desc' },
          take: 1,
          select: { scheduledDate: true },
        },
      },
    });
    if (!existing)
      throw apiError(
        404,
        'RECURRING_TRANSACTION_NOT_FOUND',
        'Recurring transaction not found',
      );
    let nextDate = existing.nextDate;
    if (body.dayOfMonth !== existing.dayOfMonth) {
      nextDate = firstMonthlyDate(
        householdDateForInstant(new Date().toISOString(), timeZone),
        body.dayOfMonth,
      );
    }
    const lastDate = existing.occurrences[0]?.scheduledDate;
    if (lastDate && nextDate.slice(0, 7) <= lastDate.slice(0, 7))
      nextDate = nextMonthlyDate(lastDate, body.dayOfMonth);
    const [row] = await this.prisma.recurringTransaction.updateManyAndReturn({
      where: {
        id,
        householdId,
        disabledAt: null,
        version: BigInt(body.version),
        household: activeHousehold(identity),
      },
      data: {
        ...values,
        dayOfMonth: body.dayOfMonth,
        nextDate,
        version: { increment: 1 },
        lastError: null,
        lastAttemptAt: 0,
      },
      select: {
        ...fields,
        account: { select: { name: true } },
        category: { select: { name: true } },
      },
    });
    if (!row)
      throw apiError(
        409,
        'VERSION_CONFLICT',
        'Recurring transaction changed; reload before editing',
      );
    return serializeRule(row);
  }

  async history(identity: Identity, householdId: string, id: string) {
    const rule = await this.get(identity, householdId, id);
    const rows = await this.prisma.recurringTransactionOccurrence.findMany({
      where: {
        householdId,
        recurringTransactionId: id,
        recurringTransaction: { household: activeHousehold(identity) },
      },
      orderBy: { scheduledDate: 'desc' },
      take: 100,
      select: {
        scheduledDate: true,
        transaction: {
          select: {
            id: true,
            transactionDate: true,
            type: true,
            merchant: true,
            status: true,
            postingDetails: { select: { amountMinor: true, currency: true } },
          },
        },
      },
    });
    await this.access.get(identity, householdId);
    return {
      rule: {
        id: rule.id,
        title: rule.title,
        type: rule.type,
        disabledAt: rule.disabledAt,
      },
      transactions: rows.map(({ scheduledDate, transaction }) => ({
        id: transaction.id,
        scheduledDate,
        transactionDate: transaction.transactionDate,
        type: transaction.type,
        merchant: transaction.merchant,
        status: transaction.status,
        amountMinor: transaction.postingDetails!.amountMinor.toString(),
        currency: transaction.postingDetails!.currency,
      })),
    };
  }

  async create(
    identity: Identity,
    householdId: string,
    body: CreateRecurringTransactionDto,
  ) {
    const { values, account, category, memberId, timeZone } = await this.input(
      identity,
      householdId,
      body,
    );
    const now = new Date().toISOString();
    const today = householdDateForInstant(now, timeZone);
    try {
      const rule = await this.prisma.recurringTransaction.create({
        data: {
          id: crypto.randomUUID(),
          householdId,
          createdByMemberId: memberId,
          ...values,
          dayOfMonth: body.dayOfMonth,
          nextDate: firstMonthlyDate(today, body.dayOfMonth),
          createdAt: now,
        },
        select: fields,
      });
      return serializeRule({ ...rule, account, category });
    } catch (error) {
      if (String(error).includes('household_access_denied'))
        throw householdNotFound();
      throw unavailable();
    }
  }

  async remove(identity: Identity, householdId: string, id: string) {
    const { count } = await this.prisma.recurringTransaction
      .updateMany({
        where: {
          id,
          householdId,
          disabledAt: null,
          household: activeHousehold(identity),
        },
        data: {
          disabledAt: new Date().toISOString(),
          version: { increment: 1 },
        },
      })
      .catch(() => {
        throw unavailable();
      });
    if (!count) {
      await this.access.get(identity, householdId);
      throw apiError(
        404,
        'RECURRING_TRANSACTION_NOT_FOUND',
        'Recurring transaction not found',
      );
    }
  }
}
