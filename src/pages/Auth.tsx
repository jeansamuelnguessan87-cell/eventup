import { useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { useAuth } from "../auth";
import { Button, ErrorNote, Field, Logo, Page, inputClass } from "../components/ui";
import { ResendMail } from "../components/ResendMail";
import { api, type Role, type User } from "../lib";

// One-tap demo logins, local development only: the production build drops this block,
// so no password ships in the public JavaScript.
const DEMO = import.meta.env.DEV
  ? {
      password: "eventup2026",
      accounts: [
        { label: "Étudiant", email: "etudiant@eventup.test" },
        { label: "Organisateur", email: "orga@eventup.test" },
        { label: "Admin", email: "admin@eventup.test" },
      ],
    }
  : null;

function useAfterLogin() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { setUser } = useAuth();
  const next = params.get("next");
  return (user: User) => {
    setUser(user);
    const fallback =
      user.role === "admin" ? "/admin" : user.role === "organizer" ? "/organizer" : user.organizer_request === "pending" ? "/profile" : "/";
    navigate(next && next.startsWith("/") && !next.startsWith("//") ? next : fallback, { replace: true });
  };
}

export function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <Page className="max-w-md">
      <div className="py-6 text-center">
        <Logo className="text-4xl" />
      </div>
      <h1 className="text-3xl font-black tracking-tight">{title}</h1>
      <p className="mt-1 text-muted">{subtitle}</p>
      <div className="mt-6">{children}</div>
    </Page>
  );
}

export function Login() {
  const { user } = useAuth();
  const done = useAfterLogin();
  const [params] = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [step2, setStep2] = useState<{ challenge: string; email_hint: string } | null>(null);

  if (user && !busy) return <Navigate to="/profile" replace />;
  if (step2) return <CodeStep {...step2} onDone={done} onRestart={() => { setStep2(null); setPassword(""); }} />;

  const login = async (mail: string, pass: string, key: string) => {
    setBusy(key);
    setError(null);
    try {
      const r = await api<{ user: User } | { two_factor: true; challenge: string; email_hint: string }>("/auth/login", {
        method: "POST",
        body: { email: mail, password: pass },
      });
      if ("user" in r) return done(r.user);
      setStep2({ challenge: r.challenge, email_hint: r.email_hint });
      setBusy(null);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    login(email, password, "form");
  };

  return (
    <AuthShell title="Connexion" subtitle="Retrouvez vos billets et vos événements.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="E-mail">
          <input className={inputClass} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Mot de passe">
          <input className={inputClass} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Link to="/forgot-password" className="-mt-2 self-end text-xs font-semibold text-muted underline">Mot de passe oublié ?</Link>
        <ErrorNote message={error} />
        <Button type="submit" loading={busy === "form"}>Se connecter</Button>
      </form>
      <p className="mt-5 text-center text-sm text-muted">
        Pas encore de compte ?{" "}
        <Link to={`/signup${params.get("next") ? `?next=${encodeURIComponent(params.get("next")!)}` : ""}`} className="font-bold text-accent">
          Créer un compte
        </Link>
      </p>

      {DEMO && (
        <div className="mt-10 rounded-3xl border border-line p-4">
          <p className="text-xs font-bold uppercase tracking-wider text-muted">Comptes de démo (local)</p>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {DEMO.accounts.map((a) => (
              <Button key={a.email} variant="ghost" className="px-2" loading={busy === a.email} onClick={() => login(a.email, DEMO.password, a.email)}>
                {a.label}
              </Button>
            ))}
          </div>
        </div>
      )}
    </AuthShell>
  );
}

// Second step of the login for accounts with two-step login: the 6-digit code sent by e-mail.
function CodeStep({ challenge, email_hint, onDone, onRestart }: { challenge: string; email_hint: string; onDone: (u: User) => void; onRestart: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ user: User }>("/auth/login/verify", { method: "POST", body: { challenge, code } });
      onDone(r.user);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Code de connexion" subtitle={`Double authentification : on vient d'envoyer un code à 6 chiffres à ${email_hint}.`}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Code reçu par e-mail" hint="Valable 10 minutes">
          <input
            className={`${inputClass} text-center font-mono text-2xl tracking-[0.5em]`}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            maxLength={7}
            required
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ""))}
          />
        </Field>
        <ErrorNote message={error} />
        <Button type="submit" loading={busy}>Valider</Button>
      </form>
      <ResendMail justSent onResend={() => api("/auth/login/resend", { method: "POST", body: { challenge } })} />
      <p className="mt-5 text-center text-sm text-muted">
        <button type="button" onClick={onRestart} className="font-bold text-accent">Recommencer la connexion</button>
      </p>
    </AuthShell>
  );
}

export function Signup() {
  const { user } = useAuth();
  const done = useAfterLogin();
  const [form, setForm] = useState({ name: "", email: "", password: "", role: "student" as Role });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (user && !busy) return <Navigate to="/profile" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ user: User }>("/auth/signup", { method: "POST", body: form });
      done(r.user);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Créer un compte" subtitle="Inscrivez-vous aux événements de votre campus en un geste.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2 rounded-full bg-card p-1">
          {(["student", "organizer"] as const).map((r) => (
            <button
              type="button"
              key={r}
              onClick={() => setForm({ ...form, role: r })}
              className={`rounded-full py-2.5 text-sm font-bold ${form.role === r ? "bg-white text-ink" : "text-muted"}`}
            >
              {r === "student" ? "Je participe" : "J'organise"}
            </button>
          ))}
        </div>
        {form.role === "organizer" && (
          <p className="rounded-2xl bg-accent-soft px-4 py-3 text-sm text-white/90">
            Votre compte sera créé tout de suite. La création d'événements sera activée dès qu'un administrateur aura validé votre demande.
          </p>
        )}
        <Field label={form.role === "organizer" ? "Nom (ou nom de l'asso)" : "Prénom et nom"}>
          <input className={inputClass} required minLength={2} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" />
        </Field>
        <Field label="E-mail">
          <input className={inputClass} type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="email" />
        </Field>
        <Field label="Mot de passe" hint="8 caractères minimum">
          <input className={inputClass} type="password" required minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" />
        </Field>
        <ErrorNote message={error} />
        <Button type="submit" loading={busy}>Créer mon compte</Button>
      </form>
      <p className="mt-5 text-center text-sm text-muted">
        Déjà inscrit ? <Link to="/login" className="font-bold text-accent">Se connecter</Link>
      </p>
    </AuthShell>
  );
}
