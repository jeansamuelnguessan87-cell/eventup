import { useEffect } from "react";

// Keeps a piece of the page up to date without reloading: polls while the page is visible,
// refreshes at once when the user comes back to it, when the network returns, and when
// a push notification arrives (the service worker tells open pages).
export function useLive(load: () => unknown, everyMs: number) {
  useEffect(() => {
    const visible = () => document.visibilityState === "visible";
    const refresh = () => {
      if (visible()) load();
    };
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === "eventup-push") load();
    };
    load();
    const timer = setInterval(refresh, everyMs);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      navigator.serviceWorker?.removeEventListener("message", onMessage);
    };
  }, [load, everyMs]);
}
