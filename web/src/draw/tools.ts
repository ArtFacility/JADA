// What the pointer does on the canvas. Each tool gets points of the drawing.
import { drawLine, ellipse, Stroke, through } from '../../../engine/brush.ts';
import { layerOf, changeLayer } from '../../../engine/doc.ts';
import { flood, region } from '../../../engine/fill.ts';
import { even, ring, within } from '../../../engine/pixel.ts';
import { mapOf, placed, setOf, tilePixels } from '../../../engine/tilemap.ts';
import { changePiece } from '../../../engine/piece.ts';
import { Relief } from '../../../engine/height.ts';
import { line, Painter, polygon, solid } from '../../../engine/paint.ts';
import { shade } from '../../../engine/palette.ts';
import { compose, paletteFor } from '../../../engine/render.ts';
import { around, box, join, lassoIn, ofMask, ofSlots, type How } from '../../../engine/select.ts';
import { key, pixel, read, type Tiles } from '../../../engine/tiles.ts';
import { corners } from '../../../engine/transform.ts';
import { moved } from '../../../engine/view.ts';
import { bucket } from './bucket.ts';
import { cel, commit, ed, here, hint, setView, sharedPalette } from './state.ts';
import { adjust, begin, brushSet, choose, finish, floatCel, flush, forget, hand, ink, live, mayPaint, put, redraw, session, settle } from './session.ts';

/** p: the pressure of a pen, 1 for a mouse. sx, sy: on the screen. */
export interface Pt {
  x: number;
  y: number;
  p: number;
  sx: number;
  sy: number;
}

export interface Hold {
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
  erase: boolean;
}

export interface Act {
  move(p: Pt[], h: Hold): void;
  up(h: Hold): void;
  /** undone before it is done */
  drop(): void;
}

/** How long the work for each movement of the pointer took, in milliseconds. */
export const stats = {
  stroke: [] as number[],
  undo: [] as number[],
  frame: [] as number[],
};

const none = { up() {}, drop() {} };

/** The pixel at a point. On a texture that repeats, a point beside it is one on the other side. */
const spot = (x: number, y: number): [number, number] => {
  const { w, h, wrap } = ed.v.doc;
  x = Math.floor(x);
  y = Math.floor(y);
  return wrap ? [((x % w) + w) % w, ((y % h) + h) % h] : [x, y];
};

/** The pixel under a point, of the topmost layer that has one. */
export function slotAt(x: number, y: number): { slot: number; layer: string } | null {
  const { doc, frame } = ed.v;
  [x, y] = spot(x, y);
  if (x < 0 || y < 0 || x >= doc.w || y >= doc.h) return null;
  for (const l of [...here()].reverse()) {
    if (l.hidden || l.kind !== 'paint') continue;
    const s = doc.cels.get(l.cels[frame] ?? '')?.get(key(x >> 8, y >> 8))?.[(y & 255) << 8 | x & 255];
    if (s) return { slot: s, layer: l.id };
  }
  return null;
}

function pick(p: Pt, h: Hold): Act {
  const go = (q: Pt, k: Hold) => {
    const s = slotAt(q.x, q.y);
    if (!s) return;
    const l = layerOf(ed.v.doc, ed.v.layer);
    const from = layerOf(ed.v.doc, s.layer);
    if (k.ctrl || l?.pal !== from?.pal) choose({ layer: s.layer });
    ed.set(h.erase ? { slot2: s.slot } : { slot: s.slot });
  };
  go(p, h);
  return {
    move: (l, k) => go(l.at(-1)!, k),
    ...none,
  };
}

const width = (p: number) => {
  const s = ed.v.pen;
  return s.on ? s.min + (1 - s.min) * p ** s.curve : 1;
};

/** On a height map, "darker and lighter" lowers and raises. */
export const onHeights = () => {
  const l = layerOf(ed.v.doc, ed.v.layer);
  return !!l && l.kind === 'paint' && !!paletteFor(ed.v.doc, l.pal, sharedPalette).height;
};

function relief(p: Pt, h: Hold): Act {
  const v = ed.v;
  const s = v.sets.shade;
  const i = ink(false);
  const r = new Relief(new Painter(cel(), v.doc.w, v.doc.h, i), {
    size: s.size,
    strength: s.strength,
    soft: s.soft,
    up: s.lighter !== h.erase,
    mask: v.sel,
    wrap: i.wrap,
    mirror: i.mirror,
    only: v.over.length ? new Set(v.over) : null,
  });
  begin(r.p);
  r.start(p.x, p.y);
  flush();
  return {
    move(l) {
      const t = performance.now();
      for (const q of l) r.move(q.x, q.y);
      stats.stroke.push(performance.now() - t);
      flush();
    },
    up: () => finish(s.lighter !== h.erase ? 'Raise' : 'Lower'),
    drop: forget,
  };
}

