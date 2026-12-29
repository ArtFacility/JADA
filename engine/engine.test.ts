import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BRUSH, dice, sample, scribble } from './testing.ts';
import { bounds, count, EMPTY, pixel, read, sameTiles, tilesOf, type Tiles } from './tiles.ts';
import { capsule, inkMap, Painter, polygon, solid } from './paint.ts';
import { Stroke } from './brush.ts';
import { addLayer, copyLayer, dropLayer, mergeDown, newBytes, newDoc, resize, setTiles, tidy, tilesAt } from './doc.ts';
import { History } from './history.ts';
import { decodeDoc, encodeDoc } from './file.ts';
import { compose, sized } from './render.ts';
import { paletteOf, tableOf, STARTER } from './palette.ts';
import { around, fit, START, toDoc, toScreen } from './view.ts';

const W = 700;
const H = 600;
const total = (t: Tiles) => count(t).reduce((a, b) => a + b, 0);
const painter = (slot = 1, base: Tiles = EMPTY) =>
  new Painter(base, W, H, { map: solid(slot) });

/** How many separate pieces the paint is in; diagonal neighbours touch. */
function pieces(t: Tiles, w = W, h = H) {
  const px = read(t, { x: 0, y: 0, w, h });
  const seen = new Uint8Array(px.length);
  let n = 0;
  for (let i = 0; i < px.length; i++) {
    if (!px[i] || seen[i]) continue;
    n++;
    const l = [i];
    seen[i] = 1;
    for (let j; (j = l.pop()) !== undefined; ) {
      const x = j % w;
      const y = (j - x) / w;
      for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++) {
        for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
          const k = v * w + u;
          if (px[k] && !seen[k]) {
            seen[k] = 1;
            l.push(k);
          }
        }
      }
    }
  }
  return n;
}

test('tiles: what is written can be read, over the edges of tiles and cut at the canvas', () => {
  const b = { x: 200, y: 190, w: 180, h: 150 };
  const r = dice(3);
  const px = Uint8Array.from({ length: b.w * b.h }, () => Math.floor(r() * 4));
  const t = tilesOf(px, b, W, H);
  assert.deepEqual(read(t, b), px);
  assert.equal(pixel(t, 199, 190), 0);
  const c = tilesOf(px, { ...b, x: 600 }, W, H);
  assert.equal(pixel(c, 650, 200), px[10 * 180 + 50]);
  assert.equal(bounds(c)!.x + bounds(c)!.w <= W, true);
  assert.deepEqual(
    bounds(tilesOf(Uint8Array.of(1), { x: 256, y: 511, w: 1, h: 1 }, W, H)),
    { x: 256, y: 511, w: 1, h: 1 },
  );
  assert.equal(bounds(EMPTY), null);
});

test('a stroke has no gaps, whatever its speed, size and shape', () => {
  for (const size of [1, 2, 3, 5, 9, 40, 200]) {
    for (const square of [false, true]) {
      for (const crisp of [false, true]) {
        for (const smooth of [0, 60]) {
          const r = dice(size);
          const p = painter();
          const s = new Stroke(p, { ...BRUSH, size, square, crisp, smooth });
          s.start(100, 100);
          for (let i = 0; i < 12; i++) s.move(40 + r() * 600, 40 + r() * 500);
          s.end();
          assert.equal(
            pieces(p.done()),
            1,
            `size ${size} square ${square} crisp ${crisp} smooth ${smooth}`,
          );
        }
      }
    }
  }
});

test('a click is a round dot of the right size', () => {
  for (const size of [1, 2, 3, 4, 7, 20, 41]) {
    const p = painter();
    const s = new Stroke(p, { ...BRUSH, size });
    s.start(300.5, 300.5);
    s.end();
    const b = bounds(p.done())!;
    assert.deepEqual([b.w, b.h], [size, size]);
    assert(Math.abs(total(p.done()) / ((Math.PI * size * size) / 4) - 1) < 0.3 || size < 3);
  }
});

