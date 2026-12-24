import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

describe('email verification migration', () => {
  it('preserves legacy users and sessions and revokes only changed passwords', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(
        readFileSync(
          new URL('../migrations/0005_native_auth.sql', import.meta.url),
          'utf8',
        ),
      );
      db.exec(`
        INSERT INTO auth_users VALUES ('u1', 'one@example.com', 'alg', 'salt', 'old', 1),
          ('u2', 'two@example.com', 'alg', 'salt', 'other', 2);
        INSERT INTO auth_sessions VALUES ('s1', 'u1', 100, 1), ('s2', 'u2', 100, 1);
      `);
      db.exec(
        readFileSync(
          new URL('../migrations/0015_email_verification.sql', import.meta.url),
          'utf8',
        ),
      );
      db.exec(
        "INSERT INTO auth_email_challenges VALUES ('legacy@example.com', 'old-code-hash', 99)",
      );
      db.exec(
        readFileSync(
          new URL('../migrations/0016_email_links.sql', import.meta.url),
          'utf8',
        ),
      );
      expect(
        db
          .prepare(
            "SELECT token_hash, purpose, expires_at, browser_hash, password_salt, password_hash FROM auth_email_challenges WHERE email = 'legacy@example.com'",
          )
          .get(),
      ).toEqual({
        token_hash: 'old-code-hash',
        purpose: 'legacy',
        expires_at: 99,
        browser_hash: null,
        password_salt: null,
        password_hash: null,
      });
      expect(
        db
          .prepare('SELECT id, email_verified_at FROM auth_users ORDER BY id')
          .all(),
      ).toEqual([
        { id: 'u1', email_verified_at: null },
        { id: 'u2', email_verified_at: null },
      ]);
      expect(
        db.prepare('SELECT count(*) AS count FROM auth_sessions').get()?.count,
      ).toBe(2);
      db.exec("UPDATE auth_users SET password_hash = 'old' WHERE id = 'u1'");
      expect(
        db.prepare('SELECT count(*) AS count FROM auth_sessions').get()?.count,
      ).toBe(2);
      db.exec("UPDATE auth_users SET password_hash = 'new' WHERE id = 'u1'");
      expect(db.prepare('SELECT token_hash FROM auth_sessions').all()).toEqual([
        { token_hash: 's2' },
      ]);
      db.exec(
        "INSERT INTO auth_email_challenges (email, token_hash, purpose, expires_at) VALUES ('one@example.com', 'hash', 'register', 100)",
      );
      for (const purpose of ['verify', 'recover']) {
        db.prepare(
          'INSERT INTO auth_email_challenges (email, token_hash, purpose, expires_at) VALUES (?, ?, ?, ?)',
        ).run(`${purpose}@example.com`, purpose, purpose, 100);
      }
      for (const values of [
        "'one@example.com', 'hash2', 'verify', 100",
        "'other@example.com', 'hash', 'verify', 100",
        "NULL, 'new', 'verify', 100",
        "'other@example.com', NULL, 'verify', 100",
        "'other@example.com', 'new', NULL, 100",
        "'other@example.com', 'new', 'invalid', 100",
        "'other@example.com', 'new', 'verify', NULL",
      ]) {
        expect(() =>
          db.exec(
            `INSERT INTO auth_email_challenges (email, token_hash, purpose, expires_at) VALUES (${values})`,
          ),
        ).toThrow();
      }
    } finally {
      db.close();
    }
  });
  it('transfers only eligible live links while preserving users and sessions', () => {
    const expectedAlgorithm = 'scrypt-16384-8-5-v1';
    const db = new DatabaseSync(':memory:');
    try {
      for (const migration of [
        '0005_native_auth.sql',
        '0015_email_verification.sql',
        '0016_email_links.sql',
      ]) {
        db.exec(
          readFileSync(
            new URL(`../migrations/${migration}`, import.meta.url),
            'utf8',
          ),
        );
      }
      const now = Math.floor(Date.now() / 1000);
      db.exec(`
        INSERT INTO auth_users (id,email,password_algorithm,password_salt,password_hash,created_at,email_verified_at) VALUES
          ('unverified','unverified@example.com','alg','salt','hash',1,NULL),
          ('verified','verified@example.com','alg','salt','hash',2,1),
          ('mismatch','mismatch@example.com','alg','salt','changed',3,NULL),
          ('conflict','conflict@example.com','alg','salt','hash',4,NULL),
          ('expired','expired-user@example.com','alg','salt','hash',5,NULL);
        INSERT INTO auth_sessions VALUES ('session','verified',9999999999,1);
      `);
      const insert = db.prepare(
        'INSERT INTO auth_email_challenges (email,token_hash,purpose,expires_at,browser_hash,password_salt,password_hash) VALUES (?,?,?,?,?,?,?)',
      );
      insert.run(
        'pending@example.com',
        'pending-token',
        'register',
        now + 900,
        'browser',
        'salt',
        'hash',
      );
      insert.run(
        'conflict@example.com',
        'conflict-token',
        'register',
        now + 900,
        'browser',
        'salt',
        'hash',
      );
      insert.run(
        'incomplete@example.com',
        'incomplete-token',
        'register',
        now + 900,
        null,
        'salt',
        'hash',
      );
      insert.run(
        'expired@example.com',
        'expired-token',
        'register',
        now - 1,
        'browser',
        'salt',
        'hash',
      );
      insert.run(
        'legacy@example.com',
        'legacy-token',
        'legacy',
        now + 900,
        null,
        null,
        null,
      );
      insert.run(
        'unverified@example.com',
        'verify-token',
        'verify',
        now + 900,
        'browser',
        null,
        'hash',
      );
      insert.run(
        'verified@example.com',
        'recover-token',
        'recover',
        now + 900,
        null,
        null,
        'hash',
      );
      insert.run(
        'mismatch@example.com',
        'mismatch-token',
        'verify',
        now + 900,
        'browser',
        null,
        'hash',
      );
      insert.run(
        'expired-user@example.com',
        'expired-user-token',
        'verify',
        now - 1,
        'browser',
        null,
        'hash',
      );
      db.exec(
        readFileSync(
          new URL('../migrations/0017_pending_accounts.sql', import.meta.url),
          'utf8',
        ),
      );
      const pending = db
        .prepare("SELECT * FROM auth_users WHERE email='pending@example.com'")
        .get()!;
      expect(pending.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(pending).toMatchObject({
        password_algorithm: expectedAlgorithm,
        created_at: now,
        registration_pending_since: now,
        token_hash: 'pending-token',
        token_purpose: 'register',
        token_expires_at: now + 900,
        browser_hash: 'browser',
      });
      expect(
        db
          .prepare(
            'SELECT id,registration_pending_since,token_hash,token_purpose FROM auth_users WHERE id != ? ORDER BY id',
          )
          .all(pending.id as string),
      ).toEqual([
        {
          id: 'conflict',
          registration_pending_since: null,
          token_hash: null,
          token_purpose: null,
        },
        {
          id: 'expired',
          registration_pending_since: null,
          token_hash: null,
          token_purpose: null,
        },
        {
          id: 'mismatch',
          registration_pending_since: null,
          token_hash: null,
          token_purpose: null,
        },
        {
          id: 'unverified',
          registration_pending_since: null,
          token_hash: 'verify-token',
          token_purpose: 'verify',
        },
        {
          id: 'verified',
          registration_pending_since: null,
          token_hash: 'recover-token',
          token_purpose: 'recover',
        },
      ]);
      expect(db.prepare('SELECT * FROM auth_sessions').all()).toHaveLength(1);
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='auth_email_challenges'",
          )
          .get(),
      ).toBeUndefined();
      expect(() =>
        db.exec(
          "UPDATE auth_users SET token_purpose='legacy' WHERE id='conflict'",
        ),
      ).toThrow();
      expect(() =>
        db.exec(
          "UPDATE auth_users SET token_hash='verify-token' WHERE id='conflict'",
        ),
      ).toThrow();
      db.exec("UPDATE auth_users SET password_hash='new' WHERE id='verified'");
      expect(db.prepare('SELECT * FROM auth_sessions').all()).toHaveLength(0);
      expect(
        db
          .prepare(
            "SELECT token_hash, token_purpose, token_expires_at, browser_hash FROM auth_users WHERE id='verified'",
          )
          .get(),
      ).toEqual({
        token_hash: null,
        token_purpose: null,
        token_expires_at: null,
        browser_hash: null,
      });
      db.exec(
        "UPDATE auth_users SET password_hash='new', token_hash='rotated-token', token_purpose='register', token_expires_at=123, browser_hash='new-browser' WHERE email='pending@example.com'",
      );
      expect(
        db
          .prepare(
            "SELECT token_hash, token_purpose, token_expires_at, browser_hash FROM auth_users WHERE email='pending@example.com'",
          )
          .get(),
      ).toEqual({
        token_hash: 'rotated-token',
        token_purpose: 'register',
        token_expires_at: 123,
        browser_hash: 'new-browser',
      });
    } finally {
      db.close();
    }
  });
});
