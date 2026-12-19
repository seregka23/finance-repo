ALTER TABLE auth_email_challenges RENAME COLUMN code_hash TO token_hash;
CREATE UNIQUE INDEX auth_email_challenges_token_hash ON auth_email_challenges(token_hash);
ALTER TABLE auth_email_challenges ADD COLUMN purpose TEXT NOT NULL DEFAULT 'legacy'
  CHECK (purpose IN ('legacy', 'register', 'verify', 'recover'));
ALTER TABLE auth_email_challenges ADD COLUMN browser_hash TEXT;
ALTER TABLE auth_email_challenges ADD COLUMN password_salt TEXT;
ALTER TABLE auth_email_challenges ADD COLUMN password_hash TEXT;
