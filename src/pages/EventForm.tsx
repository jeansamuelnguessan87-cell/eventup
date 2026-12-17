import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { Button, ErrorNote, EventImage, Field, Icon, Page, Spinner, inputClass } from "../components/ui";
import { api, CATEGORIES, isoToLocalInput, localInputToIso, uploadImage, type Category, type EventItem } from "../lib";

type FormState = {
  title: string;
  category: Category;
  starts_at: string; // datetime-local value
  ends_at: string; // datetime-local value, optional
  repeat_weeks: string;
  location: string;
  capacity: string;
  image_url: string;
  description: string;
};

const EMPTY: FormState = { title: "", category: "party", starts_at: "", ends_at: "", repeat_weeks: "0", location: "", capacity: "50", image_url: "", description: "" };

export default function EventForm() {
  const { id } = useParams();
  const editing = !!id;
  const navigate = useNavigate();
  const [form, setForm] = useState<FormState | null>(editing ? null : EMPTY);
  const [registered, setRegistered] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [showUrl, setShowUrl] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  // "Je m'en occupe" on a validated student idea: the form starts from it.
  const [params] = useSearchParams();
  const ideaId = editing ? null : Number(params.get("idea")) || null;
  const [idea, setIdea] = useState<{ title: string; author: string | null; votes: number } | null>(null);
  useEffect(() => {
    if (!ideaId) return;
    api<{ idea: { title: string; category: Category; period: string; pitch: string; location: string; images: string[]; author: string | null; votes: number; status: string } }>(`/ideas/${ideaId}`)
      .then(({ idea: i }) => {
        if (i.status !== "validated") return setError("Cette idée n'attend plus d'organisateur");
        setIdea(i);
        setForm((f) => f && {
          ...f,
          title: i.title,
          category: i.category,
          location: i.location,
          image_url: i.images[0] ?? f.image_url,
          description: [i.pitch, i.period && `Souhaité : ${i.period}.`, `Une idée proposée par ${i.author ?? "un étudiant"} et soutenue par ${i.votes} étudiants sur EventUp.`]
            .filter(Boolean)
            .join("\n\n"),
        });
      })
      .catch((e) => setError(e.message));
  }, [ideaId]);

  useEffect(() => {
    if (!editing) return;
    api<{ event: EventItem; can_manage: boolean }>(`/events/${id}`)
      .then(({ event: e, can_manage }) => {
        if (!can_manage) return setError("Vous ne pouvez modifier que vos événements");
        setRegistered(e.registered_count);
        setForm({
          title: e.title,
          category: e.category,
          starts_at: isoToLocalInput(e.starts_at),
          ends_at: e.ends_at ? isoToLocalInput(e.ends_at) : "",
          repeat_weeks: "0",
          location: e.location,
          capacity: String(e.capacity),
          image_url: e.image_url,
          description: e.description,
        });
      })
      .catch((e) => setError(e.message));
  }, [editing, id]);

  if (!form) return <Page>{error ? <ErrorNote message={error} /> : <Spinner />}</Page>;

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm({ ...form, [key]: value });

  const pickPhoto = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allows picking the same file again
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const url = await uploadImage(file);
      setForm((f) => f && { ...f, image_url: url });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload = {
        ...form,
        starts_at: localInputToIso(form.starts_at),
        ends_at: form.ends_at ? localInputToIso(form.ends_at) : null,
        capacity: Number(form.capacity),
        repeat_weeks: editing ? 0 : Number(form.repeat_weeks),
        ...(idea && ideaId ? { idea_id: ideaId } : {}),
      };
      const r = await api<{ event: EventItem }>(editing ? `/events/${id}` : "/events", { method: editing ? "PUT" : "POST", body: payload });
      navigate(`/events/${r.event.id}`, { replace: true });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Page>
      <div className="flex items-center gap-3 py-2">
        <button onClick={() => navigate(-1)} className="flex size-10 items-center justify-center rounded-full bg-card" aria-label="Retour">
          <Icon name="back" />
        </button>
        <h1 className="text-2xl font-black tracking-tight">{editing ? "Modifier l'événement" : "Nouvel événement"}</h1>
      </div>

      {idea && (
        <p className="mt-3 rounded-2xl border border-accent/50 bg-accent/10 px-4 py-3 text-sm">
          💡 Idée de <b>{idea.author ?? "un étudiant"}</b> : ajoute la date, le lieu et le nombre de places. À la publication, les <b>{idea.votes} étudiants</b> qui
          l'ont soutenue sont prévenus et ont 24 h pour s'inscrire avant tout le monde.
        </p>
      )}

      <form onSubmit={submit} className="mt-4 flex flex-col gap-5">
        <EventImage event={{ image_url: form.image_url, category: form.category, title: form.title }} className="aspect-[16/9] w-full rounded-3xl" key={form.image_url} />

        <Field label="Titre">
          <input className={inputClass} required minLength={3} maxLength={120} value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="Soirée de rentrée du BDE" />
        </Field>

        <Field label="Catégorie">
          <div className="flex flex-wrap gap-2">
            {CATEGORIES.map((c) => (
              <button
                type="button"
                key={c.value}
                onClick={() => set("category", c.value)}
                className={`rounded-full border px-4 py-2 text-sm font-bold ${form.category === c.value ? "border-violet bg-violet text-white" : "border-line text-white"}`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </Field>

        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Début">
            <input className={inputClass} type="datetime-local" required value={form.starts_at} onChange={(e) => set("starts_at", e.target.value)} />
          </Field>
          <Field label="Fin" hint="Facultatif : sinon 2 heures dans l'agenda">
            <input className={inputClass} type="datetime-local" min={form.starts_at || undefined} value={form.ends_at} onChange={(e) => set("ends_at", e.target.value)} />
          </Field>
          <Field label="Nombre de places" hint={editing && registered > 0 ? `${registered} inscrits : minimum ${registered}` : undefined}>
            <input className={inputClass} type="number" required min={Math.max(1, registered)} max={100000} value={form.capacity} onChange={(e) => set("capacity", e.target.value)} />
          </Field>
          {!editing && (
            <Field label="Répéter" hint="Crée aussi l'événement les semaines suivantes (clubs, entraînements)">
              <select className={inputClass} value={form.repeat_weeks} onChange={(e) => set("repeat_weeks", e.target.value)}>
                <option value="0">Une seule fois</option>
                {[1, 2, 3, 4, 5, 7, 11].map((n) => (
                  <option key={n} value={n}>Chaque semaine, {n + 1} séances</option>
                ))}
              </select>
            </Field>
          )}
        </div>

        <Field label="Lieu">
          <input className={inputClass} required minLength={2} maxLength={200} value={form.location} onChange={(e) => set("location", e.target.value)} placeholder="Amphi B, Campus Paris" />
        </Field>

        {/* Not a <label>: a click anywhere in it would open the file picker. */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-bold uppercase tracking-wider text-muted">Photo</span>
          <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,image/*" className="hidden" onChange={pickPhoto} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" loading={uploading} onClick={() => fileInput.current?.click()}>
              <Icon name="image" className="size-4" />
              {form.image_url ? "Changer la photo" : "Choisir une photo"}
            </Button>
            {form.image_url && (
              <Button type="button" variant="danger" disabled={uploading} onClick={() => set("image_url", "")}>
                Retirer
              </Button>
            )}
          </div>
          <button type="button" onClick={() => setShowUrl((v) => !v)} className="mt-2 self-start text-xs font-semibold text-muted underline">
            {showUrl ? "Masquer le lien" : "Ou coller le lien d'une image"}
          </button>
          {showUrl && (
            <input
              className={`${inputClass} mt-2`}
              type="url"
              value={form.image_url.startsWith("/api/") ? "" : form.image_url}
              onChange={(e) => set("image_url", e.target.value)}
              placeholder="https://…"
            />
          )}
          <span className="text-xs text-muted">Depuis votre téléphone ou votre ordinateur (JPEG, PNG, WebP). Sans photo, un visuel automatique s'affiche.</span>
        </div>

        <Field label="Description">
          <textarea className={`${inputClass} min-h-32`} maxLength={5000} value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="Programme, infos pratiques, dress code…" />
        </Field>

        <ErrorNote message={error} />
        <Button type="submit" loading={busy} disabled={uploading} className="w-full">{editing ? "Enregistrer" : "Publier l'événement"}</Button>
      </form>
    </Page>
  );
}
