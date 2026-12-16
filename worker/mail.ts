// Minimal SMTP client (implicit TLS, AUTH PLAIN) over Workers TCP sockets, used to send mail through Gmail.
import { connect } from "cloudflare:sockets";

export type MailConfig = { host: string; port: number; user: string; pass: string; fromName: string };
export type Mail = { to: string; subject: string; text: string; html: string };

const encoder = new TextEncoder();

function base64(s: string) {
  let bin = "";
  for (const b of encoder.encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
}

const wrap76 = (s: string) => s.match(/.{1,76}/g)?.join("\r\n") ?? "";

function buildMessage(cfg: MailConfig, mail: Mail) {
  const boundary = `eu-${crypto.randomUUID()}`;
  const part = (type: string, content: string) =>
    [`--${boundary}`, `Content-Type: ${type}; charset=UTF-8`, "Content-Transfer-Encoding: base64", "", wrap76(base64(content))].join("\r\n");
  return [
    `From: =?UTF-8?B?${base64(cfg.fromName)}?= <${cfg.user}>`,
    `To: <${mail.to}>`,
    `Subject: =?UTF-8?B?${base64(mail.subject)}?=`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@eventup>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    part("text/plain", mail.text),
    part("text/html", mail.html),
    `--${boundary}--`,
  ].join("\r\n");
}

export async function sendMail(cfg: MailConfig, mail: Mail) {
  // The recipient goes into SMTP commands and headers: refuse anything that could inject a line.
  if (!/^[^\s@<>"]+@[^\s@<>"]+$/.test(mail.to)) throw new Error("Invalid recipient");

  const socket = connect({ hostname: cfg.host, port: cfg.port }, { secureTransport: "on", allowHalfOpen: false });
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  async function readReply() {
    const lines: string[] = [];
    for (;;) {
      let end: number;
      while ((end = buffer.indexOf("\r\n")) === -1) {
        const { value, done } = await reader.read();
        if (done) throw new Error("SMTP connection closed");
        buffer += decoder.decode(value, { stream: true });
      }
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      lines.push(line);
      // "250-..." continues a multi-line reply, "250 ..." ends it.
      if (line[3] !== "-") return { code: Number(line.slice(0, 3)), text: lines.join(" | ") };
    }
  }

  async function step(command: string | null, expected: number) {
    if (command !== null) await writer.write(encoder.encode(`${command}\r\n`));
    const reply = await readReply();
    // Only the verb is logged, never the AUTH payload.
    if (reply.code !== expected) throw new Error(`SMTP ${command?.split(" ")[0] ?? "greeting"} failed: ${reply.text}`);
  }

  try {
    await step(null, 220);
    await step("EHLO eventup", 250);
    await step(`AUTH PLAIN ${base64(`\0${cfg.user}\0${cfg.pass}`)}`, 235);
    await step(`MAIL FROM:<${cfg.user}>`, 250);
    await step(`RCPT TO:<${mail.to}>`, 250);
    await step("DATA", 354);
    // Base64 bodies and our headers never start a line with ".", so no dot-stuffing is needed.
    await step(`${buildMessage(cfg, mail)}\r\n.`, 250);
    await writer.write(encoder.encode("QUIT\r\n")).catch(() => {});
  } finally {
    await socket.close().catch(() => {});
  }
}
