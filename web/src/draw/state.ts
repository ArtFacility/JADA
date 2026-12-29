// The open drawing: what it is, what is chosen in it, and undo.
import { newBytes, newDoc, layerOf, tilesAt, type Doc, type Layer } from '../../../engine/doc.ts';
import { History } from '../../../engine/history.ts';
import { STARTER, tableOf, type Local, type Palette } from '../../../engine/palette.ts';
import { face, has, layersOf, ownHeights, partOf, type Part } from '../../../engine/parts.ts';
import { HIGH, MIDDLE } from '../../../engine/height.ts';
import { paletteFor } from '../../../engine/render.ts';
import type { Dither } from '../../../engine/pixel.ts';
import { inLine } from '../../../engine/tilemap.ts';
import type { Tiles } from '../../../engine/tiles.ts';
import { fit, START, type View } from '../../../engine/view.ts';
import type { Ground } from './gl.ts';
import { kept } from '../api.ts';
import { Store } from '../tiny.ts';
import { toast } from '../store.ts';

/** What undo brings back. sel: the selection, or null for everything. */
export interface State {
  doc: Doc;
  sel: Tiles | null;
}

export type Tool =
  | 'brush'
  | 'eraser'
  | 'shade'
  | 'curve'
  | 'shape'
  | 'fill'
  | 'select'
  | 'move'
  | 'pick'
  | 'hand'
  | 'tile'
  | 'guide';

export type Shape = 'line' | 'rect' | 'ellipse' | 'polygon';
export type SelKind = 'rect' | 'lasso' | 'wand' | 'colour';
/** What a fill respects. */
export type Look = 'anchor' | 'layer' | 'all';

/** What a tool remembers. Each has its own, and uses the part it needs. */
export interface Settings {
  size: number;
  square: boolean;
  smooth: number;
  taperIn: number;
  taperOut: number;
  shape: Shape;
  body: 'line' | 'fill' | 'both';
  sel: SelKind;
  all: boolean;
  lighter: boolean;
  /** the bucket */
  fill: 'spot' | 'loop';
  look: Look;
  gap: number;
  over: number;
  frames: boolean;
  /** raising and lowering heights */
  strength: number;
  soft: number;
  /** a pattern instead of a full surface; level in percent; both: the second colour in between */
  dither: Dither | '';
  level: number;
  both: boolean;
}

const BASIC: Settings = {
  size: 12,
  square: false,
  smooth: 35,
  taperIn: 0,
  taperOut: 0,
  shape: 'line',
  body: 'line',
  sel: 'rect',
  all: false,
  lighter: false,
  fill: 'spot',
  look: 'anchor',
  gap: 4,
  over: 2,
  frames: false,
  strength: 30,
  soft: 100,
  dither: '',
  level: 50,
  both: false,
};

const TOOL_BASICS: Record<Tool, Partial<Settings>> = {
  brush: {},
  eraser: { size: 30, smooth: 0 },
  shade: { size: 30 },
  curve: { size: 8, smooth: 0 },
  shape: { size: 6, smooth: 0 },
  fill: {},
  select: {},
  move: {},
  pick: {},
  hand: {},
  tile: {},
  guide: {},
};

/** Pixel art starts with other settings, and remembers its own. */
const PIXEL_BASICS: typeof TOOL_BASICS = {
  ...TOOL_BASICS,
  brush: { size: 1, smooth: 0 },
  eraser: { size: 1, smooth: 0 },
  shade: { size: 1, smooth: 0 },
  curve: { size: 1, smooth: 0 },
  shape: { size: 1, smooth: 0 },
  fill: { look: 'layer', gap: 0, over: 0 },
};

/** On heights the brush that raises is the main one, and it starts upwards. */
const HIGH_BASICS = (of: typeof TOOL_BASICS): typeof TOOL_BASICS => ({
  ...of,
  shade: { ...of.shade, lighter: true },
});

type Book = 'draw' | 'pixel' | 'high' | 'highpixel';
type Sets = Record<Tool, Settings>;

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(kept('jada-draw')) ?? '{}');
  } catch {
    return {};
  }
})();

const booked = (of: typeof TOOL_BASICS, had: Partial<Sets> | undefined) =>
  Object.fromEntries(Object.entries(of).map(([k, v]) => [k, { ...BASIC, ...v, ...had?.[k as Tool] }])) as Sets;

