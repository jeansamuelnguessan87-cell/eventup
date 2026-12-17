// Event ideas from students: anyone proposes, an organizer approves before it is shown, others say
// "J'y vais"; past the threshold one organizer turns it into an event and the supporters register first.
import { type Bindings, type Ctx, type User, CATEGORIES, isImageUrl, router, HttpError, body, str, idParam, me, requireUser, requireVerified, countAttempts, recordAttempts, wakeDevices } from "../app";

export const routes = router();

export const IDEA_DAYS = 30; // an idea that does not reach the threshold disappears after this
export const PRIORITY_HOURS = 24; // head start of the supporters once the event is published
export const ideaThreshold = (env: Bindings) => Math.max(2, Number(env.IDEA_THRESHOLD) || 15);

const IDEA_SELECT = `
  SELECT i.id, i.title, i.category, i.period, i.pitch, i.location, i.images, i.status, i.event_id, i.created_at, i.validated_at, i.user_id,
         u.name AS author, (SELECT COUNT(*) FROM idea_votes v WHERE v.idea_id = i.id) AS votes
  FROM event_ideas i LEFT JOIN users u ON u.id = i.user_id`;

type IdeaRow = {
  id: number; title: string; category: string; period: string; pitch: string; location: string; images: string; status: "pending" | "open" | "validated" | "done";
  event_id: number | null; created_at: string; validated_at: string | null; user_id: number | null; author: string | null; votes: number;
};

async function getIdea(c: Ctx, id: number) {
  const idea = await c.env.DB.prepare(`${IDEA_SELECT} WHERE i.id = ?`).bind(id).first<IdeaRow>();
  if (!idea) throw new HttpError(404, "Idée introuvable");
  return idea;
}

const expired = (i: IdeaRow) => i.status === "open" && Date.parse(i.created_at) < Date.now() - IDEA_DAYS * 86_400_000;

// Notification to many people at once: one insert for all, push to the first devices (connection limit).
async function notifyMany(c: Ctx, userIdsSql: string, binds: unknown[], n: { title: string; body: string; url: string }) {
  const db = c.env.DB;
  const [, devices] = await db.batch([
    db.prepare(`INSERT INTO notifications (user_id, title, body, url) SELECT id, ?, ?, ? FROM (${userIdsSql})`).bind(n.title, n.body, n.url, ...binds),
    db.prepare(`SELECT endpoint FROM push_subscriptions WHERE user_id IN (${userIdsSql}) LIMIT 25`).bind(...binds),
  ]);
  if (c.env.VAPID_PRIVATE_KEY) {
    wakeDevices(c.env, (p) => c.executionCtx.waitUntil(p), (devices.results as { endpoint: string }[]).map((d) => d.endpoint));
  }
}

const isOrganizer = (u: User | null | undefined) => u?.role === "organizer" || u?.role === "admin";

// Pending ideas are seen only by their author and by the organizers who approve them.
function assertVisible(c: Ctx, i: IdeaRow) {
  const user = me(c);
  if (i.status === "pending" && !isOrganizer(user) && user?.id !== i.user_id) throw new HttpError(404, "Idée introuvable");
}

function parseImages(json: string): string[] {
  try {
    const list = JSON.parse(json);
    return Array.isArray(list) ? list.filter((u): u is string => typeof u === "string") : [];
  } catch {
    return [];
  }
}

export const MAX_IDEA_IMAGES = 4;

function view(c: Ctx, i: IdeaRow, voted: boolean) {
  const user = me(c);
  return {
    id: i.id, title: i.title, category: i.category, period: i.period, pitch: i.pitch, location: i.location, images: parseImages(i.images), status: i.status,
    event_id: i.event_id, author: i.author, votes: i.votes, created_at: i.created_at, validated_at: i.validated_at,
    expires_at: new Date(Date.parse(i.created_at) + IDEA_DAYS * 86_400_000).toISOString(),
    voted,
    mine: user?.id === i.user_id,
    can_approve: i.status === "pending" && isOrganizer(user),
    can_delete: user?.role === "admin" || (i.status === "pending" && isOrganizer(user)) || (user?.id === i.user_id && (i.status === "pending" || i.status === "open")),
  };
}

// Open ideas (not expired), validated ones waiting for an organizer, those turned into events lately,
// and pending ones for the organizers (all) and their authors (their own).
routes.get("/ideas", async (c) => {
  const user = me(c);
  const since = new Date(Date.now() - IDEA_DAYS * 86_400_000).toISOString();
  const { results } = await c.env.DB.prepare(
    `${IDEA_SELECT} WHERE (i.status = 'open' AND i.created_at > ?1) OR i.status = 'validated'
       OR (i.status = 'done' AND i.validated_at > ?1)
       OR (i.status = 'pending' AND (?2 OR i.user_id = ?3))
     ORDER BY CASE i.status WHEN 'pending' THEN 0 WHEN 'validated' THEN 1 WHEN 'open' THEN 2 ELSE 3 END, votes DESC, i.created_at DESC LIMIT 100`,
  ).bind(since, isOrganizer(user) ? 1 : 0, user?.id ?? 0).all<IdeaRow>();
  const voted = new Set<number>();
  if (user && results.length) {
    const r = await c.env.DB.prepare("SELECT idea_id FROM idea_votes WHERE user_id = ?").bind(user.id).all<{ idea_id: number }>();
    for (const v of r.results) voted.add(v.idea_id);
  }
  return c.json({ threshold: ideaThreshold(c.env), ideas: results.map((i) => view(c, i, voted.has(i.id))) });
});

