import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useAuth } from "../auth";
import { IdeaCard, IdeaForm, type Idea } from "../components/Ideas";
import { Button, Empty, ErrorNote, Icon, Page, Spinner } from "../components/ui";
import { api } from "../lib";
import { useLive } from "../live";

type IdeasResponse = { threshold: number; ideas: Idea[] };

export function useIdeas() {
  const [data, setData] = useState<IdeasResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () => api<IdeasResponse>("/ideas").then((r) => (setData(r), setError(null)), (e: Error) => setError(e.message)),
    [],
  );
  useLive(load, 20_000);
  const replace = (id: number, idea: Idea | null) =>
    setData((d) => d && { ...d, ideas: idea ? d.ideas.map((i) => (i.id === id ? idea : i)) : d.ideas.filter((i) => i.id !== id) });
  return { data, error, load, replace, setData };
}

// Student ideas: propose, support, and organizers pick up the ones that reached the threshold.
export default function Ideas() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const { data, error, replace, setData } = useIdeas();
  const [proposing, setProposing] = useState(false);
  const [sent, setSent] = useState(false);
  const loaded = Boolean(data);
  useEffect(() => {
    if (loaded && hash.startsWith("#idea-")) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [loaded, hash]);

  const groups = data && [
    { title: user?.role === "student" ? "⏳ Tes idées en attente de validation" : "⏳ À valider", ideas: data.ideas.filter((i) => i.status === "pending") },
    { title: "🎉 Validées, en attente d'un organisateur", ideas: data.ideas.filter((i) => i.status === "validated") },
    { title: "En cours de vote", ideas: data.ideas.filter((i) => i.status === "open") },
    { title: "Devenues des événements", ideas: data.ideas.filter((i) => i.status === "done") },
  ];

  return (
    <Page>
      <div className="flex items-center gap-3 py-2">
        <button onClick={() => navigate(-1)} className="flex size-10 items-center justify-center rounded-full bg-card" aria-label="Retour">
          <Icon name="back" />
        </button>
        <h1 className="text-2xl font-black tracking-tight">Idées des étudiants</h1>
      </div>
      <p className="mt-2 text-muted">
        Propose l'événement que tu aimerais voir sur le campus. Un organisateur la valide, puis à {data?.threshold ?? 15} « J'y vais » elle peut devenir
        un vrai événement, et ceux qui l'ont soutenue s'inscrivent en priorité.
      </p>

      <div className="mt-5">
        {proposing ? (
          <IdeaForm
            onCancel={() => setProposing(false)}
            onCreated={(idea) => {
              setProposing(false);
              setSent(idea.status === "pending");
              setData((d) => d && { ...d, ideas: [idea, ...d.ideas] });
            }}
          />
        ) : user ? (
          <Button onClick={() => setProposing(true)} className="w-full">
            💡 Proposer une idée
          </Button>
        ) : (
          <Link to="/login" className="block rounded-2xl bg-card p-4 text-center font-bold">
            Connecte-toi pour proposer ou soutenir une idée
          </Link>
        )}
      </div>

      {sent && (
        <p className="mt-3 rounded-2xl bg-accent/15 px-4 py-3 text-sm font-semibold">
          Idée envoyée ✓ Un organisateur va la valider, tu recevras une notification.
        </p>
      )}

      <div className="mt-6 flex flex-col gap-8">
        <ErrorNote message={error} />
        {!data && !error && <Spinner />}
        {data && data.ideas.length === 0 && <Empty title="Pas encore d'idée" text="Sois le premier à proposer un événement !" />}
        {groups?.map(
          (g) =>
            g.ideas.length > 0 && (
              <section key={g.title}>
                <h2 className="mb-3 text-sm font-bold uppercase tracking-wider text-muted">{g.title}</h2>
                <div className="grid gap-4 sm:grid-cols-2">
                  {g.ideas.map((i) => (
                    <IdeaCard key={i.id} idea={i} threshold={data?.threshold ?? 15} onChange={(n) => replace(i.id, n)} />
                  ))}
                </div>
              </section>
            ),
        )}
      </div>
    </Page>
  );
}
