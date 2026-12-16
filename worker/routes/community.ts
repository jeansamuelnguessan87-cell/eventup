// Attendance stats, public questions under events, reviews after the event.
import { type Ctx, router, HttpError, body, str, idParam, me, requireUser, getEvent, canManage, origin, mail, notify, wakeDevices, countAttempts, recordAttempts, requireVerified } from "../app";

export const routes = router();

// ---------- attendance stats (event organizer) ----------

export const parisTime = (iso: string) => new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }).format(new Date(iso));

routes.get("/events/:id/stats", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  if (!canManage(user, ev)) throw new HttpError(403, "Accès refusé");
  const { results } = await c.env.DB.prepare(
    `SELECT r.status, r.checked_in_at, u.name, u.avatar_url FROM registrations r JOIN users u ON u.id = r.user_id
     WHERE r.event_id = ? AND r.status != 'cancelled' ORDER BY u.name`,
  ).bind(ev.id).all<{ status: string; checked_in_at: string | null; name: string; avatar_url: string | null }>();
  const confirmed = results.filter((r) => r.status === "confirmed");
  const entered = confirmed.filter((r) => r.checked_in_at);
  // Arrivals per quarter of an hour, Paris time.
  const buckets = new Map<number, number>();
  for (const r of entered) {
    const t = Date.parse(r.checked_in_at!);
    const q = t - (t % (15 * 60_000));
    buckets.set(q, (buckets.get(q) ?? 0) + 1);
  }
  const arrivals = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([t, count]) => ({ at: new Date(t).toISOString(), label: parisTime(new Date(t).toISOString()), count }));
  const peak = arrivals.reduce<(typeof arrivals)[number] | null>((best, a) => (!best || a.count > best.count ? a : best), null);
  return c.json({
    confirmed: confirmed.length,
    entered: entered.length,
    waitlist: results.length - confirmed.length,
    capacity: ev.capacity,
    rate: confirmed.length ? Math.round((entered.length / confirmed.length) * 100) : 0,
    started: Date.parse(String(ev.starts_at)) <= Date.now(),
    first_entry: entered.length ? parisTime(entered.map((r) => r.checked_in_at!).sort()[0]) : null,
    peak,
    arrivals,
    absents: confirmed.filter((r) => !r.checked_in_at).map((r) => ({ name: r.name, avatar_url: r.avatar_url })),
  });
});

// ---------- public questions under an event ----------

export const MAX_QUESTIONS_PER_USER = 10; // per 15 minutes

// ---------- announcements from the organizer ----------

// A Worker request may open only a few dozen outside connections (push services, mail server):
// every recipient gets the notification in the app, the first ones also a push and an e-mail.
const MAX_PUSH = 25;
const MAX_MAILS = 20;

