// Shared by all routes: types, the Hono app with its middleware, helpers and the session.
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { newToken, sha256 } from "./auth";
import { queueMail, fmtWhen } from "./emails";
import { sendPush } from "./push";

export type Role = "student" | "organizer" | "admin";
export type User = { id: number; name: string; email: string; role: Role; email_verified: boolean; avatar_url: string | null; two_factor: boolean };
export type Bindings = {
  DB: D1Database;
  // Gmail account used to send mail (secrets): SMTP_PASS is a Google "app password".
  SMTP_USER?: string;
  SMTP_PASS?: string;
  // Public address of the site, for links in e-mails sent by the cron (no request to read it from).
  APP_URL?: string;
  // Supporters needed before an event idea is passed on to the organizers (default 15).
  IDEA_THRESHOLD?: string;
  // Push notifications (secret): VAPID private key as a JSON Web Key, see scripts/vapid-key.mjs.
  VAPID_PRIVATE_KEY?: string;
  // The built site (index.html...), to add link-preview tags to event pages (see share.ts).
  ASSETS: Fetcher;
};
export type AppEnv = { Bindings: Bindings; Variables: { user: User | null } };
export type Ctx = Context<AppEnv>;

export const SESSION_COOKIE = "eu_session";
export const SESSION_DAYS = 30;
export const CATEGORIES = ["party", "talk", "sport", "workshop", "outing", "tournament"] as const;
// Events stay listed for a few hours after they start.
export const LISTING_GRACE_MS = 6 * 60 * 60 * 1000;

// Brute-force protection: failed logins per e-mail and per IP, signups per IP.
export const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILED_PER_EMAIL = 8;
export const MAX_FAILED_PER_IP = 30;
export const MAX_SIGNUPS_PER_IP = 10;
export const MAX_VERIFY_MAILS_PER_USER = 3;
export const VERIFY_LINK_HOURS = 24;

export const tooLarge = (c: Context) => c.json({ error: "Requête trop volumineuse" }, 413);
export const jsonLimit = bodyLimit({ maxSize: 32 * 1024, onError: tooLarge });
// Picture uploads get their own, larger limit (see POST /uploads).
const sizeLimit: MiddlewareHandler<AppEnv> = (c, next) => (c.req.path === "/api/uploads" ? next() : jsonLimit(c, next));

// Rejects state-changing requests sent from another site (CSRF), on top of the SameSite cookie.
const sameSiteOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("Origin");
    const site = c.req.header("Sec-Fetch-Site");
    const host = new URL(c.req.url).host;
    if ((origin && new URL(origin).host !== host) || (site && site !== "same-origin" && site !== "none")) {
      return c.json({ error: "Requête refusée" }, 403);
    }
  }
  await next();
};

// ---------- helpers ----------

export class HttpError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 429, message: string) {
    super(message);
  }
}

// Each file in worker/routes/ builds its own router on top of this one.
export const router = () => new Hono<AppEnv>();

export async function body(c: Ctx): Promise<Record<string, unknown>> {
  try {
    const data: unknown = await c.req.json();
    return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "Requête invalide");
  }
}

export function str(v: unknown, field: string, min: number, max: number) {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length < min || s.length > max) throw new HttpError(400, `Champ « ${field} » invalide`);
  return s;
}

export function idParam(c: Ctx) {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, "Introuvable");
  return id;
}

export const me = (c: Ctx) => c.get("user");

export function requireUser(c: Ctx, ...roles: Role[]) {
  const user = me(c);
  if (!user) throw new HttpError(401, "Connexion requise");
  if (roles.length && !roles.includes(user.role)) throw new HttpError(403, "Accès refusé");
  return user;
}

export const EVENT_SELECT = `
  SELECT e.id, e.title, e.description, e.starts_at, e.ends_at, e.location, e.category, e.image_url, e.idea_id, e.priority_until,
         e.capacity, e.organizer_id, e.status, e.created_at, u.name AS organizer_name,
         (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'confirmed') AS registered_count,
         (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'waitlist')  AS waitlist_count
  FROM events e JOIN users u ON u.id = e.organizer_id`;

export type EventRow = {
  id: number; title: string; capacity: number; organizer_id: number; status: string;
  registered_count: number; waitlist_count: number; [k: string]: unknown;
};

export async function getEvent(c: Ctx, id: number) {
  const ev = await c.env.DB.prepare(`${EVENT_SELECT} WHERE e.id = ?`).bind(id).first<EventRow>();
  if (!ev) throw new HttpError(404, "Événement introuvable");
  return ev;
}

