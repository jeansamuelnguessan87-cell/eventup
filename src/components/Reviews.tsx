import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation } from "react-router";
import { api } from "../lib";
import { useLive } from "../live";
import { Avatar, Button, inputClass } from "./ui";

type Review = { rating: number; comment: string; created_at: string; name: string; avatar_url: string | null; verified: boolean; mine: boolean };
type Data = {
  average: number | null;
  count: number;
  started: boolean;
  can_review: boolean;
  organizer: { average: number | null; count: number };
  reviews: Review[];
};

export function Stars({ value, size = "text-base" }: { value: number; size?: string }) {
  return (
    <span className={`${size} tracking-tight`} aria-label={`${value} sur 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={i <= Math.round(value) ? "text-amber-400" : "text-white/20"}>★</span>
      ))}
    </span>
  );
}

const fr = (n: number) => n.toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

// Reviews after the event: participants rate 1 to 5 with a comment; average for the event and the organizer.
export function Reviews({ eventId, organizer }: { eventId: number; organizer: string }) {
  const { hash } = useLocation();
  const [data, setData] = useState<Data | null>(null);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [editing, setEditing] = useState(false);
  const typing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api<Data>(`/events/${eventId}/reviews`).then((d) => {
        setData(d);
        const mine = d.reviews.find((r) => r.mine);
        if (mine && !typing.current) {
          setRating(mine.rating);
          setComment(mine.comment);
        }
      }, () => {}),
    [eventId],
  );
  useLive(load, 10_000);
  useEffect(() => {
    if (data && hash === "#reviews") document.getElementById("reviews")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [data, hash]);

  if (!data || (!data.started && data.organizer.count === 0)) return null;
  const mine = data.reviews.find((r) => r.mine);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!rating) return setError("Choisis une note");
    setBusy(true);
    setError(null);
    try {
      await api(`/events/${eventId}/review`, { method: "PUT", body: { rating, comment } });
      setEditing(false);
      typing.current = false;
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="reviews" className="scroll-mt-20">
      <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-muted">Avis</h2>
      <div className="flex items-center gap-4 rounded-3xl bg-card p-4">
        <div className="text-center">
          <p className="text-3xl font-black">{data.average != null ? fr(data.average) : "–"}</p>
          <Stars value={data.average ?? 0} size="text-sm" />
        </div>
        <div className="min-w-0 text-sm">
          <p className="font-bold">{data.count ? `${data.count} avis sur cet événement` : data.started ? "Pas encore d'avis" : "Avis après l'événement"}</p>
          {data.organizer.count > 0 && data.organizer.average != null && (
            <p className="text-muted">{organizer} : {fr(data.organizer.average)} ★ sur {data.organizer.count} avis</p>
          )}
        </div>
      </div>

      {data.can_review && (!mine || editing) && (
        <form onSubmit={send} className="mt-3 flex flex-col gap-2 rounded-3xl border border-line p-4">
          <p className="text-sm font-bold">{mine ? "Modifier ton avis" : "Tu y étais : donne ton avis"}</p>
          <div className="flex gap-1" role="radiogroup" aria-label="Note">
            {[1, 2, 3, 4, 5].map((i) => (
              <button key={i} type="button" role="radio" aria-checked={rating === i} aria-label={`${i} sur 5`} onClick={() => { typing.current = true; setRating(i); }} className={`text-3xl leading-none ${i <= rating ? "text-amber-400" : "text-white/20"}`}>
                ★
              </button>
            ))}
          </div>
          <textarea className={`${inputClass} min-h-16`} maxLength={600} value={comment} onChange={(e) => { typing.current = true; setComment(e.target.value); }} placeholder="Un commentaire ? (facultatif, public)" />
          {error && <p className="text-sm text-red-400">{error}</p>}
          <Button type="submit" loading={busy} className="self-start px-4 py-2">Publier mon avis</Button>
        </form>
      )}

      <div className="mt-3 flex flex-col gap-2">
        {data.reviews.map((r, i) => (
          <div key={i} className="flex items-start gap-2 rounded-2xl bg-card px-4 py-3">
            <Avatar name={r.name} url={r.avatar_url} className="size-8 text-xs" />
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-x-2 text-xs">
                <span className="font-bold">{r.mine ? "Toi" : r.name}</span>
                <Stars value={r.rating} size="text-xs" />
                {r.verified && <span className="text-emerald-400">✓ présent</span>}
                {r.mine && !editing && data.can_review && <button onClick={() => setEditing(true)} className="font-bold text-accent">Modifier</button>}
              </p>
              {r.comment && <p className="mt-0.5 whitespace-pre-line break-words text-sm">{r.comment}</p>}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
