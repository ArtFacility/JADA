// A picture of slot numbers, cut into tiles of 256 by 256. Tiles are never changed once they are part of a picture:
// whoever edits makes a copy. So older states share everything that stayed the same, and undo costs only what changed.
export const T = 256;
export const AREA = T * T;
export type Tile = Uint8Array;
export type Tiles = ReadonlyMap<number, Tile>;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const EMPTY: Tiles = new Map();
export const key = (tx: number, ty: number) => ty << 8 | tx;
export const keyX = (k: number) => k & 255;
export const keyY = (k: number) => k >> 8;

const words = (t: Tile) => new Uint32Array(t.buffer, t.byteOffset, t.length >> 2);

export function blank(t: Tile): boolean {
  const w = words(t);
  for (let i = 0; i < w.length; i++) {
    if (w[i]) return false;
  }
  return true;
}

export function same(a: Tile, b: Tile): boolean {
  if (a === b) return true;
  const v = words(a);
  const w = words(b);
  for (let i = 0; i < w.length; i++) {
    if (v[i] !== w[i]) return false;
  }
  return true;
}

export function sameTiles(a: Tiles, b: Tiles): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [k, t] of a) {
    const u = b.get(k);
    if (!u || !same(t, u)) return false;
  }
  return true;
}

export function pixel(t: Tiles, x: number, y: number): number {
  if (x < 0 || y < 0) return 0;
  const tile = t.get(key(x >> 8, y >> 8));
  return tile ? tile[(y & 255) << 8 | x & 255]! : 0;
}

/** The smallest box around everything that is painted, or null. */
export function bounds(tiles: Tiles): Box | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (const [k, t] of tiles) {
    const ox = keyX(k) << 8;
    const oy = keyY(k) << 8;
    if (ox >= x0 && ox + T - 1 <= x1 && oy >= y0 && oy + T - 1 <= y1) continue;
    for (let y = 0; y < T; y++) {
      const r = y << 8;
      let a = 0;
      while (a < T && !t[r + a]) a++;
      if (a === T) continue;
      let b = T - 1;
      while (!t[r + b]) b--;
      if (ox + a < x0) x0 = ox + a;
      if (ox + b > x1) x1 = ox + b;
      if (oy + y < y0) y0 = oy + y;
      if (oy + y > y1) y1 = oy + y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Copies a box out as one flat array. What lies outside is 0. */
export function read(tiles: Tiles, b: Box, out = new Uint8Array(b.w * b.h)): Uint8Array {
  for (let ty = Math.max(0, b.y >> 8); ty <= (b.y + b.h - 1) >> 8; ty++) {
    for (let tx = Math.max(0, b.x >> 8); tx <= (b.x + b.w - 1) >> 8; tx++) {
      const t = tiles.get(key(tx, ty));
      if (!t) continue;
      const x0 = Math.max(b.x, tx << 8);
      const x1 = Math.min(b.x + b.w, tx + 1 << 8);
      const y1 = Math.min(b.y + b.h, ty + 1 << 8);
      for (let y = Math.max(b.y, ty << 8); y < y1; y++) {
        const s = (y & 255) << 8 | x0 & 255;
        out.set(t.subarray(s, s + x1 - x0), (y - b.y) * b.w + x0 - b.x);
      }
    }
  }
  return out;
}

/** Tiles from a flat array that is put down at b, cut off at a canvas of w by h. */
export function tilesOf(px: Uint8Array, b: Box, w: number, h: number): Tiles {
  const out = new Map<number, Tile>();
  const X0 = Math.max(0, b.x);
  const Y0 = Math.max(0, b.y);
  const X1 = Math.min(w, b.x + b.w);
  const Y1 = Math.min(h, b.y + b.h);
  if (X1 <= X0 || Y1 <= Y0) return out;

  for (let ty = Y0 >> 8; ty <= (Y1 - 1) >> 8; ty++) {
    for (let tx = X0 >> 8; tx <= (X1 - 1) >> 8; tx++) {
      const t = new Uint8Array(AREA);
      const x0 = Math.max(X0, tx << 8);
      const x1 = Math.min(X1, tx + 1 << 8);
      const y1 = Math.min(Y1, ty + 1 << 8);
      for (let y = Math.max(Y0, ty << 8); y < y1; y++) {
        const s = (y - b.y) * b.w + x0 - b.x;
        t.set(px.subarray(s, s + x1 - x0), (y & 255) << 8 | x0 & 255);
      }
      if (!blank(t)) out.set(key(tx, ty), t);
    }
  }
  return out;
}

/** Every pixel through a table. Tiles that stay the same stay the same object. */
export function mapped(tiles: Tiles, table: Uint8Array): Tiles {
  const out = new Map<number, Tile>();
  let changed = false;
  for (const [k, t] of tiles) {
    let i = 0;
    while (i < AREA && table[t[i]!] === t[i]) i++;
    if (i === AREA) {
      out.set(k, t);
      continue;
    }
    changed = true;
    const n = t.slice();
    for (; i < AREA; i++) {
      n[i] = table[n[i]!]!;
    }
    if (!blank(n)) out.set(k, n);
  }
  return changed ? out : tiles;
}

/** How many pixels each slot has. */
export function count(tiles: Tiles, into = new Float64Array(256)): Float64Array {
  const n = new Uint32Array(256);
  for (const t of tiles.values()) {
    for (let i = 0; i < AREA; i++) {
      n[t[i]!]!++;
    }
  }
  for (let i = 1; i < 256; i++) {
    into[i]! += n[i]!;
  }
  return into;
}