test('a straight line is as wide as the brush', () => {
  for (const size of [5, 12, 33]) {
    const p = painter();
    const s = new Stroke(p, { ...BRUSH, size });
    s.start(100.5, 100.5);
    s.move(400.5, 100.5);
    s.end();
    const t = p.done();
    let n = 0;
    for (let y = 0; y < 300; y++) n += pixel(t, 250, y);
    assert(Math.abs(n - size) <= 1);
  }
});

test('smoothing follows late, but arrives; and points between do not change the line much', () => {
  const run = (step: number) => {
    const p = painter();
    const s = new Stroke(p, { ...BRUSH, size: 6, smooth: 70 });
    s.start(100, 300);
    for (let x = 100; x <= 500; x += step) {
      s.move(x, 300 + 60 * Math.sin(x / 40));
    }
    const mid = s.line.at(-1)!.x;
    s.end();
    return { t: p.done(), mid, last: s.line.at(-1)! };
  };
  const a = run(4);
  const b = run(13);
  assert(a.mid < 495);
  assert(Math.abs(a.last.x - 500) < 1.5);
  let far = 0;
  for (const [y0, l] of [
    [0, a],
    [1, b],
  ] as const) {
    void y0;
    void l;
  }
  for (let x = 150; x < 450; x++) {
    const top = (t: Tiles) => {
      for (let y = 0; y < H; y++) if (pixel(t, x, y)) return y;
      return -1;
    };
    far = Math.max(far, Math.abs(top(a.t) - top(b.t)));
  }
  assert(far < 9, `off by ${far}`);
});

test('taper: thin at the ends, full in the middle, also when the line is shorter than both tapers', () => {
  for (const [len, tin, tout] of [
    [400, 100, 100],
    [60, 100, 100],
  ] as const) {
    const p = painter();
    const s = new Stroke(p, {
      ...BRUSH,
      size: 30,
      taperIn: tin,
      taperOut: tout,
    });
    s.start(100, 300);
    for (let i = 1; i <= 20; i++) s.move(100 + (len * i) / 20, 300);
    s.end();
    const t = p.done();
    const wide = (x: number) => {
      let n = 0;
      for (let y = 200; y < 400; y++) n += pixel(t, Math.round(x), y);
      return n;
    };
    assert(wide(102) < 12 && wide(98 + len) < 12, `${wide(102)} ${wide(98 + len)}`);
    assert(wide(100 + len / 2) >= 27);
    assert.equal(pieces(t), 1);
  }
});

test('mirrored strokes are mirrored to the pixel', () => {
  const p = new Painter(EMPTY, W, H, {
    map: solid(1),
    mirror: { x: W / 2, y: H / 2 },
  });
  const s = new Stroke(p, { ...BRUSH, size: 11 });
  const r = dice(5);
  s.start(50.3, 60.2);
  for (let i = 0; i < 9; i++) s.move(r() * 340, r() * 290);
  s.end();
  const px = read(p.done(), { x: 0, y: 0, w: W, h: H });
  let off = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (
        px[y * W + x] !== px[y * W + W - 1 - x] ||
        px[y * W + x] !== px[(H - 1 - y) * W + x]
      ) {
        off++;
      }
    }
  }
  assert.equal(off, 0);
});

