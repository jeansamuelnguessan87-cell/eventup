import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { hashPassword, verifyPassword, newToken, sha256, newTicketCode } from "./auth";
import { sendMail } from "./mail";

type Role = "student" | "organizer" | "admin";
type User = { id: number; name: string; email: string; role: Role; email_verified: boolean };
type Bindings = {
  DB: D1Database;
  // Gmail account used to send mail (secrets): SMTP_PASS is a Google "app password".
  SMTP_USER?: string;
  SMTP_PASS?: string;
};
type AppEnv = { Bindings: Bindings; Variables: { user: User | null } };
type Ctx = Context<AppEnv>;

const SESSION_COOKIE = "eu_session";
const SESSION_DAYS = 30;
const CATEGORIES = ["party", "talk", "sport", "workshop", "outing", "tournament"] as const;
// Events stay listed for a few hours after they start.
const LISTING_GRACE_MS = 6 * 60 * 60 * 1000;

// Brute-force protection: failed logins per e-mail and per IP, signups per IP.
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_PER_EMAIL = 8;
const MAX_FAILED_PER_IP = 30;
const MAX_SIGNUPS_PER_IP = 10;
const MAX_VERIFY_MAILS_PER_USER = 3;
const VERIFY_LINK_HOURS = 24;

const app = new Hono<AppEnv>().basePath("/api");

app.use("*", secureHeaders());
const tooLarge = (c: Context) => c.json({ error: "Requête trop volumineuse" }, 413);
const jsonLimit = bodyLimit({ maxSize: 32 * 1024, onError: tooLarge });
// Picture uploads get their own, larger limit (see POST /uploads).
app.use("*", (c, next) => (c.req.path === "/api/uploads" ? next() : jsonLimit(c, next)));

// Rejects state-changing requests sent from another site (CSRF), on top of the SameSite cookie.
app.use("*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("Origin");
    const site = c.req.header("Sec-Fetch-Site");
    const host = new URL(c.req.url).host;
    if ((origin && new URL(origin).host !== host) || (site && site !== "same-origin" && site !== "none")) {
      return c.json({ error: "Requête refusée" }, 403);
    }
  }
  await next();
});

// ---------- helpers ----------

class HttpError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 429, message: string) {
    super(message);
  }
}

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Erreur serveur" }, 500);
});

async function body(c: Ctx): Promise<Record<string, unknown>> {
  try {
    const data: unknown = await c.req.json();
    return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "Requête invalide");
  }
}

function str(v: unknown, field: string, min: number, max: number) {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length < min || s.length > max) throw new HttpError(400, `Champ « ${field} » invalide`);
  return s;
}

function idParam(c: Ctx) {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, "Introuvable");
  return id;
}

const me = (c: Ctx) => c.get("user");

function requireUser(c: Ctx, ...roles: Role[]) {
  const user = me(c);
  if (!user) throw new HttpError(401, "Connexion requise");
  if (roles.length && !roles.includes(user.role)) throw new HttpError(403, "Accès refusé");
  return user;
}

const EVENT_SELECT = `
  SELECT e.id, e.title, e.description, e.starts_at, e.location, e.category, e.image_url,
         e.capacity, e.organizer_id, e.status, e.created_at, u.name AS organizer_name,
         (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'confirmed') AS registered_count,
         (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'waitlist')  AS waitlist_count
  FROM events e JOIN users u ON u.id = e.organizer_id`;

type EventRow = {
  id: number; title: string; capacity: number; organizer_id: number; status: string;
  registered_count: number; waitlist_count: number; [k: string]: unknown;
};

async function getEvent(c: Ctx, id: number) {
  const ev = await c.env.DB.prepare(`${EVENT_SELECT} WHERE e.id = ?`).bind(id).first<EventRow>();
  if (!ev) throw new HttpError(404, "Événement introuvable");
  return ev;
}

