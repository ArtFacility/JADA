// A stroke: from the uneven points of a hand to pixels. The line is kept as points with a width each, so that it can be
// drawn once more when its end is known (tapered ends).
import { Path } from './pixel.ts';
import { capsule, line, stamp, type Painter, type Row } from './paint.ts';

export interface BrushSet {
  size: number;
  square: boolean;
  /** 0 to 100 */
  smooth: number;
  /** length in pixels over which the line gets thicker at the start and thinner at the end */
  taperIn: number;
  taperOut: number;
  /** whole pixels only, as pixel art wants it */
  crisp: boolean;
}

/** x, y, the width there (1 is the size of the brush), and the length of the line up to there. */
export interface Knot {
  x: number;
  y: number;
  p: number;
  at: number;
}

export class Stroke {
  readonly line: Knot[] = [];
  private readonly paint: Painter;
  private readonly b: BrushSet;
  private readonly unit: number;
  private raw: [number, number, number][] = [];
  private a: [number, number, number] = [0, 0, 0];
  private c: [number, number, number] = [0, 0, 0];
  private drawn = 0;
  private keep: number;
  private path: Path | null = null;

  /** unit: pixels of the drawing for one on the screen, so smoothing feels the same at every zoom. */
  constructor(paint: Painter, b: BrushSet, unit = 1) {
    this.paint = paint;
    this.b = b;
    this.unit = unit;
    this.keep = Math.exp(-1 / (0.4 + (b.smooth / 100) ** 1.6 * 36));
  }

  start(x: number, y: number, p = 1): void {
    this.raw = [[x, y, p]];
    this.a = [x, y, p];
    this.c = [x, y, p];
    this.add(x, y, p);
    this.draw(0);
  }

  move(x: number, y: number, p = 1): void {
    const l = this.raw.at(-1)!;
    if (l[0] === x && l[1] === y) return;
    this.raw.push([x, y, p]);
    if (!this.b.smooth) {
      this.add(x, y, p);
      return this.draw(this.drawn);
    }
    // The corners of a few far points become a curve (through the middles), then the line is pulled along behind it.
    const n = this.raw.length;
    const m = l;
    const q = n > 2 ? this.raw[n - 3]! : l;
    const mid = (u: number[], v: number[]): [number, number, number] => [
      (u[0]! + v[0]!) / 2,
      (u[1]! + v[1]!) / 2,
      (u[2]! + v[2]!) / 2,
    ];
    const from = n > 2 ? mid(q, m) : m;
    const to = mid(m, this.raw[n - 1]!);
    const len = Math.hypot(m[0] - from[0], m[1] - from[1]) + Math.hypot(to[0] - m[0], to[1] - m[1]);
    const steps = Math.max(1, Math.ceil(len / this.unit));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const s = 1 - t;
      this.pull(
        s * s * from[0] + 2 * s * t * m[0] + t * t * to[0],
        s * s * from[1] + 2 * s * t * m[1] + t * t * to[1],
        s * s * from[2] + 2 * s * t * m[2] + t * t * to[2],
      );
    }
    this.draw(this.drawn);
  }

  private pull(x: number, y: number, p: number) {
    const k = this.keep;
    const { a, c } = this;
    a[0] = x + (a[0] - x) * k;
    a[1] = y + (a[1] - y) * k;
    a[2] = p + (a[2] - p) * k;
    c[0] = a[0] + (c[0] - a[0]) * k;
    c[1] = a[1] + (c[1] - a[1]) * k;
    c[2] = a[2] + (c[2] - a[2]) * k;
    const l = this.line.at(-1)!;
    if (Math.hypot(c[0] - l.x, c[1] - l.y) >= Math.max(0.75, this.unit * 0.75)) {
      this.add(c[0], c[1], c[2]);
    }
  }

  /** Lets go: the line catches up with the hand, and the end gets its taper. */
  end(): void {
    const last = this.raw.at(-1)!;
    if (this.b.smooth && this.raw.length > 1) {
      for (let i = 0; i < 4000 && Math.hypot(this.c[0] - last[0], this.c[1] - last[1]) > 0.5; i++) {
        this.pull(last[0], last[1], last[2]);
      }
      this.add(last[0], last[1], last[2]);
    }
    if (!thin(this.b) && (this.b.taperIn || this.b.taperOut)) {
      this.paint.reset();
      this.drawn = 0;
      this.draw(0, true);
    } else {
      this.draw(this.drawn);
    }
  }

  private add(x: number, y: number, p: number) {
    const l = this.line.at(-1);
    const d = l ? Math.hypot(x - l.x, y - l.y) : 0;
    if (l && !d) return;
    this.line.push({ x, y, p, at: (l?.at ?? 0) + d });
  }

  private draw(from: number, whole = false) {
    if (thin(this.b)) {
      this.path ??= new Path(this.paint);
      for (let i = this.drawn ? this.drawn + 1 : 0; i < this.line.length; i++) {
        this.path.line(Math.floor(this.line[i]!.x), Math.floor(this.line[i]!.y));
      }
      this.drawn = this.line.length - 1;
      return;
    }
    drawLine(this.paint, this.line, this.b, from, whole);
    this.drawn = this.line.length - 1;
  }
}

