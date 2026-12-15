import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Button, ErrorNote, EventImage, Page, PlacesInfo, Spinner } from "../components/ui";
import { api, fmtTime, fmtWeekday, type EventItem } from "../lib";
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

const REG_STATUS = {
  confirmed: { label: "Confirmée", cls: "text-emerald-400" },
  waitlist: { label: "Attente", cls: "text-amber-400" },
  cancelled: { label: "Annulée", cls: "text-muted" },
};

export default function Admin() {
  const [tab, setTab] = useState<"events" | "registrations">("events");
  const [events, setEvents] = useState<EventItem[] | null>(null);
  const [regs, setRegs] = useState<AdminRegistration[] | null>(null);
  const [stats, setStats] = useState<{ users: number; published_events: number; confirmed_registrations: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([
      api<{ events: EventItem[] }>("/admin/events"),
      api<{ registrations: AdminRegistration[] }>("/admin/registrations"),
      api<{ stats: NonNullable<typeof stats> }>("/admin/stats"),
    ])
      .then(([e, r, s]) => {
        setEvents(e.events);
        setRegs(r.registrations);
        setStats(s.stats);
      })
      .catch((e) => setError(e.message));
  }, []);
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

      <div className="mt-6 inline-flex rounded-full bg-card p-1">
        {(["events", "registrations"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`rounded-full px-4 py-2 text-sm font-bold ${tab === t ? "bg-white text-ink" : "text-muted"}`}>
            {t === "events" ? `Événements${events ? ` (${events.length})` : ""}` : `Inscriptions${regs ? ` (${regs.length})` : ""}`}
          </button>
        ))}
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
      </div>
    </Page>
  );
}
