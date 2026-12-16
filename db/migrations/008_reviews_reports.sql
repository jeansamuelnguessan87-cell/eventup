-- End time of events, reviews after the event, reports on public questions.
ALTER TABLE events ADD COLUMN ends_at TEXT;               -- NULL: shown as 2 hours
ALTER TABLE registrations ADD COLUMN review_asked_at TEXT; -- "give your review" sent after the event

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
