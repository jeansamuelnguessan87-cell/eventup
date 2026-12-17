-- Demo student ideas (address, description, photos), one per step of the flow (threshold 4, see IDEA_THRESHOLD in wrangler.jsonc).
-- Works on any database: authors are the first two students, supporters are taken among the
-- organizers and admins first, so the students stay free to click "J'y vais" during the demo.
-- Local: part of npm run db:local. Live: run once with --remote --file=db/demo-ideas.sql.
DELETE FROM idea_votes WHERE idea_id IN (SELECT id FROM event_ideas WHERE title IN ('Tournoi de jeux vidéo rétro', 'Soirée karaoké', 'Sortie escalade en salle', 'Cinéma en plein air sur le campus'));
DELETE FROM event_ideas WHERE title IN ('Tournoi de jeux vidéo rétro', 'Soirée karaoké', 'Sortie escalade en salle', 'Cinéma en plein air sur le campus');

-- 1. Validated: an organizer clicks "Je m'en occupe".
INSERT INTO event_ideas (user_id, title, category, period, location, images, pitch, status, validated_at)
SELECT id, 'Tournoi de jeux vidéo rétro', 'tournament', 'un samedi après-midi en janvier', 'Salle polyvalente, 2 rue du Campus, Paris', '["https://picsum.photos/seed/idea-retro/800/500"]',
       'Consoles des années 90 branchées sur écran géant : jeux de course, de combat et de plateforme en équipes de deux.

Phases de poules l''après-midi, finale commentée en direct vers 18 h. Snacks et boissons à prix libre, ramène ta manette si tu en as une.', 'validated', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM users WHERE role = 'student' ORDER BY id LIMIT 1;
INSERT INTO idea_votes (idea_id, user_id)
SELECT (SELECT id FROM event_ideas WHERE title = 'Tournoi de jeux vidéo rétro'), id FROM (
  SELECT id FROM users WHERE id = (SELECT user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Tournoi de jeux vidéo rétro'))
  UNION ALL
  SELECT * FROM (SELECT id FROM users WHERE id != (SELECT user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Tournoi de jeux vidéo rétro'))
                 ORDER BY role = 'student', id LIMIT 3)
);

-- 2. One vote from the threshold: one more "J'y vais" validates it live.
INSERT INTO event_ideas (user_id, title, category, period, location, images, pitch, status)
SELECT id, 'Soirée karaoké', 'party', 'un jeudi soir en janvier', 'Bar Le Micro d''Or, 12 rue de la Roquette, Paris 11e', '["https://picsum.photos/seed/idea-karaoke/800/500"]',
       'Une soirée karaoké dans un bar privatisé pour les étudiants : micro sans fil, écran géant, playlist des années 2000 à aujourd''hui.

Entrée gratuite, boissons à prix étudiant. Pas besoin de savoir chanter, on chante tous faux ensemble !', 'open'
FROM users WHERE role = 'student' ORDER BY id LIMIT 1;
INSERT INTO idea_votes (idea_id, user_id)
SELECT (SELECT id FROM event_ideas WHERE title = 'Soirée karaoké'), id FROM (
  SELECT id FROM users WHERE id = (SELECT user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Soirée karaoké'))
  UNION ALL
  SELECT * FROM (SELECT id FROM users WHERE id != (SELECT user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Soirée karaoké'))
                 ORDER BY role = 'student', id LIMIT 2)
);

-- 3. Just started.
INSERT INTO event_ideas (user_id, title, category, period, location, images, pitch, status)
SELECT id, 'Sortie escalade en salle', 'outing', 'un mercredi après les cours', 'Salle d''escalade Vertigo, 33 rue du Progrès, Montreuil', '[]',
       'Une après-midi de bloc dans une salle d''escalade, débutants bienvenus : les habitués montrent les bases.

On partage le prix des entrées (tarif groupe étudiant) et on finit par un goûter au café de la salle.', 'open'
FROM users WHERE role = 'student' ORDER BY id LIMIT 1 OFFSET 1;
INSERT INTO idea_votes (idea_id, user_id)
SELECT (SELECT id FROM event_ideas WHERE title = 'Sortie escalade en salle'), id FROM (
  SELECT id FROM users WHERE id = (SELECT user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Sortie escalade en salle'))
  UNION ALL
  SELECT * FROM (SELECT id FROM users WHERE id != (SELECT user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Sortie escalade en salle'))
                 ORDER BY role = 'student', id LIMIT 1)
);

-- 4. Waiting for an organizer's approval (seen only by its author and the organizers).
INSERT INTO event_ideas (user_id, title, category, period, location, images, pitch, status)
SELECT id, 'Cinéma en plein air sur le campus', 'outing', 'au printemps', 'Pelouse du campus, entrée principale', '[]',
       'Transats, pop-corn et un grand écran sur la pelouse dès qu''il fait beau. Le film est choisi par vote des étudiants la semaine d''avant.

Prévoir un plaid, le BDE pourrait fournir le matériel de projection.', 'pending'
FROM users WHERE role = 'student' ORDER BY id LIMIT 1 OFFSET 1;
INSERT INTO idea_votes (idea_id, user_id)
SELECT id, user_id FROM event_ideas WHERE id = (SELECT id FROM event_ideas WHERE title = 'Cinéma en plein air sur le campus');
