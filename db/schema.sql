-- EventUp schema (Cloudflare D1 / SQLite). Safe to run several times.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL,
  email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'organizer', 'admin')),
  email_verified_at TEXT, -- NULL until the user clicks the confirmation link
  avatar_url    TEXT,    -- profile photo (/api/images/<id>), shown when the ticket is scanned
  two_factor_enabled INTEGER NOT NULL DEFAULT 0, -- 1: a code sent by e-mail is asked after the password
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- One-time e-mail confirmation links (only the SHA-256 of the token is stored).
CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_tokens_user ON email_tokens(user_id);

-- Failed logins and signups, used to slow down brute-force attempts (rows older than 15 min are purged).
CREATE TABLE IF NOT EXISTS auth_attempts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  key        TEXT NOT NULL, -- e.g. 'login-email:x@y.z', 'login-ip:1.2.3.4', 'signup-ip:1.2.3.4'
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_key ON auth_attempts(key, created_at);

-- Requests to become organizer. Everyone signs up as a student; an admin approves the request.
CREATE TABLE IF NOT EXISTS organizer_requests (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status     TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  title        TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',
  starts_at    TEXT    NOT NULL, -- ISO 8601, UTC
  ends_at      TEXT,             -- ISO 8601, UTC; NULL: shown as 2 hours
  idea_id      INTEGER,          -- the student idea this event comes from (event_ideas)
  priority_until TEXT,           -- until then, only the idea's supporters can register
  location     TEXT    NOT NULL,
  category     TEXT    NOT NULL CHECK (category IN ('party', 'talk', 'sport', 'workshop', 'outing', 'tournament')),
  image_url    TEXT    NOT NULL DEFAULT '',
  capacity     INTEGER NOT NULL CHECK (capacity > 0),
  organizer_id INTEGER NOT NULL REFERENCES users(id),
  status       TEXT    NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'cancelled', 'removed')),
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_events_starts ON events(status, starts_at);
CREATE INDEX IF NOT EXISTS idx_events_organizer ON events(organizer_id);

-- Remaining places = capacity - count(status = 'confirmed')
CREATE TABLE IF NOT EXISTS registrations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id    INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  status      TEXT    NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'waitlist', 'cancelled')),
  ticket_code TEXT    NOT NULL UNIQUE,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  reminded_at   TEXT, -- day-before reminder e-mail sent
  checked_in_at TEXT, -- ticket scanned at the entrance
  review_asked_at TEXT, -- "give your review" sent after the event
  UNIQUE (user_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_registrations_event ON registrations(event_id, status);

-- Uploaded event pictures (see db/migrations/002_images.sql).
CREATE TABLE IF NOT EXISTS images (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  content_type TEXT    NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  data         BLOB    NOT NULL,
  uploaded_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Password reset links and favorite events (see db/migrations/003_student_features.sql).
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

CREATE TABLE IF NOT EXISTS login_challenges (
  token_hash TEXT    PRIMARY KEY,           -- SHA-256 of the challenge id kept by the browser
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT    NOT NULL,              -- SHA-256 of challenge id + code
  expires_at TEXT    NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,    -- wrong codes typed (5 max, kept across resends)
  resends    INTEGER NOT NULL DEFAULT 0,
  sent_at    TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint   TEXT    PRIMARY KEY,           -- push service URL of one browser / phone
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS notifications (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT    NOT NULL,
  body         TEXT    NOT NULL,
  url          TEXT    NOT NULL,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);

CREATE TABLE IF NOT EXISTS event_questions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id    INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body        TEXT    NOT NULL,
  answer      TEXT,
  answered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  answered_at TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_questions_event ON event_questions(event_id, created_at);

CREATE TABLE IF NOT EXISTS event_reviews (
  event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating     INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment    TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE IF NOT EXISTS question_reports (
  question_id INTEGER NOT NULL REFERENCES event_questions(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (question_id, user_id)
);

CREATE TABLE IF NOT EXISTS event_announcements (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body       TEXT    NOT NULL,
  recipients INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_announcements_event ON event_announcements(event_id, created_at);

CREATE TABLE IF NOT EXISTS event_ideas (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  title        TEXT    NOT NULL,
  category     TEXT    NOT NULL,
  period       TEXT    NOT NULL DEFAULT '',  -- "un jeudi soir en janvier"
  pitch        TEXT    NOT NULL DEFAULT '',   -- the description, shown on the idea's page
  location     TEXT    NOT NULL DEFAULT '',   -- where it would take place
  images       TEXT    NOT NULL DEFAULT '[]', -- JSON array of /api/images/N or https:// URLs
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
