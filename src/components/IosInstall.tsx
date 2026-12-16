import { useState } from "react";
import { useLocation } from "react-router";
import { isIosBrowser } from "../platform";

// Safari's "Share" icon (square with an arrow), as on the iPhone.
export function ShareIcon({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3v12M8 7l4-4 4 4" />
      <path d="M8 10H6a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-2" />
    </svg>
  );
}

// "Add to Home Screen" icon (square with a plus).
export function AddIcon({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M12 8v8M8 12h8" />
    </svg>
  );
}

const Step = ({ n, children }: { n: number; children: React.ReactNode }) => (
  <li className="flex items-center gap-3">
    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-white text-xs font-black text-ink">{n}</span>
    <span className="min-w-0 flex-1">{children}</span>
  </li>
);

const Key = ({ children }: { children: React.ReactNode }) => (
  <span className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-1.5 py-0.5 align-middle font-bold text-white">{children}</span>
);

// The 3 steps to install EventUp on an iPhone from Safari.
export function IosSteps() {
  return (
    <ol className="flex flex-col gap-3 text-sm text-muted">
      <Step n={1}>Touche <Key><ShareIcon className="size-4" />Partager</Key> en bas de Safari (en haut sur iPad).</Step>
      <Step n={2}>Fais défiler et choisis <Key><AddIcon className="size-4" />Sur l'écran d'accueil</Key>.</Step>
      <Step n={3}>Touche <Key>Ajouter</Key> en haut à droite, puis ouvre EventUp depuis l'écran d'accueil.</Step>
    </ol>
  );
}

const DISMISS_KEY = "eventup-ios-install-dismissed";
const DISMISS_DAYS = 7;

// First visits on an iPhone browser: suggests installing the app (until closed, then again a week later).
export function IosInstallBanner() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [show, setShow] = useState(() => {
    if (!isIosBrowser()) return false;
    const at = Number(localStorage.getItem(DISMISS_KEY) ?? 0);
    return Date.now() - at > DISMISS_DAYS * 86_400_000;
  });
  // Not over the ticket page opened by a QR code or the scanner.
  if (!show || pathname.startsWith("/t/") || pathname.endsWith("/scan")) return null;

  const close = () => {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
    setShow(false);
  };

  return (
    <div className="fixed inset-x-3 z-40 mx-auto max-w-md rounded-3xl border border-line bg-card/95 p-4 shadow-2xl shadow-black/60 backdrop-blur-xl" style={{ bottom: "calc(env(safe-area-inset-bottom) + 76px)" }} role="dialog" aria-label="Installer EventUp sur l'iPhone">
      <div className="flex items-center gap-3">
        <img src="/icon-192.png" alt="" className="size-11 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1">
          <p className="font-extrabold leading-tight">Installe EventUp sur ton iPhone</p>
          <p className="text-xs text-muted">En plein écran, avec les notifications. Gratuit, sans App Store.</p>
        </div>
        <button onClick={close} className="grid size-8 shrink-0 place-items-center rounded-full bg-raised text-muted" aria-label="Fermer">✕</button>
      </div>
      {open ? (
        <div className="mt-4">
          <IosSteps />
        </div>
      ) : (
        <button onClick={() => setOpen(true)} className="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-white py-2.5 text-sm font-bold text-ink">
          <ShareIcon className="size-4" />Comment faire (3 étapes)
        </button>
      )}
    </div>
  );
}
