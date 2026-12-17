// Public events, registrations and tickets, organizer tools and check-in at the entrance.
import { newTicketCode } from "../auth";
import { fmtWhen } from "../emails";
import { type Ctx, CATEGORIES, LISTING_GRACE_MS, router, HttpError, body, str, idParam, me, requireUser, EVENT_SELECT, type EventRow, getEvent, canManage, parseEventInput, promoteWaitlist, origin, mail, sendTicketMail, notify, countAttempts, recordAttempts, requireVerified, isVerified } from "../app";
import { checkPriority, isSupporter, linkIdeaToEvent } from "./ideas";

export const routes = router();

// ---------- events (public) ----------

routes.get("/events", async (c) => {
  const where = ["e.status = 'published'", "e.starts_at >= ?"];
  const params: unknown[] = [new Date(Date.now() - LISTING_GRACE_MS).toISOString()];
  const category = c.req.query("category");
  if (category && (CATEGORIES as readonly string[]).includes(category)) {
    where.push("e.category = ?");
    params.push(category);
  }
  const search = c.req.query("q")?.trim();
  if (search) {
    where.push("(e.title LIKE ? OR e.location LIKE ? OR e.description LIKE ?)");
    const like = `%${search}%`;
    params.push(like, like, like);
  }
  const { results } = await c.env.DB.prepare(`${EVENT_SELECT} WHERE ${where.join(" AND ")} ORDER BY e.starts_at`)
    .bind(...params).all();
  return c.json({ events: results });
});

routes.get("/events/:id", async (c) => {
  const ev = await getEvent(c, idParam(c));
  const user = me(c);
  if (ev.status !== "published" && !canManage(user, ev)) {
    // Cancelled events stay visible to people who had a place.
    const reg = user && ev.status === "cancelled"
      ? await c.env.DB.prepare("SELECT 1 FROM registrations WHERE user_id = ? AND event_id = ?").bind(user.id, ev.id).first()
      : null;
    if (!reg) throw new HttpError(404, "Événement introuvable");
  }
  const mine = user
    ? await c.env.DB.prepare("SELECT status, ticket_code FROM registrations WHERE user_id = ? AND event_id = ?")
        .bind(user.id, ev.id).first<{ status: string; ticket_code: string }>()
    : null;
  const favorite = user
    ? await c.env.DB.prepare("SELECT 1 FROM favorites WHERE user_id = ? AND event_id = ?").bind(user.id, ev.id).first()
    : null;
  const idea = ev.idea_id
    ? await c.env.DB.prepare(
        `SELECT i.id, u.name AS author, (SELECT COUNT(*) FROM idea_votes v WHERE v.idea_id = i.id) AS votes
         FROM event_ideas i LEFT JOIN users u ON u.id = i.user_id WHERE i.id = ?`,
      ).bind(Number(ev.idea_id)).first()
    : null;
  return c.json({
    event: ev,
    my_registration: mine && mine.status !== "cancelled" ? mine : null,
    can_manage: canManage(user, ev),
    is_favorite: Boolean(favorite),
    idea,
    is_supporter: await isSupporter(c, ev.idea_id, user?.id),
  });
});

// ---------- registrations ----------

