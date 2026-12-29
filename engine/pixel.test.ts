import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawLine, Stroke, through, type BrushSet } from './brush.ts';
import { changeLayer, copyLayer, newDoc, resize, setTiles, tilesAt, type Doc } from './doc.ts';
import { addFrame } from './anim.ts';
import { line, Painter, solid } from './paint.ts';
import { dither, even, outlined, Path, replaced, ring, within } from './pixel.ts';
import { STARTER } from './palette.ts';
import {
  addTile,
  asTiles,
  dropTiles,
  FLIP_X,
  FLIP_Y,
  inLine,
  mapOf,
  noTiles,
  NUMBER,
  placed,
  setOf,
  SWAP,
  tilePixels,
  turn,
  turned,
  uses,
} from './tilemap.ts';
import { EMPTY, pixel, read, tilesOf } from './tiles.ts';

const ONE: BrushSet = {
  size: 1,
  square: false,
  smooth: 0,
  taperIn: 0,
  taperOut: 0,
  crisp: true,
};
const W = 80;
const H = 60;

const show = (t: ReturnType<Painter['done']>, w = W, h = H) =>
  read(t, { x: 0, y: 0, w, h });

/** Pixels that fill a corner between two others that touch without them, in a line that never crosses itself. */
function corners(px: Uint8Array, w: number, h: number) {
  let n = 0;
  const at = (x: number, y: number) =>
    x < 0 || y < 0 || x >= w || y >= h ? 0 : px[y * w + x]!;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (at(x, y)) {
        for (const [u, v] of [
          [1, 1],
          [1, -1],
          [-1, 1],
          [-1, -1],
        ] as const) {
          if (at(x + u, y) && at(x, y + v) && !at(x - u, y) && !at(x, y - v)) {
            n++;
          }
        }
      }
    }
  }
  return n;
}

const whole = (px: Uint8Array, w: number) => {
  const all = [...px.keys()].filter(i => px[i]);
  const seen = new Set([all[0]!]);
  const todo = [all[0]!];
  for (let i; (i = todo.pop()) !== undefined; ) {
    for (const d of [1, -1, w, -w, w + 1, w - 1, -w + 1, -w - 1]) {
      if (px[i + d] && !seen.has(i + d)) {
        seen.add(i + d);
        todo.push(i + d);
      }
    }
  }
  return seen.size === all.length;
};

test('a line by hand has no doubled corners, and no gaps', () => {
  for (let run = 0; run < 40; run++) {
    const p = new Painter(EMPTY, W, H, { map: solid(3) });
    const s = new Stroke(p, { ...ONE, smooth: run % 2 ? 40 : 0 });
    const r = 12 + (run % 14);
    s.start(40 + r, 30);
    for (let i = 1; i <= 60; i++) {
      s.move(40 + r * Math.cos(i / 14 + run / 99), 30 + r * Math.sin(i / 14));
    }
    s.end();
    const px = show(p.done());
    assert.equal(corners(px, W, H), 0, 'run ' + run);
    assert.ok(whole(px, W));
  }
});

test('a corner that is taken back shows what was under it, and one that is crossed stays', () => {
  const base = tilesOf(
    new Uint8Array(100).fill(7),
    { x: 0, y: 0, w: 10, h: 10 },
    10,
    10,
  );
  const p = new Painter(base, 10, 10, { map: solid(3) });
  const s = new Stroke(p, ONE);
  s.start(1.5, 1.5);
  for (const [x, y] of [
    [2, 1],
    [2, 2],
  ]) {
    s.move(x! + 0.5, y! + 0.5);
  }
  assert.deepEqual(
    [pixel(p.done(), 1, 1), pixel(p.done(), 2, 1), pixel(p.done(), 2, 2)],
    [3, 7, 3],
  );

  const q = new Painter(EMPTY, 10, 10, { map: solid(3) });
  const z = new Stroke(q, ONE);
  z.start(5.5, 0.5);
  z.move(5.5, 5.5);
  z.move(0.5, 5.5);
  z.move(0.5, 3.5);
  z.move(4.5, 3.5);
  z.move(5.5, 3.5);
  z.move(5.5, 4.5);
  assert.equal(pixel(q.done(), 5, 3), 3);
});

