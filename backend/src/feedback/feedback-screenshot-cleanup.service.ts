import { Inject, Injectable } from '@nestjs/common';
import { errorDetails, logEvent } from '../backend-logger.js';
import { PrismaService } from '../database/prisma.service.js';
import { readProviderBody } from '../finance/provider-transport.js';
import {
  FEEDBACK_TOKEN,
  githubFeedbackHeaders,
  GITHUB_FEEDBACK_ISSUES,
} from './feedback-github.js';

const BATCH_SIZE = 20;

@Injectable()
export class FeedbackScreenshotCleanupService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(FEEDBACK_TOKEN) private readonly token: string | null,
  ) {}

  private async checkIssue(issueNumber: number, token: string) {
    const signal = AbortSignal.timeout(10000);
    const response = await fetch(`${GITHUB_FEEDBACK_ISSUES}/${issueNumber}`, {
      method: 'GET',
      headers: githubFeedbackHeaders(token),
      signal,
      redirect: 'manual',
    });
    const blocked = [401, 403, 429].includes(response.status);
    const stop =
      blocked || response.headers.get('x-ratelimit-remaining') === '0';
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return { stop, blocked, status: response.status, state: null };
    }

    let state: 'closed' | 'open' | null = null;
    try {
      const issue: unknown = JSON.parse(
        await readProviderBody(response, signal),
      );
      if (
        issue &&
        typeof issue === 'object' &&
        'number' in issue &&
        issue.number === issueNumber &&
        !('pull_request' in issue) &&
        'state' in issue &&
        (issue.state === 'closed' || issue.state === 'open')
      )
        state = issue.state;
    } catch {
      // A malformed or unreadable response cannot confirm the issue's state.
    }
    return { stop, blocked, status: response.status, state };
  }

  async run(scheduledTime: number): Promise<void> {
    const token = this.token;
    if (!token?.trim()) {
      logEvent(
        'warn',
        'feedback.screenshots.cleanup_skipped',
        'GitHub feedback token is unavailable',
      );
      return;
    }

    const checkedAt = Math.floor(scheduledTime / 1000);
    try {
      const screenshots = this.prisma.feedbackScreenshot;
      const issues = await screenshots.groupBy({
        by: ['issueNumber'],
        where: {
          issueNumber: { not: null },
          issueCheckedAt: { lt: checkedAt },
        },
        orderBy: [{ _min: { issueCheckedAt: 'asc' } }, { issueNumber: 'asc' }],
        take: BATCH_SIZE,
      });
      const closed: number[] = [];
      const retained: number[] = [];
      let open = 0;
      let unverified = 0;
      let stoppedAtStatus: number | undefined;

      for (const { issueNumber } of issues) {
        if (
          issueNumber === null ||
          !Number.isSafeInteger(issueNumber) ||
          issueNumber <= 0
        )
          continue;
        let result: Awaited<ReturnType<typeof this.checkIssue>> | undefined;
        try {
          result = await this.checkIssue(issueNumber, token);
        } catch {
          // Transient errors leave the image intact and rotate the issue for retry.
        }
        if (result?.stop) stoppedAtStatus = result.status;
        if (result?.blocked) break;

        if (result?.state === 'closed') {
          closed.push(issueNumber);
        } else {
          if (result?.state === 'open') open++;
          else unverified++;
          retained.push(issueNumber);
        }
        if (result?.stop) break;
      }

      if (closed.length)
        await screenshots.deleteMany({
          where: {
            issueNumber: { in: closed },
            issueCheckedAt: { lt: checkedAt },
          },
        });
      if (retained.length)
        await screenshots.updateMany({
          where: {
            issueNumber: { in: retained },
            issueCheckedAt: { lt: checkedAt },
          },
          data: { issueCheckedAt: checkedAt },
        });
      logEvent(
        unverified || stoppedAtStatus !== undefined ? 'warn' : 'info',
        'feedback.screenshots.cleanup_completed',
        'Finished checking feedback screenshots',
        { closed: closed.length, open, unverified, stoppedAtStatus },
      );
    } catch (error) {
      logEvent(
        'error',
        'feedback.screenshots.cleanup_failed',
        'Could not check feedback screenshots',
        errorDetails(error),
      );
      throw error;
    }
  }
}
