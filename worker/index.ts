import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { hashPassword, verifyPassword, newToken, sha256, newTicketCode } from "./auth";
import { queueMail, fmtWhen } from "./emails";
import { isPushEndpoint, sendPush, vapidPublicKey } from "./push";

type Role = "student" | "organizer" | "admin";
type User = { id: number; name: string; email: string; role: Role; email_verified: boolean; avatar_url: string | null; two_factor: boolean };
type Bindings = {
  DB: D1Database;
  // Gmail account used to send mail (secrets): SMTP_PASS is a Google "app password".
  SMTP_USER?: string;
  SMTP_PASS?: string;
  // Public address of the site, for links in e-mails sent by the cron (no request to read it from).
  APP_URL?: string;
  // Push notifications (secret): VAPID private key as a JSON Web Key, see scripts/vapid-key.mjs.
  VAPID_PRIVATE_KEY?: string;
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

// Moves waitlisted people into freed places, oldest first, and tells them by e-mail.
async function promoteWaitlist(c: Ctx, eventId: number) {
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
const isLocal = (c: Ctx) => ["localhost", "127.0.0.1"].includes(new URL(c.req.url).hostname);
const mailConfigured = (c: Ctx) => Boolean(c.env.SMTP_USER && c.env.SMTP_PASS);
const isVerified = (c: Ctx, verifiedInDb: unknown) => Boolean(verifiedInDb) || !(mailConfigured(c) || isLocal(c));
const origin = (c: Ctx) => new URL(c.req.url).origin;
const mail = (c: Ctx, to: string, content: Parameters<typeof queueMail>[3]) =>
  queueMail(c.env, (p) => c.executionCtx.waitUntil(p), to, content, isLocal(c));

type TicketInfo = { name: string; email: string; title: string; starts_at: string; location: string; ticket_code: string };

function sendTicketMail(c: Ctx, t: TicketInfo, kind: "confirmed" | "waitlist" | "promoted") {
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

const loadUser: MiddlewareHandler<AppEnv> = async (c, next) => {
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
  mail(c, user.email, {
    subject: "Confirme ton adresse e-mail EventUp",
    greeting: `Salut ${user.name.split(" ")[0]},`,
    lines: ["Confirme ton adresse e-mail pour pouvoir t'inscrire aux événements."],
    button: { label: "Confirmer mon adresse", url: `${origin(c)}/verify-email?token=${token}` },
    footer: `Ce lien est valable ${VERIFY_LINK_HOURS} h. Si tu n'as pas créé de compte EventUp, ignore ce message.`,
  });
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
  const row = await c.env.DB.prepare(
    `SELECT id, name, email, role, email_verified_at IS NOT NULL AS email_verified, avatar_url,
            two_factor_enabled = 1 AS two_factor, password_hash FROM users WHERE email = ?`,
  ).bind(email).first<User & { password_hash: string }>();
  dummyHash ??= hashPassword("timing-equalizer");
  const valid = await verifyPassword(password, row?.password_hash ?? (await dummyHash));
  if (!row || !valid) {
    await recordAttempts(c, emailKey, ipKey);
    throw new HttpError(401, "E-mail ou mot de passe incorrect");
  }
  await c.env.DB.prepare("DELETE FROM auth_attempts WHERE key = ?").bind(emailKey).run();
  if (row.two_factor) {
    // Password is right: now ask for the code sent by e-mail; no session yet.
    const challenge = newToken();
    await sendLoginCode(c, row, challenge, true);
    return c.json({ two_factor: true, challenge, email_hint: maskEmail(row.email) });
  }
  await startSession(c, row.id);
  return c.json({ user: await loginUser(c, row) });
});

async function loginUser(c: Ctx, row: User & { password_hash?: string }) {
  const { password_hash: _, ...user } = row;
  return { ...user, two_factor: Boolean(user.two_factor), email_verified: isVerified(c, user.email_verified), organizer_request: await organizerRequestStatus(c, row.id) };
}

// ----- two-step login (code by e-mail) -----

const LOGIN_CODE_MINUTES = 10;
const MAX_CODE_ATTEMPTS = 5;
const MAX_CODE_RESENDS = 3;
const RESEND_COOLDOWN_S = 60;

const maskEmail = (email: string) => email.replace(/^(.)(.*)(@.*)$/, (_, a: string, b: string, d: string) => `${a}${"•".repeat(Math.min(b.length, 6))}${d}`);
const codeHash = (challenge: string, code: string) => sha256(`${challenge}:${code}`);
// Mail can reach this address (demo accounts use .test, which receives nothing).
const canMail = (c: Ctx, email: string) => isLocal(c) || (mailConfigured(c) && !email.endsWith(".test"));

async function sendLoginCode(c: Ctx, user: { id: number; name: string; email: string }, challenge: string, fresh: boolean) {
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  const now = new Date();
  const expires = new Date(now.getTime() + LOGIN_CODE_MINUTES * 60_000).toISOString();
  const tokenHash = await sha256(challenge);
  if (fresh) {
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM login_challenges WHERE user_id = ? OR expires_at < ?").bind(user.id, now.toISOString()),
      c.env.DB.prepare("INSERT INTO login_challenges (token_hash, user_id, code_hash, expires_at, sent_at) VALUES (?, ?, ?, ?, ?)")
        .bind(tokenHash, user.id, await codeHash(challenge, code), expires, now.toISOString()),
    ]);
  } else {
    await c.env.DB.prepare("UPDATE login_challenges SET code_hash = ?, expires_at = ?, sent_at = ?, resends = resends + 1 WHERE token_hash = ?")
      .bind(await codeHash(challenge, code), expires, now.toISOString(), tokenHash).run();
  }
  mail(c, user.email, {
    subject: `${code} : ton code de connexion EventUp`,
    greeting: `Salut ${user.name.split(" ")[0]},`,
    lines: ["Voici ton code pour te connecter à EventUp :"],
    details: [["Code", code]],
    footer: `Ce code est valable ${LOGIN_CODE_MINUTES} minutes. Si ce n'est pas toi qui essaies de te connecter, change ton mot de passe.`,
  });
}

