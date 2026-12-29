// Palettes: the changes themselves (with the server, on the same cases) and what they do to drawings.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { addLayer, newDoc, setTiles, tilesAt } from './doc.ts';
import { compose } from './render.ts';
import {
  addExtra,
  applyOp,
  applyOps,
  changePalette,
  dropExtra,
  flattened,
  followGone,
  inverse,
  override,
  slotsUsed,
  type PalOp,
} from './palops.ts';
import { paletteOf, STARTER, tableOf, type Palette } from './palette.ts';
import { dice, scribble } from './testing.ts';
import { EMPTY, pixel } from './tiles.ts';

const at = join(import.meta.dirname, 'fixtures/palette-ops.json');

const LISTS: PalOp[][] = [
  [
    { op: 'set', n: 7, c: '#010203' },
    { op: 'set', n: 7, name: 'blood' },
    { op: 'set', n: 8, name: '' },
  ],
  [
    { op: 'add', c: '#aabbcc' },
    { op: 'add', c: '#000001', name: 'after red', after: 7 },
  ],
  [
    { op: 'drop', n: 7, to: 8 },
    { op: 'add', c: '#123456' },
    { op: 'drop', n: 8, to: 6 },
  ],
  [{ op: 'order', slots: [5, 4, 3, 99] }],
  [
    { op: 'ramps', ramps: [{ id: 'a', name: 'A', slots: [1, 2, 2, 77] }] },
    { op: 'drop', n: 2, to: 1 },
  ],
  [
    {
      op: 'variant',
      id: 'n',
      name: 'Night',
      over: { 1: '#000000', 7: '#110000' },
    },
    { op: 'variant', id: 'n', over: { 1: null, 224: '#ffffff' } },
    { op: 'drop', n: 7, to: 6 },
  ],
  [{ op: 'variant', id: 'x' }, { op: 'novariant', id: 'x' }],
  [{ op: 'set', n: 99, c: '#000000' }],
  [{ op: 'set', n: 1, c: 'red' }],
  [{ op: 'drop', n: 1, to: 1 }],
  [{ op: 'drop', n: 1, to: 200 }],
];

const run = (ops: PalOp[]) => {
  try {
    return JSON.parse(JSON.stringify(applyOps(STARTER(), ops)));
  } catch {
    return null;
  }
};

// made once, never again
if (!existsSync(at)) {
  writeFileSync(
    at,
    JSON.stringify({
      start: STARTER(),
      cases: LISTS.map(ops => ({ ops, want: run(ops) })),
    }),
  );
}

test('changes to a palette give what is written down', () => {
  const f = JSON.parse(readFileSync(at, 'utf8'));
  for (const c of f.cases) {
    let r: unknown = null;
    try {
      r = JSON.parse(JSON.stringify(applyOps(f.start, c.ops)));
    } catch {
      /* refused */
    }
    assert.deepEqual(r, c.want, JSON.stringify(c.ops));
  }
});

test('a number is never given twice, and a palette can be full', () => {
  const r = dice(5);
  let p = STARTER();
  const ever = new Set(p.slots.map(s => s.n));
  for (let i = 0; i < 150; i++) {
    if (r() < 0.4 && p.slots.length > 2) {
      const l = p.slots.map(s => s.n);
      const a = l[Math.floor(r() * l.length)]!;
      p = applyOp(p, { op: 'drop', n: a, to: l.find(x => x !== a)! });
    } else {
      p = applyOp(p, { op: 'add', c: '#00ff00' });
      const n = p.next - 1;
      assert(!ever.has(n));
      ever.add(n);
    }
  }
  assert.throws(() => {
    for (;;) p = applyOp(p, { op: 'add', c: '#00ff00' });
  }, /full/);
  assert.equal(Math.max(...p.slots.map(s => s.n)), 223);
});

test('undo of a palette change', () => {
  const p = applyOp(STARTER(), {
    op: 'variant',
    id: 'n',
    name: 'Night',
    over: { 1: '#000000' },
  });
  for (const o of [
    { op: 'set', n: 7, c: '#010203', name: 'x' },
    { op: 'order', slots: [9, 8, 7] },
    { op: 'ramps', ramps: [] },
    { op: 'variant', id: 'n', name: 'N', over: { 1: null, 2: '#ffffff' } },
    { op: 'variant', id: 'new' },
    { op: 'novariant', id: 'n' },
  ] as PalOp[]) {
    assert.deepEqual(applyOp(applyOp(p, o), inverse(p, o)!), p, o.op);
  }
});

