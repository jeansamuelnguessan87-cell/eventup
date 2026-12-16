// Web Push subscriptions and the notifications the service worker shows.
import { isPushEndpoint, vapidPublicKey } from "../push";
import { router, HttpError, body, requireUser } from "../app";

export const routes = router();

// ---------- notifications ----------


routes.get("/push/key", async (c) => {
  const key = await vapidPublicKey(c.env);
  if (!key) throw new HttpError(404, "Notifications non configurées");
  return c.json({ key });
});

routes.post("/push/subscribe", async (c) => {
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

routes.delete("/push/subscribe", async (c) => {
  const user = requireUser(c);
  const endpoint = (await body(c)).endpoint;
  await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").bind(String(endpoint ?? ""), user.id).run();
  return c.json({ ok: true });
});

// Called by the service worker when a push arrives: the user's messages of the last 10 minutes.
// Each phone shows them with their id as tag, so one already on screen is replaced, not repeated.
routes.get("/me/notifications/pending", async (c) => {
  const user = requireUser(c);
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const { results } = await c.env.DB.prepare(
    "SELECT id, title, body, url FROM notifications WHERE user_id = ? AND created_at > ? ORDER BY id DESC LIMIT 3",
  ).bind(user.id, since).all();
  c.header("Cache-Control", "no-store");
  return c.json({ notifications: results });
});
