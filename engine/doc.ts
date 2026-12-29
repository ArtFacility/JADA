// A drawing: layers, frames, and cels (what one layer shows in one frame). It is never changed in place. Every edit makes a new
// one that shares all it can with the old one, so undo is a list of drawings.
import { EMPTY, mapped, read, tilesOf, bounds, type Box, type Tiles } from './tiles.ts';
import type { Local, Palette } from './palette.ts';
import type { TileMap, Tileset } from './tilemap.ts';
import type { Piece } from './piece.ts';

export type Mode = 'draw' | 'pixel' | 'ui';
export const MAX_STILL = 4096;
export const MAX_ANIM = 2048;

export interface Layer {
  id: string;
  name: string;
  kind: 'paint' | 'ref';
  /** the palette: the id of a palette item, or own:… for one of this file */
  pal: string;
  /** which cel each frame shows. Two frames with the same cel are linked: they are one drawing */
  cels: Readonly<Record<string, string>>;
  hidden?: boolean;
  locked?: boolean;
  /** paint only where there is paint */
  keep?: boolean;
  /** the outlines that fill respects */
  anchor?: boolean;
  /** a tilemap, with this tileset */
  set?: string;
  /** a picture to draw after. Never exported */
  ref?: { file: string; x: number; y: number; w: number; h: number; dim: number };
}

/** hold: for how many steps of the clip this frame stays. */
export interface Frame {
  id: string;
  hold: number;
  name?: string;
  /** made from this frame, as a step of its wobble */
  of?: string;
  /** what it was made from, and what it looked like then */
  mark?: readonly [string, string];
}

export interface Clip {
  id: string;
  name: string;
  from: string;
  to: string;
  fps: number;
  loop: 'loop' | 'once' | 'pingpong';
}

export interface Doc {
  version: 1;
  w: number;
  h: number;
  mode: Mode;
  layers: readonly Layer[];
  frames: readonly Frame[];
  clips: readonly Clip[];
  fps: number;
  cels: ReadonlyMap<string, Tiles>;
  /** what this file changes about shared palettes */
  local: Readonly<Record<string, Local>>;
  /** palettes of this file only */
  own: Readonly<Record<string, Palette>>;
  /** tilesets. The picture of one is the cel set:<id>, 16 tiles in a row */
  sets?: Readonly<Record<string, Tileset>>;
  /** which tiles a cel of a tilemap shows */
  maps?: Readonly<Record<string, TileMap>>;
  /** a piece of a game's interface */
  ui?: Piece;
  /** a texture that repeats: strokes, fills and moves go over the edge */
  wrap?: boolean;
  /** how it goes to the games */
  out?: { scale: number; smooth: boolean };
}

export const newId = () =>
  [...crypto.getRandomValues(new Uint8Array(5))].map(b => b.toString(16).padStart(2, '0')).join('');

const paint = (name: string, pal: string): Layer => ({ id: newId(), name, kind: 'paint', pal, cels: {} });

export function newDoc(w: number, h: number, pal: string | Palette, mode: Mode = 'draw'): Doc {
  const own: Record<string, Palette> = {};
  if (typeof pal !== 'string') {
    const id = newId();
    own[id] = pal;
    pal = 'own:' + id;
  }
  return {
    version: 1,
    w,
    h,
    mode,
    layers: [paint('Layer 1', pal)],
    frames: [{ id: newId(), hold: 1 }],
    clips: [],
    fps: 12,
    cels: new Map(),
    local: {},
    own,
  };
}

export const layerOf = (d: Doc, id: string) => d.layers.find(l => l.id === id);

export const frameAt = (d: Doc, id: string) => d.frames.findIndex(f => f.id === id);

export const tilesAt = (d: Doc, layer: string, frame: string): Tiles => {
  const c = layerOf(d, layer)?.cels[frame];
  return (c && d.cels.get(c)) || EMPTY;
};

const setLayer = (d: Doc, id: string, f: (l: Layer) => Layer): Doc => ({
  ...d,
  layers: d.layers.map(l => (l.id === id ? f(l) : l)),
});

export const changeLayer = (d: Doc, id: string, p: Partial<Layer>): Doc =>
  setLayer(d, id, l => ({ ...l, ...p }));

/** Puts a new picture in a cel. Frames that are linked to it get it too. */
export function setTiles(d: Doc, layer: string, frame: string, t: Tiles): Doc {
  if (t === tilesAt(d, layer, frame)) return d;
  const had = layerOf(d, layer)?.cels[frame];
  const id = had ?? newId();
  const cels = new Map(d.cels);
  cels.set(id, t);
  return had
    ? { ...d, cels }
    : { ...setLayer(d, layer, l => ({ ...l, cels: { ...l.cels, [frame]: id } })), cels };
}

/** Drops cels no layer shows any more. */
export function tidy(d: Doc): Doc {
  const used = new Set(d.layers.flatMap(l => [...Object.values(l.cels), ...(l.set ? ['set:' + l.set] : [])]));
  return [...d.cels.keys()].every(k => used.has(k))
    ? d
    : { ...d, cels: new Map([...d.cels].filter(([k]) => used.has(k))) };
}

// ---- Layers. The first in the list is the lowest ----
export function freeName(taken: readonly string[], stem: string): string {
  for (let i = 1; ; i++) {
    if (!taken.includes(`${stem} ${i}`)) return `${stem} ${i}`;
  }
}

