import { afterEach, describe, expect, it, vi } from 'vitest';
import { pbkdf2Sync, scryptSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { AuthService, ApiAuthGuard } from './auth.js';
import { AuthController } from './auth.controller.js';
import type { Database } from '../database/database.types.js';
import { PrismaService } from '../database/prisma.service.js';
import type { ExecutionContext } from '@nestjs/common';

function setup(config = { apiKey: 'test-key', from: 'test@example.com' }) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const file of [
    '0005_native_auth.sql',
    '0015_email_verification.sql',
    '0016_email_links.sql',
    '0017_pending_accounts.sql',
  ])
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
  function link() {
    return deliveries
      .at(-1)!
      .text.match(/#auth=(register|verify|recover)&token=([a-f0-9]{64})/)![2];
  }
  return { db, auth, deliveries, link };
}
afterEach(() => vi.unstubAllGlobals());
const password = 'correct horse battery';

describe('email authentication', () => {
  const email = 'user@example.com';
  const base = 'https://app.test';
  const credentials = { email, password };
  const invalid = {
    status: 401,
    response: { error: { code: 'INVALID_LINK' } },
  };
  async function register(env: ReturnType<typeof setup>) {
    const browser = await env.auth.register(credentials, 'register-ip', base);
    return { browser: browser!, token: env.link() };
  }
  function legacy(db: DatabaseSync) {
    const salt = '01'.repeat(16);
    const hash = scryptSync(password, Buffer.from(salt, 'hex'), 32, {
      N: 16384,
      r: 8,
      p: 5,
      maxmem: 33554432,
    }).toString('hex');
    db.prepare(
      'INSERT INTO auth_users (id,email,password_algorithm,password_salt,password_hash,created_at) VALUES (?,?,?,?,?,?)',
    ).run('legacy', email, 'scrypt-16384-8-5-v1', salt, hash, 1);
  }
  it('issues 15-minute purpose-bound links, replaces and consumes them once', async () => {
    const env = setup();
    const first = await register(env);
    const stored = env.db.prepare('SELECT * FROM auth_users').get()!;
    expect(stored.token_hash).not.toBe(first.token);
    expect(stored.browser_hash).not.toBe(first.browser);
    expect(
      Number(stored.token_expires_at) - Math.floor(Date.now() / 1000),
    ).toBeGreaterThanOrEqual(899);
    expect(
      Number(stored.token_expires_at) - Math.floor(Date.now() / 1000),
    ).toBeLessThanOrEqual(900);
    expect(env.deliveries[0].text).toContain(
      `${base}/#auth=register&token=${first.token}`,
    );
    const second = await register(env);
    await expect(
      env.auth.confirm(
        { purpose: 'register', token: first.token },
        'ip',
        first.browser,
      ),
    ).rejects.toMatchObject(invalid);
    await expect(
      env.auth.confirm(
        { purpose: 'verify', token: second.token },
        'ip',
        second.browser,
      ),
    ).rejects.toMatchObject(invalid);
    const session = await env.auth.confirm(
      { purpose: 'register', token: second.token },
      'ip',
      second.browser,
    );
    expect(await env.auth.verify(session.token)).toMatchObject({ email });
    await expect(
      env.auth.confirm(
        { purpose: 'register', token: second.token },
        'ip',
        second.browser,
      ),
    ).rejects.toMatchObject(invalid);
    const login = await env.auth.login(credentials, 'ip', base);
    if ('token' in login) {
      await env.auth.logout(login.token);
      await expect(env.auth.verify(login.token)).rejects.toMatchObject({
        status: 401,
      });
    } else throw new Error('Expected session');
  }, 15000);
  it('keeps pending accounts isolated and rotates credentials on re-registration', async () => {
    const env = setup();
    const first = await env.auth.register(
      { email, password: 'attacker password' },
      'ip1',
      base,
    );
    const oldToken = env.link();
    const pending = env.db
      .prepare('SELECT * FROM auth_users WHERE email=?')
      .get(email)!;
    expect(pending.registration_pending_since).not.toBeNull();
    expect(pending.email_verified_at).toBeNull();
    expect(pending.token_purpose).toBe('register');
    expect(
      env.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get()!.n,
    ).toBe(0);
    await env.auth.requestRecovery({ email }, 'ip2', base);
    expect(env.deliveries).toHaveLength(1);
    const login = await env.auth.login(
      { email, password: 'attacker password' },
      'ip3',
      base,
    );
    expect(login).toHaveProperty('pending', true);
    expect(env.deliveries.at(-1)!.text).toContain('#auth=register&');
    expect(
      env.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get()!.n,
    ).toBe(0);
    await env.auth.register(credentials, 'ip4', base);
    const token = env.link();
    await expect(
      env.auth.confirm({ purpose: 'register', token: oldToken }, 'ip5', first),
    ).rejects.toMatchObject(invalid);
    await expect(
      env.auth.confirm(
        { purpose: 'register', token, password: 'attacker password' },
        'ip6',
        'other',
      ),
    ).rejects.toMatchObject({ status: 401 });
    const session = await env.auth.confirm(
      { purpose: 'register', token, password },
      'ip7',
      'other',
    );
    expect(await env.auth.verify(session.token)).toMatchObject({ email });
  }, 15000);
  it('never overwrites legacy or verified accounts and enforces the pending lifetime', async () => {
    const env = setup();
    legacy(env.db);
    const before = env.db.prepare('SELECT * FROM auth_users').get();
    await env.auth.register(
      { email, password: 'replacement password' },
      'ip1',
      base,
    );
    expect(env.db.prepare('SELECT * FROM auth_users').get()).toEqual(before);
    expect(env.deliveries).toHaveLength(0);
    const verified = setup();
    const challenge = await register(verified);
    await verified.auth.confirm(
      { purpose: 'register', token: challenge.token },
      'ip',
      challenge.browser,
    );
    const saved = verified.db.prepare('SELECT * FROM auth_users').get();
    await verified.auth.register(
      { email, password: 'replacement password' },
      'ip2',
      base,
    );
    expect(verified.db.prepare('SELECT * FROM auth_users').get()).toEqual(
      saved,
    );
    const expired = setup();
    const pending = await register(expired);
    expired.db
      .prepare(
        'UPDATE auth_users SET registration_pending_since=?, token_expires_at=?',
      )
      .run(
        Math.floor(Date.now() / 1000) - 86400,
        Math.floor(Date.now() / 1000) + 3600,
      );
    await expect(
      expired.auth.confirm(
        { purpose: 'register', token: pending.token },
        'ip',
        pending.browser,
      ),
    ).rejects.toMatchObject(invalid);
    await expect(
      expired.auth.login(credentials, 'ip2', base),
    ).rejects.toMatchObject({ status: 401 });
  }, 15000);
  it('requires the originating browser or the correct password and rejects expiry', async () => {
    const env = setup();
    const challenge = await register(env);
    await expect(
      env.auth.confirm(
        { purpose: 'register', token: challenge.token },
        'ip',
        'wrong',
      ),
    ).rejects.toMatchObject({
      status: 403,
      response: { error: { code: 'PASSWORD_REQUIRED' } },
    });
    await expect(
      env.auth.confirm(
        {
          purpose: 'register',
          token: challenge.token,
          password: 'incorrect password',
        },
        'ip',
        'wrong',
      ),
    ).rejects.toMatchObject({
      status: 401,
      response: { error: { code: 'INVALID_CREDENTIALS' } },
    });
    await expect(
      env.auth.confirm(
        { purpose: 'register', token: challenge.token, password: null },
        'ip',
        'wrong',
      ),
    ).rejects.toMatchObject({ status: 400 });
    const session = await env.auth.confirm(
      { purpose: 'register', token: challenge.token, password },
      'ip',
      'wrong',
    );
    expect(await env.auth.verify(session.token)).toBeTruthy();
    const other = setup();
    const expired = await register(other);
    other.db.prepare('UPDATE auth_users SET token_expires_at=1').run();
    await expect(
      other.auth.confirm(
        { purpose: 'register', token: expired.token },
        'ip',
        expired.browser,
      ),
    ).rejects.toMatchObject(invalid);
  }, 15000);
  it('denies old legacy sessions before and after confirmation', async () => {
    const env = setup();
    legacy(env.db);
    const { digest } = await import('./auth.crypto.js');
    const old = 'a'.repeat(64);
    env.db
      .prepare('INSERT INTO auth_sessions VALUES (?,?,?,?)')
      .run(
        await digest(old),
        'legacy',
        Math.floor(Date.now() / 1000) + 1000,
        1,
      );
    await expect(env.auth.verify(old)).rejects.toMatchObject({ status: 401 });
    const pending = await env.auth.login(credentials, 'ip', base);
    if (!('pending' in pending)) throw new Error('Expected pending');
    const token = env.link();
    const session = await env.auth.confirm(
      { purpose: 'verify', token, password },
      'ip',
      'different-browser',
    );
    expect(await env.auth.verify(session.token)).toBeTruthy();
    await expect(env.auth.verify(old)).rejects.toMatchObject({ status: 401 });
    expect(
      env.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get()!.n,
    ).toBe(1);
  }, 15000);
  it('recovers verified users only, revokes sessions and never creates one', async () => {
    const env = setup();
    const challenge = await register(env);
    const session = await env.auth.confirm(
      { purpose: 'register', token: challenge.token },
      'ip',
      challenge.browser,
    );
    await env.auth.requestRecovery({ email }, 'recovery-ip', base);
    const token = env.link();
    await expect(
      env.auth.confirm({ purpose: 'register', token }, 'ip', challenge.browser),
    ).rejects.toMatchObject(invalid);
    await env.auth.recover({ token, password: 'new secure password' }, 'ip');
    await expect(env.auth.verify(session.token)).rejects.toMatchObject({
      status: 401,
    });
    expect(
      env.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get()!.n,
    ).toBe(0);
    await expect(
      env.auth.recover({ token, password }, 'ip'),
    ).rejects.toMatchObject(invalid);
    await expect(env.auth.login(credentials, 'ip', base)).rejects.toMatchObject(
      { status: 401 },
    );
    const other = setup();
    legacy(other.db);
    await other.auth.requestRecovery({ email }, 'ip', base);
    expect(other.deliveries).toHaveLength(0);
  }, 15000);
  it('rejects a recovery link after an independent password change', async () => {
    const env = setup();
    const challenge = await register(env);
    await env.auth.confirm(
      { purpose: 'register', token: challenge.token },
      'ip',
      challenge.browser,
    );
    await env.auth.requestRecovery({ email }, 'recovery-ip', base);
    const token = env.link();
    env.db
      .prepare('UPDATE auth_users SET password_hash = ? WHERE email = ?')
      .run('changed', email);
    await expect(
      env.auth.recover({ token, password: 'new secure password' }, 'ip'),
    ).rejects.toMatchObject(invalid);
  }, 15000);
  it('throttles requests and fails closed on delivery with a random pending cookie', async () => {
    const env = setup();
    await expect(
      env.auth.register({ email: 'a,b@example.com', password }, 'ip', base),
    ).rejects.toMatchObject({ status: 400 });
    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 500 }));
    expect(await env.auth.register(credentials, 'ip', base)).toMatch(
      /^[a-f0-9]{64}$/,
    );
    expect(
      env.db.prepare('SELECT * FROM auth_users').get()!.token_hash,
    ).toBeNull();
    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 500 }));
    const headers: Record<string, string> = {};
    const req = {
      get: (key: string) =>
        ({
          'x-internal-client-ip': 'controller-ip',
          'x-internal-request-origin': base,
        })[key as 'x-internal-client-ip' | 'x-internal-request-origin'],
    };
    const res = {
      setHeader: (key: string, value: string) => {
        headers[key] = value;
      },
    };
    expect(
      await new AuthController(env.auth).register(
        credentials,
        req as never,
        res as never,
      ),
    ).toEqual({ pending: true });
    expect(headers['Set-Cookie']).toMatch(
      /^finance_pending=[a-f0-9]{64}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=900; Secure$/,
    );
    for (let i = 0; i < 9; i++)
      await env.auth.throttle('target@example.com', `ip${i}`);
    await env.auth.throttle('target@example.com', 'ip9');
    await expect(
      env.auth.throttle('target@example.com', 'ip10'),
    ).rejects.toMatchObject({ status: 429 });
    for (let i = 0; i < 100; i++)
      await env.auth.throttle(`random${i}@example.com`, 'same-ip');
    await expect(
      env.auth.throttle('other@example.com', 'same-ip'),
    ).rejects.toMatchObject({ status: 429 });
  }, 15000);
  it('supports scrypt and PBKDF2 accounts, rejects unknown algorithms and clears email throttle', async () => {
    const env = setup();
    const salt = '01'.repeat(16);
    const hash = pbkdf2Sync(
      password,
      Buffer.from(salt, 'hex'),
      600000,
      32,
      'sha256',
    ).toString('hex');
    env.db
      .prepare(
        'INSERT INTO auth_users (id,email,password_algorithm,password_salt,password_hash,created_at,email_verified_at) VALUES (?,?,?,?,?,?,?)',
      )
      .run('pbkdf', email, 'pbkdf2-sha256-600000-v1', salt, hash, 1, 1);
    const login = await env.auth.login(credentials, 'ip', base);
    expect('token' in login).toBe(true);
    const { digest } = await import('./auth.crypto.js');
    expect(
      env.db
        .prepare('SELECT * FROM auth_throttles WHERE key=?')
        .get(`email:${await digest(email)}`),
    ).toBeUndefined();
    env.db
      .prepare(
        "UPDATE auth_users SET password_algorithm='unknown' WHERE id='pbkdf'",
      )
      .run();
    await expect(env.auth.login(credentials, 'ip', base)).rejects.toMatchObject(
      { status: 401 },
    );
    const other = setup();
    const challenge = await register(other);
    await other.auth.confirm(
      { purpose: 'register', token: challenge.token },
      'ip',
      challenge.browser,
    );
    expect('token' in (await other.auth.login(credentials, 'ip', base))).toBe(
      true,
    );
  }, 15000);
  it('requires trusted origins on all public endpoints and authenticates private routes', async () => {
    const { auth } = setup();
    const guard = new ApiAuthGuard(auth);
    for (const path of [
      '/api/v1/auth/register',
      '/api/v1/auth/login',
      '/api/v1/auth/confirm',
      '/api/v1/auth/request-recovery',
      '/api/v1/auth/recover',
    ]) {
      let caller = 'https://attacker.test';
      const request = {
        path,
        method: 'POST',
        get: (key: string) =>
          ({ origin: caller, 'x-internal-request-origin': 'https://app.test' })[
            key as 'origin' | 'x-internal-request-origin'
          ],
      };
      const context = {
        switchToHttp: () => ({ getRequest: () => request }),
      } as unknown as ExecutionContext;
      await expect(guard.canActivate(context)).rejects.toMatchObject({
        status: 403,
      });
      caller = 'https://app.test';
      await expect(guard.canActivate(context)).resolves.toBe(true);
    }
    const request = {
      path: '/api/v1/auth/request-code',
      method: 'POST',
      get: (key: string) =>
        ({
          origin: 'https://app.test',
          'x-internal-request-origin': 'https://app.test',
        })[key as 'origin' | 'x-internal-request-origin'],
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 401,
    });
  });
});
