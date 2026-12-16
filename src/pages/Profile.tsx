import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useAuth } from "../auth";
import { Button, ErrorNote, Icon, Page } from "../components/ui";
import { api, ROLE_LABEL } from "../lib";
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
        <div className="flex size-16 items-center justify-center rounded-full bg-violet text-2xl font-black">{user.name.charAt(0).toUpperCase()}</div>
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
      <Button variant="danger" className="mt-6 w-full" onClick={async () => { await logout(); navigate("/"); }}>
        Se déconnecter
      </Button>
    </Page>
  );
}