const books: Record<Book, Sets> = {
  draw: booked(TOOL_BASICS, saved.sets),
  pixel: booked(PIXEL_BASICS, saved.pixel),
  high: booked(HIGH_BASICS(TOOL_BASICS), saved.high),
  highpixel: booked(HIGH_BASICS({ ...PIXEL_BASICS, shade: { size: 4 } }), saved.highpixel),
};
let book: Book = 'draw';

export const ed = new Store({
  ...({ doc: newDoc(1024, 1024, STARTER()), sel: null } as State),
  frame: '',
  layer: '',
  /** which part is open: that of the chosen layer. Set by itself */
  part: 'paint' as Part,
  open: false,
  /** only looking, and why */
  look: '',
  tool: (['tile', 'guide'].includes(saved.tool) ? 'brush' : saved.tool ?? 'brush') as Tool,
  sets: books.draw,
  slot: 1,
  slot2: 5,
  /** paint only over these slots; empty for all */
  over: [] as number[],
  mirror: { x: false, y: false },
  pen: { on: true, min: 0.15, curve: 1, ...saved.pen } as { on: boolean; min: number; curve: number },
  view: START,
  ground: (saved.ground ?? 'check') as Ground,
  grid: (saved.grid ?? true) as boolean,
  variant: '',
  bare: false,
  /** the strip of frames and single keys for them */
  quick: false,
  /** frames chosen together; empty when it is only the one */
  picked: [] as string[],
  /** frames show although there is one */
  strip: false,
  onion: {
    on: false,
    before: 2,
    after: 1,
    strength: 0.45,
    tint: 0.7,
    all: false,
    was: '#e0604a',
    next: '#4a9ae0',
    ...saved.onion,
  } as {
    on: boolean;
    before: number;
    after: number;
    strength: number;
    tint: number;
    all: boolean;
    was: string;
    next: string;
  },
  /** which guides the tool moves */
  guide: 'cut' as 'cut' | 'room',
  /** the tile to place, with how it is turned */
  tile: 0,
  tiling: (saved.tiling ?? 'edit') as 'edit' | 'make',
  /** the small window: 0 fits, otherwise so many times */
  mini: (saved.mini ?? 0) as number,
  /** how wide the two parts on the right are; 0 as they come */
  wide: { right: 0, piece: 0, high: 0, ...saved.wide } as { right: number; piece: number; high: number },
  /** how strongly the painting shows over its heights on the canvas, in percent */
  through: (saved.through ?? 30) as number,
  /** the painting lies on the heights under the lamp */
  skin: (saved.skin ?? true) as boolean,
  shut: (saved.shut ?? []) as string[],
  canUndo: false,
  canRedo: false,
});

const KEEP = [
  'tool',
  'sets',
  'ground',
  'grid',
  'pen',
  'shut',
  'onion',
  'tiling',
  'mini',
  'wide',
  'skin',
  'through',
] as const;
let wrote = '';

// ---- The two parts: the painting and its heights ----
export const layerPart = (d: Doc, id: string): Part | undefined => {
  const l = layerOf(d, id);
  return l && partOf(d, l, sharedPalette);
};

/** The layers of the part that is open, the lowest first. */
export const here = (): readonly Layer[] => layersOf(ed.v.doc, ed.v.part, sharedPalette);

type Kept = Pick<typeof ed.v, 'tool' | 'slot' | 'slot2' | 'over' | 'layer'>;
let parts: Partial<Record<Part, Kept>> = {};

const bookOf = (d: Doc, p: Part): Book => (
  p === 'high' ? (d.mode === 'pixel' ? 'highpixel' : 'high') : d.mode === 'pixel' ? 'pixel' : 'draw'
);

const turnTo = (b: Book, curSets = ed.v.sets) => {
  if (b === book) return {};
  books[book] = curSets;
  book = b;
  return { sets: books[b] };
};

/** The colours to begin with in a palette. */
const firstSlots = (d: Doc, l: Layer | undefined, had = 5) => {
  const s = l ? paletteFor(d, l.pal, sharedPalette).slots.map(s => s.n) : [];
  return {
    slot: !s.length || s.includes(1) ? 1 : s[0]!,
    slot2: !s.length || s.includes(had) ? had : s[1] ?? s[0]!,
    over: [] as number[],
  };
};

