import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fill, pour } from './fill.ts';
import { greyOf, lit, normalMap, Relief, type ReliefSet } from './height.ts';
import { Painter, solid } from './paint.ts';
import { around, box, lassoIn } from './select.ts';
import { HEIGHTS } from './starters.ts';
import { tableOf } from './palette.ts';
import { bounds, EMPTY, pixel, type Tiles } from './tiles.ts';

const flat = (w: number, h: number, n = 112) =>
  pour(EMPTY, box({ x: 0, y: 0, w, h }, w, h), w, h, { map: solid(n) });

const draw = (
  t: Tiles,
  w: number,
  h: number,
  pts: [number, number][],
  o: Partial<ReliefSet> = {},
) => {
  const p = new Painter(t, w, h, { map: solid(0) });
  const r = new Relief(p, { size: 40, strength: 50, soft: 100, up: true, ...o });
  r.start(...pts[0]!);
  for (const q of pts.slice(1)) r.move(...q);
  return p.done();
};

test('raising and lowering: soft, once per stroke, within the range, only where something is', () => {
  const W = 300;
  const H = 300;
  const a = draw(flat(W, H), W, H, [
    [100, 100],
    [200, 100],
    [100, 100],
    [200, 100],
  ]);
  assert(pixel(a, 150, 100) >= 160 && pixel(a, 150, 100) <= 162);
  assert.equal(pixel(a, 150, 125), 112);
  let last = 999;
  for (let y = 100; y < 122; y++) {
    const v = pixel(a, 150, y);
    assert((v <= last && last - v < 12) || last === 999);
    last = v;
  }

  assert.equal(
    pixel(draw(flat(W, H, 200), W, H, [[50, 50]], { soft: 0 }), 50, 50),
    223,
  );
  assert.equal(
    pixel(
      draw(flat(W, H, 20), W, H, [[50, 50]], { soft: 0, up: false }),
      50,
      50,
    ),
    1,
  );
  assert.equal(draw(EMPTY, W, H, [[50, 50]]), EMPTY);

  const m = draw(flat(W, H), W, H, [[50, 60]], { mirror: { x: 150, y: 150 } });
  for (const [x, y] of [
    [50, 60],
    [249, 60],
    [50, 239],
    [249, 239],
  ] as const) {
    assert(pixel(m, x, y) > 155);
  }
  const s = draw(flat(W, H), W, H, [[50, 50]], {
    mask: box({ x: 0, y: 0, w: 50, h: 300 }, W, H),
  });
  assert(pixel(s, 49, 50) > 150 && pixel(s, 51, 50) === 112);
});

test('raising over the edge of a texture', () => {
  const a = draw(flat(200, 120), 200, 120, [[0, 60]], { wrap: true });
  const b = draw(flat(200, 120), 200, 120, [[100, 60]]);
  for (let x = -20; x < 20; x++) {
    assert.equal(pixel(a, (x + 200) % 200, 60), pixel(b, 100 + x, 60));
  }
});

test('a normal map of a slope, and of flat ground', () => {
  const g = Uint8Array.from({ length: 64 }, (_, i) => (i % 8) * 10);
  const n = normalMap(g, 8, 8, 2.5);
  const k = (2.5 * 10) / 255;
  const l = Math.hypot(k, 1);
  assert.deepEqual(
    [...n.subarray(8 * 4 * 3 + 8, 8 * 4 * 3 + 12)],
    [
      Math.floor(127.5 - (k / l) * 127.5),
      127,
      Math.floor(127.5 + 127.5 / l),
      255,
    ],
  );
  assert.deepEqual(
    [...normalMap(new Uint8Array(4).fill(9), 2, 2, 5).subarray(0, 4)],
    [127, 127, 255, 255],
  );
});

test('single bumps give what Godot 4.7.2 gave', () => {
  for (const [x, y, near] of [
    [
      3,
      3,
      [
        [3, 2, 127, 216, 218],
        [2, 3, 38, 127, 218],
        [3, 3, 200, 54, 202],
      ],
    ],
    [
      0,
      0,
      [
        [0, 0, 200, 54, 202],
        [6, 0, 38, 127, 218],
        [0, 5, 127, 216, 218],
      ],
    ],
  ] as [number, number, number[][]][]) {
    const g = new Uint8Array(42).fill(100);
    g[y * 7 + x] = 200;
    const n = normalMap(g, 7, 6, 2.5);
    for (const [a, b, ...c] of near) {
      assert.deepEqual(
        [...n.subarray((b! * 7 + a!) * 4, (b! * 7 + a!) * 4 + 3)],
        c,
      );
    }
  }
});

