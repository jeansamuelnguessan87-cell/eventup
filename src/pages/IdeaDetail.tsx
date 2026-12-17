import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { IdeaActions, mapsUrl, type Idea } from "../components/Ideas";
import { CategoryPill, ErrorNote, Icon, Page, Spinner } from "../components/ui";
import { api } from "../lib";
import { useLive } from "../live";

// The page of one student idea: photos, description, address, and the same actions as the card.
export default function IdeaDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<{ idea: Idea; threshold: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [photo, setPhoto] = useState(0);
  const [shared, setShared] = useState(false);

  const load = useCallback(
    () => api<{ idea: Idea; threshold: number }>(`/ideas/${id}`).then((r) => (setData(r), setError(null)), (e: Error) => setError(e.message)),
    [id],
  );
  useLive(load, 20_000);
  const title = data?.idea.title;
  useEffect(() => {
    if (title) document.title = `${title} · Idée EventUp`;
    return () => {
      document.title = "EventUp";
    };
  }, [title]);

  if (!data) return <Page>{error ? <ErrorNote message={error} /> : <Spinner />}</Page>;
  const { idea, threshold } = data;

  const share = async () => {
    const url = `${location.origin}/ideas/${idea.id}`;
    const text = `💡 ${idea.title} : dis « J'y vais » pour que ça devienne un vrai événement !`;
    if (navigator.share) await navigator.share({ title: idea.title, text, url }).catch(() => {});
    else {
      await navigator.clipboard.writeText(`${text} ${url}`).catch(() => {});
      setShared(true);
    }
  };

  return (
    <Page className="!px-0 !pt-0">
      <div className="relative">
        {idea.images.length > 0 ? (
          <img src={idea.images[photo] ?? idea.images[0]} alt="" className="aspect-[4/3] w-full object-cover sm:aspect-[16/8] sm:rounded-b-3xl" />
        ) : (
          <div className="flex aspect-[16/9] w-full items-center justify-center bg-gradient-to-br from-violet to-accent text-7xl sm:rounded-b-3xl">💡</div>
        )}
        <div className="absolute inset-x-0 top-0 flex justify-between p-4">
          <button onClick={() => navigate(-1)} className="flex size-10 items-center justify-center rounded-full bg-black/50 backdrop-blur" aria-label="Retour">
            <Icon name="back" />
          </button>
          {idea.status !== "pending" && (
            <button onClick={share} className="flex size-10 items-center justify-center rounded-full bg-black/50 backdrop-blur" aria-label="Partager l'idée">
              <Icon name="share" />
            </button>
          )}
        </div>
      </div>
      {idea.images.length > 1 && (
        <div className="no-scrollbar flex gap-2 overflow-x-auto px-4 pt-3">
          {idea.images.map((url, i) => (
            <button key={url} onClick={() => setPhoto(i)} className={`shrink-0 overflow-hidden rounded-xl ring-2 ${i === photo ? "ring-accent" : "ring-transparent"}`} aria-label={`Photo ${i + 1}`}>
              <img src={url} alt="" className="size-16 object-cover" />
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-5 px-4 pt-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-accent/20 px-3 py-1 text-xs font-black uppercase tracking-wider text-accent">💡 Idée d'étudiant</span>
            <CategoryPill category={idea.category} />
          </div>
          <h1 className="mt-3 text-[30px] font-black leading-[1.05] tracking-tight">{idea.title}</h1>
          <p className="mt-2 text-sm text-muted">
            Proposée par <b className="text-white">{idea.mine ? "toi" : idea.author ?? "un étudiant"}</b>
          </p>
        </div>

        <div className="flex flex-col gap-2">
          {idea.location && (
            <a href={mapsUrl(idea.location)} target="_blank" rel="noreferrer" className="flex items-center gap-3 rounded-2xl bg-card p-4">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
                <Icon name="pin" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-bold">{idea.location}</span>
                <span className="text-sm text-accent">Ouvrir dans Maps →</span>
              </span>
            </a>
          )}
          {idea.period && (
            <div className="flex items-center gap-3 rounded-2xl bg-card p-4">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
                <Icon name="calendar" />
              </span>
              <span>
                <span className="block font-bold first-letter:uppercase">{idea.period}</span>
                <span className="text-sm text-muted">Période souhaitée, la date sera fixée par l'organisateur</span>
              </span>
            </div>
          )}
        </div>

        <section className={`rounded-3xl border p-4 ${idea.status === "validated" ? "border-accent/60 bg-accent/10" : "border-line bg-card"}`}>
          <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Pour que ça existe</h2>
          <IdeaActions idea={idea} threshold={threshold} onChange={(n) => (n ? setData({ idea: n, threshold }) : navigate("/ideas", { replace: true }))} full />
          {shared && <p className="mt-2 text-sm text-muted">Lien copié : envoie-le à tes amis pour réunir des soutiens.</p>}
        </section>

        {idea.pitch && (
          <section>
            <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-muted">L'idée</h2>
            <p className="whitespace-pre-line leading-relaxed">{idea.pitch}</p>
          </section>
        )}
      </div>
    </Page>
  );
}
