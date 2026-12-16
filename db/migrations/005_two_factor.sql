-- Two-step login: a 6-digit code sent by e-mail after the password, for users who turn it on.
ALTER TABLE users ADD COLUMN two_factor_enabled INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS login_challenges (
  token_hash TEXT    PRIMARY KEY,           -- SHA-256 of the challenge id kept by the browser
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT    NOT NULL,              -- SHA-256 of challenge id + code
  expires_at TEXT    NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,    -- wrong codes typed (5 max, kept across resends)
  resends    INTEGER NOT NULL DEFAULT 0,
  sent_at    TEXT    NOT NULL
);