const GROUND = { tool: 'shade' as Tool, slot: HIGH, slot2: MIDDLE, over: [] as number[] };

/** The layer that was chosen last in a part, if it is still there. */
export const lastIn = (p: Part): string => {
  const id = parts[p]?.layer ?? '';
  return layerPart(ed.v.doc, id) === p
    ? id
    : layersOf(ed.v.doc, p, sharedPalette).findLast(l => l.kind === 'paint')?.id ?? '';
};

// Sync part, tool book, and per-part state atomically before notifying subscribers (no re-entrant ed.set).
const rawSet = ed.set.bind(ed);
let keptSnap = KEEP.map(k => ed.v[k]);
ed.set = p => {
  rawSet(cur => {
    const patch = typeof p === 'function' ? p(cur) : p;
    let next = { ...cur, ...patch };
    const part = next.open ? layerPart(next.doc, next.layer) : undefined;
    if (part) {
      if (part === next.part || 'part' in patch) {
        const b = bookOf(next.doc, part);
        if (b !== book) next = { ...next, ...turnTo(b, next.sets) };
      } else {
        const { layer: _, ...had } = parts[part] ?? {
          layer: '',
          ...(part === 'high'
            ? GROUND
            : { tool: 'brush' as Tool, ...firstSlots(next.doc, layerOf(next.doc, next.layer)) }),
        };
        next = { ...next, part, ...turnTo(bookOf(next.doc, part), next.sets), ...had };
      }
      parts[part] = {
        tool: next.tool,
        slot: next.slot,
        slot2: next.slot2,
        over: next.over,
        layer: next.layer,
      };
    }
    return next;
  });
};

ed.sub(() => {
  const v = ed.v;
  if (KEEP.every((k, i) => v[k] === keptSnap[i])) return;
  keptSnap = KEEP.map(k => v[k]);
  books[book] = v.sets;
  const t = JSON.stringify({
    ...Object.fromEntries(KEEP.map(k => [k, v[k]])),
    sets: books.draw,
    pixel: books.pixel,
    high: books.high,
    highpixel: books.highpixel,
  });
  if (t !== wrote) localStorage.setItem(kept('jada-draw'), (wrote = t));
});

/** What the tools want drawn over the canvas: a line being drawn, and where the last stroke ended. */
export const hint: { path: number[] | null; last: [number, number] | null } = { path: null, last: null };

export const history = new History<State>((a, b) => (a.doc === b.doc ? 0 : newBytes(a.doc, b.doc)));

/** Keeps what is chosen pointing at something that exists. */
const chosen = (doc: Doc, part = ed.v.part, frame = ed.v.frame, layer = ed.v.layer) => ({
  frame: doc.frames.some(f => f.id === frame) ? frame : doc.frames[0]!.id,
  layer: layerOf(doc, layer)
    ? layer
    : (
        layersOf(doc, part, sharedPalette).findLast(l => l.kind === 'paint') ??
        doc.layers.findLast(l => l.kind === 'paint') ??
        doc.layers[0]!
      ).id,
});

const show = (s: State, extra: Partial<typeof ed.v> = {}) => ed.set({
  ...extra,
  ...s,
  ...chosen(s.doc, extra.part ?? ed.v.part, extra.frame ?? ed.v.frame, extra.layer ?? ed.v.layer),
  canUndo: history.canUndo,
  canRedo: history.canRedo,
});

/** Opens a drawing; undo starts afresh. */
export function open(doc: Doc, again = false) {
  const part: Part =
    (again && layerPart(doc, ed.v.layer)) ||
    (has(doc, 'high', sharedPalette) && face(doc, sharedPalette).layers.every(l => partOf(doc, l, sharedPalette) === 'high')
      ? 'high'
      : 'paint');
  if (!again) parts = {};
  const sets = turnTo(bookOf(doc, part));
  const tool = ['tile', 'guide'].includes(ed.v.tool) ? ('brush' as Tool) : ed.v.tool;
  const l = layersOf(doc, part, sharedPalette).find(l => l.kind === 'paint');
  hint.path = null;
  if (!again) hint.last = null;
  history.start({ doc, sel: null });
  ed.set({
    open: true,
    doc,
    sel: null,
    part,
    ...sets,
    ...(again
      ? chosen(doc, part)
      : {
          ...chosen(doc, part, '', ''),
          picked: [],
          strip: false,
          ...(part === 'high' ? GROUND : { tool, ...firstSlots(doc, l, ed.v.slot2) }),
        }),
    canUndo: history.canUndo,
    canRedo: history.canRedo,
  });
  if (!again) fitView();
}

