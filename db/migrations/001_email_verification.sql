-- For databases created before e-mail confirmation existed. Run once:
--   npx wrangler d1 execute eventup-db --remote --file=db/migrations/001_email_verification.sql
-- (fails with "duplicate column" if already applied; schema.sql already has these for new databases).
ALTER TABLE users ADD COLUMN email_verified_at TEXT;
-- Existing accounts (demo accounts) are considered confirmed.
UPDATE users SET email_verified_at = created_at;
CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_tokens_user ON email_tokens(user_id);
