import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { buffer } from 'node:stream/consumers';
import { FeedbackService } from './feedback.js';
import { FeedbackScreenshotCleanupService } from './feedback-screenshot-cleanup.service.js';
import { FeedbackScreenshotsService } from './feedback-screenshots.service.js';
import { withTraceId } from '../backend-logger.js';
import type { Database } from '../database/database.types.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Identity } from '../auth/auth.types.js';
const identity = (subject: string): Identity => ({
  subject,
  email: 'secret@example.invalid',
});
function setup(token: string | null = 'synthetic') {
  const raw = new DatabaseSync(':memory:');
  raw.exec(
    'CREATE TABLE auth_throttles(key TEXT PRIMARY KEY,window_start INTEGER NOT NULL,attempts INTEGER NOT NULL CHECK(attempts>0))',
  );
  for (const filename of [
    '0012_feedback_screenshots.sql',
    '0013_feedback_screenshot_cleanup.sql',
  ])
    raw.exec(
      readFileSync(
        new URL(`../../migrations/${filename}`, import.meta.url),
        'utf8',
      ),
    );
  const adapter = {
    prepare(sql: string) {
      let values: SQLInputValue[] = [];
      return {
        bind(...v: (SQLInputValue | number[])[]) {
          values = v.map((value) =>
            Array.isArray(value) ? Uint8Array.from(value) : value,
          );
          return this;
        },
        async raw({ columnNames = false } = {}) {
          const statement = raw.prepare(sql);
          const columns = statement.columns().map(({ name }) => name);
          const rows = statement.all(...values).map((row) =>
            columns.map((name) => {
              const value = row[name];
              return value instanceof Uint8Array ? Array.from(value) : value;
            }),
          );
          return columnNames ? [columns, ...rows] : rows;
        },
        async run() {
          const result = raw.prepare(sql).run(...values);
          return {
            results: [],
            meta: {
              changes: Number(result.changes),
              last_row_id: Number(result.lastInsertRowid),
            },
          };
        },
        execute() {
          const stmt = raw.prepare(sql);
          return sql.startsWith('SELECT')
            ? { results: stmt.all(...values) }
            : (stmt.run(...values), { results: [] });
        },
      };
    },
    async batch(s: { execute: () => unknown }[]) {
      raw.exec('BEGIN');
      try {
        const result = s.map((x) => x.execute());
        raw.exec('COMMIT');
        return result;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
  } as unknown as Database;
  const prisma = new PrismaService(adapter as unknown as D1Database);
  const screenshots = new FeedbackScreenshotsService(prisma);
  return {
    raw,
    prisma,
    service: new FeedbackService(adapter, token, screenshots),
  };
}
const body = {
  title: ' App @mention ',
  message: 'Please fix **this**\r\n    @somebody #12 <b>text</b>',
};
const screenshot = {
  contentType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8//8/AwMDEwMDAwMDAwAkBgMB/DXemwAAAABJRU5ErkJggg==',
};
const site = new URL('https://finance.example.invalid');
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe('feedback', () => {
  it('posts only escaped feedback and returns a locally built link', async () => {
    const { service, raw } = setup();
    try {
      const fetch = vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ number: 42, html_url: 'https://evil.invalid' }),
            { status: 201 },
          ),
        );
      vi.stubGlobal('fetch', fetch);
      expect(
        await service.submit(identity('user:private-id'), 'ip', body),
      ).toEqual({
        issueNumber: 42,
        issueUrl: 'https://github.com/seregka23/finance-repo/issues/42',
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      const [url, options] = fetch.mock.calls[0];
      expect(url).toBe(
        'https://api.github.com/repos/seregka23/finance-repo/issues',
      );
      expect(options.redirect).toBe('manual');
      expect(options.headers['User-Agent']).toBe('family-finance-feedback');
      const payload = JSON.parse(options.body);
      expect(payload).toEqual({
        title: 'App @\u200bmention',
        body: 'Please fix \\*\\*this\\*\\*\n@\u200bsomebody \\#\u200b12 \\<b\\>text\\</b\\>',
      });
      expect(options.body).not.toContain('user:private-id');
      expect(options.body).not.toContain('secret@example.invalid');
    } finally {
      raw.close();
    }
  });
  it('rejects malformed input and missing configuration without a network attempt', async () => {
    const { service, raw } = setup(null);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    try {
      for (const invalid of [
        { ...body, extra: 'x' },
        { title: 'abcd', message: '0123456789' },
        { title: 'hello', message: 'short' },
        { title: 'line\nbreak', message: '0123456789' },
        null,
      ])
        await expect(
          service.submit(identity('u'), 'ip', invalid),
        ).rejects.toMatchObject({ status: 400 });
      await expect(
        service.submit(identity('u'), 'ip', body),
      ).rejects.toMatchObject({ status: 503 });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      raw.close();
    }
  });
  it('preserves attachment order and serves the original image bytes', async () => {
    const { service, raw } = setup();
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response('{"number":42}', { status: 201 }));
    vi.stubGlobal('fetch', fetch);
    try {
      await service.submit(
        identity('u'),
        'ip',
        { ...body, screenshots: [screenshot, screenshot] },
        site,
      );
      const issue = JSON.parse(fetch.mock.calls[0][1].body) as { body: string };
      expect(issue.body).toMatch(/^Please fix .*\n@.*\n\n!\[Screenshot 1\]/);
      const stored = raw
        .prepare(
          'SELECT DISTINCT issue_number, issue_checked_at FROM feedback_screenshots',
        )
        .all();
      expect(stored).toEqual([
        { issue_number: 42, issue_checked_at: expect.any(Number) },
      ]);
      const links = [
        ...issue.body.matchAll(/!\[Screenshot (\d+)\]\(([^)]+)\)/g),
      ];
      expect(links.map((link) => link[1])).toEqual(['1', '2']);
      expect(links[0][2]).not.toBe(links[1][2]);
      for (const link of links) {
        const url = new URL(link[2]);
        expect(url.origin).toBe(site.origin);
        const image = await service.screenshot(url.pathname.split('/').at(-1)!);
        expect(image.getHeaders().type).toBe('image/png');
        const bytes = await buffer(image.getStream());
        const expected = Buffer.from(screenshot.data, 'base64');
        expect(bytes.length).toBe(expected.length);
        expect(bytes.equals(expected)).toBe(true);
      }
    } finally {
      raw.close();
    }
  });
  it('rejects invalid screenshot arrays before rate limiting, storage, or delivery', async () => {
    const { service, raw } = setup();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    try {
      for (const screenshots of [
        null,
        [screenshot, screenshot, screenshot, screenshot],
        [{ ...screenshot, data: 'bad' }],
        [{ ...screenshot, data: 'A'.repeat(4 * Math.ceil((1024 * 1024) / 3)) }],
        [{ ...screenshot, contentType: 'image/jpeg' }],
        [{ ...screenshot, contentType: 'image/svg+xml' }],
      ]) {
        await expect(
          service.submit(identity('u'), 'ip', { ...body, screenshots }, site),
        ).rejects.toMatchObject({
          status: 400,
          response: { error: { code: 'INVALID_SCREENSHOTS' } },
        });
      }
      expect(raw.prepare('SELECT * FROM auth_throttles').all()).toEqual([]);
      expect(raw.prepare('SELECT * FROM feedback_screenshots').all()).toEqual(
        [],
      );
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      raw.close();
    }
  });
  it('removes screenshots after a rejection and keeps them after uncertain delivery', async () => {
    const { service, raw } = setup();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 422 }))
        .mockResolvedValueOnce(new Response(null, { status: 500 })),
    );
    try {
      const input = { ...body, screenshots: [screenshot] };
      const rows = raw.prepare('SELECT id FROM feedback_screenshots');
      await expect(
        service.submit(identity('u'), 'ip', input, site),
      ).rejects.toMatchObject({ status: 502 });
      expect(rows.all()).toHaveLength(0);
      await expect(
        service.submit(identity('u'), 'ip', input, site),
      ).rejects.toMatchObject({ status: 502 });
      expect(rows.all()).toHaveLength(1);
    } finally {
      raw.close();
    }
  });
  it('limits each user without consuming global quota on blocked repeats', async () => {
    const { service, raw } = setup();
    const fetch = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(new Response('{"number":1}', { status: 201 })),
      );
    vi.stubGlobal('fetch', fetch);
    try {
      for (let n = 0; n < 3; n++)
        await service.submit(identity('u'), 'ip', body);
      for (let n = 0; n < 4; n++)
        await expect(
          service.submit(identity('u'), 'ip', body),
        ).rejects.toMatchObject({ status: 429 });
      await expect(
        service.submit(identity('u'), 'fresh-ip', body),
      ).rejects.toMatchObject({ status: 429 });
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(
        raw
          .prepare(
            "SELECT attempts FROM auth_throttles WHERE key='feedback:global'",
          )
          .get()?.attempts,
      ).toBe(3);
      expect(
        raw
          .prepare("SELECT key FROM auth_throttles WHERE key LIKE '%user:u%'")
          .all(),
      ).toHaveLength(0);
    } finally {
      raw.close();
    }
  });
  it('limits a shared network and the overall rate', async () => {
    const { service, raw } = setup();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation(() =>
          Promise.resolve(new Response('{"number":1}', { status: 201 })),
        ),
    );
    try {
      for (let n = 0; n < 10; n++)
        await service.submit(identity('net' + n), 'same-ip', body);
      await expect(
        service.submit(identity('blocked'), 'same-ip', body),
      ).rejects.toMatchObject({ status: 429 });
      for (let n = 0; n < 10; n++)
        await service.submit(identity('other' + n), 'ip' + n, body);
      await expect(
        service.submit(identity('over'), 'new-ip', body),
      ).rejects.toMatchObject({ status: 429 });
    } finally {
      raw.close();
    }
  });
  it('fails closed when a throttle counter is missing', async () => {
    const stmt = { bind: () => stmt };
    const db = {
      prepare: () => stmt,
      batch: vi
        .fn()
        .mockResolvedValue([
          {},
          {},
          {},
          { results: [] },
          { results: [] },
          { results: [] },
        ]),
    };
    const network = vi.fn();
    vi.stubGlobal('fetch', network);
    await expect(
      new FeedbackService(
        db as unknown as Database,
        'synthetic',
        new FeedbackScreenshotsService(
          new PrismaService(db as unknown as D1Database),
        ),
      ).submit(identity('u'), 'ip', body),
    ).rejects.toMatchObject({
      status: 503,
      response: { error: { code: 'FEEDBACK_UNAVAILABLE' } },
    });
    expect(network).not.toHaveBeenCalled();
  });
  it('returns sanitized failure without retry and keeps the quota consumed', async () => {
    const { service, raw } = setup();
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response('sensitive upstream response', { status: 500 }),
      );
    vi.stubGlobal('fetch', fetch);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(
        withTraceId('test-trace', () =>
          service.submit(identity('u'), 'ip', body),
        ),
      ).rejects.toMatchObject({
        status: 502,
        response: { error: { code: 'FEEDBACK_FAILED' } },
      });
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0]).toMatchObject({
        event: 'feedback.github.failed',
        traceId: 'test-trace',
        reason: 'unexpected_status',
        upstreamStatus: 500,
        errorMessage: 'GitHub returned HTTP 500; expected HTTP 201',
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(
        raw
          .prepare(
            "SELECT attempts FROM auth_throttles WHERE key='feedback:global'",
          )
          .get()?.attempts,
      ).toBe(1);
    } finally {
      log.mockRestore();
      raw.close();
    }
  });
  it('logs the fetch exception and its cause with sensitive values redacted', async () => {
    const token = 'github_pat_private_test_token';
    const { service, raw } = setup(token);
    const fetch = vi.fn().mockRejectedValue(
      new TypeError('fetch failed', {
        cause: new Error(
          `Connection reset for Bearer ${token} while sending ${JSON.stringify(body.message)}`,
        ),
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(
        withTraceId('test-trace', () =>
          service.submit(identity('u'), 'ip', body),
        ),
      ).rejects.toMatchObject({
        status: 502,
        response: { error: { code: 'FEEDBACK_FAILED' } },
      });
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0]).toMatchObject({
        event: 'feedback.github.failed',
        traceId: 'test-trace',
        reason: 'request_failed',
        upstreamStatus: undefined,
        errorMessage:
          'fetch failed: Connection reset for Bearer [redacted] while sending "[redacted]"',
      });
    } finally {
      log.mockRestore();
      raw.close();
    }
  });
  it('rejects invalid issue numbers and oversized bodies', async () => {
    const { service, raw } = setup();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"number":0}', { status: 201 }))
      .mockResolvedValueOnce(new Response('x'.repeat(65537), { status: 201 }));
    vi.stubGlobal('fetch', fetch);
    try {
      for (let n = 0; n < 2; n++)
        await expect(
          service.submit(identity('u'), 'ip', body),
        ).rejects.toMatchObject({ status: 502 });
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      raw.close();
    }
  });
});

