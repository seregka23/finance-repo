import { HttpException, Inject, Injectable } from '@nestjs/common';
import { errorDetails, logEvent } from '../backend-logger.js';
import { DATABASE } from '../database/database.tokens.js';
import type { Database } from '../database/database.types.js';
import { PrismaService } from '../database/prisma.service.js';
import { householdDateForInstant } from '../finance/calendar.js';
import { validateCurrency } from '../finance/money.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { PostingHook } from '../transactions/contracts.js';
import { PostingRepository } from '../transactions/posting.repository.js';
import { nextMonthlyDate } from './recurring-calendar.js';
import { RECURRING_RATE_SOURCE } from './recurring-transactions.service.js';

const BATCH_SIZE = 10;
const dueFields = {
  id: true,
  type: true,
  version: true,
  householdId: true,
  nextDate: true,
  dayOfMonth: true,
  title: true,
  accountId: true,
  categoryId: true,
  amountMinor: true,
  currency: true,
  exchangeRate: true,
  household: { select: { timeZone: true } },
  createdByMember: {
    select: { identitySubject: true, email: true, status: true },
  },
} satisfies Prisma.RecurringTransactionSelect;

type DueRule = Prisma.RecurringTransactionGetPayload<{
  select: typeof dueFields;
}>;
type LastError =
  | 'CREATOR_INACTIVE'
  | 'ACCOUNT_NOT_ELIGIBLE'
  | 'CATEGORY_NOT_ELIGIBLE'
  | 'INSUFFICIENT_FUNDS'
  | 'POST_FAILED';

function lastError(error: unknown): LastError {
  if (error instanceof HttpException) {
    const body = error.getResponse() as { error?: { code?: unknown } };
    switch (body.error?.code) {
      case 'HOUSEHOLD_NOT_FOUND':
        return 'CREATOR_INACTIVE';
      case 'ACCOUNT_NOT_ELIGIBLE':
        return 'ACCOUNT_NOT_ELIGIBLE';
      case 'CATEGORY_NOT_ELIGIBLE':
        return 'CATEGORY_NOT_ELIGIBLE';
      case 'INSUFFICIENT_FUNDS':
        return 'INSUFFICIENT_FUNDS';
    }
  }
  return 'POST_FAILED';
}

@Injectable()
export class RecurringSchedulerService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly prisma: PrismaService,
    private readonly posting: PostingRepository,
  ) {}

  private advance(rule: DueRule, attemptedAt: number): PostingHook {
    const following = nextMonthlyDate(rule.nextDate, rule.dayOfMonth);
    return (transactionId, gate) => [
      this.db
        .prepare(
          `UPDATE recurring_transactions
           SET next_date=?, last_attempt_at=?, last_error=NULL,version=version+1
         WHERE id=? AND household_id=? AND next_date=? AND disabled_at IS NULL
           AND last_attempt_at < ? AND version=?
           AND EXISTS (
             SELECT 1 FROM transactions t
             WHERE t.id=? AND t.household_id=recurring_transactions.household_id
               AND t.author_member_id=recurring_transactions.created_by_member_id
           )
           AND ${gate}`,
        )
        .bind(
          following,
          attemptedAt,
          rule.id,
          rule.householdId,
          rule.nextDate,
          attemptedAt,
          Number(rule.version),
          transactionId,
        ),
      // Refuse to commit the posting if another invocation advanced or disabled
      // this rule before the atomic batch acquired the database.
      this.db.prepare(
        `INSERT INTO posting_write_checks(changed) SELECT changes() WHERE ${gate}`,
      ),
      this.db
        .prepare(
          `INSERT INTO recurring_transaction_occurrences
        (recurring_transaction_id,scheduled_date,household_id,transaction_id,created_at)
        SELECT ?,?,?,?,? WHERE ${gate}`,
        )
        .bind(
          rule.id,
          rule.nextDate,
          rule.householdId,
          transactionId,
          new Date(attemptedAt * 1000).toISOString(),
        ),
    ];
  }

  private async recordAttempt(
    rule: DueRule,
    attemptedAt: number,
    error?: LastError,
  ) {
    try {
      await this.prisma.recurringTransaction.updateMany({
        where: {
          id: rule.id,
          version: rule.version,
          householdId: rule.householdId,
          nextDate: rule.nextDate,
          disabledAt: null,
          lastAttemptAt: { lt: attemptedAt },
        },
        data: {
          lastAttemptAt: attemptedAt,
          ...(error ? { lastError: error } : {}),
        },
      });
    } catch (updateError) {
      logEvent(
        'error',
        'recurring.attempt.failed',
        'Could not record recurring transaction status',
        errorDetails(updateError),
      );
    }
  }

  async run(scheduledTime: number): Promise<void> {
    const instant = new Date(scheduledTime).toISOString();
    const attemptedAt = Math.floor(scheduledTime / 1000);
    // The earliest midnight belongs to UTC+14. Check each selected rule's
    // own local date before posting. Rotate already-inspected rules for fairness.
    const latestDate = householdDateForInstant(instant, 'Pacific/Kiritimati');
    const rules = await this.prisma.recurringTransaction.findMany({
      where: {
        nextDate: { lte: latestDate },
        disabledAt: null,
        lastAttemptAt: { lt: attemptedAt },
        household: { status: 'active' },
      },
      orderBy: [{ lastAttemptAt: 'asc' }, { nextDate: 'asc' }, { id: 'asc' }],
      take: BATCH_SIZE,
      select: dueFields,
    });

    let posted = 0;
    let failed = 0;
    for (const rule of rules) {
      try {
        if (
          rule.nextDate >
          householdDateForInstant(instant, rule.household.timeZone)
        ) {
          await this.recordAttempt(rule, attemptedAt);
          continue;
        }
        const member = rule.createdByMember;
        if (member.status !== 'active' || !member.identitySubject) {
          failed++;
          await this.recordAttempt(rule, attemptedAt, 'CREATOR_INACTIVE');
          continue;
        }
        await this.posting.post(
          { subject: member.identitySubject, email: member.email ?? '' },
          rule.householdId,
          {
            type: rule.type === 'income' ? 'income' : 'expense',
            accountId: rule.accountId,
            categoryId: rule.categoryId,
            amountMinor: rule.amountMinor.toString(),
            currency: validateCurrency(rule.currency),
            transactionDate: rule.nextDate,
            exchangeRate: rule.exchangeRate,
            exchangeRateSource:
              rule.exchangeRate === null ? null : RECURRING_RATE_SOURCE,
            merchant: rule.title,
            note: null,
          },
          // Manual posting keys reject spaces, so clients cannot claim a
          // scheduler-owned occurrence via the transaction creation endpoint.
          `recurring ${rule.id} ${rule.nextDate}`,
          this.advance(rule, attemptedAt),
        );
        posted++;
      } catch (error) {
        failed++;
        await this.recordAttempt(rule, attemptedAt, lastError(error));
      }
    }
    logEvent(
      failed ? 'warn' : 'info',
      'recurring.run.completed',
      'Finished checking recurring expenses',
      { checked: rules.length, posted, failed },
    );
  }
}