routes.post("/events/:id/register", async (c) => {
  const user = requireUser(c);
  requireVerified(user);
  const ev = await getEvent(c, idParam(c));
  if (ev.status !== "published") throw new HttpError(409, "Cet événement n'est plus ouvert aux inscriptions");
  await checkPriority(c, ev, user.id);

  const existing = await c.env.DB.prepare("SELECT status FROM registrations WHERE user_id = ? AND event_id = ?")
    .bind(user.id, ev.id).first<{ status: string }>();
  if (existing && existing.status !== "cancelled") return c.json({ status: existing.status });

  // Single conditional statement: D1 runs it atomically, so places can never be oversold.
  const hasRoom = `(SELECT COUNT(*) FROM registrations WHERE event_id = ?1 AND status = 'confirmed') < (SELECT capacity FROM events WHERE id = ?1)`;
  const now = new Date().toISOString();
  const db = c.env.DB;
  let changes: number;
  if (existing) {
    changes = (await db.prepare(`UPDATE registrations SET status = 'confirmed', created_at = ?3 WHERE event_id = ?1 AND user_id = ?2 AND ${hasRoom}`)
      .bind(ev.id, user.id, now).run()).meta.changes;
  } else {
    changes = (await db.prepare(`INSERT INTO registrations (event_id, user_id, status, ticket_code, created_at) SELECT ?1, ?2, 'confirmed', ?3, ?4 WHERE ${hasRoom}`)
      .bind(ev.id, user.id, newTicketCode(), now).run()).meta.changes;
  }
  const ticket = async () => ({
    name: user.name, email: user.email, title: String(ev.title), starts_at: String(ev.starts_at), location: String(ev.location),
    ticket_code: (await db.prepare("SELECT ticket_code FROM registrations WHERE user_id = ? AND event_id = ?").bind(user.id, ev.id)
      .first<{ ticket_code: string }>())?.ticket_code ?? "",
  });
  if (changes) {
    sendTicketMail(c, await ticket(), "confirmed");
    return c.json({ status: "confirmed" }, 201);
  }

  // Full: join the waitlist.
  if (existing) {
    await db.prepare("UPDATE registrations SET status = 'waitlist', created_at = ? WHERE event_id = ? AND user_id = ?")
      .bind(now, ev.id, user.id).run();
  } else {
    await db.prepare("INSERT INTO registrations (event_id, user_id, status, ticket_code, created_at) VALUES (?, ?, 'waitlist', ?, ?)")
      .bind(ev.id, user.id, newTicketCode(), now).run();
  }
  sendTicketMail(c, await ticket(), "waitlist");
  return c.json({ status: "waitlist" }, 201);
});

routes.delete("/events/:id/register", async (c) => {
  const user = requireUser(c);
  const eventId = idParam(c);
  await c.env.DB.prepare("UPDATE registrations SET status = 'cancelled' WHERE user_id = ? AND event_id = ? AND status != 'cancelled'")
    .bind(user.id, eventId).run();
  await promoteWaitlist(c, eventId);
  return c.json({ ok: true });
});

// Gives a confirmed ticket to a friend who has an EventUp account, instead of cancelling it.
// The ticket gets a new code: the old QR code no longer works.
routes.post("/events/:id/register/transfer", async (c) => {
  const user = requireUser(c);
  const ev = await getEvent(c, idParam(c));
  if (ev.status !== "published") throw new HttpError(409, "Cet événement n'est plus ouvert");
  if (Date.parse(String(ev.starts_at)) <= Date.now()) throw new HttpError(409, "L'événement a commencé : le billet ne peut plus être cédé");
  const key = `transfer:${user.id}`;
  if ((await countAttempts(c, key)) >= 10) throw new HttpError(429, "Trop d'essais, réessayez dans 15 minutes");
  await recordAttempts(c, key);
  const email = str((await body(c)).email, "e-mail", 3, 200).toLowerCase();
  const reg = await c.env.DB.prepare(
    "SELECT id, checked_in_at FROM registrations WHERE event_id = ? AND user_id = ? AND status = 'confirmed'",
  ).bind(ev.id, user.id).first<{ id: number; checked_in_at: string | null }>();
  if (!reg) throw new HttpError(409, "Tu n'as pas de billet confirmé pour cet événement");
  if (reg.checked_in_at) throw new HttpError(409, "Ce billet a déjà été validé à l'entrée");
  const friend = await c.env.DB.prepare("SELECT id, name, email, email_verified_at IS NOT NULL AS email_verified FROM users WHERE email = ?")
    .bind(email).first<{ id: number; name: string; email: string; email_verified: number }>();
  if (!friend) throw new HttpError(404, "Aucun compte EventUp avec cet e-mail : ton ami doit d'abord s'inscrire");
  if (friend.id === user.id) throw new HttpError(400, "C'est ton propre e-mail");
  if (!isVerified(c, friend.email_verified)) throw new HttpError(409, `${friend.name} doit d'abord confirmer son adresse e-mail`);
  const has = await c.env.DB.prepare("SELECT status FROM registrations WHERE event_id = ? AND user_id = ? AND status != 'cancelled'")
    .bind(ev.id, friend.id).first<{ status: string }>();
  if (has?.status === "confirmed") throw new HttpError(409, `${friend.name} a déjà un billet`);
  const code = newTicketCode();
  const db = c.env.DB;
  const [, moved] = await db.batch([
    // The friend's old row (cancelled or waitlist) gives way: one registration per person and event.
    db.prepare("DELETE FROM registrations WHERE event_id = ? AND user_id = ?").bind(ev.id, friend.id),
    db.prepare(
      `UPDATE registrations SET user_id = ?, ticket_code = ?, reminded_at = NULL, review_asked_at = NULL
       WHERE id = ? AND user_id = ? AND status = 'confirmed' AND checked_in_at IS NULL`,
    ).bind(friend.id, code, reg.id, user.id),
  ]);
  if (!moved.meta.changes) throw new HttpError(409, "Le billet vient de changer, réessaie");
  const first = friend.name.split(" ")[0];
  mail(c, friend.email, {
    subject: `${user.name} t'offre son billet : ${ev.title}`,
    greeting: `Salut ${first},`,
    lines: [`${user.name} t'a cédé sa place pour « ${ev.title} ».`, "Ton billet (avec son QR code) est dans l'app, à présenter à l'entrée."],
    details: [["Quand", fmtWhen(String(ev.starts_at))], ["Où", String(ev.location)], ["Billet n°", code]],
    button: { label: "Voir mon billet", url: `${origin(c)}/tickets` },
    footer: "Tu ne peux pas venir ? Annule depuis l'app pour libérer la place.",
  });
  await notify(c.env, (p) => c.executionCtx.waitUntil(p), friend.id, {
    title: "Tu as reçu un billet 🎟️",
    body: `${user.name} t'a cédé sa place : ${ev.title}`,
    url: "/tickets",
  });
  return c.json({ ok: true, to: friend.name });
});