/** The bucket: one spot, or everything closed inside a loop. */
function pourAt(p: Pt, h: Hold): Act | null {
  if (!mayPaint()) return null;
  if (ed.v.sets.fill.fill === 'spot') {
    const [x, y] = spot(p.x, p.y);
    if (x >= 0 && y >= 0 && x < ed.v.doc.w && y < ed.v.doc.h) bucket({ x, y }, h.erase);
    return null;
  }
  const pts = [p.x, p.y];
  return {
    move(l) {
      for (const q of l) pts.push(q.x, q.y);
      hint.path = pts;
      redraw.now();
    },
    up() {
      hint.path = null;
      redraw.now();
      if (pts.length > 6) bucket({ loop: pts }, h.erase);
    },
    drop() {
      hint.path = null;
      redraw.now();
    },
  };
}

function brush(p: Pt, h: Hold): Act | null {
  if (!mayPaint()) return null;
  const v = ed.v;
  const erase = v.tool === 'eraser' || (h.erase && v.tool !== 'shade');
  const map = v.tool === 'shade'
    ? shade(paletteFor(v.doc, layerOf(v.doc, v.layer)!.pal, sharedPalette), v.sets.shade.lighter !== h.erase ? 1 : -1)
    : undefined;
  const set = brushSet();
  const from = h.shift ? hint.last : null;
  const w = (q: Pt) => (q.p === 1 ? 1 : width(q.p));
  begin(new Painter(cel(), v.doc.w, v.doc.h, ink(erase, map)));
  const label = v.tool === 'shade' ? 'Shade' : erase ? 'Erase' : 'Brush';
  let end = p;
  let k = new Stroke(live.painter!, from ? { ...set, smooth: 0 } : set, 1 / v.view.zoom);
  const straight = (q: Pt) => {
    live.painter!.reset();
    k = new Stroke(live.painter!, { ...set, smooth: 0 });
    k.start(from![0], from![1]);
    k.move(q.x, q.y);
  };
  if (from) straight(p);
  else k.start(p.x, p.y, w(p));
  flush();
  return {
    move(l) {
      const t = performance.now();
      end = l.at(-1)!;
      if (from) straight(end);
      else for (const q of l) k.move(q.x, q.y, w(q));
      stats.stroke.push(performance.now() - t);
      flush();
    },
    up() {
      k.end();
      hint.last = [end.x, end.y];
      finish(label);
    },
    drop: forget,
  };
}