type Challenge = { user_id: number; expires_at: string; attempts: number; resends: number; sent_at: string };
async function getChallenge(c: Ctx, challenge: unknown) {
  const id = typeof challenge === "string" ? challenge : "";
  const row = id && (await c.env.DB.prepare("SELECT user_id, expires_at, attempts, resends, sent_at FROM login_challenges WHERE token_hash = ?")
    .bind(await sha256(id)).first<Challenge>());
  if (!row || row.expires_at < new Date().toISOString() || row.attempts >= MAX_CODE_ATTEMPTS) {
    throw new HttpError(401, "Code expiré ou trop d'essais : reconnectez-vous avec votre mot de passe");
  }
  return { id, row };
}

app.post("/auth/login/verify", async (c) => {
  const data = await body(c);
  const { id, row } = await getChallenge(c, data.challenge);
  const code = String(data.code ?? "").replace(/\s/g, "");
  const tokenHash = await sha256(id);
  const ok = /^\d{6}$/.test(code) &&
    (await c.env.DB.prepare("SELECT 1 FROM login_challenges WHERE token_hash = ? AND code_hash = ?").bind(tokenHash, await codeHash(id, code)).first());
  if (!ok) {
    await c.env.DB.prepare("UPDATE login_challenges SET attempts = attempts + 1 WHERE token_hash = ?").bind(tokenHash).run();
    const left = MAX_CODE_ATTEMPTS - row.attempts - 1;
    throw new HttpError(401, left > 0 ? `Code incorrect (${left} essai${left > 1 ? "s" : ""} restant${left > 1 ? "s" : ""})` : "Code incorrect : reconnectez-vous avec votre mot de passe");
  }
  await c.env.DB.prepare("DELETE FROM login_challenges WHERE user_id = ?").bind(row.user_id).run();
  const user = await c.env.DB.prepare(
    `SELECT id, name, email, role, email_verified_at IS NOT NULL AS email_verified, avatar_url, two_factor_enabled = 1 AS two_factor
     FROM users WHERE id = ?`,
  ).bind(row.user_id).first<User>();
  if (!user) throw new HttpError(401, "Compte introuvable");
  await startSession(c, user.id);
  return c.json({ user: await loginUser(c, user) });
});