const W = 300;
const H = 300;

const art = (pal: string, seed: number, slots: number[]) => {
  const r = dice(seed);
  let d = newDoc(W, H, pal);
  let t = EMPTY;
  for (const s of slots) t = scribble(t, W, H, s, r, 3, 40);
  return setTiles(d, d.layers[0]!.id, d.frames[0]!.id, t);
};

const look = (d: ReturnType<typeof art>, p: Palette) =>
  compose(d, d.frames[0]!.id, () => p).px;

test('two drawings change through one colour, and an override holds', () => {
  const p = STARTER();
  const a = art('p', 1, [7, 8]);
  const b = override(art('p', 2, [7, 9]), 'p', 7, '#00ff00');
  const q = applyOp(p, { op: 'set', n: 7, c: '#0000ff' });
  assert.notDeepEqual(look(a, p), look(a, q));
  assert.deepEqual(look(b, p), look(b, q));
  assert.deepEqual(look(override(b, 'p', 7, null), q).length, W * H * 4);
  assert.notDeepEqual(
    look(override(b, 'p', 7, null), p),
    look(override(b, 'p', 7, null), q),
  );
});

test('a deleted colour: the drawing looks the same whether its pixels have followed yet or not', () => {
  const a = art('p', 3, [7, 8, 9]);
  const p = applyOps(STARTER(), [
    { op: 'drop', n: 7, to: 8 },
    { op: 'drop', n: 8, to: 20 },
  ]);
  const b = followGone(a, 'p', p);
  assert.deepEqual(look(a, p), look(b, p));
  const n = slotsUsed(b, 'p');
  assert(n[7] === 0 && n[8] === 0 && n[20]! > 0);
  assert.equal(followGone(b, 'p', p), b, 'only once');

  const later = applyOp(p, { op: 'drop', n: 20, to: 1 });
  const c = followGone(b, 'p', later);
  assert.deepEqual(look(a, later), look(c, later));
  assert(slotsUsed(c, 'p')[20] === 0);
});

test('own and shared colours added at the same time do not collide', () => {
  const [a, n] = addExtra(art('p', 4, [7]), 'p', '#ff00aa');
  const p = applyOp(STARTER(), { op: 'add', c: '#00aaff' });
  assert.equal(n, 224);
  assert.equal(p.next - 1, 22);
  const t = tableOf(p, a.local.p);
  assert.deepEqual(
    [...t.slice(224 * 4, 224 * 4 + 3), ...t.slice(22 * 4, 22 * 4 + 3)],
    [255, 0, 170, 0, 170, 255],
  );
  let d = a;
  for (let i = 0; i < 31; i++) d = addExtra(d, 'p', '#000000')[0];
  assert.throws(() => addExtra(d, 'p', '#000000'), /32/);
  const e = dropExtra(d, 'p', 224, 7);
  assert.equal(addExtra(e, 'p', '#111111')[1], 224);
});

test('another palette for a layer: by number, or by the nearest colour', () => {
  const p = STARTER();
  const q = paletteOf(['#a8433e', '#17151c', '#ffffff']);
  const a = art('p', 5, [1, 7]);
  const l = a.layers[0]!.id;
  const s = { p, t: tableOf(p) };
  const to = { p: q, t: tableOf(q) };
  const near = changePalette(a, l, 'q', 'nearest', s, to);
  const num = changePalette(a, l, 'q', 'number', s, to);
  const T = (d: typeof a) => tilesAt(d, l, d.frames[0]!.id);

  for (let i = 0; i < 4000; i++) {
    const x = (i * 7) % W;
    const y = (i * 13) % H;
    const was = pixel(T(a), x, y);
    assert.equal(pixel(T(near), x, y), was === 7 ? 1 : was === 1 ? 2 : 0);
    assert.equal(pixel(T(num), x, y), was === 7 ? 1 : was);
  }
  assert.deepEqual(look(near, q), look(a, p));

  const [two] = addLayer(a, l);
  assert(
    changePalette(two, l, 'q', 'number', s, to).layers.some(x => x.pal === 'p'),
  );
});

test("a palette of the drawing's own, made from what it shows", () => {
  const p = STARTER();
  const [a] = addExtra(
    override(art('p', 6, [7, 224]), 'p', 7, '#00ff00'),
    'p',
    '#123123',
  );
  assert.deepEqual(look(a, p), look({ ...a, local: {} }, flattened(p, a.local.p)));
});
