-- Keep existing users out of pending-account cleanup, including unverified users.
ALTER TABLE auth_users ADD COLUMN registration_pending_since INTEGER;
ALTER TABLE auth_users ADD COLUMN token_hash TEXT;
ALTER TABLE auth_users ADD COLUMN token_purpose TEXT CHECK (token_purpose IN ('register', 'verify', 'recover'));
ALTER TABLE auth_users ADD COLUMN token_expires_at INTEGER;
ALTER TABLE auth_users ADD COLUMN browser_hash TEXT;
CREATE UNIQUE INDEX auth_users_token_hash ON auth_users(token_hash);
CREATE INDEX auth_users_registration_pending_since ON auth_users(registration_pending_since);

-- Only registrations that can still be completed become pending accounts.
INSERT INTO auth_users (id, email, password_algorithm, password_salt, password_hash, created_at,
  registration_pending_since, token_hash, token_purpose, token_expires_at, browser_hash)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
  substr(lower(hex(randomblob(2))), 2) || '-' ||
  substr('89ab', (random() & 3) + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' ||
  lower(hex(randomblob(6))),
  c.email, 'scrypt-16384-8-5-v1', c.password_salt, c.password_hash, c.expires_at - 900,
  c.expires_at - 900, c.token_hash, c.purpose, c.expires_at, c.browser_hash
FROM auth_email_challenges c
WHERE c.purpose = 'register' AND c.expires_at > unixepoch()
  AND c.email = lower(c.email) AND length(c.email) <= 254
  AND c.password_salt IS NOT NULL AND c.password_hash IS NOT NULL AND c.browser_hash IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM auth_users u WHERE u.email = c.email);

-- Preserve only links that remain eligible for their existing account.
UPDATE auth_users SET
  token_hash = (SELECT c.token_hash FROM auth_email_challenges c WHERE c.email = auth_users.email),
  token_purpose = (SELECT c.purpose FROM auth_email_challenges c WHERE c.email = auth_users.email),
  token_expires_at = (SELECT c.expires_at FROM auth_email_challenges c WHERE c.email = auth_users.email),
  browser_hash = (SELECT c.browser_hash FROM auth_email_challenges c WHERE c.email = auth_users.email)
WHERE EXISTS (
  SELECT 1 FROM auth_email_challenges c WHERE c.email = auth_users.email
    AND c.expires_at > unixepoch() AND c.password_hash = auth_users.password_hash
    AND ((c.purpose = 'verify' AND auth_users.email_verified_at IS NULL)
      OR (c.purpose = 'recover' AND auth_users.email_verified_at IS NOT NULL))
);
DROP TABLE auth_email_challenges;

-- Invalidate links issued against an older password, unless the same write
-- explicitly replaces the token (as when a pending registration is renewed).
CREATE TRIGGER auth_users_clear_token_on_password_change
AFTER UPDATE OF password_hash ON auth_users
WHEN OLD.password_hash IS NOT NEW.password_hash
  AND NEW.token_hash IS NOT NULL AND NEW.token_hash IS OLD.token_hash
BEGIN
  UPDATE auth_users SET token_hash = NULL, token_purpose = NULL,
    token_expires_at = NULL, browser_hash = NULL WHERE id = NEW.id;
END;
