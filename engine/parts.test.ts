import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addFrame, copyFrames, unlinkFrames } from './anim.ts';
import { addLayer, changeLayer, newDoc, setTiles, tilesAt, type Doc } from './doc.ts';
import { MIDDLE } from './height.ts';
import { STARTER } from './palette.ts';
import {
  face,
  has,
  layersOf,
  newHeights,
  only,
  ownHeights,
  painted,
  pieces,
  sharing,
  startHeights,
} from './parts.ts';
import { HEIGHTS } from './starters.ts';
import { AREA, key, pixel, type Tiles } from './tiles.ts';

const none = () => undefined;

const dot = (n: number, at = 0): Tiles => {
  const t = new Uint8Array(AREA);
  t[at] = n;
  return new Map([[key(0, 0), t]]);
};

const doc = (n = 1) => {
  let d = newDoc(300, 20, STARTER());
  for (let i = 1; i < n; i++) {
    d = addFrame(d, d.frames.at(-1)!.id, d.layers[0]!.id, false)[0];
  }
  return d;
};

const f = (d: Doc, i: number) => d.frames[i]!.id;
const high = (d: Doc) => layersOf(d, 'high', none)[0]!;

test('a drawing without heights is all painting', () => {
  const d = doc();
  const p = pieces(d, none);
  assert.equal(p.paint, d);
  assert.equal(p.high, null);
  assert.equal(face(d, none), d);
  assert.equal(only(d, 'paint', none), d);
});

test('heights begin flat: everywhere, or below what is painted in any frame', () => {
  const d = doc();
  const [a, id] = startHeights(d, false, none);
  const t = tilesAt(a, id, f(a, 0));
  assert.deepEqual(
    [pixel(t, 0, 0), pixel(t, 299, 19), pixel(t, 300, 0), pixel(t, 0, 20)],
    [MIDDLE, MIDDLE, 0, 0],
  );
  assert(has(a, 'high', none) && has(a, 'paint', none));

  let two = doc(2);
  two = setTiles(two, two.layers[0]!.id, f(two, 0), dot(3, 5));
  two = setTiles(two, two.layers[0]!.id, f(two, 1), dot(4, 9));
  const [b, h] = startHeights(two, true, none);
  const u = tilesAt(b, h, f(b, 1));
  assert.deepEqual(
    [pixel(u, 5, 0), pixel(u, 9, 0), pixel(u, 6, 0)],
    [MIDDLE, MIDDLE, 0],
  );
  assert.equal(
    b.layers.at(-1)!.cels[f(b, 0)],
    b.layers.at(-1)!.cels[f(b, 1)],
    'one for all frames',
  );
});

test('what goes to the games', () => {
  const d = doc();
  const painting = setTiles(d, d.layers[0]!.id, f(d, 0), dot(3));
  const both = startHeights(painting, true, none)[0];
  const p = pieces(both, none);
  assert(p.paint && p.high && p.beside);
  assert.equal(p.paint.layers.length, 1);
  assert.equal(face(both, none).layers[0]!.id, d.layers[0]!.id);

  const bare = startHeights(d, false, none)[0];
  const q = pieces(bare, none);
  assert(
    !q.paint && q.high && q.beside,
    'nothing painted: only the heights, under their own name',
  );
  assert(!painted(bare, 'paint', none));

  const alone = newDoc(8, 8, HEIGHTS());
  const r = pieces(alone, none);
  assert(!r.paint && r.high === alone && !r.beside, 'made as a height map: the plain name');
  const off = pieces(changeLayer(both, high(both).id, { hidden: true }), none);
  assert(off.paint && !off.high, 'hidden heights stay here');
});

test('heights are the same in every frame until one is changed', () => {
  const [d, id] = startHeights(doc(4), false, none);
  const at = (d: Doc, i: number) => pixel(tilesAt(d, id, f(d, i)), 0, 0);
  const edit = (d: Doc, i: number, n: number) =>
    ownHeights(d, setTiles(d, id, f(d, i), dot(n)), [f(d, i)], none);

  const all = edit(d, 0, 200);
  assert.deepEqual(
    [0, 1, 2, 3].map(i => at(all, i)),
    [200, 200, 200, 200],
    'in the first frame: for all',
  );
  const one = edit(all, 2, 50);
  assert.deepEqual(
    [0, 1, 2, 3].map(i => at(one, i)),
    [200, 200, 50, 200],
    'in another: only there',
  );
  assert.deepEqual(
    [sharing(one, high(one), f(one, 3)), sharing(one, high(one), f(one, 2))],
    [
      { n: 3, home: f(one, 0) },
      { n: 1, home: f(one, 2) },
    ],
  );

  const again = edit(edit(one, 2, 60), 0, 210);
  assert.deepEqual(
    [0, 1, 2, 3].map(i => at(again, i)),
    [210, 210, 60, 210],
  );
  const several = ownHeights(
    d,
    setTiles(d, id, f(d, 2), dot(9)),
    [f(d, 2), f(d, 3)],
    none,
  );
  assert.deepEqual(
    [0, 1, 2, 3].map(i => at(several, i)),
    [MIDDLE, MIDDLE, 9, 9],
  );
  assert.equal(
    sharing(several, high(several), f(several, 2)).n,
    2,
    'frames changed together stay together',
  );

  const p = d.layers[0]!.id;
  const l = setTiles(d, p, f(d, 0), dot(5));
  assert.equal(ownHeights(d, l, [f(d, 0)], none), l, 'the painting is left alone');
});

test('new frames have the heights of the ones before them', () => {
  const [s, id] = startHeights(doc(2), false, none);
  const d = setTiles(unlinkFrames(s, id, [f(s, 1)]), id, f(s, 1), dot(77));
  const cel = (d: Doc, i: number) =>
    d.layers.find(l => l.id === id)!.cels[f(d, i)];

  for (const copy of [false, true]) {
    const n = newHeights(d, addFrame(d, f(d, 1), id, copy)[0], none);
    assert.equal(cel(n, 2), cel(n, 1));
  }
  const twins = newHeights(d, copyFrames(d, [f(d, 0), f(d, 1)])[0], none);
  assert.deepEqual([cel(twins, 2), cel(twins, 3)], [cel(d, 0), cel(d, 1)]);
  assert.equal(twins.cels.size, d.cels.size + 0, 'no copies are kept');

  const shared = newHeights(
    d,
    addFrame(d, f(d, 1), d.layers[0]!.id, true)[0],
    none,
  );
  assert.equal(cel(shared, 2), cel(d, 1));
  assert(
    shared.cels.has(cel(shared, 2)!),
    'heights that a copied frame shares already are kept',
  );

  const more = addLayer(d, id)[0];
  assert.equal(
    layersOf(more, 'high', none).length,
    2,
    'a layer made beside the heights is one of them',
  );
});
