-- A real page for each student idea: address and photos (the description is event_ideas.pitch, now longer).
ALTER TABLE event_ideas ADD COLUMN location TEXT NOT NULL DEFAULT '';
ALTER TABLE event_ideas ADD COLUMN images TEXT NOT NULL DEFAULT '[]'; -- JSON array of /api/images/N or https:// URLs
