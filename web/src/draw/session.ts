// Things that stay adjustable for a while before they become pixels: a piece being moved, a curve, a polygon.
// Enter or the next tool settles them, Escape drops them.
import { drawLine, through, type BrushSet } from '../../../engine/brush.ts';
import { layerOf, setTiles, tilesAt, type Doc } from '../../../engine/doc.ts';
import { inkMap, Painter, polygon, same256, solid, type Ink } from '../../../engine/paint.ts';
import { lift, without, type Piece } from '../../../engine/select.ts';
import { lay, placeOf, type Place } from '../../../engine/transform.ts';
import { EMPTY, type Tile, type Tiles } from '../../../engine/tiles.ts';
import { Store } from '../tiny.ts';
import { toast } from '../store.ts';
import { sameMove } from '../../../engine/anim.ts';
import { dither } from '../../../engine/pixel.ts';
import { noteLiveDirty } from './liveWatch.ts';
import { cel, commit, ed, picked, settled, type State } from './state.ts';

/** The picture being painted on, before it becomes part of the drawing. */
export const live: {
  layer: string;
  frame: string;
  painter: Painter | null;
  /** what the layer showed when it began */
  from: Tiles;
  /** goes up with each change */
  n: number;
} = {
  layer: '',
  frame: '',
  painter: null,
  from: EMPTY,
  n: 0,
};

/** Set by the canvas: finishes the stroke that is under way, as if the button was let go. */
export const hand = { up: () => {} };

/** Nothing is under way any more, and nothing drawn is lost. */
export const rest = () => {
  hand.up();
  settle();
};

export function liveTile(layer: string, frame: string, k: number): Tile | undefined | null {
  const p = live.painter;
  return p && live.layer === layer && live.frame === frame
    ? p.work.get(k) ?? p.base.get(k)
    : null;
}

/** Set by the canvas: something about the picture changed. */
export const redraw = { now: () => {}, tile: (_: Tile) => {} };

const liveSubs = new Set<() => void>();
export const onLive = (f: () => void) => {
  liveSubs.add(f);
  return () => {
    liveSubs.delete(f);
  };
};

export const flush = () => {
  const p = live.painter;
  if (!p) return;
  live.n++;
  noteLiveDirty(live.layer, live.frame, p.dirty);
  for (const k of p.dirty) {
    const t = p.work.get(k);
    if (t) redraw.tile(t);
  }
  p.dirty.clear();
  redraw.now();
  for (const f of liveSubs) f();
};

export function begin(painter: Painter) {
  live.painter = painter;
  live.layer = ed.v.layer;
  live.frame = ed.v.frame;
  live.from = cel();
}

export function finish(label: string, more: (d: Doc) => Partial<State> = () => ({})) {
  const p = live.painter;
  if (!p) return;
  flush();
  const { layer, frame, from } = live;
  live.painter = null;
  if (!layerOf(ed.v.doc, layer) || !ed.v.doc.frames.some(f => f.id === frame)) {
    redraw.now();
    return;
  }
  const now = tilesAt(ed.v.doc, layer, frame);
  const t = now === from ? p.done() : p.onto(now);
  const doc = setTiles(ed.v.doc, layer, frame, t);
  const all = { doc, ...more(doc) };
  commit({ ...all, doc: settled(all.doc) }, label);
  redraw.now();
}

export const forget = () => {
  live.painter = null;
  redraw.now();
  for (const f of liveSubs) f();
};

export function mayPaint(): boolean {
  if (ed.v.look) {
    toast(ed.v.look, true);
    return false;
  }
  const l = layerOf(ed.v.doc, ed.v.layer);
  if (!l) return false;
  if (l.kind !== 'paint') {
    toast('This layer holds a picture to draw after. Choose another one to draw on.', true);
    return false;
  }
  if (l.hidden) {
    toast(`"${l.name}" is hidden.`, true);
    return false;
  }
  if (l.locked) {
    toast(`"${l.name}" is locked.`, true);
    return false;
  }
  return true;
}

/** What the chosen colour does to each pixel, with everything that holds it back. */
export function ink(erase: boolean, map?: Uint8Array): Ink {
  const v = ed.v;
  const l = layerOf(v.doc, v.layer);
  const over = v.over.length ? new Set(v.over) : null;
  let m = map ?? (erase ? solid(0) : inkMap(v.slot, { keep: !!l?.keep }));
  if (over) m = m.map((x, i) => (over.has(i) ? x : i));
  const s = v.sets[v.tool];
  const d = !map && s.dither
    ? {
        pattern: dither(s.dither, s.level),
        map2: s.both && !erase ? inkMap(v.slot2, { keep: !!l?.keep, over }) : same256(),
      }
    : {};
  return {
    map: m,
    ...d,
    mask: v.sel,
    wrap: !!v.doc.wrap,
    mirror: v.mirror.x || v.mirror.y
      ? {
          x: v.mirror.x ? v.doc.w / 2 : null,
          y: v.mirror.y ? v.doc.h / 2 : null,
        }
      : null,
  };
}

export const brushSet = (size = ed.v.sets[ed.v.tool].size): BrushSet => {
  const s = ed.v.sets[ed.v.tool];
  return {
    size,
    square: s.square,
    smooth: s.smooth,
    taperIn: s.taperIn,
    taperOut: s.taperOut,
    crisp: ed.v.doc.mode === 'pixel',
  };
};

export type Session =
  | {
      kind: 'float';
      piece: Piece;
      place: Place;
      rest: Tiles;
      /** the selection that was lifted, to go along */
      sel: Tiles | null;
      label: string;
    }
  | {
      kind: 'curve' | 'polygon';
      pts: [number, number][];
      at: [number, number] | null;
      hold: number;
    };

export const session = new Store<{ s: Session | null }>({ s: null });

