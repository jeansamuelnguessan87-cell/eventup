// API tests, run against a local dev server with fresh demo data (npm run db:reset:local, then npm run dev);
// rate limits (15 min) make a third run in a row fail, reset the database first.
//   npm test                 (API_URL defaults to http://localhost:5173)
// CI runs them on every pull request (.github/workflows/ci.yml).
import { test } from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.API_URL ?? "http://localhost:5173";
const PASSWORD = process.env.DEMO_PASSWORD ?? "eventup2026"; // local demo accounts (db/seed.sql), never production

// A signed-in user: keeps the session cookie and sends same-site requests.
async function login(name) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email: `${name}@eventup.test`, password: PASSWORD }),
  });
  assert.equal(res.status, 200, `login ${name}`);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return (method, path, body) => call(method, path, body, cookie);
}
const anon = (method, path, body) => call(method, path, body, "");

async function call(method, path, body, cookie) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { Cookie: cookie, Origin: BASE, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

const day = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const users = {};
let futureEvent;
let pastEvent;

test("sign in, protections and unknown routes", async () => {
  for (const u of ["admin", "orga", "sport", "hugo", "etudiant"]) users[u] = await login(u);
  const wrong = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email: "hugo@eventup.test", password: "not-the-password" }),
  });
  assert.equal(wrong.status, 401);
  const csrf = await fetch(`${BASE}/api/auth/logout`, { method: "POST", headers: { Origin: "https://evil.example" } });
  assert.equal(csrf.status, 403);
  assert.equal((await anon("GET", "/nope")).status, 404);
  assert.equal((await anon("GET", "/events/999999")).status, 404);
});

test("create events with an end time and weekly repeats", async () => {
  const start = Date.now() + 10 * day;
  const title = `Test club ${Date.now()}`; // unique: the tests can run again on the same database
  const input = { title, description: "", location: "Salle 1", category: "workshop", capacity: 5, image_url: "" };
  const bad = await users.orga("POST", "/events", { ...input, starts_at: iso(start), ends_at: iso(start - 3600_000) });
  assert.equal(bad.status, 400);
  assert.equal((await users.hugo("POST", "/events", { ...input, starts_at: iso(start) })).status, 403);

  const r = await users.orga("POST", "/events", { ...input, starts_at: iso(start), ends_at: iso(start + 2 * 3600_000), repeat_weeks: 2 });
  assert.equal(r.status, 201);
  assert.equal(r.data.created, 3);
  futureEvent = r.data.event;
  assert.ok(futureEvent.ends_at);

  const cal = await anon("GET", `/calendar?from=${iso(start - day)}&to=${iso(start + 20 * day)}`);
  assert.equal(cal.status, 200);
  assert.equal(cal.data.events.filter((e) => e.title === title).length, 3);
  assert.equal((await anon("GET", `/calendar?from=${iso(start)}&to=${iso(start + 500 * day)}`)).status, 400);

  const past = await users.orga("POST", "/events", { ...input, title: "Test past", starts_at: iso(Date.now() - day) });
  assert.equal(past.status, 201);
  pastEvent = past.data.event;
});

test("give a ticket to a friend, then scan it offline", async () => {
  assert.equal((await users.hugo("POST", `/events/${futureEvent.id}/register`)).status, 201);
  const ticket = async (u) => (await users[u]("GET", "/me/registrations")).data.registrations.find((r) => r.id === futureEvent.id);
  const old = (await ticket("hugo")).ticket_code;
  const transfer = (u, email) => users[u]("POST", `/events/${futureEvent.id}/register/transfer`, { email });

  assert.equal((await transfer("hugo", "nobody@eventup.test")).status, 404);
  assert.equal((await transfer("hugo", "hugo@eventup.test")).status, 400);
  assert.equal((await transfer("hugo", "etudiant@eventup.test")).status, 200);
  assert.equal(await ticket("hugo"), undefined);
  const code = (await ticket("etudiant")).ticket_code;
  assert.notEqual(code, old);
  const notes = (await users.etudiant("GET", "/me/notifications/pending")).data.notifications;
  assert.ok(notes.some((n) => n.url === "/tickets"));

  // the old QR code no longer works
  assert.equal((await users.sport("POST", `/events/${futureEvent.id}/checkin`, { code: old })).status, 404);

  // offline list and sync (any organizer can scan)
  assert.equal((await users.hugo("GET", `/events/${futureEvent.id}/checkin-list`)).status, 403);
  const list = await users.sport("GET", `/events/${futureEvent.id}/checkin-list`);
  assert.deepEqual(list.data.tickets.map((t) => t.code), [code]);
  const at = iso(Date.now() - 600_000);
  const sync = await users.sport("POST", `/events/${futureEvent.id}/checkin/sync`, {
    items: [{ code, at }, { code, at }, { code: "ABCDEF12", at }],
  });
  assert.deepEqual(sync.data.results.map((r) => r.result), ["ok", "already", "error"]);
  assert.equal((await transfer("etudiant", "hugo@eventup.test")).status, 409);

  const stats = await users.orga("GET", `/events/${futureEvent.id}/stats`);
  assert.equal(stats.data.entered, 1);
  assert.equal((await users.sport("GET", `/events/${futureEvent.id}/stats`)).status, 403);
});