describe('feedback screenshot cleanup', () => {
  const queuedRow = (
    raw: DatabaseSync,
    id: string,
    issueNumber: number | null,
  ) =>
    raw
      .prepare(
        'INSERT INTO feedback_screenshots (id, content_type, content, issue_number) VALUES (?, ?, ?, ?)',
      )
      .run(
        id,
        screenshot.contentType,
        Buffer.from(screenshot.data, 'base64'),
        issueNumber,
      );

  it('removes only confirmed closed issue images and rotates unverified issues', async () => {
    const { prisma, raw } = setup();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ number: 1, state: 'closed' }))
      .mockResolvedValueOnce(Response.json({ number: 2, state: 'open' }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ number: 99, state: 'closed' }))
      .mockRejectedValueOnce(new TypeError('network failure'))
      .mockResolvedValueOnce(new Response('{bad json'));
    vi.stubGlobal('fetch', fetch);
    try {
      for (let number = 1; number <= 6; number++)
        queuedRow(raw, `img-${number}`, number);
      queuedRow(raw, 'another-img-1', 1);
      queuedRow(raw, 'unlinked-image', null);
      await new FeedbackScreenshotCleanupService(prisma, 'synthetic').run(
        10_000,
      );
      expect(fetch).toHaveBeenCalledTimes(6);
      expect(fetch).toHaveBeenNthCalledWith(
        1,
        'https://api.github.com/repos/seregka23/finance-repo/issues/1',
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            Authorization: 'Bearer synthetic',
          }),
          redirect: 'manual',
        }),
      );
      expect(
        raw
          .prepare(
            'SELECT issue_number, issue_checked_at FROM feedback_screenshots ORDER BY issue_number',
          )
          .all(),
      ).toEqual([
        { issue_number: null, issue_checked_at: 0 },
        ...[2, 3, 4, 5, 6].map((number) => ({
          issue_number: number,
          issue_checked_at: 10,
        })),
      ]);
    } finally {
      raw.close();
    }
  });

  it('checks a bounded batch and prioritizes issues waiting longest next time', async () => {
    const { prisma, raw } = setup();
    const fetch = vi.fn(async (url: string) =>
      Response.json({ number: Number(url.split('/').at(-1)), state: 'open' }),
    );
    vi.stubGlobal('fetch', fetch);
    try {
      for (let number = 1; number <= 21; number++)
        queuedRow(raw, `img-${number}`, number);
      const cleanup = new FeedbackScreenshotCleanupService(prisma, 'synthetic');
      await cleanup.run(10_000);
      expect(fetch).toHaveBeenCalledTimes(20);
      await cleanup.run(20_000);
      expect(fetch).toHaveBeenCalledTimes(40);
      expect(fetch.mock.calls[20][0]).toMatch(/\/21$/);
    } finally {
      raw.close();
    }
  });

  it('stops on rate limiting and retains the unchecked issues for later', async () => {
    const { prisma, raw } = setup();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ number: 1, state: 'closed' }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    vi.stubGlobal('fetch', fetch);
    try {
      for (let number = 1; number <= 3; number++)
        queuedRow(raw, `img-${number}`, number);
      await new FeedbackScreenshotCleanupService(prisma, 'synthetic').run(
        10_000,
      );
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(
        raw
          .prepare(
            'SELECT issue_number, issue_checked_at FROM feedback_screenshots ORDER BY issue_number',
          )
          .all(),
      ).toEqual([
        { issue_number: 2, issue_checked_at: 0 },
        { issue_number: 3, issue_checked_at: 0 },
      ]);
    } finally {
      raw.close();
    }
  });
});