test('ink: keep transparency, only over some colours, a mask, a pattern', () => {
  const base = scribble(EMPTY, W, H, 2, dice(1));
  const all = (ink: ConstructorParameters<typeof Painter>[3], b = base) => {
    const p = new Painter(b, W, H, ink);
    for (let y = 0; y < H; y++) p.span(y, 0, W);
    return p.done();
  };
  const n = count(base)[2]!;
  assert.deepEqual(
    [
      count(all({ map: inkMap(5, { keep: true }) }))[5],
      count(all({ map: inkMap(5, { keep: true }) }))[2],
    ],
    [n, 0],
  );
  const two = scribble(base, W, H, 3, dice(2));
  const c = count(all({ map: inkMap(7, { over: new Set([3]) }) }, two));
  assert.equal(c[7], count(two)[3]);
  assert.equal(c[2], count(two)[2]);
  assert.equal(count(all({ map: solid(9), mask: base }, EMPTY))[9], n);
  const d = count(
    all(
      {
        map: solid(1),
        map2: solid(2),
        pattern: { w: 2, h: 2, on: Uint8Array.of(1, 0, 0, 1) },
      },
      EMPTY,
    ),
  );
  assert.equal(d[1], d[2]);
});

test('wrap: paint over the edge comes back on the other side', () => {
  const p = new Painter(EMPTY, 100, 80, { map: solid(1), wrap: true });
  const s = new Stroke(p, { ...BRUSH, size: 20 });
  s.start(0, 0);
  s.end();
  const t = p.done();
  assert(
    pixel(t, 99, 79) &&
      pixel(t, 0, 0) &&
      pixel(t, 99, 0) &&
      pixel(t, 0, 79),
  );
  assert(Math.abs(total(t) - 316) < 12);
});

test('nothing painted gives back the very same picture, and tiles that did not change stay the same objects', () => {
  const base = scribble(EMPTY, W, H, 2, dice(1), 12);
  const p = painter(4, base);
  assert.equal(p.done(), base);
  p.span(5, 0, 10);
  p.reset();
  assert.equal(p.done(), base);
  p.span(5, 0, 10);
  const t = p.done();
  let other = 0;
  for (const [k, x] of t) if (base.get(k) !== x) other++;
  assert.equal(other, 1);

  const e = new Painter(base, W, H, { map: solid(0) });
  for (let y = 0; y < H; y++) e.span(y, 0, W);
  assert.equal(e.done().size, 0);
});

test('capsules and polygons cover the same pixels as asking each pixel', () => {
  const r = dice(9);
  for (let i = 0; i < 40; i++) {
    const a = [
      r() * 90,
      r() * 90,
      r() * 20 + 1,
      r() * 90,
      r() * 90,
      r() * 20 + 1,
    ] as const;
    const got = new Set<number>();
    capsule(...a, (y, x0, x1) => {
      for (let x = x0; x < x1; x++) got.add((y + 50) * 1000 + x + 50);
    });
    let off = 0;
    for (let y = -40; y < 140; y++) {
      for (let x = -40; x < 140; x++) {
        let inside = false;
        for (let k = 0; k <= 60 && !inside; k++) {
          const t = k / 60;
          inside =
            Math.hypot(
              x + 0.5 - a[0] - (a[3] - a[0]) * t,
              y + 0.5 - a[1] - (a[4] - a[1]) * t,
            ) <=
            a[2] + (a[5] - a[2]) * t;
        }
        if (inside !== got.has((y + 50) * 1000 + x + 50)) off++;
      }
    }
    assert(off < 12, `${off}`);
  }

  let n = 0;
  polygon([10, 10, 30, 10, 30, 25, 10, 25], (_, a, b) => {
    n += b - a;
  });
  assert.equal(n, 300);
});

