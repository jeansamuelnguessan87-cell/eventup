import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Button, ErrorNote, EventImage, Icon, inputClass, Page, Spinner } from "../components/ui";
import { api, fmtTime, fmtWeekday, ROLE_LABEL, type EventItem, type Role } from "../lib";
import { useAuth } from "../auth";
import { STATUS_LABEL, Stat } from "./Organizer";

type AdminRegistration = {
  id: number;
  status: "confirmed" | "waitlist" | "cancelled";
  ticket_code: string;
  created_at: string;
  user_id: number;
  user_name: string;
  user_email: string;
  event_id: number;
  event_title: string;
  starts_at: string;
};

type AdminUser = {
  id: number;
  name: string;
  email: string;
  role: Role;
  created_at: string;
  email_verified: number;
  organizer_request: "pending" | "approved" | "rejected" | null;
  events_count: number;
  registrations_count: number;
};

type Stats = {
  users: number;
  organizers: number;
  pending_organizers: number;
  published_events: number;
  confirmed_registrations: number;
  checked_in: number;
  questions: number;
  reported_questions: number;
  average_rating: number | null;
  reviews: number;
  ideas: number;
  ideas_done: number;
};
type Weekly = { weeks: string[]; series: { users: number[]; events: number[]; registrations: number[] } };
type Tab = "users" | "events" | "registrations" | "questions";
type AdminQuestion = {
  id: number;
  event_id: number;
  event_title: string;
  body: string;
  answer: string | null;
  created_at: string;
  name: string;
  email: string;
  reports: number;
};

const REG_STATUS = {
  confirmed: { label: "Confirmée", cls: "text-emerald-400" },
  waitlist: { label: "Attente", cls: "text-amber-400" },
  cancelled: { label: "Annulée", cls: "text-muted" },
};

const USER_FILTERS = { all: "Tous", pending: "Demandes", student: "Étudiants", organizer: "Organisateurs", admin: "Admins" } as const;
const EVENT_FILTERS = { all: "Tous", published: "En ligne", cancelled: "Annulés", removed: "Retirés" } as const;
const REG_FILTERS = { all: "Toutes", confirmed: "Confirmées", waitlist: "Attente", cancelled: "Annulées" } as const;
const QUESTION_FILTERS = { reported: "Signalées", unanswered: "Sans réponse", all: "Toutes" } as const;

const matches = (q: string, ...fields: (string | undefined)[]) => {
  const needle = q.trim().toLowerCase();
  return !needle || fields.some((f) => f?.toLowerCase().includes(needle));
};