export function canManage(user: User | null, ev: EventRow) {
  return !!user && (user.role === "admin" || (user.role === "organizer" && ev.organizer_id === user.id));
}

// A photo sent with /api/uploads, or an https:// URL.
export const isImageUrl = (u: string) => /^https:\/\/\S+$/.test(u) || /^\/api\/images\/\d+$/.test(u);

export function parseEventInput(data: Record<string, unknown>) {
  const startsAt = new Date(String(data.starts_at ?? ""));
  if (Number.isNaN(startsAt.getTime())) throw new HttpError(400, "Date invalide");
  const category = String(data.category ?? "");
  if (!(CATEGORIES as readonly string[]).includes(category)) throw new HttpError(400, "Catégorie invalide");
  const capacity = Number(data.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100_000) throw new HttpError(400, "Nombre de places invalide");
  const imageUrl = typeof data.image_url === "string" ? data.image_url.trim() : "";
  if (imageUrl && !isImageUrl(imageUrl)) {
    throw new HttpError(400, "L'image doit être une photo envoyée ou une URL https://");
  }
  let endsAt: string | null = null;
  if (data.ends_at) {
    const end = new Date(String(data.ends_at));
    if (Number.isNaN(end.getTime())) throw new HttpError(400, "Heure de fin invalide");
    if (end <= startsAt) throw new HttpError(400, "L'heure de fin doit être après le début");
    if (end.getTime() - startsAt.getTime() > 7 * 86_400_000) throw new HttpError(400, "Un événement dure 7 jours au plus");
    endsAt = end.toISOString();
  }
  return {
    title: str(data.title, "titre", 3, 120),
    description: typeof data.description === "string" ? data.description.trim().slice(0, 5000) : "",
    starts_at: startsAt.toISOString(),
    ends_at: endsAt,
    location: str(data.location, "lieu", 2, 200),
    category,
    image_url: imageUrl,
    capacity,
  };
}

// Moves waitlisted people into freed places, oldest first, and tells them by e-mail.
export async function promoteWaitlist(c: Ctx, eventId: number) {
  const db = c.env.DB;
  for (let i = 0; i < 100; i++) {
    const next = await db.prepare(
      `SELECT r.id, r.user_id, r.ticket_code, u.name, u.email, e.title, e.starts_at, e.location
       FROM registrations r JOIN users u ON u.id = r.user_id JOIN events e ON e.id = r.event_id
       WHERE r.event_id = ? AND r.status = 'waitlist' ORDER BY r.created_at, r.id LIMIT 1`,
    ).bind(eventId).first<{ id: number; user_id: number; ticket_code: string; name: string; email: string; title: string; starts_at: string; location: string }>();
    if (!next) return;
    const res = await db.prepare(
      `UPDATE registrations SET status = 'confirmed'
       WHERE id = ?2 AND status = 'waitlist'
         AND (SELECT COUNT(*) FROM registrations WHERE event_id = ?1 AND status = 'confirmed')
             < (SELECT capacity FROM events WHERE id = ?1)`,
    ).bind(eventId, next.id).run();
    if (!res.meta.changes) return;
    sendTicketMail(c, next, "promoted");
    await notify(c.env, (p) => c.executionCtx.waitUntil(p), next.user_id, {
      title: "Une place s'est libérée 🎉",
      body: `Tu passes de la liste d'attente aux inscrits : ${next.title}. Ton billet est prêt.`,
      url: "/tickets",
    });
  }
}

// ---------- session ----------

// E-mail confirmation is enforced once Gmail is configured (SMTP secrets), and always in local development
// (links are printed in the terminal). Until then, production accounts are not blocked by a mail that cannot be sent.
export const isLocal = (c: Ctx) => ["localhost", "127.0.0.1"].includes(new URL(c.req.url).hostname);
export const mailConfigured = (c: Ctx) => Boolean(c.env.SMTP_USER && c.env.SMTP_PASS);
export const isVerified = (c: Ctx, verifiedInDb: unknown) => Boolean(verifiedInDb) || !(mailConfigured(c) || isLocal(c));
export const origin = (c: Ctx) => new URL(c.req.url).origin;
export const mail = (c: Ctx, to: string, content: Parameters<typeof queueMail>[3]) =>
  queueMail(c.env, (p) => c.executionCtx.waitUntil(p), to, content, isLocal(c));

export type TicketInfo = { name: string; email: string; title: string; starts_at: string; location: string; ticket_code: string };

