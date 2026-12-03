import { describe, expect, it, vi } from 'vitest';
import { apiError } from '../auth/auth.errors.js';
import type { Database } from '../database/database.types.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { PostingRepository } from '../transactions/posting.repository.js';
import { firstMonthlyDate, nextMonthlyDate } from './recurring-calendar.js';
import { RecurringSchedulerService } from './recurring-scheduler.service.js';

describe('monthly recurrence calendar', () => {
  it('starts today or advances to the next eligible month', () => {
    expect(firstMonthlyDate('2026-12-08', 8)).toBe('2026-12-08');
    expect(firstMonthlyDate('2026-12-09', 8)).toBe('2027-01-08');
  });

  it('clamps to February and restores the originally configured day', () => {
    expect(firstMonthlyDate('2028-02-29', 31)).toBe('2028-02-29');
    expect(nextMonthlyDate('2027-01-31', 31)).toBe('2027-02-28');
    expect(nextMonthlyDate('2027-02-28', 31)).toBe('2027-03-31');
  });
});

const rule = {
  id: 'rule-id',
  householdId: 'household-id',
  accountId: 'account-id',
  categoryId: 'category-id',
  title: 'Subscription',
  amountMinor: 8500n,
  currency: 'RSD',
  exchangeRate: null,
  dayOfMonth: 8,
  nextDate: '2026-12-08',
  household: { timeZone: 'America/Toronto' },
  createdByMember: { identitySubject: 'member', email: null, status: 'active' },
};

function scheduler(...rules: (typeof rule)[]) {
  const findMany = vi.fn().mockResolvedValue(rules);
  const updateMany = vi.fn().mockResolvedValue({ count: 1 });
  const post = vi.fn();
  const service = new RecurringSchedulerService(
    {} as Database,
    {
      recurringTransaction: { findMany, updateMany },
    } as unknown as PrismaService,
    { post } as unknown as PostingRepository,
  );
  return { service, findMany, updateMany, post };
}

describe('recurring scheduler', () => {
  it('checks the local day and ignores rules created by revoked members', async () => {
    const early = Date.parse('2026-12-08T02:00:00Z');
    const revoked = {
      ...rule,
      id: 'revoked-rule',
      household: { timeZone: 'Europe/Belgrade' },
      createdByMember: { ...rule.createdByMember, status: 'revoked' },
    };
    const { service, findMany, updateMany, post } = scheduler(rule, revoked);
    await service.run(early);
    expect(findMany.mock.calls[0][0]).toMatchObject({ take: 10 });
    expect(post).not.toHaveBeenCalled();
    expect(updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: rule.id, nextDate: rule.nextDate, disabledAt: null },
      data: { lastAttemptAt: early / 1000 },
    });
    expect(updateMany.mock.calls[1][0]).toMatchObject({
      where: { id: revoked.id },
      data: { lastError: 'CREATOR_INACTIVE' },
    });
  });

  it('records insufficient funds and retries the same occurrence through the posting hook', async () => {
    const due = Date.parse('2026-12-08T06:00:00Z');
    const { service, updateMany, post } = scheduler(rule);
    post
      .mockRejectedValueOnce(
        apiError(409, 'INSUFFICIENT_FUNDS', 'Balance would be invalid'),
      )
      .mockResolvedValueOnce({ id: 'posted' });
    await service.run(due);
    await service.run(due + 3_600_000);
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: rule.id, nextDate: rule.nextDate, disabledAt: null },
      data: { lastAttemptAt: due / 1000, lastError: 'INSUFFICIENT_FUNDS' },
    });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][3]).toBe(post.mock.calls[1][3]);
    expect(post.mock.calls[1]).toEqual([
      { subject: 'member', email: '' },
      rule.householdId,
      expect.objectContaining({
        amountMinor: '8500',
        merchant: rule.title,
        transactionDate: rule.nextDate,
      }),
      expect.any(String),
      expect.any(Function),
    ]);
  });
});
