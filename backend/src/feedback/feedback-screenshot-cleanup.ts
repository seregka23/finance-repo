import { errorDetails, logEvent } from '../backend-logger.js';
import type { Database } from '../database/database.types.js';
import { readProviderBody } from '../finance/provider-transport.js';
import {
  githubFeedbackHeaders,
  GITHUB_FEEDBACK_ISSUES,
} from './feedback-github.js';

const BATCH_SIZE = 20;

async function checkIssue(issueNumber: number, token: string) {
  const signal = AbortSignal.timeout(10000);
  const response = await fetch(`${GITHUB_FEEDBACK_ISSUES}/${issueNumber}`, {
    method: 'GET',
    headers: githubFeedbackHeaders(token),
    signal,
    redirect: 'manual',
  });
  const blocked = [401, 403, 429].includes(response.status);
  const stop = blocked || response.headers.get('x-ratelimit-remaining') === '0';
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    return { stop, blocked, status: response.status, state: null };
  }

  let state: 'closed' | 'open' | null = null;
  try {
    const issue: unknown = JSON.parse(await readProviderBody(response, signal));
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

export async function cleanupFeedbackScreenshots(
  db: Database,
  token: string | null,
  scheduledTime: number,
): Promise<void> {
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
    const { results } = await db
      .prepare(
        `SELECT issue_number FROM feedback_screenshots
         WHERE issue_number IS NOT NULL
         GROUP BY issue_number
         HAVING MIN(issue_checked_at) < ?
         ORDER BY MIN(issue_checked_at), issue_number
         LIMIT ?`,
      )
      .bind(checkedAt, BATCH_SIZE)
      .all<{ issue_number: number }>();
    const writes: D1PreparedStatement[] = [];
    let closed = 0;
    let open = 0;
    let unverified = 0;
    let stoppedAtStatus: number | undefined;

    for (const { issue_number: number } of results) {
      if (!Number.isSafeInteger(number) || number <= 0) continue;
      let result: Awaited<ReturnType<typeof checkIssue>> | undefined;
      try {
        result = await checkIssue(number, token);
      } catch {
        // Transient errors leave the image intact and rotate the issue for retry.
      }
      if (result?.stop) stoppedAtStatus = result.status;
      if (result?.blocked) break;

      if (result?.state === 'closed') {
        closed++;
        writes.push(
          db
            .prepare(
              'DELETE FROM feedback_screenshots WHERE issue_number = ? AND issue_checked_at < ?',
            )
            .bind(number, checkedAt),
        );
      } else {
        if (result?.state === 'open') open++;
        else unverified++;
        writes.push(
          db
            .prepare(
              'UPDATE feedback_screenshots SET issue_checked_at = ? WHERE issue_number = ? AND issue_checked_at < ?',
            )
            .bind(checkedAt, number, checkedAt),
        );
      }
      if (result?.stop) break;
    }

    if (writes.length) await db.batch(writes);
    logEvent(
      unverified || stoppedAtStatus !== undefined ? 'warn' : 'info',
      'feedback.screenshots.cleanup_completed',
      'Finished checking feedback screenshots',
      { closed, open, unverified, stoppedAtStatus },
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