test('the lamp: a picture on the surface keeps its colours and is lit with it', () => {
  const W = 60;
  const flat = new Float32Array(W * W).fill(112);
  const hill = Float32Array.from({ length: W * W }, (_, i) =>
    Math.max(0, 200 - 12 * Math.hypot((i % W) - 30, Math.floor(i / W) - 30)),
  );
  const skin = new Uint8ClampedArray(W * W * 4);
  for (let i = 0; i < W * W; i++) {
    if (i % W < 50) skin.set([91, 140, 78, 255], i * 4);
  }
  const at = (p: Uint8ClampedArray, x: number, y: number) => [
    ...p.subarray((y * W + x) * 4, (y * W + x) * 4 + 4),
  ];
  const bare = lit(hill, W, W, 1, 8, [-1, 0]);
  const worn = lit(hill, W, W, 1, 8, [-1, 0], skin);
  const on = at(lit(flat, W, W, 1, 8, [0, 0], skin), 30, 30);

  assert(
    on[1]! > on[0]! && on[0]! > on[2]! && Math.abs(on[0]! / on[1]! - 91 / 140) < 0.02,
    on.join(),
  );
  assert(
    at(worn, 22, 30)[1]! > at(worn, 38, 30)[1]! + 20,
    'lit from the left',
  );
  assert.deepEqual(
    at(worn, 55, 30),
    at(bare, 55, 30),
    'where the picture is clear the surface shows',
  );
  assert.equal(on[3], 255);
});

test('the lamp: a hill is bright on the side that faces it', () => {
  const W = 60;
  const g = Float32Array.from({ length: W * W }, (_, i) =>
    Math.max(0, 200 - 12 * Math.hypot((i % W) - 30, Math.floor(i / W) - 30)),
  );
  const at = (p: Uint8ClampedArray, x: number, y: number) => p[(y * W + x) * 4]!;
  const left = lit(g, W, W, 1, 8, [-1, 0]);
  const right = lit(g, W, W, 1, 8, [1, 0]);
  const top = lit(g, W, W, 1, 8, [0, -1]);
  assert(at(left, 22, 30) > at(left, 38, 30) + 30);
  assert(at(right, 38, 30) > at(right, 22, 30) + 30);
  assert(at(top, 30, 22) > at(top, 30, 38) + 30);
});

test('grey is the height', () => {
  const t = tableOf(HEIGHTS(), undefined);
  assert.deepEqual(
    [
      ...greyOf(
        Uint8Array.from([
          ...t.subarray(4, 8),
          ...t.subarray(223 * 4, 223 * 4 + 4),
          9,
          9,
          9,
          0,
        ]),
      ),
    ],
    [0, 255, 0],
  );
});

test('selections go over the edge of a texture', () => {
  const s = around({ x: 90, y: 70, w: 20, h: 20 }, 100, 80);
  for (const [x, y, v] of [
    [95, 75, 1],
    [5, 75, 1],
    [95, 5, 1],
    [5, 5, 1],
    [50, 40, 0],
    [10, 10, 0],
    [9, 9, 1],
  ] as const) {
    assert.equal(pixel(s, x, y), v, `${x},${y}`);
  }
  const l = lassoIn([-10, 10, 10, 10, 10, 30, -10, 30], 100, 80, true);
  assert(pixel(l, 95, 20) && pixel(l, 5, 20) && !pixel(l, 50, 20));
  assert.deepEqual(
    bounds(lassoIn([-10, 10, 10, 10, 10, 30, -10, 30], 100, 80, false)),
    { x: 0, y: 10, w: 10, h: 20 },
  );
  assert(
    fill({
      w: 100,
      h: 80,
      x: 50,
      y: 40,
      gap: 0,
      over: 0,
      wrap: true,
      look: 'paint',
      sources: [{ tiles: s }],
      cover: [],
    }).size,
  );
});
