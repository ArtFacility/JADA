// Frames, clips, and in which order they play. Like everything else, a change gives a new drawing.
import { frameAt, layerOf, newId, tidy, tilesAt, type Clip, type Doc, type Frame, type Layer } from './doc.ts';
import { lift, without, type Piece } from './select.ts';
import { lay, type Place } from './transform.ts';
import { Painter, solid } from './paint.ts';
import { EMPTY, type Tiles } from './tiles.ts';

/** A name that no other frame has. */
export const frameName = (d: Doc, i: number) => d.frames[i]?.name || String(i + 1);

export const clipOf = (d: Doc, frame: string): Clip | undefined => {
  const i = frameAt(d, frame);
  return d.clips.find(c => frameAt(d, c.from) <= i && i <= frameAt(d, c.to));
};

/** The frames that belong together with one: its clip, or all that are in none. */
export function runOf(d: Doc, frame: string): readonly Frame[] {
  const c = clipOf(d, frame);
  return c
    ? d.frames.slice(frameAt(d, c.from), frameAt(d, c.to) + 1)
    : d.frames.filter(f => !clipOf(d, f.id));
}

export const speedOf = (d: Doc, frame: string) => clipOf(d, frame)?.fps ?? d.fps;

/** A clip whose ends were taken out or moved takes what is left of its frames. */
function mended(d: Doc, was: Doc): Doc {
  const clips: Clip[] = [];
  for (const c of d.clips) {
    const own = new Set(was.frames.slice(frameAt(was, c.from), frameAt(was, c.to) + 1).map(f => f.id));
    let a = frameAt(d, c.from);
    let b = frameAt(d, c.to);
    if (a < 0 || b < 0) {
      const l = d.frames.map((f, i) => (own.has(f.id) ? i : -1)).filter(i => i >= 0);
      if (!l.length) continue;
      a = l[0]!;
      b = l.at(-1)!;
    }
    if (a > b) [a, b] = [b, a];
    clips.push({ ...c, from: d.frames[a]!.id, to: d.frames[b]!.id });
  }
  const out: Clip[] = [];
  let end = -1;
  for (const c of clips.sort((a, b) => frameAt(d, a.from) - frameAt(d, b.from))) {
    const a = Math.max(end + 1, frameAt(d, c.from));
    const b = frameAt(d, c.to);
    if (a > b) continue;
    out.push({ ...c, from: d.frames[a]!.id });
    end = b;
  }
  return { ...d, clips: out };
}

/** A new frame after another one. The chosen layer gets a drawing of its own, empty or a copy; the others hold theirs longer. */
export function addFrame(d: Doc, after: string, layer: string, copy: boolean): [Doc, string] {
  const i = frameAt(d, after);
  const id = newId();
  const cels = new Map(d.cels);
  const frames = [
    ...d.frames.slice(0, i + 1),
    { id, hold: 1 },
    ...d.frames.slice(i + 1),
  ];
  const layers = d.layers.map(l => {
    if (l.kind !== 'paint') return l;
    const had = l.cels[after];
    if (l.id !== layer) {
      return had ? { ...l, cels: { ...l.cels, [id]: had } } : l;
    }
    if (!copy || !had) return l;
    const c = newId();
    cels.set(c, d.cels.get(had) ?? EMPTY);
    return { ...l, cels: { ...l.cels, [id]: c } };
  });
  const clips = d.clips.map(c => (c.to === after ? { ...c, to: id } : c));
  return [{ ...d, frames, layers, cels, clips }, id];
}