app.post("/auth/login/resend", async (c) => {
  const { id, row } = await getChallenge(c, (await body(c)).challenge);
  const wait = RESEND_COOLDOWN_S - Math.floor((Date.now() - Date.parse(row.sent_at)) / 1000);
  if (wait > 0) throw new HttpError(429, `Attendez encore ${wait} s avant de renvoyer le code`);
  if (row.resends >= MAX_CODE_RESENDS) throw new HttpError(429, "Trop d'envois : reconnectez-vous avec votre mot de passe");
  const user = await c.env.DB.prepare("SELECT id, name, email FROM users WHERE id = ?").bind(row.user_id).first<{ id: number; name: string; email: string }>();
  if (!user) throw new HttpError(401, "Compte introuvable");
  await sendLoginCode(c, user, id, false);
  return c.json({ ok: true });
});

// Turn the two-step login on or off (password asked again).
app.put("/me/two-factor", async (c) => {
  const user = requireUser(c);
  const data = await body(c);
  const row = await c.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(String(data.password ?? ""), row.password_hash))) throw new HttpError(403, "Mot de passe incorrect");
  const enabled = data.enabled === true;
  if (enabled && !canMail(c, user.email)) throw new HttpError(400, "Les e-mails ne peuvent pas être envoyés à cette adresse : double authentification impossible");
  await c.env.DB.prepare("UPDATE users SET two_factor_enabled = ? WHERE id = ?").bind(enabled ? 1 : 0, user.id).run();
  if (!enabled) await c.env.DB.prepare("DELETE FROM login_challenges WHERE user_id = ?").bind(user.id).run();
  return c.json({ two_factor: enabled });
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

// ----- password reset -----

const RESET_LINK_MINUTES = 60;

// Always answers the same way, so it cannot be used to find out which e-mails have an account.
app.post("/auth/forgot-password", async (c) => {
  const email = String((await body(c)).email ?? "").trim().toLowerCase();
  const ipKey = `forgot-ip:${clientIp(c)}`;
  const emailKey = `forgot-email:${email}`;
  if ((await countAttempts(c, ipKey)) >= 10 || (await countAttempts(c, emailKey)) >= 3) {
    throw new HttpError(429, "Trop de demandes, réessayez dans 15 minutes");
  }
  await recordAttempts(c, ipKey, emailKey);
  const user = await c.env.DB.prepare("SELECT id, name, email FROM users WHERE email = ?").bind(email)
    .first<{ id: number; name: string; email: string }>();
  if (user) {
    const token = newToken();
    const now = new Date();
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM password_resets WHERE user_id = ? OR expires_at < ?").bind(user.id, now.toISOString()),
      c.env.DB.prepare("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
        .bind(await sha256(token), user.id, new Date(now.getTime() + RESET_LINK_MINUTES * 60_000).toISOString()),
    ]);
    mail(c, user.email, {
      subject: "Réinitialise ton mot de passe EventUp",
      greeting: `Salut ${user.name.split(" ")[0]},`,
      lines: ["Tu as demandé à changer ton mot de passe. Clique sur le bouton pour en choisir un nouveau."],
      button: { label: "Choisir un nouveau mot de passe", url: `${origin(c)}/reset-password?token=${token}` },
      footer: `Ce lien est valable ${RESET_LINK_MINUTES} minutes. Si tu n'as rien demandé, ignore ce message : ton mot de passe ne change pas.`,
    });
  }
  return c.json({ ok: true });
});

