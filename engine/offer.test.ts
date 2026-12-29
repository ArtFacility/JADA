import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addLayer, changeLayer, newDoc, setTiles, type Doc, tilesAt } from './doc.ts';
import { startHeights } from './parts.ts';
import { takeOver } from './offer.ts';
import { STARTER } from './palette.ts';
import { compose } from './render.ts';
import { tilesOf } from './tiles.ts';

const box = (
  d: Doc,
  layer: string,
  frame: string,
  x: number,
  slot: number,
  n = 3,
) =>
  setTiles(
    d,
    layer,
    frame,
    tilesOf(new Uint8Array(n * n).fill(slot), { x, y: 0, w: n, h: n }, d.w, d.h),
  );

const none = () => undefined;

test('a suggestion replaces what one frame shows and nothing else', () => {
  let d = newDoc(8, 8, STARTER());
  const [f1] = d.frames;
  const low = d.layers[0]!.id;
  d = { ...d, frames: [f1!, { id: 'two', hold: 1 }] };
  d = box(box(d, low, f1!.id, 0, 3), low, 'two', 1, 4);
  let top: string;
  let off: string;
  [d, top] = addLayer(d, low);
  d = box(d, top, f1!.id, 4, 5);
  [d, off] = addLayer(d, top);
  d = changeLayer(box(d, off, f1!.id, 0, 6), off, { hidden: true });

  const o0 = newDoc(8, 8, d.own[Object.keys(d.own)[0]!]!);
  const o = box(
    {
      ...o0,
      layers: [{ ...o0.layers[0]!, pal: d.layers[0]!.pal }],
      own: d.own,
    },
    o0.layers[0]!.id,
    o0.frames[0]!.id,
    2,
    7,
  );
  const [n, id] = takeOver(d, o, f1!.id, 'From bot');

  assert.deepEqual(
    compose(n, f1!.id, none).px,
    compose(o, o.frames[0]!.id, none).px,
  );
  assert.deepEqual(
    compose(n, 'two', none).px,
    compose(d, 'two', none).px,
  );
  assert.equal(n.layers.at(-1)!.id, id);
  assert.equal(n.layers.length, 4);
  assert.ok(
    n.cels.get(n.layers.find(l => l.id === off)!.cels[f1!.id]!),
    'the hidden layer keeps its pixels',
  );
});

test('a suggestion of another size changes the canvas', () => {
  const d = box(newDoc(8, 8, STARTER()), 'x', 'y', 0, 1);
  const o = newDoc(12, 6, STARTER());
  const [n] = takeOver(newDoc(8, 8, STARTER()), o, 'none', 'a');
  assert.ok(d);
  assert.deepEqual([n.w, n.h], [12, 6]);
  assert.ok(n.own[o.layers[0]!.pal.slice(4)], 'its palette comes along');
});

test('a suggestion for the painting leaves its heights alone', () => {
  const d = box(newDoc(8, 8, STARTER()), 'x', 'y', 0, 1);
  const f = d.frames[0]!.id;
  const [n, h] = startHeights(box(d, d.layers[0]!.id, f, 0, 3), false, none);
  const o = newDoc(8, 8, STARTER());
  const [t] = takeOver(
    n,
    box(o, o.layers[0]!.id, o.frames[0]!.id, 2, 7),
    f,
    'a',
    none,
  );
  assert.ok(tilesAt(t, h, f).size);
  assert.equal(tilesAt(t, n.layers[0]!.id, f).size, 0);
});
