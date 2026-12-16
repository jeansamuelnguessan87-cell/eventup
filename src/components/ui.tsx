import { useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Link, Navigate, NavLink, useLocation } from "react-router";
import { useAuth } from "../auth";
import { categoryLabel, fmtDay, fmtMonth, fmtTime, fmtWeekday, placesLeft, type EventItem, type Role } from "../lib";

// ---------- icons (inline SVG, stroke = currentColor) ----------

const paths = {
  explore: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.2 5.8-2.1 6.3-6.3 2.1 2.1-6.3 6.3-2.1Z",
  ticket: "M3 8a2 2 0 0 0 0 4v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4a2 2 0 0 0 0-4V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v2Zm11-4v16",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9a7 7 0 0 1 14 0",
  plus: "M12 5v14M5 12h14",
  shield: "M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Z",
  calendar: "M8 2v4M16 2v4M3 9h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z",
  pin: "M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12Zm0-9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  back: "M15 18l-6-6 6-6",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm10 2-4.3-4.3",
  share: "M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v14",
  users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm13 10v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8",
  edit: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z",
  check: "M20 6 9 17l-5-5",
  close: "M18 6 6 18M6 6l12 12",
  heart: "M12 20.5s-7.5-4.6-9.4-9.3C1.3 7.8 3.4 4.5 6.8 4.5c2 0 3.4 1.1 4.2 2.4h2c.8-1.3 2.2-2.4 4.2-2.4 3.4 0 5.5 3.3 4.2 6.7-1.9 4.7-9.4 9.3-9.4 9.3Z",
  download: "M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
  scan: "M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M7 12h10",
  image: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm16 13-5-5L5 21M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm0-14v4l3 2",
} as const;

export function Icon({ name, className = "size-5" }: { name: keyof typeof paths; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d={paths[name]} />
    </svg>
  );
}

// ---------- layout ----------