app.post("/auth/reset-password", async (c) => {
  const data = await body(c);
  const token = typeof data.token === "string" ? data.token : "";
  const password = typeof data.password === "string" ? data.password : "";
  if (password.length < 8) throw new HttpError(400, "Mot de passe : 8 caractères minimum");
  const row = token
    ? await c.env.DB.prepare("SELECT user_id FROM password_resets WHERE token_hash = ? AND expires_at > ?")
        .bind(await sha256(token), new Date().toISOString()).first<{ user_id: number }>()
    : null;
  if (!row) throw new HttpError(400, "Lien invalide ou expiré. Refaites une demande.");
  const now = new Date().toISOString();
  const email = await c.env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(row.user_id).first<{ email: string }>();
  await c.env.DB.batch([
    // The link proves the user owns the address, so it also confirms it.
    c.env.DB.prepare("UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?")
      .bind(await hashPassword(password), now, row.user_id),
    c.env.DB.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(row.user_id),
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(row.user_id),
    c.env.DB.prepare("DELETE FROM auth_attempts WHERE key = ?").bind(`login-email:${email?.email ?? ""}`),
  ]);
  await startSession(c, row.user_id);
  return c.json({ ok: true });
});

// ----- own account -----

app.put("/me", async (c) => {
  const user = requireUser(c);
  const name = str((await body(c)).name, "nom", 2, 80);
  await c.env.DB.prepare("UPDATE users SET name = ? WHERE id = ?").bind(name, user.id).run();
  return c.json({ ok: true, name });
});

// Profile photo: an image this user uploaded (/api/images/<id>), or null to remove it.
app.put("/me/avatar", async (c) => {
  const user = requireUser(c);
  const value = (await body(c)).avatar_url;
  let url: string | null = null;
  if (value !== null && value !== undefined && value !== "") {
    const m = typeof value === "string" ? /^\/api\/images\/(\d+)$/.exec(value) : null;
    const own = m && (await c.env.DB.prepare("SELECT 1 FROM images WHERE id = ? AND uploaded_by = ?").bind(Number(m[1]), user.id).first());
    if (!own) throw new HttpError(400, "Photo invalide");
    url = value as string;
  }
  await c.env.DB.prepare("UPDATE users SET avatar_url = ? WHERE id = ?").bind(url, user.id).run();
  return c.json({ avatar_url: url });
});

app.put("/me/password", async (c) => {
  const user = requireUser(c);
  const data = await body(c);
  const next = typeof data.new_password === "string" ? data.new_password : "";
  if (next.length < 8) throw new HttpError(400, "Nouveau mot de passe : 8 caractères minimum");
  const row = await c.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(String(data.current_password ?? ""), row.password_hash))) {
    throw new HttpError(403, "Mot de passe actuel incorrect");
  }
  const current = await sha256(getCookie(c, SESSION_COOKIE) ?? "");
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(next), user.id),
    // Signs out every other device.
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").bind(user.id, current),
  ]);
  return c.json({ ok: true });
});

app.delete("/me", async (c) => {
  const user = requireUser(c);
  if (user.role === "admin") throw new HttpError(403, "Un administrateur ne peut pas supprimer son propre compte");
  const row = await c.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(String((await body(c)).password ?? ""), row.password_hash))) {
    throw new HttpError(403, "Mot de passe incorrect");
  }
  await deleteAccount(c, user);
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
  return c.json({ ok: true });
});

