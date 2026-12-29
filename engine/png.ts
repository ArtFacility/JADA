// Writes PNG files. The browser's own writer changes colours of half transparent pixels, so we don't use it.
import { pack } from './file.ts';

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) {
    n = n & 1 ? 0xEDB88320 ^ n >>> 1 : n >>> 1;
  }
  return n;
});

export function crc(b: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < b.length; i++) {
    c = CRC[(c ^ b[i]!) & 255]! ^ c >>> 8;
  }
  return ~c >>> 0;
}

export function chunk(type: string, data: Uint8Array): Uint8Array {
  const o = new Uint8Array(12 + data.length);
  const v = new DataView(o.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) {
    o[4 + i] = type.charCodeAt(i);
  }
  o.set(data, 8);
  v.setUint32(8 + data.length, crc(o.subarray(4, 8 + data.length)));
  return o;
}

export function joined(l: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const o = new Uint8Array(l.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of l) {
    o.set(b, at);
    at += b.length;
  }
  return o;
}

export const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
export type Shape = 'rgba' | 'grey' | 'rgb';

export function header(w: number, h: number, shape: Shape): Uint8Array {
  const b = new Uint8Array(13);
  const v = new DataView(b.buffer);
  v.setUint32(0, w);
  v.setUint32(4, h);
  b[8] = 8;
  b[9] = { rgba: 6, grey: 0, rgb: 2 }[shape];
  return chunk('IHDR', b);
}

export const SIZE = { rgba: 4, grey: 1, rgb: 3 };

/** The rows, each with its filter byte, packed. */
export function rows(px: Uint8Array | Uint8ClampedArray, w: number, h: number, shape: Shape): Promise<Uint8Array> {
  const n = w * SIZE[shape];
  const raw = new Uint8Array((n + 1) * h);
  for (let y = 0; y < h; y++) {
    raw.set(px.subarray(y * n, y * n + n), y * (n + 1) + 1);
  }
  return pack(raw);
}

export async function png(
  px: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
  shape: Shape = 'rgba',
): Promise<Uint8Array<ArrayBuffer>> {
  return joined([
    SIGNATURE,
    header(w, h, shape),
    chunk('IDAT', await rows(px, w, h, shape)),
    chunk('IEND', new Uint8Array()),
  ]);
}

/** An animated PNG: every picture whole, each for its time in milliseconds. times: how often it plays, 0 for ever. */
export async function apng(
  l: readonly { px: Uint8Array; ms: number }[],
  w: number,
  h: number,
  times: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const u32 = (...n: number[]) => {
    const b = new Uint8Array(n.length * 4);
    const v = new DataView(b.buffer);
    n.forEach((x, i) => v.setUint32(i * 4, x));
    return b;
  };
  const out = [SIGNATURE, header(w, h, 'rgba'), chunk('acTL', u32(l.length, times))];
  let seq = 0;
  for (const [i, s] of l.entries()) {
    const c = joined([u32(seq++, w, h, 0, 0), new Uint8Array(6)]);
    const v = new DataView(c.buffer);
    v.setUint16(20, Math.max(1, Math.min(65535, Math.round(s.ms))));
    v.setUint16(22, 1000); /* dispose: nothing, blend: replace */
    out.push(chunk('fcTL', c));
    const d = await rows(s.px, w, h, 'rgba');
    out.push(i ? chunk('fdAT', joined([u32(seq++), d])) : chunk('IDAT', d));
  }
  return joined([...out, chunk('IEND', new Uint8Array())]);
}
