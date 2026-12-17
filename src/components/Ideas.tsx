import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { useAuth } from "../auth";
import { api, CATEGORIES, categoryLabel, uploadImage, type Category } from "../lib";
import { Button, Field, Icon, inputClass } from "./ui";

export type Idea = {
  id: number; title: string; category: Category; period: string; pitch: string; location: string; images: string[];
  status: "pending" | "open" | "validated" | "done"; event_id: number | null; author: string | null;
  votes: number; voted: boolean; mine: boolean; can_approve: boolean; can_delete: boolean; expires_at: string;
};

export const MAX_IDEA_IMAGES = 4;
const daysLeft = (iso: string) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));
export const mapsUrl = (address: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;

const frame = (idea: Idea) =>
  idea.status === "validated" ? "border-accent/60 bg-accent/10" : idea.status === "pending" ? "border-dashed border-muted/60 bg-card" : "border-line bg-card";

// One idea in a list: opens its page; progress and actions stay on the card.
export function IdeaCard({ idea, threshold, onChange, compact = false }: { idea: Idea; threshold: number; onChange: (i: Idea | null) => void; compact?: boolean }) {
  return (
    <article id={`idea-${idea.id}`} className={`scroll-mt-20 overflow-hidden rounded-3xl border ${frame(idea)} ${compact ? "w-72 shrink-0" : ""}`}>
      <Link to={`/ideas/${idea.id}`} className="block">
        {idea.images[0] && <img src={idea.images[0]} alt="" loading="lazy" className="aspect-[16/7] w-full object-cover" />}
        <div className="px-4 pt-4">
          <div className="flex items-start justify-between gap-3">
            <h3 className="text-lg font-black leading-tight">💡 {idea.title}</h3>
            <span className="shrink-0 rounded-full bg-white/10 px-2.5 py-1 text-xs font-bold">{categoryLabel(idea.category)}</span>
          </div>
          <p className="mt-1 text-sm text-muted">
            Proposée par {idea.mine ? "toi" : idea.author ?? "un étudiant"}
            {idea.period && ` · ${idea.period}`}
          </p>
          {idea.location && (
            <p className="mt-1 flex items-center gap-1 truncate text-sm">
              <Icon name="pin" className="size-4 shrink-0 text-accent" />
              <span className="truncate">{idea.location}</span>
            </p>
          )}
          {idea.pitch && !compact && <p className="mt-2 line-clamp-2 text-sm text-white/80">{idea.pitch}</p>}
          <p className="mt-1 text-xs font-bold text-accent">Voir l'idée →</p>
        </div>
      </Link>
      <div className="px-4 pb-4">
        <IdeaActions idea={idea} threshold={threshold} onChange={onChange} />
      </div>
    </article>
  );
}

// Progress towards the threshold, "J'y vais", approval for organizers and "Je m'en occupe".
export function IdeaActions({ idea, threshold, onChange, full = false }: { idea: Idea; threshold: number; onChange: (i: Idea | null) => void; full?: boolean }) {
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
    <>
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
              <Button variant={idea.voted ? "ghost" : "primary"} loading={busy} onClick={vote} className={`!py-2.5 text-sm ${full ? "flex-1" : ""}`}>
                {idea.voted ? "✓ J'y vais (retirer)" : "🙋 J'y vais"}
              </Button>
            )}
            {idea.status === "open" && idea.mine && <span className="text-sm text-muted">Ton idée · encore {daysLeft(idea.expires_at)} j pour convaincre</span>}
            {idea.status === "validated" && organizer && (
              <Button onClick={() => navigate(`/organizer/new?idea=${idea.id}`)} className={`!py-2.5 text-sm ${full ? "flex-1" : ""}`}>
                Je m'en occupe
              </Button>
            )}
            {idea.status === "validated" && !organizer && <span className="text-sm text-muted">Les organisateurs sont prévenus{idea.voted ? " : tu seras inscrit en priorité" : ""}.</span>}
            {idea.can_delete && full && (
              <button onClick={remove} className="ml-auto text-xs font-bold text-muted hover:text-white">
                Supprimer
              </button>
            )}
          </div>
        </>
      )}
      {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
    </>
  );
}

// "Proposer une idée": a real description, an address and photos; the date is chosen by the organizer.
export function IdeaForm({ onCreated, onCancel }: { onCreated: (i: Idea) => void; onCancel: () => void }) {
  const [form, setForm] = useState({ title: "", category: "party" as Category, period: "", location: "", pitch: "" });
  const [images, setImages] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const pickPhotos = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])].slice(0, MAX_IDEA_IMAGES - images.length);
    e.target.value = "";
    if (!files.length) return;
    setUploading(true);
    setError(null);
    try {
      for (const f of files) {
        const url = await uploadImage(f);
        setImages((list) => [...list, url]);
      }
    } catch (err) {
      setError((err as Error).message);
    }
    setUploading(false);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ idea: Idea }>("/ideas", { method: "POST", body: { ...form, images } });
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
      <Field label="Adresse" hint="Le lieu où ça pourrait se passer : salle, bar, parc, adresse précise…">
        <input className={inputClass} required minLength={3} maxLength={200} value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="Bar Le Micro d’Or, 12 rue de la Roquette, Paris" />
      </Field>
      <Field label="Quand ? (facultatif)">
        <input className={inputClass} maxLength={80} value={form.period} onChange={(e) => setForm({ ...form, period: e.target.value })} placeholder="Un jeudi soir en janvier" />
      </Field>
      <Field label="Description">
        <textarea
          className={`${inputClass} min-h-36`}
          maxLength={3000}
          value={form.pitch}
          onChange={(e) => setForm({ ...form, pitch: e.target.value })}
          placeholder="Explique ton idée : le programme, l'ambiance, le prix, ce qu'il faut prévoir…"
        />
      </Field>
      <Field label={`Photos (facultatif, ${MAX_IDEA_IMAGES} au plus)`}>
        <div className="flex flex-wrap gap-2">
          {images.map((url) => (
            <div key={url} className="relative">
              <img src={url} alt="" className="size-20 rounded-2xl object-cover" />
              <button
                type="button"
                onClick={() => setImages((list) => list.filter((u) => u !== url))}
                className="absolute -right-1.5 -top-1.5 flex size-6 items-center justify-center rounded-full bg-ink text-white ring-1 ring-line"
                aria-label="Retirer la photo"
              >
                <Icon name="close" className="size-3.5" />
              </button>
            </div>
          ))}
          {images.length < MAX_IDEA_IMAGES && (
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={uploading}
              className="flex size-20 flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-line text-xs font-bold text-muted"
            >
              <Icon name="image" />
              {uploading ? "Envoi…" : "Ajouter"}
            </button>
          )}
        </div>
        <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={pickPhotos} />
      </Field>
      {error && <p className="text-sm text-red-300">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" loading={busy} disabled={uploading} className="flex-1">
          Publier l'idée
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Annuler
        </Button>
      </div>
    </form>
  );
}
