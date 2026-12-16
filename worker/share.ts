// Link previews (WhatsApp, Instagram, Messenger, Discord...): a shared event link shows
// the event's photo, title, date and place. Apps that build previews read the HTML without
// running JavaScript, so the Worker writes these tags into the page for /events/:id.
import { type Bindings } from "./app";
import { fmtWhen } from "./emails";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function eventPage(req: Request, env: Bindings, id: number): Promise<Response> {
  const url = new URL(req.url);
  const page = await env.ASSETS.fetch(new Request(new URL("/", url), { headers: req.headers }));
  const ev = await env.DB.prepare(
    "SELECT id, title, description, starts_at, location, image_url FROM events WHERE id = ? AND status != 'removed'",
  ).bind(id).first<{ id: number; title: string; description: string; starts_at: string; location: string; image_url: string }>();
  if (!ev || !page.ok) return page;

  const when = fmtWhen(ev.starts_at);
  const about = ev.description.replace(/\s+/g, " ").trim();
  const description = `${when.charAt(0).toUpperCase()}${when.slice(1)} · ${ev.location}${about ? ` — ${about.slice(0, 140)}${about.length > 140 ? "…" : ""}` : ""}`;
  const image = new URL(ev.image_url || "/icon-512.png", url.origin).href;
  const tags: [string, string, string][] = [
    ["name", "description", description],
    ["property", "og:type", "website"],
    ["property", "og:site_name", "EventUp"],
    ["property", "og:title", ev.title],
    ["property", "og:description", description],
    ["property", "og:url", `${url.origin}/events/${ev.id}`],
    ["property", "og:image", image],
    ["property", "og:image:alt", ev.title],
    ["property", "og:locale", "fr_FR"],
    ["name", "twitter:card", ev.image_url ? "summary_large_image" : "summary"],
  ];
  const html = tags.map(([attr, key, value]) => `<meta ${attr}="${key}" content="${esc(value)}" />`).join("\n    ");

  const remove = { element: (e: Element) => void e.remove() };
  const res = new HTMLRewriter()
    .on('meta[name="description"]', remove)
    .on('meta[property^="og:"]', remove)
    .on('meta[name^="twitter:"]', remove)
    .on("title", { element: (e) => void e.setInnerContent(`${ev.title} · EventUp`) })
    .on("head", { element: (e) => void e.append(html, { html: true }) })
    .transform(page);
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "public, max-age=300"); // preview cards refresh within minutes after an edit
  return new Response(res.body, { status: res.status, headers });
}
