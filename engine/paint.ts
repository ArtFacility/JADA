// Changing the pixels of one picture. Whatever paints says which pixels it covers; the ink says what becomes of them.
import { AREA, blank, key, same, T, type Tile, type Tiles } from './tiles.ts';

/** after = map[before]. That is enough for painting, erasing, "only where there is paint", "only over these colours" and
 *  one step darker, and painting twice over a place in one stroke does the same as once. */
export interface Ink {
  map: Uint8Array;
  /** other pixels of a pattern get this one */
  map2?: Uint8Array | null;
  pattern?: Pattern | null;
  /** only where this is not 0 */
  mask?: Tiles | null;
  wrap?: boolean;
  /** paints the mirror image too. The axes, in pixels from the left and the top; halves lie in the middle of a pixel */
  mirror?: Mirror | null;
}

export interface Mirror {
  x: number | null;
  y: number | null;
}

export interface Pattern {
  w: number;
  h: number;
  on: Uint8Array;
}

export const solid = (slot: number) => new Uint8Array(256).fill(slot);

export const same256 = () => Uint8Array.from({ length: 256 }, (_, i) => i);

export function inkMap(slot: number, o: { keep?: boolean; over?: ReadonlySet<number> | null } = {}): Uint8Array {
  const m = solid(slot);
  if (o.keep) m[0] = 0;
  if (o.over?.size) {
    for (let i = 0; i < 256; i++) {
      if (!o.over.has(i)) m[i] = i;
    }
  }
  return m;
}

const constant = (m: Uint8Array) => m.every(v => v === m[0]);
const NONE = new Uint8Array(AREA);

export class Painter {
  readonly work = new Map<number, Tile>();
  /** Tiles changed since somebody last looked. */
  readonly dirty = new Set<number>();
  readonly base: Tiles;
  readonly w: number;
  readonly h: number;
  private ink!: Ink;
  private one = false;

  constructor(base: Tiles, w: number, h: number, ink: Ink) {
    this.base = base;
    this.w = w;
    this.h = h;
    this.setInk(ink);
  }

  setInk(ink: Ink) {
    this.ink = ink;
    this.one = !ink.mask && !ink.map2 && constant(ink.map);
  }

  /** Paints the pixels from x0 up to but not including x1. */
  span(y: number, x0: number, x1: number): void {
    const m = this.ink.mirror;
    this.part(y, x0, x1);
    if (!m) return;
    if (m.x !== null) this.part(y, 2 * m.x - x1, 2 * m.x - x0);
    if (m.y !== null) {
      const v = 2 * m.y - 1 - y;
      this.part(v, x0, x1);
      if (m.x !== null) this.part(v, 2 * m.x - x1, 2 * m.x - x0);
    }
  }

  private part(y: number, x0: number, x1: number): void {
    const { w, h } = this;
    if (this.ink.wrap) {
      if (x1 <= x0) return;
      y = ((y % h) + h) % h;
      if (x1 - x0 >= w) return this.run(y, 0, w);
      const a = ((x0 % w) + w) % w;
      const n = x1 - x0;
      if (a + n <= w) {
        this.run(y, a, a + n);
      } else {
        this.run(y, a, w);
        this.run(y, 0, a + n - w);
      }
      return;
    }
    if (y < 0 || y >= h) return;
    if (x0 < 0) x0 = 0;
    if (x1 > w) x1 = w;
    if (x0 < x1) this.run(y, x0, x1);
  }

