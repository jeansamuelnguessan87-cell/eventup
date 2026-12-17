export type Role = "student" | "organizer" | "admin";
export type OrganizerRequest = "pending" | "approved" | "rejected" | null;
export type User = {
  id: number;
  name: string;
  email: string;
  role: Role;
  email_verified: boolean;
  avatar_url?: string | null;
  two_factor?: boolean;
  organizer_request?: OrganizerRequest;
};
export type Category = "party" | "talk" | "sport" | "workshop" | "outing" | "tournament";

export type EventItem = {
  id: number;
  title: string;
  description: string;
  starts_at: string;
  ends_at: string | null;
  location: string;
  category: Category;
  image_url: string;
  capacity: number;
  organizer_id: number;
  organizer_name: string;
  status: "published" | "cancelled" | "removed";
  idea_id?: number | null; // made from a student idea
  priority_until?: string | null; // until then only the idea's supporters can register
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

// Shrinks a picked photo (max 1600 px, JPEG) before upload: phone photos are often 5-10 MB.
async function resizeImage(file: File, max = 1600): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new ApiError(400, "Impossible de lire cette image");
  });
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
  if (!blob) throw new ApiError(400, "Impossible de préparer cette image");
  return blob;
}

// Uploads a photo and returns its URL on the site (/api/images/<id>).
export async function uploadImage(file: File, maxSize = 1600): Promise<string> {
  if (!file.type.startsWith("image/")) throw new ApiError(400, "Choisissez une image");
  const blob = await resizeImage(file, maxSize);
  const res = await fetch("/api/uploads", { method: "POST", headers: { "Content-Type": blob.type }, body: blob, credentials: "same-origin" });
  const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!res.ok || !data.url) throw new ApiError(res.status, data.error ?? "Envoi de l'image impossible");
  return data.url;
}
