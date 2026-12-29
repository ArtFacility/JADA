import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dice, scribble, BRUSH } from './testing.ts';
import { bounds, count, EMPTY, pixel, read, sameTiles, tilesOf, type Tiles } from './tiles.ts';
import { drawLine, ellipse, through } from './brush.ts';
import { Painter, same256, solid } from './paint.ts';
import { box, inverted, join, lasso, lift, masked, ofMask, ofSlots, outline, without } from './select.ts';
import { lay, placeOf } from './transform.ts';
import { flood } from './fill.ts';
import { convert, indexed, nearest } from './match.ts';
import { paletteOf, shade, STARTER, tableOf } from './palette.ts';

const W = 600;
const H = 520;
const n = (t: Tiles | null) =>
  t ? count(t).reduce((a, b) => a + b, 0) : 0;
const flat = (t: Tiles) => read(t, { x: 0, y: 0, w: W, h: H });

test('selections add up, are cut, inverted and met, checked pixel by pixel', () => {
  const r = dice(4);
  for (let i = 0; i < 12; i++) {
    const a = box(
      {
        x: Math.floor(r() * 400) - 40,
        y: Math.floor(r() * 400),
        w: 300,
        h: 260,
      },
      W,
      H,
    );
    const b = lasso(
      Array.from({ length: 10 }, () => r() * 560),
      W,
      H,
    );
    const A = flat(a);
    const B = flat(b);
    const check = (t: Tiles | null, f: (p: number, q: number) => boolean) => {
      const T = flat(t ?? EMPTY);
      for (let k = 0; k < T.length; k++) {
        if (!!T[k] !== f(A[k]!, B[k]!)) assert.fail(`pixel ${k}`);
      }
    };
    check(join(a, b, 'add'), (p, q) => !!(p || q));
    check(join(a, b, 'cut'), (p, q) => !!p && !q);
    check(join(a, b, 'both'), (p, q) => !!(p && q));
    check(inverted(a, W, H), p => !p);
    check(join(a, b, 'new'), (_, q) => !!q);
  }
  assert.equal(join(null, box({ x: 0, y: 0, w: 0, h: 5 }, W, H), 'new'), null);
  assert.equal(
    n(inverted(box({ x: 0, y: 0, w: 1, h: 1 }, W, H), W, H)),
    W * H - 1,
  );
});

test('the lines around a selection close, and lie where it ends', () => {
  const l = outline(box({ x: 10, y: 20, w: 300, h: 40 }, W, H))!;
  assert.equal(l.length, 16);
  assert.deepEqual(
    [...l].sort((a, b) => a - b).slice(-2),
    [310, 310],
  );
});

test('taking a part out and putting it back changes nothing', () => {
  const t = scribble(scribble(EMPTY, W, H, 3, dice(1)), W, H, 5, dice(2));
  const s = lasso([50, 50, 500, 90, 300, 480, 90, 300], W, H);
  const p = lift(t, s)!;
  const rest = without(t, s);
  assert.equal(n(rest) + n(masked(t, s)), n(t));
  const q = new Painter(rest, W, H, { map: solid(0) });
  lay(q, p, placeOf(p));
  assert(sameTiles(q.done(), t));
});

test('four quarter turns, two flips, and there and back again end where they began', () => {
  const t = scribble(EMPTY, 200, 170, 4, dice(3), 5);
  let p = lift(t, null)!;
  const first = p;
  const again = (o: Partial<ReturnType<typeof placeOf>>) => {
    const q = new Painter(EMPTY, W, H, { map: solid(0) });
    lay(q, p, { ...placeOf(p), x: 300, y: 260, ...o });
    p = lift(q.done(), null)!;
  };
  for (let i = 0; i < 4; i++) again({ turn: Math.PI / 2 });
  assert.deepEqual(p.px, first.px);
  again({ turn: Math.PI });
  again({ sx: -1 });
  again({ sy: -1 });
  assert.deepEqual(p.px, first.px);
  again({ sx: 2, sy: 2 });
  assert.equal(p.box.w, first.box.w * 2);
  again({ sx: 0.5, sy: 0.5 });
  assert.deepEqual(p.px, first.px);
});

