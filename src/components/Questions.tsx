import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router";
import { useAuth } from "../auth";
import { api } from "../lib";
import { useLive } from "../live";
import { Avatar, Button, Icon, inputClass } from "./ui";

type Question = {
  id: number;
  body: string;
  answer: string | null;
  answered_at: string | null;
  answered_by: string | null;
  created_at: string;
  name: string;
  avatar_url: string | null;
  mine: boolean;
  can_delete: boolean;
  reported: boolean;
};

const ago = (iso: string) => {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  if (min < 24 * 60) return `il y a ${Math.round(min / 60)} h`;
  return new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" }).format(new Date(iso));
};

// Public questions under an event; the organizer answers (the person who asked gets a notification and an e-mail).
export function Questions({ eventId, organizer, open }: { eventId: number; organizer: string; open: boolean }) {
  const { user } = useAuth();
  const { pathname, hash } = useLocation();
  const [list, setList] = useState<Question[] | null>(null);
  const [canAnswer, setCanAnswer] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answering, setAnswering] = useState<number | null>(null);
  const [answer, setAnswer] = useState("");

  const load = useCallback(
    () =>
      api<{ questions: Question[]; can_answer: boolean }>(`/events/${eventId}/questions`).then((r) => {
        setList(r.questions);
        setCanAnswer(r.can_answer);
      }, () => {}),
    [eventId],
  );

  useLive(load, 5_000); // new questions and answers appear without reloading

  // Opened from a notification (#questions): scroll here once loaded.
  useEffect(() => {
    if (list && hash === "#questions") document.getElementById("questions")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [list, hash]);

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/events/${eventId}/questions`, { method: "POST", body: { body: text } });
      setText("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const reply = async (e: FormEvent, id: number) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/events/${eventId}/questions/${id}/answer`, { method: "PUT", body: { answer } });
      setAnswering(null);
      setAnswer("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const report = async (id: number) => {
    if (!confirm("Signaler cette question à l'administration (insulte, spam, hors sujet) ?")) return;
    await api(`/events/${eventId}/questions/${id}/report`, { method: "POST" }).catch((e: Error) => setError(e.message));
    load();
  };

  const remove = async (id: number) => {
    if (!confirm("Supprimer cette question ?")) return;
    await api(`/events/${eventId}/questions/${id}`, { method: "DELETE" }).catch((e: Error) => setError(e.message));
    load();
  };

  return (
    <section id="questions" className="scroll-mt-20">
      <h2 className="mb-2 flex items-center justify-between text-sm font-bold uppercase tracking-wider text-muted">
        <span className="flex items-center gap-2">
          Questions & réponses
          <span className="flex items-center gap-1 text-[10px] normal-case tracking-normal text-emerald-400"><span className="size-1.5 animate-pulse rounded-full bg-emerald-400" />en direct</span>
        </span>
        {list && list.length > 0 && <span className="normal-case">{list.length} question{list.length > 1 ? "s" : ""}</span>}
      </h2>
      <div className="flex flex-col gap-3">
        {list?.length === 0 && <p className="rounded-3xl bg-card p-4 text-sm text-muted">Pas encore de question. Une info manque ? Demande à {organizer}.</p>}
        {list?.map((q) => (
          <div key={q.id} className="flex flex-col gap-2">
            <div className="flex items-start gap-2">
              <Avatar name={q.name} url={q.avatar_url} className="size-8 text-xs" />
              <div className={`min-w-0 flex-1 rounded-2xl rounded-tl-sm px-4 py-2.5 ${q.mine ? "bg-raised" : "bg-card"}`}>
                <p className="flex items-center justify-between gap-2 text-xs text-muted">
                  <span className="truncate font-bold text-white">{q.mine ? "Toi" : q.name}</span>
                  <span className="shrink-0">{ago(q.created_at)}</span>
                </p>
                <p className="mt-0.5 whitespace-pre-line break-words text-sm">{q.body}</p>
                <div className="mt-1 flex gap-3 text-xs font-bold">
                  {canAnswer && answering !== q.id && (
                    <button onClick={() => { setAnswering(q.id); setAnswer(q.answer ?? ""); }} className="text-accent">
                      {q.answer ? "Modifier la réponse" : "Répondre"}
                    </button>
                  )}
                  {q.can_delete && <button onClick={() => remove(q.id)} className="text-muted">Supprimer</button>}
                  {user && !q.mine && (q.reported
                    ? <span className="font-semibold text-muted">Signalée</span>
                    : <button onClick={() => report(q.id)} className="text-muted">Signaler</button>)}
                </div>
              </div>
            </div>
            {q.answer && answering !== q.id && (
              <div className="ml-10 rounded-2xl rounded-tr-sm border border-accent/30 bg-accent-soft px-4 py-2.5">
                <p className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-1 font-bold text-accent"><Icon name="check" className="size-3.5" />{q.answered_by ?? "Organisateur"} · organisateur</span>
                  {q.answered_at && <span className="text-muted">{ago(q.answered_at)}</span>}
                </p>
                <p className="mt-0.5 whitespace-pre-line break-words text-sm">{q.answer}</p>
              </div>
            )}
            {answering === q.id && (
              <form onSubmit={(e) => reply(e, q.id)} className="ml-10 flex flex-col gap-2">
                <textarea className={`${inputClass} min-h-20`} required maxLength={1000} autoFocus value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Ta réponse (visible par tous)" />
                <div className="flex gap-2">
                  <Button type="submit" loading={busy} className="px-4 py-2">Publier la réponse</Button>
                  <Button type="button" variant="ghost" className="px-4 py-2" onClick={() => setAnswering(null)}>Annuler</Button>
                </div>
              </form>
            )}
          </div>
        ))}
      </div>

      {open && (
        user ? (
          <form onSubmit={ask} className="mt-3 flex items-end gap-2">
            <textarea
              className={`${inputClass} min-h-12 flex-1 resize-none`}
              rows={1}
              required
              minLength={2}
              maxLength={500}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Pose ta question (publique)…"
              aria-label="Ta question"
            />
            <Button type="submit" loading={busy} className="px-4">Envoyer</Button>
          </form>
        ) : (
          <p className="mt-3 text-sm text-muted">
            <Link to={`/login?next=${encodeURIComponent(`${pathname}#questions`)}`} className="font-bold text-accent">Connecte-toi</Link> pour poser une question.
          </p>
        )
      )}
      {error && <p className="mt-2 text-sm text-red-400">{error}</p>}
    </section>
  );
}