/** Copies frames with everything in them, after the last of them. What is linked among them stays linked among the copies. */
export function copyFrames(d: Doc, ids: readonly string[]): [Doc, string[]] {
  const l = d.frames.filter(f => ids.includes(f.id));
  if (!l.length) return [d, []];
  const at = frameAt(d, l.at(-1)!.id);
  const as = new Map(l.map(f => [f.id, newId()]));
  const cels = new Map(d.cels);
  const layers = d.layers.map(x => {
    const made = new Map<string, string>();
    const next = { ...x.cels };
    for (const f of l) {
      const c = x.cels[f.id];
      if (!c) continue;
      if (!made.has(c)) {
        const n = newId();
        made.set(c, n);
        cels.set(n, d.cels.get(c) ?? EMPTY);
      }
      next[as.get(f.id)!] = made.get(c)!;
    }
    return { ...x, cels: next };
  });
  const last = l.at(-1)!.id;
  const frames = [
    ...d.frames.slice(0, at + 1),
    ...l.map(f => ({ id: as.get(f.id)!, hold: f.hold })),
    ...d.frames.slice(at + 1),
  ];
  return [
    {
      ...d,
      frames,
      layers,
      cels,
      clips: d.clips.map(c => (c.to === last ? { ...c, to: as.get(last)! } : c)),
    },
    [...as.values()],
  ];
}

/** One frame always stays. */
export function dropFrames(d: Doc, ids: readonly string[]): Doc {
  let frames = d.frames.filter(f => !ids.includes(f.id));
  if (frames.length === d.frames.length) return d;
  if (!frames.length) frames = [{ id: newId(), hold: 1 }];
  const left = new Set(frames.map(f => f.id));
  return tidy(
    mended(
      {
        ...d,
        frames,
        layers: d.layers.map(l => ({
          ...l,
          cels: Object.fromEntries(Object.entries(l.cels).filter(([f]) => left.has(f))),
        })),
      },
      d,
    ),
  );
}

/** before: the place in the list as it is now, in front of which they go. */
export function moveFrames(d: Doc, ids: readonly string[], before: number): Doc {
  const go = d.frames.filter(f => ids.includes(f.id));
  if (!go.length) return d;
  const low = d.frames.slice(0, before).filter(f => !ids.includes(f.id));
  const high = d.frames.slice(before).filter(f => !ids.includes(f.id));
  const frames = [...low, ...go, ...high];
  if (frames.every((f, i) => f === d.frames[i])) return d;
  // A clip keeps its frames: its ends are where its first and last ones are now, as long as they still lie together.
  const pos = new Map(frames.map((f, i) => [f.id, i]));
  const clips = d.clips.map(c => {
    const own = d.frames.slice(frameAt(d, c.from), frameAt(d, c.to) + 1);
    const stay = own.filter(f => !ids.includes(f.id));
    const all = (
      stay.length
        ? [
            ...stay,
            ...own.filter(
              f =>
                ids.includes(f.id) &&
                pos.get(f.id)! > Math.min(...stay.map(x => pos.get(x.id)!)) - go.length - 1 &&
                pos.get(f.id)! < Math.max(...stay.map(x => pos.get(x.id)!)) + go.length + 1,
            ),
          ]
        : own
    ).map(f => pos.get(f.id)!);
    return {
      ...c,
      from: frames[Math.min(...all)]!.id,
      to: frames[Math.max(...all)]!.id,
    };
  });
  return mended({ ...d, frames, clips }, { ...d, frames });
}

export const MAX_HOLD = 240;

export const setHold = (d: Doc, ids: readonly string[], f: (n: number) => number): Doc => ({
  ...d,
  frames: d.frames.map(x =>
    ids.includes(x.id) ? { ...x, hold: Math.max(1, Math.min(MAX_HOLD, f(x.hold))) } : x,
  ),
});

export const nameFrame = (d: Doc, id: string, name: string): Doc => ({
  ...d,
  frames: d.frames.map(f => {
    if (f.id !== id) return f;
    const { name: _, ...rest } = f;
    return name ? { ...rest, name } : rest;
  }),
});

const layered = (d: Doc, id: string, f: (l: Layer) => Layer): Doc => ({
  ...d,
  layers: d.layers.map(l => (l.id === id ? f(l) : l)),
});

/** All of these frames show what the layer has in the first of them. to: this one takes what another has, even one that comes later. */
export function linkFrames(d: Doc, layer: string, ids: readonly string[], to = ''): Doc {
  const l = d.frames.filter(f => ids.includes(f.id));
  const from = l.find(f => f.id !== to);
  const c = from && layerOf(d, layer)?.cels[from.id];
  return tidy(
    layered(d, layer, x => {
      const cels = { ...x.cels };
      for (const f of l) {
        if (c) cels[f.id] = c;
        else delete cels[f.id];
      }
      return { ...x, cels };
    }),
  );
}

