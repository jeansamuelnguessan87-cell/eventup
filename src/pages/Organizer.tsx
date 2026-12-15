import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Button, Empty, ErrorNote, EventImage, Icon, Page, PlacesInfo, Spinner } from "../components/ui";
import { api, fmtTime, fmtWeekday, type EventItem } from "../lib";

export const STATUS_LABEL: Record<EventItem["status"], { label: string; cls: string }> = {
  published: { label: "En ligne", cls: "bg-emerald-500/15 text-emerald-400" },
  cancelled: { label: "Annulé", cls: "bg-amber-500/15 text-amber-400" },
  removed: { label: "Retiré", cls: "bg-red-500/15 text-red-400" },
};

export default function Organizer() {
  const [events, setEvents] = useState<EventItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ events: EventItem[] }>("/organizer/events")
      .then((r) => setEvents(r.events))
      .catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const cancel = async (ev: EventItem) => {
    if (!confirm(`Annuler « ${ev.title} » ? Les inscrits verront l'événement comme annulé.`)) return;
    try {
      await api(`/events/${ev.id}/cancel`, { method: "POST" });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const live = events?.filter((e) => e.status === "published") ?? [];
  const totals = {
    events: live.length,
    registered: live.reduce((s, e) => s + e.registered_count, 0),
    capacity: live.reduce((s, e) => s + e.capacity, 0),
  };

  return (
    <Page>
      <div className="flex items-center justify-between py-2">
        <h1 className="text-3xl font-black tracking-tight">Mes événements</h1>
        <Link to="/organizer/new">
          <Button className="px-4"><Icon name="plus" className="size-4" />Créer</Button>
        </Link>
      </div>

      {events && events.length > 0 && (
        <div className="mt-4 grid grid-cols-3 gap-2">
          <Stat value={totals.events} label="en ligne" />
          <Stat value={totals.registered} label="inscrits" />
          <Stat value={Math.max(0, totals.capacity - totals.registered)} label="places libres" />
        </div>
      )}

      <div className="mt-6 flex flex-col gap-4">
        <ErrorNote message={error} />
        {!events && !error && <Spinner />}
        {events?.length === 0 && (
          <Empty title="Aucun événement" text="Créez votre premier événement, il sera visible immédiatement par les étudiants." action={<Link to="/organizer/new"><Button>Créer un événement</Button></Link>} />
        )}
        {events?.map((ev) => (
          <div key={ev.id} className="rounded-3xl bg-card p-3">
            <Link to={`/organizer/events/${ev.id}`} className="flex gap-4">
              <EventImage event={ev} className="size-20 shrink-0 rounded-2xl" />
              <div className="min-w-0 flex-1 py-1">
                <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${STATUS_LABEL[ev.status].cls}`}>{STATUS_LABEL[ev.status].label}</span>
                <p className="mt-1 truncate text-lg font-extrabold leading-tight">{ev.title}</p>
                <p className="truncate text-sm text-muted">{fmtWeekday(ev.starts_at)} · {fmtTime(ev.starts_at)} · {ev.location}</p>
              </div>
            </Link>
            <div className="mt-3 px-1">
              <PlacesInfo event={ev} />
              {ev.waitlist_count > 0 && <p className="mt-1 text-xs text-amber-400">{ev.waitlist_count} en liste d'attente</p>}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Link to={`/organizer/events/${ev.id}`}><Button variant="ghost" className="px-4 py-2"><Icon name="users" className="size-4" />Inscrits</Button></Link>
              {ev.status === "published" && (
                <>
                  <Link to={`/organizer/events/${ev.id}/edit`}><Button variant="ghost" className="px-4 py-2"><Icon name="edit" className="size-4" />Modifier</Button></Link>
                  <Button variant="danger" className="px-4 py-2" onClick={() => cancel(ev)}>Annuler</Button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </Page>
  );
}

export function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div className="rounded-3xl bg-card p-4">
      <p className="text-2xl font-black">{value}</p>
      <p className="text-xs font-semibold text-muted">{label}</p>
    </div>
  );
}