test('undo and redo over many random changes come back to the same drawing, and share what did not change', () => {
  const r = dice(11);
  let d = newDoc(W, H, STARTER());
  const h = new History<typeof d>(newBytes);
  h.start(d);
  const all = [d];
  for (let i = 0; i < 80; i++) {
    const l = d.layers[Math.floor(r() * d.layers.length)]!.id;
    const k = r();
    d =
      k < 0.6
        ? setTiles(
            d,
            l,
            d.frames[0]!.id,
            scribble(
              tilesAt(d, l, d.frames[0]!.id),
              W,
              H,
              1 + Math.floor(r() * 9),
              r,
              1,
            ),
          )
        : k < 0.75
          ? addLayer(d, l)[0]
          : k < 0.85
            ? copyLayer(d, l)[0]
            : k < 0.95
              ? dropLayer(d, l)
              : resize(d, W + Math.floor(r() * 40), H, 3, 3);
    if (d !== all.at(-1)) {
      h.push(d, 'x');
      all.push(d);
    }
    if (d.w !== W) {
      d = resize(d, W, H, 0, 0);
      h.push(d, 'y');
      all.push(d);
    }
  }
  for (let i = all.length - 2; i >= 0; i--) {
    assert.equal(h.undo()!.state, all[i]);
  }
  assert.equal(h.undo(), null);
  for (let i = 1; i < all.length; i++) {
    assert.equal(h.redo()!.state, all[i]);
  }
  assert.equal(h.redo(), null);
});

test('the memory of undo stays under its limit, and the newest steps are kept', () => {
  let d = newDoc(W, H, 'x');
  const h = new History<typeof d>(newBytes, 5 * 65536);
  h.start(d);
  const f = d.frames[0]!.id;
  const l = d.layers[0]!.id;
  for (let i = 0; i < 30; i++) {
    d = setTiles(
      d,
      l,
      f,
      scribble(tilesAt(d, l, f), 200, 200, 1 + (i % 9), dice(i), 1),
    );
    h.push(d, '');
  }
  assert(h.bytes <= 5 * 65536 && h.canUndo);
});

test('dragging a slider is one step', () => {
  const h = new History<{ n: number }>(() => 1);
  h.start({ n: 0 });
  for (let i = 1; i < 9; i++) h.push({ n: i }, 'size', 'size', i * 100);
  assert.equal(h.undo()!.state.n, 0);
});

test('a stored drawing comes back the same, and equal tiles are stored once', async () => {
  const { doc, palettes } = sample(2);
  const [two] = copyLayer(doc, doc.layers[0]!.id);
  const { file, tiles } = await encodeDoc(two);
  const n = [...two.cels.values()].reduce((a, t) => a + t.size, 0);
  assert(tiles.size < n);

  const back = decodeDoc(JSON.parse(JSON.stringify(file)), s =>
    tiles.get(s)!.slice(),
  );
  for (const [k, t] of two.cels) assert(sameTiles(t, back.cels.get(k)!));
  assert.deepEqual(
    compose(back, back.frames[1]!.id, i => palettes[i]).px,
    compose(two, two.frames[1]!.id, i => palettes[i]).px,
  );
  assert.throws(
    () => decodeDoc({ ...file, version: 2 as 1 }, s => tiles.get(s)!),
    /newer/,
  );
});

test('merging a layer down changes nothing to see', () => {
  const { doc, palettes } = sample(4);
  const a = doc.layers[0]!.id;
  const [two, b] = copyLayer(doc, a);
  const f = two.frames[0]!.id;
  const three = setTiles(
    two,
    b,
    f,
    scribble(EMPTY, two.w, two.h, 3, dice(8)),
  );
  const m = mergeDown(
    three,
    b,
    () => Uint8Array.from({ length: 256 }, (_, i) => i),
  )!;
  assert.equal(m.layers.length, three.layers.length - 1);
  assert.deepEqual(
    compose(m, f, i => palettes[i]).px,
    compose(three, f, i => palettes[i]).px,
  );
  assert.equal(tidy(m), m);
});

test('colours: variant over override over palette, deleted ones follow, unknown ones show', () => {
  const p = {
    ...paletteOf(['#010101', '#020202', '#030303', '#040404']),
    gone: { 4: 3, 3: 2 },
    variants: [{ id: 'v', name: 'V', over: { 1: '#0a0a0a' } }],
  };
  p.slots.splice(2);
  const t = tableOf(p, {
    over: { 1: '#050505', 2: '#060606' },
    extra: [{ n: 224, c: '#070707' }],
  });
  const v = tableOf(p, { over: { 1: '#050505' } }, 'v');
  const at = (x: Uint8Array, n: number) => x[n * 4];
  assert.deepEqual(
    [at(t, 1), at(t, 2), at(t, 3), at(t, 4), at(t, 224), at(v, 1), at(t, 99), t[3]],
    [5, 6, 6, 6, 7, 10, 255, 0],
  );
});