routes.get("/me/registrations", async (c) => {
  const user = requireUser(c);
  const { results } = await c.env.DB.prepare(
    `SELECT r.id AS registration_id, r.status AS registration_status, r.ticket_code, r.created_at AS registered_at, r.checked_in_at,
            e.id, e.title, e.starts_at, e.location, e.category, e.image_url, e.status, u.name AS organizer_name
     FROM registrations r JOIN events e ON e.id = r.event_id JOIN users u ON u.id = e.organizer_id
     WHERE r.user_id = ? AND r.status != 'cancelled' AND e.status != 'removed'
     ORDER BY e.starts_at`,
  ).bind(user.id).all();
  return c.json({ registrations: results });
});

// ---------- organizer ----------

// repeat_weeks (0 to 12): also creates the same event on the following weeks (club sessions...).
routes.post("/events", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const data = await body(c);
  const e = parseEventInput(data);
  const repeat = Number(data.repeat_weeks ?? 0);
  if (!Number.isInteger(repeat) || repeat < 0 || repeat > 12) throw new HttpError(400, "Répétition : 12 semaines au plus");
  // Made from a validated student idea: checked before creating anything.
  const ideaId = data.idea_id ? Number(data.idea_id) : null;
  if (ideaId) {
    const idea = await c.env.DB.prepare("SELECT status FROM event_ideas WHERE id = ?").bind(ideaId).first<{ status: string }>();
    if (idea?.status !== "validated") throw new HttpError(409, "Cette idée n'attend plus d'organisateur");
  }
  const week = 7 * 86_400_000;
  const shifted = (iso: string | null, i: number) => (iso ? new Date(Date.parse(iso) + i * week).toISOString() : null);
  const results = await c.env.DB.batch(
    Array.from({ length: repeat + 1 }, (_, i) =>
      c.env.DB.prepare(
        `INSERT INTO events (title, description, starts_at, ends_at, location, category, image_url, capacity, organizer_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(e.title, e.description, shifted(e.starts_at, i), shifted(e.ends_at, i), e.location, e.category, e.image_url, e.capacity, user.id),
    ),
  );
  const firstId = Number(results[0].meta.last_row_id);
  if (ideaId) await linkIdeaToEvent(c, ideaId, firstId);
  return c.json({ event: await getEvent(c, firstId), created: results.length }, 201);
});

routes.put("/events/:id", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  if (!canManage(user, ev)) throw new HttpError(403, "Vous ne pouvez modifier que vos événements");
  if (ev.status === "removed") throw new HttpError(409, "Événement retiré par l'administration");
  const e = parseEventInput(await body(c));
  if (e.capacity < ev.registered_count) {
    throw new HttpError(400, `Il y a déjà ${ev.registered_count} inscrits : impossible de descendre en dessous`);
  }
  await c.env.DB.prepare(
    `UPDATE events SET title = ?, description = ?, starts_at = ?, ends_at = ?, location = ?, category = ?, image_url = ?, capacity = ? WHERE id = ?`,
  ).bind(e.title, e.description, e.starts_at, e.ends_at, e.location, e.category, e.image_url, e.capacity, ev.id).run();
  await promoteWaitlist(c, ev.id);
  return c.json({ event: await getEvent(c, ev.id) });
});

routes.post("/events/:id/cancel", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  if (!canManage(user, ev)) throw new HttpError(403, "Vous ne pouvez annuler que vos événements");
  await c.env.DB.prepare("UPDATE events SET status = 'cancelled' WHERE id = ? AND status = 'published'").bind(ev.id).run();
  return c.json({ event: await getEvent(c, ev.id) });
});

routes.get("/organizer/events", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const { results } = await c.env.DB.prepare(`${EVENT_SELECT} WHERE e.organizer_id = ? AND e.status != 'removed' ORDER BY e.starts_at DESC`)
    .bind(user.id).all();
  return c.json({ events: results });
});

routes.get("/events/:id/attendees", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  if (!canManage(user, ev)) throw new HttpError(403, "Accès refusé");
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.status, r.ticket_code, r.created_at, r.checked_in_at, u.name, u.email, u.avatar_url
     FROM registrations r JOIN users u ON u.id = r.user_id
     WHERE r.event_id = ? AND r.status != 'cancelled' ORDER BY r.status, r.created_at`,
  ).bind(ev.id).all();
  return c.json({ event: ev, attendees: results });
});

// Spreadsheet export of the attendee list (UTF-8 with BOM so Excel shows accents).
routes.get("/events/:id/attendees.csv", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  if (!canManage(user, ev)) throw new HttpError(403, "Accès refusé");
  const { results } = await c.env.DB.prepare(
    `SELECT u.name, u.email, r.status, r.ticket_code, r.created_at, r.checked_in_at
     FROM registrations r JOIN users u ON u.id = r.user_id
     WHERE r.event_id = ? AND r.status != 'cancelled' ORDER BY r.status, r.created_at`,
  ).bind(ev.id).all<Record<string, string | null>>();
  // Quotes every cell and neutralises formulas (=, +, -, @) so the file cannot run anything in Excel.
  const cell = (v: string | null) => `"${(v && /^[=+\-@]/.test(v) ? `'${v}` : (v ?? "")).replace(/"/g, '""')}"`;
  const status = (s: string | null) => (s === "confirmed" ? "Confirmé" : "Liste d'attente");
  const lines = [
    ["Nom", "E-mail", "Statut", "Billet", "Inscrit le", "Entrée scannée le"].map(cell).join(";"),
    ...results.map((r) => [r.name, r.email, status(r.status), r.ticket_code, r.created_at, r.checked_in_at].map(cell).join(";")),
  ];
  const slug = String(ev.title).normalize("NFD").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "evenement";
  return c.body(`\uFEFF${lines.join("\r\n")}\r\n`, 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="inscrits-${slug}.csv"`,
    "Cache-Control": "no-store",
  });
});

// Ticket code from what the scanner read: the ticket link (https://<site>/t/<code>),
// the older QR format (EVENTUP:<event>:<code>) or the code typed by hand.
export function ticketCode(raw: unknown): string {
  const text = String(raw ?? "").trim().toUpperCase();
  const code = /^HTTPS?:\/\/[^/]+\/T\/([0-9A-F]+)\/?$/.exec(text)?.[1] ?? /^EVENTUP:\d+:([0-9A-F]+)$/.exec(text)?.[1] ?? text;
  if (!/^[0-9A-F]{6,20}$/.test(code)) throw new HttpError(400, "Code de billet invalide");
  return code;
}

export type TicketRow = { id: number; event_id: number; user_id: number; status: string; checked_in_at: string | null; name: string; email: string; avatar_url: string | null };
export const TICKET_SELECT = `SELECT r.id, r.event_id, r.user_id, r.status, r.checked_in_at, u.name, u.email, u.avatar_url
  FROM registrations r JOIN users u ON u.id = r.user_id WHERE r.ticket_code = ?`;

// Scans a ticket at the entrance. Any organizer can do it (club members help at the door), not only the event's owner.
export async function checkInTicket(c: Ctx, ev: EventRow, rawCode: unknown, at: string) {
  const reg = await c.env.DB.prepare(TICKET_SELECT).bind(ticketCode(rawCode)).first<TicketRow>();
  if (!reg) throw new HttpError(404, "Billet inconnu");
  if (reg.event_id !== ev.id) throw new HttpError(409, `${reg.name} : ce billet est pour un autre événement`);
  if (reg.status !== "confirmed") {
    throw new HttpError(409, `${reg.name} : ${reg.status === "waitlist" ? "sur liste d'attente, pas de place" : "inscription annulée"}`);
  }
  const holder = { name: reg.name, avatar_url: reg.avatar_url };
  if (reg.checked_in_at) return { result: "already" as const, ...holder, checked_in_at: reg.checked_in_at };
  const res = await c.env.DB.prepare("UPDATE registrations SET checked_in_at = ? WHERE id = ? AND checked_in_at IS NULL").bind(at, reg.id).run();
  if (!res.meta.changes) return { result: "already" as const, ...holder, checked_in_at: at };
  await tellCheckedIn(c, reg, ev, at);
  return { result: "ok" as const, ...holder, checked_in_at: at };
}

routes.post("/events/:id/checkin", async (c) => {
  requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  return c.json(await checkInTicket(c, ev, (await body(c)).code, new Date().toISOString()));
});

// Offline scanning: the scanner downloads the ticket list before the doors open...
routes.get("/events/:id/checkin-list", async (c) => {
  requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  const { results } = await c.env.DB.prepare(
    `SELECT r.ticket_code AS code, r.checked_in_at, u.name, u.avatar_url
     FROM registrations r JOIN users u ON u.id = r.user_id WHERE r.event_id = ? AND r.status = 'confirmed'`,
  ).bind(ev.id).all();
  return c.json({ tickets: results, saved_at: new Date().toISOString() });
});

// ...and sends the entries scanned without network once it is back (scan time kept, at most 24 h back).
routes.post("/events/:id/checkin/sync", async (c) => {
  requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  const items = (await body(c)).items;
  if (!Array.isArray(items) || items.length > 500) throw new HttpError(400, "Liste invalide");
  const now = Date.now();
  const results = [];
  for (const item of items as { code?: unknown; at?: unknown }[]) {
    const t = Date.parse(String(item?.at ?? ""));
    const at = new Date(Number.isNaN(t) ? now : Math.min(now, Math.max(now - 86_400_000, t))).toISOString();
    try {
      results.push({ code: String(item?.code ?? ""), ...(await checkInTicket(c, ev, item?.code, at)) });
    } catch (e) {
      results.push({ code: String(item?.code ?? ""), result: "error" as const, error: e instanceof HttpError ? e.message : "Erreur" });
    }
  }
  return c.json({ results });
});

// Page opened by the ticket QR code: holder (name, photo) and event. The code itself is the secret,
// as on a paper ticket; no e-mail is shown. Any organizer can check the ticket in from it.
routes.get("/tickets/:code", async (c) => {
  const code = ticketCode(c.req.param("code"));
  const reg = await c.env.DB.prepare(TICKET_SELECT).bind(code).first<TicketRow>();
  if (!reg) throw new HttpError(404, "Billet introuvable");
  const ev = await getEvent(c, reg.event_id);
  return c.json({
    ticket_code: code,
    status: reg.status,
    checked_in_at: reg.checked_in_at,
    holder: { name: reg.name, avatar_url: reg.avatar_url },
    event: {
      id: ev.id, title: ev.title, description: ev.description, category: ev.category, location: ev.location,
      starts_at: ev.starts_at, image_url: ev.image_url, status: ev.status,
    },
    can_check_in: ["organizer", "admin"].includes(c.get("user")?.role ?? ""),
  });
});

// The ticket holder learns their ticket was scanned: e-mail + phone notification
// (also a safeguard: if someone else used their ticket, they find out at once).
export async function tellCheckedIn(c: Ctx, reg: TicketRow, ev: EventRow, at: string) {
  const time = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }).format(new Date(at));
  const title = String(ev.title);
  mail(c, reg.email, {
    subject: `Billet validé : ${title}`,
    greeting: `Salut ${reg.name.split(" ")[0]},`,
    lines: [`Ton billet vient d'être scanné à l'entrée à ${time}. Bon événement !`],
    details: [["Événement", title], ["Entrée", time]],
    button: { label: "Voir mon billet", url: `${origin(c)}/tickets` },
    footer: "Si ce n'est pas toi qui es entré, préviens l'organisateur de l'événement.",
  });
  await notify(c.env, (p) => c.executionCtx.waitUntil(p), reg.user_id, {
    title: "Billet validé ✓",
    body: `${title} : entrée enregistrée à ${time}. Bon événement !`,
    url: "/tickets",
  });
}
