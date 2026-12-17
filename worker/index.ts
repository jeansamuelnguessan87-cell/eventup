// Worker entry: the API (Hono, under /api) and the hourly cron. The routes live in worker/routes/.
import { createApp, type Bindings } from "./app";
import { routes as auth } from "./routes/auth";
import { routes as events } from "./routes/events";
import { routes as notifications } from "./routes/notifications";
import { routes as community } from "./routes/community";
import { routes as calendar } from "./routes/calendar";
import { routes as pictures } from "./routes/pictures";
import { routes as admin } from "./routes/admin";
import { routes as ideas } from "./routes/ideas";
import { askReviews, sendReminders } from "./cron";
import { eventPage, ideaPage } from "./share";

const app = createApp();
for (const r of [auth, events, notifications, community, calendar, pictures, admin, ideas]) app.route("/", r);

export default {
  fetch(req, env, ctx) {
    // /events/:id opened directly (or read by an app building a link preview): page with the event's tags.
    const m = /^\/events\/(\d+)\/?$/.exec(new URL(req.url).pathname);
    if (m && req.method === "GET") return eventPage(req, env, Number(m[1]));
    const idea = /^\/ideas\/(\d+)\/?$/.exec(new URL(req.url).pathname);
    if (idea && req.method === "GET") return ideaPage(req, env, Number(idea[1]));
    return app.fetch(req, env, ctx);
  },
  scheduled(_event, env, ctx) {
    ctx.waitUntil(sendReminders(env, (p) => ctx.waitUntil(p)));
    ctx.waitUntil(askReviews(env, (p) => ctx.waitUntil(p)));
    ctx.waitUntil(env.DB.prepare("DELETE FROM notifications WHERE created_at < ?").bind(new Date(Date.now() - 7 * 86_400_000).toISOString()).run());
  },
} satisfies ExportedHandler<Bindings>;
