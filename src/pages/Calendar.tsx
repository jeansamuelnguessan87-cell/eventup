import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useAuth } from "../auth";
import { useLive } from "../live";
import { api, CATEGORIES, fmtTime, type Category, type EventItem } from "../lib";
import { Icon, Page } from "../components/ui";

type View = "day" | "week" | "month" | "year";
const VIEWS: { key: View; label: string }[] = [
  { key: "day", label: "Jour" },
  { key: "week", label: "Semaine" },
  { key: "month", label: "Mois" },
  { key: "year", label: "Année" },
];

// One solid colour per category, like the subjects of a school timetable.
const COLOR: Record<Category, string> = {
  party: "bg-fuchsia-600",
  talk: "bg-sky-600",
  sport: "bg-emerald-600",
  tournament: "bg-amber-600",
  workshop: "bg-yellow-600",
  outing: "bg-cyan-600",
};
const DOT: Record<Category, string> = {
  party: "bg-fuchsia-400",
  talk: "bg-sky-400",
  sport: "bg-emerald-400",
  tournament: "bg-amber-400",
  workshop: "bg-yellow-400",
  outing: "bg-cyan-400",
};

const DURATION_MIN = 120; // events without an end time are shown as 2 hours, as in the .ics file
const minutes = (e: EventItem) =>
  e.ends_at ? Math.max(30, (Date.parse(e.ends_at) - Date.parse(e.starts_at)) / 60_000) : DURATION_MIN;
const HOUR_PX = 52;
const WEEKDAYS = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];

// ----- date helpers (local time) -----
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const startOfWeek = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parse = (s: string | null) => {
  const m = s && /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : startOfDay(new Date());
};
const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("fr-FR", o).format(d);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function range(view: View, date: Date): [Date, Date] {
  if (view === "day") return [startOfDay(date), addDays(date, 1)];
  if (view === "week") return [startOfWeek(date), addDays(startOfWeek(date), 7)];
  if (view === "month") {
    const first = new Date(date.getFullYear(), date.getMonth(), 1);
    const start = startOfWeek(first);
    return [start, addDays(start, 42)];
  }
  return [new Date(date.getFullYear(), 0, 1), new Date(date.getFullYear() + 1, 0, 1)];
}