/** Each of these frames gets a drawing of its own again. */
export function unlinkFrames(d: Doc, layer: string, ids: readonly string[]): Doc {
  const cels = new Map(d.cels);
  const n = layered(d, layer, x => {
    const next = { ...x.cels };
    for (const id of ids) {
      const c = next[id];
      if (!c || Object.entries(next).filter(([, v]) => v === c).length < 2) continue;
      const k = newId();
      cels.set(k, d.cels.get(c) ?? EMPTY);
      next[id] = k;
    }
    return { ...x, cels: next };
  });
  return { ...n, cels };
}

export const linked = (l: Layer, a: string | undefined, b: string | undefined) =>
  !!a && !!b && !!l.cels[a] && l.cels[a] === l.cels[b];

/** A clip over frames that are in no other one. Null if some are. */
export function addClip(d: Doc, name: string, ids: readonly string[]): [Doc, string] | null {
  const l = d.frames.map((f, i) => (ids.includes(f.id) ? i : -1)).filter(i => i >= 0);
  const run = d.frames.slice(l[0], l.at(-1)! + 1);
  if (!l.length || run.some(f => clipOf(d, f.id))) return null;
  const c: Clip = {
    id: newId(),
    name,
    from: run[0]!.id,
    to: run.at(-1)!.id,
    fps: d.fps,
    loop: 'loop',
  };
  return [mended({ ...d, clips: [...d.clips, c] }, d), c.id];
}

export const changeClip = (d: Doc, id: string, p: Partial<Clip>): Doc => ({
  ...d,
  clips: d.clips.map(c => (c.id === id ? { ...c, ...p } : c)),
});

export const dropClip = (d: Doc, id: string): Doc => ({
  ...d,
  clips: d.clips.filter(c => c.id !== id),
});

/** The frames in the order they play, and for how long. Back and forth: the first and the last are shown once each time. */
export interface Step {
  frame: string;
  ms: number;
}

export function order(d: Doc, frames: readonly Frame[], fps: number, loop: Clip['loop']): Step[] {
  const l = frames.map(f => ({ frame: f.id, ms: 1000 * f.hold / fps }));
  return loop === 'pingpong' && l.length > 2 ? [...l, ...l.slice(1, -1).reverse()] : l;
}

/** Which one shows after this time. Null: it has played once and is over. What was too slow is skipped; the time is what counts. */
export function stepAt(l: readonly Step[], ms: number, loop: Clip['loop']): number | null {
  const all = l.reduce((n, s) => n + s.ms, 0);
  if (!l.length || all <= 0) return null;
  if (ms >= all) {
    if (loop === 'once') return null;
    ms %= all;
  }
  let i = 0;
  while (i < l.length - 1 && ms >= l[i]!.ms) {
    ms -= l[i++]!.ms;
  }
  return i;
}

/** Does to other frames what was done to a piece of one: the same shift, size and turn around the same point. */
export function sameMove(
  d: Doc,
  layer: string,
  frames: readonly string[],
  sel: Tiles | null,
  from: Piece,
  to: Place,
): Doc {
  const l = layerOf(d, layer);
  if (!l) return d;
  const cels = new Map(d.cels);
  const done = new Set<string>();
  const c = Math.cos(to.turn);
  const s = Math.sin(to.turn);
  for (const f of frames) {
    const id = l.cels[f];
    if (!id || done.has(id)) continue;
    done.add(id);
    const t = tilesAt(d, layer, f);
    const p = lift(t, sel);
    if (!p) continue;
    const u = (p.box.x + p.box.w / 2 - from.box.x - from.box.w / 2) * to.sx;
    const v = (p.box.y + p.box.h / 2 - from.box.y - from.box.h / 2) * to.sy;
    const q = new Painter(without(t, sel), d.w, d.h, { map: solid(0), wrap: !!d.wrap });
    lay(q, p, { ...to, x: to.x + c * u - s * v, y: to.y + s * u + c * v });
    cels.set(id, q.done());
  }
  return done.size ? { ...d, cels } : d;
}
