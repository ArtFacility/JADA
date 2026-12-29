// Pieces of a game's interface: where they are cut, how they stretch, and how they wobble.
// A piece is an ordinary drawing with a few facts more, so every tool works on it. Its states are frames with names.
import { dropFrames } from './anim.ts';
import { newId, setTiles, tilesAt, type Doc, type Frame } from './doc.ts';
import { bounds, EMPTY, read, tilesOf, type Tile, type Tiles } from './tiles.ts';

export type Kind = 'window' | 'button' | 'bar' | 'slider' | 'tick' | 'tab' | 'icon';
/** What an edge does when the piece gets bigger. The three that Godot knows: stretch, tile, tile fit. */
export type Fold = 'stretch' | 'tile' | 'fit';
/** Left, top, right, bottom: pixels from that edge. */
export type Sides = readonly [number, number, number, number];

export interface Wobble {
  /** pictures in all, with the drawing itself */
  n: number;
  /** pixels a line moves at most */
  strength: number;
  fps: number;
  seed: number;
}

export interface Piece {
  kind: Kind;
  cut: Sides;
  /** where the text goes */
  room: Sides;
  /** along the upper and lower edge */
  x: Fold;
  /** along the left and right one */
  y: Fold;
  /** the middle is left out */
  hollow?: boolean;
  wobble?: Wobble;
}

export const KINDS: readonly (readonly [Kind, string])[] = [
  ['window', 'Window'],
  ['button', 'Button'],
  ['bar', 'Bar'],
  ['slider', 'Slider'],
  ['tick', 'Tick box'],
  ['tab', 'Tab'],
  ['icon', 'Icon'],
];

/** The states of each kind, by the name of their frame. The first one has to be drawn; `like` says what an empty one looks like. */
export const STATES: Readonly<
  Record<Kind, readonly { name: string; like?: string; /** shown whole, never stretched */ whole?: boolean }[]>
> = {
  window: [{ name: 'normal' }],
  button: [
    { name: 'normal' },
    { name: 'hover', like: 'normal' },
    { name: 'pressed', like: 'hover' },
    { name: 'disabled', like: 'normal' },
    { name: 'focused' },
  ],
  bar: [{ name: 'background' }, { name: 'filled' }],
  slider: [
    { name: 'track' },
    { name: 'filled' },
    { name: 'handle', whole: true },
    { name: 'handle hover', like: 'handle', whole: true },
  ],
  tick: [
    { name: 'off', whole: true },
    { name: 'on', whole: true },
    { name: 'off disabled', like: 'off', whole: true },
    { name: 'on disabled', like: 'on', whole: true },
  ],
  tab: [
    { name: 'chosen' },
    { name: 'other', like: 'chosen' },
    { name: 'hover', like: 'other' },
    { name: 'disabled', like: 'other' },
  ],
  icon: [{ name: 'normal', whole: true }],
};

export const FOLDS: readonly (readonly [Fold, string, string])[] = [
  ['stretch', 'Stretch', 'The edge gets longer'],
  ['fit', 'Repeat to fit', 'The edge repeats, and is stretched a little so that it comes out even'],
  ['tile', 'Repeat', 'The edge repeats and is cut off where the corner begins'],
];

const least = (n: number, a: number, b: number): [number, number] => {
  a = Math.max(0, Math.round(a));
  b = Math.max(0, Math.round(b));
  const over = a + b - (n - 1);
  return over > 0
    ? [Math.max(0, a - Math.ceil(over / 2)), Math.max(0, Math.min(b, n - 1 - Math.max(0, a - Math.ceil(over / 2))))]
    : [a, b];
};

/** Cuts always leave at least one pixel between them. */
export const sides = (w: number, h: number, s: Sides): Sides => {
  const [l, r] = least(w, s[0], s[2]);
  const [t, b] = least(h, s[1], s[3]);
  return [l, t, r, b];
};

export function startPiece(kind: Kind, w: number, h: number): Piece {
  const m = Math.max(1, Math.round(Math.min(w, h) / 4));
  const whole = STATES[kind][0]!.whole;
  const cut: Sides = whole ? [0, 0, 0, 0] : sides(w, h, [m, m, m, m]);
  return { kind, cut, room: cut, x: 'stretch', y: 'stretch' };
}

export const isMade = (d: Doc, f: Frame) => !!f.of && d.frames.some(x => x.id === f.of && !x.of);
export const madeOf = (d: Doc, frame: string) => d.frames.filter(f => f.of === frame);

