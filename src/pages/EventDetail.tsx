import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useAuth } from "../auth";
import { Questions } from "../components/Questions";
import { Reviews } from "../components/Reviews";
import { Announcements } from "../components/Announcements";
import { Button, CategoryPill, ErrorNote, EventImage, Icon, PlacesInfo, Spinner, Empty, Page } from "../components/ui";
import { api, fmtLong, fmtTime, placesLeft, type EventItem, type Registration } from "../lib";

type Detail = {
  event: EventItem; my_registration: Registration | null; can_manage: boolean; is_favorite: boolean;
  idea: { id: number; author: string | null; votes: number } | null; is_supporter: boolean;
};

export default function EventDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Detail>(`/events/${id}`)
      .then(setData)
      .catch((e) => (e.status === 404 ? setNotFound(true) : setError(e.message)));
  }, [id]);
  useEffect(load, [load]);
  // Tab title: the event's name here, back to "EventUp" when leaving the page.
  const pageTitle = data?.event.title;
  useEffect(() => {
    if (pageTitle) document.title = `${pageTitle} · EventUp`;
    return () => {
      document.title = "EventUp";
    };
  }, [pageTitle]);

  const toggleFavorite = async () => {
    if (!data) return;
    if (!user) return navigate(`/login?next=${encodeURIComponent(`/events/${id}`)}`);
    const next = !data.is_favorite;
    setData({ ...data, is_favorite: next }); // optimistic
    try {
      await api(`/events/${id}/favorite`, { method: next ? "POST" : "DELETE" });
      flash(next ? "Ajouté aux favoris" : "Retiré des favoris");
    } catch (e) {
      setData({ ...data, is_favorite: !next });
      setError((e as Error).message);
    }
  };

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2500);
  };

  const register = async () => {
    if (!user) return navigate(`/login?next=/events/${id}`);
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ status: string }>(`/events/${id}/register`, { method: "POST" });
      flash(r.status === "waitlist" ? "Vous êtes sur liste d'attente" : "Inscription confirmée !");
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const unregister = async () => {
    if (!confirm("Annuler votre inscription ?")) return;
    setBusy(true);
    try {
      await api(`/events/${id}/register`, { method: "DELETE" });
      flash("Inscription annulée");
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const share = async () => {
    const url = window.location.href;
    if (navigator.share) {
      await navigator.share({ title: data?.event.title, url }).catch(() => {});
    } else {
      await navigator.clipboard.writeText(url);
      flash("Lien copié");
    }
  };

  if (notFound)
    return (
      <Page>
        <Empty title="Événement introuvable" text="Il a peut-être été retiré." action={<Link to="/" className="font-bold text-accent">Retour aux événements</Link>} />
      </Page>
    );
  if (!data) return error ? <Page><ErrorNote message={error} /></Page> : <Spinner />;

  const { event: ev, my_registration: reg, can_manage } = data;
  const full = placesLeft(ev) === 0;
  const closed = ev.status !== "published";

  return (
    <div className="mx-auto max-w-3xl pb-48">
      <div className="relative">
        <EventImage event={ev} className="aspect-[4/3] w-full sm:aspect-[16/8] sm:rounded-b-[32px]" />
        <div className="absolute inset-0 bg-gradient-to-t from-ink via-ink/30 to-black/40 sm:rounded-b-[32px]" />
        <div className="absolute inset-x-0 top-0 flex justify-between p-4">
          <button onClick={() => (history.length > 1 ? navigate(-1) : navigate("/"))} className="flex size-10 items-center justify-center rounded-full bg-black/50 backdrop-blur" aria-label="Retour">
            <Icon name="back" />
          </button>
          <div className="flex gap-2">
            {(user?.role === "organizer" || user?.role === "admin") && ev.status === "published" && (
              <Link
                to={`/organizer/events/${ev.id}/scan`}
                className="flex h-10 items-center gap-1.5 rounded-full bg-brand px-3 text-sm font-bold"
                aria-label="Scanner les billets"
              >
                <Icon name="scan" className="size-5" />
                Scanner
              </Link>
            )}
            <button
              onClick={toggleFavorite}
              className={`flex size-10 items-center justify-center rounded-full bg-black/50 backdrop-blur ${data.is_favorite ? "text-accent" : ""}`}
              aria-label={data.is_favorite ? "Retirer des favoris" : "Ajouter aux favoris"}
              aria-pressed={data.is_favorite}
            >
              <svg viewBox="0 0 24 24" className="size-5" fill={data.is_favorite ? "currentColor" : "none"} stroke="currentColor" strokeWidth={2} strokeLinejoin="round" aria-hidden>
                <path d="M12 20.5s-7.5-4.6-9.4-9.3C1.3 7.8 3.4 4.5 6.8 4.5c2 0 3.4 1.1 4.2 2.4h2c.8-1.3 2.2-2.4 4.2-2.4 3.4 0 5.5 3.3 4.2 6.7-1.9 4.7-9.4 9.3-9.4 9.3Z" />
              </svg>
            </button>
            <button onClick={share} className="flex size-10 items-center justify-center rounded-full bg-black/50 backdrop-blur" aria-label="Partager">
              <Icon name="share" />
            </button>
          </div>
        </div>
        <div className="absolute inset-x-0 bottom-0 px-4 pb-2">
          <CategoryPill category={ev.category} />
          <h1 className="mt-3 text-[32px] font-black leading-[1.05] tracking-tight">{ev.title}</h1>
        </div>
      </div>

      <div className="flex flex-col gap-6 px-4 pt-4">
        {data.idea && (
          <Link to={`/ideas#idea-${data.idea.id}`} className="rounded-2xl border border-accent/40 bg-accent/10 px-4 py-3 text-sm">
            💡 <b>Idée de {data.idea.author ?? "un étudiant"}</b>, soutenue par {data.idea.votes} étudiants avant d'exister.
            {ev.priority_until && Date.parse(ev.priority_until) > Date.now() && !reg && (
              <span className="mt-1 block font-semibold">
                {data.is_supporter
                  ? "Tu l'as soutenue : inscris-toi en priorité !"
                  : `Inscriptions ouvertes à tous ${new Intl.DateTimeFormat("fr-FR", { weekday: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(ev.priority_until))}.`}
              </span>
            )}
          </Link>
        )}
        {closed && (
          <p className="rounded-2xl bg-red-500/10 px-4 py-3 text-sm font-bold text-red-400">
            {ev.status === "cancelled" ? "Cet événement a été annulé par l'organisateur." : "Cet événement a été retiré."}
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <InfoRow icon="calendar" title={fmtLong(ev.starts_at)} sub={ev.ends_at ? `De ${fmtTime(ev.starts_at)} à ${fmtTime(ev.ends_at)}` : `À partir de ${fmtTime(ev.starts_at)}`} />
          <InfoRow icon="pin" title={ev.location} sub={`Organisé par ${ev.organizer_name}`} />
        </div>

        <div className="rounded-3xl bg-card p-4">
          <PlacesInfo event={ev} />
          {ev.waitlist_count > 0 && <p className="mt-2 text-xs text-muted">{ev.waitlist_count} personne(s) en liste d'attente</p>}
        </div>

        {ev.description && (
          <section>
            <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-muted">À propos</h2>
            <p className="whitespace-pre-line leading-relaxed text-white/90">{ev.description}</p>
          </section>
        )}

        <Announcements eventId={ev.id} />

        <Reviews eventId={ev.id} organizer={ev.organizer_name} />

        <Questions eventId={ev.id} organizer={ev.organizer_name} open={ev.status === "published"} />

        {can_manage && (
          <div className="flex flex-wrap gap-2">
            <Link to={`/organizer/events/${ev.id}/edit`}><Button variant="ghost"><Icon name="edit" className="size-4" />Modifier</Button></Link>
            <Link to={`/organizer/events/${ev.id}`}><Button variant="ghost"><Icon name="users" className="size-4" />Voir les inscrits</Button></Link>
          </div>
        )}
        <ErrorNote message={error} />
      </div>

      {/* Sticky call to action above the tab bar */}
      <div className="fixed inset-x-0 bottom-[calc(72px+env(safe-area-inset-bottom))] z-20 px-4">
        <div className="mx-auto flex max-w-3xl items-center gap-3 rounded-3xl border border-line bg-card/95 p-3 shadow-2xl backdrop-blur-xl">
          {reg ? (
            <>
              <div className="flex-1 pl-2">
                <p className={`flex items-center gap-1.5 font-black ${reg.status === "confirmed" ? "text-emerald-400" : "text-amber-400"}`}>
                  <Icon name={reg.status === "confirmed" ? "check" : "clock"} className="size-4" />
                  {reg.status === "confirmed" ? "Vous êtes inscrit" : "Liste d'attente"}
                </p>
                <button onClick={unregister} disabled={busy} className="text-xs font-semibold text-muted underline">
                  Annuler mon inscription
                </button>
              </div>
              {reg.status === "confirmed" && (
                <Link to="/tickets"><Button>Mon billet</Button></Link>
              )}
            </>
          ) : (
            <>
              <div className="flex-1 pl-2">
                <p className="font-black">Gratuit</p>
                <p className="text-xs text-muted">{closed ? "Inscriptions fermées" : full ? "Complet" : `${placesLeft(ev)} places restantes`}</p>
              </div>
              <Button onClick={register} loading={busy} disabled={closed} className="min-w-40">
                {!user ? "Se connecter" : full ? "Liste d'attente" : "S'inscrire"}
              </Button>
            </>
          )}
        </div>
      </div>

      {toast && (
        <div className="fixed inset-x-0 top-[calc(env(safe-area-inset-top)+1rem)] z-40 flex justify-center px-4">
          <p className="rounded-full bg-white px-5 py-2.5 text-sm font-bold text-ink shadow-2xl">{toast}</p>
        </div>
      )}
    </div>
  );
}

function InfoRow({ icon, title, sub }: { icon: "calendar" | "pin"; title: string; sub: string }) {
  return (
    <div className="flex items-center gap-3 rounded-3xl bg-card p-4">
      <div className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent">
        <Icon name={icon} />
      </div>
      <div className="min-w-0">
        <p className="truncate font-bold">{title}</p>
        <p className="truncate text-sm text-muted">{sub}</p>
      </div>
    </div>
  );
}
