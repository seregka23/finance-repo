import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

describe('email verification migration', () => {
  it('preserves legacy users and sessions and revokes only changed passwords', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(readFileSync(new URL('../migrations/0005_native_auth.sql', import.meta.url), 'utf8'));
      db.exec(`
        INSERT INTO auth_users VALUES ('u1', 'one@example.com', 'alg', 'salt', 'old', 1),
          ('u2', 'two@example.com', 'alg', 'salt', 'other', 2);
        INSERT INTO auth_sessions VALUES ('s1', 'u1', 100, 1), ('s2', 'u2', 100, 1);
      `);
      db.exec(readFileSync(new URL('../migrations/0015_email_verification.sql', import.meta.url), 'utf8'));
      expect(db.prepare('SELECT id, email_verified_at FROM auth_users ORDER BY id').all())
        .toEqual([{ id: 'u1', email_verified_at: null }, { id: 'u2', email_verified_at: null }]);
      expect(db.prepare('SELECT count(*) AS count FROM auth_sessions').get()?.count).toBe(2);
      db.exec("UPDATE auth_users SET password_hash = 'old' WHERE id = 'u1'");
      expect(db.prepare('SELECT count(*) AS count FROM auth_sessions').get()?.count).toBe(2);
      db.exec("UPDATE auth_users SET password_hash = 'new' WHERE id = 'u1'");
      expect(db.prepare('SELECT token_hash FROM auth_sessions').all()).toEqual([{ token_hash: 's2' }]);
      db.exec("INSERT INTO auth_email_challenges VALUES ('one@example.com', 'hash', 100)");
      expect(() => db.exec("INSERT INTO auth_email_challenges VALUES ('one@example.com', 'hash2', 200)")).toThrow();
      expect(() => db.exec("INSERT INTO auth_email_challenges VALUES (NULL, 'hash', 100)")).toThrow();
      expect(() => db.exec("INSERT INTO auth_email_challenges VALUES ('two@example.com', NULL, 100)")).toThrow();
      expect(() => db.exec("INSERT INTO auth_email_challenges VALUES ('two@example.com', 'hash', NULL)")).toThrow();
    } finally {
      db.close();
    }
  });
});