/** The frame of a state. One without a name counts as the first state if no frame has that name. */
export function stateFrame(d: Doc, name: string): Frame | undefined {
  const own = d.frames.filter(f => !isMade(d, f));
  const f = own.find(f => f.name?.trim().toLowerCase() === name);
  return f ?? (d.ui && name === STATES[d.ui.kind][0]!.name ? own.find(f => !f.name) ?? own[0] : undefined);
}

export const drawn = (d: Doc, frame: string) =>
  d.layers.some(l => l.kind === 'paint' && !l.hidden && !!bounds(tilesAt(d, l.id, frame)));

/** What a state shows: its own frame, or the one it looks like as long as it is empty. */
export function looksLike(d: Doc, name: string): Frame | undefined {
  const s = STATES[d.ui!.kind];
  for (let n: string | undefined = name; n; n = s.find(x => x.name === n)?.like) {
    const f = stateFrame(d, n);
    if (f && drawn(d, f.id)) return f;
  }
  return undefined;
}

/** Makes a piece of a drawing, with a frame for each state. */
export function asPiece(d: Doc, kind: Kind): Doc {
  const names = STATES[kind].map(s => s.name);
  const frames = [...d.frames];
  const has = (n: string) => frames.some(f => f.name?.trim().toLowerCase() === n);
  if (!has(names[0]!)) {
    const i = frames.findIndex(f => !f.name && !f.of);
    if (i >= 0) frames[i] = { ...frames[i]!, name: names[0]! };
  }
  for (const n of names) {
    if (!has(n)) frames.push({ id: newId(), hold: 1, name: n });
  }
  const p = startPiece(kind, d.w, d.h);
  return {
    ...d,
    frames,
    ui: d.ui && !STATES[kind][0]!.whole && !STATES[d.ui.kind][0]!.whole
      ? { ...d.ui, kind }
      : { ...p, ...(d.ui?.wobble ? { wobble: d.ui.wobble } : {}) },
  };
}

export function noPiece(d: Doc): Doc {
  const { ui: _, ...rest } = d;
  return {
    ...rest,
    frames: d.frames.map(f => {
      const { of: _o, mark: _m, ...x } = f;
      return x;
    }),
  };
}

export const changePiece = (d: Doc, p: Partial<Piece>): Doc => {
  if (!d.ui) return d;
  const u = { ...d.ui, ...p };
  if (!u.wobble) delete u.wobble;
  if (!u.hollow) delete u.hollow;
  return {
    ...d,
    ui: { ...u, cut: sides(d.w, d.h, u.cut), room: sides(d.w, d.h, u.room) },
  };
};

/** Puts a copy of one frame into another. */
export function sameAs(d: Doc, from: string, to: string): Doc {
  for (const l of d.layers) {
    if (l.kind === 'paint' && !l.set) d = setTiles(d, l.id, to, tilesAt(d, l.id, from));
  }
  return d;
}

/** The guides stay where they are in the picture when the canvas changes. dx, dy: where the old corner went. */
export const movedGuides = (d: Doc, u: Piece, w: number, h: number, dx: number, dy: number): Piece => {
  const f = (s: Sides): Sides => sides(d.w, d.h, [s[0] + dx, s[1] + dy, s[2] + d.w - w - dx, s[3] + d.h - h - dy]);
  return STATES[u.kind][0]!.whole ? u : { ...u, cut: f(u.cut), room: f(u.room) };
};

// ---- Bigger and smaller ----
/** Which pixel of the picture shows at each place of a line that is `size` long. The same as Godot's nine-patch draws. */
export function along(size: number, n: number, a: number, b: number, fold: Fold): Int32Array {
  const out = new Int32Array(size);
  const mid = n - a - b;
  const want = size - a - b;
  const times = fold === 'fit' ? Math.max(1, Math.floor(want / mid + 0.5)) : 1;
  for (let i = 0; i < size; i++) {
    const p = i + 0.5;
    if (p < a) {
      out[i] = i;
    } else if (p >= size - b) {
      out[i] = n - size + i;
    } else {
      const t = fold === 'tile' ? (p - a) % mid : (((p - a) / want) * times % 1) * mid;
      out[i] = Math.min(n - b - 1, Math.floor(a + t));
    }
  }
  return out;
}

export const smallest = (u: Piece): [number, number] => [
  Math.max(1, u.cut[0] + u.cut[2]),
  Math.max(1, u.cut[1] + u.cut[3]),
];

export function stretched(px: Uint32Array, w: number, h: number, u: Piece, W: number, H: number): Uint32Array<ArrayBuffer> {
  const [l, t, r, b] = u.cut;
  const X = along(W, w, l, r, u.x);
  const Y = along(H, h, t, b, u.y);
  const out = new Uint32Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = Y[y]! * w;
    const mid = y >= t && y < H - b;
    for (let x = 0; x < W; x++) {
      if (!(u.hollow && mid && x >= l && x < W - r)) out[y * W + x] = px[row + X[x]!]!;
    }
  }
  return out;
}