export function sendTicketMail(c: Ctx, t: TicketInfo, kind: "confirmed" | "waitlist" | "promoted") {
  const first = t.name.split(" ")[0];
  const details: [string, string][] = [["Quand", fmtWhen(t.starts_at)], ["Où", t.location]];
  if (kind !== "waitlist") details.push(["Billet n°", t.ticket_code]);
  mail(c, t.email, {
    subject: kind === "waitlist" ? `Liste d'attente : ${t.title}` : kind === "promoted" ? `Une place s'est libérée : ${t.title}` : `Ton billet : ${t.title}`,
    greeting: `Salut ${first},`,
    lines:
      kind === "waitlist"
        ? [`C'est complet pour « ${t.title} », mais tu es sur la liste d'attente. On te prévient par e-mail dès qu'une place se libère.`]
        : kind === "promoted"
          ? [`Bonne nouvelle : une place s'est libérée pour « ${t.title} » et elle est pour toi.`, "Ton billet (avec son QR code) est dans l'app, à présenter à l'entrée."]
          : [`Ton inscription à « ${t.title} » est confirmée.`, "Ton billet (avec son QR code) est dans l'app, à présenter à l'entrée."],
    details,
    button: { label: kind === "waitlist" ? "Voir l'événement" : "Voir mon billet", url: `${origin(c)}/tickets` },
    footer: "Tu ne peux plus venir ? Annule depuis l'app pour libérer ta place.",
  });
}

export const loadUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  let user: User | null = null;
  if (token) {
    user = await c.env.DB.prepare(
      `SELECT u.id, u.name, u.email, u.role, u.email_verified_at IS NOT NULL AS email_verified, u.avatar_url,
              u.two_factor_enabled = 1 AS two_factor
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    ).bind(await sha256(token), new Date().toISOString()).first<User>();
    if (user) {
      user.email_verified = isVerified(c, user.email_verified);
      user.two_factor = Boolean(user.two_factor);
    }
  }
  c.set("user", user);
  await next();
};

// The API: middleware, then the routers of worker/routes/ (see index.ts).
export function createApp() {
  const app = new Hono<AppEnv>().basePath("/api");
  app.use("*", secureHeaders());
  app.use("*", sizeLimit);
  app.use("*", sameSiteOnly);
  app.use("*", loadUser);
  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: "Erreur serveur" }, 500);
  });
  app.notFound((c) => c.json({ error: "Route inconnue" }, 404));
  return app;
}

export async function startSession(c: Ctx, userId: number) {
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

// Stores the message, then wakes every phone / browser of the user that accepted notifications.
export async function notify(env: Bindings, waitUntil: (p: Promise<unknown>) => void, userId: number, n: { title: string; body: string; url: string }) {
  await env.DB.prepare("INSERT INTO notifications (user_id, title, body, url) VALUES (?, ?, ?, ?)").bind(userId, n.title, n.body, n.url).run();
  if (!env.VAPID_PRIVATE_KEY) return;
  const { results } = await env.DB.prepare("SELECT endpoint FROM push_subscriptions WHERE user_id = ?").bind(userId).all<{ endpoint: string }>();
  wakeDevices(env, waitUntil, results.map((r) => r.endpoint));
}

// Sends the (empty) push that makes the service worker fetch and show the pending notifications.
export function wakeDevices(env: Bindings, waitUntil: (p: Promise<unknown>) => void, endpoints: string[]) {
  for (const endpoint of endpoints) {
    waitUntil(
      sendPush(env, endpoint)
        .then((status) => {
          if (status === 404 || status === 410) return env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(endpoint).run();
          if (status >= 400) console.error(`push ${status}`);
        })
        .catch((err) => console.error("push failed:", err instanceof Error ? err.message : err)),
    );
  }
}

export async function countAttempts(c: Ctx, key: string) {
  const since = new Date(Date.now() - ATTEMPT_WINDOW_MS).toISOString();
  const row = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM auth_attempts WHERE key = ? AND created_at > ?")
    .bind(key, since).first<{ n: number }>();
  return row?.n ?? 0;
}

export async function recordAttempts(c: Ctx, ...keys: string[]) {
  const now = new Date();
  const since = new Date(now.getTime() - ATTEMPT_WINDOW_MS).toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM auth_attempts WHERE created_at < ?").bind(since),
    ...keys.map((k) => c.env.DB.prepare("INSERT INTO auth_attempts (key, created_at) VALUES (?, ?)").bind(k, now.toISOString())),
  ]);
}

export function requireVerified(user: User) {
  if (!user.email_verified) throw new HttpError(403, "Confirme d'abord ton adresse e-mail (lien envoyé par e-mail)");
}
