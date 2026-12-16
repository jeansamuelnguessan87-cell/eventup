import { useEffect, useState } from "react";
import QRCode from "qrcode";

const APK_URL = "/downloads/EventUp.apk";
const APK_INFO = "Version 1.0.4 · 0,9 Mo · Android 7 et plus";

type Platform = "android" | "ios" | "desktop";

function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "ios";
  return "desktop";
}

// True when the page already runs inside the installed app (Android app or home-screen PWA).
function isInstalledApp() {
  return window.matchMedia("(display-mode: standalone)").matches || document.referrer.startsWith("android-app://");
}

export function AndroidLogo({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M17.6 9.48 19.44 6.3a.38.38 0 0 0-.66-.38l-1.87 3.23A11.4 11.4 0 0 0 12 8.08c-1.76 0-3.4.39-4.9 1.07L5.22 5.92a.38.38 0 1 0-.66.38L6.4 9.48A10.8 10.8 0 0 0 1 18h22a10.8 10.8 0 0 0-5.4-8.52ZM7 15.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Zm10 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Z" />
    </svg>
  );
}

export function AppDownloadCard() {
  const [platform] = useState(detectPlatform);
  const [hidden] = useState(isInstalledApp);
  const [qr, setQr] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    if (platform !== "desktop" || hidden) return;
    QRCode.toDataURL(new URL(APK_URL, location.origin).href, { margin: 1, width: 240, color: { dark: "#000033", light: "#ffffff" } })
      .then(setQr)
      .catch(() => setQr(null));
  }, [platform, hidden]);

  if (hidden) return null;

  return (
    <section className="mt-4 overflow-hidden rounded-3xl bg-gradient-to-br from-violet/40 via-card to-card p-5 ring-1 ring-line">
      <div className="flex items-center gap-4">
        <img src="/icon-192.png" alt="" className="size-16 shrink-0 rounded-2xl shadow-lg shadow-black/40" />
        <div className="min-w-0">
          <p className="text-lg font-extrabold leading-tight">Télécharger notre app</p>
          <p className="mt-0.5 text-sm text-muted">Tes billets et les événements du campus, en un tap depuis l'écran d'accueil.</p>
        </div>
      </div>

      {platform === "ios" ? (
        <div className="mt-4 rounded-2xl bg-raised p-4 text-sm">
          <p className="font-bold">Sur iPhone, en 2 étapes :</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
            <li>Touche le bouton <strong className="text-white">Partager</strong> de Safari.</li>
            <li>Choisis <strong className="text-white">Sur l'écran d'accueil</strong>.</li>
          </ol>
        </div>
      ) : (
        <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-center">
          <div className="flex-1">
            <a
              href={APK_URL}
              download="EventUp.apk"
              onClick={() => setStarted(true)}
              className="flex w-full items-center justify-center gap-3 rounded-full bg-white px-5 py-3 font-bold text-ink transition hover:brightness-95 active:scale-[0.98]"
            >
              <AndroidLogo className="size-6 text-[#3ddc84]" />
              <span className="flex flex-col items-start leading-tight">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-ink/60">Télécharger pour</span>
                <span className="text-base">Android</span>
              </span>
            </a>
            <p className="mt-2 text-center text-xs text-muted">{APK_INFO}</p>
            {started && (
              <p className="mt-3 rounded-2xl bg-raised p-3 text-xs text-muted">
                Ouvre le fichier <strong className="text-white">EventUp.apk</strong> une fois téléchargé. Si Android le demande,
                autorise l'installation depuis ton navigateur.
              </p>
            )}
          </div>
          {platform === "desktop" && qr && (
            <div className="flex items-center gap-3 sm:flex-col sm:gap-1">
              <img src={qr} alt="QR code de téléchargement de l'app Android" className="size-24 rounded-xl" />
              <p className="text-xs text-muted sm:text-center">Scanne avec<br className="hidden sm:block" /> ton téléphone</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