/** One change, which is one step of undo. Changes with the same key right after each other are one step together. */
export function commit(p: Partial<State>, label: string, key = '', choose: Partial<typeof ed.v> = {}) {
  if (p.doc && p.doc !== ed.v.doc && ed.v.look) {
    toast(ed.v.look, true);
    return;
  }
  const s: State = { doc: ed.v.doc, sel: ed.v.sel, ...p };
  if (s.doc.sets) {
    try {
      s.doc = inLine(ed.v.doc, s.doc, ed.v.tiling === 'edit');
    } catch (e) {
      toast((e as Error).message, true);
      return;
    }
  }
  if (s.doc === ed.v.doc && s.sel === ed.v.sel) {
    if (Object.keys(choose).length) ed.set(choose);
    return;
  }
  history.push(s, label, key);
  show(s, choose);
}

/** Undo goes to the frame it brings back, or stays near one it takes away. */
function near(doc: Doc): Partial<typeof ed.v> {
  const old = ed.v.doc.frames;
  const back = doc.frames.find(f => !old.some(o => o.id === f.id));
  const gone = !doc.frames.some(f => f.id === ed.v.frame);
  if (back) return { frame: back.id, picked: [] };
  if (gone) {
    return {
      frame: doc.frames[Math.max(0, Math.min(doc.frames.length, old.findIndex(f => f.id === ed.v.frame)) - 1)]!.id,
      picked: [],
    };
  }
  return {};
}

export function undo() {
  if (ed.v.look) return;
  const s = history.undo();
  if (s) show(s.state, near(s.state.doc));
  return s?.label;
}

export function redo() {
  if (ed.v.look) return;
  const s = history.redo();
  if (s) show(s.state, near(s.state.doc));
  return s?.label;
}

/** The frames that are chosen, in their order. */
export const picked = () => {
  const { doc, frame, picked: l } = ed.v;
  const on = doc.frames.filter(f => l.includes(f.id)).map(f => f.id);
  return on.length > 1 ? on : [frame];
};

/** After a change in the chosen frames: heights are the same in every frame until one is changed. */
export const settled = (doc: Doc) => ownHeights(ed.v.doc, doc, picked(), sharedPalette);
export const cel = () => tilesAt(ed.v.doc, ed.v.layer, ed.v.frame);

export const set = () => ed.v.sets[ed.v.tool];
export const change = (p: Partial<Settings>) => ed.set(v => ({
  sets: { ...v.sets, [v.tool]: { ...v.sets[v.tool], ...p } },
}));

// ---- Colours ----
export const shared = new Store<{ pals: Record<string, Palette> }>({ pals: {} });
export const sharedPalette = (id: string) => shared.v.pals[id];
let tables: { p: Palette; l: Local | undefined; v: string; t: Uint8Array<ArrayBuffer> }[] = [];

/** The colours of a layer. The same object as long as nothing about them changes, so the graphics card can tell. */
export function table(doc: Doc, pal: string, variant = ed.v.variant): Uint8Array<ArrayBuffer> {
  const p = paletteFor(doc, pal, sharedPalette);
  const l = doc.local[pal];
  const had = tables.find(x => x.p === p && x.l === l && x.v === variant);
  if (had) return had.t;
  const t = tableOf(p, l, variant);
  tables = [{ p, l, v: variant, t }, ...tables.slice(0, 60)];
  return t;
}

// ---- The view ----
export const area = {
  w: 100,
  h: 100,
  /** the next time its size changes, the drawing stays where it is on the screen */
  hold: false,
}; // of the canvas on screen, in its own pixels

export const setView = (view: View) => ed.set({ view });

/** All of the drawing. Of a texture that repeats, some of its neighbours too. */
export const fitView = () => ed.set(v => {
  const k = v.doc.wrap ? 1.5 : 1;
  return {
    view: {
      ...fit({ ...v.view, turn: 0 }, area.w, area.h, v.doc.w * k, v.doc.h * k),
      x: v.doc.w / 2,
      y: v.doc.h / 2,
    },
  };
});