// Deletes an account with its sessions, registrations, favorites and its cancelled or removed events.
// Refused while the user still has events online.
async function deleteAccount(c: Ctx, target: { id: number; name: string }) {
  const db = c.env.DB;
  const live = await db.prepare("SELECT COUNT(*) AS n FROM events WHERE organizer_id = ? AND status = 'published'")
    .bind(target.id).first<{ n: number }>();
  if (live && live.n > 0) {
    throw new HttpError(409, `${target.name} a encore ${live.n} événement${live.n > 1 ? "s" : ""} en ligne : il faut d'abord les annuler`);
  }
  const { results: regs } = await db.prepare("SELECT event_id FROM registrations WHERE user_id = ? AND status = 'confirmed'")
    .bind(target.id).all<{ event_id: number }>();
  await db.batch([
    db.prepare("DELETE FROM registrations WHERE event_id IN (SELECT id FROM events WHERE organizer_id = ?)").bind(target.id),
    db.prepare("DELETE FROM favorites WHERE event_id IN (SELECT id FROM events WHERE organizer_id = ?)").bind(target.id),
    db.prepare("DELETE FROM events WHERE organizer_id = ?").bind(target.id),
    db.prepare("DELETE FROM registrations WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM favorites WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM email_tokens WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM login_challenges WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM push_subscriptions WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM notifications WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM event_questions WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM organizer_requests WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM images WHERE id = (SELECT CAST(substr(avatar_url, 13) AS INTEGER) FROM users WHERE id = ? AND avatar_url LIKE '/api/images/%')").bind(target.id),
    db.prepare("UPDATE images SET uploaded_by = NULL WHERE uploaded_by = ?").bind(target.id),
    db.prepare("DELETE FROM users WHERE id = ?").bind(target.id),
  ]);
  // Their freed places go to the waitlist.
  for (const r of regs) await promoteWaitlist(c, r.event_id);
}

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
  const favorite = user
    ? await c.env.DB.prepare("SELECT 1 FROM favorites WHERE user_id = ? AND event_id = ?").bind(user.id, ev.id).first()
    : null;
  return c.json({
    event: ev,
    my_registration: mine && mine.status !== "cancelled" ? mine : null,
    can_manage: canManage(user, ev),
    is_favorite: Boolean(favorite),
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
    `SELECT r.id, r.status, r.ticket_code, r.created_at, r.checked_in_at, u.name, u.email, u.avatar_url
     FROM registrations r JOIN users u ON u.id = r.user_id
     WHERE r.event_id = ? AND r.status != 'cancelled' ORDER BY r.status, r.created_at`,
  ).bind(ev.id).all();
  return c.json({ event: ev, attendees: results });
});

