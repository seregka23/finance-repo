import { Inject, Injectable, StreamableFile } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { apiError } from '../auth/auth.errors.js';
import { errorDetails, logEvent } from '../backend-logger.js';
import { DATABASE } from '../database/database.tokens.js';
import type { Database } from '../database/database.types.js';
import { feedbackUnavailable } from './feedback.errors.js';

const MAX_FILES = 3;
const MAX_BYTES = 1024 * 1024;
const MAX_ENCODED_LENGTH = 4 * Math.ceil(MAX_BYTES / 3);
export const FEEDBACK_BODY_LIMIT = MAX_FILES * MAX_ENCODED_LENGTH + 16 * 1024;

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const jpegSignature = Buffer.from([255, 216, 255]);

function matchesImageSignature(type: string, content: Buffer): boolean {
  switch (type) {
    case 'image/png':
      return (
        content.length >= 33 &&
        content.subarray(0, 8).equals(pngSignature) &&
        content.readUInt32BE(8) === 13 &&
        content.toString('latin1', 12, 16) === 'IHDR'
      );
    case 'image/jpeg':
      return (
        content.length >= 5 &&
        content.subarray(0, 3).equals(jpegSignature) &&
        content.readUInt16BE(content.length - 2) === 0xffd9
      );
    case 'image/webp':
      return (
        content.length >= 20 &&
        content.toString('latin1', 0, 4) === 'RIFF' &&
        content.readUInt32LE(4) === content.length - 8 &&
        content.toString('latin1', 8, 12) === 'WEBP' &&
        ['VP8 ', 'VP8L', 'VP8X'].includes(content.toString('latin1', 12, 16))
      );
    default:
      return false;
  }
}

function invalidScreenshots() {
  return apiError(
    400,
    'INVALID_SCREENSHOTS',
    'Attach up to three PNG, JPEG, or WebP images of 1 MiB each',
  );
}

type Screenshot = { contentType: string; content: Buffer };

@Injectable()
export class FeedbackScreenshotsService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  parse(value: unknown): Screenshot[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > MAX_FILES)
      throw invalidScreenshots();

    return value.map((item: unknown) => {
      if (
        !item ||
        typeof item !== 'object' ||
        Array.isArray(item) ||
        Object.keys(item).length !== 2 ||
        !('contentType' in item) ||
        typeof item.contentType !== 'string' ||
        !('data' in item) ||
        typeof item.data !== 'string' ||
        item.data.length > MAX_ENCODED_LENGTH
      )
        throw invalidScreenshots();

      const content = Buffer.from(item.data, 'base64');
      if (
        content.length > MAX_BYTES ||
        content.toString('base64') !== item.data ||
        !matchesImageSignature(item.contentType, content)
      )
        throw invalidScreenshots();
      return { contentType: item.contentType, content };
    });
  }

  async store(screenshots: Screenshot[]): Promise<string[]> {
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
      throw feedbackUnavailable();
    }
    return ids;
  }

  async get(id: string) {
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

  async linkIssue(ids: string[], issueNumber: number): Promise<void> {
    if (ids.length === 0) return;
    try {
      await this.db
        .prepare(
          `UPDATE feedback_screenshots SET issue_number = ?, issue_checked_at = ?
               WHERE id IN (${ids.map(() => '?').join(', ')})`,
        )
        .bind(issueNumber, Math.floor(Date.now() / 1000), ...ids)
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

  async removeRejected(ids: string[]): Promise<void> {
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
}
