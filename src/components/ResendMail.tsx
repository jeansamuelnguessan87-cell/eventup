import { useEffect, useState } from "react";

const COOLDOWN = 60; // seconds between two sends (the API also limits to 3 per 15 minutes)

// Average wait + spam reminder + "resend" button with a countdown, for every screen waiting for an e-mail.
export function ResendMail({ onResend, justSent = false, compact = false }: { onResend: () => Promise<unknown>; justSent?: boolean; compact?: boolean }) {
  const [wait, setWait] = useState(justSent ? COOLDOWN : 0);
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const resend = async () => {
    setState("sending");
    setError(null);
    try {
      await onResend();
      setState("sent");
      setWait(COOLDOWN);
    } catch (e) {
      setState("idle");
      setError((e as Error).message);
    }
  };

  const label = state === "sending" ? "Envoi…" : wait > 0 ? `Renvoyer dans ${wait} s` : "Renvoyer l'e-mail";
  return (
    <div className={compact ? "w-full text-xs" : "mt-4 text-sm"}>
      <p className={compact ? "text-amber-100/80" : "text-muted"}>
        ⏱ En moyenne l'e-mail arrive en <strong className="text-white">moins d'une minute</strong> (parfois jusqu'à 5 min).
        Pas reçu ? Regarde dans les <strong className="text-white">spams</strong> et l'onglet Promotions.
      </p>
      <div className={`flex flex-wrap items-center gap-3 ${compact ? "mt-1" : "mt-3 justify-center"}`}>
        <button
          type="button"
          onClick={resend}
          disabled={state === "sending" || wait > 0}
          className={
            compact
              ? "font-bold text-amber-300 underline disabled:no-underline disabled:opacity-60"
              : "rounded-xl bg-raised px-4 py-2.5 font-bold text-white hover:bg-line disabled:opacity-60"
          }
        >
          {label}
        </button>
        {state === "sent" && <span className="font-bold text-emerald-400">E-mail renvoyé ✓</span>}
      </div>
      {error && <p className="mt-1 text-red-400">{error}</p>}
    </div>
  );
}