routes.get("/ideas/:id", async (c) => {
  const idea = await getIdea(c, idParam(c));
  assertVisible(c, idea);
  const user = me(c);
  const voted = user ? Boolean(await c.env.DB.prepare("SELECT 1 FROM idea_votes WHERE idea_id = ? AND user_id = ?").bind(idea.id, user.id).first()) : false;
  return c.json({ threshold: ideaThreshold(c.env), idea: view(c, idea, voted) });
});

routes.post("/ideas", async (c) => {
  const user = requireUser(c);
  requireVerified(user);
  const data = await body(c);
  const category = String(data.category ?? "");
  if (!(CATEGORIES as readonly string[]).includes(category)) throw new HttpError(400, "Catégorie invalide");
  const title = str(data.title, "titre", 3, 80);
  const period = typeof data.period === "string" ? data.period.trim().slice(0, 80) : "";
  const pitch = typeof data.pitch === "string" ? data.pitch.trim().slice(0, 3000) : "";
  const location = str(data.location, "adresse", 3, 200);
  const images = Array.isArray(data.images) ? data.images.filter((u): u is string => typeof u === "string").map((u) => u.trim()) : [];
  if (images.length > MAX_IDEA_IMAGES) throw new HttpError(400, `${MAX_IDEA_IMAGES} photos au plus`);
  if (images.some((u) => !isImageUrl(u))) throw new HttpError(400, "Photo invalide");
  const key = `idea:${user.id}`;
  if ((await countAttempts(c, key)) >= 3) throw new HttpError(429, "3 idées par quart d'heure au plus");
  await recordAttempts(c, key);
  const res = await c.env.DB.prepare("INSERT INTO event_ideas (user_id, title, category, period, pitch, location, images) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(user.id, title, category, period, pitch, location, JSON.stringify(images)).run();
  const id = Number(res.meta.last_row_id);
  await c.env.DB.prepare("INSERT INTO idea_votes (idea_id, user_id) VALUES (?, ?)").bind(id, user.id).run(); // the author is in
  if (isOrganizer(user)) {
    // An organizer's own idea needs no approval.
    await c.env.DB.prepare("UPDATE event_ideas SET status = 'open' WHERE id = ?").bind(id).run();
  } else {
    await notifyMany(c, "SELECT id FROM users WHERE role IN ('organizer', 'admin')", [], {
      title: "💡 Nouvelle idée à valider",
      body: `« ${title} », proposée par ${user.name}`,
      url: "/organizer#ideas",
    });
  }
  return c.json({ idea: view(c, await getIdea(c, id), true) }, 201);
});

// An organizer approves a pending idea: from now on everyone sees it and can support it (30 days).
routes.post("/ideas/:id/approve", async (c) => {
  requireUser(c, "organizer", "admin");
  const idea = await getIdea(c, idParam(c));
  const done = await c.env.DB.prepare("UPDATE event_ideas SET status = 'open', created_at = ? WHERE id = ? AND status = 'pending'")
    .bind(new Date().toISOString(), idea.id).run();
  if (!done.meta.changes) throw new HttpError(409, "Cette idée a déjà été traitée");
  if (idea.user_id) {
    await notifyMany(c, "SELECT ? AS id", [idea.user_id], {
      title: "Ton idée est en ligne 💡",
      body: `« ${idea.title} » a été validée : partage-la pour réunir des soutiens.`,
      url: `/ideas#idea-${idea.id}`,
    });
  }
  return c.json({ idea: view(c, await getIdea(c, idea.id), false) });
});

// "J'y vais": past the threshold, the idea is validated and every organizer is told.
routes.post("/ideas/:id/vote", async (c) => {
  const user = requireUser(c);
  requireVerified(user);
  const idea = await getIdea(c, idParam(c));
  assertVisible(c, idea);
  if (idea.status === "pending") throw new HttpError(409, "Cette idée attend la validation d'un organisateur");
  if (idea.status === "done" || expired(idea)) throw new HttpError(409, "Cette idée n'accepte plus de soutiens");
  await c.env.DB.prepare("INSERT OR IGNORE INTO idea_votes (idea_id, user_id) VALUES (?, ?)").bind(idea.id, user.id).run();
  const threshold = ideaThreshold(c.env);
  // Only one request can switch it (status condition), so organizers are told once.
  const switched = await c.env.DB.prepare(
    `UPDATE event_ideas SET status = 'validated', validated_at = ?
     WHERE id = ? AND status = 'open' AND (SELECT COUNT(*) FROM idea_votes WHERE idea_id = ?) >= ?`,
  ).bind(new Date().toISOString(), idea.id, idea.id, threshold).run();
  if (switched.meta.changes) {
    await notifyMany(c, "SELECT id FROM users WHERE role IN ('organizer', 'admin')", [], {
      title: `💡 Idée validée : ${idea.title}`,
      body: `${threshold} étudiants veulent y aller. Qui s'en occupe ?`,
      url: "/organizer#ideas",
    });
    if (idea.user_id) {
      await notifyMany(c, "SELECT ? AS id", [idea.user_id], {
        title: "Ton idée a convaincu 🎉",
        body: `« ${idea.title} » a atteint ${threshold} soutiens : les organisateurs sont prévenus.`,
        url: `/ideas#idea-${idea.id}`,
      });
    }
  }
  return c.json({ idea: view(c, await getIdea(c, idea.id), true) });
});

routes.delete("/ideas/:id/vote", async (c) => {
  const user = requireUser(c);
  const idea = await getIdea(c, idParam(c));
  if (idea.status !== "open") throw new HttpError(409, "L'idée est déjà validée");
  if (idea.user_id === user.id) throw new HttpError(400, "Tu as proposé cette idée");
  await c.env.DB.prepare("DELETE FROM idea_votes WHERE idea_id = ? AND user_id = ?").bind(idea.id, user.id).run();
  return c.json({ idea: view(c, await getIdea(c, idea.id), false) });
});

routes.delete("/ideas/:id", async (c) => {
  const user = requireUser(c);
  const idea = await getIdea(c, idParam(c));
  const author = idea.user_id === user.id;
  const allowed = user.role === "admin" || (idea.status === "pending" && isOrganizer(user)) || (author && (idea.status === "pending" || idea.status === "open"));
  if (!allowed) throw new HttpError(403, "Accès refusé");
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE events SET idea_id = NULL WHERE idea_id = ?").bind(idea.id),
    c.env.DB.prepare("DELETE FROM idea_votes WHERE idea_id = ?").bind(idea.id),
    c.env.DB.prepare("DELETE FROM event_ideas WHERE id = ?").bind(idea.id),
  ]);
  if (idea.status === "pending" && !author && idea.user_id) {
    await notifyMany(c, "SELECT ? AS id", [idea.user_id], {
      title: "Idée non retenue",
      body: `« ${idea.title} » n'a pas été validée par les organisateurs. Tu peux en proposer une autre !`,
      url: "/ideas",
    });
  }
  return c.json({ ok: true });
});

