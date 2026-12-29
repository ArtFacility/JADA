// The bucket: areas with and without gaps, overfill, loops, textures that repeat.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawLine, ellipse, through } from './brush.ts';
import { fill, pour, region, type FillJob } from './fill.ts';
import { Painter, solid } from './paint.ts';
import { BRUSH, dice, scribble } from './testing.ts';
import { EMPTY, pixel, read, type Tiles } from './tiles.ts';

const lines = (
  w: number,
  h: number,
  l: [number, number][][],
  size: number,
  closed = false,
  wrap = false,
) => {
  const p = new Painter(EMPTY, w, h, { map: solid(1), wrap });
  for (const q of l) drawLine(p, through(q, false, closed), { ...BRUSH, size });
  return p.done();
};

const job = (
  t: Tiles,
  w: number,
  h: number,
  x: number,
  y: number,
  o: Partial<FillJob> = {},
): FillJob => ({
  w,
  h,
  x,
  y,
  gap: 0,
  over: 0,
  wrap: false,
  look: 'paint',
  sources: [{ tiles: t }],
  cover: [t],
  ...o,
});

const flat = (t: Tiles, w: number, h: number) =>
  read(t, { x: 0, y: 0, w, h });

const many = (a: Uint8Array) => a.reduce((n, v) => n + (v ? 1 : 0), 0);

const slow = (
  walls: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  wrap: boolean,
) => {
  const o = new Uint8Array(w * h);
  const q = [[x, y]];
  while (q.length) {
    let [a, b] = q.pop()! as [number, number];
    if (wrap) {
      a = (a + w) % w;
      b = (b + h) % h;
    }
    if (a < 0 || b < 0 || a >= w || b >= h || o[b * w + a] || walls[b * w + a]) {
      continue;
    }
    o[b * w + a] = 1;
    q.push([a + 1, b], [a - 1, b], [a, b + 1], [a, b - 1]);
  }
  return o;
};

test('a plain fill is the same as the simplest one, also over the edge', () => {
  const r = dice(4);
  for (let i = 0; i < 60; i++) {
    const w = 20 + Math.floor(r() * 40);
    const h = 20 + Math.floor(r() * 40);
    const m = Uint8Array.from({ length: w * h }, () => (r() < 0.35 ? 1 : 0));
    const x = Math.floor(r() * w);
    const y = Math.floor(r() * h);
    const wrap = i % 2 === 0;
    if (m[y * w + x]) {
      assert.equal(region(m, { w, h, x, y, gap: 0, wrap }), null);
      continue;
    }
    assert.deepEqual(
      region(m, { w, h, x, y, gap: 0, wrap }),
      slow(m, w, h, x, y, wrap),
    );
  }
});

test('gaps up to the chosen size are closed, wider ones are not', () => {
  for (const gap of [1, 2, 3, 6, 12, 25, 40]) {
    for (const thick of [1, 3, 6]) {
      for (const open of [gap, gap + 1]) {
        const W = 300;
        const H = 300;
        const m = new Uint8Array(W * H);
        const a = 60;
        const b = 240;
        const put = (x0: number, y0: number, x1: number, y1: number) => {
          for (let y = y0; y < y1; y++) m.fill(1, y * W + x0, y * W + x1);
        };
        put(a, a, b, a + thick);
        put(a, b - thick, b, b);
        put(a, a, a + thick, b);
        put(b - thick, a, b, b);
        for (let y = 140; y < 140 + open; y++) {
          m.fill(0, y * W + b - thick, y * W + b);
        }
        // a box with an opening on the right
        const f = region(m, { w: W, h: H, x: 150, y: 150, gap, wrap: false })!;
        const inside = (b - a - 2 * thick) ** 2;
        const n = many(f);
        const what = `gap ${gap}, opening ${open}, line ${thick}`;
        if (open <= gap) {
          assert(
            n >= inside && n <= inside + open * thick + open * gap,
            `${what}: ${n} for ${inside}`,
          );
          let far = 0;
          for (let i = 0; i < f.length; i++) {
            if (f[i]) far = Math.max(far, i % W);
          }
          assert(
            far <= b + Math.max(1, gap / 2),
            `${what}: comes out ${far - b}`,
          );
        } else {
          assert(n > inside + 10000, `${what} should run out`);
        }
      }
    }
  }
});

