// Prints a new VAPID private key (JSON Web Key) for push notifications.
// Production: node scripts/vapid-key.mjs | npx wrangler secret put VAPID_PRIVATE_KEY
const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
process.stdout.write(JSON.stringify({ kty, crv, x, y, d }));