function canManage(user: User | null, ev: EventRow) {
  return !!user && (user.role === "admin" || (user.role === "organizer" && ev.organizer_id === user.id));
}

function parseEventInput(data: Record<string, unknown>) {
  const startsAt = new Date(String(data.starts_at ?? ""));
  if (Number.isNaN(startsAt.getTime())) throw new HttpError(400, "Date invalide");
  const category = String(data.category ?? "");
  if (!(CATEGORIES as readonly string[]).includes(category)) throw new HttpError(400, "Catégorie invalide");
  const capacity = Number(data.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100_000) throw new HttpError(400, "Nombre de places invalide");
  const imageUrl = typeof data.image_url === "string" ? data.image_url.trim() : "";
  if (imageUrl && !/^https:\/\/\S+$/.test(imageUrl) && !/^\/api\/images\/\d+$/.test(imageUrl)) {
    throw new HttpError(400, "L'image doit être une photo envoyée ou une URL https://");
  }
  return {
    title: str(data.title, "titre", 3, 120),
    description: typeof data.description === "string" ? data.description.trim().slice(0, 5000) : "",
    starts_at: startsAt.toISOString(),
    location: str(data.location, "lieu", 2, 200),
    category,
    image_url: imageUrl,
    capacity,
  };
}

// Moves waitlisted people into freed places, oldest first.
async function promoteWaitlist(c: Ctx, eventId: number) {
  for (let i = 0; i < 100; i++) {
    const res = await c.env.DB.prepare(
      `UPDATE registrations SET status = 'confirmed'
       WHERE id = (SELECT id FROM registrations WHERE event_id = ?1 AND status = 'waitlist' ORDER BY created_at, id LIMIT 1)
         AND (SELECT COUNT(*) FROM registrations WHERE event_id = ?1 AND status = 'confirmed')
             < (SELECT capacity FROM events WHERE id = ?1)`,
    ).bind(eventId).run();
    if (!res.meta.changes) return;
  }
}

// ---------- session ----------

// E-mail confirmation is enforced once Gmail is configured (SMTP secrets), and always in local development
// (links are printed in the terminal). Until then, production accounts are not blocked by a mail that cannot be sent.
const isLocal = (c: Ctx) => ["localhost", "127.0.0.1"].includes(new URL(c.req.url).hostname);
const mailConfigured = (c: Ctx) => Boolean(c.env.SMTP_USER && c.env.SMTP_PASS);
const isVerified = (c: Ctx, verifiedInDb: unknown) => Boolean(verifiedInDb) || !(mailConfigured(c) || isLocal(c));

const loadUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  let user: User | null = null;
  if (token) {
    user = await c.env.DB.prepare(
      `SELECT u.id, u.name, u.email, u.role, u.email_verified_at IS NOT NULL AS email_verified
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    ).bind(await sha256(token), new Date().toISOString()).first<User>();
    if (user) user.email_verified = isVerified(c, user.email_verified);
  }
  c.set("user", user);
  await next();
};
app.use("*", loadUser);

async function startSession(c: Ctx, userId: number) {
  const token = newToken();
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now.toISOString()),
    c.env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(await sha256(token), userId, expires.toISOString()),
  ]);
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure: true, sameSite: "Lax", path: "/", expires });
}

// ---------- auth ----------

const clientIp = (c: Ctx) => c.req.header("CF-Connecting-IP") ?? "local";

async function countAttempts(c: Ctx, key: string) {
  const since = new Date(Date.now() - ATTEMPT_WINDOW_MS).toISOString();
  const row = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM auth_attempts WHERE key = ? AND created_at > ?")
    .bind(key, since).first<{ n: number }>();
  return row?.n ?? 0;
}

async function recordAttempts(c: Ctx, ...keys: string[]) {
  const now = new Date();
  const since = new Date(now.getTime() - ATTEMPT_WINDOW_MS).toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM auth_attempts WHERE created_at < ?").bind(since),
    ...keys.map((k) => c.env.DB.prepare("INSERT INTO auth_attempts (key, created_at) VALUES (?, ?)").bind(k, now.toISOString())),
  ]);
}

// Sends a one-time confirmation link. Mail goes out after the response (waitUntil) so signup stays fast.
async function sendVerificationMail(c: Ctx, user: { id: number; name: string; email: string }) {
  const token = newToken();
  const now = new Date();
  const expires = new Date(now.getTime() + VERIFY_LINK_HOURS * 3_600_000);
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ? OR expires_at < ?").bind(user.id, now.toISOString()),
    c.env.DB.prepare("INSERT INTO email_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(await sha256(token), user.id, expires.toISOString()),
  ]);
  const link = `${new URL(c.req.url).origin}/verify-email?token=${token}`;
  const { SMTP_USER, SMTP_PASS } = c.env;
  if (!SMTP_USER || !SMTP_PASS) {
    // Without Gmail credentials nothing is sent; locally the link is printed in the terminal instead.
    if (isLocal(c)) console.log(`[mail disabled] confirmation link for ${user.email}: ${link}`);
    return;
  }
  const safeName = user.name.replace(/[<>&"]/g, "");
  const job = sendMail(
    { host: "smtp.gmail.com", port: 465, user: SMTP_USER, pass: SMTP_PASS, fromName: "EventUp" },
    {
      to: user.email,
      subject: "Confirme ton adresse e-mail EventUp",
      text: `Salut ${user.name},\n\nConfirme ton adresse e-mail pour pouvoir t'inscrire aux événements :\n${link}\n\nCe lien est valable ${VERIFY_LINK_HOURS} h. Si tu n'as pas créé de compte EventUp, ignore ce message.`,
      html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;color:#111">
<h1 style="font-size:22px">Event<span style="color:#ff5a36">Up</span></h1>
<p>Salut ${safeName},</p>
<p>Confirme ton adresse e-mail pour pouvoir t'inscrire aux événements.</p>
<p><a href="${link}" style="display:inline-block;background:#ff5a36;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold">Confirmer mon adresse</a></p>
<p style="color:#666;font-size:13px">Ce lien est valable ${VERIFY_LINK_HOURS} h. Si tu n'as pas créé de compte EventUp, ignore ce message.</p>
</div>`,
    },
  ).catch((err) => console.error("verification mail failed:", err instanceof Error ? err.message : err));
  c.executionCtx.waitUntil(job);
}

// Hash checked when the e-mail is unknown, so response time does not reveal which accounts exist.
let dummyHash: Promise<string> | null = null;

app.post("/auth/signup", async (c) => {
  const ipKey = `signup-ip:${clientIp(c)}`;
  if ((await countAttempts(c, ipKey)) >= MAX_SIGNUPS_PER_IP) {
    throw new HttpError(429, "Trop de comptes créés depuis cette connexion, réessayez dans 15 minutes");
  }
  const data = await body(c);
  const name = str(data.name, "nom", 2, 80);
  const email = str(data.email, "e-mail", 5, 120).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "E-mail invalide");
  const password = typeof data.password === "string" ? data.password : "";
  if (password.length < 8) throw new HttpError(400, "Mot de passe : 8 caractères minimum");
  // Everyone starts as a student: organizer status needs an admin's approval.
  const wantsOrganizer = data.role === "organizer";

  const exists = await c.env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first();
  if (exists) throw new HttpError(409, "Un compte existe déjà avec cet e-mail");
  const res = await c.env.DB.prepare("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'student')")
    .bind(name, email, await hashPassword(password)).run();
  const id = Number(res.meta.last_row_id);
  if (wantsOrganizer) {
    await c.env.DB.prepare("INSERT INTO organizer_requests (user_id) VALUES (?)").bind(id).run();
  }
  await recordAttempts(c, ipKey);
  await startSession(c, id);
  await sendVerificationMail(c, { id, name, email });
  return c.json({ user: { id, name, email, role: "student", email_verified: isVerified(c, false), organizer_request: wantsOrganizer ? "pending" : null } }, 201);
});

