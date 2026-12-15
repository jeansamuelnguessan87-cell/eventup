// Generates the PWA icons (public/icon-192.png, icon-512.png, icon-maskable-512.png)
// without dependencies: draws an orange "E" on the dark brand background and encodes PNG by hand.
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const BG = [11, 11, 15];
const FG = [255, 90, 54];

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) {
    c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size, scale) {
  // "E" made of 4 rectangles inside a unit box, scaled to `scale` of the icon (smaller for maskable safe zone).
  const s = size * scale, ox = (size - s * 0.62) / 2, oy = (size - s * 0.8) / 2;
  const bar = s * 0.17;
  const rects = [
    [ox, oy, s * 0.17, s * 0.8], // stem
    [ox, oy, s * 0.62, bar], // top
    [ox, oy + s * 0.4 - bar / 2, s * 0.52, bar], // middle
    [ox, oy + s * 0.8 - bar, s * 0.62, bar], // bottom
  ];
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const inE = rects.some(([rx, ry, rw, rh]) => x >= rx && x < rx + rw && y >= ry && y < ry + rh);
      const [r, g, b] = inE ? FG : BG;
      const i = y * (size * 3 + 1) + 1 + x * 3;
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const out = (name, buf) => writeFileSync(new URL(`../public/${name}`, import.meta.url), buf);
out("icon-192.png", png(192, 0.6));
out("icon-512.png", png(512, 0.6));
out("icon-maskable-512.png", png(512, 0.45));
console.log("icons written to public/");
