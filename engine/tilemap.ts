// Tilesets and tilemaps. A cel of a tilemap layer is a picture like any other, so everything that shows or exports drawings
// needs to know nothing about tiles. Beside it stands which tile is in each cell, and after every change both are brought
// in line again: either the tile takes the change and all its other uses follow, or the cell becomes another tile.
import { changeLayer, layerOf, newId, setTiles, tilesAt, type Doc, type Layer } from './doc.ts';
import { AREA, EMPTY, key, keyX, keyY, read, type Tile, type Tiles } from './tiles.ts';

/** tiles: the numbers in use. next: the number of the next new one; a number is never used again. */
export interface Tileset {
  id: string;
  name: string;
  w: number;
  h: number;
  pal: string;
  next: number;
  tiles: readonly number[];
}

/** What each cell shows, row by row: 0 for nothing, or a tile and how it is turned. */
export interface TileMap {
  w: number;
  h: number;
  at: readonly number[];
}

/** Turned like this: first the two axes change places, then left and right, then up and down. Godot and Aseprite do the same. */
export const FLIP_X = 1 << 16;
export const FLIP_Y = 1 << 17;
export const SWAP = 1 << 18;
export const NUMBER = 0xffff;
export const PER_ROW = 16;
export const MAX_SHEET = 4096;
export const stripOf = (set: string) => 'set:' + set;
export const most = (s: { h: number }) => Math.min(NUMBER, PER_ROW * Math.floor(MAX_SHEET / s.h)) - 1;
const place = (s: Tileset, n: number) => ({
  x: (n % PER_ROW) * s.w,
  y: Math.floor(n / PER_ROW) * s.h,
  w: s.w,
  h: s.h,
});

/** Where pixel x, y of a turned tile is in the tile itself. */
function source(s: { w: number; h: number }, v: number, x: number, y: number): number {
  if (v & FLIP_X) x = s.w - 1 - x;
  if (v & FLIP_Y) y = s.h - 1 - y;
  return v & SWAP ? x * s.w + y : y * s.w + x;
}

export function turned(s: { w: number; h: number }, px: Uint8Array, v: number): Uint8Array {
  if (v <= NUMBER) return px;
  const o = new Uint8Array(px.length);
  for (let y = 0; y < s.h; y++) {
    for (let x = 0; x < s.w; x++) {
      o[y * s.w + x] = px[source(s, v, x, y)]!;
    }
  }
  return o;
}

export const tilePixels = (d: Doc, s: Tileset, v: number): Uint8Array =>
  turned(s, read(d.cels.get(stripOf(s.id)) ?? EMPTY, place(s, v & NUMBER)), v);

/** One more turn of what is turned already. */
export function turn(v: number, by: 'x' | 'y' | 'quarter'): number {
  if (by === 'x') return v ^ FLIP_X;
  if (by === 'y') return v ^ FLIP_Y;
  const x = !!(v & FLIP_X);
  const y = !!(v & FLIP_Y);
  const s = !!(v & SWAP);
  return (v & NUMBER) | (s ? 0 : SWAP) | (y ? 0 : FLIP_X) | (x ? FLIP_Y : 0);
}

const TURNS = (s: { w: number; h: number }) => [
  0,
  FLIP_X,
  FLIP_Y,
  FLIP_X | FLIP_Y,
  ...(s.w === s.h ? [SWAP, SWAP | FLIP_X, SWAP | FLIP_Y, SWAP | FLIP_X | FLIP_Y] : []),
];

const name = (px: Uint8Array) => {
  let a = 2166136261;
  let b = 5381;
  for (const v of px) {
    a = Math.imul(a ^ v, 16777619);
    b = (Math.imul(b, 33) + v) | 0;
  }
  return a + ',' + b;
};

const equal = (a: Uint8Array, b: Uint8Array) => {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const clear = (a: Uint8Array) => a.every(v => !v);

/** A picture that is written to in small boxes. Tiles are copied when they are first touched. */
class Draft {
  readonly t: Map<number, Tile>;
  private readonly mine = new Set<number>();
  changed = false;
  private readonly w: number;
  private readonly h: number;

  constructor(t: Tiles, w: number, h: number) {
    this.t = new Map(t);
    this.w = w;
    this.h = h;
  }

  put(px: Uint8Array, X: number, Y: number, w: number, h: number) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        this.dot(X + x, Y + y, px[y * w + x]!);
      }
    }
  }

  dot(x: number, y: number, c: number) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const k = key(x >> 8, y >> 8);
    const i = (y & 255) << 8 | x & 255;
    let t = this.t.get(k);
    if ((t?.[i] ?? 0) === c) return;
    if (!t || !this.mine.has(k)) {
      t = t ? t.slice() : new Uint8Array(AREA);
      this.t.set(k, t);
      this.mine.add(k);
    }
    t[i] = c;
    this.changed = true;
  }

  done(): Tiles {
    for (const k of this.mine) {
      if (this.t.get(k)!.every(v => !v)) this.t.delete(k);
    }
    return this.t;
  }
}