function shape(p: Pt, h: Hold): Act | null {
  if (!mayPaint()) return null;
  const v = ed.v;
  const set = v.sets.shape;
  if (set.shape === 'polygon') return points(p, 'polygon');
  begin(new Painter(cel(), v.doc.w, v.doc.h, ink(h.erase)));
  const crisp = v.doc.mode === 'pixel';
  const on = (n: number) => (crisp || set.size % 2 ? Math.floor(n) + 0.5 : Math.round(n));
  const go = (q: Pt, k: Hold) => {
    const paint = live.painter!;
    paint.reset();
    let [ax, ay, bx, by] = [on(p.x), on(p.y), on(q.x), on(q.y)];
    if (k.shift) {
      if (set.shape === 'line') {
        const a = Math.round(Math.atan2(by - ay, bx - ax) / (Math.PI / 12)) * Math.PI / 12;
        const d = Math.hypot(bx - ax, by - ay);
        bx = ax + d * Math.cos(a);
        by = ay + d * Math.sin(a);
      } else {
        const d = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
        bx = ax + d * Math.sign(bx - ax || 1);
        by = ay + d * Math.sign(by - ay || 1);
      }
    }
    if (k.ctrl) {
      ax = 2 * ax - bx;
      ay = 2 * ay - by;
    }
    if (crisp && set.shape === 'line' && k.shift) {
      drawLine(
        paint,
        through(
          even(Math.floor(p.x), Math.floor(p.y), Math.floor(q.x), Math.floor(q.y)).map(([x, y]) => [x + 0.5, y + 0.5] as const),
          false,
        ),
        brushSet(),
      );
    } else if (crisp && set.shape === 'ellipse') {
      const l = ring(Math.floor(ax), Math.floor(ay), Math.floor(bx), Math.floor(by));
      if (set.body !== 'line') within(l, (y, a, b) => paint.span(y, a, b));
      if (set.body !== 'fill') {
        for (const [x, y] of l) {
          drawLine(paint, [{ x: x + 0.5, y: y + 0.5, p: 1, at: 0 }], brushSet());
        }
      }
    } else if (set.shape === 'line') {
      drawLine(paint, through([[ax, ay], [bx, by]], false), brushSet());
    } else if (set.shape === 'rect') {
      const b = brushSet();
      if (set.body !== 'line') {
        polygon([ax, ay, bx, ay, bx, by, ax, by], (y, l, r) => paint.span(y, l, r));
      }
      if (set.body !== 'fill') {
        drawLine(
          paint,
          through([[ax, ay], [bx, ay], [bx, by], [ax, by]], false, true),
          { ...b, square: b.square || crisp, taperIn: 0, taperOut: 0 },
        );
      }
    } else {
      const e = ellipse((ax + bx) / 2, (ay + by) / 2, (bx - ax) / 2, (by - ay) / 2);
      if (set.body !== 'line') polygon(e.flat(), (y, l, r) => paint.span(y, l, r));
      if (set.body !== 'fill') {
        drawLine(paint, through(e, false, true), { ...brushSet(), taperIn: 0, taperOut: 0 });
      }
    }
    flush();
  };
  let last = p;
  go(p, h);
  return {
    move(l, k) {
      last = l.at(-1)!;
      go(last, k);
    },
    up(k) {
      go(last, k);
      hint.last = [last.x, last.y];
      finish(set.shape === 'line' ? 'Line' : set.shape === 'rect' ? 'Rectangle' : 'Ellipse');
    },
    drop: forget,
  };
}

/** The curve and the polygon: each click adds a point, and every point can be dragged until Enter. */
function points(p: Pt, kind: 'curve' | 'polygon'): Act | null {
  let s = session.v.s as Exclude<typeof session.v.s, { kind: 'float' }>;
  if (s && s.kind !== kind) {
    settle();
    s = null;
  }
  if (!s) {
    if (!mayPaint()) return null;
    s = { kind, pts: [], at: null, hold: -1 };
  }
  const near = 9 / ed.v.view.zoom;
  const was = s;
  const hit = s.pts.findIndex(q => Math.hypot(q[0] - p.x, q[1] - p.y) < near);
  if (hit === 0 && kind === 'polygon' && s.pts.length > 2) {
    settle();
    return null;
  }
  const pts = s.pts.map(q => [...q] as [number, number]);
  let hold = hit;
  if (hit < 0) {
    pts.push([p.x, p.y]);
    hold = pts.length - 1;
  }
  put({ kind, pts, at: null, hold });
  return {
    move(l) {
      const q = l.at(-1)!;
      const n = pts.map(x => [...x] as [number, number]);
      n[hold] = [q.x, q.y];
      pts[hold] = [q.x, q.y];
      put({ kind, pts: n, at: null, hold });
    },
    up() {
      const c = session.v.s;
      if (c && c.kind !== 'float') put({ ...c, hold: -1 });
    },
    drop() {
      if (was.pts.length) put(was);
      else {
        session.set({ s: null });
        forget();
      }
    },
  };
}

export function backPoint(): boolean {
  if (session.v.s) hand.up();
  const s = session.v.s;
  if (!s || s.kind === 'float') return false;
  if (s.pts.length < 2) {
    session.set({ s: null });
    forget();
  } else {
    put({ ...s, pts: s.pts.slice(0, -1) });
  }
  return true;
}

