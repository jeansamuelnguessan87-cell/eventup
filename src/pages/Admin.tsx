import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Button, ErrorNote, EventImage, Page, PlacesInfo, Spinner } from "../components/ui";
import { api, fmtTime, fmtWeekday, ROLE_LABEL, type EventItem, type Role } from "../lib";
import { STATUS_LABEL, Stat } from "./Organizer";

type AdminRegistration = {
  id: number;
  status: "confirmed" | "waitlist" | "cancelled";
  ticket_code: string;
  created_at: string;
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
};

type Stats = { users: number; pending_organizers: number; published_events: number; confirmed_registrations: number };
type Tab = "events" | "registrations" | "users";

const REG_STATUS = {
  confirmed: { label: "Confirmée", cls: "text-emerald-400" },
  waitlist: { label: "Attente", cls: "text-amber-400" },
  cancelled: { label: "Annulée", cls: "text-muted" },
};

export default function Admin() {
  const [tab, setTab] = useState<Tab>("events");
  const [events, setEvents] = useState<EventItem[] | null>(null);
  const [regs, setRegs] = useState<AdminRegistration[] | null>(null);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(() => {
    Promise.all([
      api<{ events: EventItem[] }>("/admin/events"),
      api<{ registrations: AdminRegistration[] }>("/admin/registrations"),
      api<{ users: AdminUser[] }>("/admin/users"),
      api<{ stats: Stats }>("/admin/stats"),
    ])
      .then(([e, r, u, s]) => {
        setEvents(e.events);
        setRegs(r.registrations);
        setUsers(u.users);
        setStats(s.stats);
      })
      .catch((e) => setError(e.message));
  }, []);

  const userAction = async (u: AdminUser, action: "promote" | "demote" | "reject") => {
    if (action === "demote" && !confirm(`Retirer le statut organisateur de ${u.name} ? Ses événements restent en ligne.`)) return;
    setBusyId(u.id);
    setError(null);
    try {
      if (action === "reject") await api(`/admin/users/${u.id}/reject-organizer`, { method: "POST" });
      else await api(`/admin/users/${u.id}/role`, { method: "PUT", body: { role: action === "promote" ? "organizer" : "student" } });
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };
  useEffect(load, [load]);

  const remove = async (ev: EventItem) => {
    if (!confirm(`Retirer « ${ev.title} » de la plateforme ?`)) return;
    try {
      await api(`/admin/events/${ev.id}`, { method: "DELETE" });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Page>
      <h1 className="py-2 text-3xl font-black tracking-tight">Administration</h1>
      {stats && (
        <div className="mt-4 grid grid-cols-3 gap-2">
          <Stat value={stats.published_events} label="événements en ligne" />
          <Stat value={stats.confirmed_registrations} label="inscriptions" />
          <Stat value={stats.users} label="utilisateurs" />
        </div>
      )}

      {stats && stats.pending_organizers > 0 && tab !== "users" && (
        <button onClick={() => setTab("users")} className="mt-4 flex w-full items-center justify-between rounded-3xl bg-amber-500/15 px-5 py-4 text-left">
          <span className="font-bold text-amber-400">
            {stats.pending_organizers} demande{stats.pending_organizers > 1 ? "s" : ""} organisateur en attente
          </span>
          <span className="text-sm font-bold text-white">Voir</span>
        </button>
      )}

      <div className="no-scrollbar -mx-4 mt-6 overflow-x-auto px-4">
        <div className="inline-flex rounded-full bg-card p-1">
          {(["events", "registrations", "users"] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`shrink-0 rounded-full px-4 py-2 text-sm font-bold ${tab === t ? "bg-white text-ink" : "text-muted"}`}>
              {t === "events" ? "Événements" : t === "registrations" ? "Inscriptions" : "Utilisateurs"}
              {t === "users" && !!stats?.pending_organizers && (
                <span className="ml-1.5 rounded-full bg-accent px-1.5 text-[11px] text-white">{stats.pending_organizers}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-3">
        <ErrorNote message={error} />
        {!events && !error && <Spinner />}

        {tab === "events" &&
          events?.map((ev) => (
            <div key={ev.id} className="rounded-3xl bg-card p-3">
              <div className="flex gap-3">
                <EventImage event={ev} className="size-16 shrink-0 rounded-2xl" />
                <div className="min-w-0 flex-1">
                  <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${STATUS_LABEL[ev.status].cls}`}>{STATUS_LABEL[ev.status].label}</span>
                  <Link to={`/events/${ev.id}`} className="mt-1 block truncate font-extrabold hover:underline">{ev.title}</Link>
                  <p className="truncate text-xs text-muted">{fmtWeekday(ev.starts_at)} · {fmtTime(ev.starts_at)} · par {ev.organizer_name}</p>
                </div>
                {ev.status !== "removed" && (
                  <Button variant="danger" className="self-start px-3 py-2 text-xs" onClick={() => remove(ev)}>Retirer</Button>
                )}
              </div>
              <div className="mt-3"><PlacesInfo event={ev} /></div>
            </div>
          ))}

        {tab === "registrations" && regs && (
          <div className="overflow-hidden rounded-3xl bg-card">
            {regs.length === 0 && <p className="p-6 text-center text-muted">Aucune inscription</p>}
            {regs.map((r) => (
              <div key={r.id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-bold">{r.user_name}</p>
                  <Link to={`/events/${r.event_id}`} className="block truncate text-xs text-muted hover:underline">{r.event_title}</Link>
                </div>
                <span className={`shrink-0 text-xs font-bold ${REG_STATUS[r.status].cls}`}>{REG_STATUS[r.status].label}</span>
              </div>
            ))}
          </div>
        )}

        {tab === "users" && users && (
          <div className="overflow-hidden rounded-3xl bg-card">
            {users.map((u) => (
              <div key={u.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-bold">
                    {u.name}
                    <span className="ml-2 text-xs font-semibold text-muted">{ROLE_LABEL[u.role]}</span>
                  </p>
                  <p className="truncate text-xs text-muted">
                    {u.email}
                    {!u.email_verified && <span className="text-amber-400"> · e-mail non confirmé</span>}
                    {u.role === "organizer" && ` · ${u.events_count} événement${u.events_count > 1 ? "s" : ""}`}
                  </p>
                  {u.organizer_request === "pending" && <p className="mt-0.5 text-xs font-bold text-amber-400">Demande le statut organisateur</p>}
                  {u.organizer_request === "rejected" && u.role === "student" && <p className="mt-0.5 text-xs text-muted">Demande refusée</p>}
                </div>
                {u.role === "student" && u.organizer_request === "pending" && (
                  <div className="flex gap-2">
                    <Button className="px-3 py-2 text-xs" loading={busyId === u.id} onClick={() => userAction(u, "promote")}>Valider</Button>
                    <Button variant="ghost" className="px-3 py-2 text-xs" disabled={busyId === u.id} onClick={() => userAction(u, "reject")}>Refuser</Button>
                  </div>
                )}
                {u.role === "student" && u.organizer_request !== "pending" && (
                  <Button variant="ghost" className="px-3 py-2 text-xs" loading={busyId === u.id} onClick={() => userAction(u, "promote")}>Passer organisateur</Button>
                )}
                {u.role === "organizer" && (
                  <Button variant="danger" className="px-3 py-2 text-xs" loading={busyId === u.id} onClick={() => userAction(u, "demote")}>Retirer le statut</Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Page>
  );
}
