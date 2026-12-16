// Calendar views and favorites.
import { router, HttpError, idParam, me, requireUser, EVENT_SELECT, getEvent, origin } from "../app";

export const routes = router();

// ---------- calendar ----------

// Events between two dates (calendar views: day, week, month, year). Cancelled ones are kept, shown struck through.
routes.get("/calendar", async (c) => {
  const from = Date.parse(c.req.query("from") ?? "");
  const to = Date.parse(c.req.query("to") ?? "");
  if (!from || !to || to <= from || to - from > 400 * 86_400_000) throw new HttpError(400, "Période invalide");
  const { results } = await c.env.DB.prepare(
    `${EVENT_SELECT} WHERE e.status IN ('published', 'cancelled') AND e.starts_at >= ? AND e.starts_at < ? ORDER BY e.starts_at LIMIT 500`,
  ).bind(new Date(from).toISOString(), new Date(to).toISOString()).all<{ id: number }>();
  // "mine": events the signed-in user is registered to (or waitlisted for), for the "Mes événements" filter.
  const user = me(c);
  let mine: number[] = [];
  if (user) {
    const r = await c.env.DB.prepare(
      "SELECT event_id FROM registrations WHERE user_id = ? AND status IN ('confirmed', 'waitlist')",
    ).bind(user.id).all<{ event_id: number }>();
    mine = r.results.map((x) => x.event_id);
  }
  return c.json({ events: results, mine });
});

// ---------- favorites & calendar ----------

routes.post("/events/:id/favorite", async (c) => {
  const user = requireUser(c);
  const ev = await getEvent(c, idParam(c));
  await c.env.DB.prepare("INSERT OR IGNORE INTO favorites (user_id, event_id) VALUES (?, ?)").bind(user.id, ev.id).run();
  return c.json({ is_favorite: true });
});

routes.delete("/events/:id/favorite", async (c) => {
  const user = requireUser(c);
  await c.env.DB.prepare("DELETE FROM favorites WHERE user_id = ? AND event_id = ?").bind(user.id, idParam(c)).run();
  return c.json({ is_favorite: false });
});

routes.get("/me/favorites", async (c) => {
  const user = requireUser(c);
  const { results } = await c.env.DB.prepare(
    `${EVENT_SELECT} JOIN favorites f ON f.event_id = e.id
     WHERE f.user_id = ? AND e.status = 'published' ORDER BY e.starts_at`,
  ).bind(user.id).all();
  return c.json({ events: results });
});

// "Add to my calendar" file (works with Google Calendar, Outlook and the iPhone / Android calendars).
routes.get("/events/:id/calendar.ics", async (c) => {
  const ev = await getEvent(c, idParam(c));
  if (ev.status !== "published") throw new HttpError(404, "Événement introuvable");
  const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const text = (v: unknown) => String(v ?? "").replace(/\\/g, "\\\\").replace(/([,;])/g, "\\$1").replace(/\r?\n/g, "\\n");
  const start = new Date(String(ev.starts_at));
  const url = `${origin(c)}/events/${ev.id}`;
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//EventUp//FR", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:event-${ev.id}@eventup`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(ev.ends_at ? new Date(String(ev.ends_at)) : new Date(start.getTime() + 2 * 3_600_000))}`,
    `SUMMARY:${text(ev.title)}`,
    `LOCATION:${text(ev.location)}`,
    `DESCRIPTION:${text(`${String(ev.description ?? "").slice(0, 800)}\n\n${url}`)}`,
    `URL:${url}`,
    "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
  return c.body(`${ics}\r\n`, 200, {
    "Content-Type": "text/calendar; charset=utf-8",
    "Content-Disposition": `attachment; filename="evenement-${ev.id}.ics"`,
  });
});