function select(p: Pt, h: Hold): Act | null {
  const v = ed.v;
  const set = v.sets.select;
  const { w, h: H } = v.doc;
  const how: How = h.erase || h.alt ? 'cut' : h.shift || h.ctrl ? 'add' : 'new';
  const old = v.sel;
  const take = (t: Tiles, label = 'Select') => commit({ sel: join(old, t, how) }, label);
  if (set.sel === 'wand' || set.sel === 'colour') {
    const [x, y] = spot(p.x, p.y);
    const wrap = !!v.doc.wrap;
    if (x < 0 || y < 0 || x >= w || y >= H) {
      if (how === 'new') commit({ sel: null }, 'Select nothing');
      return null;
    }
    if (set.sel === 'colour' && !set.all) {
      take(ofSlots(cel(), new Set([pixel(cel(), x, y)]), w, H));
    } else {
      const px = set.all
        ? new Uint32Array(compose(v.doc, v.frame, sharedPalette, { variant: v.variant }).px.buffer)
        : read(cel(), { x: 0, y: 0, w, h: H });
      const c = px[y * w + x]!;
      take(
        ofMask(
          set.sel === 'wand'
            ? (
                wrap
                  ? region(Uint8Array.from(px as ArrayLike<number>, n => (n === c ? 0 : 1)), { w, h: H, x, y, gap: 0, wrap })!
                  : flood(px, w, H, x, y)
              )
            : Uint8Array.from(px as ArrayLike<number>, n => (n === c ? 1 : 0)),
          w,
          H,
        ),
      );
    }
    return null;
  }
  const pts = [p.x, p.y];
  let far = false;
  const rect = (q: Pt, k: Hold) => {
    let [ax, ay, bx, by] = [p.x, p.y, q.x, q.y];
    if (k.shift && how === 'new') {
      const d = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
      bx = ax + d * Math.sign(bx - ax || 1);
      by = ay + d * Math.sign(by - ay || 1);
    }
    const x0 = Math.floor(Math.min(ax, bx));
    const y0 = Math.floor(Math.min(ay, by));
    return {
      x: x0,
      y: y0,
      w: Math.ceil(Math.max(ax, bx)) - x0,
      h: Math.ceil(Math.max(ay, by)) - y0,
    };
  };
  let last = p;
  let k = h;
  return {
    move(l, now) {
      last = l.at(-1)!;
      k = now;
      far ||= Math.hypot(last.sx - p.sx, last.sy - p.sy) > 3;
      if (set.sel === 'lasso') {
        for (const q of l) pts.push(q.x, q.y);
        hint.path = pts;
      } else {
        const b = rect(last, k);
        hint.path = [b.x, b.y, b.x + b.w, b.y, b.x + b.w, b.y + b.h, b.x, b.y + b.h];
      }
      redraw.now();
    },
    up() {
      hint.path = null;
      if (!far) {
        if (how === 'new') commit({ sel: null }, 'Select nothing');
        redraw.now();
        return;
      }
      take(
        set.sel === 'lasso'
          ? lassoIn(pts, w, H, !!v.doc.wrap)
          : (v.doc.wrap ? around : box)(rect(last, k), w, H),
      );
    },
    drop() {
      hint.path = null;
      redraw.now();
    },
  };
}

const HANDLES = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]] as const;

export type Grab = { kind: 'move' } | { kind: 'turn' } | { kind: 'size'; x: number; y: number };

/** The box with handles around what can be moved: a lifted piece, or the picture of a reference layer. */
export function frameBox(): { c: [number, number][]; turn: boolean } | null {
  const s = session.v.s;
  if (s?.kind === 'float') return { c: corners(s.piece, s.place), turn: true };
  const l = layerOf(ed.v.doc, ed.v.layer);
  if (ed.v.tool === 'move' && l?.ref) {
    const { x, y, w, h } = l.ref;
    return { c: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], turn: false };
  }
  return null;
}

export const handles = (c: [number, number][]): [number, number][] =>
  HANDLES.map(([x, y]) => [
    ((1 - x) * (1 - y) * c[0]![0] + (1 + x) * (1 - y) * c[1]![0] + (1 + x) * (1 + y) * c[2]![0] + (1 - x) * (1 + y) * c[3]![0]) / 4,
    ((1 - x) * (1 - y) * c[0]![1] + (1 + x) * (1 - y) * c[1]![1] + (1 + x) * (1 + y) * c[2]![1] + (1 - x) * (1 + y) * c[3]![1]) / 4,
  ]);

export function grab(p: Pt): Grab | null {
  const f = frameBox();
  if (!f) return null;
  const z = ed.v.view.zoom;
  const hs = handles(f.c);
  let best = -1;
  let d = 9 / z;
  hs.forEach((q, i) => {
    const e = Math.hypot(q[0] - p.x, q[1] - p.y);
    if (e < d) {
      d = e;
      best = i;
    }
  });
  if (best >= 0) return { kind: 'size', x: HANDLES[best]![0], y: HANDLES[best]![1] };
  let inside = false;
  f.c.forEach((a, i) => {
    const b = f.c[(i + 1) % 4]!;
    if ((a[1] > p.y) !== (b[1] > p.y) && p.x < a[0] + (p.y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])) {
      inside = !inside;
    }
  });
  if (inside) return { kind: 'move' };
  return f.turn && f.c.some(q => Math.hypot(q[0] - p.x, q[1] - p.y) < 34 / z) ? { kind: 'turn' } : null;
}