// ---- Wobble ----
const mix = (...l: number[]) => {
  let h = 0x811c9dc5;
  for (const v of l) {
    h = Math.imul(h ^ (v | 0), 0x01000193);
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d);
    h ^= h >>> 12;
  }
  return (h >>> 0) / 4294967296;
};

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Points along one side, each with a value of its own. The point where the edge ends has the value of the one where it begins, so a repeated edge goes on where it stopped. */
class Line {
  readonly at: number[] = [0];
  readonly id: number[] = [0];
  readonly n: number;
  readonly a: number;
  readonly b: number;
  private readonly ramp: number;

  constructor(n: number, a: number, b: number, step: number, fold: Fold, ramp: number) {
    this.n = n;
    this.a = a;
    this.b = n - b;
    this.ramp = ramp;
    let first = 0;
    const run = (to: number, k: number) => {
      const from = this.at.at(-1)!;
      if (to <= from) return;
      for (let i = 1; i <= k; i++) {
        this.at.push(from + (to - from) * i / k);
        this.id.push(this.id.length);
      }
    };
    const many = (len: number) => Math.max(1, Math.round(len / step));
    run(a, many(a));
    first = this.id.length - 1;
    run(this.b, fold === 'tile' ? 1 : Math.max(2, many(this.b - a)));
    this.id[this.id.length - 1] = this.id[first]!;
    run(n, many(b));
  }

  /** The points on both sides, and how far it is between them. */
  spot(p: number): [number, number, number] {
    let k = 0;
    while (k < this.at.length - 2 && p >= this.at[k + 1]!) k++;
    return [
      this.id[k]!,
      this.id[k + 1]!,
      smooth(Math.min(1, Math.max(0, (p - this.at[k]!) / (this.at[k + 1]! - this.at[k]!)))),
    ];
  }

  /** 0 at the cuts, so nothing is pulled over them. */
  still(p: number) {
    return Math.min(1, Math.min(Math.abs(p - this.a), Math.abs(p - this.b)) / this.ramp);
  }
}

export interface Field {
  (x: number, y: number): [number, number];
}

/** How far each point moves. */
export function field(
  w: number,
  h: number,
  u: Pick<Piece, 'cut' | 'x' | 'y'>,
  strength: number,
  seed: number,
): Field {
  const [l, t, r, b] = u.cut;
  const step = Math.max(12, strength * 8);
  const ramp = Math.max(2, strength * 2);
  const X = new Line(w, l, r, step, u.x, ramp);
  const Y = new Line(h, t, b, step, u.y, ramp);
  const n = X.at.length;
  const v = Float64Array.from({ length: 2 * n * Y.at.length }, (_, i) => mix(seed, i, 77) * 2 - 1);
  return (x, y) => {
    const [i, j, s] = X.spot(x);
    const [k, m, q] = Y.spot(y);
    const get = (c: number) => {
      const f = (a: number, b: number) => v[2 * (b * n + a) + c]!;
      return (f(i, k) * (1 - s) + f(j, k) * s) * (1 - q) + (f(i, m) * (1 - s) + f(j, m) * s) * q;
    };
    return [get(0) * strength * X.still(x), get(1) * strength * Y.still(y)];
  };
}

type Px = Uint8Array | Uint32Array;

/** Shifts a picture by whole pixels: first up and down, then left and right. free: how many empty pixels there are around what is drawn; it never moves over the edge of the canvas. */
export class Bend {
  private readonly dx: Int16Array;
  private readonly dy: Int16Array;
  readonly w: number;
  readonly h: number;