test('scaling and turning bring no new slots', () => {
  const t = scribble(
    scribble(EMPTY, 200, 170, 4, dice(3), 5),
    200,
    170,
    9,
    dice(4),
    4,
  );
  const p = lift(t, null)!;
  const q = new Painter(EMPTY, W, H, { map: solid(0) });
  lay(q, p, { x: 300, y: 250, sx: 1.7, sy: 0.6, turn: 0.7 });
  const c = count(q.done());
  c.forEach((v, i) => {
    if (v && i) assert([4, 9].includes(i));
  });
  assert(Math.abs(n(q.done()) / n(t) / 1.7 / 0.6 - 1) < 0.03);
});

test('everything touching a point: the same as the slow way', () => {
  const t = scribble(EMPTY, W, H, 3, dice(8), 14, 20);
  const px = flat(t);
  const m = flood(px, W, H, 5, 5);
  const slow = new Uint8Array(W * H);
  const todo = [5 * W + 5];
  slow[todo[0]!] = 1;
  for (let i; (i = todo.pop()) !== undefined; ) {
    const x = i % W;
    for (const j of [x ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
      if (j >= 0 && j < px.length && !slow[j] && px[j] === px[i]) {
        slow[j] = 1;
        todo.push(j);
      }
    }
  }
  assert.deepEqual(m, slow);
  assert.equal(
    n(ofMask(m, W, H)),
    m.reduce((a, b) => a + b, 0),
  );
});

test('by colour', () => {
  const t = scribble(scribble(EMPTY, W, H, 3, dice(1)), W, H, 5, dice(2));
  const c = count(t);
  assert.equal(n(ofSlots(t, new Set([5]), W, H)), c[5]);
  assert.equal(n(ofSlots(t, new Set([0]), W, H)), W * H - n(t));
});

test('a curve goes through all its points, a closed one comes back', () => {
  const pts: [number, number][] = [
    [50, 50],
    [200, 300],
    [260, 80],
    [500, 400],
  ];
  for (const closed of [false, true]) {
    const l = through(pts, true, closed);
    for (const [x, y] of pts) {
      assert(l.some(k => Math.hypot(k.x - x, k.y - y) < 0.01));
    }
    assert.equal(
      Math.hypot(l.at(-1)!.x - 50, l.at(-1)!.y - 50) < 0.01,
      closed,
    );
    const p = new Painter(EMPTY, W, H, { map: solid(1) });
    drawLine(p, l, { ...BRUSH, size: 6 });
    assert(pixel(p.done(), 200, 300));
  }
  assert(
    ellipse(0, 0, 50, 30).every(
      ([x, y]) => Math.abs((x / 50) ** 2 + (y / 30) ** 2 - 1) < 1e-9,
    ),
  );
});

test('matching: a colour of the palette finds itself, others the closest', () => {
  const p = STARTER();
  const t = tableOf(p);
  const s = p.slots.map(x => x.n);
  const near = nearest(t, s);
  for (const x of s) {
    assert.equal(near(t[x * 4]!, t[x * 4 + 1]!, t[x * 4 + 2]!), x);
  }
  const q = paletteOf(['#ff0000', '#00ff00', '#0000ff']);
  const Q = tableOf(q);
  const f = nearest(Q, [1, 2, 3]);
  assert.deepEqual([f(200, 30, 20), f(80, 220, 60), f(20, 40, 160)], [1, 2, 3]);
  assert.deepEqual(
    [...indexed(Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 100), f)],
    [1, 0],
  );
  assert.equal(convert(t, t, s)[7], 7);
});

test('shading goes one step along the ramp, once in a stroke, and stops at its end', () => {
  const p = STARTER();
  const dark = shade(p, -1);
  const light = shade(p, 1);
  assert.deepEqual([dark[3], dark[1], light[5], light[4]], [2, 1, 5, 5]);
  const base = tilesOf(
    new Uint8Array(100 * 100).fill(4),
    { x: 0, y: 0, w: 100, h: 100 },
    W,
    H,
  );
  const q = new Painter(base, W, H, { map: dark });
  for (let i = 0; i < 5; i++) q.span(10, 0, 50);
  assert.equal(pixel(q.done(), 20, 10), 3);
  assert.deepEqual(bounds(q.done()), { x: 0, y: 0, w: 100, h: 100 });
  assert.equal(same256()[9], 9);
});
