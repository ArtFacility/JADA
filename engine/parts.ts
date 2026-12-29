// A drawing has two parts: the painting, and the heights that belong to it. A layer belongs to the heights if its palette is one of heights,
// so files from before there were parts fall into place by themselves. server/render.go sorts them the same way.
import { newId, type Doc, type Layer } from './doc.ts';
import { MIDDLE } from './height.ts';
import { paletteFor, type Palettes } from './render.ts';
import { HEIGHTS } from './starters.ts';
import { AREA, key, T, type Tiles } from './tiles.ts';

export type Part = 'paint' | 'high';
export const isHigh = (d: Doc, l: Layer, shared: Palettes) => !!paletteFor(d, l.pal, shared).height;
export const partOf = (d: Doc, l: Layer, shared: Palettes): Part => (isHigh(d, l, shared) ? 'high' : 'paint');
export const layersOf = (d: Doc, part: Part, shared: Palettes): readonly Layer[] =>
  d.layers.filter(l => partOf(d, l, shared) === part);

/** Whether there are layers to paint on in this part. */
export const has = (d: Doc, part: Part, shared: Palettes) =>
  layersOf(d, part, shared).some(l => l.kind === 'paint');

/** Whether something is painted in this part that shows. */
export const painted = (d: Doc, part: Part, shared: Palettes) =>
  layersOf(d, part, shared).some(
    l => l.kind === 'paint' && !l.hidden && d.frames.some(f => d.cels.get(l.cels[f.id] ?? '')?.size),
  );

/** The drawing with only the layers of one part. */
export const only = (d: Doc, part: Part, shared: Palettes): Doc => {
  const layers = layersOf(d, part, shared);
  if (layers.length === d.layers.length) return d;
  const { sets, ...rest } = d;
  const kept = Object.entries(sets ?? {}).filter(([k]) => layers.some(l => l.set === k));
  return { ...rest, layers, ...(kept.length ? { sets: Object.fromEntries(kept) } : {}) };
};

/** What goes to the games: the painting, the heights, or both. Null: not that one. beside: the heights are called <name>_height, because
 *  there is a painting, or a place for one. A height map that was made alone has the plain name. */
export function pieces(d: Doc, shared: Palettes): { paint: Doc | null; high: Doc | null; beside: boolean } {
  const high = has(d, 'high', shared);
  const beside = has(d, 'paint', shared);
  if (!high) return { paint: d, high: null, beside: false };
  if (!beside) return { paint: null, high: only(d, 'high', shared), beside };
  const h = painted(d, 'high', shared);
  const p = painted(d, 'paint', shared) || !h;
  return {
    paint: p ? only(d, 'paint', shared) : null,
    high: h ? only(d, 'high', shared) : null,
    beside,
  };
}

/** What stands for the whole drawing, where only one picture fits: the painting, unless only heights are there. */
export const face = (d: Doc, shared: Palettes): Doc => {
  const p = pieces(d, shared);
  return p.paint ?? p.high ?? d;
};

/** Flat ground in the middle, so there is room to go up and down, and one for all frames. under: only below what is painted in any of them. */
export function startHeights(d: Doc, under: boolean, shared: Palettes): [Doc, string] {
  const id = newId();
  const cel = newId();
  const had = Object.entries(d.own).find(([, p]) => p.height)?.[0];
  const own = had ?? newId();
  const out = new Map<number, Uint8Array>();

  if (under) {
    const seen = new Set<unknown>();
    for (const l of layersOf(d, 'paint', shared)) {
      if (l.kind === 'paint' && !l.hidden) {
        for (const f of d.frames) {
          const t = d.cels.get(l.cels[f.id] ?? '');
          if (!t || seen.has(t)) continue;
          seen.add(t);
          for (const [k, px] of t) {
            let o = out.get(k);
            if (!o) out.set(k, o = new Uint8Array(AREA));
            for (let i = 0; i < AREA; i++) {
              if (px[i]) o[i] = MIDDLE;
            }
          }
        }
      }
    }
  } else {
    const full = new Uint8Array(AREA).fill(MIDDLE);
    for (let y = 0; y < d.h; y += T) {
      for (let x = 0; x < d.w; x += T) {
        const w = Math.min(T, d.w - x);
        const h = Math.min(T, d.h - y);
        let t = full;
        if (w < T || h < T) {
          t = new Uint8Array(AREA);
          for (let r = 0; r < h; r++) {
            t.fill(MIDDLE, r * T, r * T + w);
          }
        }
        out.set(key(x >> 8, y >> 8), t);
      }
    }
  }

  const l: Layer = {
    id,
    name: 'Height',
    kind: 'paint',
    pal: 'own:' + own,
    cels: Object.fromEntries(d.frames.map(f => [f.id, cel])),
  };
  return [
    {
      ...d,
      layers: [...d.layers, l],
      cels: new Map(d.cels).set(cel, out as Tiles),
      own: had ? d.own : { ...d.own, [own]: HEIGHTS() },
    },
    id,
  ];
}