  private run(y: number, x0: number, x1: number): void {
    const { ink } = this;
    const ty = y >> 8;
    const row = (y & 255) << 8;
    for (let tx = x0 >> 8; tx << 8 < x1; tx++) {
      const k = key(tx, ty);
      const ox = tx << 8;
      const a = row + Math.max(x0 - ox, 0);
      const b = row + Math.min(x1 - ox, T);
      let t = this.work.get(k);
      const mask = ink.mask ? ink.mask.get(k) : undefined;
      if (ink.mask && !mask) continue;
      if (!t) {
        const o = this.base.get(k);
        t = o ? o.slice() : new Uint8Array(AREA);
        this.work.set(k, t);
      }
      this.dirty.add(k);
      if (this.one) {
        t.fill(ink.map[0]!, a, b);
        continue;
      }
      const from = this.base.get(k) ?? NONE;
      const m = ink.map;
      const p = ink.pattern;
      const m2 = ink.map2;
      if (p && m2) {
        const py = (y % p.h) * p.w;
        for (let i = a; i < b; i++) {
          if (!mask || mask[i]) t[i] = (p.on[py + (ox + (i & 255)) % p.w] ? m : m2)[from[i]!]!;
        }
      } else if (mask) {
        for (let i = a; i < b; i++) {
          if (mask[i]) t[i] = m[from[i]!]!;
        }
      } else {
        for (let i = a; i < b; i++) t[i] = m[from[i]!]!;
      }
    }
  }

  /** Takes back a pixel that was painted in this stroke. */
  undot(x: number, y: number) {
    const { ink } = this;
    this.setInk({ map: same256(), mask: null, wrap: !!ink.wrap, mirror: ink.mirror ?? null });
    this.dot(x, y);
    this.setInk(ink);
  }

  dot(x: number, y: number) {
    this.span(y, x, x + 1);
  }

  /** Lays n pixels of another picture over what is there now. Its zeros change nothing. */
  lay(y: number, x: number, src: Uint8Array, s: number, n: number): void {
    const { w, h } = this;
    const wrap = this.ink.wrap;
    if (wrap) {
      y = ((y % h) + h) % h;
    } else {
      if (y < 0 || y >= h) return;
      if (x < 0) {
        s -= x;
        n += x;
        x = 0;
      }
      if (x + n > w) n = w - x;
    }
    let t: Tile | undefined;
    let at = -1;
    const row = (y & 255) << 8;
    for (let i = 0; i < n; i++) {
      const c = src[s + i]!;
      if (!c) continue;
      const X = wrap ? (((x + i) % w) + w) % w : x + i;
      const k = key(X >> 8, y >> 8);
      if (k !== at) {
        at = k;
        t = this.work.get(k);
        if (!t) {
          const o = this.base.get(k);
          t = o ? o.slice() : new Uint8Array(AREA);
          this.work.set(k, t);
        }
        this.dirty.add(k);
      }
      t![row | X & 255] = c;
    }
  }

  /** Back to how it was, to draw the same stroke again in another shape. */
  reset() {
    for (const [k, t] of this.work) {
      const o = this.base.get(k);
      if (o) t.set(o);
      else t.fill(0);
      this.dirty.add(k);
    }
  }

  /** The same change on another picture, for when the one below was changed while the stroke went on. */
  onto(now: Tiles): Tiles {
    const out = new Map(now);
    for (const [k, t] of this.work) {
      const o = this.base.get(k) ?? NONE;
      const n = (now.get(k) ?? NONE).slice();
      for (let i = 0; i < AREA; i++) {
        if (t[i] !== o[i]) n[i] = t[i]!;
      }
      if (blank(n)) out.delete(k);
      else out.set(k, n);
    }
    return out;
  }

  /** The new picture. Tiles that ended up as they were stay the old ones. */
  done(): Tiles {
    const out = new Map(this.base);
    let changed = false;
    for (const [k, t] of this.work) {
      const o = this.base.get(k);
      if (o ? same(o, t) : blank(t)) continue;
      changed = true;
      if (blank(t)) out.delete(k);
      else out.set(k, t);
    }
    return changed ? out : this.base;
  }
}

// ---- Shapes, as rows of pixels ----
export type Row = (y: number, x0: number, x1: number) => void;
const first = (l: number) => Math.ceil(l - 0.5);
const past = (r: number) => Math.floor(r - 0.5) + 1; // the pixels whose middle lies between l and r

