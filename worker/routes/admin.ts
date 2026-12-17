// Admin console.
import { type Role, type Ctx, router, HttpError, body, idParam, requireUser, EVENT_SELECT, promoteWaitlist } from "../app";
import { deleteAccount } from "./auth";

export const routes = router();

// ---------- admin ----------

routes.get("/admin/events", async (c) => {
  requireUser(c, "admin");
  const { results } = await c.env.DB.prepare(`${EVENT_SELECT} ORDER BY e.starts_at DESC`).all();
  return c.json({ events: results });
});

routes.get("/admin/registrations", async (c) => {
  requireUser(c, "admin");
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.status, r.ticket_code, r.created_at, u.id AS user_id, u.name AS user_name, u.email AS user_email,
            e.id AS event_id, e.title AS event_title, e.starts_at
     FROM registrations r JOIN users u ON u.id = r.user_id JOIN events e ON e.id = r.event_id
     ORDER BY r.created_at DESC LIMIT 500`,
  ).all();
  return c.json({ registrations: results });
});

routes.get("/admin/stats", async (c) => {
  requireUser(c, "admin");
  const row = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM users) AS users,
            (SELECT COUNT(*) FROM users WHERE role = 'organizer') AS organizers,
            (SELECT COUNT(*) FROM organizer_requests WHERE status = 'pending') AS pending_organizers,
            (SELECT COUNT(*) FROM events WHERE status = 'published') AS published_events,
            (SELECT COUNT(*) FROM registrations WHERE status = 'confirmed') AS confirmed_registrations,
            (SELECT COUNT(*) FROM registrations WHERE checked_in_at IS NOT NULL) AS checked_in,
            (SELECT COUNT(*) FROM event_questions) AS questions,
            (SELECT COUNT(DISTINCT question_id) FROM question_reports) AS reported_questions,
            (SELECT ROUND(AVG(rating), 1) FROM event_reviews) AS average_rating,
            (SELECT COUNT(*) FROM event_reviews) AS reviews,
            (SELECT COUNT(*) FROM event_ideas) AS ideas,
            (SELECT COUNT(*) FROM event_ideas WHERE status = 'done') AS ideas_done`,
  ).first();
  // New users, events and registrations per week (Monday to Sunday), last 8 weeks.
  const monday = new Date();
  monday.setUTCHours(0, 0, 0, 0);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const starts = Array.from({ length: 8 }, (_, i) => monday.getTime() - (7 - i) * 7 * 86_400_000);
  const since = new Date(starts[0]).toISOString();
  const series = async (table: string) => {
    const { results } = await c.env.DB.prepare(`SELECT created_at FROM ${table} WHERE created_at >= ?`).bind(since).all<{ created_at: string }>();
    const counts = starts.map(() => 0);
    for (const r of results) counts[Math.min(7, Math.floor((Date.parse(r.created_at) - starts[0]) / (7 * 86_400_000)))]++;
    return counts;
  };
  const [users, events, registrations] = await Promise.all([series("users"), series("events"), series("registrations")]);
  return c.json({ stats: row, weeks: starts.map((t) => new Date(t).toISOString()), series: { users, events, registrations } });
});

routes.get("/admin/users", async (c) => {
  requireUser(c, "admin");
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.name, u.email, u.role, u.created_at, u.email_verified_at IS NOT NULL AS email_verified,
            r.status AS organizer_request, r.created_at AS requested_at,
            (SELECT COUNT(*) FROM events e WHERE e.organizer_id = u.id AND e.status != 'removed') AS events_count,
            (SELECT COUNT(*) FROM registrations g WHERE g.user_id = u.id AND g.status != 'cancelled') AS registrations_count
     FROM users u LEFT JOIN organizer_requests r ON r.user_id = u.id
     ORDER BY (r.status = 'pending') DESC, u.created_at DESC`,
  ).all();
  return c.json({ users: results });
});

// Change any account's role, admin included. An admin cannot change or delete their own account,
// so there is always at least one admin left.
export async function adminTarget(c: Ctx) {
  const admin = requireUser(c, "admin");
  const id = idParam(c);
  if (id === admin.id) throw new HttpError(403, "Impossible de modifier votre propre compte");
  const target = await c.env.DB.prepare("SELECT id, name, role FROM users WHERE id = ?").bind(id)
    .first<{ id: number; name: string; role: Role }>();
  if (!target) throw new HttpError(404, "Utilisateur introuvable");
  return target;
}

routes.put("/admin/users/:id/role", async (c) => {
  const target = await adminTarget(c);
  const role = (await body(c)).role;
  if (role !== "student" && role !== "organizer" && role !== "admin") throw new HttpError(400, "Rôle invalide");
  const now = new Date().toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET role = ? WHERE id = ?").bind(role, target.id),
    role === "organizer"
      ? c.env.DB.prepare(
          `INSERT INTO organizer_requests (user_id, status, decided_at) VALUES (?1, 'approved', ?2)
           ON CONFLICT (user_id) DO UPDATE SET status = 'approved', decided_at = ?2`,
        ).bind(target.id, now)
      : c.env.DB.prepare("DELETE FROM organizer_requests WHERE user_id = ?").bind(target.id),
  ]);
  return c.json({ ok: true });
});

// Deletes an account with its sessions, registrations and its cancelled or removed events.
// Refused while the user still has events online: remove them first.
routes.delete("/admin/users/:id", async (c) => {
  await deleteAccount(c, await adminTarget(c));
  return c.json({ ok: true });
});

routes.post("/admin/users/:id/verify-email", async (c) => {
  requireUser(c, "admin");
  await c.env.DB.prepare("UPDATE users SET email_verified_at = ? WHERE id = ? AND email_verified_at IS NULL")
    .bind(new Date().toISOString(), idParam(c)).run();
  return c.json({ ok: true });
});

routes.post("/admin/users/:id/reject-organizer", async (c) => {
  requireUser(c, "admin");
  const id = idParam(c);
  await c.env.DB.prepare("UPDATE organizer_requests SET status = 'rejected', decided_at = ? WHERE user_id = ? AND status = 'pending'")
    .bind(new Date().toISOString(), id).run();
  return c.json({ ok: true });
});

routes.delete("/admin/events/:id", async (c) => {
  requireUser(c, "admin");
  const id = idParam(c);
  await c.env.DB.prepare("UPDATE events SET status = 'removed' WHERE id = ?").bind(id).run();
  return c.json({ ok: true });
});

// Puts a removed or cancelled event back online.
routes.post("/admin/events/:id/restore", async (c) => {
  requireUser(c, "admin");
  await c.env.DB.prepare("UPDATE events SET status = 'published' WHERE id = ? AND status != 'published'").bind(idParam(c)).run();
  return c.json({ ok: true });
});

routes.delete("/admin/registrations/:id", async (c) => {
  requireUser(c, "admin");
  const reg = await c.env.DB.prepare("SELECT event_id FROM registrations WHERE id = ?").bind(idParam(c)).first<{ event_id: number }>();
  if (!reg) throw new HttpError(404, "Inscription introuvable");
  await c.env.DB.prepare("UPDATE registrations SET status = 'cancelled' WHERE id = ?").bind(idParam(c)).run();
  await promoteWaitlist(c, reg.event_id);
  return c.json({ ok: true });
});
