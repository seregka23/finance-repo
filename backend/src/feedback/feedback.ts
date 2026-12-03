import {
  Controller,
  Get,
  Header,
  HttpException,
  Inject,
  Injectable,
  Param,
  Post,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { validateRequest, BodyDto } from '../validation/request-dto.js';
import { FeedbackDto } from './feedback.dto.js';
import {
  githubFeedbackHeaders,
  GITHUB_FEEDBACK_ISSUES,
} from './feedback-github.js';
import { parseScreenshots } from './feedback-screenshots.js';
import { apiError } from '../auth/auth.errors.js';
import { digest } from '../auth/auth.crypto.js';
import { origin } from '../auth/auth.http.js';
import type { AuthRequest, Identity } from '../auth/auth.types.js';
import { DATABASE } from '../database/database.tokens.js';
import type { Database } from '../database/database.types.js';
import { readProviderBody } from '../finance/provider-transport.js';
import { errorDetails, logEvent } from '../backend-logger.js';

export const FEEDBACK_TOKEN = Symbol('FEEDBACK_TOKEN');
const invalid = () => apiError(400, 'INVALID_INPUT', 'Invalid input');
const unavailable = () =>
  apiError(
    503,
    'FEEDBACK_UNAVAILABLE',
    'Feedback is not configured or temporarily unavailable',
  );
const failed = () =>
  apiError(
    502,
    'FEEDBACK_FAILED',
    'Feedback could not be delivered; check before retrying',
  );
const limit = () =>
  apiError(429, 'RATE_LIMITED', 'Too many feedback submissions; try later');
function hasControl(value: string, multiline: boolean): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (
      code === 127 ||
      (code < 32 && !(multiline && [9, 10, 13].includes(code)))
    )
      return true;
  }
  return false;
}
function validate(value: unknown) {
  const b = validateRequest(FeedbackDto, value);
  const title = b.title.trim(),
    message = b.message.trim();
  if (
    title.length < 5 ||
    title.length > 100 ||
    message.length < 10 ||
    message.length > 2000 ||
    hasControl(title, false) ||
    hasControl(message, true)
  )
    throw invalid();
  return { title, message, screenshots: parseScreenshots(b.screenshots) };
}
function plain(value: string) {
  return value.replaceAll('@', '@\u200b');
}
function fetchErrorMessage(error: unknown, sensitiveValues: string[]): string {
  const fallback = 'GitHub request failed before receiving an HTTP response';
  if (!(error instanceof Error)) return fallback;

  const cause: unknown = error.cause;
  let message =
    cause instanceof Error && cause.message
      ? `${error.message}: ${cause.message}`
      : error.message;
  // Fetch can include header values in errors. Redact longer raw or escaped
  // values first so replacing a substring cannot expose the rest of a value.
  const redactions = sensitiveValues
    .filter(Boolean)
    .flatMap((value) => [value, JSON.stringify(value).slice(1, -1)])
    .sort((left, right) => right.length - left.length);
  for (const value of redactions) {
    message = message.replaceAll(value, '[redacted]');
  }
  return (
    message
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, 500) || fallback
  );
}