test('straight lines: steps differ by one at most, and with Shift not at all', () => {
  const runs = (ax: number, ay: number, bx: number, by: number) => {
    const n = new Map<number, number>();
    line(ax, ay, bx, by, (x, y) =>
      n.set(
        Math.abs(bx - ax) >= Math.abs(by - ay) ? y : x,
        (n.get(Math.abs(bx - ax) >= Math.abs(by - ay) ? y : x) ?? 0) + 1,
      ),
    );
    return [...n.values()];
  };
  for (let x = -30; x <= 30; x += 3) {
    for (let y = -30; y <= 30; y += 7) {
      const a = runs(40, 40, 40 + x, 40 + y).slice(1, -1);
      if (a.length) {
        assert.ok(Math.max(...a) - Math.min(...a) <= 1, `${x},${y}: ${a}`);
      }
      const e = even(40, 40, 40 + x, 40 + y);
      const [ex, ey] = e.at(-1)!;
      const m = new Map<number, number>();
      for (const q of e) {
        const k = Math.abs(x) >= Math.abs(y) ? q[1] : q[0];
        m.set(k, (m.get(k) ?? 0) + 1);
      }
      assert.equal(new Set(m.values()).size, 1, `even ${x},${y} -> ${ex},${ey}`);
      assert.ok(
        Math.hypot(ex - 40 - x, ey - 40 - y) <=
          Math.max(4, Math.hypot(x, y) * 0.3),
        `${x},${y} -> ${ex - 40},${ey - 40}`,
      );
    }
  }
});

test('ellipses fill their box, are the same on all sides and have no corners', () => {
  for (let w = 3; w <= 40; w++) {
    for (let h = 3; h <= 40; h += (w % 3) + 1) {
      const px = new Uint8Array((w + 4) * (h + 4));
      const l = ring(2, 2, w + 1, h + 1);
      for (const [x, y] of l) px[y * (w + 4) + x] = 1;
      const at = (x: number, y: number) => px[(y + 2) * (w + 4) + x + 2]!;
      let ok = true;
      let sides = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (at(x, y) !== at(w - 1 - x, y) || at(x, y) !== at(x, h - 1 - y)) {
            ok = false;
          }
          if (at(x, y)) sides |= (x ? 0 : 1) | (y ? 0 : 2);
        }
      }
      assert.ok(ok && sides === 3, `${w} x ${h}`);
      assert.ok(whole(px, w + 4), `${w} x ${h} in one piece`);
      if (w > 4 && h > 4) {
        assert.equal(corners(px, w + 4, h + 4), 0, `${w} x ${h} corners`);
      }
    }
  }
  let n = 0;
  within(ring(0, 0, 9, 9), (_, a, b) => {
    n += b - a;
  });
  assert.ok(n > 72 && n < 88, String(n));
  const p = new Painter(EMPTY, W, H, { map: solid(2) });
  drawLine(
    p,
    through(
      [
        [10.5, 10.5],
        [40.5, 12.5],
        [30.5, 40.5],
      ],
      true,
      true,
    ),
    ONE,
  );
  assert.equal(corners(show(p.done()), W, H), 0, 'a closed curve');
});

test('dithering: as many pixels as asked for, spread out', () => {
  for (const [k, n] of [
    ['b2', 4],
    ['b4', 16],
    ['b8', 64],
  ] as const) {
    for (const l of [25, 50, 75]) {
      assert.equal(
        dither(k, l).on.reduce((a, b) => a + b, 0),
        (n * l) / 100,
      );
    }
  }
  assert.deepEqual([...dither('b2', 50).on], [1, 0, 0, 1]);
  assert.deepEqual([...dither('lines', 50).on], [1, 0, 1, 0]);
});

test('an outline goes around, or along the inside', () => {
  const t = tilesOf(
    new Uint8Array(9).fill(4),
    { x: 5, y: 5, w: 3, h: 3 },
    20,
    20,
  );
  const n = (x: typeof t, s: number) =>
    show(x, 20, 20).filter(v => v === s).length;
  assert.equal(n(outlined(t, 20, 20, 9), 9), 12);
  assert.equal(n(outlined(t, 20, 20, 9, { corners: true }), 9), 16);
  const i = outlined(t, 20, 20, 9, { inside: true });
  assert.equal(n(i, 9), 8);
  assert.equal(pixel(i, 6, 6), 4);

  const e = tilesOf(
    new Uint8Array(1).fill(4),
    { x: 0, y: 0, w: 1, h: 1 },
    20,
    20,
  );
  assert.equal(n(outlined(e, 20, 20, 9), 9), 2);
  assert.equal(n(outlined(e, 20, 20, 9, { wrap: true }), 9), 4);
  assert.equal(pixel(e, 1, 0), 0);
});

const put = (
  d: Doc,
  f: string,
  x: number,
  y: number,
  w: number,
  h: number,
  c: number,
  l = d.layers[0]!.id,
) => {
  const p = new Painter(tilesAt(d, l, f), d.w, d.h, { map: solid(c) });
  for (let i = 0; i < h; i++) p.span(y + i, x, x + w);
  return setTiles(d, l, f, p.done());
};

