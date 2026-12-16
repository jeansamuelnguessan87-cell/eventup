// Minimal service worker: makes EventUp installable and keeps the app shell available offline.
// API calls always go to the network (live places and registrations).
const CACHE = "eventup-v3";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/", "/manifest.webmanifest", "/icon-192.png"])));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;

  // Pages: network first, fall back to the cached shell.
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match("/")));
    return;
  }
  // Hashed assets: cache first.
  event.respondWith(
    caches.match(request).then(
      (hit) =>
        hit ||
        fetch(request).then((res) => {
          if (res.ok && url.pathname.startsWith("/assets/")) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(request, copy));
          }
          return res;
        }),
    ),
  );
});

// Push: the message carries no text; fetch the user's recent notifications with their session.
self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let list = [];
      try {
        const res = await fetch("/api/me/notifications/pending", { credentials: "include", cache: "no-store" });
        if (res.ok) list = (await res.json()).notifications;
      } catch {
        // offline: generic message below
      }
      if (!list.length) list = [{ id: "new", title: "EventUp", body: "Du nouveau sur tes billets.", url: "/tickets" }];
      await Promise.all(
        list.map((n) => self.registration.showNotification(n.title, { body: n.body, icon: "/icon-192.png", tag: `eventup-${n.id}`, data: { url: n.url } })),
      );
      // Open pages refresh what they show (new question, answer, ticket...) right away.
      const windows = await self.clients.matchAll({ type: "window" });
      for (const w of windows) w.postMessage({ type: "eventup-push" });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) return open.navigate(url).then((w) => (w ?? open).focus());
      return self.clients.openWindow(url);
    }),
  );
});
