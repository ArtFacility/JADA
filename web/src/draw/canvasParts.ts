import { runOf } from '../../../engine/anim.ts';
import { tilesAt, type Doc, type Layer } from '../../../engine/doc.ts';
import { rgb } from '../../../engine/palette.ts';
import { layersOf } from '../../../engine/parts.ts';
import { fit, type View } from '../../../engine/view.ts';
import { pictures } from './clip.ts';
import type { Ground, Part, Scene } from './gl.ts';
import { pen, play } from './play.ts';
import { remoteTile } from './liveWatch.ts';
import { liveTile } from './session.ts';
import { ed, here, sharedPalette, table } from './state.ts';

export const rgba = (c: string, a: number): [number, number, number, number] => {
  const [r, g, b] = rgb(c);
  return [r / 255, g / 255, b / 255, a];
};

/** The frames around the chosen one, as the onion skin shows them: the far ones first. What is held from frame to frame has no ghost. */
export function ghosts(doc: Doc, l: Layer, frame: string): Part[] {
  const o = ed.v.onion;
  const out: Part[] = [];
  if (!o.on || (!o.all && l.id !== ed.v.layer)) return out;
  const run = runOf(doc, frame);
  const i = run.findIndex(f => f.id === frame);
  const seen = new Set([l.cels[frame]]);
  const list: [string, number, string][] = [];
  for (const [by, most, tint] of [
    [-1, o.before, o.was],
    [1, o.after, o.next],
  ] as const) {
    for (let n = 1; n <= most; n++) {
      const c = l.cels[run[i + by * n]?.id ?? ''];
      if (!c || seen.has(c)) continue;
      seen.add(c);
      list.push([c, o.strength * (1 - (n - 1) / (most + 1)), tint]);
    }
  }
  for (const [c, alpha, tint] of list.reverse()) {
    const t = doc.cels.get(c);
    if (t?.size) {
      out.push({
        tiles: k => t.get(k),
        table: table(doc, l.pal),
        tint: rgba(tint, o.tint),
        alpha,
      });
    }
  }
  return out;
}

/** small: for the little window, which shows only what is finished. */
export function parts(frame: string, small = false): Part[] {
  const { doc } = ed.v;
  const out: Part[] = [];
  const skin = !small && !(play.v.on && !pen.down);
  for (const l of here()) {
    if (l.hidden) continue;
    if (l.ref) {
      if (small) continue;
      const p = pictures.v.map.get(l.ref.file);
      if (p) {
        out.push({
          image: p.bitmap,
          x: l.ref.x,
          y: l.ref.y,
          w: l.ref.w,
          h: l.ref.h,
          alpha: l.ref.dim,
        });
      }
      continue;
    }
    if (skin) out.push(...ghosts(doc, l, frame));
    const t = tilesAt(doc, l.id, frame);
    out.push({
      tiles: k => {
        if (small) return t.get(k);
        const x = liveTile(l.id, frame, k);
        if (x !== null) return x;
        const r = remoteTile(l.id, frame, k);
        return r === null ? t.get(k) : r;
      },
      table: table(doc, l.pal),
    });
  }
  // Over the heights lies the painting they belong to, as on tracing paper.
  if (!small && ed.v.part === 'high' && ed.v.through) {
    for (const l of layersOf(doc, 'paint', sharedPalette)) {
      if (l.kind === 'paint' && !l.hidden) {
        const t = tilesAt(doc, l.id, frame);
        if (t.size) {
          out.push({
            tiles: k => t.get(k),
            table: table(doc, l.pal),
            alpha: ed.v.through / 100,
          });
        }
      }
    }
  }
  return out;
}

/** Computes the scene and viewport box for the mini-preview window. */
export function miniScene(
  doc: Doc,
  playFrame: string,
  fallbackFrame: string,
  view: View,
  ground: Ground,
  scale: number,
  area: { w: number; h: number },
  mini = ed.v.mini,
): { scene: Scene; box: { x: number; y: number; w: number; h: number } } {
  const k = scale;
  const side = Math.min(260 * k, area.w * 0.3, area.h * 0.45);
  const z = mini ? mini * Math.max(1, Math.round(k)) : side / Math.max(doc.w, doc.h);
  const most = mini ? 0.45 : 1;
  const w = Math.max(24, Math.round(Math.min(area.w * most, doc.w * z)));
  const h = Math.max(24, Math.round(Math.min(area.h * most, doc.h * z)));
  const frame = doc.frames.some(f => f.id === playFrame) ? playFrame : fallbackFrame;
  return {
    scene: {
      w: doc.w,
      h: doc.h,
      parts: parts(frame, true),
      view: mini
        ? { x: doc.w / 2, y: doc.h / 2, zoom: z, turn: 0, flip: false }
        : { ...fit({ ...view, turn: 0 }, w, h, doc.w, doc.h, 0), flip: false },
      ground,
      grid: false,
      repeat: false,
    },
    box: { x: area.w - w - Math.round(12 * k), y: Math.round(12 * k), w, h },
  };
}