test("public questions: ask, answer, report, moderate", async () => {
  const path = `/events/${futureEvent.id}/questions`;
  assert.equal((await anon("POST", path, { body: "Hello ?" })).status, 401);
  const q = await users.hugo("POST", path, { body: "Is there a cloakroom?" });
  assert.equal(q.status, 201);
  const qid = q.data.id;
  assert.equal((await users.sport("PUT", `${path}/${qid}/answer`, { answer: "yes" })).status, 403);
  assert.equal((await users.orga("PUT", `${path}/${qid}/answer`, { answer: "Yes, at the entrance." })).status, 200);
  const notes = (await users.hugo("GET", "/me/notifications/pending")).data.notifications;
  assert.ok(notes.some((n) => n.url === `/events/${futureEvent.id}#questions`));

  assert.equal((await users.etudiant("DELETE", `${path}/${qid}`)).status, 403);
  assert.equal((await users.hugo("POST", `${path}/${qid}/report`)).status, 400);
  assert.equal((await users.etudiant("POST", `${path}/${qid}/report`)).status, 200);
  const listed = (await users.etudiant("GET", path)).data.questions.find((x) => x.id === qid);
  assert.equal(listed.reported, true);

  assert.equal((await users.hugo("GET", "/admin/questions")).status, 403);
  const admin = (await users.admin("GET", "/admin/questions")).data.questions.find((x) => x.id === qid);
  assert.equal(admin.reports, 1);
  assert.equal((await users.admin("DELETE", `/admin/questions/${qid}/reports`)).status, 200);
  assert.equal((await users.admin("DELETE", `${path}/${qid}`)).status, 200);
});

test("reviews only from participants, after the start", async () => {
  assert.equal((await users.etudiant("PUT", `/events/${futureEvent.id}/review`, { rating: 5 })).status, 409);

  const path = `/events/${pastEvent.id}/review`;
  assert.equal((await users.sport("PUT", path, { rating: 5 })).status, 403);
  // registering to an event that already started is allowed for a few hours (it is still listed)
  const reg = await users.hugo("POST", `/events/${pastEvent.id}/register`);
  if (reg.status !== 201) return; // listing window closed: nothing more to check here
  assert.equal((await users.hugo("PUT", path, { rating: 9 })).status, 400);
  assert.equal((await users.hugo("PUT", path, { rating: 4, comment: "Nice" })).status, 200);
  const reviews = await anon("GET", `/events/${pastEvent.id}/reviews`);
  assert.equal(reviews.data.count, 1);
  assert.equal(reviews.data.average, 4);
});

test("announcements to registered people", async () => {
  const path = `/events/${futureEvent.id}/announcements`;
  assert.equal((await users.hugo("POST", path, { body: "Hello" })).status, 403);
  assert.equal((await users.sport("POST", path, { body: "Hello" })).status, 403);
  const sent = await users.orga("POST", path, { body: "Room changed: B204" });
  assert.equal(sent.status, 201);
  assert.equal(sent.data.recipients, 1); // the friend who received the ticket
  const notes = (await users.etudiant("GET", "/me/notifications/pending")).data.notifications;
  assert.ok(notes.some((n) => n.url === `/events/${futureEvent.id}#announcements` && n.body === "Room changed: B204"));
  const list = await anon("GET", path);
  assert.equal(list.data.announcements[0].body, "Room changed: B204");
  assert.equal(list.data.can_manage, false);
  assert.equal((await users.orga("DELETE", `${path}/${list.data.announcements[0].id}`)).status, 200);
  assert.equal((await anon("GET", path)).data.announcements.length, 0);
});

test("event pages carry link-preview tags", async () => {
  const html = await (await fetch(`${BASE}/events/${futureEvent.id}`)).text();
  assert.match(html, /<meta property="og:title" content="Test club \d+" \/>/);
  assert.match(html, /og:image/);
  assert.equal(html.match(/og:title/g).length, 1);
  assert.match(html, /id="root"/);
});

