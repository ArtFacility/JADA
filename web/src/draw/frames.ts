// What one can do with frames: the commands behind the timeline and the keys.
import { addClip, addFrame, clipOf, copyFrames, dropFrames, frameName, linkFrames, moveFrames, nameFrame, runOf, setHold, speedOf, unlinkFrames } from '../../../engine/anim.ts';
import { frameAt, layerOf, MAX_ANIM } from '../../../engine/doc.ts';
import { register } from '../keys.ts';
import { toast } from '../store.ts';
import { ask } from '../ui.tsx';
import { stop, toggle } from './play.ts';
import { change, choose, settle } from './session.ts';
import { newHeights } from '../../../engine/parts.ts';
import { commit, ed, picked, sharedPalette } from './state.ts';

const D = () => ed.v.doc;
const ready = () => {
  if (!ed.v.look) return true;
  toast(ed.v.look, true);
  return false;
};

export function newFrame(copy: boolean) {
  settle();
  const d = D();
  if (!ready()) return;
  if (Math.max(d.w, d.h) > MAX_ANIM) {
    toast(`Animations can be ${MAX_ANIM} × ${MAX_ANIM} at most. This drawing is ${d.w} × ${d.h}.`, true);
    return;
  }
  stop();
  const l = layerOf(d, ed.v.layer);
  const layer = l?.kind === 'paint' ? l.id : '';
  const [doc, frame] = addFrame(d, ed.v.frame, layer, copy);
  commit(
    { doc: newHeights(d, doc, sharedPalette) },
    copy ? 'Copy the frame' : 'New frame',
    '',
    { frame, picked: [] },
  );
}

export function twinFrames() {
  settle();
  if (!ready()) return;
  if (Math.max(D().w, D().h) > MAX_ANIM) return newFrame(true);
  const [doc, made] = copyFrames(D(), picked());
  commit(
    { doc: newHeights(D(), doc, sharedPalette) },
    'Duplicate frames',
    '',
    { frame: made[0]!, picked: made.length > 1 ? made : [] },
  );
}

export function dropThem() {
  settle();
  if (!ready()) return;
  stop();
  const l = picked();
  const i = frameAt(D(), l[0]!);
  const doc = dropFrames(D(), l);
  commit(
    { doc },
    l.length > 1 ? 'Take out frames' : 'Take out the frame',
    '',
    { frame: doc.frames[Math.min(i, doc.frames.length - 1)]!.id, picked: [] },
  );
}

export const holdFor = (f: (n: number) => number) =>
  change(d => setHold(d, picked(), f), 'Hold');

export const shift = (ids: readonly string[], before: number) =>
  change(d => moveFrames(d, ids, before), ids.length > 1 ? 'Move frames' : 'Move the frame');

export const link = () => {
  const l = picked();
  if (l.length < 2) {
    toast('Choose several frames first: Shift+click takes a run, Ctrl+click single ones.');
    return;
  }
  change(d => linkFrames(d, ed.v.layer, l), 'Link drawings');
};

export const unlink = () =>
  change(d => unlinkFrames(d, ed.v.layer, picked()), 'Own drawings');

export async function rename(id: string) {
  const i = frameAt(D(), id);
  const n = await ask(
    `Name of frame ${i + 1}. Frames with names go to the games as single pictures`,
    D().frames[i]!.name ?? ' ',
    'Name it',
  );
  if (n !== null) {
    change(d => nameFrame(d, id, n.slice(0, 60)), 'Name the frame');
  }
}

export async function newClip() {
  const l = picked().length > 1 ? picked() : runOf(D(), ed.v.frame).map(f => f.id);
  const taken = l.map(id => clipOf(D(), id)).find(x => x);
  if (taken) {
    toast(`Some of these frames are in "${taken.name}" already. A frame belongs to one clip.`, true);
    return;
  }
  const n = await ask(
    `A clip of frames ${frameName(D(), frameAt(D(), l[0]!))} to ${frameName(D(), frameAt(D(), l.at(-1)!))}`,
    'walk',
    'Make the clip',
  );
  if (!n) return;
  settle();
  const r = addClip(D(), n.slice(0, 60), l);
  if (r) commit({ doc: r[0] }, 'New clip');
}

/** by: 1 or -1. all: through every frame, otherwise round and round in the clip. */
export function step(by: number, all: boolean) {
  stop();
  const l = all ? D().frames : runOf(D(), ed.v.frame);
  const i = l.findIndex(f => f.id === ed.v.frame);
  const n = l[(i + by + l.length) % l.length]!;
  if (n.id !== ed.v.frame) choose({ frame: n.id });
}

export const onion = () =>
  ed.set(v => ({ onion: { ...v.onion, on: !v.onion.on } }));

export const quick = () => {
  settle();
  ed.set(v => ({ quick: !v.quick, bare: false, picked: [] }));
};

/** How long the chosen frame shows, in milliseconds. */
const pace = () =>
  1000 * (D().frames[frameAt(D(), ed.v.frame)]?.hold ?? 1) / speedOf(D(), ed.v.frame);

const W = 'draw' as const;
const Q = 'quick' as const;
const F = 'Frames';
const M = 'Quick animation mode';

register(
  { id: 'quick', group: F, name: 'Quick animation mode, on and off', keys: ['Q'], where: W, run: quick },
  { id: 'prev', group: F, name: 'Previous frame', keys: [','], where: W, pace, run: () => step(-1, true) },
  { id: 'next', group: F, name: 'Next frame', keys: ['.'], where: W, pace, run: () => step(1, true) },
  { id: 'addframe', group: F, name: 'New empty frame', keys: ['Alt+W'], where: W, run: () => newFrame(false) },
  { id: 'twinframe', group: F, name: 'Duplicate the chosen frames', keys: ['Alt+Shift+W'], where: W, run: twinFrames },
  { id: 'playstop', group: F, name: 'Play and stop', keys: ['Shift+Enter'], where: W, run: toggle },
  { id: 'onions', group: F, name: 'Onion skin, on and off', keys: ['Alt+C'], where: W, run: onion },
  { id: 'qprev', group: M, name: 'Previous frame; held down, it flips', keys: ['A'], where: Q, pace, run: () => step(-1, false) },
  { id: 'qnext', group: M, name: 'Next frame; held down, it flips', keys: ['D'], where: Q, pace, run: () => step(1, false) },
  { id: 'qnew', group: M, name: 'New empty frame', keys: ['W'], where: Q, run: () => newFrame(false) },
  { id: 'qcopy', group: M, name: 'New frame with a copy of this drawing', keys: ['Shift+W'], where: Q, run: () => newFrame(true) },
  { id: 'qplay', group: M, name: 'Play and stop', keys: ['S'], where: Q, run: toggle },
  { id: 'qonion', group: M, name: 'Onion skin, on and off', keys: ['C'], where: Q, run: onion },
  ...[1, 2, 3, 4].map(n => ({
    id: 'qhold' + n,
    group: M,
    name: `Hold this drawing for ${n} ${n > 1 ? 'frames' : 'frame'}`,
    keys: [String(n)],
    where: Q,
    run: () => holdFor(() => n),
  })),
  { id: 'qdrop', group: M, name: 'Take this frame out', keys: ['Shift+X'], where: Q, run: dropThem },
);
