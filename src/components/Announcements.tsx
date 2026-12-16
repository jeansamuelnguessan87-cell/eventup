import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useLocation } from "react-router";
import { api } from "../lib";
import { useLive } from "../live";
import { Button, inputClass } from "./ui";

type Announcement = { id: number; body: string; created_at: string; recipients: number; author: string | null };

const ago = (iso: string) => {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  if (min < 24 * 60) return `il y a ${Math.round(min / 60)} h`;
  return new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
};

// Messages of the organizer, shown on the event page (newest first, updated live).
export function Announcements({ eventId }: { eventId: number }) {
  const [list, setList] = useState<Announcement[] | null>(null);
  const [canManage, setCanManage] = useState(false);
  const load = useCallback(
    () =>
      api<{ announcements: Announcement[]; can_manage: boolean }>(`/events/${eventId}/announcements`).then((r) => {
        setList(r.announcements);
        setCanManage(r.can_manage);
      }, () => {}),
    [eventId],
  );
  useLive(load, 15_000);
  // Opened from the notification (#announcements): scroll to the messages once loaded.
  const { hash } = useLocation();
  const loaded = Boolean(list?.length);
  useEffect(() => {
    if (loaded && hash === "#announcements") document.getElementById("announcements")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [loaded, hash]);

  if (!list?.length) return null;
  const remove = async (id: number) => {
    if (!confirm("Retirer ce message de la page de l'événement ?")) return;
    await api(`/events/${eventId}/announcements/${id}`, { method: "DELETE" }).catch(() => {});
    load();
  };
  return (
    <section id="announcements" className="scroll-mt-20">
      <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-muted">Messages de l'organisateur</h2>
      <div className="flex flex-col gap-2">
        {list.map((a, i) => (
          <div key={a.id} className={`rounded-3xl border px-4 py-3 ${i === 0 ? "border-accent/40 bg-accent-soft" : "border-line bg-card"}`}>
            <p className="flex items-center justify-between gap-2 text-xs text-muted">
              <span className="font-bold text-white">📣 {a.author ?? "Organisateur"}</span>
              <span>{ago(a.created_at)}</span>
            </p>
            <p className="mt-1 whitespace-pre-line break-words text-sm">{a.body}</p>
            {canManage && (
              <p className="mt-1 flex items-center justify-between text-xs text-muted">
                <span>Envoyé à {a.recipients} personne{a.recipients > 1 ? "s" : ""}</span>
                <button onClick={() => remove(a.id)} className="font-bold">Retirer</button>
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

// Form for the organizer (attendees page): writes to everyone registered.
export function AnnounceForm({ eventId, confirmed, waitlist }: { eventId: number; confirmed: number; waitlist: number }) {
  const [text, setText] = useState("");
  const [withWaitlist, setWithWaitlist] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const count = confirmed + (withWaitlist ? waitlist : 0);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!confirm(`Envoyer ce message à ${count} personne${count > 1 ? "s" : ""} (notification et e-mail) ?`)) return;
    setBusy(true);
    setNote(null);
    try {
      const r = await api<{ recipients: number }>(`/events/${eventId}/announcements`, { method: "POST", body: { body: text, include_waitlist: withWaitlist } });
      setText("");
      setNote({ ok: true, text: `Envoyé à ${r.recipients} personne${r.recipients > 1 ? "s" : ""}, et affiché sur la page de l'événement.` });
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={send} className="mt-6 rounded-3xl bg-card p-4">
      <h2 className="font-extrabold">📣 Message aux inscrits</h2>
      <p className="mt-0.5 text-xs text-muted">Changement de salle, retard, info pratique : notification sur le téléphone, e-mail, et affiché sur la page de l'événement.</p>
      <textarea className={`${inputClass} mt-3 min-h-20`} required minLength={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ex. : on se retrouve finalement en salle B204 !" />
      {waitlist > 0 && (
        <label className="mt-2 flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={withWaitlist} onChange={(e) => setWithWaitlist(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
          Aussi la liste d'attente ({waitlist})
        </label>
      )}
      <Button type="submit" loading={busy} disabled={count === 0} className="mt-3 w-full">
        {count === 0 ? "Personne d'inscrit pour l'instant" : `Envoyer à ${count} personne${count > 1 ? "s" : ""}`}
      </Button>
      {note && <p className={`mt-2 text-sm ${note.ok ? "text-emerald-400" : "text-red-400"}`}>{note.text}</p>}
    </form>
  );
}