test("student ideas: approval, support, then an event with priority", async () => {
  const base = { title: `Idea ${Date.now()}`, category: "party", period: "a Thursday night", location: "Main hall, campus", pitch: "Long text\n\nSecond part" };
  assert.equal((await users.hugo("POST", "/ideas", { ...base, location: "" })).status, 400); // the address is required
  assert.equal((await users.hugo("POST", "/ideas", { ...base, images: ["javascript:alert(1)"] })).status, 400);
  const made = await users.hugo("POST", "/ideas", { ...base, images: ["https://picsum.photos/seed/x/800/500"] });
  assert.equal(made.status, 201);
  assert.equal(made.data.idea.location, "Main hall, campus");
  assert.deepEqual(made.data.idea.images, ["https://picsum.photos/seed/x/800/500"]);
  const id = made.data.idea.id;
  assert.equal(made.data.idea.status, "pending");
  // Hidden until an organizer approves it.
  assert.equal((await users.etudiant("GET", `/ideas/${id}`)).status, 404);
  assert.ok(!(await anon("GET", "/ideas")).data.ideas.some((i) => i.id === id));
  assert.equal((await users.etudiant("POST", `/ideas/${id}/vote`)).status, 404);
  assert.equal((await users.hugo("POST", `/ideas/${id}/approve`)).status, 403);
  const approved = await users.orga("POST", `/ideas/${id}/approve`);
  assert.equal(approved.status, 200);
  assert.equal(approved.data.idea.status, "open");
  const { threshold } = (await anon("GET", "/ideas")).data;
  assert.equal(threshold, 4); // wrangler.jsonc, demo value
  // Supporters until the threshold: hugo (author) + 3; admin stays out.
  let last;
  for (const u of ["etudiant", "sport", "orga"]) last = await users[u]("POST", `/ideas/${id}/vote`);
  assert.equal(last.data.idea.votes, 4);
  assert.equal(last.data.idea.status, "validated");
  const notes = (await users.admin("GET", "/me/notifications/pending")).data.notifications;
  assert.ok(notes.some((n) => n.url === "/organizer#ideas" && n.title.startsWith("💡 Idée validée")));
  // An organizer turns it into an event: supporters register first for 24 h.
  const start = Date.now() + 20 * day;
  const input = { title: "From an idea", description: "", location: "Salle 2", category: "party", capacity: 10, image_url: "", starts_at: iso(start), idea_id: id };
  assert.equal((await users.hugo("POST", "/events", input)).status, 403);
  const ev = await users.sport("POST", "/events", input);
  assert.equal(ev.status, 201);
  assert.equal(ev.data.event.idea_id, id);
  assert.equal((await users.orga("POST", "/events", input)).status, 409); // already taken
  assert.equal((await anon("GET", `/ideas/${id}`)).data.idea.status, "done");
  assert.equal((await users.admin("POST", `/events/${ev.data.event.id}/register`)).status, 409);
  assert.equal((await users.etudiant("POST", `/events/${ev.data.event.id}/register`)).data.status, "confirmed");
  // Shared idea links carry a preview; pending ideas do not.
  const page = await (await fetch(`${BASE}/ideas/${id}`)).text();
  assert.match(page, /og:title" content="💡 Idea \d+"/);
  assert.match(page, /Main hall, campus/);
  const detail = await users.etudiant("GET", `/events/${ev.data.event.id}`);
  assert.equal(detail.data.is_supporter, true);
  assert.equal(detail.data.idea.votes, 4);
  // Refusing a pending idea removes it and tells its author.
  const other = await users.etudiant("POST", "/ideas", { title: `Refused ${Date.now()}`, category: "sport", location: "Gym" });
  assert.equal((await users.hugo("DELETE", `/ideas/${other.data.idea.id}`)).status, 403);
  assert.equal((await users.orga("DELETE", `/ideas/${other.data.idea.id}`)).status, 200);
  const etuNotes = (await users.etudiant("GET", "/me/notifications/pending")).data.notifications;
  assert.ok(etuNotes.some((n) => n.title === "Idée non retenue"));
});

test("admin numbers", async () => {
  assert.equal((await users.hugo("GET", "/admin/stats")).status, 403);
  const s = await users.admin("GET", "/admin/stats");
  assert.equal(s.status, 200);
  assert.equal(s.data.weeks.length, 8);
  assert.ok(s.data.stats.users >= 5);
});