test('replacing a colour in the cel, layer, clip and file', () => {
  let d = newDoc(32, 32, STARTER(), 'pixel');
  const l = d.layers[0]!.id;
  const a = d.frames[0]!.id;
  d = put(d, a, 0, 0, 4, 4, 2);
  let b;
  let c;
  let l2;
  [d, b] = addFrame(d, a, l, true);
  [d, c] = addFrame(d, b, '', false);
  [d, l2] = copyLayer(d, l);
  d = {
    ...d,
    clips: [{ id: 'c', name: 'x', from: a, to: b, fps: 12, loop: 'loop' }],
  };
  const n = (x: Doc) =>
    d.layers
      .flatMap(q => [a, b, c].map(f => pixel(tilesAt(x, q.id, f), 1, 1)))
      .join('');
  assert.equal(n(d), '222222');
  assert.equal(n(replaced(d, l, a, 2, 5, 'cel')), '522222');
  assert.equal(n(replaced(d, l, a, 2, 5, 'layer')), '555222');
  assert.equal(n(replaced(d, l, a, 2, 5, 'clip')), '552552');
  assert.equal(n(replaced(d, l, a, 2, 5, 'file')), '555555');
  assert.equal(
    n(replaced(changeLayer(d, l2, { locked: true }), l, a, 2, 5, 'file')),
    '555222',
  );
  assert.equal(replaced(d, l, a, 9, 5, 'file'), d);
  assert.equal(n(d), '222222');
});

// ---- Tiles ----
const same = (d: Doc) => {
  for (const l of d.layers) {
    const s = setOf(d, l.id);
    if (!s) continue;
    for (const f of d.frames) {
      const m = mapOf(d, l.id, f.id);
      if (!l.cels[f.id]) continue;
      assert.ok(m, 'a map');
      m.at.forEach((v, i) => {
        const x = (i % m.w) * s.w;
        const y = Math.floor(i / m.w) * s.h;
        const px = read(tilesAt(d, l.id, f.id), { x, y, w: s.w, h: s.h });
        const t = v ? tilePixels(d, s, v) : new Uint8Array(s.w * s.h);
        assert.ok(
          px.every(
            (c, j) =>
              c === t[j] ||
              x + (j % s.w) >= d.w ||
              y + Math.floor(j / s.w) >= d.h,
          ),
          `cell ${i} shows its tile`,
        );
        if (v) assert.ok(s.tiles.includes(v & NUMBER));
      });
    }
  }
};

test('a picture becomes a tilemap, and drawing on a tile changes every use of it', () => {
  let d = newDoc(70, 48, STARTER(), 'pixel');
  const l = d.layers[0]!.id;
  const f = d.frames[0]!.id;
  d = put(d, f, 0, 0, 3, 5, 2);
  d = put(d, f, 16, 16, 3, 5, 2);
  d = put(d, f, 45, 0, 3, 5, 2);
  d = put(d, f, 0, 32, 16, 16, 7);
  d = asTiles(d, l, 16, 16, 'ground');
  same(d);

  let m = mapOf(d, l, f)!;
  const s = setOf(d, l)!;
  assert.deepEqual([m.w, m.h, s.tiles.length], [5, 3, 2]);
  assert.deepEqual([m.at[0], m.at[6], m.at[2], m.at[10]], [1, 1, 1 | FLIP_X, 2]);

  const e = inLine(d, put(d, f, 0, 8, 2, 1, 9), true);
  same(e);
  assert.equal(pixel(tilesAt(e, l, f), 17, 24), 9);
  assert.equal(
    pixel(tilesAt(e, l, f), 47, 8),
    9,
    'also where it is mirrored',
  );
  assert.equal(setOf(e, l)!.tiles.length, 2);

  const n = inLine(d, put(d, f, 0, 8, 2, 1, 9), false);
  same(n);
  assert.equal(pixel(tilesAt(n, l, f), 17, 24), 0);
  assert.equal(mapOf(n, l, f)!.at[0], 3, 'otherwise a new tile');
  const back = inLine(n, put(n, f, 0, 8, 2, 1, 0), false);
  assert.equal(mapOf(back, l, f)!.at[0], 1, 'and the old one is found again');

  const [g, id] = addFrame(d, f, l, true);
  const h = inLine(d, g, true);
  same(h);
  assert.deepEqual(mapOf(h, l, id)!.at, m.at);
  const k = inLine(h, put(h, id, 0, 0, 1, 1, 9), true);
  same(k);
  assert.equal(pixel(tilesAt(k, l, f), 0, 0), 9, 'other frames follow too');

  const p = placed(d, l, f, [
    [3, 2, 2 | FLIP_Y],
    [3, 1, turn(1, 'quarter')],
    [0, 0, 0],
  ]);
  const q = inLine(d, p, true);
  same(q);
  m = mapOf(q, l, f)!;
  assert.deepEqual(
    [m.at[13], m.at[8], m.at[0]],
    [2 | FLIP_Y, 1 | SWAP | FLIP_X, 0],
  );
  assert.equal(uses(q, s.id).get(1), 3);
  const r = inLine(q, resize(q, 90, 64, 16, 16), true);
  same(r);
  assert.equal(
    setOf(r, l)!.tiles.length,
    2,
    'a bigger canvas needs no new tiles',
  );

  const o = noTiles(q, l);
  assert.ok(
    !Object.keys(o.sets!).length &&
      !Object.keys(o.maps!).length &&
      ![...o.cels.keys()].some(c => c.startsWith('set:')),
  );
  assert.deepEqual(
    read(tilesAt(o, l, f), { x: 0, y: 0, w: 70, h: 48 }),
    read(tilesAt(q, l, f), { x: 0, y: 0, w: 70, h: 48 }),
  );
});

