import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router";
import { api, ApiError } from "../lib";
import { Avatar, Button, Icon, inputClass, Page } from "../components/ui";

type Result = { tone: "ok" | "warn" | "error"; title: string; detail?: string; at: number; name?: string; avatar_url?: string | null };

type Detector = { detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]> };
declare global {
  interface Window {
    BarcodeDetector?: new (options: { formats: string[] }) => Detector;
  }
}

type OfflineTicket = { code: string; checked_in_at: string | null; name: string; avatar_url: string | null };
type OfflineList = { tickets: OfflineTicket[]; saved_at: string };
type Pending = { code: string; at: string };

// Same parsing as the server: the QR code holds the ticket page URL (…/t/CODE), or the bare code.
function parseCode(raw: string): string | null {
  const text = raw.trim().toUpperCase();
  const code = /^HTTPS?:\/\/[^/]+\/T\/([0-9A-F]+)\/?$/.exec(text)?.[1] ?? /^EVENTUP:\d+:([0-9A-F]+)$/.exec(text)?.[1] ?? text;
  return /^[0-9A-F]{6,20}$/.test(code) ? code : null;
}

const load = <T,>(key: string, fallback: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T) ?? fallback;
  } catch {
    return fallback;
  }
};
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

const TONE = {
  ok: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  warn: "bg-amber-500/15 text-amber-300 border-amber-500/40",
  error: "bg-red-500/15 text-red-300 border-red-500/40",
};

