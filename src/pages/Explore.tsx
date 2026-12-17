import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useAuth } from "../auth";
import { DateBadge, Empty, ErrorNote, EventCard, EventImage, Icon, Logo, Page, PlacesInfo, Spinner, CategoryPill, inputClass } from "../components/ui";
import { api, CATEGORIES, fmtTime, fmtWeekday, type EventItem } from "../lib";
import { IdeaCard } from "../components/Ideas";
import { useIdeas } from "./Ideas";

export default function Explore() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const category = params.get("category") ?? "";
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [events, setEvents] = useState<EventItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Debounced search kept in the URL so filters survive navigation.
  useEffect(() => {
    const t = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (search.trim()) next.set("q", search.trim());
      else next.delete("q");
      if (next.toString() !== params.toString()) setParams(next, { replace: true });
    }, 250);
    return () => clearTimeout(t);
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const qs = new URLSearchParams();
    if (category) qs.set("category", category);
    const q = params.get("q");
    if (q) qs.set("q", q);
    setError(null);
    api<{ events: EventItem[] }>(`/events?${qs}`)
      .then((r) => setEvents(r.events))
      .catch((e) => setError(e.message));
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  const setCategory = (value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set("category", value);
    else next.delete("category");
    setParams(next, { replace: true });
  };

  const filtering = !!category || !!params.get("q");
  const ideas = useIdeas();
  const shownIdeas = (ideas.data?.ideas ?? []).filter((i) => i.status === "open" || i.status === "validated").slice(0, 6);
  const [featured, ...rest] = events ?? [];

  return (
    <Page>
      <header className="flex items-center justify-between py-2">
        <Logo className="text-3xl" />
        <Link
          to={user ? "/profile" : "/login"}
          className="flex size-10 items-center justify-center rounded-full bg-violet text-sm font-black"
          aria-label={user ? "Mon profil" : "Se connecter"}
        >
          {user ? user.name.charAt(0).toUpperCase() : <Icon name="user" />}
        </Link>
      </header>

      <h1 className="mt-4 text-[34px] font-black leading-[1.05] tracking-tight">
        {user ? `Salut ${user.name.split(" ")[0]},` : "Ce soir,"}
        <br />
        <span className="text-brand">on sort où ?</span>
      </h1>

      <div className="relative mt-5">
        <Icon name="search" className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-muted" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Rechercher un événement, un lieu…"
          className={`${inputClass} rounded-full pl-12`}
          type="search"
        />
      </div>

      <div className="no-scrollbar -mx-4 mt-4 flex gap-2 overflow-x-auto px-4">
        {[{ value: "", plural: "Tout" }, ...CATEGORIES].map((c) => (
          <button
            key={c.value}
            onClick={() => setCategory(c.value)}
            className={`shrink-0 rounded-full border px-4 py-2 text-sm font-bold transition ${
              category === c.value ? "border-violet bg-violet text-white" : "border-line text-white hover:border-muted"
            }`}
          >
            {c.plural}
          </button>
        ))}
      </div>

      {!filtering && (
        <section className="mt-6">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-xl font-black">💡 Idées des étudiants</h2>
            <Link to="/ideas" className="text-sm font-bold text-accent">
              Tout voir →
            </Link>
          </div>
          <div className="no-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-1">
            {shownIdeas.map((i) => (
              <IdeaCard key={i.id} idea={i} threshold={ideas.data!.threshold} onChange={(n) => ideas.replace(i.id, n)} compact />
            ))}
            <Link
              to="/ideas"
              className="flex w-56 shrink-0 flex-col items-center justify-center gap-2 rounded-3xl border border-dashed border-line p-4 text-center"
            >
              <span className="text-3xl">💡</span>
              <span className="font-black">Proposer une idée</span>
              <span className="text-xs text-muted">Ce que tu aimerais voir sur le campus</span>
            </Link>
          </div>
        </section>
      )}

      <div className="mt-6">
        <ErrorNote message={error} />
        {!events && !error && <Spinner />}
        {events && events.length === 0 && (
          <Empty title="Aucun événement trouvé" text={filtering ? "Essayez une autre catégorie ou un autre mot-clé." : "Revenez bientôt, ça arrive !"} />
        )}

        {featured && !filtering && (
          <Link to={`/events/${featured.id}`} className="group relative mb-8 block overflow-hidden rounded-[28px]">
            <EventImage event={featured} className="aspect-[4/5] w-full transition duration-500 group-hover:scale-[1.03] sm:aspect-[16/9]" />
            <div className="absolute inset-0 bg-gradient-to-t from-black via-black/40 to-transparent" />
            <div className="absolute left-4 top-4 flex items-center gap-2">
              <span className="rounded-full bg-brand px-3 py-1 text-[11px] font-black uppercase tracking-wider">À la une</span>
              <CategoryPill category={featured.category} />
            </div>
            <div className="absolute inset-x-0 bottom-0 flex flex-col gap-3 p-5">
              <div className="flex items-end gap-3">
                <DateBadge iso={featured.starts_at} />
                <div className="min-w-0">
                  <h2 className="text-2xl font-black leading-tight">{featured.title}</h2>
                  <p className="truncate text-sm text-white/70">
                    {fmtWeekday(featured.starts_at)} · {fmtTime(featured.starts_at)} · {featured.location}
                  </p>
                </div>
              </div>
              <PlacesInfo event={featured} />
            </div>
          </Link>
        )}

        {events && events.length > 0 && (
          <>
            <h2 className="mb-4 text-xl font-black">{filtering ? `${events.length} résultat${events.length > 1 ? "s" : ""}` : "À venir"}</h2>
            <div className="grid gap-8 sm:grid-cols-2">
              {(filtering ? events : rest).map((e) => (
                <EventCard key={e.id} event={e} />
              ))}
            </div>
          </>
        )}
      </div>
    </Page>
  );
}
