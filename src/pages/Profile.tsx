import { Link, useNavigate } from "react-router";
import { useAuth } from "../auth";
import { Button, Icon, Page } from "../components/ui";
import { ROLE_LABEL } from "../lib";

export default function Profile() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;

  const links = [
    { to: "/tickets", label: "Mes billets", icon: "ticket" as const, show: true },
    { to: "/organizer", label: "Mes événements organisés", icon: "calendar" as const, show: user.role !== "student" },
    { to: "/admin", label: "Administration", icon: "shield" as const, show: user.role === "admin" },
  ];

  return (
    <Page>
      <h1 className="py-2 text-3xl font-black tracking-tight">Profil</h1>
      <div className="mt-4 flex items-center gap-4 rounded-3xl bg-card p-5">
        <div className="flex size-16 items-center justify-center rounded-full bg-accent text-2xl font-black">{user.name.charAt(0).toUpperCase()}</div>
        <div className="min-w-0">
          <p className="truncate text-xl font-extrabold">{user.name}</p>
          <p className="truncate text-sm text-muted">{user.email}</p>
          <span className="mt-1 inline-block rounded-full bg-accent-soft px-3 py-0.5 text-xs font-bold text-accent">{ROLE_LABEL[user.role]}</span>
        </div>
      </div>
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