// Ticket check-in at the entrance: reads the QR code shown in "Mes billets" with the phone camera.
export default function Scan() {
  const { id } = useParams();
  const navigate = useNavigate();
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<"starting" | "on" | "off">("starting");
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [manual, setManual] = useState("");
  const [checked, setChecked] = useState(0);
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    api<{ event: { title: string } }>(`/events/${id}`).then((r) => setTitle(r.event.title), () => {});
  }, [id]);
  const lastCode = useRef<{ code: string; at: number } | null>(null);
  const busy = useRef(false);

  // ----- offline mode: ticket list kept on the phone, entries queued until the network is back -----
  const listKey = `eventup-checkin-${id}`;
  const queueKey = `eventup-checkin-queue-${id}`;
  const list = useRef<OfflineList | null>(load<OfflineList | null>(listKey, null));
  const queue = useRef<Pending[]>(load<Pending[]>(queueKey, []));
  const [online, setOnline] = useState(navigator.onLine);
  const [, redraw] = useState(0);
  const [syncNote, setSyncNote] = useState<string | null>(null);

  const saveList = useCallback((l: OfflineList) => {
    list.current = l;
    localStorage.setItem(listKey, JSON.stringify(l));
    redraw((n) => n + 1);
  }, [listKey]);
  const saveQueue = useCallback((q: Pending[]) => {
    queue.current = q;
    localStorage.setItem(queueKey, JSON.stringify(q));
    redraw((n) => n + 1);
  }, [queueKey]);

  const refreshList = useCallback(async () => {
    const r = await api<OfflineList>(`/events/${id}/checkin-list`).catch(() => null);
    if (!r) return;
    const pending = new Map(queue.current.map((p) => [p.code, p.at]));
    saveList({ ...r, tickets: r.tickets.map((t) => ({ ...t, checked_in_at: t.checked_in_at ?? pending.get(t.code) ?? null })) });
  }, [id, saveList]);

  const sync = useCallback(async () => {
    const items = queue.current;
    if (!items.length || !navigator.onLine) return;
    try {
      const r = await api<{ results: { code: string; result: "ok" | "already" | "error"; name?: string; error?: string }[] }>(`/events/${id}/checkin/sync`, {
        method: "POST",
        body: { items },
      });
      const sent = new Set(items.map((i) => i.code));
      saveQueue(queue.current.filter((p) => !sent.has(p.code)));
      const errors = r.results.filter((x) => x.result === "error");
      setSyncNote(`${r.results.length - errors.length} entrée${r.results.length - errors.length > 1 ? "s" : ""} hors ligne synchronisée${r.results.length - errors.length > 1 ? "s" : ""}${errors.length ? ` · ${errors.length} refusée${errors.length > 1 ? "s" : ""}` : ""}`);
      if (errors.length) {
        setResults((l) => [...errors.map((x) => ({ tone: "error" as const, title: "Refusé à la synchro", detail: x.error, at: Date.now() + Math.random() })), ...l].slice(0, 6));
      }
      refreshList();
    } catch {
      // still no network: try again later
    }
  }, [id, saveQueue, refreshList]);

  useEffect(() => {
    refreshList();
    sync();
    const up = () => {
      setOnline(true);
      sync();
    };
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    const t = setInterval(() => {
      if (!navigator.onLine) return;
      sync();
      refreshList();
    }, 30_000);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
      clearInterval(t);
    };
  }, [refreshList, sync]);

  const offlineCheckIn = useCallback(
    (raw: string): Result => {
      const code = parseCode(raw);
      if (!code) return { tone: "error", title: "Billet refusé", detail: "Code de billet invalide", at: Date.now() };
      const l = list.current;
      if (!l) return { tone: "error", title: "Pas de réseau", detail: "La liste des billets n'a pas encore été téléchargée sur ce téléphone", at: Date.now() };
      const t = l.tickets.find((x) => x.code === code);
      if (!t) return { tone: "error", title: "Billet inconnu", detail: `Absent de la liste téléchargée à ${hhmm(l.saved_at)} (autre événement, annulé ou inscription plus récente)`, at: Date.now() };
      const who = { name: t.name, avatar_url: t.avatar_url };
      if (t.checked_in_at) return { tone: "warn", title: `${t.name} : déjà entré`, detail: `Billet déjà scanné à ${hhmm(t.checked_in_at)}`, at: Date.now(), ...who };
      const at = new Date().toISOString();
      saveList({ ...l, tickets: l.tickets.map((x) => (x.code === code ? { ...x, checked_in_at: at } : x)) });
      saveQueue([...queue.current, { code, at }]);
      return { tone: "ok", title: `Bienvenue ${t.name}`, detail: "Validé hors ligne · envoyé au retour du réseau", at: Date.now(), ...who };
    },
    [saveList, saveQueue],
  );

  const checkIn = useCallback(
    async (code: string) => {
      busy.current = true;
      const show = (result: Result) => {
        setResults((list) => [result, ...list].slice(0, 6));
        if (result.tone === "ok") setChecked((n) => n + 1);
        navigator.vibrate?.(result.tone === "ok" ? 80 : result.tone === "warn" ? [60, 60, 60] : [200, 80, 200]);
      };
      if (!navigator.onLine) {
        show(offlineCheckIn(code));
        busy.current = false;
        return;
      }
      try {
        const r = await api<{ result: "ok" | "already"; name: string; avatar_url: string | null; checked_in_at: string }>(`/events/${id}/checkin`, {
          method: "POST",
          body: { code },
        });
        const c = parseCode(code);
        const l = list.current;
        if (c && l) saveList({ ...l, tickets: l.tickets.map((x) => (x.code === c ? { ...x, checked_in_at: x.checked_in_at ?? r.checked_in_at } : x)) });
        show(
          r.result === "ok"
            ? { tone: "ok", title: `Bienvenue ${r.name}`, detail: "Billet valide", at: Date.now(), name: r.name, avatar_url: r.avatar_url }
            : { tone: "warn", title: `${r.name} : déjà entré`, detail: `Billet déjà scanné à ${hhmm(r.checked_in_at)}`, at: Date.now(), name: r.name, avatar_url: r.avatar_url },
        );
      } catch (e) {
        // No answer from the server (network down): check with the list saved on the phone.
        show(e instanceof ApiError ? { tone: "error", title: "Billet refusé", detail: e.message, at: Date.now() } : offlineCheckIn(code));
      } finally {
        busy.current = false;
      }
    },
    [id, offlineCheckIn, saveList],
  );

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const detector = window.BarcodeDetector ? new window.BarcodeDetector({ formats: ["qr_code"] }) : null;
    let jsQR: typeof import("jsqr").default | null = null;

    const read = async (): Promise<string | null> => {
      const v = video.current;
      if (!v || v.readyState < 2) return null;
      if (detector) {
        const codes = await detector.detect(v).catch(() => []);
        return codes[0]?.rawValue ?? null;
      }
      jsQR ??= (await import("jsqr")).default; // loaded only on browsers without a built-in detector
      const scale = Math.min(1, 640 / v.videoWidth);
      canvas.width = Math.round(v.videoWidth * scale);
      canvas.height = Math.round(v.videoHeight * scale);
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" })?.data ?? null;
    };

    const tick = async () => {
      if (stopped) return;
      if (!busy.current) {
        const code = await read();
        const now = Date.now();
        // The same ticket stays in front of the camera for a while: ignore repeats for 3 s.
        if (code && !(lastCode.current?.code === code && now - lastCode.current.at < 3000)) {
          lastCode.current = { code, at: now };
          await checkIn(code);
        }
      }
      timer = window.setTimeout(tick, 250);
    };

    const unavailable = "Caméra indisponible sur cet appareil. Tapez le code du billet ci-dessous.";
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamera("off");
      setCameraError(unavailable);
    } else {
      navigator.mediaDevices
        .getUserMedia({ video: { facingMode: "environment" }, audio: false })
        .then(async (s) => {
          if (stopped) return s.getTracks().forEach((t) => t.stop());
          stream = s;
          video.current!.srcObject = s;
          await video.current!.play();
          setCamera("on");
          tick();
        })
        .catch((e: Error) => {
          setCamera("off");
          setCameraError(
            e.name === "NotAllowedError"
              ? "Accès à la caméra refusé. Autorisez-le dans les réglages du navigateur, ou tapez le code du billet."
              : unavailable,
          );
        });
    }

    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [checkIn]);

  const submitManual = async (e: FormEvent) => {
    e.preventDefault();
    if (!manual.trim()) return;
    await checkIn(manual);
    setManual("");
  };

  return (
    <Page>
      <div className="flex items-center gap-3 py-2">
        <button onClick={() => navigate(-1)} className="flex size-10 shrink-0 items-center justify-center rounded-full bg-card" aria-label="Retour">
          <Icon name="back" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-black tracking-tight">Scanner les billets</h1>
          {title && <p className="truncate text-sm font-bold text-accent">{title}</p>}
          <p className="text-sm text-muted">{checked > 0 ? `${checked} entrée${checked > 1 ? "s" : ""} validée${checked > 1 ? "s" : ""} sur cet appareil` : "Visez le QR code du billet"}</p>
        </div>
      </div>

      <div className={`mt-3 flex items-center gap-2 rounded-2xl px-4 py-2.5 text-xs ${online ? "bg-card text-muted" : "bg-amber-500/15 font-bold text-amber-300"}`} role="status">
        <span className={`size-2 shrink-0 rounded-full ${online ? "bg-emerald-400" : "bg-amber-400"}`} />
        <span className="min-w-0 flex-1">
          {online
            ? list.current
              ? `Prêt sans réseau : ${list.current.tickets.length} billet${list.current.tickets.length > 1 ? "s gardés" : " gardé"} sur ce téléphone (${hhmm(list.current.saved_at)})`
              : "Téléchargement de la liste des billets…"
            : list.current
              ? `Hors ligne : vérification avec la liste de ${hhmm(list.current.saved_at)}`
              : "Hors ligne et aucune liste de billets sur ce téléphone"}
          {queue.current.length > 0 && ` · ${queue.current.length} entrée${queue.current.length > 1 ? "s" : ""} à envoyer`}
          {syncNote && queue.current.length === 0 && online && ` · ${syncNote}`}
        </span>
        {online && queue.current.length > 0 && <button onClick={sync} className="shrink-0 font-bold text-accent">Envoyer</button>}
      </div>

      <div className="relative mt-4 aspect-square w-full overflow-hidden rounded-3xl bg-black">
        <video ref={video} playsInline muted className={`size-full object-cover ${camera === "on" ? "" : "hidden"}`} />
        {camera === "on" && <div className="pointer-events-none absolute inset-[18%] rounded-3xl border-4 border-white/80 shadow-[0_0_0_999px_rgba(0,0,51,0.45)]" />}
        {camera !== "on" && (
          <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-muted">
            {camera === "starting" ? "Ouverture de la caméra…" : cameraError}
          </div>
        )}
      </div>

      {results[0] && (
        <div className={`mt-4 flex items-center gap-4 rounded-3xl border p-4 ${TONE[results[0].tone]}`} role="status">
          {results[0].name && <Avatar name={results[0].name} url={results[0].avatar_url} className="size-20 text-3xl" />}
          <div className="min-w-0">
            <p className="text-lg font-black">{results[0].title}</p>
            {results[0].detail && <p className="text-sm">{results[0].detail}</p>}
            {results[0].name && !results[0].avatar_url && <p className="text-xs opacity-80">Pas de photo de profil : vérifiez une pièce d'identité</p>}
          </div>
        </div>
      )}

      <form onSubmit={submitManual} className="mt-4 flex gap-2">
        <input
          className={`${inputClass} font-mono uppercase`}
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          placeholder="Code du billet (ex. 9119ACE9A5)"
          aria-label="Code du billet"
          autoCapitalize="characters"
        />
        <Button type="submit" variant="ghost">Valider</Button>
      </form>

      {results.length > 1 && (
        <div className="mt-6">
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-muted">Derniers scans</h2>
          <div className="overflow-hidden rounded-3xl bg-card">
            {results.slice(1).map((r) => (
              <div key={r.at} className="flex items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-0">
                <span className={`size-2.5 shrink-0 rounded-full ${r.tone === "ok" ? "bg-emerald-400" : r.tone === "warn" ? "bg-amber-400" : "bg-red-400"}`} />
                <span className="min-w-0 flex-1 truncate font-semibold">{r.title}</span>
                <span className="text-xs text-muted">{new Date(r.at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Page>
  );
}
