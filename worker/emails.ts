// Branded e-mails (ESTIAM-style colours), sent through Gmail when SMTP secrets are set.
import { sendMail, type MailConfig } from "./mail";

export type MailEnv = { SMTP_USER?: string; SMTP_PASS?: string };

export function mailConfig(env: MailEnv): MailConfig | null {
  if (!env.SMTP_USER || !env.SMTP_PASS) return null;
  return { host: "smtp.gmail.com", port: 465, user: env.SMTP_USER, pass: env.SMTP_PASS, fromName: "EventUp" };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const TZ = "Europe/Paris";
export const fmtWhen = (iso: string) =>
  new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: TZ }).format(new Date(iso));

export type Content = {
  subject: string;
  greeting: string;
  lines: string[]; // plain text paragraphs
  details?: [string, string][]; // label / value rows (e.g. date, place, ticket)
  button?: { label: string; url: string };
  footer?: string;
};

function render(c: Content) {
  const text = [
    c.greeting,
    "",
    ...c.lines.flatMap((l) => [l, ""]),
    ...(c.details ?? []).map(([k, v]) => `${k} : ${v}`),
    ...(c.details?.length ? [""] : []),
    ...(c.button ? [`${c.button.label} : ${c.button.url}`, ""] : []),
    c.footer ?? "",
  ].join("\n");
  const html = `<div style="background:#f3effb;padding:24px 12px;font-family:'IBM Plex Sans',Arial,sans-serif">
<div style="max-width:480px;margin:auto;background:#fff;border-radius:16px;overflow:hidden">
<div style="background:#000033;padding:18px 24px;font-size:22px;font-weight:bold;color:#fff">Event<span style="color:#ff5500">Up</span></div>
<div style="padding:24px;color:#000033;font-size:15px;line-height:1.5">
<p style="margin-top:0">${esc(c.greeting)}</p>
${c.lines.map((l) => `<p>${esc(l)}</p>`).join("\n")}
${c.details?.length ? `<table style="width:100%;border-collapse:collapse;margin:16px 0;background:#f3effb;border-radius:12px">${c.details
    .map(([k, v]) => `<tr><td style="padding:8px 12px;color:#4c4c70;font-size:13px">${esc(k)}</td><td style="padding:8px 12px;font-weight:bold">${esc(v)}</td></tr>`)
    .join("")}</table>` : ""}
${c.button ? `<p style="margin:24px 0"><a href="${esc(c.button.url)}" style="display:inline-block;background:#ff5500;background-image:linear-gradient(25deg,#ff0033,#ff5500);color:#fff;padding:12px 22px;border-radius:12px;text-decoration:none;font-weight:bold">${esc(c.button.label)}</a></p>` : ""}
${c.footer ? `<p style="color:#4c4c70;font-size:13px">${esc(c.footer)}</p>` : ""}
</div></div></div>`;
  return { text, html };
}

/**
 * Sends in the background. Without SMTP secrets nothing is sent; when `devLog` is true
 * (local development) the message is printed in the terminal instead.
 */
export function queueMail(env: MailEnv, waitUntil: (p: Promise<unknown>) => void, to: string, content: Content, devLog = false) {
  const cfg = mailConfig(env);
  // Demo accounts use the reserved .test domain, which can never receive mail.
  if (!cfg || to.endsWith(".test")) {
    if (devLog) console.log(`[mail disabled] to ${to}: ${content.subject}${content.button ? ` → ${content.button.url}` : ""}`);
    return;
  }
  const { text, html } = render(content);
  const message = { to, subject: content.subject, text, html };
  // Gmail sometimes drops a connection: try a second time before giving up.
  waitUntil(
    sendMail(cfg, message)
      .catch(() => new Promise((r) => setTimeout(r, 3000)).then(() => sendMail(cfg, message)))
      .catch((err) => console.error(`mail "${content.subject}" failed:`, err instanceof Error ? err.message : err)),
  );
}