test('open places are exactly those where a disc one wider than the gap fits', () => {
  // against the plainest way to say it, through what a fill reaches
  const r = dice(11);
  for (let i = 0; i < 80; i++) {
    const w = 24 + Math.floor(r() * 20);
    const h = 24 + Math.floor(r() * 20);
    const gap = 1 + (i % 8);
    const wrap = i % 3 === 0;
    const m = Uint8Array.from({ length: w * h }, () => (r() < 0.012 ? 1 : 0));
    const at = (x: number, y: number) =>
      wrap
        ? m[(((y % h) + h) % h) * w + (((x % w) + w) % w)]!
        : x < 0 || y < 0 || x >= w || y >= h
          ? 1
          : m[y * w + x]!;
    const odd = gap & 1;
    const R2 = (gap + 1) ** 2 / 4;
    const half = odd ? 0.5 : 0;
    const open = new Uint8Array(w * h);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let fits = true;
        for (let dy = -gap - 1; dy <= gap && fits; dy++) {
          for (let dx = -gap - 1; dx <= gap; dx++) {
            if ((dx + half) ** 2 + (dy + half) ** 2 <= R2 && at(x + dx, y + dy)) {
              fits = false;
              break;
            }
          }
        }
        if (fits) {
          for (const [a, b] of odd
            ? [
                [0, 0],
                [-1, 0],
                [0, -1],
                [-1, -1],
              ]
            : [[0, 0]]) {
            open[((y + b! + h) % h) * w + ((x + a! + w) % w)] = 1;
          }
        }
      }
    }

    const start = open.indexOf(1);
    if (start < 0) continue;
    const inOpen = slow(
      open.map(v => 1 - v),
      w,
      h,
      start % w,
      Math.floor(start / w),
      wrap,
    );
    const f = region(m, {
      w,
      h,
      x: start % w,
      y: Math.floor(start / w),
      gap,
      wrap,
    })!;

    for (let k = 0; k < f.length; k++) {
      if (inOpen[k]) assert(f[k], `gap ${gap}, wrap ${wrap}: missing`);
      else if (open[k]) {
        assert(!f[k], `gap ${gap}, wrap ${wrap}: reached another open place`);
      }
      if (f[k]) assert(!m[k]);
    }
  }
});

test('gaps in slanted lines', () => {
  const W = 300;
  const H = 300;
  for (const gap of [1, 2, 3, 5, 8, 13, 20]) {
    for (const thick of [2, 4]) {
      for (const a of [0.2, 0.5, 0.785, 1.1]) {
        const c = Math.cos(a);
        const n = Math.sin(a);
        const at = (d: number): [number, number] => [150 + c * d, 150 + n * d];
        const end = (gap + thick) / 2 - 1;
        const t = lines(
          W,
          H,
          [
            [at(-400), at(-end)],
            [at(end), at(400)],
          ],
          thick,
        );
        const f = flat(
          fill(
            job(t, W, H, Math.round(150 - n * 60), Math.round(150 + c * 60), {
              gap,
            }),
          ),
          W,
          H,
        );
        assert(f[Math.round(150 + c * 60) * W + Math.round(150 - n * 60)]);
        assert(
          !f[Math.round(150 - c * 60) * W + Math.round(150 + n * 60)],
          `gap ${gap}, line ${thick}, angle ${a}`,
        );
      }
    }
  }
});

test('corners and narrow places are filled, and so is an area smaller than the gap', () => {
  const W = 300;
  const H = 200;
  const t = lines(W, H, [[[20, 180], [280, 180], [280, 20]]], 3, true);
  const f = flat(fill(job(t, W, H, 250, 150, { gap: 20 })), W, H);
  const g = flat(fill(job(t, W, H, 250, 150)), W, H);
  assert.deepEqual(f, g, 'a triangle with sharp corners');

  const s = lines(
    60,
    60,
    [[[20, 20], [30, 20], [30, 30], [20, 30]]],
    1,
    true,
  );
  assert.deepEqual(
    flat(fill(job(s, 60, 60, 25, 25, { gap: 30 })), 60, 60),
    flat(fill(job(s, 60, 60, 25, 25)), 60, 60),
  );
});

