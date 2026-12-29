// Shapes to start a piece of interface with, as if drawn by a quick hand. They repeat along their edges, like the wobble.
import { drawLine, type Knot } from './brush.ts';
import { polygon, solid, type Painter } from './paint.ts';
import { field, sides, type Field, type Piece, type Sides } from './piece.ts';

export type Shape = 'rect' | 'bubble' | 'underline' | 'scribble';
export const SHAPES: readonly (readonly [Shape, string])[] = [
  ['rect', 'Rectangle'],
  ['bubble', 'Speech bubble'],
  ['underline', 'Underline'],
  ['scribble', 'Scribbled filling'],
];

export interface Rough {
  shape: Shape;
  /** pixels */
  line: number;
  rough: number;
  round: number;
  seed: number;
  /** a filling under the line */
  fill: boolean;
  /** drawn over twice */
  twice: boolean;
}

const gap = (o: Rough) => Math.ceil(o.line / 2 + o.rough) + 2;
const tailOf = (w: number, h: number, o: Rough) =>
  (o.shape === 'bubble'
    ? { high: Math.max(4, Math.round(h * 0.2)), wide: Math.max(4, Math.round(Math.min(w * 0.18, h * 0.3))) }
    : { high: 0, wide: 0 });
const radius = (w: number, h: number, o: Rough) =>
  Math.max(0, Math.min(o.round, Math.floor((Math.min(w, h - tailOf(w, h, o).high) - 2 * gap(o)) / 2) - 2));

/** Where such a shape wants to be cut: corners and the tail stay whole. */
export function cutsFor(w: number, h: number, o: Rough): Sides {
  const g = gap(o);
  const r = radius(w, h, o);
  const m = g + r + Math.ceil(o.line / 2 + o.rough * 1.5) + 3;
  const t = tailOf(w, h, o);
  return sides(
    w,
    h,
    o.shape === 'underline' ? [m, 0, m, 2 * g + 1] : [m + t.wide * (t.wide ? 1.5 : 0), m, m, m + t.high],
  );
}

/** The outline, once around. */
function around(w: number, h: number, o: Rough, f: Field): [number, number][] {
  const g = gap(o);
  const r = radius(w, h, o);
  const t = tailOf(w, h, o);
  const x0 = g;
  const y0 = g;
  const x1 = w - g;
  const y1 = h - g - t.high;
  const l: [number, number][] = [];
  const put = (x: number, y: number) => {
    const [a, b] = f(x, y);
    l.push([x + a, y + b]);
  };
  const run = (ax: number, ay: number, bx: number, by: number) => {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 2));
    for (let i = 0; i < n; i++) {
      put(ax + (bx - ax) * i / n, ay + (by - ay) * i / n);
    }
  };
  const arc = (cx: number, cy: number, q: number) => {
    const n = Math.max(1, Math.ceil(r * 0.8));
    for (let i = 0; i < n; i++) {
      const a = (q + i / n) * Math.PI / 2;
      put(cx + r * Math.cos(a), cy + r * Math.sin(a));
    }
  };

  run(x0 + r, y0, x1 - r, y0);
  if (r) arc(x1 - r, y0 + r, 3);
  run(x1, y0 + r, x1, y1 - r);
  if (r) arc(x1 - r, y1 - r, 0);
  if (t.high) {
    const a = x0 + r + t.wide * 1.25;
    const b = x0 + r + t.wide * 0.25;
    const tip = x0 + r;
    run(x1 - r, y1, a, y1);
    run(a, y1, tip, y1 + t.high);
    run(tip, y1 + t.high, b, y1);
    run(b, y1, x0 + r, y1);
  } else {
    run(x1 - r, y1, x0 + r, y1);
  }
  if (r) arc(x0 + r, y1 - r, 1);
  run(x0, y1 - r, x0, y0 + r);
  if (r) arc(x0 + r, y0 + r, 2);
  return l;
}

const knots = (l: readonly (readonly [number, number])[], p: (i: number) => number = () => 1): Knot[] => {
  let at = 0;
  return l.map(([x, y], i) => {
    if (i) at += Math.hypot(x - l[i - 1]![0], y - l[i - 1]![1]);
    return { x, y, p: p(i), at };
  });
};

/** Draws it. crisp: whole pixels only, for pixel art. */
export function rough(
  p: Painter,
  u: Pick<Piece, 'cut' | 'x' | 'y'>,
  o: Rough,
  line: number,
  fill: number,
  crisp: boolean,
): void {
  const { w, h } = p;
  const brush = {
    size: Math.max(1, Math.round(o.line)),
    square: false,
    smooth: 0,
    taperIn: 0,
    taperOut: 0,
    crisp,
  };
  const hands = [0, ...(o.twice ? [1] : [])].map(k =>
    (o.rough ? field(w, h, u, o.rough, o.seed + k * 7919) : () => [0, 0] as [number, number]),
  );

  if (o.shape === 'underline') {
    const y = h - gap(o);
    const a = gap(o);
    const b = w - a;
    const soft = Math.max(1, u.cut[0] - a);
    p.setInk({ map: solid(line) });
    for (const f of hands) {
      const l: [number, number][] = [];
      for (let x = a; ; x += 2) {
        const X = Math.min(b, x);
        const [dx, dy] = f(X, y);
        l.push([X + dx, y + dy]);
        if (X === b) break;
      }
      drawLine(
        p,
        knots(l, i => Math.min(1, 0.35 + 0.65 * Math.min(i * 2, (l.length - 1 - i) * 2) / soft)),
        brush,
      );
    }
    return;
  }

  const l = around(w, h, o, hands[0]!);
  const flat = l.flat();
  if (o.shape === 'scribble') {
    // Slanted lines. Their distance fits a whole number of times into the edges, so they go on where an edge repeats.
    const [L, T, R, B] = u.cut;
    const W = w - L - R;
    const H = h - T - B;
    const want = Math.max(3, o.line * 2.2) * Math.SQRT2;
    const sx = W / Math.max(1, Math.round(W / want));
    const sy = H / Math.max(1, Math.round(H / want));
    const on = Math.min(0.8, Math.max(1.01 / Math.min(sx, sy), o.line * Math.SQRT2 / (sx + sy) * 2));
    const f = hands[0]!;
    p.setInk({ map: solid(line) });
    polygon(flat, (y, a, b) => {
      for (let x = a; x < b; x++) {
        const [dx, dy] = f(x + 0.5, y + 0.5);
        const v = (x - L + 0.5 - dx) / sx + (y - T + 0.5 - dy) / sy;
        if (v - Math.floor(v) < on) p.dot(x, y);
      }
    });
    return;
  }

  if (o.fill) {
    p.setInk({ map: solid(fill) });
    polygon(flat, (y, a, b) => p.span(y, a, b));
  }
  p.setInk({ map: solid(line) });
  for (const [i, f] of hands.entries()) {
    const c = i ? around(w, h, o, f) : l;
    drawLine(p, knots([...c, c[0]!]), brush);
  }
}
