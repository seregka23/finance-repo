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
});