test('the picture and the map stay in line through many random changes', () => {
  let seed = 5;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % n;
  };
  let d = newDoc(300, 100, STARTER(), 'pixel');
  const l = d.layers[0]!.id;
  const f = d.frames[0]!.id;
  d = asTiles(put(d, f, 0, 0, 20, 20, 3), l, 24, 24, 't');

  for (let i = 0; i < 120; i++) {
    const s = setOf(d, l)!;
    const old = d;
    let n = put(
      d,
      f,
      rnd(300),
      rnd(100),
      1 + rnd(30),
      1 + rnd(9),
      rnd(6),
    );
    if (i % 5 === 0 && s.tiles.length) {
      n = placed(
        d,
        l,
        f,
        Array.from(
          { length: 6 },
          () =>
            [
              rnd(13),
              rnd(5),
              s.tiles[rnd(s.tiles.length)]! |
                [0, FLIP_X, FLIP_Y, SWAP][rnd(4)]!,
            ] as const,
        ),
      );
    }
    d = inLine(old, n, i % 3 > 0);
    same(d);
  }

  const s = setOf(d, l)!;
  const u = uses(d, s.id);
  const left = dropTiles(d, s.id, s.tiles);
  same(left);
  assert.equal(setOf(left, l)!.tiles.length, u.size);
  assert.equal(setOf(left, l)!.next, s.next, 'numbers are never used again');
  const [w, n] = addTile(
    left,
    s.id,
    s.tiles.find(t => u.has(t)),
  );
  assert.equal(n, s.next);
  assert.ok(tilePixels(w, setOf(w, l)!, n).some(v => v));
});

test('turning four times is not turning', () => {
  const s = { w: 3, h: 3 };
  const px = Uint8Array.from({ length: 9 }, (_, i) => i);
  let v = 1;
  const a = turned(s, px, turn(v, 'quarter'));
  assert.deepEqual([...a], [6, 3, 0, 7, 4, 1, 8, 5, 2], 'a quarter to the right');
  for (const by of ['x', 'y'] as const) {
    for (let k = 0; k < 4; k++) {
      v = turn(v, by);
      const u = turn(v, 'quarter');
      assert.deepEqual(
        turned(s, px, u),
        turned(s, turned(s, px, v), turn(0, 'quarter')),
      );
      v = u;
    }
  }
});

test('sharp turns leave no L of three pixels', () => {
  let s = 5;
  const r = (n: number) => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return (s >> 8) % n;
  };
  for (let i = 0; i < 400; i++) {
    const p = new Path(new Painter(EMPTY, 64, 64, { map: solid(1) }));
    const l = (p as unknown as { l: [number, number][] }).l;
    p.to(r(64), r(64));
    for (let k = 0; k < 6; k++) p.line(r(64), r(64));
    for (let k = 2; k < l.length; k++) {
      const t = l.slice(k - 2, k + 1);
      const w =
        Math.max(...t.map(q => q[0])) - Math.min(...t.map(q => q[0]));
      const h =
        Math.max(...t.map(q => q[1])) - Math.min(...t.map(q => q[1]));
      assert.ok(
        !(w === 1 && h === 1 && new Set(t.map(String)).size === 3),
        `L at ${JSON.stringify(t)}`,
      );
      assert.ok(
        Math.max(
          Math.abs(t[1]![0] - t[2]![0]),
          Math.abs(t[1]![1] - t[2]![1]),
        ) === 1,
        'no hole',
      );
    }
  }
});
