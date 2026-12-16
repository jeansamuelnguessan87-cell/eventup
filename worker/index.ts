// Worker entry: the API (Hono, under /api) and the hourly cron. The routes live in worker/routes/.
import { app, type Bindings } from "./app";
import "./routes/auth";
import "./routes/events";
import "./routes/notifications";
import "./routes/community";
import "./routes/calendar";
import "./routes/pictures";
import "./routes/admin";
import { askReviews, sendReminders } from "./cron";

app.notFound((c) => c.json({ error: "Route inconnue" }, 404));

export default {
  fetch: app.fetch,
  scheduled(_event, env, ctx) {
    ctx.waitUntil(sendReminders(env, (p) => ctx.waitUntil(p)));
    ctx.waitUntil(askReviews(env, (p) => ctx.waitUntil(p)));
    ctx.waitUntil(env.DB.prepare("DELETE FROM notifications WHERE created_at < ?").bind(new Date(Date.now() - 7 * 86_400_000).toISOString()).run());
  },
} satisfies ExportedHandler<Bindings>;