@Injectable()
export class FeedbackService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(FEEDBACK_TOKEN) private readonly token: string | null,
  ) {}
  private async throttle(identity: Identity, ip: string) {
    if (!ip || ip.length > 128) throw unavailable();
    const now = Math.floor(Date.now() / 1000),
      cutoff = now - 900;
    const user = `feedback:user:${await digest(identity.subject)}`,
      network = `feedback:ip:${await digest(ip)}`,
      global = 'feedback:global';
    const sql = (guard: string) =>
      `INSERT INTO auth_throttles(key,window_start,attempts) SELECT ?,?,1 WHERE ${guard} ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN window_start<=? THEN 1 ELSE MIN(attempts+1,?) END,window_start=CASE WHEN window_start<=? THEN ? ELSE window_start END`;
    const update = (
      key: string,
      max: number,
      guard: string,
      guardKeys: string[],
    ) =>
      this.db
        .prepare(sql(guard))
        .bind(key, now, ...guardKeys, cutoff, max + 1, cutoff, now);
    const userOk = '(SELECT attempts FROM auth_throttles WHERE key=?)<=3';
    const ipOk = '(SELECT attempts FROM auth_throttles WHERE key=?)<=10';
    try {
      const result = await this.db.batch([
        update(user, 3, '1', []),
        update(network, 10, userOk, [user]),
        update(global, 20, `${userOk} AND ${ipOk}`, [user, network]),
        ...[user, network, global].map((key) =>
          this.db
            .prepare('SELECT attempts FROM auth_throttles WHERE key=?')
            .bind(key),
        ),
        this.db
          .prepare(
            'DELETE FROM auth_throttles WHERE key IN (SELECT key FROM auth_throttles WHERE window_start<=? LIMIT 100)',
          )
          .bind(cutoff),
      ]);
      const max = [3, 10, 20];
      for (let index = 0; index < max.length; index++) {
        const value = (
          result[index + 3]?.results?.[0] as { attempts?: unknown } | undefined
        )?.attempts;
        if (
          typeof value !== 'number' ||
          !Number.isSafeInteger(value) ||
          value < 1
        )
          throw unavailable();
        if (value > max[index]) throw limit();
      }
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw unavailable();
    }
  }
  private async storeScreenshots(
    screenshots: ReturnType<typeof parseScreenshots>,
  ): Promise<string[]> {
    if (screenshots.length === 0) return [];
    const ids = screenshots.map(() => randomUUID());
    try {
      await this.db.batch(
        screenshots.map(({ contentType, content }, i) =>
          this.db
            .prepare(
              'INSERT INTO feedback_screenshots (id, content_type, content) VALUES (?, ?, ?)',
            )
            .bind(ids[i], contentType, content),
        ),
      );
    } catch (error) {
      logEvent(
        'error',
        'feedback.screenshots.store_failed',
        'Could not store feedback screenshots',
        errorDetails(error),
      );
      throw unavailable();
    }
    return ids;
  }

  async screenshot(id: string) {
    const notFound = () => apiError(404, 'NOT_FOUND', 'Screenshot not found');
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        id,
      )
    )
      throw notFound();
    const row = await this.db
      .prepare(
        'SELECT content_type, content FROM feedback_screenshots WHERE id=?',
      )
      .bind(id)
      .first<{ content_type: string; content: number[] }>();
    if (!row) throw notFound();
    return new StreamableFile(Buffer.from(row.content), {
      type: row.content_type,
    });
  }

  async submit(
    identity: Identity,
    ip: string,
    body: unknown,
    requestOrigin?: URL,
  ) {
    const { title, message, screenshots } = validate(body);
    const token = this.token;
    if (!token?.trim() || (screenshots.length > 0 && !requestOrigin))
      throw unavailable();
    await this.throttle(identity, ip);
    const ids = await this.storeScreenshots(screenshots);
    const images = ids.map(
      (id, i) =>
        `![Screenshot ${i + 1}](${new URL(`/api/v1/feedback/screenshots/${id}`, requestOrigin).href})`,
    );
    const issueTitle = plain(title),
      text = plain(message)
        .replace(/#(?=\d)/g, '#\u200b')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        // Keep the user's text literal without letting indentation or Markdown
        // syntax turn it into a block, link, or image.
        .map((line) =>
          line.trimStart().replace(/[\\`*_[\]{}()#+.!<>|~&=:-]/g, '\\$&'),
        )
        .join('\n');
    const issueBody = [text, ...images].join('\n\n');
    const signal = AbortSignal.timeout(10000);
    let upstreamStatus: number | undefined;
    try {
      const response = await fetch(GITHUB_FEEDBACK_ISSUES, {
        method: 'POST',
        headers: {
          ...githubFeedbackHeaders(token),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: issueTitle, body: issueBody }),
        signal,
        redirect: 'manual',
      });
      upstreamStatus = response.status;
      if (upstreamStatus !== 201) {
        if (response.body) void response.body.cancel().catch(() => undefined);
        throw new Error('delivery');
      }
      const result: unknown = JSON.parse(
        await readProviderBody(response, signal),
      );
      const number = (result as { number?: unknown })?.number;
      if (
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number <= 0
      )
        throw new Error('delivery');
      if (ids.length) {
        try {
          await this.db
            .prepare(
              `UPDATE feedback_screenshots SET issue_number = ?, issue_checked_at = ?
               WHERE id IN (${ids.map(() => '?').join(', ')})`,
            )
            .bind(number, Math.floor(Date.now() / 1000), ...ids)
            .run();
        } catch (error) {
          // The issue already exists. Keep its images accessible without
          // prompting the user to resubmit on a bookkeeping failure.
          logEvent(
            'error',
            'feedback.screenshots.issue_link_failed',
            'Could not link screenshots to the created issue for cleanup',
            errorDetails(error),
          );
        }
      }
      logEvent('info', 'feedback.github.delivered', 'GitHub issue created', {
        upstreamStatus,
      });
      return {
        issueNumber: number,
        issueUrl: `https://github.com/seregka23/finance-repo/issues/${number}`,
      };
    } catch (error) {
      // An ambiguous failure may have created the issue. Keep its screenshots
      // available unless GitHub returned a definitive rejection.
      if (
        ids.length &&
        upstreamStatus !== undefined &&
        [400, 401, 403, 404, 410, 422, 429].includes(upstreamStatus)
      ) {
        try {
          await this.db.batch(
            ids.map((id) =>
              this.db
                .prepare('DELETE FROM feedback_screenshots WHERE id=?')
                .bind(id),
            ),
          );
        } catch (cleanupError) {
          logEvent(
            'error',
            'feedback.screenshots.cleanup_failed',
            'Could not remove rejected feedback screenshots',
            errorDetails(cleanupError),
          );
        }
      }
      let reason: string;
      let errorMessage: string;
      if (signal.aborted) {
        reason = 'timeout';
        errorMessage = 'GitHub feedback request exceeded the 10-second timeout';
      } else if (upstreamStatus === 201) {
        reason = 'invalid_response';
        // JSON parser errors can contain excerpts from the response body.
        errorMessage =
          'GitHub returned HTTP 201 without a readable issue number';
      } else if (upstreamStatus !== undefined) {
        reason = 'unexpected_status';
        errorMessage = `GitHub returned HTTP ${upstreamStatus}; expected HTTP 201`;
      } else {
        reason = 'request_failed';
        errorMessage = fetchErrorMessage(error, [
          token,
          token.trim(),
          title,
          message,
          issueTitle,
          issueBody,
        ]);
      }
      logEvent('error', 'feedback.github.failed', errorMessage, {
        reason,
        upstreamStatus,
        errorMessage,
        ...errorDetails(error),
      });
      throw failed();
    }
  }
}
@Controller('api/v1/feedback')
export class FeedbackController {
  constructor(private readonly service: FeedbackService) {}
  @Post() submit(
    @Req() req: AuthRequest,
    @BodyDto(FeedbackDto) body: FeedbackDto,
  ) {
    return this.service.submit(
      req.identity,
      req.get('x-internal-client-ip') ?? '',
      body,
      origin(req),
    );
  }

  @Get('screenshots/:id')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  screenshot(@Param('id') id: string) {
    return this.service.screenshot(id);
  }
}