/** Brings pictures and maps in line after a change. before: how it was, when they were in line. edit: a change goes into the
 *  tile, otherwise the cell gets another tile, one of the set that looks like it, or a new one. */
export function inLine(before: Doc, d: Doc, edit: boolean): Doc {
  if (!d.sets || (d === before)) return d;
  let sets = d.sets;
  let maps = d.maps ?? {};
  let cels = new Map(d.cels);
  let layers = d.layers;
  let dirty = false;

  // A layer whose palette was changed can't share tiles with the others any more.
  for (const l of d.layers) {
    const s = l.set && sets[l.set];
    if (!s || s.pal === l.pal) continue;
    const id = newId();
    sets = { ...sets, [id]: { id, name: s.name, w: s.w, h: s.h, pal: l.pal, next: 1, tiles: [] } };
    layers = layers.map(x => (x.id === l.id ? { ...x, set: id } : x));
    const m = { ...maps };
    for (const c of Object.values(l.cels)) delete m[c];
    maps = m;
    dirty = true;
  }

  for (const s0 of Object.values(sets)) {
    const users = layers.filter(l => l.set === s0.id);
    if (!users.length) continue;
    let s = s0;
    const W = Math.ceil(d.w / s.w);
    const H = Math.ceil(d.h / s.h);
    const strip = new Draft(cels.get(stripOf(s.id)) ?? EMPTY, PER_ROW * s.w, MAX_SHEET);
    const size = s.w * s.h;
    const pics = new Map<number, Uint8Array>();
    const pic = (n: number) => {
      let p = pics.get(n);
      if (!p) {
        p = read(strip.t, place(s, n));
        pics.set(n, p);
      }
      return p;
    };
    /** how a tile was before this change took hold of it */
    const was = new Map<number, Uint8Array>();
    let known: Map<string, number[]> | null = null;
    const find = (px: Uint8Array): number => {
      if (!known) {
        known = new Map();
        for (const n of s.tiles) {
          known.set(name(pic(n)), [...(known.get(name(pic(n))) ?? []), n]);
        }
      }
      for (const t of TURNS(s)) {
        /* the tile that looks like px when it is turned by t */
        const back = new Uint8Array(size);
        for (let y = 0; y < s.h; y++) {
          for (let x = 0; x < s.w; x++) {
            back[source(s, t, x, y)] = px[y * s.w + x]!;
          }
        }
        for (const n of known.get(name(back)) ?? []) {
          if (equal(pic(n), back)) return n | t;
        }
      }
      return 0;
    };
    const make = (px: Uint8Array): number => {
      if (s.next > most(s)) throw new Error(`"${s.name}" is full: ${most(s)} tiles.`);
      const n = s.next;
      s = { ...s, next: n + 1, tiles: [...s.tiles, n] };
      pics.set(n, px);
      const p = place(s, n);
      strip.put(px, p.x, p.y, s.w, s.h);
      known?.set(name(px), [...(known.get(name(px)) ?? []), n]);
      return n;
    };
    const drafts = new Map<string, Draft>();
    const draft = (c: string) => {
      let x = drafts.get(c);
      if (!x) {
        x = new Draft(cels.get(c) ?? EMPTY, d.w, d.h);
        drafts.set(c, x);
      }
      return x;
    };
    const at = new Map<string, number[]>();
    const touched = new Set<number>();
    const all = new Set(users.flatMap(l => Object.values(l.cels)));
    // Cells at the right and lower edge of the canvas may be cut off. What can't be seen of a tile counts as unchanged.
    const shown = (x: number, y: number) => ({ w: Math.min(s.w, d.w - x * s.w), h: Math.min(s.h, d.h - y * s.h) });

    for (const c of all) {
      const now = cels.get(c) ?? EMPTY;
      const had = maps[c];
      const fresh = !had || had.w !== W || had.h !== H || before.w !== d.w || before.h !== d.h;
      const old = before.cels.get(c) ?? EMPTY;
      const list = fresh ? Array<number>(W * H).fill(0) : [...had.at];
      let moved = fresh;
      at.set(c, list);
      if (!fresh && now === old && had === before.maps?.[c]) continue;
      const cells = new Set<number>();
      if (fresh) {
        for (let i = 0; i < W * H; i++) cells.add(i);
      } else {
        for (const k of new Set([...now.keys(), ...old.keys()])) {
          if (now.get(k) === old.get(k)) continue;
          for (let y = Math.floor(keyY(k) * 256 / s.h); y < H && y * s.h < (keyY(k) + 1) * 256; y++) {
            for (let x = Math.floor(keyX(k) * 256 / s.w); x < W && x * s.w < (keyX(k) + 1) * 256; x++) {
              cells.add(y * W + x);
            }
          }
        }
        if (had !== before.maps?.[c]) {
          had.at.forEach((v, i) => {
            if (v !== before.maps?.[c]?.at[i]) cells.add(i);
          });
        }
      }
      for (const i of cells) {
        const x = i % W;
        const y = Math.floor(i / W);
        const px = read(draft(c).t, { x: x * s.w, y: y * s.h, w: s.w, h: s.h });
        const v = list[i]!;
        const see = shown(x, y);
        const want = v ? turned(s, was.get(v & NUMBER) ?? pic(v & NUMBER), v) : new Uint8Array(size);
        let diff = false;
        for (let q = 0; q < see.h && !diff; q++) {
          for (let p = 0; p < see.w; p++) {
            if (px[q * s.w + p] !== want[q * s.w + p]) {
              diff = true;
              break;
            }
          }
        }
        if (!diff) continue;
        if (v && edit && !fresh) {
          const n = v & NUMBER;
          const t = touched.has(n) ? pic(n) : pic(n).slice();
          for (let q = 0; q < see.h; q++) {
            for (let p = 0; p < see.w; p++) {
              if (px[q * s.w + p] !== want[q * s.w + p]) t[source(s, v, p, q)] = px[q * s.w + p]!;
            }
          }
          if (!was.has(n)) was.set(n, pic(n));
          pics.set(n, t);
          touched.add(n);
          continue;
        }
        moved = true;
        if (see.w < s.w || see.h < s.h) {
          for (let q = 0; q < s.h; q++) {
            for (let p = 0; p < s.w; p++) {
              if (p >= see.w || q >= see.h) px[q * s.w + p] = want[q * s.w + p]!;
            }
          }
        }
        list[i] = clear(px) ? 0 : find(px) || make(px);
      }
      if (moved) {
        maps = { ...maps, [c]: { w: W, h: H, at: list } };
        dirty = true;
      }
    }

    if (touched.size) {
      for (const n of touched) {
        const p = place(s, n);
        strip.put(pic(n), p.x, p.y, s.w, s.h);
      }
      for (const [c, l] of at) {
        l.forEach((v, i) => {
          if (touched.has(v & NUMBER)) {
            draft(c).put(turned(s, pic(v & NUMBER), v), (i % W) * s.w, Math.floor(i / W) * s.h, s.w, s.h);
          }
        });
      }
    }
    for (const [c, x] of drafts) {
      if (x.changed) {
        cels.set(c, x.done());
        dirty = true;
      }
    }
    if (strip.changed) {
      cels.set(stripOf(s.id), strip.done());
      dirty = true;
    }
    if (s !== s0) {
      sets = { ...sets, [s.id]: s };
      dirty = true;
    }
  }

  const lost = Object.keys(maps).filter(c => !layers.some(l => l.set && Object.values(l.cels).includes(c)));
  const idle = Object.keys(sets).filter(id => !layers.some(l => l.set === id));
  if (lost.length) {
    maps = Object.fromEntries(Object.entries(maps).filter(([c]) => !lost.includes(c)));
    dirty = true;
  }
  if (idle.length) {
    sets = Object.fromEntries(Object.entries(sets).filter(([id]) => !idle.includes(id)));
    cels = new Map([...cels].filter(([c]) => !idle.some(id => c === stripOf(id))));
    dirty = true;
  }
  return dirty ? { ...d, layers, sets, maps, cels } : d;
}

