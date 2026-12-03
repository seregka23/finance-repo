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
import { firstMonthlyDate } from './recurring-calendar.js';
import type { CreateRecurringTransactionDto } from './recurring-transactions.dto.js';

export const RECURRING_RATE_SOURCE = 'recurring-rule';

const fields = {
  id: true,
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
  account,
  category,
  ...rule
}: Omit<
  RecurringTransaction,
  'amountMinor' | 'accountName' | 'categoryName'
> & {
  amountMinor: bigint;
  account: { name: string };
  category: { name: string };
}): RecurringTransaction {
  return {
    ...rule,
    amountMinor: amountMinor.toString(),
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

  async create(
    identity: Identity,
    householdId: string,
    body: CreateRecurringTransactionDto,
  ) {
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
          type: 'expense',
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
    const now = new Date().toISOString();
    const today = householdDateForInstant(now, timeZone);
    try {
      const rule = await this.prisma.recurringTransaction.create({
        data: {
          id: crypto.randomUUID(),
          householdId,
          createdByMemberId: memberId,
          accountId,
          categoryId,
          title,
          amountMinor,
          currency: account.currency,
          exchangeRate,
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
        data: { disabledAt: new Date().toISOString() },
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
