import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router";
import { Button, ErrorNote, EventImage, Field, Icon, Page, Spinner, inputClass } from "../components/ui";
import { api, CATEGORIES, isoToLocalInput, localInputToIso, type Category, type EventItem } from "../lib";

type FormState = {
  title: string;
  category: Category;
  starts_at: string; // datetime-local value
  location: string;
  capacity: string;
  image_url: string;
  description: string;
};

const EMPTY: FormState = { title: "", category: "party", starts_at: "", location: "", capacity: "50", image_url: "", description: "" };

export default function EventForm() {
  const { id } = useParams();
  const editing = !!id;
  const navigate = useNavigate();
  const [form, setForm] = useState<FormState | null>(editing ? null : EMPTY);
  const [registered, setRegistered] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload = { ...form, starts_at: localInputToIso(form.starts_at), capacity: Number(form.capacity) };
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
          <Field label="Date et heure">
            <input className={inputClass} type="datetime-local" required value={form.starts_at} onChange={(e) => set("starts_at", e.target.value)} />
          </Field>
          <Field label="Nombre de places" hint={editing && registered > 0 ? `${registered} inscrits : minimum ${registered}` : undefined}>
            <input className={inputClass} type="number" required min={Math.max(1, registered)} max={100000} value={form.capacity} onChange={(e) => set("capacity", e.target.value)} />
          </Field>
        </div>

        <Field label="Lieu">
          <input className={inputClass} required minLength={2} maxLength={200} value={form.location} onChange={(e) => set("location", e.target.value)} placeholder="Amphi B, Campus Paris" />
        </Field>

        <Field label="Image (URL)" hint="Lien https vers une image. Laissez vide pour un visuel automatique.">
          <input className={inputClass} type="url" value={form.image_url} onChange={(e) => set("image_url", e.target.value)} placeholder="https://…" />
        </Field>

        <Field label="Description">
          <textarea className={`${inputClass} min-h-32`} maxLength={5000} value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="Programme, infos pratiques, dress code…" />
        </Field>

        <ErrorNote message={error} />
        <Button type="submit" loading={busy} className="w-full">{editing ? "Enregistrer" : "Publier l'événement"}</Button>
      </form>
    </Page>
  );
}
