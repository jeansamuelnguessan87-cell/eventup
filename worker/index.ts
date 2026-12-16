// Worker entry: the API (Hono, under /api) and the hourly cron. The routes live in worker/routes/.
import { createApp, type Bindings } from "./app";
import { routes as auth } from "./routes/auth";
import { routes as events } from "./routes/events";
import { routes as notifications } from "./routes/notifications";
import { routes as community } from "./routes/community";
import { routes as calendar } from "./routes/calendar";
import { routes as pictures } from "./routes/pictures";
import { routes as admin } from "./routes/admin";
import { askReviews, sendReminders } from "./cron";

const app = createApp();
for (const r of [auth, events, notifications, community, calendar, pictures, admin]) app.route("/", r);

export default {
  fetch: app.fetch,
  scheduled(_event, env, ctx) {
    ctx.waitUntil(sendReminders(env, (p) => ctx.waitUntil(p)));
    ctx.waitUntil(askReviews(env, (p) => ctx.waitUntil(p)));
    ctx.waitUntil(env.DB.prepare("DELETE FROM notifications WHERE created_at < ?").bind(new Date(Date.now() - 7 * 86_400_000).toISOString()).run());
  },
} satisfies ExportedHandler<Bindings>;