test('overfill goes under the line and never comes out on its far side', () => {
  const W = 260;
  const H = 260;
  for (const thick of [1, 2, 3, 4, 5, 6, 7, 8]) {
    for (const over of [1, 3, 20]) {
      const shapes: [string, Tiles][] = [
        ['circle', lines(W, H, [ellipse(130, 130, 90, 80)], thick, true)],
        [
          'corners',
          lines(
            W,
            H,
            [[[40, 40], [220, 50], [120, 120], [210, 220], [50, 210]]],
            thick,
            true,
          ),
        ],
        [
          'crossing',
          lines(
            W,
            H,
            [
              [[20, 90], [240, 90]],
              [[20, 180], [240, 180]],
              [[80, 20], [80, 240]],
              [[190, 20], [190, 240]],
            ],
            thick,
          ),
        ],
      ];
      for (const [name, t] of shapes) {
        const x = name === 'corners' ? 80 : 130;
        const y = 130;
        const plain = flat(fill(job(t, W, H, x, y)), W, H);
        const f = flat(fill(job(t, W, H, x, y, { over })), W, H);
        const line = flat(t, W, H);
        let under = 0;
        for (let i = 0; i < f.length; i++) {
          if (plain[i]) assert(f[i]);
          if (f[i] && !plain[i]) {
            assert(
              line[i],
              `${name}, line ${thick}, overfill ${over}: comes out at ${i % W}, ${Math.floor(i / W)}`,
            );
            under++;
          }
        }
        assert(under > 100);
        if (over >= 20) {
          for (let i = W + 1; i < f.length - W - 1; i++) {
            if (
              line[i] &&
              (plain[i - 1] || plain[i + 1] || plain[i - W] || plain[i + W])
            ) {
              assert(f[i], `${name}, line ${thick}: a light seam`);
            }
          }
        }
      }
    }
  }
});

test('inside a loop every closed area is filled, and nothing else', () => {
  const W = 300;
  const H = 200;
  const t = lines(
    W,
    H,
    [ellipse(60, 100, 30, 30), ellipse(150, 100, 30, 30), ellipse(240, 100, 30, 30)],
    2,
    true,
  );
  const at = (f: Tiles, x: number, y = 100) => pixel(f, x, y);
  for (const gap of [0, 5]) {
    const f = fill(
      job(t, W, H, 0, 0, {
        gap,
        loop: [10, 20, 200, 20, 200, 190, 10, 190],
      }),
    );
    assert.deepEqual(
      [at(f, 60), at(f, 150), at(f, 240), at(f, 105), at(f, 15, 25)],
      [1, 1, 0, 0, 0],
      `gap ${gap}`,
    );
  }
});

test('looking at colours instead of an anchor', () => {
  const t = scribble(EMPTY, 200, 200, 3, dice(2), 3, 20);
  const at = read(t, { x: 0, y: 0, w: 200, h: 200 });
  const i = at.indexOf(3);
  const f = flat(
    fill(
      job(t, 200, 200, i % 200, Math.floor(i / 200), {
        look: 'same',
        cover: [],
      }),
    ),
    200,
    200,
  );
  assert(f.every((v, k) => !v || at[k] === 3) && f[i]);

  const red = new Uint8Array(1024);
  red.set([255, 0, 0, 255], 12);
  red.set([255, 0, 0, 255], 16);
  const two = pour(
    EMPTY,
    fill(job(t, 200, 200, 199, 199, { cover: [] })),
    200,
    200,
    { map: solid(4) },
  );
  const g = flat(
    fill(
      job(t, 200, 200, 199, 199, {
        look: 'same',
        cover: [],
        sources: [
          { tiles: two, table: red },
          { tiles: t, table: red },
        ],
      }),
    ),
    200,
    200,
  );
  assert(
    many(g) > many(flat(two, 200, 200)),
    'two slots with one colour are one area when all layers count',
  );
});

test('a texture that repeats: the fill goes over the edge', () => {
  const W = 100;
  const H = 80;
  const t = lines(W, H, [[[50, -10], [50, 90]]], 3, false, true);
  const f = flat(fill(job(t, W, H, 10, 10, { wrap: true })), W, H);
  const g = flat(fill(job(t, W, H, 10, 10)), W, H);
  assert(f[10 * W + 90] && !g[10 * W + 90]);

  const closed = lines(
    W,
    H,
    [
      [[50, -10], [50, 90]],
      [[0, -10], [0, 90]],
    ],
    3,
    false,
    true,
  );
  const k = flat(fill(job(closed, W, H, 25, 10, { wrap: true, gap: 8 })), W, H);
  assert(k[10 * W + 25] && !k[10 * W + 75] && k[W + 25]);
});

test('the time for a whole 4096 x 4096 layer with gap closing', () => {
  const W = 4096;
  const t = scribble(EMPTY, W, W, 1, dice(3), 12, 30);
  const px = flat(t, W, W);
  const at = px.indexOf(0);
  for (const gap of [12, 39, 40]) {
    const t0 = performance.now();
    const f = fill(job(t, W, W, at % W, Math.floor(at / W), { gap, over: 3 }));
    const ms = performance.now() - t0;
    console.log(`fill of 4096 x 4096, gap ${gap}: ${ms.toFixed(0)} ms, ${f.size} tiles`);
    assert(ms < 4000);
  }
});
