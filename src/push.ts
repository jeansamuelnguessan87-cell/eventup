import { api } from "./lib";

// Phone / browser notifications (Web Push). The server only wakes the service worker (public/sw.js),
// which fetches the text with the user's session.

export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function registration() {
  return (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register("/sw.js"));
}

export async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

// Public key of the server, or null when notifications are not set up on the server.
export async function pushKey() {
  return api<{ key: string }>("/push/key").then((r) => r.key, () => null);
}

export async function enablePush() {
  const key = await pushKey();
  if (!key) throw new Error("Notifications indisponibles pour le moment");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notifications refusées : autorisez-les dans les réglages du téléphone");
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const raw = Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw }));
  await api("/push/subscribe", { method: "POST", body: { endpoint: sub.endpoint } });
}

// After sign-in: this device now belongs to the signed-in user.
export async function syncPush() {
  if (!pushSupported() || Notification.permission !== "granted") return;
  const sub = await currentSubscription();
  if (sub) await api("/push/subscribe", { method: "POST", body: { endpoint: sub.endpoint } }).catch(() => {});
}

// Before sign-out: stop sending this user's notifications to this device.
export async function forgetPushDevice() {
  const sub = await currentSubscription().catch(() => null);
  if (sub) await api("/push/subscribe", { method: "DELETE", body: { endpoint: sub.endpoint } }).catch(() => {});
}
