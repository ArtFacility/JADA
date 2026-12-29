// Selections: pictures of 0 and 1. null means that nothing is selected, so everything may be painted.
import { Painter, polygon, solid, type Row } from './paint.ts';
import { AREA, bounds, EMPTY, key, read, T, tilesOf, type Box, type Tile, type Tiles } from './tiles.ts';

export type How = 'new' | 'add' | 'cut' | 'both';
const FULL = new Uint8Array(AREA).fill(1);

export function box(b: Box, w: number, h: number): Tiles {
  const x0 = Math.max(0, b.x);
  const y0 = Math.max(0, b.y);
  const x1 = Math.min(w, b.x + b.w);
  const y1 = Math.min(h, b.y + b.h);
  const out = new Map<number, Tile>();
  if (x1 <= x0 || y1 <= y0) return out;

  for (let ty = y0 >> 8; ty <= (y1 - 1) >> 8; ty++) {
    for (let tx = x0 >> 8; tx <= (x1 - 1) >> 8; tx++) {
      const l = Math.max(0, x0 - tx * T);
      const r = Math.min(T, x1 - tx * T);
      const t = Math.max(0, y0 - ty * T);
      const b2 = Math.min(T, y1 - ty * T);
      if (!l && !t && r === T && b2 === T) {
        out.set(key(tx, ty), FULL);
        continue;
      }
      const n = new Uint8Array(AREA);
      for (let y = t; y < b2; y++) {
        n.fill(1, y * T + l, y * T + r);
      }
      out.set(key(tx, ty), n);
    }
  }
  return out;
}

export function lasso(pts: readonly number[], w: number, h: number): Tiles {
  const out = new Map<number, Tile>();
  polygon(pts, (y, a, b) => {
    if (y < 0 || y >= h) return;
    a = Math.max(0, a);
    b = Math.min(w, b);
    for (let x = a; x < b;) {
      const tx = x >> 8;
      const e = Math.min(b, tx + 1 << 8);
      const k = key(tx, y >> 8);
      let t = out.get(k);
      if (!t) {
        t = new Uint8Array(AREA);
        out.set(k, t);
      }
      const r = (y & 255) << 8;
      t.fill(1, r + (x & 255), r + e - (tx << 8));
      x = e;
    }
  });
  return out;
}

/** The same on a texture that repeats: what goes out on one side comes in on the other. */
const over = (w: number, h: number, draw: (row: Row) => void): Tiles => {
  const p = new Painter(EMPTY, w, h, { map: solid(1), wrap: true });
  draw((y, a, b) => p.span(y, a, b));
  return p.done();
};

export const around = (b: Box, w: number, h: number): Tiles =>
  over(w, h, row => {
    for (let y = b.y; y < b.y + Math.min(h, b.h); y++) {
      row(y, b.x, b.x + b.w);
    }
  });

export const lassoIn = (pts: readonly number[], w: number, h: number, wrap: boolean): Tiles =>
  (wrap ? over(w, h, row => polygon(pts, row)) : lasso(pts, w, h));

export const ofMask = (m: Uint8Array, w: number, h: number) => tilesOf(m, { x: 0, y: 0, w, h }, w, h);

/** Everything that has one of these slots. */
export function ofSlots(t: Tiles, slots: ReadonlySet<number>, w: number, h: number): Tiles {
  const out = new Map<number, Tile>();
  const zero = slots.has(0);
  for (const [k] of zero ? box({ x: 0, y: 0, w, h }, w, h) : t) {
    const s = t.get(k);
    const n = new Uint8Array(AREA);
    let any = false;
    for (let i = 0; i < AREA; i++) {
      if (slots.has(s ? s[i]! : 0)) {
        n[i] = 1;
        any = true;
      }
    }
    if (any) out.set(k, n);
  }
  return zero ? join(out, box({ x: 0, y: 0, w, h }, w, h), 'both')! : out;
}

export function join(a: Tiles | null, b: Tiles, how: How): Tiles | null {
  if (how === 'new') return b.size ? b : null;
  if (!a) return how === 'cut' ? null : b.size ? b : null;
  const out = new Map<number, Tile>();
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const p = a.get(k);
    const q = b.get(k);
    if (how === 'add' && !(p && q)) {
      out.set(k, (p ?? q)!);
      continue;
    }
    if (how === 'cut' && !q) {
      out.set(k, p!);
      continue;
    }
    if (!p || !q) continue;
    const n = new Uint8Array(AREA);
    let any = false;
    for (let i = 0; i < AREA; i++) {
      if (how === 'add' ? p[i] || q[i] : how === 'cut' ? p[i] && !q[i] : p[i] && q[i]) {
        n[i] = 1;
        any = true;
      }
    }
    if (any) out.set(k, n);
  }
  return out.size ? out : null;
}

export const inverted = (a: Tiles | null, w: number, h: number): Tiles | null =>
  (a ? join(box({ x: 0, y: 0, w, h }, w, h), a, 'cut') : null);

/** Lines around a selection: x0, y0, x1, y1, and so on. Null if there are too many to be worth drawing. */
export function outline(sel: Tiles, most = 400000): Int32Array | null {
  const b = bounds(sel);
  if (!b) return new Int32Array();
  const g = { x: b.x - 1, y: b.y - 1, w: b.w + 2, h: b.h + 2 };
  const m = read(sel, g);
  const out: number[] = [];

  for (let y = 1; y < g.h; y++) {
    const r = y * g.w;
    for (let x = 1; x < g.w; x++) {
      if (m[r + x] !== m[r + x - g.w]) {
        const s = x;
        while (x < g.w && m[r + x] !== m[r + x - g.w]) x++;
        out.push(g.x + s, g.y + y, g.x + x, g.y + y);
        if (out.length > most) return null;
      }
    }
  }

  for (let x = 1; x < g.w; x++) {
    for (let y = 1, i = g.w + x; y < g.h; y++, i += g.w) {
      if (m[i] !== m[i - 1]) {
        const s = y;
        while (y < g.h && m[i] !== m[i - 1]) {
          y++;
          i += g.w;
        }
        out.push(g.x + x, g.y + s, g.x + x, g.y + y);
        if (out.length > most) return null;
      }
    }
  }
  return Int32Array.from(out);
}

/** A part of a picture that was taken out of it. */
export interface Piece {
  box: Box;
  px: Uint8Array;
}

export function lift(t: Tiles, sel: Tiles | null): Piece | null {
  const only = sel ? masked(t, sel) : t;
  const b = bounds(only);
  return b && { box: b, px: read(only, b) };
}

export function masked(t: Tiles, sel: Tiles): Tiles {
  const out = new Map<number, Tile>();
  for (const [k, s] of sel) {
    const p = t.get(k);
    if (!p) continue;
    if (s === FULL) {
      out.set(k, p);
      continue;
    }
    const n = p.slice();
    for (let i = 0; i < AREA; i++) {
      if (!s[i]) n[i] = 0;
    }
    out.set(k, n);
  }
  return out;
}

export function without(t: Tiles, sel: Tiles | null): Tiles {
  if (!sel) return EMPTY;
  const out = new Map(t);
  for (const [k, s] of sel) {
    const p = t.get(k);
    if (!p) continue;
    if (s === FULL) {
      out.delete(k);
      continue;
    }
    const n = p.slice();
    let any = false;
    for (let i = 0; i < AREA; i++) {
      if (s[i]) n[i] = 0;
      else if (n[i]) any = true;
    }
    if (any) out.set(k, n);
    else out.delete(k);
  }
  return out;
}