app.post("/auth/login", async (c) => {
  const data = await body(c);
  const email = String(data.email ?? "").trim().toLowerCase();
  const password = String(data.password ?? "");
  const emailKey = `login-email:${email}`;
  const ipKey = `login-ip:${clientIp(c)}`;
  if ((await countAttempts(c, emailKey)) >= MAX_FAILED_PER_EMAIL || (await countAttempts(c, ipKey)) >= MAX_FAILED_PER_IP) {
    throw new HttpError(429, "Trop de tentatives, réessayez dans 15 minutes");
  }
  const row = await c.env.DB.prepare("SELECT id, name, email, role, email_verified_at IS NOT NULL AS email_verified, password_hash FROM users WHERE email = ?")
    .bind(email).first<User & { password_hash: string }>();
  dummyHash ??= hashPassword("timing-equalizer");
  const valid = await verifyPassword(password, row?.password_hash ?? (await dummyHash));
  if (!row || !valid) {
    await recordAttempts(c, emailKey, ipKey);
    throw new HttpError(401, "E-mail ou mot de passe incorrect");
  }
  await c.env.DB.prepare("DELETE FROM auth_attempts WHERE key = ?").bind(emailKey).run();
  await startSession(c, row.id);
  const { password_hash: _, ...user } = row;
  return c.json({ user: { ...user, email_verified: isVerified(c, user.email_verified), organizer_request: await organizerRequestStatus(c, row.id) } });
});

app.post("/auth/logout", async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
  return c.json({ ok: true });
});

async function organizerRequestStatus(c: Ctx, userId: number) {
  const row = await c.env.DB.prepare("SELECT status FROM organizer_requests WHERE user_id = ?").bind(userId).first<{ status: string }>();
  return row?.status ?? null;
}

app.get("/auth/me", async (c) => {
  const user = me(c);
  return c.json({ user: user && { ...user, organizer_request: await organizerRequestStatus(c, user.id) } });
});

// The link from the e-mail. No session needed: it may be opened on another device.
app.post("/auth/verify-email", async (c) => {
  const data = await body(c);
  const token = typeof data.token === "string" ? data.token : "";
  const row = token
    ? await c.env.DB.prepare("SELECT user_id FROM email_tokens WHERE token_hash = ? AND expires_at > ?")
        .bind(await sha256(token), new Date().toISOString()).first<{ user_id: number }>()
    : null;
  if (!row) throw new HttpError(400, "Lien invalide ou expiré. Demande un nouveau lien depuis ton profil.");
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET email_verified_at = ? WHERE id = ? AND email_verified_at IS NULL")
      .bind(new Date().toISOString(), row.user_id),
    c.env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ?").bind(row.user_id),
  ]);
  return c.json({ ok: true });
});

app.post("/auth/resend-verification", async (c) => {
  const user = requireUser(c);
  if (user.email_verified) return c.json({ ok: true, already_verified: true });
  const key = `verify-mail:${user.id}`;
  if ((await countAttempts(c, key)) >= MAX_VERIFY_MAILS_PER_USER) {
    throw new HttpError(429, "Trop d'e-mails envoyés, réessaie dans 15 minutes");
  }
  await recordAttempts(c, key);
  await sendVerificationMail(c, user);
  return c.json({ ok: true });
});

function requireVerified(user: User) {
  if (!user.email_verified) throw new HttpError(403, "Confirme d'abord ton adresse e-mail (lien envoyé par e-mail)");
}

// A student asks to become organizer (again after a refusal).
app.post("/me/organizer-request", async (c) => {
  const user = requireUser(c, "student");
  requireVerified(user);
  await c.env.DB.prepare(
    `INSERT INTO organizer_requests (user_id, status, created_at) VALUES (?1, 'pending', ?2)
     ON CONFLICT (user_id) DO UPDATE SET status = 'pending', created_at = ?2, decided_at = NULL WHERE status != 'pending'`,
  ).bind(user.id, new Date().toISOString()).run();
  return c.json({ organizer_request: "pending" }, 201);
});

