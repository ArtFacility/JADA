// Pixel art: lines without doubled corners, ellipses, dithering, outlines, and putting one colour in the place of another.
import { layerOf, newId, type Doc } from './doc.ts';
import { runOf } from './anim.ts';
import { line, type Painter, type Pattern, type Row } from './paint.ts';
import { bounds, mapped, read, tilesOf, type Tiles } from './tiles.ts';

/** A path one pixel wide. A pixel that only fills the corner between two others that touch already is taken out again,
 *  as soon as the next one shows that it does. */
export class Path {
  private readonly l: [number, number][] = [];
  private readonly n = new Map<number, number>();
  private readonly p: Painter;

  constructor(p: Painter) {
    this.p = p;
  }

  private id(x: number, y: number) {
    return (y + 32768) * 65536 + x + 32768;
  }

  to(x: number, y: number): void {
    const { l, n } = this;
    if (l.length && l.at(-1)![0] === x && l.at(-1)![1] === y) return;
    // Three pixels in a row that make an L: the middle one goes. Either it is the corner, or the tip of a sharp turn whose two sides touch.
    for (let b = l.at(-1), a = l.at(-2); a && b; b = l.at(-1), a = l.at(-2)) {
      const u = Math.abs(a[0] - x);
      const v = Math.abs(a[1] - y);
      if (
        (u === 1 && v === 1 && (b[0] === a[0] || b[1] === a[1]) && (b[0] === x || b[1] === y)) ||
        (u + v === 1 && Math.max(Math.abs(b[0] - x), Math.abs(b[1] - y)) === 1)
      ) {
        this.out();
      } else {
        break;
      }
    }
    l.push([x, y]);
    const k = this.id(x, y);
    n.set(k, (n.get(k) ?? 0) + 1);
    this.p.dot(x, y);
  }

  private out() {
    const [x, y] = this.l.pop()!;
    const k = this.id(x, y);
    const m = this.n.get(k)! - 1;
    if (m) {
      this.n.set(k, m);
    } else {
      this.n.delete(k);
      this.p.undot(x, y);
    }
  }

  /** From where it is to another pixel. */
  line(x: number, y: number) {
    const b = this.l.at(-1);
    if (!b) return this.to(x, y);
    line(b[0], b[1], x, y, (u, v) => this.to(u, v));
  }

  /** The end meets the start: the corner there goes too. */
  close() {
    const { l } = this;
    if (l.length < 4) return;
    if (l[0]![0] === l.at(-1)![0] && l[0]![1] === l.at(-1)![1]) l.pop();
    const [a, b, c, d] = [l.at(-2)!, l.at(-1)!, l[0]!, l[1]!];
    const corner = (p: number[], q: number[], r: number[]) =>
      Math.abs(p[0]! - r[0]!) === 1 &&
      Math.abs(p[1]! - r[1]!) === 1 &&
      (q[0] === p[0] || q[1] === p[1]) &&
      (q[0] === r[0] || q[1] === r[1]);
    if (corner(a, b, c)) {
      this.out();
    } else if (corner(b, c, d)) {
      l.push(l.shift()!);
      this.out();
    }
  }
}

/** A line whose steps are all equally long (n across and 1 down, or the other way round), as close to the other point as that allows. */
export function even(ax: number, ay: number, bx: number, by: number): [number, number][] {
  const dx = bx - ax;
  const dy = by - ay;
  const u = Math.abs(dx);
  const v = Math.abs(dy);
  const long = Math.max(u, v) + 1;
  const short = Math.min(u, v) + 1;
  const flat = short - 1 <= long / 24;
  const n = flat ? long : Math.max(1, Math.round(long / short));
  const all = flat ? long : Math.max(1, Math.round(long / n)) * n;
  return Array.from({ length: all }, (_, i) => {
    const s = Math.floor(i / n);
    return u >= v
      ? [ax + (Math.sign(dx) || 1) * i, ay + (Math.sign(dy) || 1) * s]
      : [ax + (Math.sign(dx) || 1) * s, ay + (Math.sign(dy) || 1) * i];
  });
}

