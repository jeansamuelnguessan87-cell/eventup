import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router";
import { api } from "../lib";
import { Avatar, Button, Icon, inputClass, Page } from "../components/ui";

type Result = { tone: "ok" | "warn" | "error"; title: string; detail?: string; at: number; name?: string; avatar_url?: string | null };

type Detector = { detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]> };
declare global {
  interface Window {
    BarcodeDetector?: new (options: { formats: string[] }) => Detector;
  }
}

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

  const checkIn = useCallback(
    async (code: string) => {
      busy.current = true;
      try {
        const r = await api<{ result: "ok" | "already"; name: string; avatar_url: string | null; checked_in_at: string }>(`/events/${id}/checkin`, {
          method: "POST",
          body: { code },
        });
        if (r.result === "ok") setChecked((n) => n + 1);
        const time = new Date(r.checked_in_at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
        const result: Result =
          r.result === "ok"
            ? { tone: "ok", title: `Bienvenue ${r.name}`, detail: "Billet valide", at: Date.now(), name: r.name, avatar_url: r.avatar_url }
            : { tone: "warn", title: `${r.name} : déjà entré`, detail: `Billet déjà scanné à ${time}`, at: Date.now(), name: r.name, avatar_url: r.avatar_url };
        setResults((list) => [result, ...list].slice(0, 6));
        navigator.vibrate?.(r.result === "ok" ? 80 : [60, 60, 60]);
      } catch (e) {
        setResults((list) => [{ tone: "error" as const, title: "Billet refusé", detail: (e as Error).message, at: Date.now() }, ...list].slice(0, 6));
        navigator.vibrate?.([200, 80, 200]);
      } finally {
        busy.current = false;
      }
    },
    [id],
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
