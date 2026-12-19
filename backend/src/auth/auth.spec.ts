import { afterEach, describe, expect, it, vi } from 'vitest';
import { pbkdf2Sync, scryptSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { AuthService, ApiAuthGuard } from './auth.js';
import type { Database } from '../database/database.types.js';
import { PrismaService } from '../database/prisma.service.js';
import type { ExecutionContext } from '@nestjs/common';

function setup(config = { apiKey: 'test-key', from: 'test@example.com' }) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const file of ['0005_native_auth.sql', '0015_email_verification.sql'])
    db.exec(
      readFileSync(
        new URL(`../../migrations/${file}`, import.meta.url),
        'utf8',
      ),
    );
  function prepare(sql: string) {
    let values: (string | number)[] = [];
    return {
      bind(...args: (string | number)[]) {
        values = args;
        return this;
      },
      async first() {
        return db.prepare(sql).get(...values) ?? null;
      },
      async run() {
        return this.execute();
      },
      async raw({ columnNames = false } = {}) {
        const stmt = db.prepare(sql);
        const columns = stmt.columns().map((column) => column.name);
        const rows = stmt
          .all(...values)
          .map((row) => columns.map((column) => row[column]));
        return columnNames ? [columns, ...rows] : rows;
      },
      execute() {
        const stmt = db.prepare(sql);
        if (sql.startsWith('SELECT'))
          return { results: stmt.all(...values), meta: { changes: 0 } };
        const result = stmt.run(...values);
        return {
          results: [],
          meta: {
            changes: Number(result.changes),
            last_row_id: Number(result.lastInsertRowid),
          },
        };
      },
    };
  }
  const adapter = {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      db.exec('BEGIN');
      try {
        const results = statements.map((s) => s.execute());
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as Database;
  const auth = new AuthService(
    adapter,
    new PrismaService(adapter as unknown as D1Database),
    config,
  );
  const deliveries: { to: string[]; text: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, init) => {
      deliveries.push(JSON.parse(init.body));
      return new Response('{}', { status: 200 });
    }),
  );
  async function code(email = 'user@example.com') {
    await auth.requestCode({ email }, `request-${deliveries.length}`);
    return deliveries.at(-1)!.text.match(/[a-f0-9]{32}/)![0];
  }
  return { db, auth, deliveries, code };
}
afterEach(() => vi.unstubAllGlobals());
const password = 'correct horse battery';

