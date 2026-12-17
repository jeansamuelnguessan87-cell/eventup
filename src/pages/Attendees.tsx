import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Avatar, Button, Empty, ErrorNote, Icon, Page, PlacesInfo, Spinner } from "../components/ui";
import { api, fmtLong, fmtTime, type EventItem } from "../lib";
import { STATUS_LABEL } from "./Organizer";
import { AttendanceStats } from "../components/AttendanceStats";
import { AnnounceForm } from "../components/Announcements";

type Attendee = {
  id: number;
  status: "confirmed" | "waitlist";
  ticket_code: string;
  avatar_url: string | null;
  created_at: string;
  checked_in_at: string | null;
  name: string;
  email: string;
};

export default function Attendees() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<{ event: EventItem; attendees: Attendee[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ event: EventItem; attendees: Attendee[] }>(`/events/${id}/attendees`)
      .then(setData)
      .catch((e) => setError(e.message));
  }, [id]);

  if (!data) return <Page>{error ? <ErrorNote message={error} /> : <Spinner />}</Page>;
  const { event: ev, attendees } = data;
  const confirmed = attendees.filter((a) => a.status === "confirmed");
  const waitlist = attendees.filter((a) => a.status === "waitlist");

  return (
    <Page>
      <div className="flex items-center gap-3 py-2">
        <button onClick={() => navigate(-1)} className="flex size-10 shrink-0 items-center justify-center rounded-full bg-card" aria-label="Retour">
          <Icon name="back" />
        </button>
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-black tracking-tight">{ev.title}</h1>
          <p className="truncate text-sm text-muted">{fmtLong(ev.starts_at)} · {fmtTime(ev.starts_at)}</p>
        </div>
      </div>

      <div className="mt-4 rounded-3xl bg-card p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${STATUS_LABEL[ev.status].cls}`}>{STATUS_LABEL[ev.status].label}</span>
          <div className="flex gap-2">
            <Link to={`/events/${ev.id}`}><Button variant="ghost" className="px-3 py-1.5 text-xs">Voir la fiche</Button></Link>
            {ev.status === "published" && <Link to={`/organizer/events/${ev.id}/edit`}><Button variant="ghost" className="px-3 py-1.5 text-xs">Modifier</Button></Link>}
          </div>
        </div>
        <PlacesInfo event={ev} />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <Link to={`/organizer/events/${ev.id}/scan`}>
          <Button className="w-full"><Icon name="scan" className="size-4" />Scanner les billets</Button>
        </Link>
        <a href={`/api/events/${ev.id}/attendees.csv`} download>
          <Button variant="ghost" className="w-full"><Icon name="download" className="size-4" />Export CSV</Button>
        </a>
      </div>

      <AttendanceStats eventId={ev.id} />
      {ev.status === "published" && <AnnounceForm eventId={ev.id} confirmed={confirmed.length} waitlist={waitlist.length} />}

      <h2 className="mb-3 mt-6 text-lg font-black">
        Inscrits ({confirmed.length})
        {confirmed.length > 0 && (
          <span className="ml-2 text-sm font-bold text-emerald-400">{confirmed.filter((a) => a.checked_in_at).length} entrés</span>
        )}
      </h2>
      {confirmed.length === 0 ? <Empty title="Personne pour l'instant" text="Partagez le lien de l'événement pour lancer les inscriptions." /> : <List rows={confirmed} />}

      {waitlist.length > 0 && (
        <>
          <h2 className="mb-3 mt-6 text-lg font-black text-amber-400">Liste d'attente ({waitlist.length})</h2>
          <List rows={waitlist} />
        </>
      )}
    </Page>
  );
}

function List({ rows }: { rows: Attendee[] }) {
  return (
    <div className="overflow-hidden rounded-3xl bg-card">
      {rows.map((a) => (
        <div key={a.id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0">
          <Avatar name={a.name} url={a.avatar_url} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-bold">{a.name}</p>
            <p className="truncate text-xs text-muted">{a.email}</p>
          </div>
          {a.checked_in_at ? (
            <span className="flex items-center gap-1 text-xs font-bold text-emerald-400"><Icon name="check" className="size-4" />Entré {fmtTime(a.checked_in_at)}</span>
          ) : (
            <span className="font-mono text-xs text-muted">{a.ticket_code}</span>
          )}
        </div>
      ))}
    </div>
  );
}