routes.get("/events/:id/announcements", async (c) => {
  const ev = await getEvent(c, idParam(c));
  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.body, a.created_at, a.recipients, u.name AS author
     FROM event_announcements a LEFT JOIN users u ON u.id = a.user_id
     WHERE a.event_id = ? ORDER BY a.created_at DESC LIMIT 20`,
  ).bind(ev.id).all();
  return c.json({ announcements: results, can_manage: canManage(me(c), ev) });
});

// The event's organizer (or an admin) writes to everyone registered: notification, e-mail, and the event page.
routes.post("/events/:id/announcements", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  if (!canManage(user, ev)) throw new HttpError(403, "Seul l'organisateur de l'événement peut écrire aux inscrits");
  const data = await body(c);
  const text = str(data.body, "message", 2, 500);
  const statuses = data.include_waitlist === true ? ["confirmed", "waitlist"] : ["confirmed"];
  const key = `announce:${ev.id}`;
  if ((await countAttempts(c, key)) >= 3) throw new HttpError(429, "3 messages par quart d'heure au plus pour un événement");
  await recordAttempts(c, key);

  const db = c.env.DB;
  const inStatus = `r.status IN (${statuses.map(() => "?").join(", ")})`;
  const title = `📣 ${ev.title}`;
  const url = `/events/${ev.id}#announcements`;
  const [created, inserted, people, devices] = await db.batch([
    db.prepare("INSERT INTO event_announcements (event_id, user_id, body) VALUES (?, ?, ?)").bind(ev.id, user.id, text),
    db.prepare(
      `INSERT INTO notifications (user_id, title, body, url)
       SELECT r.user_id, ?, ?, ? FROM registrations r WHERE r.event_id = ? AND ${inStatus} AND r.user_id != ?`,
    ).bind(title, text, url, ev.id, ...statuses, user.id),
    db.prepare(
      `SELECT u.name, u.email FROM registrations r JOIN users u ON u.id = r.user_id
       WHERE r.event_id = ? AND ${inStatus} AND r.user_id != ? ORDER BY r.created_at LIMIT ${MAX_MAILS}`,
    ).bind(ev.id, ...statuses, user.id),
    db.prepare(
      `SELECT p.endpoint FROM push_subscriptions p JOIN registrations r ON r.user_id = p.user_id
       WHERE r.event_id = ? AND ${inStatus} AND r.user_id != ? LIMIT ${MAX_PUSH}`,
    ).bind(ev.id, ...statuses, user.id),
  ]);
  const recipients = inserted.meta.changes;
  await db.prepare("UPDATE event_announcements SET recipients = ? WHERE id = ?").bind(recipients, created.meta.last_row_id).run();
  if (c.env.VAPID_PRIVATE_KEY) {
    wakeDevices(c.env, (p) => c.executionCtx.waitUntil(p), (devices.results as { endpoint: string }[]).map((d) => d.endpoint));
  }
  for (const p of people.results as { name: string; email: string }[]) {
    mail(c, p.email, {
      subject: `Message de l'organisateur : ${ev.title}`,
      greeting: `Salut ${p.name.split(" ")[0]},`,
      lines: [`${user.name} a un message pour les inscrits de « ${ev.title} » :`, text],
      button: { label: "Voir l'événement", url: `${origin(c)}${url}` },
      footer: "Tu reçois ce message parce que tu es inscrit à cet événement.",
    });
  }
  return c.json({ ok: true, recipients }, 201);
});

routes.delete("/events/:id/announcements/:aid", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  if (!canManage(user, ev)) throw new HttpError(403, "Accès refusé");
  await c.env.DB.prepare("DELETE FROM event_announcements WHERE id = ? AND event_id = ?").bind(Number(c.req.param("aid")), ev.id).run();
  return c.json({ ok: true });
});

routes.get("/events/:id/questions", async (c) => {
  const ev = await getEvent(c, idParam(c));
  const user = me(c);
  const { results } = await c.env.DB.prepare(
    `SELECT q.id, q.user_id, q.body, q.answer, q.answered_at, q.created_at, u.name, u.avatar_url, a.name AS answered_by,
            EXISTS (SELECT 1 FROM question_reports qr WHERE qr.question_id = q.id AND qr.user_id = ?2) AS reported
     FROM event_questions q JOIN users u ON u.id = q.user_id LEFT JOIN users a ON a.id = q.answered_by
     WHERE q.event_id = ?1 ORDER BY q.created_at`,
  ).bind(ev.id, user?.id ?? 0).all<{ id: number; user_id: number; body: string; answer: string | null; answered_at: string | null; created_at: string; name: string; avatar_url: string | null; answered_by: string | null; reported: number }>();
  const manage = canManage(user, ev);
  return c.json({
    can_answer: manage,
    questions: results.map(({ user_id, reported, ...q }) => ({
      ...q,
      mine: user?.id === user_id,
      can_delete: manage || user?.id === user_id,
      reported: Boolean(reported),
    })),
  });
});

