ALTER TABLE auth_users ADD COLUMN email_verified_at INTEGER;

CREATE TABLE auth_email_challenges (
  email TEXT NOT NULL PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TRIGGER auth_users_revoke_sessions_on_password_change
AFTER UPDATE OF password_hash ON auth_users
WHEN OLD.password_hash IS NOT NEW.password_hash
BEGIN
  DELETE FROM auth_sessions WHERE user_id = NEW.id;
END;
