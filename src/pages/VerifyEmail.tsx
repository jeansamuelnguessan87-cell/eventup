import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { ResendMail } from "../components/ResendMail";
import { api } from "../lib";
import { useAuth } from "../auth";
import { Button, Icon, Page, Spinner } from "../components/ui";

// Opened from the link in the confirmation e-mail.
export default function VerifyEmail() {
  const [params] = useSearchParams();
  const { user, refresh } = useAuth();
  const [state, setState] = useState<{ ok: boolean; message?: string } | null>(null);
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return; // the token is single-use: never post it twice (React StrictMode runs effects twice)
    sent.current = true;
    api("/auth/verify-email", { method: "POST", body: { token: params.get("token") ?? "" } })
      .then(async () => {
        await refresh();
        setState({ ok: true });
      })
      .catch((err: Error) => setState({ ok: false, message: err.message }));
  }, [params, refresh]);

  if (!state) return <Spinner />;
  return (
    <Page className="flex min-h-[70vh] flex-col items-center justify-center text-center">
      <div className={`mb-4 grid size-16 place-items-center rounded-full ${state.ok ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"}`}>
        <Icon name={state.ok ? "check" : "close"} className="size-8" />
      </div>
      <h1 className="text-2xl font-black">{state.ok ? "Adresse confirmée" : "Lien non valide"}</h1>
      <p className="mt-2 max-w-sm text-sm text-muted">
        {state.ok ? "Tu peux maintenant t'inscrire aux événements." : state.message}
      </p>
      {!state.ok && user && !user.email_verified && (
        <div className="max-w-sm">
          <ResendMail onResend={() => api("/auth/resend-verification", { method: "POST" })} />
        </div>
      )}
      <Link to={state.ok ? "/" : "/profile"} className="mt-6">
        <Button>{state.ok ? "Découvrir les événements" : "Aller à mon profil"}</Button>
      </Link>
    </Page>
  );
}

// Shown on every page while the signed-in user has not confirmed their address.
export function VerifyEmailBanner() {
  const { user } = useAuth();
  const { pathname } = useLocation();

  if (!user || user.email_verified || pathname === "/verify-email") return null;

  return (
    <div className="border-b border-amber-400/30 bg-amber-400/10 px-4 py-2.5 text-sm">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-3 gap-y-1">
        <p className="flex-1 text-amber-100">
          Confirme ton adresse <strong className="break-all">{user.email}</strong> avec le lien reçu par e-mail pour t'inscrire aux événements.
        </p>
        <ResendMail compact onResend={() => api("/auth/resend-verification", { method: "POST" })} />
      </div>
    </div>
  );
}