function title(view: View, date: Date) {
  if (view === "day") return cap(fmt(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
  if (view === "week") {
    const s = startOfWeek(date);
    const e = addDays(s, 6);
    return `${fmt(s, { day: "numeric", month: s.getMonth() === e.getMonth() ? undefined : "short" })} – ${fmt(e, { day: "numeric", month: "short", year: "numeric" })}`;
  }
  if (view === "month") return cap(fmt(date, { month: "long", year: "numeric" }));
  return String(date.getFullYear());
}

function shift(view: View, date: Date, n: number) {
  if (view === "day") return addDays(date, n);
  if (view === "week") return addDays(date, 7 * n);
  if (view === "month") return new Date(date.getFullYear(), date.getMonth() + n, 1);
  return new Date(date.getFullYear() + n, 0, 1);
}

// Interactive calendar of all events: day / week (timetable grid), month, year.
export default function Calendar() {
  const [params, setParams] = useSearchParams();
  const view = (VIEWS.some((v) => v.key === params.get("view")) ? params.get("view") : "week") as View;
  const date = parse(params.get("date"));
  const { user } = useAuth();
  const [all, setAll] = useState<EventItem[] | null>(null);
  const [mine, setMine] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const onlyMine = params.get("mine") === "1";
  const hidden = new Set((params.get("hide") ?? "").split(",").filter(Boolean));
  const [from, to] = range(view, date);

  // View, date and filters live in the URL, so a shared link opens the same calendar.
  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };
  const go = (v: View, d: Date) => update({ view: v, date: iso(d) });
  const toggleCategory = (c: Category) => {
    const next = new Set(hidden);
    if (next.has(c)) next.delete(c);
    else next.add(c);
    update({ hide: [...next].join(",") || null });
  };

  // Loaded for the period shown, then kept up to date (new event, date changed, cancelled)
  // every 30 s while visible, and at once when the user comes back to the app.
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const period = useRef("");
  const load = useCallback(() => {
    const key = `${fromMs}-${toMs}`;
    period.current = key;
    return api<{ events: EventItem[]; mine: number[] }>(`/calendar?from=${new Date(fromMs).toISOString()}&to=${new Date(toMs).toISOString()}`)
      .then((r) => {
        if (period.current !== key) return; // the user moved to another period meanwhile
        setAll(r.events);
        setMine(r.mine);
        setError(null);
      }, (e: Error) => setError(e.message));
  }, [fromMs, toMs, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setAll(null), [fromMs, toMs]);
  useLive(load, 30_000);

  const events = all && all.filter((e) => !hidden.has(e.category) && (!onlyMine || mine.includes(e.id)));

  return (
    <Page className="max-w-5xl">
      <h1 className="py-2 text-3xl font-black tracking-tight">Agenda</h1>

      <div className="mt-2 grid grid-cols-4 rounded-full bg-card p-1">
        {VIEWS.map((v) => (
          <button key={v.key} onClick={() => go(v.key, date)} className={`rounded-full py-2 text-sm font-bold ${view === v.key ? "bg-white text-ink" : "text-muted"}`}>
            {v.label}
          </button>
        ))}
      </div>

      <div className="mt-3 flex items-center gap-2">
        <button onClick={() => go(view, shift(view, date, -1))} className="grid size-10 shrink-0 place-items-center rounded-full bg-card" aria-label="Période précédente">
          <Icon name="back" />
        </button>
        <p className="min-w-0 flex-1 truncate text-center font-extrabold">{title(view, date)}</p>
        <button onClick={() => go(view, shift(view, date, 1))} className="grid size-10 shrink-0 rotate-180 place-items-center rounded-full bg-card" aria-label="Période suivante">
          <Icon name="back" />
        </button>
        <button onClick={() => go(view, new Date())} className="shrink-0 rounded-full bg-raised px-3 py-2 text-xs font-bold">Aujourd'hui</button>
      </div>

      <div className="no-scrollbar -mx-4 mt-3 flex gap-2 overflow-x-auto px-4">
        {user && (
          <button onClick={() => update({ mine: onlyMine ? null : "1" })} className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold ${onlyMine ? "bg-brand text-white" : "bg-card text-muted"}`}>
            <Icon name="ticket" className="size-3.5" />Mes événements
          </button>
        )}
        {CATEGORIES.map((c) => (
          <button key={c.value} onClick={() => toggleCategory(c.value)} aria-pressed={!hidden.has(c.value)} className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold ${hidden.has(c.value) ? "bg-card text-muted line-through opacity-60" : "bg-raised"}`}>
            <span className={`size-2.5 rounded-full ${DOT[c.value]}`} />{c.label}
          </button>
        ))}
      </div>

      <div className="mt-4">
        {error && <p className="text-sm text-red-400">{error}</p>}
        {(view === "day" || view === "week") && <TimeGrid days={view === "day" ? [startOfDay(date)] : Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(date), i))} events={events ?? []} onDay={(d) => go("day", d)} />}
        {view === "month" && <MonthGrid date={date} events={events ?? []} onDay={(d) => go("day", d)} />}
        {view === "year" && <YearGrid year={date.getFullYear()} events={events ?? []} onMonth={(d) => go("month", d)} onDay={(d) => go("day", d)} />}
        {events && events.length === 0 && (
          <p className="mt-3 text-center text-sm text-muted">
            {onlyMine ? "Tu n'es inscrit à aucun événement sur cette période." : "Aucun événement sur cette période."}
          </p>
        )}
      </div>
    </Page>
  );
}

// ----- day / week: timetable grid -----