describe('email authentication', () => {
  it('registers only with a fresh email-bound code, then signs in and logs out', async () => {
    const { db, auth, code, deliveries } = setup();
    const first = await code('User@example.com');
    expect(deliveries[0].to).toEqual(['user@example.com']);
    const stored = db.prepare('SELECT * FROM auth_email_challenges').get()!;
    expect(stored.code_hash).not.toContain(first);
    await expect(
      auth.authenticate(
        { email: 'other@example.com', password, code: first },
        'ip',
        true,
      ),
    ).rejects.toMatchObject({ status: 401 });
    const replacement = await code();
    await expect(
      auth.authenticate(
        { email: 'user@example.com', password, code: first },
        'ip',
        true,
      ),
    ).rejects.toMatchObject({ status: 401 });
    const result = await auth.authenticate(
      { email: 'User@example.com', password, code: replacement },
      'ip',
      true,
    );
    expect(await auth.verify(result.token)).toMatchObject({
      email: 'user@example.com',
    });
    expect(
      db.prepare('SELECT * FROM auth_email_challenges').get(),
    ).toBeUndefined();
    await expect(
      auth.authenticate(
        { email: 'user@example.com', password, code: replacement },
        'ip',
        true,
      ),
    ).rejects.toMatchObject({ status: 401 });
    const login = await auth.authenticate(
      { email: 'user@example.com', password },
      'ip',
      false,
    );
    await auth.logout(login.token);
    await expect(auth.verify(login.token)).rejects.toMatchObject({
      status: 401,
    });
  }, 15000);
  it('rejects expired and missing codes', async () => {
    const { db, auth, code } = setup();
    const value = await code();
    db.prepare('UPDATE auth_email_challenges SET expires_at=1').run();
    await expect(
      auth.authenticate(
        { email: 'user@example.com', password, code: value },
        'ip',
        true,
      ),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      auth.authenticate({ email: 'user@example.com', password }, 'ip', true),
    ).rejects.toMatchObject({ status: 400 });
  });
  it('denies legacy sessions, verifies legacy credentials and revokes prior sessions', async () => {
    const { db, auth, code } = setup();
    const salt = '01'.repeat(16);
    const hash = scryptSync(password, Buffer.from(salt, 'hex'), 32, {
      N: 16384,
      r: 8,
      p: 5,
      maxmem: 33554432,
    }).toString('hex');
    db.prepare(
      'INSERT INTO auth_users (id,email,password_algorithm,password_salt,password_hash,created_at) VALUES (?,?,?,?,?,?)',
    ).run('legacy', 'user@example.com', 'scrypt-16384-8-5-v1', salt, hash, 1);
    const oldToken = 'a'.repeat(64);
    const { digest } = await import('./auth.crypto.js');
    db.prepare('INSERT INTO auth_sessions VALUES (?,?,?,?)').run(
      await digest(oldToken),
      'legacy',
      Math.floor(Date.now() / 1000) + 1000,
      1,
    );
    await expect(auth.verify(oldToken)).rejects.toMatchObject({ status: 401 });
    await expect(
      auth.authenticate({ email: 'user@example.com', password }, 'ip', false),
    ).rejects.toMatchObject({
      status: 403,
      response: { error: { code: 'EMAIL_VERIFICATION_REQUIRED' } },
    });
    const value = await code();
    const verified = await auth.authenticate(
      { email: 'user@example.com', password, code: value },
      'ip',
      false,
    );
    expect(await auth.verify(verified.token)).toBeTruthy();
    expect(
      db.prepare('SELECT password_salt FROM auth_users').get()!.password_salt,
    ).not.toBe(salt);
    expect(db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get()!.n).toBe(
      1,
    );
    await expect(
      auth.authenticate(
        { email: 'user@example.com', password, code: value },
        'ip',
        false,
      ),
    ).rejects.toMatchObject({ status: 401 });
  }, 15000);
  it('recovers verified accounts, revokes sessions, and rejects code reuse and legacy recovery', async () => {
    const { db, auth, code } = setup();
    const registered = await auth.authenticate(
      { email: 'user@example.com', password, code: await code() },
      'ip',
      true,
    );
    const value = await code();
    const recovered = await auth.authenticate(
      {
        email: 'user@example.com',
        password: 'new secure password',
        code: value,
      },
      'ip',
      false,
      true,
    );
    await expect(auth.verify(registered.token)).rejects.toMatchObject({
      status: 401,
    });
    expect(await auth.verify(recovered.token)).toBeTruthy();
    await expect(
      auth.authenticate(
        { email: 'user@example.com', password, code: value },
        'ip',
        false,
        true,
      ),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      auth.authenticate({ email: 'user@example.com', password }, 'ip', false),
    ).rejects.toMatchObject({ status: 401 });
    db.prepare('UPDATE auth_users SET email_verified_at=NULL').run();
    await expect(
      auth.authenticate(
        { email: 'user@example.com', password, code: await code() },
        'ip',
        false,
        true,
      ),
    ).rejects.toMatchObject({ status: 401 });
  }, 15000);
  it('throttles issuance and failed attempts, fails closed on delivery, and validates recipients', async () => {
    const { auth, db, code } = setup();
    await expect(
      auth.requestCode({ email: 'a,b@example.com' }, 'ip'),
    ).rejects.toMatchObject({ status: 400 });
    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 500 }));
    await expect(
      auth.requestCode({ email: 'user@example.com' }, 'ip'),
    ).rejects.toMatchObject({ status: 503 });
    expect(
      db.prepare('SELECT * FROM auth_email_challenges').get(),
    ).toBeUndefined();
    for (let i = 0; i < 9; i++) await code();
    await expect(code()).rejects.toMatchObject({ status: 429 });
    for (let i = 0; i < 10; i++)
      await expect(
        auth.authenticate(
          { email: 'target@example.com', password, code: 'a'.repeat(32) },
          `ip${i}`,
          true,
        ),
      ).rejects.toMatchObject({ status: 401 });
    await expect(
      auth.authenticate(
        { email: 'target@example.com', password, code: 'a'.repeat(32) },
        'ip11',
        true,
      ),
    ).rejects.toMatchObject({ status: 429 });
  }, 15000);
  it('supports deployed scrypt and PBKDF2 accounts and rejects unknown algorithms', async () => {
    const { db, auth } = setup();
    db.prepare(
      'INSERT INTO auth_users (id,email,password_algorithm,password_salt,password_hash,created_at,email_verified_at) VALUES (?,?,?,?,?,?,?)',
    ).run(
      'vector',
      'vector@example.com',
      'scrypt-16384-8-5-v1',
      '07'.repeat(16),
      '65a782e7470205259892530b36ca2821766311cb1a8b82f565756297cdf12f8a',
      1,
      1,
    );
    expect(
      (
        await auth.authenticate(
          { email: 'vector@example.com', password: 'synthetic-runtime-probe' },
          'ip',
          false,
        )
      ).email,
    ).toBe('vector@example.com');
    const salt = '01'.repeat(16);
    const hash = pbkdf2Sync(
      password,
      Buffer.from(salt, 'hex'),
      600000,
      32,
      'sha256',
    ).toString('hex');
    db.prepare(
      'INSERT INTO auth_users (id,email,password_algorithm,password_salt,password_hash,created_at,email_verified_at) VALUES (?,?,?,?,?,?,?)',
    ).run(
      'pbkdf',
      'pbkdf@example.com',
      'pbkdf2-sha256-600000-v1',
      salt,
      hash,
      1,
      1,
    );
    expect(
      (
        await auth.authenticate(
          { email: 'pbkdf@example.com', password },
          'ip',
          false,
        )
      ).email,
    ).toBe('pbkdf@example.com');
    const spy = vi
      .spyOn(crypto.subtle, 'deriveBits')
      .mockRejectedValueOnce(
        new DOMException('sensitive details', 'NotSupportedError'),
      );
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(
        auth.authenticate(
          { email: 'pbkdf@example.com', password },
          'ip',
          false,
        ),
      ).rejects.toMatchObject({
        status: 503,
        response: { error: { code: 'AUTH_UNAVAILABLE' } },
      });
      expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive details');
    } finally {
      spy.mockRestore();
      log.mockRestore();
    }
    db.prepare(
      "UPDATE auth_users SET password_algorithm='unknown' WHERE id='pbkdf'",
    ).run();
    await expect(
      auth.authenticate({ email: 'pbkdf@example.com', password }, 'ip', false),
    ).rejects.toMatchObject({ status: 401 });
  }, 15000);
  it('limits IP and resets the email counter after a successful session', async () => {
    const { db, auth, code } = setup();
    await auth.authenticate(
      { email: 'user@example.com', password, code: await code() },
      'register-ip',
      true,
    );
    for (let i = 0; i < 9; i++)
      await auth.throttle('user@example.com', `ip-${i}`);
    await auth.authenticate(
      { email: 'user@example.com', password },
      'valid-ip',
      false,
    );
    expect(
      db
        .prepare(
          "SELECT count(*) AS count FROM auth_throttles WHERE key LIKE 'email:%'",
        )
        .get()!.count,
    ).toBe(1); // issuance has a separate email key
    for (let i = 0; i < 100; i++)
      await auth.throttle(`random${i}@example.com`, 'same-ip');
    await expect(
      auth.throttle('other@example.com', 'same-ip'),
    ).rejects.toMatchObject({ status: 429 });
  }, 15000);
  it('blocks household routes for unverified sessions and allows them after verification', async () => {
    const { db, auth, code } = setup();
    const salt = '02'.repeat(16);
    const hash = scryptSync(password, Buffer.from(salt, 'hex'), 32, {
      N: 16384,
      r: 8,
      p: 5,
      maxmem: 33554432,
    }).toString('hex');
    db.prepare(
      'INSERT INTO auth_users (id,email,password_algorithm,password_salt,password_hash,created_at) VALUES (?,?,?,?,?,?)',
    ).run('legacy', 'user@example.com', 'scrypt-16384-8-5-v1', salt, hash, 1);
    const { digest } = await import('./auth.crypto.js');
    const oldToken = 'b'.repeat(64);
    db.prepare('INSERT INTO auth_sessions VALUES (?,?,?,?)').run(
      await digest(oldToken),
      'legacy',
      Math.floor(Date.now() / 1000) + 1000,
      1,
    );
    const guard = new ApiAuthGuard(auth);
    const request = {
      path: '/api/v1/households',
      method: 'GET',
      get: (key: string) =>
        (
          ({
            cookie: `finance_session=${oldToken}`,
            'x-internal-request-origin': 'https://app.test',
          }) as Record<string, string>
        )[key],
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 401,
    });
    const session = await auth.authenticate(
      { email: 'user@example.com', password, code: await code() },
      'ip',
      false,
    );
    request.get = (key: string) =>
      (
        ({
          cookie: `finance_session=${session.token}`,
          'x-internal-request-origin': 'https://app.test',
        }) as Record<string, string>
      )[key];
    await expect(guard.canActivate(context)).resolves.toBe(true);
  }, 15000);
  it('enforces origin on public endpoints', async () => {
    const { auth } = setup();
    const guard = new ApiAuthGuard(auth);
    const request = {
      path: '/api/v1/auth/request-code',
      method: 'POST',
      get: (key: string) =>
        (
          ({
            origin: 'https://attacker.test',
            'x-internal-request-origin': 'https://app.test',
          }) as Record<string, string>
        )[key],
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 403,
    });
  });
});