/** One pixel wide, and whole pixels only. */
const thin = (b: BrushSet) => b.crisp && b.size === 1;

const ease = (t: number) => Math.sin(Math.min(1, Math.max(0, t)) * Math.PI / 2);

/** Draws a line of knots, from one of them on. whole: its end is known. */
export function drawLine(paint: Painter, l: readonly Knot[], b: BrushSet, from = 0, whole = true): void {
  if (!l.length) return;
  if (thin(b)) {
    const p = new Path(paint);
    for (const k of l) p.line(Math.floor(k.x), Math.floor(k.y));
    const z = l.at(-1)!;
    if (l.length > 3 && Math.floor(z.x) === Math.floor(l[0]!.x) && Math.floor(z.y) === Math.floor(l[0]!.y)) {
      p.close();
    }
    return;
  }
  const total = l.at(-1)!.at;
  const scale = whole && b.taperIn + b.taperOut > total && total ? total / (b.taperIn + b.taperOut) : 1;
  const tin = b.taperIn * scale;
  const tout = b.taperOut * scale;
  const width = (k: Knot) => {
    let w = k.p;
    if (tin) w *= ease(k.at / tin);
    if (whole && tout) w *= ease((total - k.at) / tout);
    return Math.max(1, w * b.size);
  };
  const row: Row = (y, x0, x1) => paint.span(y, x0, x1);
  if (l.length === 1) {
    const k = l[0]!;
    dab(paint, k.x, k.y, width(k), b);
    return;
  }
  for (let i = Math.max(1, from); i < l.length; i++) {
    const p = l[i - 1]!;
    const q = l[i]!;
    piece(paint, p.x, p.y, width(p), q.x, q.y, width(q), b, row);
  }
}

const SMALL = 4;

function put(paint: Painter, ox: number, oy: number, s: readonly [number, number, number][]) {
  for (const [y, a, b] of s) paint.span(oy + y, ox + a, ox + b);
}

const corner = (v: number, n: number) => Math.floor(v - (n - 1) / 2);

function dab(paint: Painter, x: number, y: number, d: number, b: BrushSet) {
  const n = Math.max(1, Math.round(d));
  put(paint, corner(x, n), corner(y, n), stamp(n, b.square));
}

function piece(
  paint: Painter,
  ax: number,
  ay: number,
  ad: number,
  bx: number,
  by: number,
  bd: number,
  b: BrushSet,
  row: Row,
) {
  const n = Math.max(1, Math.round(Math.max(ad, bd)));
  if (b.crisp || n <= SMALL) {
    const s = stamp(n, b.square);
    line(corner(ax, n), corner(ay, n), corner(bx, n), corner(by, n), (x, y) => put(paint, x, y, s));
    return;
  }
  if (!b.square) {
    capsule(ax, ay, ad / 2, bx, by, bd / 2, row);
    return;
  }
  const p = ad / 2;
  const q = bd / 2;
  if (ad === bd && (ax === bx || ay === by)) {
    const l = Math.ceil(Math.min(ax, bx) - p - 0.5);
    const r = Math.ceil(Math.max(ax, bx) + p - 0.5);
    const lo = Math.ceil(Math.min(ay, by) - p - 0.5);
    const hi = Math.min(ay, by) + p;
    const top = Math.max(ay, by) + p;
    if (l <= r) {
      for (let y = lo; y + 0.5 < (ay === by ? hi : top); y++) row(y, l, r);
    }
    return;
  }
  const pts: [number, number][] = [
    [ax - p, ay - p],
    [ax + p, ay - p],
    [ax + p, ay + p],
    [ax - p, ay + p],
    [bx - q, by - q],
    [bx + q, by - q],
    [bx + q, by + q],
    [bx - q, by + q],
  ];
  hull(pts, row);
}

