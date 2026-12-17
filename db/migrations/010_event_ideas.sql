-- Event ideas proposed by students: an organizer approves them before they are shown; once enough people say "J'y vais", an organizer turns
-- the idea into a real event; the supporters get a 24 h head start to register.
CREATE TABLE IF NOT EXISTS event_ideas (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  title        TEXT    NOT NULL,
  category     TEXT    NOT NULL,
  period       TEXT    NOT NULL DEFAULT '',  -- "un jeudi soir en janvier"
  pitch        TEXT    NOT NULL DEFAULT '',
  -- pending: waits for an organizer's approval before anyone else sees it
  status       TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'open', 'validated', 'done')),
  event_id     INTEGER REFERENCES events(id) ON DELETE SET NULL,
  validated_at TEXT,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_ideas_status ON event_ideas(status, created_at);

CREATE TABLE IF NOT EXISTS idea_votes (
  idea_id    INTEGER NOT NULL REFERENCES event_ideas(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (idea_id, user_id)
);

ALTER TABLE events ADD COLUMN idea_id INTEGER;       -- the idea this event comes from
ALTER TABLE events ADD COLUMN priority_until TEXT;   -- until then, only the idea's supporters can register