function Chips<K extends string>({ options, value, onChange }: { options: Record<K, string>; value: K; onChange: (k: K) => void }) {
  return (
    <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
      {(Object.keys(options) as K[]).map((k) => (
        <button
          key={k}
          onClick={() => onChange(k)}
          className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold ${value === k ? "bg-violet text-white" : "bg-card text-muted"}`}
        >
          {options[k]}
        </button>
      ))}
    </div>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0">{children}</div>;
}

const smallBtn = "px-3 py-2 text-xs";

export default function Admin() {
  const { user: me } = useAuth();
  const [tab, setTab] = useState<Tab>("users");
  const [events, setEvents] = useState<EventItem[] | null>(null);
  const [regs, setRegs] = useState<AdminRegistration[] | null>(null);
  const [questions, setQuestions] = useState<AdminQuestion[] | null>(null);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [weekly, setWeekly] = useState<Weekly | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [userFilter, setUserFilter] = useState<keyof typeof USER_FILTERS>("all");
  const [eventFilter, setEventFilter] = useState<keyof typeof EVENT_FILTERS>("all");
  const [regFilter, setRegFilter] = useState<keyof typeof REG_FILTERS>("all");
  const [questionFilter, setQuestionFilter] = useState<keyof typeof QUESTION_FILTERS>("reported");

  const load = useCallback(() => {
    Promise.all([
      api<{ events: EventItem[] }>("/admin/events"),
      api<{ registrations: AdminRegistration[] }>("/admin/registrations"),
      api<{ users: AdminUser[] }>("/admin/users"),
      api<{ stats: Stats } & Weekly>("/admin/stats"),
      api<{ questions: AdminQuestion[] }>("/admin/questions"),
    ])
      .then(([e, r, u, s, q]) => {
        setQuestions(q.questions);
        setEvents(e.events);
        setRegs(r.registrations);
        setUsers(u.users);
        setStats(s.stats);
        setWeekly({ weeks: s.weeks, series: s.series });
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  // Runs an admin action after an optional confirmation, then reloads everything.
  const act = async (key: string, request: () => Promise<unknown>, question?: string) => {
    if (question && !confirm(question)) return;
    setBusy(key);
    setError(null);
    try {
      await request();
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const setRole = (u: AdminUser, role: Role) => {
    const question =
      role === "admin"
        ? `Donner les droits administrateur à ${u.name} ? Cette personne pourra tout gérer, y compris les autres admins.`
        : u.role === "admin"
          ? `Retirer les droits administrateur de ${u.name} ?`
          : u.role === "organizer" && role === "student"
            ? `Retirer le statut organisateur de ${u.name} ? Ses événements restent en ligne.`
            : undefined;
    act(`role-${u.id}`, () => api(`/admin/users/${u.id}/role`, { method: "PUT", body: { role } }), question);
  };

  const filteredUsers = useMemo(
    () =>
      users?.filter(
        (u) =>
          matches(query, u.name, u.email) &&
          (userFilter === "all" || (userFilter === "pending" ? u.organizer_request === "pending" && u.role === "student" : u.role === userFilter)),
      ),
    [users, query, userFilter],
  );
  const filteredEvents = useMemo(
    () => events?.filter((e) => matches(query, e.title, e.location, e.organizer_name) && (eventFilter === "all" || e.status === eventFilter)),
    [events, query, eventFilter],
  );
  const filteredRegs = useMemo(
    () => regs?.filter((r) => matches(query, r.user_name, r.user_email, r.event_title, r.ticket_code) && (regFilter === "all" || r.status === regFilter)),
    [regs, query, regFilter],
  );

  const filteredQuestions = useMemo(
    () =>
      questions?.filter(
        (q) =>
          matches(query, q.body, q.name, q.email, q.event_title) &&
          (questionFilter === "all" || (questionFilter === "reported" ? q.reports > 0 : !q.answer)),
      ),
    [questions, query, questionFilter],
  );

  const tabs: Record<Tab, string> = { users: "Utilisateurs", events: "Événements", registrations: "Inscriptions", questions: "Questions" };
  const placeholder = {
    users: "Nom ou e-mail",
    events: "Titre, lieu ou organisateur",
    registrations: "Participant, événement ou code billet",
    questions: "Texte, auteur ou événement",
  }[tab];

  return (
    <Page>
      <h1 className="py-2 text-3xl font-black tracking-tight">Console admin</h1>
      {stats && (
        <div className="mt-4 grid grid-cols-3 gap-2">
          <Stat value={stats.users} label="utilisateurs" />
          <Stat value={stats.published_events} label="événements en ligne" />
          <Stat value={stats.confirmed_registrations} label="inscriptions" />
          <Stat value={stats.organizers} label="organisateurs" />
          <Stat value={stats.checked_in} label="entrées scannées" />
          <Stat value={stats.questions} label="questions posées" />
          <Stat value={stats.ideas_done} label={`idée${stats.ideas_done > 1 ? "s" : ""} devenue${stats.ideas_done > 1 ? "s" : ""} événement · sur ${stats.ideas} proposée${stats.ideas > 1 ? "s" : ""}`} />
          <Stat value={stats.reviews} label={stats.average_rating != null ? `avis · ${stats.average_rating.toLocaleString("fr-FR")} ★ en moyenne` : "avis"} />
        </div>
      )}
      {weekly && <WeeklyChart data={weekly} />}

      {stats && stats.pending_organizers > 0 && !(tab === "users" && userFilter === "pending") && (
        <button
          onClick={() => {
            setTab("users");
            setUserFilter("pending");
            setQuery("");
          }}
          className="mt-4 flex w-full items-center justify-between rounded-3xl bg-amber-500/15 px-5 py-4 text-left"
        >
          <span className="font-bold text-amber-400">
            {stats.pending_organizers} demande{stats.pending_organizers > 1 ? "s" : ""} organisateur en attente
          </span>
          <span className="text-sm font-bold text-white">Voir</span>
        </button>
      )}

      <div className="no-scrollbar -mx-4 mt-6 overflow-x-auto px-4">
        <div className="inline-flex rounded-full bg-card p-1">
          {(Object.keys(tabs) as Tab[]).map((t) => (
            <button
              key={t}
              onClick={() => {
                setTab(t);
                setQuery("");
              }}
              className={`shrink-0 rounded-full px-4 py-2 text-sm font-bold ${tab === t ? "bg-white text-ink" : "text-muted"}`}
            >
              {tabs[t]}
              {t === "users" && !!stats?.pending_organizers && (
                <span className="ml-1.5 rounded-full bg-accent px-1.5 text-[11px] text-white">{stats.pending_organizers}</span>
              )}
              {t === "questions" && !!stats?.reported_questions && (
                <span className="ml-1.5 rounded-full bg-hot px-1.5 text-[11px] text-white">{stats.reported_questions}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="relative mt-4">
        <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted">
          <Icon name="search" className="size-4" />
        </span>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={placeholder} className={`${inputClass} pl-10`} aria-label="Rechercher" />
      </div>
      <div className="mt-3">
        {tab === "users" && <Chips options={USER_FILTERS} value={userFilter} onChange={setUserFilter} />}
        {tab === "events" && <Chips options={EVENT_FILTERS} value={eventFilter} onChange={setEventFilter} />}
        {tab === "registrations" && <Chips options={REG_FILTERS} value={regFilter} onChange={setRegFilter} />}
        {tab === "questions" && <Chips options={QUESTION_FILTERS} value={questionFilter} onChange={setQuestionFilter} />}
      </div>

      <div className="mt-4 flex flex-col gap-3">
        <ErrorNote message={error} />
        {!users && !error && <Spinner />}

        {tab === "users" && filteredUsers && (
          <div className="overflow-hidden rounded-3xl bg-card">
            {filteredUsers.length === 0 && <p className="p-6 text-center text-muted">Aucun utilisateur</p>}
            {filteredUsers.map((u) => {
              const self = u.id === me?.id;
              return (
                <Row key={u.id}>
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="truncate font-bold">
                      {u.name}
                      <span className={`ml-2 text-xs font-semibold ${u.role === "admin" ? "text-accent" : "text-muted"}`}>{ROLE_LABEL[u.role]}</span>
                      {self && <span className="ml-1 text-xs text-muted">(vous)</span>}
                    </p>
                    <p className="truncate text-xs text-muted">{u.email}</p>
                    <p className="text-xs text-muted">
                      {u.registrations_count} inscription{u.registrations_count > 1 ? "s" : ""}
                      {u.events_count > 0 && ` · ${u.events_count} événement${u.events_count > 1 ? "s" : ""}`}
                      {!u.email_verified && <span className="text-amber-400"> · e-mail non confirmé</span>}
                    </p>
                    {u.organizer_request === "pending" && u.role === "student" && (
                      <p className="mt-0.5 text-xs font-bold text-amber-400">Demande le statut organisateur</p>
                    )}
                  </div>
                  {!self && (
                    <div className="flex flex-wrap items-center gap-2">
                      {u.role === "student" && u.organizer_request === "pending" && (
                        <>
                          <Button className={smallBtn} loading={busy === `role-${u.id}`} onClick={() => setRole(u, "organizer")}>Valider</Button>
                          <Button
                            variant="ghost"
                            className={smallBtn}
                            disabled={!!busy}
                            onClick={() => act(`reject-${u.id}`, () => api(`/admin/users/${u.id}/reject-organizer`, { method: "POST" }))}
                          >
                            Refuser
                          </Button>
                        </>
                      )}
                      <select
                        value={u.role}
                        disabled={!!busy}
                        onChange={(e) => setRole(u, e.target.value as Role)}
                        aria-label={`Rôle de ${u.name}`}
                        className="rounded-full border border-line bg-raised px-3 py-2 text-xs font-bold text-white"
                      >
                        {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
                          <option key={r} value={r}>{ROLE_LABEL[r]}</option>
                        ))}
                      </select>
                      {!u.email_verified && (
                        <Button
                          variant="ghost"
                          className={smallBtn}
                          loading={busy === `verify-${u.id}`}
                          onClick={() => act(`verify-${u.id}`, () => api(`/admin/users/${u.id}/verify-email`, { method: "POST" }))}
                        >
                          Confirmer l'e-mail
                        </Button>
                      )}
                      <Button
                        variant="danger"
                        className={smallBtn}
                        loading={busy === `delete-${u.id}`}
                        onClick={() =>
                          act(
                            `delete-${u.id}`,
                            () => api(`/admin/users/${u.id}`, { method: "DELETE" }),
                            `Supprimer définitivement le compte de ${u.name} (${u.email}) et ses inscriptions ? C'est irréversible.`,
                          )
                        }
                      >
                        Supprimer
                      </Button>
                    </div>
                  )}
                </Row>
              );
            })}
          </div>
        )}

        {tab === "events" &&
          filteredEvents?.map((ev) => (
            <div key={ev.id} className="rounded-3xl bg-card p-3">
              <div className="flex gap-3">
                <EventImage event={ev} className="size-16 shrink-0 rounded-2xl" />
                <div className="min-w-0 flex-1">
                  <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${STATUS_LABEL[ev.status].cls}`}>{STATUS_LABEL[ev.status].label}</span>
                  <Link to={`/events/${ev.id}`} className="mt-1 block truncate font-extrabold hover:underline">{ev.title}</Link>
                  <p className="truncate text-xs text-muted">
                    {fmtWeekday(ev.starts_at)} · {fmtTime(ev.starts_at)} · par {ev.organizer_name}
                  </p>
                  <p className="text-xs text-muted">{ev.registered_count} / {ev.capacity} inscrits</p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link to={`/organizer/events/${ev.id}`}><Button variant="ghost" className={smallBtn}>Inscrits</Button></Link>
                <Link to={`/organizer/events/${ev.id}/edit`}><Button variant="ghost" className={smallBtn}>Modifier</Button></Link>
                {ev.status === "published" ? (
                  <Button
                    variant="danger"
                    className={smallBtn}
                    loading={busy === `event-${ev.id}`}
                    onClick={() => act(`event-${ev.id}`, () => api(`/admin/events/${ev.id}`, { method: "DELETE" }), `Retirer « ${ev.title} » de la plateforme ?`)}
                  >
                    Retirer
                  </Button>
                ) : (
                  <Button
                    className={smallBtn}
                    loading={busy === `event-${ev.id}`}
                    onClick={() => act(`event-${ev.id}`, () => api(`/admin/events/${ev.id}/restore`, { method: "POST" }), `Remettre « ${ev.title} » en ligne ?`)}
                  >
                    Remettre en ligne
                  </Button>
                )}
              </div>
            </div>
          ))}
        {tab === "events" && filteredEvents?.length === 0 && <p className="rounded-3xl bg-card p-6 text-center text-muted">Aucun événement</p>}

        {tab === "questions" &&
          filteredQuestions?.map((q) => (
            <div key={q.id} className={`rounded-3xl p-4 ${q.reports > 0 ? "border border-hot/40 bg-hot/10" : "bg-card"}`}>
              <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
                {q.reports > 0 && <span className="rounded-full bg-hot px-2 py-0.5 font-bold text-white">{q.reports} signalement{q.reports > 1 ? "s" : ""}</span>}
                <span className="font-bold text-white">{q.name}</span>
                <span className="truncate">{q.email}</span>
              </p>
              <p className="mt-1 whitespace-pre-line break-words text-sm">{q.body}</p>
              {q.answer && <p className="mt-1 border-l-2 border-accent pl-2 text-xs text-muted">Réponse : {q.answer}</p>}
              <Link to={`/events/${q.event_id}#questions`} className="mt-1 block truncate text-xs font-bold text-accent hover:underline">{q.event_title}</Link>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  variant="danger"
                  className={smallBtn}
                  loading={busy === `question-${q.id}`}
                  onClick={() => act(`question-${q.id}`, () => api(`/events/${q.event_id}/questions/${q.id}`, { method: "DELETE" }), "Supprimer cette question pour tout le monde ?")}
                >
                  Supprimer
                </Button>
                {q.reports > 0 && (
                  <Button variant="ghost" className={smallBtn} loading={busy === `keep-${q.id}`} onClick={() => act(`keep-${q.id}`, () => api(`/admin/questions/${q.id}/reports`, { method: "DELETE" }))}>
                    Garder (ignorer les signalements)
                  </Button>
                )}
              </div>
            </div>
          ))}
        {tab === "questions" && filteredQuestions?.length === 0 && (
          <p className="rounded-3xl bg-card p-6 text-center text-muted">{questionFilter === "reported" ? "Aucune question signalée 👌" : "Aucune question"}</p>
        )}

        {tab === "registrations" && filteredRegs && (
          <div className="overflow-hidden rounded-3xl bg-card">
            {filteredRegs.length === 0 && <p className="p-6 text-center text-muted">Aucune inscription</p>}
            {filteredRegs.map((r) => (
              <Row key={r.id}>
                <div className="min-w-0 flex-1 basis-48">
                  <p className="truncate font-bold">{r.user_name}</p>
                  <Link to={`/events/${r.event_id}`} className="block truncate text-xs text-muted hover:underline">{r.event_title}</Link>
                  <p className="truncate text-[11px] text-muted">{r.user_email} · billet {r.ticket_code}</p>
                </div>
                <span className={`shrink-0 text-xs font-bold ${REG_STATUS[r.status].cls}`}>{REG_STATUS[r.status].label}</span>
                {r.status !== "cancelled" && (
                  <Button
                    variant="danger"
                    className={smallBtn}
                    loading={busy === `reg-${r.id}`}
                    onClick={() =>
                      act(`reg-${r.id}`, () => api(`/admin/registrations/${r.id}`, { method: "DELETE" }), `Annuler l'inscription de ${r.user_name} à « ${r.event_title} » ?`)
                    }
                  >
                    Annuler
                  </Button>
                )}
              </Row>
            ))}
          </div>
        )}
      </div>
    </Page>
  );
}