const put = <X>(l: readonly X[], i: number, ...x: X[]) => [...l.slice(0, i), ...x, ...l.slice(i)];

export function addLayer(d: Doc, above: string, p: Partial<Layer> = {}): [Doc, string] {
  const at = d.layers.findIndex(l => l.id === above);
  const l = {
    ...paint(
      freeName(d.layers.map(x => x.name), p.kind === 'ref' ? 'Reference' : 'Layer'),
      d.layers[at]?.pal ?? d.layers[0]!.pal,
    ),
    ...p,
  };
  return [{ ...d, layers: put(d.layers, at < 0 ? d.layers.length : at + 1, l) }, l.id];
}

export function copyLayer(d: Doc, id: string): [Doc, string] {
  const l = layerOf(d, id);
  if (!l) return [d, id];
  const cels = new Map(d.cels);
  const as: Record<string, string> = {};
  for (const c of new Set(Object.values(l.cels))) {
    as[c] = newId();
    cels.set(as[c]!, d.cels.get(c) ?? EMPTY);
  }
  const n: Layer = {
    ...l,
    id: newId(),
    name: l.name.replace(/ copy( \d+)?$/, '') + ' copy',
    cels: Object.fromEntries(Object.entries(l.cels).map(([f, c]) => [f, as[c]!])),
  };
  delete n.anchor;
  return [{ ...d, cels, layers: put(d.layers, d.layers.indexOf(l) + 1, n) }, n.id];
}

export const dropLayer = (d: Doc, id: string): Doc =>
  d.layers.filter(l => l.kind === 'paint' && l.id !== id).length
    ? tidy({ ...d, layers: d.layers.filter(l => l.id !== id) })
    : d;

export function moveLayer(d: Doc, id: string, to: number): Doc {
  const l = layerOf(d, id);
  if (!l) return d;
  const rest = d.layers.filter(x => x !== l);
  return { ...d, layers: put(rest, Math.max(0, Math.min(rest.length, to)), l) };
}

/** Paints one picture over another. */
export function over(low: Tiles, top: Tiles): Tiles {
  if (!top.size) return low;
  const out = new Map(low);
  for (const [k, t] of top) {
    const b = out.get(k);
    if (!b) {
      out.set(k, t);
      continue;
    }
    const n = b.slice();
    for (let i = 0; i < n.length; i++) {
      if (t[i]) n[i] = t[i]!;
    }
    out.set(k, n);
  }
  return out;
}

/** Puts a layer onto the one below it. Null if there is none to take it. */
export function mergeDown(d: Doc, id: string, table: (from: Layer, to: Layer) => Uint8Array): Doc | null {
  const i = d.layers.findIndex(l => l.id === id);
  const top = d.layers[i];
  const low = d.layers[i - 1];
  if (!top || !low || top.kind !== 'paint' || low.kind !== 'paint') return null;
  const cels = new Map(d.cels);
  const as: Record<string, string> = {};
  const made = new Map<string, string>();
  const m = table(top, low);
  for (const f of d.frames) {
    const a = top.cels[f.id];
    const b = low.cels[f.id];
    if (!a && !b) continue;
    const k = `${a}/${b}`;
    let c = made.get(k);
    if (!c) {
      c = newId();
      made.set(k, c);
      cels.set(c, over((b && d.cels.get(b)) || EMPTY, mapped((a && d.cels.get(a)) || EMPTY, m)));
    }
    as[f.id] = c;
  }
  const n: Layer = { ...low, cels: as };
  if (top.anchor) n.anchor = true;
  return tidy({ ...d, cels, layers: d.layers.flatMap(l => (l === top ? [] : l === low ? [n] : [l])) });
}

export const setAnchor = (d: Doc, id: string | null): Doc => ({
  ...d,
  layers: d.layers.map(l => {
    if (!!l.anchor === (l.id === id)) return l;
    const n = { ...l };
    if (l.id === id) n.anchor = true;
    else delete n.anchor;
    return n;
  }),
});

// ---- The canvas ----
/** Another size. dx, dy: where the old top left corner goes. */
export function resize(d: Doc, w: number, h: number, dx: number, dy: number): Doc {
  const cels = new Map<string, Tiles>();
  for (const [k, t] of d.cels) {
    if (k.startsWith('set:')) {
      cels.set(k, t);
      continue;
    }
    const b = bounds(t);
    cels.set(k, b ? tilesOf(read(t, b), { ...b, x: b.x + dx, y: b.y + dy }, w, h) : EMPTY);
  }
  return {
    ...d,
    w,
    h,
    cels,
    layers: d.layers.map(l =>
      l.ref ? { ...l, ref: { ...l.ref, x: l.ref.x + dx, y: l.ref.y + dy } } : l,
    ),
  };
}

/** The box around everything painted in any frame. */
export function content(d: Doc): Box | null {
  let r: Box | null = null;
  for (const l of d.layers) {
    if (l.kind === 'paint') {
      for (const c of new Set(Object.values(l.cels))) {
        const b = bounds(d.cels.get(c) ?? EMPTY);
        if (b) r = r ? join(r, b) : b;
      }
    }
  }
  return r;
}

export const join = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
};

/** The bytes of pixels a drawing has that another one does not share. */
export function newBytes(d: Doc, old: Doc): number {
  let n = 0;
  for (const [k, t] of d.cels) {
    const o = old.cels.get(k);
    if (o === t) continue;
    for (const [i, x] of t) {
      if (o?.get(i) !== x) n += x.length;
    }
  }
  return n;
}