function TimeGrid({ days, events, onDay }: { days: Date[]; events: EventItem[]; onDay: (d: Date) => void }) {
  const navigate = useNavigate();
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Hours shown: 8:00 to midnight, widened if an event starts earlier.
  const firstHour = Math.min(8, ...events.map((e) => new Date(e.starts_at).getHours()));
  const hours = Array.from({ length: 24 - firstHour }, (_, i) => firstHour + i);

  // Overlapping events of one day share the column side by side.
  const columns = useMemo(
    () =>
      days.map((d) => {
        const list = events.filter((e) => sameDay(new Date(e.starts_at), d)).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
        const lanes: number[] = []; // end time of the last event in each lane
        const placed = list.map((e) => {
          const start = new Date(e.starts_at).getTime();
          let lane = lanes.findIndex((end) => end <= start);
          if (lane === -1) lane = lanes.push(0) - 1;
          lanes[lane] = start + minutes(e) * 60_000;
          return { e, lane };
        });
        return placed.map((p) => ({ ...p, lanes: lanes.length }));
      }),
    [days, events],
  );

  return (
    <div className="overflow-hidden rounded-3xl border border-line bg-card">
      <div className="flex border-b border-line">
        <div className="w-11 shrink-0" />
        {days.map((d) => (
          <button key={d.toISOString()} onClick={() => onDay(d)} className={`flex min-w-0 flex-1 flex-col items-center py-2 ${sameDay(d, now) ? "text-accent" : ""}`}>
            <span className="text-[11px] font-bold uppercase text-muted">{days.length === 1 ? fmt(d, { weekday: "long" }) : WEEKDAYS[(d.getDay() + 6) % 7]}</span>
            <span className={`grid size-7 place-items-center rounded-full text-sm font-black ${sameDay(d, now) ? "bg-brand text-white" : ""}`}>{d.getDate()}</span>
          </button>
        ))}
      </div>
      <div className="no-scrollbar relative flex max-h-[62vh] overflow-y-auto">
        <div className="w-11 shrink-0">
          {hours.map((h) => (
            <div key={h} className="relative text-right text-[10px] text-muted" style={{ height: HOUR_PX }}>
              <span className="absolute -top-1.5 right-1.5">{h}h</span>
            </div>
          ))}
        </div>
        {days.map((d, di) => (
          <div key={d.toISOString()} className={`relative min-w-0 flex-1 border-l border-line ${(d.getDay() + 6) % 7 >= 5 ? "bg-white/[0.02]" : ""}`}>
            {hours.map((h) => <div key={h} className="border-t border-line/60" style={{ height: HOUR_PX }} />)}
            {sameDay(d, now) && now.getHours() >= firstHour && (
              <div className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-hot" style={{ top: ((now.getHours() - firstHour) * 60 + now.getMinutes()) * (HOUR_PX / 60) }}>
                <span className="absolute -left-1 -top-[5px] size-2 rounded-full bg-hot" />
              </div>
            )}
            {columns[di].map(({ e, lane, lanes }) => {
              const s = new Date(e.starts_at);
              const top = ((s.getHours() - firstHour) * 60 + s.getMinutes()) * (HOUR_PX / 60);
              const height = Math.min(minutes(e), (24 - s.getHours()) * 60 - s.getMinutes()) * (HOUR_PX / 60);
              return (
                <button
                  key={e.id}
                  onClick={() => navigate(`/events/${e.id}`)}
                  className={`absolute overflow-hidden rounded-lg border-l-4 border-white/40 px-1.5 py-1 text-left shadow-lg ${COLOR[e.category]} ${e.status === "cancelled" ? "opacity-40 line-through" : ""}`}
                  style={{ top, height: height - 2, left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)` }}
                  title={`${fmtTime(e.starts_at)} ${e.title} · ${e.location}`}
                >
                  <p className="text-[10px] font-bold opacity-90">{fmtTime(e.starts_at)}{e.ends_at ? ` – ${fmtTime(e.ends_at)}` : ""}</p>
                  <p className={`font-extrabold leading-tight ${days.length === 1 ? "text-sm" : "text-[10px] sm:text-xs"}`}>{e.title}</p>
                  {days.length === 1 && <p className="mt-0.5 truncate text-xs opacity-90">{e.location} · {e.registered_count}/{e.capacity} inscrits</p>}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

// ----- month -----

function MonthGrid({ date, events, onDay }: { date: Date; events: EventItem[]; onDay: (d: Date) => void }) {
  const start = startOfWeek(new Date(date.getFullYear(), date.getMonth(), 1));
  const today = new Date();
  return (
    <div className="overflow-hidden rounded-3xl border border-line bg-card">
      <div className="grid grid-cols-7 border-b border-line">
        {WEEKDAYS.map((w) => <span key={w} className="py-2 text-center text-[11px] font-bold uppercase text-muted">{w}</span>)}
      </div>
      <div className="grid grid-cols-7">
        {Array.from({ length: 42 }, (_, i) => addDays(start, i)).map((d) => {
          const list = events.filter((e) => sameDay(new Date(e.starts_at), d));
          const inMonth = d.getMonth() === date.getMonth();
          return (
            <button key={d.toISOString()} onClick={() => onDay(d)} className={`flex min-h-20 min-w-0 flex-col gap-0.5 border-b border-l border-line/60 p-1 text-left first:border-l-0 hover:bg-raised ${inMonth ? "" : "opacity-35"}`}>
              <span className={`grid size-6 place-items-center rounded-full text-xs font-bold ${sameDay(d, today) ? "bg-brand text-white" : ""}`}>{d.getDate()}</span>
              {list.slice(0, 2).map((e) => (
                <span key={e.id} className={`truncate rounded px-1 text-[10px] font-bold leading-4 ${COLOR[e.category]} ${e.status === "cancelled" ? "line-through opacity-50" : ""}`}>
                  <span className="hidden sm:inline">{fmtTime(e.starts_at)} </span>{e.title}
                </span>
              ))}
              {list.length > 2 && <span className="text-[10px] font-bold text-muted">+{list.length - 2}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ----- year -----

function YearGrid({ year, events, onMonth, onDay }: { year: number; events: EventItem[]; onMonth: (d: Date) => void; onDay: (d: Date) => void }) {
  const today = new Date();
  const byDay = new Map<string, EventItem[]>();
  for (const e of events) {
    const k = iso(new Date(e.starts_at));
    byDay.set(k, [...(byDay.get(k) ?? []), e]);
  }
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {Array.from({ length: 12 }, (_, m) => new Date(year, m, 1)).map((first) => {
        const start = startOfWeek(first);
        const count = events.filter((e) => new Date(e.starts_at).getMonth() === first.getMonth()).length;
        return (
          <div key={first.getMonth()} className="rounded-2xl bg-card p-2">
            <button onClick={() => onMonth(first)} className="flex w-full items-center justify-between px-1 pb-1 text-sm font-extrabold">
              {cap(fmt(first, { month: "long" }))}
              {count > 0 && <span className="rounded-full bg-accent-soft px-1.5 text-[10px] text-accent">{count}</span>}
            </button>
            <div className="grid grid-cols-7 gap-px">
              {Array.from({ length: 42 }, (_, i) => addDays(start, i)).map((d) => {
                const list = d.getMonth() === first.getMonth() ? byDay.get(iso(d)) : undefined;
                return (
                  <button
                    key={d.toISOString()}
                    onClick={() => (list ? onDay(d) : onMonth(first))}
                    className={`relative grid aspect-square place-items-center rounded text-[9px] ${d.getMonth() !== first.getMonth() ? "invisible" : ""} ${sameDay(d, today) ? "bg-brand font-bold text-white" : list ? "bg-raised font-bold" : "text-muted"}`}
                    aria-label={list ? `${fmt(d, { day: "numeric", month: "long" })} : ${list.length} événement(s)` : undefined}
                  >
                    {d.getDate()}
                    {list && <span className={`absolute bottom-0.5 size-1 rounded-full ${DOT[list[0].category]}`} />}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