function carry(p: Pt): Act | null {
  const g = grab(p);
  const l = layerOf(ed.v.doc, ed.v.layer);
  if (l?.ref && !session.v.s) {
    const r = l.ref;
    const start = ed.v.doc;
    if (!g || l.locked) return null;
    const to = (x: number, y: number, w: number, h: number) =>
      commit({ doc: changeLayer(ed.v.doc, l.id, { ref: { ...r, x, y, w, h } }) }, 'Move the reference', 'ref' + p.sx + p.sy);
    return {
      move(q) {
        const e = q.at(-1)!;
        const dx = e.x - p.x;
        const dy = e.y - p.y;
        if (g.kind !== 'size') {
          to(r.x + dx, r.y + dy, r.w, r.h);
          return;
        }
        const k = Math.max(0.02, g.x ? 1 + dx * g.x / r.w : 1 + dy * g.y / r.h);
        const w = r.w * k;
        const h = r.h * k;
        to(g.x < 0 ? r.x + r.w - w : r.x, g.y < 0 ? r.y + r.h - h : r.y, w, h);
      },
      up() {},
      drop() {
        commit({ doc: start }, 'Move the reference');
      },
    };
  }
  const s = session.v.s;
  if (s?.kind !== 'float') return null;
  if (!g) {
    settle();
    return null;
  }
  const o = s.place;
  const c = Math.cos(o.turn);
  const n = Math.sin(o.turn);
  const w0 = s.piece.box.w * o.sx;
  const h0 = s.piece.box.h * o.sy;
  const a0 = Math.atan2(p.y - o.y, p.x - o.x);
  return {
    move(l, k) {
      const q = l.at(-1)!;
      if (g.kind === 'move') {
        let dx = q.x - p.x;
        let dy = q.y - p.y;
        if (k.shift) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        adjust({ x: o.x + Math.round(dx), y: o.y + Math.round(dy) });
        return;
      }
      if (g.kind === 'turn') {
        let t = o.turn + Math.atan2(q.y - o.y, q.x - o.x) - a0;
        if (k.shift) t = Math.round(t / (Math.PI / 12)) * Math.PI / 12;
        adjust({ turn: t });
        return;
      }
      const ax = o.x + c * (-g.x * w0 / 2) - n * (-g.y * h0 / 2);
      const ay = o.y + n * (-g.x * w0 / 2) + c * (-g.y * h0 / 2);
      const u = c * (q.x - ax) + n * (q.y - ay);
      const v = -n * (q.x - ax) + c * (q.y - ay);
      let w = g.x ? u * g.x : w0;
      let h = g.y ? v * g.y : h0;
      if (k.shift && g.x && g.y) {
        const f = Math.max(Math.abs(w / w0), Math.abs(h / h0));
        w = Math.abs(w0) * f * Math.sign(w || 1);
        h = Math.abs(h0) * f * Math.sign(h || 1);
      }
      if (Math.abs(w) < 1) w = Math.sign(w || 1);
      if (Math.abs(h) < 1) h = Math.sign(h || 1);
      adjust({
        sx: w / s.piece.box.w,
        sy: h / s.piece.box.h,
        x: ax + c * (g.x * w / 2) - n * (g.y * h / 2),
        y: ay + n * (g.x * w / 2) + c * (g.y * h / 2),
      });
    },
    up() {},
    drop() {
      adjust(o);
    },
  };
}