/** Makes a tilemap of a layer: its picture is cut into tiles, and equal ones become one. */
export function asTiles(d: Doc, layer: string, w: number, h: number, title: string): Doc {
  const l = layerOf(d, layer);
  if (!l || l.kind !== 'paint' || l.set) return d;
  const id = newId();
  const n: Doc = {
    ...changeLayer(d, layer, { set: id }),
    sets: { ...d.sets, [id]: { id, name: title, w, h, pal: l.pal, next: 1, tiles: [] } },
  };
  return inLine(d, n, false);
}

/** The picture stays, its tiles are forgotten. */
export function noTiles(d: Doc, layer: string): Doc {
  const l = layerOf(d, layer);
  if (!l?.set) return d;
  const layers = d.layers.map(x => {
    if (x !== l) return x;
    const { set: _, ...rest } = x;
    return rest as Layer;
  });
  return inLine(d, { ...d, layers }, false);
}

export const setOf = (d: Doc, layer: string): Tileset | undefined => {
  const s = layerOf(d, layer)?.set;
  return s ? d.sets?.[s] : undefined;
};

export const mapOf = (d: Doc, layer: string, frame: string): TileMap | undefined =>
  d.maps?.[layerOf(d, layer)?.cels[frame] ?? ''];

/** Puts tiles into cells: [column, row, tile]. */
export function placed(
  d: Doc,
  layer: string,
  frame: string,
  cells: readonly (readonly [number, number, number])[],
): Doc {
  const s = setOf(d, layer);
  if (!s) return d;
  const W = Math.ceil(d.w / s.w);
  const H = Math.ceil(d.h / s.h);
  const at = [...(mapOf(d, layer, frame)?.at ?? Array<number>(W * H).fill(0))];
  const x = new Draft(tilesAt(d, layer, frame), d.w, d.h);
  let any = false;
  for (const [c, r, v] of cells) {
    if (c < 0 || r < 0 || c >= W || r >= H || at[r * W + c] === v) continue;
    any = true;
    at[r * W + c] = v;
    x.put(v ? tilePixels(d, s, v) : new Uint8Array(s.w * s.h), c * s.w, r * s.h, s.w, s.h);
  }
  if (!any) return d;
  const n = setTiles(d, layer, frame, x.changed ? x.done() : new Map(x.t));
  const c = layerOf(n, layer)!.cels[frame]!;
  return { ...n, maps: { ...n.maps, [c]: { w: W, h: H, at } } };
}

