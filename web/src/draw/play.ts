// Playing. The clock decides which frame shows, so a slow computer skips pictures and the tempo holds.
import { clipOf, order, runOf, speedOf, stepAt, type Step } from '../../../engine/anim.ts';
import type { Doc } from '../../../engine/doc.ts';
import { Store } from '../tiny.ts';
import { ed } from './state.ts';

/** on: the canvas plays. small: a small window in its corner plays. frame: the one that shows. */
export const play = new Store({ on: false, small: false, frame: '' });
/** While the pen is down, the canvas shows the chosen frame, whatever plays. */
export const pen = { down: false };
/** Every change of the playing picture with its time, for tests. */
export const shows: [number, string][] = [];
let t0 = 0;
let raf = 0;
let plan: {
  doc: Doc;
  frame: string;
  steps: Step[];
  loop: 'loop' | 'once' | 'pingpong';
} | null = null;

function steps() {
  const { doc, frame } = ed.v;
  if (plan?.doc !== doc || plan.frame !== frame) {
    const loop = clipOf(doc, frame)?.loop ?? 'loop';
    plan = {
      doc,
      frame,
      loop,
      steps: order(doc, runOf(doc, frame), speedOf(doc, frame), loop),
    };
  }
  return plan;
}

function tick(now: number) {
  raf = 0;
  if (!play.v.on && !play.v.small) return;
  if (!ed.v.open) {
    play.set({ on: false, small: false });
    return;
  }
  const { steps: l, loop } = steps();
  let i = stepAt(l, now - t0, loop);
  if (i === null) {
    if (play.v.on) {
      stop();
      if (!play.v.small) return;
    }
    if (now - t0 > l.reduce((n, s) => n + s.ms, 0) + 600) t0 = now;
    i = l.length - 1;
  }
  const f = l[i]!.frame;
  if (f !== play.v.frame) {
    play.set({ frame: f });
    shows.push([now, f]);
    if (shows.length > 2000) shows.splice(0, 1000);
  }
  if (l.length > 1 || play.v.on) raf = requestAnimationFrame(tick);
}

// The small window starts to play as soon as there is a second frame.
ed.sub(() => {
  if (play.v.small && !raf && ed.v.open && ed.v.doc.frames.length > 1) go();
});

/** From the chosen frame on. */
function go() {
  let ms = 0;
  const { steps: l } = steps();
  for (const s of l) {
    if (s.frame === ed.v.frame) break;
    ms += s.ms;
  }
  t0 = performance.now() - ms;
  raf ||= requestAnimationFrame(tick);
}

export const stop = () => {
  if (play.v.on) play.set({ on: false });
};

export function toggle() {
  if (play.v.on) return stop();
  play.set({ on: true, frame: ed.v.frame });
  go();
}

export function toggleSmall() {
  const small = !play.v.small;
  play.set({ small, ...(play.v.on ? {} : { frame: ed.v.frame }) });
  if (small && !play.v.on) go();
}

/** The frame that the canvas shows. */
export const onCanvas = () => (
  play.v.on && !pen.down && ed.v.doc.frames.some(f => f.id === play.v.frame)
    ? play.v.frame
    : ed.v.frame
);
