// Sign up, e-mail confirmation, login (with 2FA), password reset, profile.
import { getCookie, deleteCookie } from "hono/cookie";
import { hashPassword, verifyPassword, newToken, sha256 } from "../auth";
import { type User, type Ctx, SESSION_COOKIE, MAX_FAILED_PER_EMAIL, MAX_FAILED_PER_IP, MAX_SIGNUPS_PER_IP, MAX_VERIFY_MAILS_PER_USER, VERIFY_LINK_HOURS, router, HttpError, body, str, me, requireUser, promoteWaitlist, isLocal, mailConfigured, isVerified, origin, mail, startSession, countAttempts, recordAttempts, requireVerified } from "../app";

export const routes = router();

// ---------- auth ----------

export const clientIp = (c: Ctx) => c.req.header("CF-Connecting-IP") ?? "local";



// Sends a one-time confirmation link. Mail goes out after the response (waitUntil) so signup stays fast.
export async function sendVerificationMail(c: Ctx, user: { id: number; name: string; email: string }) {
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
export let dummyHash: Promise<string> | null = null;

routes.post("/auth/signup", async (c) => {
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

routes.post("/auth/login", async (c) => {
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

export async function loginUser(c: Ctx, row: User & { password_hash?: string }) {
  const { password_hash: _, ...user } = row;
  return { ...user, two_factor: Boolean(user.two_factor), email_verified: isVerified(c, user.email_verified), organizer_request: await organizerRequestStatus(c, row.id) };
}

// ----- two-step login (code by e-mail) -----

export const LOGIN_CODE_MINUTES = 10;
export const MAX_CODE_ATTEMPTS = 5;
export const MAX_CODE_RESENDS = 3;
export const RESEND_COOLDOWN_S = 60;

export const maskEmail = (email: string) => email.replace(/^(.)(.*)(@.*)$/, (_, a: string, b: string, d: string) => `${a}${"•".repeat(Math.min(b.length, 6))}${d}`);
export const codeHash = (challenge: string, code: string) => sha256(`${challenge}:${code}`);
// Mail can reach this address (demo accounts use .test, which receives nothing).
export const canMail = (c: Ctx, email: string) => isLocal(c) || (mailConfigured(c) && !email.endsWith(".test"));

export async function sendLoginCode(c: Ctx, user: { id: number; name: string; email: string }, challenge: string, fresh: boolean) {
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

export type Challenge = { user_id: number; expires_at: string; attempts: number; resends: number; sent_at: string };
export async function getChallenge(c: Ctx, challenge: unknown) {
  const id = typeof challenge === "string" ? challenge : "";
  const row = id && (await c.env.DB.prepare("SELECT user_id, expires_at, attempts, resends, sent_at FROM login_challenges WHERE token_hash = ?")
    .bind(await sha256(id)).first<Challenge>());
  if (!row || row.expires_at < new Date().toISOString() || row.attempts >= MAX_CODE_ATTEMPTS) {
    throw new HttpError(401, "Code expiré ou trop d'essais : reconnectez-vous avec votre mot de passe");
  }
  return { id, row };
}

routes.post("/auth/login/verify", async (c) => {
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

routes.post("/auth/login/resend", async (c) => {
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
routes.put("/me/two-factor", async (c) => {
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

routes.post("/auth/logout", async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
  return c.json({ ok: true });
});

export async function organizerRequestStatus(c: Ctx, userId: number) {
  const row = await c.env.DB.prepare("SELECT status FROM organizer_requests WHERE user_id = ?").bind(userId).first<{ status: string }>();
  return row?.status ?? null;
}

routes.get("/auth/me", async (c) => {
  const user = me(c);
  return c.json({ user: user && { ...user, organizer_request: await organizerRequestStatus(c, user.id) } });
});

// The link from the e-mail. No session needed: it may be opened on another device.
routes.post("/auth/verify-email", async (c) => {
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

routes.post("/auth/resend-verification", async (c) => {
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

export const RESET_LINK_MINUTES = 60;

// Always answers the same way, so it cannot be used to find out which e-mails have an account.
routes.post("/auth/forgot-password", async (c) => {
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

routes.post("/auth/reset-password", async (c) => {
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

routes.put("/me", async (c) => {
  const user = requireUser(c);
  const name = str((await body(c)).name, "nom", 2, 80);
  await c.env.DB.prepare("UPDATE users SET name = ? WHERE id = ?").bind(name, user.id).run();
  return c.json({ ok: true, name });
});

// Profile photo: an image this user uploaded (/api/images/<id>), or null to remove it.
routes.put("/me/avatar", async (c) => {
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

routes.put("/me/password", async (c) => {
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

routes.delete("/me", async (c) => {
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
export async function deleteAccount(c: Ctx, target: { id: number; name: string }) {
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
    db.prepare("DELETE FROM event_reviews WHERE event_id IN (SELECT id FROM events WHERE organizer_id = ?)").bind(target.id),
    db.prepare("DELETE FROM question_reports WHERE question_id IN (SELECT q.id FROM event_questions q JOIN events e ON e.id = q.event_id WHERE e.organizer_id = ?1 OR q.user_id = ?1)").bind(target.id),
    db.prepare("DELETE FROM event_questions WHERE event_id IN (SELECT id FROM events WHERE organizer_id = ?)").bind(target.id),
    db.prepare("DELETE FROM event_announcements WHERE event_id IN (SELECT id FROM events WHERE organizer_id = ?)").bind(target.id),
    db.prepare("UPDATE event_announcements SET user_id = NULL WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM idea_votes WHERE user_id = ?").bind(target.id),
    db.prepare("UPDATE event_ideas SET user_id = NULL WHERE user_id = ?").bind(target.id),
    db.prepare("UPDATE event_ideas SET event_id = NULL WHERE event_id IN (SELECT id FROM events WHERE organizer_id = ?)").bind(target.id),
    db.prepare("DELETE FROM events WHERE organizer_id = ?").bind(target.id),
    db.prepare("DELETE FROM registrations WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM favorites WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM event_reviews WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM question_reports WHERE user_id = ?").bind(target.id),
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


// A student asks to become organizer (again after a refusal).
routes.post("/me/organizer-request", async (c) => {
  const user = requireUser(c, "student");
  requireVerified(user);
  await c.env.DB.prepare(
    `INSERT INTO organizer_requests (user_id, status, created_at) VALUES (?1, 'pending', ?2)
     ON CONFLICT (user_id) DO UPDATE SET status = 'pending', created_at = ?2, decided_at = NULL WHERE status != 'pending'`,
  ).bind(user.id, new Date().toISOString()).run();
  return c.json({ organizer_request: "pending" }, 201);
});
