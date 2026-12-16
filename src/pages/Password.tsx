import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api } from "../lib";
import { useAuth } from "../auth";
import { Button, ErrorNote, Field, Icon, inputClass } from "../components/ui";
import { AuthShell } from "./Auth";
import { ResendMail } from "../components/ResendMail";

export function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/forgot-password", { method: "POST", body: { email } });
      setSent(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Mot de passe oublié" subtitle="On vous envoie un lien pour en choisir un nouveau.">
      {sent ? (
        <div className="rounded-3xl bg-card p-5 text-center">
          <div className="mx-auto mb-3 grid size-12 place-items-center rounded-full bg-emerald-500/15 text-emerald-400">
            <Icon name="check" className="size-6" />
          </div>
          <p className="font-bold">Vérifiez votre boîte mail</p>
          <p className="mt-1 text-sm text-muted">
            Si un compte existe pour <strong className="break-all text-white">{email}</strong>, un lien valable 1 heure vient d'être envoyé.
          </p>
          <ResendMail justSent onResend={() => api("/auth/forgot-password", { method: "POST", body: { email } })} />
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field label="E-mail du compte">
            <input className={inputClass} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <ErrorNote message={error} />
          <Button type="submit" loading={busy}>Envoyer le lien</Button>
        </form>
      )}
      <p className="mt-5 text-center text-sm text-muted">
        <Link to="/login" className="font-bold text-accent">Retour à la connexion</Link>
      </p>
    </AuthShell>
  );
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return setError("Les deux mots de passe ne correspondent pas");
    setBusy(true);
    setError(null);
    try {
      await api("/auth/reset-password", { method: "POST", body: { token: params.get("token") ?? "", password } });
      await refresh();
      navigate("/", { replace: true });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Nouveau mot de passe" subtitle="Choisissez-en un que vous n'utilisez nulle part ailleurs.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Nouveau mot de passe" hint="8 caractères minimum">
          <input className={inputClass} type="password" autoComplete="new-password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Confirmer">
          <input className={inputClass} type="password" autoComplete="new-password" required minLength={8} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        <ErrorNote message={error} />
        <Button type="submit" loading={busy}>Changer mon mot de passe</Button>
      </form>
      <p className="mt-5 text-center text-sm text-muted">
        Lien expiré ? <Link to="/forgot-password" className="font-bold text-accent">Refaire une demande</Link>
      </p>
    </AuthShell>
  );
}
