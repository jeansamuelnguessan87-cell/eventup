-- Demo student ideas, one per step of the flow (threshold 4, see IDEA_THRESHOLD in wrangler.jsonc).
-- Works on any database: authors are the first two students, supporters are taken among the
-- organizers and admins first, so the students stay free to click "J'y vais" during the demo.
-- Local: part of npm run db:local. Live: run once with --remote --file=db/demo-ideas.sql.
DELETE FROM idea_votes WHERE idea_id IN (SELECT id FROM event_ideas WHERE title IN ('Tournoi de jeux vidéo rétro', 'Soirée karaoké', 'Sortie escalade en salle', 'Cinéma en plein air sur le campus'));
DELETE FROM event_ideas WHERE title IN ('Tournoi de jeux vidéo rétro', 'Soirée karaoké', 'Sortie escalade en salle', 'Cinéma en plein air sur le campus');

-- 1. Validated: an organizer clicks "Je m'en occupe".
INSERT INTO event_ideas (user_id, title, category, period, pitch, status, validated_at)
SELECT id, 'Tournoi de jeux vidéo rétro', 'tournament', 'un samedi après-midi en janvier',
       'Consoles des années 90, écran géant, finale commentée.', 'validated', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM users WHERE role = 'student' ORDER BY id LIMIT 1;
INSERT INTO idea_votes (idea_id, user_id)
SELECT (SELECT id FROM event_ideas WHERE title = 'Tournoi de jeux vidéo rétro'), id FROM (
  SELECT id FROM users WHERE id = (SELECT user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Tournoi de jeux vidéo rétro'))
  UNION ALL
  SELECT * FROM (SELECT id FROM users WHERE id != (SELECT user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Tournoi de jeux vidéo rétro'))
                 ORDER BY role = 'student', id LIMIT 3)
);

-- 2. One vote from the threshold: one more "J'y vais" validates it live.
INSERT INTO event_ideas (user_id, title, category, period, pitch, status)
SELECT id, 'Soirée karaoké', 'party', 'un jeudi soir en janvier',
       'Micro, playlist des années 2000, on chante tous faux ensemble.', 'open'
FROM users WHERE role = 'student' ORDER BY id LIMIT 1;
INSERT INTO idea_votes (idea_id, user_id)
SELECT (SELECT id FROM event_ideas WHERE title = 'Soirée karaoké'), id FROM (
  SELECT id FROM users WHERE id = (SELECT user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Soirée karaoké'))
  UNION ALL
  SELECT * FROM (SELECT id FROM users WHERE id != (SELECT user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Soirée karaoké'))
                 ORDER BY role = 'student', id LIMIT 2)
);

-- 3. Just started.
INSERT INTO event_ideas (user_id, title, category, period, pitch, status)
SELECT id, 'Sortie escalade en salle', 'outing', 'un mercredi après les cours',
       'Débutants bienvenus, on partage le prix des entrées.', 'open'
FROM users WHERE role = 'student' ORDER BY id LIMIT 1 OFFSET 1;
INSERT INTO idea_votes (idea_id, user_id)
SELECT (SELECT id FROM event_ideas WHERE title = 'Sortie escalade en salle'), id FROM (
  SELECT id FROM users WHERE id = (SELECT user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Sortie escalade en salle'))
  UNION ALL
  SELECT * FROM (SELECT id FROM users WHERE id != (SELECT user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Sortie escalade en salle'))
                 ORDER BY role = 'student', id LIMIT 1)
);

-- 4. Waiting for an organizer's approval (seen only by its author and the organizers).
INSERT INTO event_ideas (user_id, title, category, period, pitch, status)
SELECT id, 'Cinéma en plein air sur le campus', 'outing', 'au printemps',
       'Transats, pop-corn et un film voté par les étudiants.', 'pending'
FROM users WHERE role = 'student' ORDER BY id LIMIT 1 OFFSET 1;
INSERT INTO idea_votes (idea_id, user_id)
SELECT id, user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Cinéma en plein air sur le campus');
