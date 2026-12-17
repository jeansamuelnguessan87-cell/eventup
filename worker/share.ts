// Link previews (WhatsApp, Instagram, Messenger, Discord...): a shared event link shows
// the event's photo, title, date and place. Apps that build previews read the HTML without
// running JavaScript, so the Worker writes these tags into the page for /events/:id and /ideas/:id.
import { type Bindings } from "./app";
import { fmtWhen } from "./emails";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

type Preview = { title: string; pageTitle: string; description: string; path: string; image: string };

export async function eventPage(req: Request, env: Bindings, id: number): Promise<Response> {
  const ev = await env.DB.prepare(
    "SELECT id, title, description, starts_at, location, image_url FROM events WHERE id = ? AND status != 'removed'",
  ).bind(id).first<{ id: number; title: string; description: string; starts_at: string; location: string; image_url: string }>();
  if (!ev) return shell(req, env);
  const when = fmtWhen(ev.starts_at);
  const about = excerpt(ev.description);
  return withPreview(req, env, {
    title: ev.title,
    pageTitle: `${ev.title} · EventUp`,
    description: `${when.charAt(0).toUpperCase()}${when.slice(1)} · ${ev.location}${about ? ` — ${about}` : ""}`,
    path: `/events/${ev.id}`,
    image: ev.image_url,
  });
}

// A shared student idea: "💡 Idée d'étudiant", place, number of supporters, first photo.
export async function ideaPage(req: Request, env: Bindings, id: number): Promise<Response> {
  const idea = await env.DB.prepare(
    `SELECT id, title, pitch, location, images, (SELECT COUNT(*) FROM idea_votes v WHERE v.idea_id = i.id) AS votes
     FROM event_ideas i WHERE id = ? AND status != 'pending'`,
  ).bind(id).first<{ id: number; title: string; pitch: string; location: string; images: string; votes: number }>();
  if (!idea) return shell(req, env);
  let image = "";
  try {
    image = (JSON.parse(idea.images) as string[])[0] ?? "";
  } catch {
    /* no photo */
  }
  const about = excerpt(idea.pitch);
  return withPreview(req, env, {
    title: `💡 ${idea.title}`,
    pageTitle: `${idea.title} · Idée EventUp`,
    description: `Idée d'étudiant · ${idea.location ? `${idea.location} · ` : ""}${idea.votes} « J'y vais »${about ? ` — ${about}` : ""}`,
    path: `/ideas/${idea.id}`,
    image,
  });
}

const excerpt = (text: string) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 140 ? `${t.slice(0, 140)}…` : t;
};

const shell = (req: Request, env: Bindings) => env.ASSETS.fetch(new Request(new URL("/", req.url), { headers: req.headers }));

async function withPreview(req: Request, env: Bindings, p: Preview): Promise<Response> {
  const url = new URL(req.url);
  const page = await shell(req, env);
  if (!page.ok) return page;
  const image = new URL(p.image || "/icon-512.png", url.origin).href;
  const tags: [string, string, string][] = [
    ["name", "description", p.description],
    ["property", "og:type", "website"],
    ["property", "og:site_name", "EventUp"],
    ["property", "og:title", p.title],
    ["property", "og:description", p.description],
    ["property", "og:url", `${url.origin}${p.path}`],
    ["property", "og:image", image],
    ["property", "og:image:alt", p.title],
    ["property", "og:locale", "fr_FR"],
    ["name", "twitter:card", p.image ? "summary_large_image" : "summary"],
  ];
  const html = tags.map(([attr, key, value]) => `<meta ${attr}="${key}" content="${esc(value)}" />`).join("\n    ");

  const remove = { element: (e: Element) => void e.remove() };
  const res = new HTMLRewriter()
    .on('meta[name="description"]', remove)
    .on('meta[property^="og:"]', remove)
    .on('meta[name^="twitter:"]', remove)
    .on("title", { element: (e) => void e.setInnerContent(p.pageTitle) })
    .on("head", { element: (e) => void e.append(html, { html: true }) })
    .transform(page);
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "public, max-age=300"); // preview cards refresh within minutes after an edit
  return new Response(res.body, { status: res.status, headers });
}
