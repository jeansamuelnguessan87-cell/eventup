// Web Push without payload: the push only wakes the service worker, which then fetches the
// notification text from /api/me/notifications/pending with the user's session.
// No payload means no message encryption, only the VAPID signature (ES256 JWT).

export type PushEnv = { VAPID_PRIVATE_KEY?: string; APP_URL?: string };

// Browser push services we accept subscriptions for (the worker POSTs to these URLs).
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /\.push\.apple\.com$/];

export function isPushEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 1000) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && PUSH_HOSTS.some((h) => h.test(url.hostname));
  } catch {
    return false;
  }
}

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));

let cached: { jwk: string; key: CryptoKey; publicKey: string } | null = null;

// VAPID_PRIVATE_KEY is the JSON Web Key of an ECDSA P-256 private key (scripts/vapid-key.mjs).
async function vapid(env: PushEnv) {
  if (!env.VAPID_PRIVATE_KEY) return null;
  if (cached?.jwk === env.VAPID_PRIVATE_KEY) return cached;
  const jwk = JSON.parse(env.VAPID_PRIVATE_KEY) as JsonWebKey;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const publicKey = b64url(new Uint8Array([4, ...fromB64url(jwk.x!), ...fromB64url(jwk.y!)]));
  cached = { jwk: env.VAPID_PRIVATE_KEY, key, publicKey };
  return cached;
}

export async function vapidPublicKey(env: PushEnv) {
  return (await vapid(env))?.publicKey ?? null;
}

// Sends an empty push. Returns the push service status (201 = accepted, 404/410 = subscription gone).
export async function sendPush(env: PushEnv, endpoint: string): Promise<number> {
  const v = await vapid(env);
  if (!v) return 0;
  const enc = new TextEncoder();
  const header = b64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: env.APP_URL ?? "https://eventup.albion-profit-scanner.workers.dev",
  })));
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, v.key, enc.encode(`${header}.${claims}`)));
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { TTL: "86400", Urgency: "high", "Content-Length": "0", Authorization: `vapid t=${header}.${claims}.${b64url(signature)}, k=${v.publicKey}` },
  });
  return res.status;
}