// Called when an organizer publishes the event made from a validated idea (POST /events with idea_id).
export async function linkIdeaToEvent(c: Ctx, ideaId: number, eventId: number) {
  const idea = await getIdea(c, ideaId);
  if (idea.status !== "validated") throw new HttpError(409, "Cette idée n'attend pas d'organisateur");
  const until = new Date(Date.now() + PRIORITY_HOURS * 3_600_000).toISOString();
  const db = c.env.DB;
  const [, taken] = await db.batch([
    db.prepare("UPDATE events SET idea_id = ?, priority_until = ? WHERE id = ?").bind(idea.id, until, eventId),
    db.prepare("UPDATE event_ideas SET status = 'done', event_id = ? WHERE id = ? AND status = 'validated'").bind(eventId, idea.id),
  ]);
  if (!taken.meta.changes) throw new HttpError(409, "Un autre organisateur vient de s'en occuper");
  await notifyMany(c, "SELECT user_id AS id FROM idea_votes WHERE idea_id = ?", [idea.id], {
    title: "L'idée que tu soutiens devient un événement 🎉",
    body: `« ${idea.title} » est publié : inscris-toi avant tout le monde (24 h de priorité).`,
    url: `/events/${eventId}`,
  });
}

// During the head start, only the idea's supporters can register.
export async function checkPriority(c: Ctx, ev: Record<string, unknown>, userId: number) {
  if (!ev.idea_id || !ev.priority_until || Date.parse(String(ev.priority_until)) <= Date.now()) return;
  const supporter = await c.env.DB.prepare("SELECT 1 FROM idea_votes WHERE idea_id = ? AND user_id = ?").bind(Number(ev.idea_id), userId).first();
  if (supporter) return;
  const at = new Intl.DateTimeFormat("fr-FR", { weekday: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" })
    .format(new Date(String(ev.priority_until)));
  throw new HttpError(409, `Inscriptions réservées aux étudiants qui ont soutenu l'idée jusqu'à ${at}`);
}

export async function isSupporter(c: Ctx, ideaId: unknown, userId: number | undefined) {
  if (!ideaId || !userId) return false;
  return Boolean(await c.env.DB.prepare("SELECT 1 FROM idea_votes WHERE idea_id = ? AND user_id = ?").bind(Number(ideaId), userId).first());
}