  constructor(w: number, h: number, u: Piece, strength: number, seed: number, free: Sides) {
    this.w = w;
    this.h = h;
    const f = field(w, h, u, strength, seed);
    const [l, t, r, b] = u.cut;
    this.dx = new Int16Array(w * h);
    this.dy = new Int16Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let [dx, dy] = f(x + 0.5, y + 0.5);
        if (x < l || !l) dx = Math.max(dx, -free[0]);
        if (x >= w - r || !r) dx = Math.min(dx, free[2]);
        if (y < t || !t) dy = Math.max(dy, -free[1]);
        if (y >= h - b || !b) dy = Math.min(dy, free[3]);
        this.dx[y * w + x] = Math.round(dx);
        this.dy[y * w + x] = Math.round(dy);
      }
    }
  }

  apply<P extends Px>(px: P): P {
    const { w, h } = this;
    const a = px.slice() as P;
    const b = px.slice() as P;
    this.pass(px, a, w, h, 1, w, this.dy);
    this.pass(a, b, h, w, w, 1, this.dx);
    return b;
  }

  /** Moves the pixels along `many` lines of n pixels each. side: from one line to the next, step: from one pixel to the next. */
  private pass(from: Px, to: Px, many: number, n: number, side: number, step: number, by: Int16Array) {
    // Where each pixel of a line went, first and last place, for this line and the one before it.
    let lo = new Int32Array(n);
    let hi = new Int32Array(n);
    let lo0 = new Int32Array(n);
    let hi0 = new Int32Array(n);
    for (let c = 0; c < many; c++) {
      const o = c * side;
      [lo, lo0] = [lo0, lo];
      [hi, hi0] = [hi0, hi];
      lo.fill(n);
      hi.fill(-1);
      let was = -1;
      const get = (k: number) => (k < 0 || k >= n ? 0 : from[o + k * step]!);
      for (let i = 0; i < n; i++) {
        let s = i - by[o + i * step]!;
        const next = s; // A line of one pixel that falls between two places takes the first of them, so that it never gets lost.
        if (i && s - was === 2) {
          const k = get(was + 1);
          if (k !== get(s) && k !== get(was)) s = was + 1;
          else lo[was + 1] = hi[was + 1] = k === get(s) ? i : i - 1;
        }
        to[o + i * step] = get(s);
        was = next;
        if (s >= 0 && s < n) {
          if (i < lo[s]!) lo[s] = i;
          if (i > hi[s]!) hi[s] = i;
        }
      }
      // Pixels that touched the line before still touch it: a gap between them is filled. Of slanted neighbours only thin lines need it.
      if (c) {
        for (let k = 0; k < n; k++) {
          const v = get(k);
          if (!v || hi[k]! < 0) continue;
          for (let e = -1; e < 2; e++) {
            const m = k + e;
            const p = o - side;
            if (m < 0 || m >= n || from[p + m * step] !== v || hi0[m]! < 0 || (e && (from[p + k * step] === v || get(m) === v))) {
              continue;
            }
            for (let i = hi[k]! + 1; i < lo0[m]!; i++) to[o + i * step] = v;
            for (let i = hi0[m]! + 1; i < lo[k]!; i++) to[o + i * step] = v;
          }
        }
      }
    }
  }
}

const freeOf = (d: Doc, frame: string): Sides => {
  let l = d.w;
  let t = d.h;
  let r = d.w;
  let b = d.h;
  for (const x of d.layers) {
    if (x.kind === 'paint') {
      const q = bounds(tilesAt(d, x.id, frame));
      if (q) {
        l = Math.min(l, q.x);
        t = Math.min(t, q.y);
        r = Math.min(r, d.w - q.x - q.w);
        b = Math.min(b, d.h - q.y - q.h);
      }
    }
  }
  return [l, t, r, b];
};

/** The k-th picture of a wobble (from 1 on), as a way to shift the frame. */
export const bendOf = (d: Doc, frame: string, k: number) => {
  const u = d.ui!;
  const o = u.wobble!;
  return new Bend(d.w, d.h, u, o.strength, mix(o.seed, k) * 2 ** 31, freeOf(d, frame));
};

// What a frame looked like when its wobble was made: this tells the ones that somebody has drawn on since.
const sums = new WeakMap<Tile, number>();
const sumOf = (t: Tile) => {
  let h = sums.get(t);
  if (h === undefined) {
    const v = new Uint32Array(t.buffer, t.byteOffset, t.length >> 2);
    h = 0x811c9dc5;
    for (const x of v) {
      h = Math.imul(h ^ x, 0x01000193);
      h ^= h >>> 13;
    }
    sums.set(t, h);
  }
  return h;
};

const looks = (d: Doc, frame: string) =>
  mix(
    ...d.layers
      .filter(l => l.kind === 'paint')
      .flatMap((l, i) =>
        [...tilesAt(d, l.id, frame)]
          .filter(([, t]) => t.some(v => v))
          .sort((a, b) => a[0] - b[0])
          .flatMap(([k, t]) => [i, k, sumOf(t)]),
      ),
  )
    .toString(36)
    .slice(2);

const wish = (d: Doc, base: string) => {
  const u = d.ui!;
  return `${looks(d, base)}/${u.cut}/${u.x}/${u.y}/${u.wobble?.strength}/${u.wobble?.seed}`;
};