// Spreadsheet export of the attendee list (UTF-8 with BOM so Excel shows accents).
app.get("/events/:id/attendees.csv", async (c) => {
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
function ticketCode(raw: unknown): string {
  const text = String(raw ?? "").trim().toUpperCase();
  const code = /^HTTPS?:\/\/[^/]+\/T\/([0-9A-F]+)\/?$/.exec(text)?.[1] ?? /^EVENTUP:\d+:([0-9A-F]+)$/.exec(text)?.[1] ?? text;
  if (!/^[0-9A-F]{6,20}$/.test(code)) throw new HttpError(400, "Code de billet invalide");
  return code;
}

type TicketRow = { id: number; event_id: number; user_id: number; status: string; checked_in_at: string | null; name: string; email: string; avatar_url: string | null };
const TICKET_SELECT = `SELECT r.id, r.event_id, r.user_id, r.status, r.checked_in_at, u.name, u.email, u.avatar_url
  FROM registrations r JOIN users u ON u.id = r.user_id WHERE r.ticket_code = ?`;

// Scans a ticket at the entrance. Any organizer can do it (club members help at the door), not only the event's owner.
app.post("/events/:id/checkin", async (c) => {
  requireUser(c, "organizer", "admin");
  const ev = await getEvent(c, idParam(c));
  const reg = await c.env.DB.prepare(TICKET_SELECT).bind(ticketCode((await body(c)).code)).first<TicketRow>();
  if (!reg) throw new HttpError(404, "Billet inconnu");
  if (reg.event_id !== ev.id) throw new HttpError(409, `${reg.name} : ce billet est pour un autre événement`);
  if (reg.status !== "confirmed") {
    throw new HttpError(409, `${reg.name} : ${reg.status === "waitlist" ? "sur liste d'attente, pas de place" : "inscription annulée"}`);
  }
  const holder = { name: reg.name, avatar_url: reg.avatar_url };
  if (reg.checked_in_at) return c.json({ result: "already", ...holder, checked_in_at: reg.checked_in_at });
  const now = new Date().toISOString();
  await c.env.DB.prepare("UPDATE registrations SET checked_in_at = ? WHERE id = ?").bind(now, reg.id).run();
  await tellCheckedIn(c, reg, ev, now);
  return c.json({ result: "ok", ...holder, checked_in_at: now });
});

// Page opened by the ticket QR code: holder (name, photo) and event. The code itself is the secret,
// as on a paper ticket; no e-mail is shown. Any organizer can check the ticket in from it.
app.get("/tickets/:code", async (c) => {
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
async function tellCheckedIn(c: Ctx, reg: TicketRow, ev: EventRow, at: string) {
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

// ---------- notifications ----------

// Stores the message, then wakes every phone / browser of the user that accepted notifications.
async function notify(env: Bindings, waitUntil: (p: Promise<unknown>) => void, userId: number, n: { title: string; body: string; url: string }) {
  await env.DB.prepare("INSERT INTO notifications (user_id, title, body, url) VALUES (?, ?, ?, ?)").bind(userId, n.title, n.body, n.url).run();
  if (!env.VAPID_PRIVATE_KEY) return;
  const { results } = await env.DB.prepare("SELECT endpoint FROM push_subscriptions WHERE user_id = ?").bind(userId).all<{ endpoint: string }>();
  for (const { endpoint } of results) {
    waitUntil(
      sendPush(env, endpoint)
        .then((status) => {
          if (status === 404 || status === 410) return env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(endpoint).run();
          if (status >= 400) console.error(`push ${status} for user ${userId}`);
        })
        .catch((err) => console.error("push failed:", err instanceof Error ? err.message : err)),
    );
  }
}

app.get("/push/key", async (c) => {
  const key = await vapidPublicKey(c.env);
  if (!key) throw new HttpError(404, "Notifications non configurées");
  return c.json({ key });
});

app.post("/push/subscribe", async (c) => {
  const user = requireUser(c);
  const endpoint = (await body(c)).endpoint;
  if (!isPushEndpoint(endpoint)) throw new HttpError(400, "Abonnement aux notifications invalide");
  await c.env.DB.batch([
    // One device belongs to whoever is signed in on it now.
    c.env.DB.prepare("INSERT INTO push_subscriptions (endpoint, user_id) VALUES (?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id")
      .bind(endpoint, user.id),
    c.env.DB.prepare(
      `DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint NOT IN
         (SELECT endpoint FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 10)`,
    ).bind(user.id, user.id),
  ]);
  return c.json({ ok: true });
});

app.delete("/push/subscribe", async (c) => {
  const user = requireUser(c);
  const endpoint = (await body(c)).endpoint;
  await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").bind(String(endpoint ?? ""), user.id).run();
  return c.json({ ok: true });
});

// Called by the service worker when a push arrives: the user's messages of the last 10 minutes.
// Each phone shows them with their id as tag, so one already on screen is replaced, not repeated.
app.get("/me/notifications/pending", async (c) => {
  const user = requireUser(c);
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const { results } = await c.env.DB.prepare(
    "SELECT id, title, body, url FROM notifications WHERE user_id = ? AND created_at > ? ORDER BY id DESC LIMIT 3",
  ).bind(user.id, since).all();
  c.header("Cache-Control", "no-store");
  return c.json({ notifications: results });
});

// ---------- attendance stats (event organizer) ----------

const parisTime = (iso: string) => new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }).format(new Date(iso));

app.get("/events/:id/stats", async (c) => {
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

const MAX_QUESTIONS_PER_USER = 10; // per 15 minutes

app.get("/events/:id/questions", async (c) => {
  const ev = await getEvent(c, idParam(c));
  const user = me(c);
  const { results } = await c.env.DB.prepare(
    `SELECT q.id, q.user_id, q.body, q.answer, q.answered_at, q.created_at, u.name, u.avatar_url, a.name AS answered_by
     FROM event_questions q JOIN users u ON u.id = q.user_id LEFT JOIN users a ON a.id = q.answered_by
     WHERE q.event_id = ? ORDER BY q.created_at`,
  ).bind(ev.id).all<{ id: number; user_id: number; body: string; answer: string | null; answered_at: string | null; created_at: string; name: string; avatar_url: string | null; answered_by: string | null }>();
  const manage = canManage(user, ev);
  return c.json({
    can_answer: manage,
    questions: results.map(({ user_id, ...q }) => ({ ...q, mine: user?.id === user_id, can_delete: manage || user?.id === user_id })),
  });
});

app.post("/events/:id/questions", async (c) => {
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

async function getQuestion(c: Ctx, eventId: number) {
  const q = await c.env.DB.prepare(
    "SELECT q.id, q.user_id, q.body, u.name, u.email FROM event_questions q JOIN users u ON u.id = q.user_id WHERE q.id = ? AND q.event_id = ?",
  ).bind(Number(c.req.param("qid")), eventId).first<{ id: number; user_id: number; body: string; name: string; email: string }>();
  if (!q) throw new HttpError(404, "Question introuvable");
  return q;
}

// The event's organizer (or an admin) answers; the person who asked is told by notification and e-mail.
app.put("/events/:id/questions/:qid/answer", async (c) => {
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

app.delete("/events/:id/questions/:qid", async (c) => {
  const user = requireUser(c);
  const ev = await getEvent(c, idParam(c));
  const q = await getQuestion(c, ev.id);
  if (q.user_id !== user.id && !canManage(user, ev)) throw new HttpError(403, "Accès refusé");
  await c.env.DB.prepare("DELETE FROM event_questions WHERE id = ?").bind(q.id).run();
  return c.json({ ok: true });
});

// ---------- calendar ----------

// Events between two dates (calendar views: day, week, month, year). Cancelled ones are kept, shown struck through.
app.get("/calendar", async (c) => {
  const from = Date.parse(c.req.query("from") ?? "");
  const to = Date.parse(c.req.query("to") ?? "");
  if (!from || !to || to <= from || to - from > 400 * 86_400_000) throw new HttpError(400, "Période invalide");
  const { results } = await c.env.DB.prepare(
    `${EVENT_SELECT} WHERE e.status IN ('published', 'cancelled') AND e.starts_at >= ? AND e.starts_at < ? ORDER BY e.starts_at LIMIT 500`,
  ).bind(new Date(from).toISOString(), new Date(to).toISOString()).all();
  return c.json({ events: results });
});

// ---------- favorites & calendar ----------

app.post("/events/:id/favorite", async (c) => {
  const user = requireUser(c);
  const ev = await getEvent(c, idParam(c));
  await c.env.DB.prepare("INSERT OR IGNORE INTO favorites (user_id, event_id) VALUES (?, ?)").bind(user.id, ev.id).run();
  return c.json({ is_favorite: true });
});

app.delete("/events/:id/favorite", async (c) => {
  const user = requireUser(c);
  await c.env.DB.prepare("DELETE FROM favorites WHERE user_id = ? AND event_id = ?").bind(user.id, idParam(c)).run();
  return c.json({ is_favorite: false });
});

app.get("/me/favorites", async (c) => {
  const user = requireUser(c);
  const { results } = await c.env.DB.prepare(
    `${EVENT_SELECT} JOIN favorites f ON f.event_id = e.id
     WHERE f.user_id = ? AND e.status = 'published' ORDER BY e.starts_at`,
  ).bind(user.id).all();
  return c.json({ events: results });
});

// "Add to my calendar" file (works with Google Calendar, Outlook and the iPhone / Android calendars).
app.get("/events/:id/calendar.ics", async (c) => {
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
    `DTEND:${stamp(new Date(start.getTime() + 2 * 3_600_000))}`,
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
    const user = requireUser(c); // organizers for event photos, everyone for their profile photo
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
            (SELECT COUNT(*) FROM users WHERE role = 'organizer') AS organizers,
            (SELECT COUNT(*) FROM organizer_requests WHERE status = 'pending') AS pending_organizers,
            (SELECT COUNT(*) FROM events WHERE status = 'published') AS published_events,
            (SELECT COUNT(*) FROM registrations WHERE status = 'confirmed') AS confirmed_registrations,
            (SELECT COUNT(*) FROM registrations WHERE checked_in_at IS NOT NULL) AS checked_in,
            (SELECT COUNT(*) FROM event_questions) AS questions`,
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
  await deleteAccount(c, await adminTarget(c));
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

// ---------- day-before reminders (cron, every hour) ----------

async function sendReminders(env: Bindings, waitUntil: (p: Promise<unknown>) => void) {
  if (!(env.SMTP_USER && env.SMTP_PASS) && !env.VAPID_PRIVATE_KEY) return; // nothing would be sent: keep them for later
  const now = Date.now();
  const { results } = await env.DB.prepare(
    `SELECT r.id, r.user_id, r.ticket_code, u.name, u.email, e.title, e.starts_at, e.location
     FROM registrations r JOIN users u ON u.id = r.user_id JOIN events e ON e.id = r.event_id
     WHERE r.status = 'confirmed' AND r.reminded_at IS NULL AND e.status = 'published'
       AND e.starts_at BETWEEN ? AND ? LIMIT 50`,
  ).bind(new Date(now + 20 * 3_600_000).toISOString(), new Date(now + 28 * 3_600_000).toISOString())
    .all<TicketInfo & { id: number; user_id: number }>();
  if (!results.length) return;
  const site = env.APP_URL ?? "https://eventup.albion-profit-scanner.workers.dev";
  for (const r of results) {
    queueMail(env, waitUntil, r.email, {
      subject: `C'est demain : ${r.title}`,
      greeting: `Salut ${r.name.split(" ")[0]},`,
      lines: [`Petit rappel : « ${r.title} », c'est demain. Pense à avoir ton billet (QR code) sur ton téléphone.`],
      details: [["Quand", fmtWhen(r.starts_at)], ["Où", r.location], ["Billet n°", r.ticket_code]],
      button: { label: "Voir mon billet", url: `${site}/tickets` },
      footer: "Tu ne peux plus venir ? Annule depuis l'app pour laisser ta place à quelqu'un sur liste d'attente.",
    });
    await notify(env, waitUntil, r.user_id, {
      title: `C'est demain : ${r.title}`,
      body: `${fmtWhen(r.starts_at)} · ${r.location}. Ton billet est dans l'app.`,
      url: "/tickets",
    });
  }
  const ids = results.map((r) => r.id);
  await env.DB.prepare(`UPDATE registrations SET reminded_at = ? WHERE id IN (${ids.map(() => "?").join(",")})`)
    .bind(new Date().toISOString(), ...ids).run();
}

export default {
  fetch: app.fetch,
  scheduled(_event, env, ctx) {
    ctx.waitUntil(sendReminders(env, (p) => ctx.waitUntil(p)));
    ctx.waitUntil(env.DB.prepare("DELETE FROM notifications WHERE created_at < ?").bind(new Date(Date.now() - 7 * 86_400_000).toISOString()).run());
  },
} satisfies ExportedHandler<Bindings>;