/** The filled hull of some points: for each row from the leftmost to the rightmost edge. */
function hull(p: [number, number][], row: Row) {
  p.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (l: [number, number][]) => {
    const h: [number, number][] = [];
    for (const q of l) {
      while (h.length > 1) {
        const a = h.at(-2)!;
        const b = h.at(-1)!;
        if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) <= 0) h.pop();
        else break;
      }
      h.push(q);
    }
    h.pop();
    return h;
  };
  const h = [...half(p), ...half([...p].reverse())];
  let lo = Infinity;
  let hi = -Infinity;
  for (const q of h) {
    lo = Math.min(lo, q[1]);
    hi = Math.max(hi, q[1]);
  }
  for (let y = Math.ceil(lo - 0.5); y + 0.5 < hi; y++) {
    let l = Infinity;
    let r = -Infinity;
    for (let i = 0; i < h.length; i++) {
      const a = h[i]!;
      const b = h[(i + 1) % h.length]!;
      if ((a[1] <= y + 0.5) !== (b[1] <= y + 0.5)) {
        const x = a[0] + (y + 0.5 - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
        l = Math.min(l, x);
        r = Math.max(r, x);
      }
    }
    if (l <= r) row(y, Math.ceil(l - 0.5), Math.ceil(r - 0.5));
  }
}

/** The knots of a line through some points: straight from one to the next, or as a curve through all of them. */
export function through(pts: readonly (readonly [number, number])[], curve: boolean, closed = false): Knot[] {
  const n = pts.length;
  const out: Knot[] = [];
  const add = (x: number, y: number) => {
    const l = out.at(-1);
    const d = l ? Math.hypot(x - l.x, y - l.y) : 0;
    if (!l || d) out.push({ x, y, p: 1, at: (l?.at ?? 0) + d });
  };
  if (!n) return out;
  add(...pts[0]!);
  const at = (i: number) =>
    closed ? pts[((i % n) + n) % n]! : pts[Math.max(0, Math.min(n - 1, i))]!;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = at(i - 1);
    const b = at(i);
    const c = at(i + 1);
    const d = at(i + 2);
    if (!curve || n < 3) {
      add(...c);
      continue;
    }
    // Centripetal Catmull-Rom: goes through every point and makes no loops where points are close together.
    const k = (p: readonly [number, number], q: readonly [number, number]) =>
      Math.max(1e-3, Math.hypot(q[0] - p[0], q[1] - p[1]) ** 0.5);
    const t1 = k(a, b);
    const t2 = t1 + k(b, c);
    const t3 = t2 + k(c, d);
    const steps = Math.max(2, Math.ceil(Math.hypot(c[0] - b[0], c[1] - b[1]) / 2));
    const mix = (p: readonly number[], q: readonly number[], u: number, v: number, t: number) => [
      (p[0]! * (v - t) + q[0]! * (t - u)) / (v - u),
      (p[1]! * (v - t) + q[1]! * (t - u)) / (v - u),
    ];
    for (let s = 1; s <= steps; s++) {
      const t = t1 + (t2 - t1) * s / steps;
      const A = mix(a, b, 0, t1, t);
      const B = mix(b, c, t1, t2, t);
      const C = mix(c, d, t2, t3, t);
      const D = mix(A, B, 0, t2, t);
      const E = mix(B, C, t1, t3, t);
      const F = mix(D, E, t1, t2, t);
      add(F[0]!, F[1]!);
    }
  }
  return out;
}

export function ellipse(cx: number, cy: number, rx: number, ry: number): [number, number][] {
  const n = Math.max(12, Math.min(720, Math.ceil((Math.abs(rx) + Math.abs(ry)) * 1.6)));
  return Array.from({ length: n }, (_, i) => [
    cx + rx * Math.cos(i / n * 2 * Math.PI),
    cy + ry * Math.sin(i / n * 2 * Math.PI),
  ]);
}
