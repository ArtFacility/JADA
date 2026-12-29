import { useEffect, useRef } from 'react';
import { tilesAt } from '../../../engine/doc.ts';
import { toDoc } from '../../../engine/view.ts';
import { toast } from '../store.ts';
import { bindCanvasInput, type CanvasInputHandle } from './canvasInput.ts';
import { miniScene, parts } from './canvasParts.ts';
import { pictures } from './clip.ts';
import { Screen } from './gl.ts';
import { overlay } from './overlay.ts';
import { onCanvas, pen, play } from './play.ts';
import { hand, live, redraw, rest, session } from './session.ts';
import { area, ed, fitView, setView, shared } from './state.ts';

let screen: Screen | null = null;

export const theScreen = () => screen;

/** Keys that are held, as the pointer needs them. */
export const held = { space: false, shift: false };

export function Canvas() {
  const box = useRef<HTMLDivElement>(null);
  const gl = useRef<HTMLCanvasElement>(null);
  const top = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = box.current!;
    const c = gl.current!;
    const o = top.current!;
    const ink = o.getContext('2d')!;
    let raf = 0;
    let ovRaf = 0;
    let gone = false;
    let input: CanvasInputHandle | null = null;
    let sc: Screen;

    try {
      sc = new Screen(c);
    } catch (e) {
      toast((e as Error).message, true);
      return;
    }
    screen = sc;

    sc.onLost = () =>
      toast(
        'The graphics card dropped the picture. Your drawing is safe. If the picture is not back in a few seconds, reload the page.',
        true,
      );
    sc.onBack = () => {
      toast('The picture is back.');
      draw();
    };

    const scale = () => devicePixelRatio || 1;
    const at = (e: { clientX: number; clientY: number }): [number, number] => {
      const b = el.getBoundingClientRect();
      return [(e.clientX - b.left) * scale(), (e.clientY - b.top) * scale()];
    };

    const marks = () => overlay(ink, input ? input.pointer() : null, held);

    // The frames next to this one go to the graphics card while nothing else happens, so that stepping shows at once.
    let idle = 0;
    let warmFrame = '';
    const warm = () => {
      const { doc, frame } = ed.v;
      if (idle || doc.frames.length < 2) return;
      warmFrame = frame;
      idle = requestIdleCallback(deadline => {
        idle = 0;
        const cur = ed.v;
        if (!cur.open || cur.doc !== doc || cur.frame !== frame) return;
        const i = doc.frames.findIndex(f => f.id === frame);
        if (i < 0) return;
        const n = doc.frames.length;
        const span = Math.min(n - 1, 24);
        const countFrame = (fid: string) => {
          let c = 0;
          for (const l of doc.layers) {
            if (l.kind === 'paint' && !l.hidden) c += tilesAt(doc, l.id, fid).size;
          }
          return c;
        };
        let seen = countFrame(frame);
        let timedOut = false;
        const visited = new Set<number>([i]);
        outer: for (let d = 1; d <= span; d++) {
          for (const dir of [1, -1]) {
            const idx = (i + d * dir + n * 2) % n;
            if (visited.has(idx)) continue;
            visited.add(idx);
            const fid = doc.frames[idx]!.id;
            const frameTiles = countFrame(fid);
            if (seen + frameTiles > 2600) break outer;
            seen += frameTiles;
            for (const l of doc.layers) {
              if (l.kind !== 'paint' || l.hidden) continue;
              for (;;) {
                if (deadline.timeRemaining() < 3) {
                  timedOut = true;
                  break outer;
                }
                if (!(screen?.warm(doc, l, fid, 16) ?? 0)) break;
              }
            }
          }
        }
        if (timedOut) warm();
      });
    };

    const paint = () => {
      raf = 0;
      if (ovRaf) {
        cancelAnimationFrame(ovRaf);
        ovRaf = 0;
      }
      if (gone) return;
      const v = ed.v;
      if (idle && warmFrame !== v.frame) {
        cancelIdleCallback(idle);
        idle = 0;
      }
      if (!v.open) return;
      sc.draw({
        w: v.doc.w,
        h: v.doc.h,
        parts: parts(onCanvas()),
        view: v.view,
        ground: v.ground,
        grid: v.grid && v.doc.mode === 'pixel',
        repeat: !!v.doc.wrap,
        live: !!live.painter || pen.down,
      });
      if (play.v.small) {
        const { scene, box: miniBox } = miniScene(
          v.doc,
          play.v.frame,
          v.frame,
          v.view,
          v.ground,
          scale(),
          area,
        );
        sc.draw(scene, miniBox);
      }
      marks();
      warm();
    };

    const draw = () => {
      if (!gone) raf ||= requestAnimationFrame(paint);
    };

    const drawOverlay = () => {
      if (!gone) {
        ovRaf ||= requestAnimationFrame(() => {
          ovRaf = 0;
          if (!gone && !raf) marks();
        });
      }
    };

    const ants = setInterval(() => {
      if (!gone && ed.v.sel && !raf) marks();
    }, 120);

    redraw.now = draw;
    redraw.tile = t => sc.touch(t);

    const size = () => {
      if (gone) return;
      const b = el.getBoundingClientRect();
      const w = Math.max(1, Math.round(b.width * scale()));
      const h = Math.max(1, Math.round(b.height * scale()));
      const first = area.w === 100;
      if (w === c.width && h === c.height) return;
      if (area.hold && !first) {
        const v = ed.v.view;
        const [x, y] = toDoc(v, area.w, area.h, w / 2, h / 2);
        setView({ ...v, x, y });
      }
      area.hold = false;
      for (const x of [c, o]) {
        x.width = w;
        x.height = h;
      }
      area.w = w;
      area.h = h;
      if (first && ed.v.open) fitView();
      if (raf) cancelAnimationFrame(raf);
      paint();
    };

    input = bindCanvasInput({ el, draw, drawOverlay, at, held });
    hand.up = input.flushEnd;

    const watch = new ResizeObserver(size);
    watch.observe(el);
    size();
    const subs = [ed, shared, session, pictures, play].map(x => (x as typeof ed).sub(draw));

    return () => {
      gone = true;
      rest();
      hand.up = () => {};
      input.cleanup();
      watch.disconnect();
      for (const f of subs) f();
      clearInterval(ants);
      cancelAnimationFrame(raf);
      cancelAnimationFrame(ovRaf);
      cancelIdleCallback(idle);
      redraw.now = () => {};
      redraw.tile = () => {};
      if (screen === sc) screen = null;
    };
  }, []);

  return (
    <div ref={box} className="stage" aria-label="Canvas" role="application">
      <canvas ref={gl} />
      <canvas ref={top} />
    </div>
  );
}
