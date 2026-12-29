// The bucket: what it looks at, the worker that does the work, and filling one spot in every frame.
import { layerOf, setTiles, tilesAt, type Doc } from '../../../engine/doc.ts';
import { pour, type FillJob } from '../../../engine/fill.ts';
import type { Ink } from '../../../engine/paint.ts';
import type { Tiles } from '../../../engine/tiles.ts';
import { runOf } from '../../../engine/anim.ts';
import { oops, toast } from '../store.ts';
import { Store } from '../tiny.ts';
import { ink, live } from './session.ts';
import { commit, ed, here, settled, table } from './state.ts';

let worker: Worker | null = null;
let last = 0;
const wait = new Map<number, [(t: Tiles) => void, (e: Error) => void]>();

function work(job: FillJob): Promise<Tiles> {
  if (!worker) {
    worker = new Worker(new URL('./fill.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = e => {
      const w = wait.get(e.data.n);
      wait.delete(e.data.n);
      if (e.data.error) {
        w?.[1](new Error(e.data.error));
      } else {
        w?.[0](e.data.area);
      }
    };
    worker.onerror = e => {
      for (const w of wait.values()) {
        w[1](new Error(e.message || 'The fill failed.'));
      }
      wait.clear();
      worker = null;
    };
  }
  const n = ++last;
  return new Promise((ok, no) => {
    wait.set(n, [ok, no]);
    worker!.postMessage({ n, job });
  });
}

export type Spot = { x: number; y: number } | { loop: number[] };

/** What a fill on this layer respects, and what it may go under. */
export function respects(d: Doc, layer: string): 'anchor' | 'layer' | 'all' {
  const s = ed.v.sets.fill.look;
  const a = d.layers.find(l => l.anchor);
  return s === 'anchor' && (!a || a.id === layer) ? 'layer' : s;
}

function jobFor(d: Doc, layer: string, frame: string, at: Spot): FillJob {
  const s = ed.v.sets.fill;
  const i = d.layers.findIndex(l => l.id === layer);
  const a = d.layers.find(l => l.anchor);
  const how = respects(d, layer);
  const of = (id: string) => tilesAt(d, id, frame);
  const seen = here().filter(l => l.kind === 'paint' && !l.hidden);
  return {
    w: d.w,
    h: d.h,
    wrap: !!d.wrap,
    gap: s.gap,
    over: s.over,
    ...('loop' in at ? { x: 0, y: 0, loop: at.loop } : at),
    ...(how === 'anchor'
      ? {
          look: 'paint',
          sources: [{ tiles: of(a!.id) }],
          cover: d.layers.indexOf(a!) > i ? [of(a!.id)] : [],
        }
      : how === 'layer'
        ? {
            look: 'same',
            sources: [{ tiles: of(layer) }],
            cover: [],
          }
        : {
            look: 'same',
            sources: seen.map(l => ({ tiles: of(l.id), table: table(d, l.pal) })),
            cover: seen.filter(l => d.layers.indexOf(l) > i).map(l => of(l.id)),
          }),
  };
}

export interface Seen {
  frame: string;
  name: string;
  area: Tiles;
  on: boolean;
}

/** busy: fills that are on their way. ask: a fill of many frames that waits for a yes. */
export const filling = new Store<{
  busy: number;
  ask: { layer: string; ink: Ink; list: Seen[] } | null;
}>({ busy: 0, ask: null });

let queue: Promise<unknown> = Promise.resolve();

/** When all fills that were clicked are done. */
export const filled = () => queue;

const still = async () => {
  while (live.painter) {
    await new Promise(r => setTimeout(r, 30));
  }
};

export function bucket(at: Spot, erase: boolean) {
  const { layer, frame } = ed.v;
  const how = ink(erase);
  const many = ed.v.sets.fill.frames && ed.v.doc.frames.length > 1;
  filling.set(f => ({ busy: f.busy + 1 }));
  queue = queue
    .then(async () => {
      await still();
      const d = ed.v.doc;
      if (!layerOf(d, layer) || !d.frames.some(f => f.id === frame)) return;
      if (many) {
        const list: Seen[] = [];
        const done = new Set<string>();
        for (const f of runOf(d, frame)) {
          const c = layerOf(d, layer)!.cels[f.id];
          if (c && done.has(c)) continue;
          if (c) done.add(c);
          const area = await work(jobFor(d, layer, f.id, at));
          list.push({
            frame: f.id,
            name: f.name || `Frame ${d.frames.indexOf(f) + 1}`,
            area,
            on: area.size > 0,
          });
        }
        filling.set({ ask: { layer, ink: how, list } });
        return;
      }
      const area = await work(jobFor(d, layer, frame, at));
      await still();
      if (!layerOf(ed.v.doc, layer) || !ed.v.doc.frames.some(f => f.id === frame)) return;
      if (!area.size) {
        toast(
          'loop' in at
            ? 'Nothing inside the loop is closed. "Ignore gaps" may help.'
            : 'That is a line. Click beside it.',
        );
        return;
      }
      commit(
        { doc: settled(poured(ed.v.doc, layer, frame, area, how)) },
        erase ? 'Clear an area' : 'Fill',
      );
    })
    .catch(oops)
    .finally(() => filling.set(f => ({ busy: f.busy - 1 })));
}

export const poured = (d: Doc, layer: string, frame: string, area: Tiles, i: Ink) =>
  setTiles(d, layer, frame, pour(tilesAt(d, layer, frame), area, d.w, d.h, i));

export function sure() {
  const a = filling.v.ask;
  filling.set({ ask: null });
  if (!a || !layerOf(ed.v.doc, a.layer)) return;
  let d = ed.v.doc;
  for (const s of a.list) {
    if (s.on && d.frames.some(f => f.id === s.frame)) {
      d = poured(d, a.layer, s.frame, s.area, a.ink);
    }
  }
  commit({ doc: d }, 'Fill in several frames');
}
