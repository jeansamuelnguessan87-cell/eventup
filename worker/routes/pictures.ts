// Picture uploads (event images, profile photos).
import { bodyLimit } from "hono/body-limit";
import { router, HttpError, idParam, requireUser, countAttempts, recordAttempts } from "../app";

export const routes = router();

// ---------- pictures ----------

export const MAX_IMAGE_BYTES = 1_500_000;
export const MAX_UPLOADS_PER_USER = 30;

// The type is read from the file's first bytes, never trusted from the request.
export function imageType(b: Uint8Array) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  const ascii = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

routes.post(
  "/uploads",
  bodyLimit({ maxSize: MAX_IMAGE_BYTES, onError: (c) => c.json({ error: "Image trop lourde (1,5 Mo maximum)" }, 413) }),
  async (c) => {
    const user = requireUser(c); // organizers for event photos, everyone for their profile photo
    const key = `upload:${user.id}`;
    if ((await countAttempts(c, key)) >= MAX_UPLOADS_PER_USER) throw new HttpError(429, "Trop d'images envoyées, réessayez dans 15 minutes");
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const type = imageType(bytes);
    if (!type) throw new HttpError(400, "Format non pris en charge (JPEG, PNG ou WebP)");
    await recordAttempts(c, key);
    const res = await c.env.DB.prepare("INSERT INTO images (content_type, data, uploaded_by) VALUES (?, ?, ?)")
      .bind(type, bytes, user.id).run();
    return c.json({ url: `/api/images/${res.meta.last_row_id}` }, 201);
  },
);

routes.get("/images/:id", async (c) => {
  const row = await c.env.DB.prepare("SELECT content_type, data FROM images WHERE id = ?").bind(idParam(c))
    .first<{ content_type: string; data: ArrayBuffer | number[] }>();
  if (!row) throw new HttpError(404, "Image introuvable");
  const data = row.data instanceof ArrayBuffer ? new Uint8Array(row.data) : Uint8Array.from(row.data);
  return c.body(data, 200, {
    "Content-Type": row.content_type,
    // Images never change once uploaded (a new photo gets a new id).
    "Cache-Control": "public, max-age=31536000, immutable",
    "Content-Security-Policy": "default-src 'none'",
  });
});