/** The outline of the ellipse that touches all four sides of a box of pixels, one pixel wide, the same in all four quarters. */
export function ring(x0: number, y0: number, x1: number, y1: number): [number, number][] {
  if (x0 > x1) [x0, x1] = [x1, x0];
  if (y0 > y1) [y0, y1] = [y1, y0];
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const out: [number, number][] = [];
  if (w < 3 || h < 3) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        out.push([x, y]);
      }
    }
    return out;
  }

  // Of each column, and of each row, the pixel closest to the true curve. Where the curve is flat the columns say it, where it is steep the rows.
  const a = (w - 1) / 2;
  const b = (h - 1) / 2;
  const q = new Set<number>();
  const half = Math.floor(a);
  const hi = Math.floor(b); // measured from the middle, u to the side and v down, both from the edge inwards
  q.add(half * 65536);
  q.add(hi); // it touches all four sides
  const flat = a * a / Math.hypot(a, b);
  for (let i = 0; i < half; i++) {
    const u = a - i;
    if (u > flat) continue;
    q.add(i * 65536 + Math.round(b - b * Math.sqrt(1 - (u / a) ** 2)));
  }
  const steep = b * b / Math.hypot(a, b);
  for (let j = 0; j < hi; j++) {
    const v = b - j;
    if (v > steep) continue;
    q.add(Math.round(a - a * Math.sqrt(1 - (v / b) ** 2)) * 65536 + j);
  }

  // One quarter as a path from the side to the top, without gaps and without corners.
  const l = [...q]
    .map(k => [k >> 16, k & 65535] as [number, number])
    .map(([i, j]): [number, number] =>
      (i === half && j ? [half - 1, j] : j === hi && i ? [i, hi - 1] : [i, j]),
    ) // the tips are one pixel thick
    .sort((m, n) => m[0] - n[0] || n[1] - m[1]);
  const path: [number, number][] = [];
  for (const [i, j] of l) {
    const z = path.at(-1);
    if (z && j > z[1]) continue;
    if (z) {
      line(z[0], z[1], i, j, (x, y) => {
        const e = path.at(-1)!;
        const f = path.at(-2);
        if (e[0] === x && e[1] === y) return;
        if (f && Math.abs(f[0] - x) === 1 && Math.abs(f[1] - y) === 1 && (e[0] === f[0] || e[1] === f[1])) {
          path.pop();
        }
        path.push([x, y]);
      });
    } else {
      path.push([i, j]);
    }
  }

  const seen = new Set<number>();
  for (const [i, j] of path) {
    for (const [x, y] of [[x0 + i, y0 + j], [x1 - i, y0 + j], [x0 + i, y1 - j], [x1 - i, y1 - j]] as const) {
      const k = (y - y0) * 65536 + x - x0;
      if (!seen.has(k)) {
        seen.add(k);
        out.push([x, y]);
      }
    }
  }
  return out;
}

/** Everything inside an outline of pixels, the outline included. */
export function within(l: readonly (readonly [number, number])[], row: Row): void {
  const r = new Map<number, [number, number]>();
  for (const [x, y] of l) {
    const s = r.get(y);
    if (!s) {
      r.set(y, [x, x]);
    } else {
      if (x < s[0]) s[0] = x;
      if (x > s[1]) s[1] = x;
    }
  }
  for (const [y, [a, b]] of r) {
    row(y, a, b + 1);
  }
}

// ---- Dithering ----
export type Dither = 'b2' | 'b4' | 'b8' | 'lines' | 'bars' | 'slant';
export const DITHERS: [Dither, string][] = [
  ['b2', 'Checks, 2 × 2'],
  ['b4', 'Dots, 4 × 4'],
  ['b8', 'Fine dots, 8 × 8'],
  ['lines', 'Lines'],
  ['bars', 'Bars'],
  ['slant', 'Slanted'],
];

/** In which order the pixels of a block come on. */
const bayer = (n: number): number[] => {
  if (n === 1) return [0];
  const h = n / 2;
  const s = bayer(h);
  const o = Array<number>(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      o[y * n + x] = 4 * s[(y % h) * h + x % h]! + [0, 2, 3, 1][(y >= h ? 2 : 0) + (x >= h ? 1 : 0)]!;
    }
  }
  return o;
};