/** Two discs and everything between them: one piece of a stroke. */
export function capsule(ax: number, ay: number, ar: number, bx: number, by: number, br: number, row: Row): void {
  const d = Math.hypot(bx - ax, by - ay);
  const quad = d > Math.abs(ar - br) + 1e-9;
  const q: number[] = [];
  if (quad) {
    const ux = (bx - ax) / d;
    const uy = (by - ay) / d;
    const c = (ar - br) / d;
    const s = Math.sqrt(1 - c * c);
    for (const [px, py, r, e] of [
      [ax, ay, ar, 1],
      [bx, by, br, 1],
      [bx, by, br, -1],
      [ax, ay, ar, -1],
    ] as const) {
      q.push(px + r * (ux * c - uy * s * e), py + r * (uy * c + ux * s * e));
    }
  }
  for (let y = first(Math.min(ay - ar, by - br)), y1 = past(Math.max(ay + ar, by + br)); y < y1; y++) {
    const Y = y + 0.5;
    let l = Infinity;
    let r = -Infinity;
    let h = ar * ar - (Y - ay) ** 2;
    if (h >= 0) {
      h = Math.sqrt(h);
      l = ax - h;
      r = ax + h;
    }
    h = br * br - (Y - by) ** 2;
    if (h >= 0) {
      h = Math.sqrt(h);
      if (bx - h < l) l = bx - h;
      if (bx + h > r) r = bx + h;
    }
    if (quad) {
      for (let i = 0; i < 8; i += 2) {
        const x0 = q[i]!;
        const y0 = q[i + 1]!;
        const x1 = q[(i + 2) & 7]!;
        const y2 = q[(i + 3) & 7]!;
        if ((y0 <= Y) !== (y2 <= Y)) {
          const x = x0 + (Y - y0) * (x1 - x0) / (y2 - y0);
          if (x < l) l = x;
          if (x > r) r = x;
        }
      }
    }
    if (l <= r) row(y, first(l), past(r));
  }
}

/** A filled polygon, even-odd. pts: x, y, x, y, … */
export function polygon(pts: ArrayLike<number>, row: Row): void {
  const n = pts.length;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 1; i < n; i += 2) {
    const v = pts[i]!;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (n < 6) return;
  const y0 = first(lo);
  const y1 = past(hi);
  const at: number[][] = Array.from({ length: Math.max(0, y1 - y0) }, () => []);
  for (let i = 0; i < n; i += 2) {
    let ax = pts[i]!;
    let ay = pts[i + 1]!;
    let bx = pts[(i + 2) % n]!;
    let by = pts[(i + 3) % n]!;
    if (ay === by) continue;
    if (ay > by) {
      [ax, bx] = [bx, ax];
      [ay, by] = [by, ay];
    }
    for (let y = Math.ceil(ay - 0.5), e = Math.ceil(by - 0.5); y < e; y++) {
      at[y - y0]?.push(ax + (y + 0.5 - ay) * (bx - ax) / (by - ay));
    }
  }
  at.forEach((l, i) => {
    l.sort((a, b) => a - b);
    for (let j = 0; j + 1 < l.length; j += 2) row(y0 + i, first(l[j]!), first(l[j + 1]!));
  });
}

/** Whole pixels from one to the other, both included, with no gaps. */
export function line(ax: number, ay: number, bx: number, by: number, dot: (x: number, y: number) => void): void {
  const dx = Math.abs(bx - ax);
  const dy = -Math.abs(by - ay);
  const sx = ax < bx ? 1 : -1;
  const sy = ay < by ? 1 : -1;
  let e = dx + dy;
  for (;;) {
    dot(ax, ay);
    if (ax === bx && ay === by) return;
    const f = 2 * e;
    if (f >= dy) {
      e += dy;
      ax += sx;
    }
    if (f <= dx) {
      e += dx;
      ay += sy;
    }
  }
}

/** The rows of a small brush, from its top left corner. */
const stamps = new Map<string, [number, number, number][]>();

export function stamp(size: number, square: boolean): [number, number, number][] {
  const id = size + (square ? 's' : 'r');
  let s = stamps.get(id);
  if (s) return s;
  s = [];
  const r = size / 2;
  const lim = size === 3 ? 1.75 : r * r;
  for (let y = 0; y < size; y++) {
    let a = 0;
    if (!square) {
      while (a < r && (a + 0.5 - r) ** 2 + (y + 0.5 - r) ** 2 > lim) a++;
    }
    if (size - 2 * a > 0) s.push([y, a, size - a]);
  }
  stamps.set(id, s);
  return s;
}