routes.post("/events/:id/questions", async (c) => {
  const user = requireUser(c);
  requireVerified(user);
  const ev = await getEvent(c, idParam(c));
  if (ev.status !== "published") throw new HttpError(409, "Cet événement n'accepte plus de questions");
  const text = str((await body(c)).body, "question", 2, 500);
  const key = `question:${user.id}`;
  if ((await countAttempts(c, key)) >= MAX_QUESTIONS_PER_USER) throw new HttpError(429, "Trop de questions, réessayez dans 15 minutes");
  await recordAttempts(c, key);
  const res = await c.env.DB.prepare("INSERT INTO event_questions (event_id, user_id, body) VALUES (?, ?, ?)").bind(ev.id, user.id, text).run();
  if (user.id !== ev.organizer_id) {
    await notify(c.env, (p) => c.executionCtx.waitUntil(p), ev.organizer_id, {
      title: `Nouvelle question : ${ev.title}`,
      body: `${user.name.split(" ")[0]} : ${text.length > 120 ? `${text.slice(0, 117)}…` : text}`,
      url: `/events/${ev.id}#questions`,
    });
  }
  return c.json({ id: res.meta.last_row_id }, 201);
});

export async function getQuestion(c: Ctx, eventId: number) {
  const q = await c.env.DB.prepare(
    "SELECT q.id, q.user_id, q.body, u.name, u.email FROM event_questions q JOIN users u ON u.id = q.user_id WHERE q.id = ? AND q.event_id = ?",
  ).bind(Number(c.req.param("qid")), eventId).first<{ id: number; user_id: number; body: string; name: string; email: string }>();
  if (!q) throw new HttpError(404, "Question introuvable");
  return q;
}

// The event's organizer (or an admin) answers; the person who asked is told by notification and e-mail.
routes.put("/events/:id/questions/:qid/answer", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  if (!canManage(user, ev)) throw new HttpError(403, "Seul l'organisateur de l'événement peut répondre");
  const q = await getQuestion(c, ev.id);
  const answer = str((await body(c)).answer, "réponse", 1, 1000);
  await c.env.DB.prepare("UPDATE event_questions SET answer = ?, answered_by = ?, answered_at = ? WHERE id = ?")
    .bind(answer, user.id, new Date().toISOString(), q.id).run();
  if (q.user_id !== user.id) {
    const url = `/events/${ev.id}#questions`;
    await notify(c.env, (p) => c.executionCtx.waitUntil(p), q.user_id, {
      title: `Réponse à ta question 💬`,
      body: `${ev.title} : ${answer.length > 120 ? `${answer.slice(0, 117)}…` : answer}`,
      url,
    });
    mail(c, q.email, {
      subject: `Réponse à ta question : ${ev.title}`,
      greeting: `Salut ${q.name.split(" ")[0]},`,
      lines: [`L'organisateur de « ${ev.title} » a répondu à ta question.`],
      details: [["Ta question", q.body], ["Réponse", answer]],
      button: { label: "Voir l'événement", url: `${origin(c)}${url}` },
    });
  }
  return c.json({ ok: true });
});

routes.delete("/events/:id/questions/:qid", async (c) => {
  const user = requireUser(c);
  const ev = await getEvent(c, idParam(c));
  const q = await getQuestion(c, ev.id);
  if (q.user_id !== user.id && !canManage(user, ev)) throw new HttpError(403, "Accès refusé");
  await c.env.DB.prepare("DELETE FROM event_questions WHERE id = ?").bind(q.id).run();
  return c.json({ ok: true });
});

// Anyone signed in can report someone else's question; admins see reported ones first in the console.
routes.post("/events/:id/questions/:qid/report", async (c) => {
  const user = requireUser(c);
  const ev = await getEvent(c, idParam(c));
  const q = await getQuestion(c, ev.id);
  if (q.user_id === user.id) throw new HttpError(400, "Tu ne peux pas signaler ta propre question");
  const key = `report:${user.id}`;
  if ((await countAttempts(c, key)) >= 20) throw new HttpError(429, "Trop de signalements, réessayez dans 15 minutes");
  await recordAttempts(c, key);
  await c.env.DB.prepare("INSERT OR IGNORE INTO question_reports (question_id, user_id) VALUES (?, ?)").bind(q.id, user.id).run();
  return c.json({ ok: true });
});

routes.get("/admin/questions", async (c) => {
  requireUser(c, "admin");
  const { results } = await c.env.DB.prepare(
    `SELECT q.id, q.event_id, q.body, q.answer, q.created_at, e.title AS event_title, u.name, u.email,
            (SELECT COUNT(*) FROM question_reports qr WHERE qr.question_id = q.id) AS reports
     FROM event_questions q JOIN events e ON e.id = q.event_id JOIN users u ON u.id = q.user_id
     ORDER BY reports DESC, q.created_at DESC LIMIT 300`,
  ).all();
  return c.json({ questions: results });
});

