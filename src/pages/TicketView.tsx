import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api, categoryLabel, fmtLong, fmtTime, type Category } from "../lib";
import { Avatar, Button, Empty, EventImage, Icon, Page, Spinner } from "../components/ui";

type TicketInfo = {
  ticket_code: string;
  status: "confirmed" | "waitlist" | "cancelled";
  checked_in_at: string | null;
  holder: { name: string; avatar_url: string | null };
  event: {
    id: number;
    title: string;
    description: string;
    category: Category;
    location: string;
    starts_at: string;
    image_url: string;
    status: string;
  };
  can_check_in: boolean;
};

// Opened by the QR code of a ticket (any phone camera): who holds it and for which event.
export default function TicketView() {
  const { code = "" } = useParams();
  const [t, setT] = useState<TicketInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);

  useEffect(() => {
    api<TicketInfo>(`/tickets/${encodeURIComponent(code)}`).then(setT, (e: Error) => setError(e.message));
  }, [code]);

  if (error) return <Page><Empty title="Billet introuvable" text="Ce QR code ne correspond à aucun billet EventUp." action={<Link to="/" className="font-bold text-accent">Voir les événements</Link>} /></Page>;
  if (!t) return <Page><Spinner /></Page>;

  const ev = t.event;
  const state =
    ev.status === "cancelled" ? { tone: "bg-red-500/15 text-red-300", label: "Événement annulé" }
    : t.status === "cancelled" ? { tone: "bg-red-500/15 text-red-300", label: "Inscription annulée" }
    : t.status === "waitlist" ? { tone: "bg-amber-500/15 text-amber-300", label: "Liste d'attente : pas de place" }
    : t.checked_in_at ? { tone: "bg-amber-500/15 text-amber-300", label: `Déjà entré à ${fmtTime(t.checked_in_at)}` }
    : { tone: "bg-emerald-500/15 text-emerald-300", label: "Billet valide" };
  const valid = ev.status === "published" && t.status === "confirmed";

  const checkIn = async () => {
    setBusy(true);
    setCheckError(null);
    try {
      const r = await api<{ checked_in_at: string }>(`/events/${ev.id}/checkin`, { method: "POST", body: { code: t.ticket_code } });
      setT({ ...t, checked_in_at: r.checked_in_at });
      navigator.vibrate?.(80);
    } catch (e) {
      setCheckError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page>
      <div className="overflow-hidden rounded-3xl">
        <div className="ticket-top bg-card p-6 text-center">
          <Avatar name={t.holder.name} url={t.holder.avatar_url} className="mx-auto size-32 text-5xl ring-4 ring-raised" />
          <p className="mt-4 text-2xl font-black">{t.holder.name}</p>
          <p className="text-sm text-muted">Billet n° {t.ticket_code}</p>
          <span className={`mt-3 inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-bold ${state.tone}`}>
            {valid && !t.checked_in_at && <Icon name="check" className="size-4" />}
            {state.label}
          </span>
        </div>
        <div className="ticket-bottom border-t border-dashed border-line bg-card">
          <EventImage event={ev} className="h-36 w-full" />
          <div className="p-5">
            <p className="text-xs font-bold uppercase tracking-wider text-accent">{categoryLabel(ev.category)}</p>
            <h1 className="mt-1 text-xl font-black leading-tight">{ev.title}</h1>
            <p className="mt-2 flex items-center gap-2 text-sm"><Icon name="calendar" className="size-4 text-muted" />{fmtLong(ev.starts_at)} · {fmtTime(ev.starts_at)}</p>
            <p className="mt-1 flex items-center gap-2 text-sm"><Icon name="pin" className="size-4 text-muted" />{ev.location}</p>
            <p className="mt-4 whitespace-pre-line text-sm leading-relaxed text-muted">{ev.description}</p>
          </div>
        </div>
      </div>

      {t.can_check_in && valid && (
        <div className="mt-4">
          {t.checked_in_at ? (
            <p className="text-center text-sm font-semibold text-muted">Entrée enregistrée à {fmtTime(t.checked_in_at)}</p>
          ) : (
            <Button className="w-full" loading={busy} onClick={checkIn}>Valider l'entrée</Button>
          )}
          {checkError && <p className="mt-2 text-center text-sm text-red-400">{checkError}</p>}
        </div>
      )}
      <Link to={`/events/${ev.id}`} className="mt-4 block text-center text-sm font-bold text-accent">Voir la fiche de l'événement</Link>
    </Page>
  );
}