const SERIES = {
  registrations: { label: "Inscriptions", color: "bg-accent" },
  users: { label: "Nouveaux comptes", color: "bg-violet" },
  events: { label: "Événements créés", color: "bg-emerald-400" },
} as const;

// Activity per week (last 8 weeks), one metric at a time.
function WeeklyChart({ data }: { data: Weekly }) {
  const [metric, setMetric] = useState<keyof typeof SERIES>("registrations");
  const values = data.series[metric];
  const max = Math.max(1, ...values);
  const day = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" }).format(new Date(iso));
  return (
    <section className="mt-4 rounded-3xl bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Activité par semaine</h2>
        <div className="flex gap-1">
          {(Object.keys(SERIES) as (keyof typeof SERIES)[]).map((k) => (
            <button key={k} onClick={() => setMetric(k)} className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${metric === k ? "bg-white text-ink" : "bg-raised text-muted"}`}>
              {SERIES[k].label}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-4 flex h-32 items-end gap-1.5">
        {values.map((v, i) => (
          <div key={data.weeks[i]} className="flex min-w-0 flex-1 flex-col items-center gap-1" title={`Semaine du ${day(data.weeks[i])} : ${v}`}>
            <span className="text-[11px] font-bold">{v}</span>
            <div className={`w-full rounded-t-md ${SERIES[metric].color} ${i === values.length - 1 ? "" : "opacity-70"}`} style={{ height: `${Math.max(2, (v / max) * 90)}px` }} />
            <span className="text-[9px] text-muted">{day(data.weeks[i])}</span>
          </div>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-muted">Semaines du lundi au dimanche ; la dernière barre est la semaine en cours.</p>
    </section>
  );
}
