import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { useAuth } from "../auth";
import { api, CATEGORIES, categoryLabel, type Category } from "../lib";
import { Button, Field, inputClass } from "./ui";

export type Idea = {
  id: number; title: string; category: Category; period: string; pitch: string;
  status: "pending" | "open" | "validated" | "done"; event_id: number | null; author: string | null;
  votes: number; voted: boolean; mine: boolean; can_approve: boolean; can_delete: boolean; expires_at: string;
};

const daysLeft = (iso: string) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));

// One idea: progress towards the threshold, "J'y vais", and for organizers "Je m'en occupe".
export function IdeaCard({ idea, threshold, onChange, compact = false }: { idea: Idea; threshold: number; onChange: (i: Idea | null) => void; compact?: boolean }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const organizer = user?.role === "organizer" || user?.role === "admin";
  const pct = Math.min(100, Math.round((idea.votes / threshold) * 100));
  const missing = Math.max(0, threshold - idea.votes);

  const vote = async () => {
    if (!user) return navigate("/login");
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ idea: Idea }>(`/ideas/${idea.id}/vote`, { method: idea.voted ? "DELETE" : "POST" });
      onChange(r.idea);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const approve = async () => {
    setBusy(true);
    await api<{ idea: Idea }>(`/ideas/${idea.id}/approve`, { method: "POST" }).then((r) => onChange(r.idea), (e: Error) => setError(e.message));
    setBusy(false);
  };
  const remove = async () => {
    if (!confirm(idea.can_approve && !idea.mine ? "Refuser cette idée ? L'étudiant sera prévenu." : "Supprimer cette idée ?")) return;
    await api(`/ideas/${idea.id}`, { method: "DELETE" }).then(() => onChange(null), (e: Error) => setError(e.message));
  };

  return (
    <article id={`idea-${idea.id}`} className={`scroll-mt-20 rounded-3xl border p-4 ${idea.status === "validated" ? "border-accent/60 bg-accent/10" : idea.status === "pending" ? "border-dashed border-muted/60 bg-card" : "border-line bg-card"} ${compact ? "w-72 shrink-0" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-lg font-black leading-tight">💡 {idea.title}</h3>
        <span className="shrink-0 rounded-full bg-white/10 px-2.5 py-1 text-xs font-bold">{categoryLabel(idea.category)}</span>
      </div>
      <p className="mt-1 text-sm text-muted">
        Proposée par {idea.mine ? "toi" : idea.author ?? "un étudiant"}
        {idea.period && ` · ${idea.period}`}
      </p>
      {idea.pitch && !compact && <p className="mt-2 text-sm">{idea.pitch}</p>}

      {idea.status === "pending" ? (
        <div className="mt-3">
          <p className="rounded-2xl bg-white/5 px-4 py-3 text-sm">
            ⏳ {idea.can_approve ? "À valider : elle ne sera visible par les étudiants qu'après ton accord." : "En attente de validation par un organisateur. Toi seul la vois pour l'instant."}
          </p>
          {idea.can_approve && (
            <div className="mt-3 flex gap-2">
              <Button loading={busy} onClick={approve} className="flex-1 !py-2.5 text-sm">
                ✓ Valider
              </Button>
              <Button variant="ghost" onClick={remove} className="!py-2.5 text-sm">
                Refuser
              </Button>
            </div>
          )}
          {!idea.can_approve && idea.can_delete && (
            <button onClick={remove} className="mt-2 text-xs font-bold text-muted hover:text-white">
              Supprimer
            </button>
          )}
        </div>
      ) : idea.status === "done" ? (
        <Link to={`/events/${idea.event_id}`} className="mt-3 flex items-center justify-between rounded-2xl bg-white/5 px-4 py-3 text-sm font-bold">
          🎉 C'est devenu un vrai événement <span className="text-accent">Voir →</span>
        </Link>
      ) : (
        <>
          <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={idea.votes} aria-valuemax={threshold}>
            <div className="h-full rounded-full bg-gradient-to-r from-violet to-accent transition-all duration-500" style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-1.5 flex justify-between text-sm">
            <span className="font-bold">
              {idea.votes} / {threshold} intéressé{idea.votes > 1 ? "s" : ""}
            </span>
            <span className="text-muted">
              {idea.status === "validated" ? "🎉 Validée par les étudiants" : missing === 1 ? "il en manque 1 !" : `il en manque ${missing}`}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {idea.status === "open" && !idea.mine && (
              <Button variant={idea.voted ? "ghost" : "primary"} loading={busy} onClick={vote} className="!py-2.5 text-sm">
                {idea.voted ? "✓ J'y vais (retirer)" : "🙋 J'y vais"}
              </Button>
            )}
            {idea.status === "open" && idea.mine && <span className="text-sm text-muted">Ton idée · encore {daysLeft(idea.expires_at)} j pour convaincre</span>}
            {idea.status === "validated" && organizer && (
              <Button onClick={() => navigate(`/organizer/new?idea=${idea.id}`)} className="!py-2.5 text-sm">
                Je m'en occupe
              </Button>
            )}
            {idea.status === "validated" && !organizer && <span className="text-sm text-muted">Les organisateurs sont prévenus{idea.voted ? " : tu seras inscrit en priorité" : ""}.</span>}
            {idea.can_delete && !compact && (
              <button onClick={remove} className="ml-auto text-xs font-bold text-muted hover:text-white">
                Supprimer
              </button>
            )}
          </div>
        </>
      )}
      {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
    </article>
  );
}

// "Proposer une idée": no date nor place, the organizer will choose them.
export function IdeaForm({ onCreated, onCancel }: { onCreated: (i: Idea) => void; onCancel: () => void }) {
  const [form, setForm] = useState({ title: "", category: "party" as Category, period: "", pitch: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ idea: Idea }>("/ideas", { method: "POST", body: form });
      onCreated(r.idea);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-3xl border border-line bg-card p-4">
      <h2 className="text-lg font-black">Proposer une idée</h2>
      <Field label="Ton idée">
        <input className={inputClass} required minLength={3} maxLength={80} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Soirée karaoké" autoFocus />
      </Field>
      <Field label="Catégorie">
        <div className="flex flex-wrap gap-2">
          {CATEGORIES.map((c) => (
            <button
              type="button"
              key={c.value}
              onClick={() => setForm({ ...form, category: c.value })}
              className={`rounded-full border px-3.5 py-1.5 text-sm font-bold ${form.category === c.value ? "border-violet bg-violet" : "border-line"}`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Quand ? (facultatif)">
        <input className={inputClass} maxLength={80} value={form.period} onChange={(e) => setForm({ ...form, period: e.target.value })} placeholder="Un jeudi soir en janvier" />
      </Field>
      <Field label="Un mot pour donner envie (facultatif)">
        <textarea className={`${inputClass} min-h-20`} maxLength={300} value={form.pitch} onChange={(e) => setForm({ ...form, pitch: e.target.value })} placeholder="Micro, playlist des années 2000, on chante tous faux ensemble." />
      </Field>
      {error && <p className="text-sm text-red-300">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" loading={busy} className="flex-1">
          Publier l'idée
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Annuler
        </Button>
      </div>
    </form>
  );
}
