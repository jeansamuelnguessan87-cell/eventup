import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import QRCode from "qrcode";
import { useAuth } from "../auth";
import { NotifyCard } from "../components/NotifyCard";
import { Avatar, Empty, ErrorNote, EventCard, EventImage, Icon, Page, Spinner, Button, inputClass } from "../components/ui";
import { api, fmtLong, fmtTime, type Category, type EventItem } from "../lib";

type TicketRow = {
  registration_id: number;
  registration_status: "confirmed" | "waitlist";
  ticket_code: string;
  checked_in_at: string | null;
  id: number;
  title: string;
  starts_at: string;
  location: string;
  category: Category;
  image_url: string;
  status: "published" | "cancelled";
  organizer_name: string;
};

export default function Tickets() {
  const [rows, setRows] = useState<TicketRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"upcoming" | "past" | "favorites">("upcoming");
  const [favorites, setFavorites] = useState<EventItem[] | null>(null);

  const loadTickets = () =>
    api<{ registrations: TicketRow[] }>("/me/registrations")
      .then((r) => setRows(r.registrations))
      .catch((e) => setError(e.message));

  useEffect(() => {
    loadTickets();
    api<{ events: EventItem[] }>("/me/favorites")
      .then((r) => setFavorites(r.events))
      .catch(() => setFavorites([]));
  }, []);

  const now = Date.now() - 6 * 3600_000;
  const list = (rows ?? []).filter((r) => (tab === "upcoming" ? Date.parse(r.starts_at) >= now : Date.parse(r.starts_at) < now));

  return (
    <Page>
      <h1 className="py-2 text-3xl font-black tracking-tight">Mes billets</h1>
      <div className="mt-2 empty:hidden"><NotifyCard /></div>
      <div className="mt-3 inline-flex rounded-full bg-card p-1">
        {(["upcoming", "past", "favorites"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`rounded-full px-4 py-2 text-sm font-bold ${tab === t ? "bg-white text-ink" : "text-muted"}`}>
            {t === "upcoming" ? "À venir" : t === "past" ? "Passés" : `Favoris${favorites?.length ? ` (${favorites.length})` : ""}`}
          </button>
        ))}
      </div>
      <div className="mt-6 flex flex-col gap-5">
        <ErrorNote message={error} />
        {!rows && !error && <Spinner />}
        {tab === "favorites" ? (
          !favorites ? (
            <Spinner />
          ) : favorites.length === 0 ? (
            <Empty
              title="Aucun favori"
              text="Touchez le cœur sur un événement pour le garder ici."
              action={<Link to="/"><Button>Explorer les événements</Button></Link>}
            />
          ) : (
            favorites.map((ev) => <EventCard key={ev.id} event={ev} />)
          )
        ) : null}
        {tab !== "favorites" && rows && list.length === 0 && (
          <Empty
            title={tab === "upcoming" ? "Aucun billet pour l'instant" : "Aucun événement passé"}
            text="Inscrivez-vous à un événement : votre billet apparaîtra ici."
            action={<Link to="/"><Button>Explorer les événements</Button></Link>}
          />
        )}
        {tab !== "favorites" && list.map((r) => <Ticket key={r.registration_id} row={r} onGiven={loadTickets} />)}
      </div>
    </Page>
  );
}

function Ticket({ row, onGiven }: { row: TicketRow; onGiven: () => void }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const valid = row.registration_status === "confirmed" && row.status === "published";

  useEffect(() => {
    if (open && !qr) {
      QRCode.toDataURL(`${location.origin}/t/${row.ticket_code}`, { width: 480, margin: 1, color: { dark: "#000033", light: "#ffffff" } }).then(setQr);
    }
  }, [open, qr, row]);

  return (
    <div className="overflow-hidden rounded-3xl">
      <Link to={`/events/${row.id}`} className="ticket-top flex gap-4 bg-card p-3">
        <EventImage event={row} className="size-20 shrink-0 rounded-2xl" />
        <div className="min-w-0 flex-1 py-1">
          <p className="truncate text-lg font-extrabold leading-tight">{row.title}</p>
          <p className="truncate text-sm text-muted">{fmtLong(row.starts_at)} · {fmtTime(row.starts_at)}</p>
          <p className="truncate text-sm text-muted">{row.location}</p>
        </div>
      </Link>
      <div className="ticket-bottom border-t border-dashed border-line bg-card">
      <div className="flex items-center justify-between gap-3 p-4">
        {row.status === "cancelled" ? (
          <span className="text-sm font-bold text-red-400">Événement annulé</span>
        ) : row.registration_status === "waitlist" ? (
          <span className="flex items-center gap-1.5 text-sm font-bold text-amber-400"><Icon name="clock" className="size-4" />Liste d'attente</span>
        ) : (
          <span className="flex items-center gap-1.5 text-sm font-bold text-emerald-400"><Icon name="check" className="size-4" />Billet n° {row.ticket_code}</span>
        )}
        {valid && (
          <button onClick={() => setOpen((o) => !o)} className="rounded-full bg-white px-4 py-2 text-sm font-bold text-ink">
            {open ? "Masquer" : "QR code"}
          </button>
        )}
      </div>
      {open && valid && (
        <div className="flex flex-col items-center gap-2 px-4 pb-6">
          {user && (
            <div className="mb-2 flex items-center gap-3">
              <Avatar name={user.name} url={user.avatar_url} className="size-12 text-lg" />
              <div className="min-w-0">
                <p className="truncate font-extrabold">{user.name}</p>
                {!user.avatar_url && <Link to="/profile" className="text-xs font-semibold text-accent">Ajouter ma photo pour l'entrée</Link>}
              </div>
            </div>
          )}
          {qr ? <img src={qr} alt={`QR code du billet ${row.ticket_code}`} className="size-56 rounded-2xl" /> : <Spinner />}
          <p className="text-xs text-muted">À présenter à l'entrée</p>
          {!row.checked_in_at && Date.parse(row.starts_at) > Date.now() && <GiveTicket row={row} onGiven={onGiven} />}
        </div>
      )}
      </div>
    </div>
  );
}

// Give the ticket to a friend (EventUp account needed) instead of cancelling it.
function GiveTicket({ row, onGiven }: { row: TicketRow; onGiven: () => void }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const give = async (e: FormEvent) => {
    e.preventDefault();
    if (!confirm(`Céder ton billet pour « ${row.title} » à ${email} ? Ton QR code ne marchera plus.`)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ to: string }>(`/events/${row.id}/register/transfer`, { method: "POST", body: { email } });
      alert(`Billet cédé à ${r.to} : il ou elle l'a reçu dans l'app et par e-mail.`);
      onGiven();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="mt-3 text-sm font-bold text-accent">
        Tu ne peux plus venir ? Céder mon billet à un ami
      </button>
    );
  }
  return (
    <form onSubmit={give} className="mt-3 flex w-full flex-col gap-2">
      <p className="text-sm font-bold">Céder mon billet</p>
      <input className={inputClass} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="E-mail EventUp de ton ami" autoFocus />
      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" loading={busy} className="px-4 py-2">Céder</Button>
        <Button type="button" variant="ghost" className="px-4 py-2" onClick={() => setOpen(false)}>Annuler</Button>
      </div>
    </form>
  );
}
