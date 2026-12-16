-- Password reset, reminders, check-in and favorites, for databases created before them. Run once:
--   npx wrangler d1 execute eventup-db --remote --file=db/migrations/003_student_features.sql
-- (fails with "duplicate column" if already applied; schema.sql already has these for new databases).
ALTER TABLE registrations ADD COLUMN reminded_at TEXT;
ALTER TABLE registrations ADD COLUMN checked_in_at TEXT;
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT    NOT NULL
);
CREATE TABLE IF NOT EXISTS favorites (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (user_id, event_id)
);