/** Puts the chosen tile where the pointer goes; the right button takes tiles away, Alt takes the one under the pointer. */
function tiles(p: Pt, h: Hold): Act | null {
  const v = ed.v;
  const s = setOf(v.doc, v.layer);
  if (!s) return null;
  const W = Math.ceil(v.doc.w / s.w);
  const H = Math.ceil(v.doc.h / s.h);
  const at = (q: Pt): [number, number] => [Math.floor(q.x / s.w), Math.floor(q.y / s.h)];
  const [c0, r0] = at(p);
  if (h.alt) {
    const n = c0 >= 0 && r0 >= 0 && c0 < W && r0 < H ? mapOf(v.doc, v.layer, v.frame)?.at[r0 * W + c0] : 0;
    if (n) ed.set({ tile: n });
    return null;
  }
  if (!mayPaint()) return null;
  const tile = h.erase ? 0 : v.tile;
  if (!h.erase && !s.tiles.includes(tile & 0xffff)) return null;
  const px = tile ? tilePixels(v.doc, s, tile) : new Uint8Array(s.w * s.h);
  const cells = new Map<number, [number, number, number]>();
  const base = cel();
  const paint = new Painter(base, v.doc.w, v.doc.h, { map: solid(0) });
  const inks = new Map<number, Uint8Array>();
  begin(paint);
  const put1 = (c: number, r: number) => {
    if (c < 0 || r < 0 || c >= W || r >= H || cells.has(r * W + c)) return;
    cells.set(r * W + c, [c, r, tile]);
    for (let y = 0; y < s.h; y++) {
      for (let x = 0; x < s.w; x++) {
        const n = px[y * s.w + x]!;
        let m = inks.get(n);
        if (!m) inks.set(n, m = solid(n));
        paint.setInk({ map: m });
        paint.dot(c * s.w + x, r * s.h + y);
      }
    }
  };
  let last: [number, number] = [c0, r0];
  put1(c0, r0);
  flush();
  return {
    move(l) {
      for (const q of l) {
        const n = at(q);
        line(last[0], last[1], n[0], n[1], put1);
        last = n;
      }
      flush();
    },
    up: () => finish(tile ? 'Place tiles' : 'Remove tiles', () => ({ doc: placed(ed.v.doc, live.layer, live.frame, [...cells.values()]) })),
    drop: forget,
  };
}

/** Which guide is there: 0 left, 1 top, 2 right, 3 bottom. */
export function guideAt(p: Pt): number {
  const { doc: d, guide, view } = ed.v;
  const s = d.ui?.[guide];
  if (!s) return -1;
  const far = [p.x - s[0], p.y - s[1], p.x - d.w + s[2], p.y - d.h + s[3]].map(Math.abs);
  let best = -1;
  let m = 9 / view.zoom;
  far.forEach((f, i) => {
    if (f < m || (f === m && best < 0)) {
      m = f;
      best = i;
    }
  });
  return best;
}

function guides(p: Pt): Act | null {
  const i = guideAt(p);
  const { doc: d, guide } = ed.v;
  const u = d.ui;
  if (i < 0 || !u) return null;
  if (ed.v.look) {
    mayPaint();
    return null;
  }
  const from = u[guide];
  const key = 'guide' + p.sx + p.sy;
  return {
    move(l) {
      const q = l.at(-1)!;
      const s = [...from] as [number, number, number, number];
      const end = i % 2 ? d.h : d.w;
      const at = Math.round(i % 2 ? q.y : q.x);
      s[i] = Math.max(0, Math.min(end - 1 - from[(i + 2) % 4]!, i < 2 ? at : end - at));
      commit({ doc: changePiece(ed.v.doc, { [guide]: s }) }, 'Move a guide', key);
    },
    up() {},
    drop() {
      commit({ doc: changePiece(ed.v.doc, { [guide]: from }) }, 'Move a guide', key);
    },
  };
}

export function down(p: Pt, h: Hold): Act | null {
  const v = ed.v;
  const t = v.tool;
  if (session.v.s?.kind === 'float') return carry(p);
  if (h.alt && t !== 'select' && t !== 'tile' && t !== 'guide') return pick(p, h);
  switch (t) {
    case 'brush':
    case 'eraser':
      return brush(p, h);
    case 'shade':
      return onHeights() ? (mayPaint() ? relief(p, h) : null) : brush(p, h);
    case 'fill':
      return pourAt(p, h);
    case 'curve':
      return points(p, 'curve');
    case 'shape':
      return shape(p, h);
    case 'select':
      return select(p, h);
    case 'move':
      return layerOf(v.doc, v.layer)?.ref || floatCel() ? carry(p) : null;
    case 'pick':
      return pick(p, h);
    case 'tile':
      return tiles(p, h);
    case 'guide':
      return guides(p);
    case 'hand': {
      const o = v.view;
      return {
        move: l => {
          const q = l.at(-1)!;
          setView(moved(o, q.sx - p.sx, q.sy - p.sy));
        },
        ...none,
      };
    }
  }
}
