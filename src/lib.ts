export type Role = "student" | "organizer" | "admin";
export type OrganizerRequest = "pending" | "approved" | "rejected" | null;
export type User = {
  id: number;
  name: string;
  email: string;
  role: Role;
  email_verified: boolean;
  organizer_request?: OrganizerRequest;
};
export type Category = "party" | "talk" | "sport" | "workshop" | "outing" | "tournament";

export type EventItem = {
  id: number;
  title: string;
  description: string;
  starts_at: string;
  location: string;
  category: Category;
  image_url: string;
  capacity: number;
  organizer_id: number;
  organizer_name: string;
  status: "published" | "cancelled" | "removed";
  registered_count: number;
  waitlist_count: number;
};

export type Registration = {
  status: "confirmed" | "waitlist";
  ticket_code: string;
};

export const CATEGORIES: { value: Category; label: string; plural: string }[] = [
  { value: "party", label: "Soirée", plural: "Soirées" },
  { value: "talk", label: "Conférence", plural: "Conférences" },
  { value: "sport", label: "Sport", plural: "Sport" },
  { value: "tournament", label: "Tournoi", plural: "Tournois" },
  { value: "workshop", label: "Atelier", plural: "Ateliers" },
  { value: "outing", label: "Sortie", plural: "Sorties" },
];

export const categoryLabel = (c: string) => CATEGORIES.find((x) => x.value === c)?.label ?? c;

export const ROLE_LABEL: Record<Role, string> = {
  student: "Étudiant",
  organizer: "Organisateur",
  admin: "Administrateur",
};

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? "GET",
    headers: init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? "Une erreur est survenue");
  return data as T;
}

const TZ = "Europe/Paris";
export const fmtDay = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "2-digit", timeZone: TZ }).format(new Date(iso));
export const fmtMonth = (iso: string) =>
  new Intl.DateTimeFormat("fr-FR", { month: "short", timeZone: TZ }).format(new Date(iso)).replace(".", "").toUpperCase();
export const fmtTime = (iso: string) =>
  new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: TZ }).format(new Date(iso));
export const fmtWeekday = (iso: string) => {
  const s = new Intl.DateTimeFormat("fr-FR", { weekday: "short", day: "numeric", month: "short", timeZone: TZ }).format(new Date(iso));
  return s.charAt(0).toUpperCase() + s.slice(1);
};
export const fmtLong = (iso: string) => {
  const s = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: TZ }).format(new Date(iso));
  return s.charAt(0).toUpperCase() + s.slice(1);
};

// <input type="datetime-local"> works in the browser's local time.
export const isoToLocalInput = (iso: string) => {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const localInputToIso = (value: string) => new Date(value).toISOString();

export const placesLeft = (e: Pick<EventItem, "capacity" | "registered_count">) => Math.max(0, e.capacity - e.registered_count);