// The admin keeps a reported question: its reports are cleared.
routes.delete("/admin/questions/:qid/reports", async (c) => {
  requireUser(c, "admin");
  await c.env.DB.prepare("DELETE FROM question_reports WHERE question_id = ?").bind(Number(c.req.param("qid"))).run();
  return c.json({ ok: true });
});

// ---------- reviews after the event ----------

// Average of all reviews on an organizer's events.
export async function organizerRating(db: D1Database, organizerId: number) {
  const r = await db.prepare(
    `SELECT ROUND(AVG(rv.rating), 1) AS average, COUNT(*) AS count
     FROM event_reviews rv JOIN events e ON e.id = rv.event_id WHERE e.organizer_id = ?`,
  ).bind(organizerId).first<{ average: number | null; count: number }>();
  return { average: r?.average ?? null, count: r?.count ?? 0 };
}

routes.get("/events/:id/reviews", async (c) => {
  const ev = await getEvent(c, idParam(c));
  const user = me(c);
  const { results } = await c.env.DB.prepare(
    `SELECT rv.user_id, rv.rating, rv.comment, rv.created_at, u.name, u.avatar_url,
            (r.checked_in_at IS NOT NULL) AS verified
     FROM event_reviews rv JOIN users u ON u.id = rv.user_id
     LEFT JOIN registrations r ON r.event_id = rv.event_id AND r.user_id = rv.user_id
     WHERE rv.event_id = ? ORDER BY rv.created_at DESC LIMIT 100`,
  ).bind(ev.id).all<{ user_id: number; rating: number; comment: string; created_at: string; name: string; avatar_url: string | null; verified: number }>();
  const started = Date.parse(String(ev.starts_at)) <= Date.now();
  const attended = user && started
    ? await c.env.DB.prepare("SELECT 1 FROM registrations WHERE event_id = ? AND user_id = ? AND status = 'confirmed'").bind(ev.id, user.id).first()
    : null;
  const count = results.length;
  return c.json({
    average: count ? Math.round((results.reduce((s, r) => s + r.rating, 0) / count) * 10) / 10 : null,
    count,
    started,
    can_review: Boolean(attended),
    organizer: await organizerRating(c.env.DB, Number(ev.organizer_id)),
    reviews: results.map(({ user_id, verified, ...r }) => ({ ...r, verified: Boolean(verified), mine: user_id === user?.id })),
  });
});

// One review per participant (confirmed registration), once the event has started; sending again updates it.
routes.put("/events/:id/review", async (c) => {
  const user = requireUser(c);
  const ev = await getEvent(c, idParam(c));
  if (Date.parse(String(ev.starts_at)) > Date.now()) throw new HttpError(409, "Tu pourras donner ton avis une fois l'événement commencé");
  const reg = await c.env.DB.prepare("SELECT 1 FROM registrations WHERE event_id = ? AND user_id = ? AND status = 'confirmed'").bind(ev.id, user.id).first();
  if (!reg) throw new HttpError(403, "Seuls les participants peuvent donner leur avis");
  const data = await body(c);
  const rating = Number(data.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(400, "Note de 1 à 5");
  const comment = typeof data.comment === "string" ? data.comment.trim().slice(0, 600) : "";
  await c.env.DB.prepare(
    `INSERT INTO event_reviews (event_id, user_id, rating, comment) VALUES (?, ?, ?, ?)
     ON CONFLICT (event_id, user_id) DO UPDATE SET rating = excluded.rating, comment = excluded.comment,
       created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  ).bind(ev.id, user.id, rating, comment).run();
  return c.json({ ok: true });
});

routes.delete("/events/:id/review", async (c) => {
  const user = requireUser(c);
  await c.env.DB.prepare("DELETE FROM event_reviews WHERE event_id = ? AND user_id = ?").bind(idParam(c), user.id).run();
  return c.json({ ok: true });
});

routes.get("/organizer/rating", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  return c.json(await organizerRating(c.env.DB, user.id));
});
