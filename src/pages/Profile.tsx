import { useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { useAuth } from "../auth";
import { Avatar, Button, ErrorNote, Field, Icon, inputClass, Page } from "../components/ui";
import { api, ROLE_LABEL, uploadImage } from "../lib";
import { AppDownloadCard } from "../components/AppDownload";

export default function Profile() {
  const { user, setUser, logout } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!user) return null;

  const links = [
    { to: "/tickets", label: "Mes billets", icon: "ticket" as const, show: true },
    { to: "/organizer", label: "Mes événements organisés", icon: "calendar" as const, show: user.role !== "student" },
    { to: "/admin", label: "Administration", icon: "shield" as const, show: user.role === "admin" },
  ];

  const requestOrganizer = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/me/organizer-request", { method: "POST" });
      setUser({ ...user, organizer_request: "pending" });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page>
      <h1 className="py-2 text-3xl font-black tracking-tight">Profil</h1>
      <div className="mt-4 flex items-center gap-4 rounded-3xl bg-card p-5">
        <ProfilePhoto />
        <div className="min-w-0">
          <p className="truncate text-xl font-extrabold">{user.name}</p>
          <p className="truncate text-sm text-muted">{user.email}</p>
          <span className="mt-1 inline-block rounded-full bg-accent-soft px-3 py-0.5 text-xs font-bold text-accent">{ROLE_LABEL[user.role]}</span>
        </div>
      </div>

      {user.role === "student" && (
        <div className="mt-4 rounded-3xl bg-card p-5">
          <p className="font-extrabold">Vous organisez des événements ?</p>
          {user.organizer_request === "pending" ? (
            <p className="mt-2 flex items-center gap-2 text-sm font-semibold text-amber-400">
              <Icon name="clock" className="size-4" />
              Demande envoyée : en attente de validation par l'administration.
            </p>
          ) : (
            <>
              <p className="mt-1 text-sm text-muted">
                {user.organizer_request === "rejected"
                  ? "Votre dernière demande a été refusée. Vous pouvez en refaire une."
                  : "BDE, association, club : demandez le statut organisateur pour publier vos événements."}
              </p>
              <Button variant="ghost" className="mt-3" loading={busy} onClick={requestOrganizer}>
                Demander le statut organisateur
              </Button>
            </>
          )}
          <div className="mt-3"><ErrorNote message={error} /></div>
        </div>
      )}

      <AppDownloadCard />

      <div className="mt-4 flex flex-col overflow-hidden rounded-3xl bg-card">
        {links.filter((l) => l.show).map((l) => (
          <Link key={l.to} to={l.to} className="flex items-center gap-3 border-b border-line px-5 py-4 font-semibold last:border-0 hover:bg-raised">
            <Icon name={l.icon} className="size-5 text-muted" />
            {l.label}
          </Link>
        ))}
      </div>
      <AccountSettings />

      <Button variant="danger" className="mt-6 w-full" onClick={async () => { await logout(); navigate("/"); }}>
        Se déconnecter
      </Button>
    </Page>
  );
}

type Panel = "name" | "password" | "twofa" | "delete" | null;