export function Page({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <main className={`mx-auto w-full max-w-3xl px-4 pt-4 pb-28 ${className}`}>{children}</main>;
}

export function Logo({ className = "text-2xl" }: { className?: string }) {
  return (
    <span className={`font-black tracking-tight ${className}`}>
      Event<span className="text-brand">Up</span>
    </span>
  );
}

export function TabBar() {
  const { user } = useAuth();
  const tabs: { to: string; label: string; icon: keyof typeof paths; roles?: Role[] }[] = [
    { to: "/", label: "Explorer", icon: "explore" },
    { to: "/tickets", label: "Mes billets", icon: "ticket" },
    { to: "/calendar", label: "Agenda", icon: "calendar" },
    { to: "/organizer", label: "Organiser", icon: "plus", roles: ["organizer", "admin"] },
    { to: "/admin", label: "Admin", icon: "shield", roles: ["admin"] },
    { to: "/profile", label: "Profil", icon: "user" },
  ];
  return (
    <nav className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-line bg-ink/90 backdrop-blur-xl">
      <div className="mx-auto flex max-w-3xl justify-around pt-2">
        {tabs
          .filter((t) => !t.roles || (user && t.roles.includes(user.role)))
          .map((t) => (
            <NavLink
              key={t.to}
              to={t.to}
              end={t.to === "/"}
              className={({ isActive }) =>
                `flex min-w-0 max-w-24 flex-1 flex-col items-center gap-1 whitespace-nowrap px-1 py-1 text-[11px] font-semibold transition ${isActive ? "text-accent" : "text-muted hover:text-white"}`
              }
            >
              <Icon name={t.icon} className="size-6" />
              {t.label}
            </NavLink>
          ))}
      </div>
    </nav>
  );
}

export function RequireRole({ roles, children }: { roles?: Role[]; children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Spinner />;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
  if (roles && !roles.includes(user.role)) {
    return (
      <Page>
        <Empty title="Accès réservé" text="Cette page n'est pas disponible pour votre profil." />
      </Page>
    );
  }
  return <>{children}</>;
}

// ---------- primitives ----------

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "danger"; loading?: boolean };

export function Button({ variant = "primary", loading, className = "", children, disabled, ...rest }: ButtonProps) {
  const styles = {
    primary: "bg-brand text-white shadow-lg shadow-hot/20 hover:brightness-110",
    ghost: "bg-raised text-white hover:bg-line",
    danger: "bg-red-500/15 text-red-400 hover:bg-red-500/25",
  }[variant];
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-bold transition active:scale-[0.98] disabled:opacity-50 ${styles} ${className}`}
    >
      {loading ? <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" /> : children}
    </button>
  );
}

export function Spinner() {
  return (
    <div className="flex justify-center py-20">
      <span className="size-8 animate-spin rounded-full border-2 border-line border-t-accent" />
    </div>
  );
}

export function Empty({ title, text, action }: { title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-3xl border border-dashed border-line px-6 py-14 text-center">
      <p className="text-lg font-bold">{title}</p>
      {text && <p className="max-w-xs text-sm text-muted">{text}</p>}
      {action}
    </div>
  );
}

export function ErrorNote({ message }: { message: string | null }) {
  if (!message) return null;
  return <p className="rounded-2xl bg-red-500/10 px-4 py-3 text-sm font-medium text-red-400">{message}</p>;
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-bold uppercase tracking-wider text-muted">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "w-full rounded-2xl border border-line bg-card px-4 py-3 text-[15px] text-white placeholder:text-muted/70 outline-none transition focus:border-accent";

// ---------- events ----------

const FALLBACKS: Record<string, string> = {
  party: "from-fuchsia-600 via-purple-700 to-indigo-900",
  talk: "from-sky-500 via-indigo-600 to-violet-900",
  sport: "from-emerald-500 via-teal-600 to-cyan-900",
  tournament: "from-amber-500 via-orange-600 to-red-900",
  workshop: "from-yellow-400 via-orange-500 to-pink-700",
  outing: "from-cyan-400 via-blue-600 to-indigo-900",
};

export function EventImage({ event, className = "" }: { event: Pick<EventItem, "image_url" | "category" | "title">; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (!event.image_url || broken) {
    return (
      <div className={`@container flex items-end overflow-hidden bg-gradient-to-br p-[6cqw] ${FALLBACKS[event.category] ?? FALLBACKS.party} ${className}`}>
        <span className="text-[min(16cqw,3rem)] font-black leading-none text-white/25">{categoryLabel(event.category)}</span>
      </div>
    );
  }
  return <img src={event.image_url} alt="" loading="lazy" onError={() => setBroken(true)} className={`object-cover ${className}`} />;
}

export function DateBadge({ iso }: { iso: string }) {
  return (
    <div className="flex w-12 flex-col items-center rounded-xl bg-white py-1 text-ink shadow-lg">
      <span className="text-lg font-black leading-tight">{fmtDay(iso)}</span>
      <span className="text-[10px] font-extrabold tracking-wider text-accent">{fmtMonth(iso)}</span>
    </div>
  );
}

export function PlacesInfo({ event, bar = true }: { event: Pick<EventItem, "capacity" | "registered_count">; bar?: boolean }) {
  const left = placesLeft(event);
  const ratio = Math.min(1, event.registered_count / event.capacity);
  const label = left === 0 ? "Complet" : left <= 5 ? `Plus que ${left} place${left > 1 ? "s" : ""}` : `${left} places restantes`;
  return (
    <div className="flex flex-col gap-1.5">
      {bar && (
        <div className="h-1.5 overflow-hidden rounded-full bg-line">
          <div className={`h-full rounded-full ${left === 0 ? "bg-red-500" : "bg-brand"}`} style={{ width: `${ratio * 100}%` }} />
        </div>
      )}
      <div className="flex justify-between text-xs font-semibold">
        <span className={left === 0 ? "text-red-400" : left <= 5 ? "text-accent" : "text-muted"}>{label}</span>
        <span className="text-muted">
          {event.registered_count} / {event.capacity}
        </span>
      </div>
    </div>
  );
}

export function CategoryPill({ category }: { category: string }) {
  return (
    <span className="rounded-full bg-black/55 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-white backdrop-blur">
      {categoryLabel(category)}
    </span>
  );
}

export function EventCard({ event }: { event: EventItem }) {
  return (
    <Link to={`/events/${event.id}`} className="group flex flex-col gap-3">
      <div className="relative overflow-hidden rounded-3xl">
        <EventImage event={event} className="aspect-[16/10] w-full transition duration-300 group-hover:scale-[1.03]" />
        <div className="absolute left-3 top-3">
          <DateBadge iso={event.starts_at} />
        </div>
        <div className="absolute right-3 top-3">
          <CategoryPill category={event.category} />
        </div>
      </div>
      <div className="flex flex-col gap-2 px-1">
        <h3 className="text-lg font-extrabold leading-tight">{event.title}</h3>
        <p className="truncate text-sm text-muted">
          {fmtWeekday(event.starts_at)} · {fmtTime(event.starts_at)} · {event.location}
        </p>
        <PlacesInfo event={event} />
      </div>
    </Link>
  );
}

// Profile photo, or the first letter of the name when there is none.
export function Avatar({ name, url, className = "size-9 text-sm" }: { name: string; url?: string | null; className?: string }) {
  return url ? (
    <img src={url} alt={name} className={`shrink-0 rounded-full object-cover ${className}`} />
  ) : (
    <div className={`flex shrink-0 items-center justify-center rounded-full bg-violet font-black ${className}`} aria-hidden>
      {name.charAt(0).toUpperCase()}
    </div>
  );
}