// ---------- events (public) ----------

app.get("/events", async (c) => {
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

app.get("/events/:id", async (c) => {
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
  return c.json({
    event: ev,
    my_registration: mine && mine.status !== "cancelled" ? mine : null,
    can_manage: canManage(user, ev),
  });
});

// ---------- registrations ----------

app.post("/events/:id/register", async (c) => {
  const user = requireUser(c);
  requireVerified(user);
  const ev = await getEvent(c, idParam(c));
  if (ev.status !== "published") throw new HttpError(409, "Cet événement n'est plus ouvert aux inscriptions");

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
  if (changes) return c.json({ status: "confirmed" }, 201);

  // Full: join the waitlist.
  if (existing) {
    await db.prepare("UPDATE registrations SET status = 'waitlist', created_at = ? WHERE event_id = ? AND user_id = ?")
      .bind(now, ev.id, user.id).run();
  } else {
    await db.prepare("INSERT INTO registrations (event_id, user_id, status, ticket_code, created_at) VALUES (?, ?, 'waitlist', ?, ?)")
      .bind(ev.id, user.id, newTicketCode(), now).run();
  }
  return c.json({ status: "waitlist" }, 201);
});

app.delete("/events/:id/register", async (c) => {
  const user = requireUser(c);
  const eventId = idParam(c);
  await c.env.DB.prepare("UPDATE registrations SET status = 'cancelled' WHERE user_id = ? AND event_id = ? AND status != 'cancelled'")
    .bind(user.id, eventId).run();
  await promoteWaitlist(c, eventId);
  return c.json({ ok: true });
});

app.get("/me/registrations", async (c) => {
  const user = requireUser(c);
  const { results } = await c.env.DB.prepare(
    `SELECT r.id AS registration_id, r.status AS registration_status, r.ticket_code, r.created_at AS registered_at,
            e.id, e.title, e.starts_at, e.location, e.category, e.image_url, e.status, u.name AS organizer_name
     FROM registrations r JOIN events e ON e.id = r.event_id JOIN users u ON u.id = e.organizer_id
     WHERE r.user_id = ? AND r.status != 'cancelled' AND e.status != 'removed'
     ORDER BY e.starts_at`,
  ).bind(user.id).all();
  return c.json({ registrations: results });
});

// ---------- organizer ----------

app.post("/events", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const e = parseEventInput(await body(c));
  const res = await c.env.DB.prepare(
    `INSERT INTO events (title, description, starts_at, location, category, image_url, capacity, organizer_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(e.title, e.description, e.starts_at, e.location, e.category, e.image_url, e.capacity, user.id).run();
  return c.json({ event: await getEvent(c, Number(res.meta.last_row_id)) }, 201);
});

app.put("/events/:id", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  if (!canManage(user, ev)) throw new HttpError(403, "Vous ne pouvez modifier que vos événements");
  if (ev.status === "removed") throw new HttpError(409, "Événement retiré par l'administration");
  const e = parseEventInput(await body(c));
  if (e.capacity < ev.registered_count) {
    throw new HttpError(400, `Il y a déjà ${ev.registered_count} inscrits : impossible de descendre en dessous`);
  }
  await c.env.DB.prepare(
    `UPDATE events SET title = ?, description = ?, starts_at = ?, location = ?, category = ?, image_url = ?, capacity = ? WHERE id = ?`,
  ).bind(e.title, e.description, e.starts_at, e.location, e.category, e.image_url, e.capacity, ev.id).run();
  await promoteWaitlist(c, ev.id);
  return c.json({ event: await getEvent(c, ev.id) });
});

app.post("/events/:id/cancel", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  if (!canManage(user, ev)) throw new HttpError(403, "Vous ne pouvez annuler que vos événements");
  await c.env.DB.prepare("UPDATE events SET status = 'cancelled' WHERE id = ? AND status = 'published'").bind(ev.id).run();
  return c.json({ event: await getEvent(c, ev.id) });
});

app.get("/organizer/events", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const { results } = await c.env.DB.prepare(`${EVENT_SELECT} WHERE e.organizer_id = ? AND e.status != 'removed' ORDER BY e.starts_at DESC`)
    .bind(user.id).all();
  return c.json({ events: results });
});

app.get("/events/:id/attendees", async (c) => {
  const user = requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  if (!canManage(user, ev)) throw new HttpError(403, "Accès refusé");
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.status, r.ticket_code, r.created_at, u.name, u.email
     FROM registrations r JOIN users u ON u.id = r.user_id
     WHERE r.event_id = ? AND r.status != 'cancelled' ORDER BY r.status, r.created_at`,
  ).bind(ev.id).all();
  return c.json({ event: ev, attendees: results });
});

// ---------- pictures ----------

const MAX_IMAGE_BYTES = 1_500_000;
const MAX_UPLOADS_PER_USER = 30;

// The type is read from the file's first bytes, never trusted from the request.
function imageType(b: Uint8Array) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  const ascii = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

app.post(
  "/uploads",
  bodyLimit({ maxSize: MAX_IMAGE_BYTES, onError: (c) => c.json({ error: "Image trop lourde (1,5 Mo maximum)" }, 413) }),
  async (c) => {
    const user = requireUser(c, "organizer", "admin");
    const key = `upload:${user.id}`;
    if ((await countAttempts(c, key)) >= MAX_UPLOADS_PER_USER) throw new HttpError(429, "Trop d'images envoyées, réessayez dans 15 minutes");
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const type = imageType(bytes);
    if (!type) throw new HttpError(400, "Format non pris en charge (JPEG, PNG ou WebP)");
    await recordAttempts(c, key);
    const res = await c.env.DB.prepare("INSERT INTO images (content_type, data, uploaded_by) VALUES (?, ?, ?)")
      .bind(type, bytes, user.id).run();
    return c.json({ url: `/api/images/${res.meta.last_row_id}` }, 201);
  },
);

app.get("/images/:id", async (c) => {
  const row = await c.env.DB.prepare("SELECT content_type, data FROM images WHERE id = ?").bind(idParam(c))
    .first<{ content_type: string; data: ArrayBuffer | number[] }>();
  if (!row) throw new HttpError(404, "Image introuvable");
  const data = row.data instanceof ArrayBuffer ? new Uint8Array(row.data) : Uint8Array.from(row.data);
  return c.body(data, 200, {
    "Content-Type": row.content_type,
    // Images never change once uploaded (a new photo gets a new id).
    "Cache-Control": "public, max-age=31536000, immutable",
    "Content-Security-Policy": "default-src 'none'",
  });
});

// ---------- admin ----------

app.get("/admin/events", async (c) => {
  requireUser(c, "admin");
  const { results } = await c.env.DB.prepare(`${EVENT_SELECT} ORDER BY e.starts_at DESC`).all();
  return c.json({ events: results });
});

app.get("/admin/registrations", async (c) => {
  requireUser(c, "admin");
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.status, r.ticket_code, r.created_at, u.id AS user_id, u.name AS user_name, u.email AS user_email,
            e.id AS event_id, e.title AS event_title, e.starts_at
     FROM registrations r JOIN users u ON u.id = r.user_id JOIN events e ON e.id = r.event_id
     ORDER BY r.created_at DESC LIMIT 500`,
  ).all();
  return c.json({ registrations: results });
});

app.get("/admin/stats", async (c) => {
  requireUser(c, "admin");
  const row = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM users) AS users,
            (SELECT COUNT(*) FROM organizer_requests WHERE status = 'pending') AS pending_organizers,
            (SELECT COUNT(*) FROM events WHERE status = 'published') AS published_events,
            (SELECT COUNT(*) FROM registrations WHERE status = 'confirmed') AS confirmed_registrations`,
  ).first();
  return c.json({ stats: row });
});

