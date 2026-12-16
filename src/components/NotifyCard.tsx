import { useEffect, useState } from "react";
import { currentSubscription, enablePush, pushKey, pushSupported } from "../push";
import { isIosBrowser } from "../platform";
import { IosSteps } from "./IosInstall";
import { Button, Icon } from "./ui";

// Invites the user to turn on phone notifications (ticket scanned at the entrance...).
export function NotifyCard() {
  const [state, setState] = useState<"hidden" | "off" | "denied" | "busy" | "on" | "ios">("hidden");
  const [error, setError] = useState<string | null>(null);
  const [steps, setSteps] = useState(false);

  useEffect(() => {
    // On iPhone, Safari only allows notifications for the app added to the home screen.
    if (isIosBrowser()) return setState("ios");
    if (!pushSupported()) return;
    (async () => {
      if (!(await pushKey())) return; // not set up on the server
      if (Notification.permission === "denied") return setState("denied");
      setState(Notification.permission === "granted" && (await currentSubscription()) ? "hidden" : "off");
    })();
  }, []);

  if (state === "hidden") return null;
  if (state === "ios") {
    return (
      <div className="rounded-3xl bg-card p-4">
        <p className="font-extrabold">🔔 Notifications sur iPhone</p>
        <p className="mt-1 text-sm text-muted">
          Sur iPhone, les notifications marchent seulement avec l'app installée sur l'écran d'accueil (iOS 16.4 ou plus récent).
          Ensuite, ouvre EventUp depuis l'écran d'accueil et active-les ici.
        </p>
        {steps ? (
          <div className="mt-3"><IosSteps /></div>
        ) : (
          <Button variant="ghost" className="mt-3 w-full" onClick={() => setSteps(true)}>Installer l'app (3 étapes)</Button>
        )}
      </div>
    );
  }
  if (state === "on") {
    return <p className="flex items-center gap-2 rounded-3xl bg-emerald-500/10 px-4 py-3 text-sm font-semibold text-emerald-400"><Icon name="check" className="size-4" />Notifications activées</p>;
  }
  if (state === "denied") {
    return <p className="rounded-3xl bg-card px-4 py-3 text-xs text-muted">Notifications bloquées : autorisez-les pour EventUp dans les réglages du téléphone pour être prévenu quand votre billet est validé.</p>;
  }
  return (
    <div className="rounded-3xl bg-card p-4">
      <p className="font-extrabold">🔔 Active les notifications</p>
      <p className="mt-1 text-sm text-muted">Sois prévenu sur ton téléphone quand ton billet est validé à l'entrée.</p>
      <Button
        className="mt-3 w-full"
        loading={state === "busy"}
        onClick={async () => {
          setState("busy");
          setError(null);
          try {
            await enablePush();
            setState("on");
          } catch (e) {
            setError((e as Error).message);
            setState(Notification.permission === "denied" ? "denied" : "off");
          }
        }}
      >
        Activer les notifications
      </Button>
      {error && <p className="mt-2 text-xs text-red-400">{error}</p>}
    </div>
  );
}