/** How often each tile is used, in all frames. */
export function uses(d: Doc, set: string): Map<number, number> {
  const n = new Map<number, number>();
  for (const c of new Set(d.layers.filter(l => l.set === set).flatMap(l => Object.values(l.cels)))) {
    for (const v of d.maps?.[c]?.at ?? []) {
      if (v) n.set(v & NUMBER, (n.get(v & NUMBER) ?? 0) + 1);
    }
  }
  return n;
}

/** Takes tiles out that nothing uses. Their numbers stay empty, so no other tile changes its place in the game. */
export function dropTiles(d: Doc, set: string, list: readonly number[]): Doc {
  const s = d.sets?.[set];
  if (!s) return d;
  const used = uses(d, set);
  const go = list.filter(n => s.tiles.includes(n) && !used.has(n));
  if (!go.length) return d;
  const x = new Draft(d.cels.get(stripOf(set)) ?? EMPTY, PER_ROW * s.w, MAX_SHEET);
  for (const n of go) {
    const p = place(s, n);
    x.put(new Uint8Array(s.w * s.h), p.x, p.y, s.w, s.h);
  }
  return {
    ...d,
    cels: new Map(d.cels).set(stripOf(set), x.done()),
    sets: { ...d.sets, [set]: { ...s, tiles: s.tiles.filter(n => !go.includes(n)) } },
  };
}

/** A new tile, empty or a copy, to draw on. */
export function addTile(d: Doc, set: string, from = 0): [Doc, number] {
  const s = d.sets![set]!;
  const n = s.next;
  if (n > most(s)) throw new Error(`"${s.name}" is full: ${most(s)} tiles.`);
  const x = new Draft(d.cels.get(stripOf(set)) ?? EMPTY, PER_ROW * s.w, MAX_SHEET);
  const p = place(s, n);
  if (from) x.put(tilePixels(d, s, from), p.x, p.y, s.w, s.h);
  return [
    {
      ...d,
      cels: new Map(d.cels).set(stripOf(set), x.done()),
      sets: { ...d.sets, [set]: { ...s, next: n + 1, tiles: [...s.tiles, n] } },
    },
    n,
  ];
}

/** The size of the picture of a tileset: 16 tiles in a row, each at the place of its number, the first place empty. */
export const sheetSize = (s: Tileset) => ({ w: PER_ROW * s.w, h: Math.ceil(s.next / PER_ROW) * s.h });

/** A tileset out of a picture, tile 1 first. */
export function setFrom(
  px: readonly Uint8Array[],
  s: Omit<Tileset, 'next' | 'tiles'>,
): { set: Tileset; strip: Tiles } {
  const set: Tileset = { ...s, next: px.length + 1, tiles: px.map((_, i) => i + 1) };
  const x = new Draft(EMPTY, PER_ROW * s.w, MAX_SHEET);
  px.forEach((p, i) => {
    const q = place(set, i + 1);
    x.put(p, q.x, q.y, s.w, s.h);
  });
  return { set, strip: x.done() };
}