app.get("/admin/users", async (c) => {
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
async function adminTarget(c: Ctx) {
  const admin = requireUser(c, "admin");
  const id = idParam(c);
  if (id === admin.id) throw new HttpError(403, "Impossible de modifier votre propre compte");
  const target = await c.env.DB.prepare("SELECT id, name, role FROM users WHERE id = ?").bind(id)
    .first<{ id: number; name: string; role: Role }>();
  if (!target) throw new HttpError(404, "Utilisateur introuvable");
  return target;
}

app.put("/admin/users/:id/role", async (c) => {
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
app.delete("/admin/users/:id", async (c) => {
  const target = await adminTarget(c);
  const live = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE organizer_id = ? AND status = 'published'")
    .bind(target.id).first<{ n: number }>();
  if (live && live.n > 0) {
    throw new HttpError(409, `${target.name} a encore ${live.n} événement${live.n > 1 ? "s" : ""} en ligne : retirez-les d'abord`);
  }
  const { results: regs } = await c.env.DB.prepare("SELECT event_id FROM registrations WHERE user_id = ? AND status = 'confirmed'")
    .bind(target.id).all<{ event_id: number }>();
  const db = c.env.DB;
  await db.batch([
    db.prepare("DELETE FROM registrations WHERE event_id IN (SELECT id FROM events WHERE organizer_id = ?)").bind(target.id),
    db.prepare("DELETE FROM events WHERE organizer_id = ?").bind(target.id),
    db.prepare("DELETE FROM registrations WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM email_tokens WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM organizer_requests WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM users WHERE id = ?").bind(target.id),
  ]);
  // Their freed places go to the waitlist.
  for (const r of regs) await promoteWaitlist(c, r.event_id);
  return c.json({ ok: true });
});

app.post("/admin/users/:id/verify-email", async (c) => {
  requireUser(c, "admin");
  await c.env.DB.prepare("UPDATE users SET email_verified_at = ? WHERE id = ? AND email_verified_at IS NULL")
    .bind(new Date().toISOString(), idParam(c)).run();
  return c.json({ ok: true });
});

app.post("/admin/users/:id/reject-organizer", async (c) => {
  requireUser(c, "admin");
  const id = idParam(c);
  await c.env.DB.prepare("UPDATE organizer_requests SET status = 'rejected', decided_at = ? WHERE user_id = ? AND status = 'pending'")
    .bind(new Date().toISOString(), id).run();
  return c.json({ ok: true });
});

app.delete("/admin/events/:id", async (c) => {
  requireUser(c, "admin");
  const id = idParam(c);
  await c.env.DB.prepare("UPDATE events SET status = 'removed' WHERE id = ?").bind(id).run();
  return c.json({ ok: true });
});

// Puts a removed or cancelled event back online.
app.post("/admin/events/:id/restore", async (c) => {
  requireUser(c, "admin");
  await c.env.DB.prepare("UPDATE events SET status = 'published' WHERE id = ? AND status != 'published'").bind(idParam(c)).run();
  return c.json({ ok: true });
});

app.delete("/admin/registrations/:id", async (c) => {
  requireUser(c, "admin");
  const reg = await c.env.DB.prepare("SELECT event_id FROM registrations WHERE id = ?").bind(idParam(c)).first<{ event_id: number }>();
  if (!reg) throw new HttpError(404, "Inscription introuvable");
  await c.env.DB.prepare("UPDATE registrations SET status = 'cancelled' WHERE id = ?").bind(idParam(c)).run();
  await promoteWaitlist(c, reg.event_id);
  return c.json({ ok: true });
});

app.notFound((c) => c.json({ error: "Route inconnue" }, 404));

export default app;