/** level: how many of 100 pixels are on. */
export function dither(kind: Dither, level: number): Pattern {
  if (kind === 'b2' || kind === 'b4' || kind === 'b8') {
    const n = +kind[1]!;
    const b = bayer(n);
    const on = Math.max(level > 0 ? 1 : 0, Math.round(level / 100 * n * n));
    return { w: n, h: n, on: Uint8Array.from(b, v => (v < on ? 1 : 0)) };
  }
  const n = 4;
  const on = Math.max(level > 0 ? 1 : 0, Math.round(level / 100 * n));
  const order = [0, 2, 1, 3];
  const at = (i: number) => (order[i % n]! < on ? 1 : 0);
  return kind === 'lines'
    ? { w: 1, h: n, on: Uint8Array.from({ length: n }, (_, y) => at(y)) }
    : kind === 'bars'
    ? { w: n, h: 1, on: Uint8Array.from({ length: n }, (_, x) => at(x)) }
    : { w: n, h: n, on: Uint8Array.from({ length: n * n }, (_, i) => at((i % n) + (i >> 2))) };
}

// ---- Outlines ----
/** A line of one pixel around everything painted, or along its inner edge. corners: also where two pixels only touch at a corner. */
export function outlined(
  t: Tiles,
  w: number,
  h: number,
  slot: number,
  o: { inside?: boolean; corners?: boolean; wrap?: boolean; sel?: Tiles | null } = {},
): Tiles {
  const b = bounds(t);
  if (!b) return t;
  const box = o.wrap ? { x: 0, y: 0, w, h } : { x: b.x - 1, y: b.y - 1, w: b.w + 2, h: b.h + 2 };
  const px = read(t, box);
  const W = box.w;
  const H = box.h;
  const out = px.slice();
  const sel = o.sel ? read(o.sel, box) : null;
  const near = o.corners
    ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]
    : [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const at = (x: number, y: number) =>
    (o.wrap ? px[((y + H) % H) * W + (x + W) % W]! : x < 0 || y < 0 || x >= W || y >= H ? 0 : px[y * W + x]!);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!!px[i] !== !!o.inside || (sel && !sel[i])) continue;
      for (const [u, v] of near) {
        if (!!at(x + u!, y + v!) !== !!o.inside) {
          out[i] = slot;
          break;
        }
      }
    }
  }

  const n = tilesOf(out, box, w, h);
  const all = new Map(t);
  let changed = false;
  for (const [k, x] of n) {
    const old = t.get(k);
    if (old && old.every((v, i) => v === x[i])) continue;
    all.set(k, x);
    changed = true;
  }
  return changed ? all : t;
}

// ---- One colour for another ----
export type Where = 'cel' | 'layer' | 'clip' | 'file';

/** Puts another slot, or nothing (0), in the place of one. It goes for every layer with the same palette that is not locked;
 *  in the cel or layer only for the chosen one. A drawing that is also held outside the clip gets its own copy inside. */
export function replaced(d: Doc, layer: string, frame: string, from: number, to: number, where: Where): Doc {
  const l = layerOf(d, layer);
  if (!l || from === to) return d;
  const m = Uint8Array.from({ length: 256 }, (_, i) => (i === from ? to : i));
  const cels = new Map(d.cels);
  const run = new Set(
    (where === 'cel' ? d.frames.filter(f => f.id === frame) : where === 'clip' ? runOf(d, frame) : d.frames).map(
      f => f.id,
    ),
  );
  let any = false;
  const layers = d.layers.map(x => {
    if (x.kind !== 'paint' || x.pal !== l.pal || (x.id !== l.id && (x.locked || where === 'cel' || where === 'layer'))) {
      return x;
    }
    const as = new Map<string, string>();
    const next = { ...x.cels };
    for (const [f, c] of Object.entries(x.cels)) {
      if (!run.has(f)) continue;
      let n = as.get(c);
      if (n === undefined) {
        const t = d.cels.get(c);
        const u = t && mapped(t, m);
        if (!t || u === t) {
          n = c;
        } else {
          any = true;
          n = where === 'clip' && Object.entries(x.cels).some(([g, e]) => e === c && !run.has(g)) ? newId() : c;
          cels.set(n, u!);
        }
        as.set(c, n);
      }
      next[f] = n;
    }
    return { ...x, cels: next };
  });
  return any ? { ...d, layers, cels } : d;
}
