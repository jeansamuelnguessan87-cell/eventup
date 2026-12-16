// Hourly jobs: day-before reminders and review requests.
import { queueMail, fmtWhen } from "./emails";
import { type Bindings, type TicketInfo, notify } from "./app";

// ---------- day-before reminders (cron, every hour) ----------

export async function sendReminders(env: Bindings, waitUntil: (p: Promise<unknown>) => void) {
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

// About 2 hours after the end, participants scanned at the entrance get a "give your review" notification.
export async function askReviews(env: Bindings, waitUntil: (p: Promise<unknown>) => void) {
  const now = Date.now();
  const { results } = await env.DB.prepare(
    `SELECT r.id, r.user_id, e.id AS event_id, e.title
     FROM registrations r JOIN events e ON e.id = r.event_id
     WHERE r.status = 'confirmed' AND r.checked_in_at IS NOT NULL AND r.review_asked_at IS NULL AND e.status = 'published'
       AND COALESCE(e.ends_at, strftime('%Y-%m-%dT%H:%M:%fZ', e.starts_at, '+2 hours')) BETWEEN ? AND ?
       AND NOT EXISTS (SELECT 1 FROM event_reviews rv WHERE rv.event_id = e.id AND rv.user_id = r.user_id)
     LIMIT 100`,
  ).bind(new Date(now - 26 * 3_600_000).toISOString(), new Date(now - 2 * 3_600_000).toISOString())
    .all<{ id: number; user_id: number; event_id: number; title: string }>();
  for (const r of results) {
    await notify(env, waitUntil, r.user_id, {
      title: `Alors, c'était comment ? ⭐`,
      body: `Donne ton avis sur « ${r.title} » : ça aide l'organisateur et les autres étudiants.`,
      url: `/events/${r.event_id}#reviews`,
    });
  }
  if (results.length) {
    const ids = results.map((r) => r.id);
    await env.DB.prepare(`UPDATE registrations SET review_asked_at = ? WHERE id IN (${ids.map(() => "?").join(",")})`)
      .bind(new Date().toISOString(), ...ids).run();
  }
}