const heights = (d: Doc, shared: Palettes) => d.layers.filter(l => l.kind === 'paint' && isHigh(d, l, shared));

/** Heights are the same in every frame until one is changed. was, now: before and after a change in these frames. The first frame that shows a height
 *  map is its home: a change there is for all that share it. A change in another frame gives that one heights of its own. */
export function ownHeights(was: Doc, now: Doc, frames: readonly string[], shared: Palettes): Doc {
  if (now.frames.length < 2 || was === now) return now;
  let d = now;
  for (const l of heights(now, shared)) {
    const old = was.layers.find(x => x.id === l.id);
    if (!old) continue;
    for (const c of new Set(frames.map(f => l.cels[f]).filter(x => x !== undefined))) {
      const before = was.cels.get(c);
      if (!before || before === d.cels.get(c) || !frames.some(f => old.cels[f] === c)) continue;
      const all = d.frames.filter(f => l.cels[f.id] === c);
      if (all.length < 2 || frames.includes(all[0]!.id) || all.every(f => frames.includes(f.id))) continue;
      const id = newId();
      const cels = new Map(d.cels);
      cels.set(id, d.cels.get(c)!);
      cels.set(c, before);
      d = {
        ...d,
        cels,
        layers: d.layers.map(x =>
          (x.id === l.id
            ? {
              ...x,
              cels: Object.fromEntries(
                Object.entries(x.cels).map(([f, v]) => [f, v === c && frames.includes(f) ? id : v]),
              ),
            }
            : x),
        ),
      };
    }
  }
  return d;
}

/** Frames that are new have the heights of the frame they were copied from, or of the one before them. */
export function newHeights(was: Doc, now: Doc, shared: Palettes): Doc {
  const old = new Set(was.frames.map(f => f.id));
  if (now.frames.every(f => old.has(f.id))) return now;
  const cels = new Map(now.cels);
  const layers = now.layers.map(l => {
    if (l.kind !== 'paint' || !isHigh(now, l, shared)) return l;
    const next = { ...l.cels };
    const first = now.frames.find(f => old.has(f.id) && next[f.id]);
    let last = first && next[first.id];
    for (const f of now.frames) {
      const c = next[f.id];
      if (!old.has(f.id)) {
        const same =
          c &&
          !was.cels.has(c) /* one that is shared already stays */ &&
          Object.values(was.layers.find(x => x.id === l.id)?.cels ?? {}).find(
            x => was.cels.get(x) === now.cels.get(c),
          );
        if (same) {
          cels.delete(c);
          next[f.id] = same;
        } else if (!c && last) {
          next[f.id] = last;
        }
      }
      last = next[f.id] ?? last;
    }
    return { ...l, cels: next };
  });
  return { ...now, layers, cels };
}

/** In how many frames the heights are the same as in this one, which one is their home, and whether this is it. */
export function sharing(d: Doc, layer: Layer | undefined, frame: string): { n: number; home: string } {
  const c = layer?.cels[frame];
  const l = c ? d.frames.filter(f => layer!.cels[f.id] === c) : [];
  return { n: l.length, home: l[0]?.id ?? frame };
}