let was = '';

export function show() {
  was = look();
  const s = session.v.s;
  if (!s) return;
  const v = ed.v;
  if (s.kind === 'float') {
    if (!live.painter || live.painter.base !== s.rest) {
      begin(new Painter(s.rest, v.doc.w, v.doc.h, { map: solid(0), wrap: !!v.doc.wrap }));
    } else {
      live.painter.reset();
    }
    lay(live.painter!, s.piece, s.place);
  } else {
    if (!live.painter) {
      begin(new Painter(cel(), v.doc.w, v.doc.h, ink(false)));
    } else {
      live.painter.reset();
      live.painter.setInk(ink(false));
    }
    const pts = s.at ? [...s.pts, s.at] : s.pts;
    drawPath(live.painter!, pts, s.kind === 'polygon' && pts.length > 2 && !s.at, s.kind === 'curve');
  }
  flush();
}

export function drawPath(p: Painter, pts: [number, number][], closed: boolean, curve: boolean) {
  const set = ed.v.sets[ed.v.tool];
  const body = curve ? 'line' : set.body;
  const k = through(pts, curve, closed);
  if (body !== 'line' && pts.length > 2) {
    polygon(pts.flat(), (y, a, b) => p.span(y, a, b));
  }
  if (body !== 'fill' || pts.length < 3) {
    drawLine(p, k, closed ? { ...brushSet(), taperIn: 0, taperOut: 0 } : brushSet());
  }
}

export function put(s: Session) {
  session.set({ s });
  show();
}

/** Takes out what is selected, or everything on the layer, so that it can be moved. */
export function floatCel(): boolean {
  hand.up(); /* a stroke under way ends first: both paint on the same place */
  if (session.v.s) {
    if (session.v.s.kind === 'float') return true;
    settle();
  }
  if (!mayPaint()) return false;
  const t = cel();
  const piece = lift(t, ed.v.sel);
  if (!piece) {
    toast(ed.v.sel ? 'Nothing is painted inside the selection.' : 'This layer is empty in this frame.');
    return false;
  }
  put({
    kind: 'float',
    piece,
    place: placeOf(piece),
    rest: without(t, ed.v.sel),
    sel: ed.v.sel,
    label: 'Move',
  });
  return true;
}

/** A selection that goes along with what was moved. */
export function movedSel(sel: Tiles, piece: Piece, place: Place): Tiles | null {
  const p = lift(sel, null);
  if (!p) return null;
  const { w, h } = ed.v.doc;
  const q = new Painter(EMPTY, w, h, { map: solid(0), wrap: !!ed.v.doc.wrap });
  const dx = p.box.x + p.box.w / 2 - piece.box.x - piece.box.w / 2;
  const dy = p.box.y + p.box.h / 2 - piece.box.y - piece.box.h / 2;
  const c = Math.cos(place.turn);
  const s = Math.sin(place.turn);
  const u = dx * place.sx;
  const v = dy * place.sy;
  lay(q, p, { ...place, x: place.x + c * u - s * v, y: place.y + s * u + c * v });
  const t = q.done();
  return t.size ? t : null;
}

/** Makes pixels of what is still adjustable. */
export function settle() {
  if (session.v.s) hand.up(); /* else a point still being dragged brings it back */
  const s = session.v.s;
  if (!s) return;
  if (s.kind !== 'float' && s.at) {
    s.at = null;
    show();
  }
  session.set({ s: null });
  const o = s.kind === 'float' && s.label === 'Move' && placeOf(s.piece);
  if (o && s.kind === 'float' && (Object.keys(o) as (keyof Place)[]).every(k => o[k] === s.place[k])) {
    return forget();
  }
  if (s.kind === 'float') {
    const { layer, frame } = live;
    const c = layerOf(ed.v.doc, layer)?.cels;
    const others = picked().filter(f => c?.[f] !== c?.[frame]);
    finish(
      others.length ? `${s.label} in ${others.length + 1} frames` : s.label,
      d => ({
        ...(others.length ? { doc: sameMove(d, layer, others, s.sel, s.piece, s.place) } : {}),
        ...(s.sel ? { sel: movedSel(s.sel, s.piece, s.place) } : {}),
      }),
    );
  } else if (s.pts.length > 1) {
    finish(s.kind === 'curve' ? 'Curve' : 'Polygon');
  } else {
    forget();
  }
}

export function dropSession(): boolean {
  if (!session.v.s) return false;
  hand.up();
  if (!session.v.s) return true;
  session.set({ s: null });
  forget();
  return true;
}

export const adjust = (p: Partial<Place>) => {
  const s = session.v.s;
  if (s?.kind === 'float') put({ ...s, place: { ...s.place, ...p } });
};

/** Everything that changes what is open or chosen goes through here, so nothing adjustable is left hanging. */
export function choose(p: Partial<Pick<typeof ed.v, 'tool' | 'layer' | 'frame' | 'picked'>>) {
  if ((p.tool && p.tool !== ed.v.tool) || (p.layer && p.layer !== ed.v.layer) || (p.frame && p.frame !== ed.v.frame)) {
    settle();
  }
  ed.set(p.frame && p.frame !== ed.v.frame && !p.picked ? { ...p, picked: [] } : p);
}

export const change = (f: (d: Doc) => Doc, label: string, key = '', then: Partial<typeof ed.v> = {}) => {
  settle();
  commit({ doc: f(ed.v.doc) }, label, key, then);
};

// A curve follows its size and colour as long as it is adjustable.
const look = () => {
  const v = ed.v;
  return JSON.stringify([v.slot, v.sets[v.tool], v.mirror, v.over]);
};

ed.sub(() => {
  const s = session.v.s;
  if (s && s.kind !== 'float' && look() !== was) show();
});
