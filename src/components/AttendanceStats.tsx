import { useEffect, useState } from "react";
import { api } from "../lib";
import { Avatar } from "./ui";

type Stats = {
  confirmed: number;
  entered: number;
  waitlist: number;
  capacity: number;
  rate: number;
  started: boolean;
  first_entry: string | null;
  peak: { label: string; count: number } | null;
  arrivals: { at: string; label: string; count: number }[];
  absents: { name: string; avatar_url: string | null }[];
};

// Attendance for the event's organizer: rate, arrivals per quarter of an hour, who has not come.
export function AttendanceStats({ eventId }: { eventId: number }) {
  const [s, setS] = useState<Stats | null>(null);
  const [showAbsents, setShowAbsents] = useState(false);

  useEffect(() => {
    const load = () => api<Stats>(`/events/${eventId}/stats`).then(setS, () => {});
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 10_000); // live during the event
    return () => clearInterval(t);
  }, [eventId]);

  if (!s) return null;
  const max = Math.max(1, ...s.arrivals.map((a) => a.count));
  return (
    <section className="mt-4 rounded-3xl bg-card p-4">
      <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Présence</h2>
      <div className="mt-3 flex items-center gap-4">
        <div
          className="grid size-24 shrink-0 place-items-center rounded-full"
          style={{ background: `conic-gradient(#ff5500 ${s.rate * 3.6}deg, #28286e 0deg)` }}
          role="img"
          aria-label={`Taux de présence ${s.rate} %`}
        >
          <div className="grid size-18 place-items-center rounded-full bg-card">
            <span className="text-2xl font-black">{s.rate}%</span>
          </div>
        </div>
        <div className="grid flex-1 grid-cols-2 gap-x-3 gap-y-2 text-sm">
          <Num value={s.entered} label="entrés" tone="text-emerald-400" />
          <Num value={s.confirmed - s.entered} label={s.started ? "absents" : "pas encore là"} tone="text-amber-400" />
          <Num value={s.confirmed} label={`inscrits / ${s.capacity}`} />
          <Num value={s.waitlist} label="en attente" />
        </div>
      </div>

      {s.arrivals.length > 0 ? (
        <div className="mt-5">
          <p className="text-xs text-muted">
            Arrivées par quart d'heure · première entrée {s.first_entry}
            {s.peak && <> · <strong className="text-white">pic à {s.peak.label}</strong> ({s.peak.count})</>}
          </p>
          <div className="mt-2 flex h-24 items-end gap-1">
            {s.arrivals.map((a) => (
              <div key={a.at} className="flex min-w-0 flex-1 flex-col items-center gap-1" title={`${a.label} : ${a.count}`}>
                <span className="text-[10px] font-bold">{a.count}</span>
                <div className="w-full rounded-t-md bg-brand" style={{ height: `${(a.count / max) * 64}px` }} />
                <span className="text-[9px] text-muted">{a.label}</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="mt-4 text-xs text-muted">Les arrivées s'afficheront ici dès les premiers billets scannés.</p>
      )}

      {s.started && s.absents.length > 0 && (
        <div className="mt-4">
          <button onClick={() => setShowAbsents((v) => !v)} className="text-sm font-bold text-accent">
            {showAbsents ? "Masquer" : "Voir"} les {s.absents.length} absent{s.absents.length > 1 ? "s" : ""}
          </button>
          {showAbsents && (
            <div className="mt-2 flex flex-wrap gap-2">
              {s.absents.map((a, i) => (
                <span key={i} className="flex items-center gap-2 rounded-full bg-raised py-1 pl-1 pr-3 text-xs font-semibold">
                  <Avatar name={a.name} url={a.avatar_url} className="size-6 text-[10px]" />
                  {a.name}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function Num({ value, label, tone = "" }: { value: number; label: string; tone?: string }) {
  return (
    <p>
      <span className={`text-xl font-black ${tone}`}>{value}</span> <span className="text-xs text-muted">{label}</span>
    </p>
  );
}
