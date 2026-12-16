-- Wipes all data. Used by `npm run db:reset:local` only (never run it on the remote database before the demo).
DELETE FROM registrations;
DELETE FROM sessions;
DELETE FROM email_tokens;
DELETE FROM question_reports;
DELETE FROM event_reviews;
DELETE FROM event_questions;
DELETE FROM notifications;
DELETE FROM push_subscriptions;
DELETE FROM login_challenges;
DELETE FROM password_resets;
DELETE FROM favorites;
DELETE FROM auth_attempts;
DELETE FROM organizer_requests;
DELETE FROM events;
DELETE FROM images;
DELETE FROM users;
DELETE FROM sqlite_sequence;