test('smaller: hard edges bring no new colours, smooth ones only half clear pixels at the outline', () => {
  const { doc, palettes } = sample(3);
  const p = compose(doc, doc.frames[0]!.id, i => palettes[i]);
  const set = (x: Uint8Array) => new Set(new Uint32Array(x.buffer));
  const a = set(p.px);
  for (const c of set(sized(p, 0.5).px)) assert(a.has(c));
  const s = sized(p, 0.25, true);
  assert.deepEqual([s.w, s.h], [75, 67]);
  assert(s.px.some((v, i) => i % 4 === 3 && v > 0 && v < 255));
});

test('the view: there and back, and zooming keeps the point under the pointer', () => {
  const r = dice(6);
  for (let i = 0; i < 50; i++) {
    const v = {
      x: r() * 900,
      y: r() * 900,
      zoom: 2 ** (r() * 8 - 4),
      turn: r() * 6,
      flip: r() < 0.5,
    };
    const p = [r() * 900, r() * 700] as const;
    const d = toDoc(v, 900, 700, ...p);
    const s = toScreen(v, 900, 700, ...d);
    assert(Math.hypot(s[0] - p[0], s[1] - p[1]) < 1e-6);
    const n = around(v, 900, 700, ...p, {
      zoom: v.zoom * 1.7,
      turn: 1,
      flip: true,
    });
    const e = toDoc(n, 900, 700, ...p);
    assert(Math.hypot(e[0] - d[0], e[1] - d[1]) < 1e-6);
  }
  const f = fit(START, 1000, 800, 4096, 4096);
  assert(f.zoom * 4096 <= 800);
});

test('a tile that is lost leaves its place empty and the rest as it was', async () => {
  const { doc } = sample(5, 600, 300);
  const { file, tiles } = await encodeDoc(doc);
  const [gone] = [...tiles.keys()];
  const back = decodeDoc(file, s => (s === gone ? undefined : tiles.get(s)));
  let lost = 0;

  for (const [id, t] of Object.entries(file.cels)) {
    for (const [at, s] of Object.entries(t)) {
      const [x, y] = at.split(',').map(Number) as [number, number];
      const now = back.cels.get(id)!.get((y << 8) | x);
      if (s === gone) {
        lost++;
        assert.equal(now, undefined);
      } else {
        assert.deepEqual(now, tiles.get(s));
      }
    }
  }

  assert(lost > 0);
  assert.equal(back.cels.size, doc.cels.size);
  assert(!JSON.stringify((await encodeDoc(back)).file.cels).includes(gone!));
});

test('a stroke lands on a picture that changed while it was drawn', () => {
  const p = painter(3);
  p.span(10, 0, 300);
  const other = painter(5);
  other.span(10, 100, 120);
  other.span(400, 0, 9);
  const now = other.done();
  const t = p.onto(now);
  const row = read(t, { x: 0, y: 10, w: 301, h: 1 });
  assert.equal(row[50], 3);
  assert.equal(row[110], 3);
  assert.equal(row[299], 3);
  assert.equal(row[300], 0);
  assert.equal(pixel(t, 4, 400), 5);

  const e = new Painter(now, W, H, { map: solid(0) });
  e.span(400, 0, 9);
  assert.equal(pixel(e.onto(now), 4, 400), 0);
  assert.equal(e.onto(now).size, now.size - 1);
  assert.deepEqual([...p.onto(EMPTY)], [...p.done()]);
});