// Edit name, change password, delete one's own account (GDPR).
function AccountSettings() {
  const { user, setUser } = useAuth();
  const navigate = useNavigate();
  const [panel, setPanel] = useState<Panel>(null);
  const [name, setName] = useState(user?.name ?? "");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (!user) return null;

  const open = (p: Panel) => {
    setPanel(panel === p ? null : p);
    setError(null);
    setDone(null);
    setCurrent("");
    setNext("");
  };

  const run = async (e: FormEvent, action: () => Promise<void>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const rows: { key: Exclude<Panel, null>; label: string; icon: "edit" | "shield" | "close" | "check"; danger?: boolean; badge?: string }[] = [
    { key: "name", label: "Modifier mon nom", icon: "edit" },
    { key: "password", label: "Changer mon mot de passe", icon: "shield" },
    { key: "twofa", label: "Double authentification", icon: "check", badge: user.two_factor ? "Activée" : "Désactivée" },
    ...(user.role === "admin" ? [] : [{ key: "delete" as const, label: "Supprimer mon compte", icon: "close" as const, danger: true }]),
  ];

  return (
    <div className="mt-4 overflow-hidden rounded-3xl bg-card">
      <p className="px-5 pt-4 text-xs font-bold uppercase tracking-wider text-muted">Mon compte</p>
      {rows.map((r) => (
        <div key={r.key} className="border-b border-line last:border-0">
          <button
            onClick={() => open(r.key)}
            className={`flex w-full items-center gap-3 px-5 py-4 text-left font-semibold hover:bg-raised ${r.danger ? "text-red-400" : ""}`}
            aria-expanded={panel === r.key}
          >
            <Icon name={r.icon} className={`size-5 ${r.danger ? "" : "text-muted"}`} />
            <span className="flex-1">{r.label}</span>
            {r.badge && (
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${user.two_factor ? "bg-emerald-500/15 text-emerald-400" : "bg-raised text-muted"}`}>{r.badge}</span>
            )}
          </button>
          {panel === r.key && (
            <div className="px-5 pb-5">
              {r.key === "name" && (
                <form
                  className="flex flex-col gap-3"
                  onSubmit={(e) =>
                    run(e, async () => {
                      const res = await api<{ name: string }>("/me", { method: "PUT", body: { name } });
                      setUser({ ...user, name: res.name });
                      setDone("Nom mis à jour");
                    })
                  }
                >
                  <input className={inputClass} required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} aria-label="Nom" />
                  <Button type="submit" loading={busy}>Enregistrer</Button>
                </form>
              )}
              {r.key === "password" && (
                <form
                  className="flex flex-col gap-3"
                  onSubmit={(e) =>
                    run(e, async () => {
                      await api("/me/password", { method: "PUT", body: { current_password: current, new_password: next } });
                      setCurrent("");
                      setNext("");
                      setDone("Mot de passe changé. Vos autres appareils sont déconnectés.");
                    })
                  }
                >
                  <Field label="Mot de passe actuel">
                    <input className={inputClass} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
                  </Field>
                  <Field label="Nouveau mot de passe" hint="8 caractères minimum">
                    <input className={inputClass} type="password" autoComplete="new-password" required minLength={8} value={next} onChange={(e) => setNext(e.target.value)} />
                  </Field>
                  <Button type="submit" loading={busy}>Changer le mot de passe</Button>
                </form>
              )}
              {r.key === "twofa" && (
                <form
                  className="flex flex-col gap-3"
                  onSubmit={(e) =>
                    run(e, async () => {
                      const res = await api<{ two_factor: boolean }>("/me/two-factor", { method: "PUT", body: { enabled: !user.two_factor, password: current } });
                      setUser({ ...user, two_factor: res.two_factor });
                      setCurrent("");
                      setDone(res.two_factor ? "Double authentification activée" : "Double authentification désactivée");
                    })
                  }
                >
                  <p className="text-sm text-muted">
                    {user.two_factor
                      ? "À chaque connexion, un code à 6 chiffres est envoyé à votre adresse e-mail après le mot de passe."
                      : "Protégez votre compte : après le mot de passe, un code à 6 chiffres vous sera envoyé par e-mail à chaque connexion (en moyenne en moins d'une minute)."}
                  </p>
                  <Field label="Mot de passe pour confirmer">
                    <input className={inputClass} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
                  </Field>
                  <Button type="submit" variant={user.two_factor ? "ghost" : "primary"} loading={busy}>
                    {user.two_factor ? "Désactiver" : "Activer la double authentification"}
                  </Button>
                </form>
              )}
              {r.key === "delete" && (
                <form
                  className="flex flex-col gap-3"
                  onSubmit={(e) =>
                    run(e, async () => {
                      if (!confirm("Supprimer définitivement votre compte, vos billets et vos favoris ? C'est irréversible.")) return;
                      await api("/me", { method: "DELETE", body: { password: current } });
                      setUser(null);
                      navigate("/", { replace: true });
                    })
                  }
                >
                  <p className="text-sm text-muted">
                    Vos billets, vos favoris et vos données sont effacés définitivement. Vos places libérées passent à la liste d'attente.
                  </p>
                  <Field label="Mot de passe pour confirmer">
                    <input className={inputClass} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
                  </Field>
                  <Button type="submit" variant="danger" loading={busy}>Supprimer mon compte</Button>
                </form>
              )}
              <div className="mt-3">
                <ErrorNote message={error} />
                {done && <p className="text-sm font-semibold text-emerald-400">{done}</p>}
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// Profile photo: shown to the organizer when the ticket is scanned at the entrance.
function ProfilePhoto() {
  const { user, setUser } = useAuth();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!user) return null;

  const save = async (avatar_url: string | null) => {
    const res = await api<{ avatar_url: string | null }>("/me/avatar", { method: "PUT", body: { avatar_url } });
    setUser({ ...user, avatar_url: res.avatar_url });
  };

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await save(await uploadImage(file, 512));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div className="flex shrink-0 flex-col items-center gap-1">
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="relative rounded-full"
        aria-label={user.avatar_url ? "Changer ma photo de profil" : "Ajouter une photo de profil"}
      >
        <Avatar name={user.name} url={user.avatar_url} className="size-16 text-2xl" />
        <span className="absolute -bottom-1 -right-1 grid size-7 place-items-center rounded-full border-2 border-card bg-accent text-white">
          {busy ? <span className="size-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" /> : <Icon name="image" className="size-3.5" />}
        </span>
      </button>
      {user.avatar_url && !busy && (
        <button type="button" onClick={() => save(null).catch((e) => setError((e as Error).message))} className="text-[11px] font-semibold text-muted">
          Retirer
        </button>
      )}
      <input ref={input} type="file" accept="image/*" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      {error && <p className="max-w-24 text-center text-[11px] text-red-400">{error}</p>}
    </div>
  );
}