/** Drawn on by hand since it was made. */
export const corrected = (d: Doc, f: Frame) => !!f.mark && looks(d, f.id) !== f.mark[1];
const bases = (d: Doc) => d.frames.filter(f => !isMade(d, f));

/** The drawing, its guides or the settings changed since the wobble was made. */
export function stale(d: Doc): boolean {
  const n = d.ui?.wobble?.n ?? 1;
  return !!d.ui && bases(d).some(b => {
    const l = madeOf(d, b.id);
    const w = drawn(d, b.id) ? n - 1 : 0;
    const now = l.length ? wish(d, b.id) : '';
    return l.length < w || l.some((f, i) => !corrected(d, f) && (i >= w || f.mark?.[0] !== now));
  });
}

/** Makes the frames of the wobble. all: also those that were corrected by hand. */
export function wobbled(d: Doc, all = false): Doc {
  const n = d.ui?.wobble?.n ?? 1;
  const gone = bases(d).flatMap(b =>
    madeOf(d, b.id)
      .filter((f, i) => (i >= n - 1 || !drawn(d, b.id)) && (all || !corrected(d, f)))
      .map(f => f.id),
  );
  d = dropFrames(d, gone);
  const cels = new Map(d.cels);
  const add: { layer: string; frame: string; cel: string }[] = [];
  const frames: Frame[] = [];
  const ends = new Map<string, string>();
  const fresh: Frame[] = [];

  for (const b of d.frames) {
    if (isMade(d, b)) continue;
    const { of: _, mark: _m, ...base } = b;
    frames.push(base);
    const had = madeOf(d, b.id);
    const many = drawn(d, b.id) ? Math.max(n - 1, had.length) : had.length;
    for (let k = 1; k <= many; k++) {
      const old = had[k - 1];
      if (old && (k >= n || (!all && corrected(d, old)))) {
        frames.push(old);
        ends.set(b.id, old.id);
        continue;
      }
      const f: Frame = { id: old?.id ?? newId(), hold: b.hold, of: b.id, mark: [wish(d, b.id), ''] };
      const bend = bendOf(d, b.id, k);
      const done = new Map<string, string>();
      for (const l of d.layers) {
        const c = l.kind === 'paint' ? l.cels[b.id] : undefined;
        if (!c) {
          if (old && l.kind === 'paint') add.push({ layer: l.id, frame: f.id, cel: '' });
          continue;
        }
        if (l.set) {
          add.push({ layer: l.id, frame: f.id, cel: c });
          continue;
        }
        let to = done.get(c);
        if (!to) {
          to = newId();
          done.set(c, to);
          const t: Tiles = d.cels.get(c) ?? EMPTY;
          const box = { x: 0, y: 0, w: d.w, h: d.h };
          cels.set(to, t.size ? tilesOf(bend.apply(read(t, box)), box, d.w, d.h) : EMPTY);
        }
        add.push({ layer: l.id, frame: f.id, cel: to });
      }
      frames.push(f);
      fresh.push(f);
      ends.set(b.id, f.id);
    }
  }

  const layers = d.layers.map(l => {
    const mine = add.filter(a => a.layer === l.id);
    if (!mine.length) return l;
    const c: Record<string, string> = { ...l.cels };
    for (const a of mine) {
      if (a.cel) c[a.frame] = a.cel;
      else delete c[a.frame];
    }
    return { ...l, cels: c };
  });
  const used = new Set(layers.flatMap(l => [...Object.values(l.cels), ...(l.set ? ['set:' + l.set] : [])]));
  const out: Doc = {
    ...d,
    layers,
    frames,
    cels: new Map([...cels].filter(([k]) => used.has(k))),
    clips: d.clips.map(c => {
      const e = ends.get(c.to);
      return e ? { ...c, to: e } : c;
    }),
  };
  const ids = new Set(fresh.map(f => f.id));
  return {
    ...out,
    frames: frames.map(f => (ids.has(f.id) ? { ...f, mark: [f.mark![0], looks(out, f.id)] as const } : f)),
  };
}

/** After a change that touched every frame alike (a colour that was deleted, another canvas): what was as it had been made still counts as made. */
export function stillMade(was: Doc, d: Doc): Doc {
  if (!d.ui || !was.ui) return d;
  return {
    ...d,
    frames: d.frames.map(f => {
      const o = was.frames.find(x => x.id === f.id);
      return f.mark && o?.mark && f.of && was.frames.some(x => x.id === f.of)
        ? {
          ...f,
          mark: [
            o.mark[0] === wish(was, f.of) ? wish(d, f.of) : f.mark[0],
            corrected(was, o) ? f.mark[1] : looks(d, f.id),
          ] as const,
        }
        : f;
    }),
  };
}
