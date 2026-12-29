import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addClip,
  addFrame,
  changeClip,
  clipOf,
  copyFrames,
  dropFrames,
  linkFrames,
  linked,
  moveFrames,
  nameFrame,
  order,
  runOf,
  sameMove,
  setHold,
  stepAt,
  unlinkFrames,
} from './anim.ts';
import { addLayer, newDoc, setTiles, tilesAt, type Doc } from './doc.ts';
import { gif } from './gif.ts';
import { STARTER } from './palette.ts';
import { apng } from './png.ts';
import { lift } from './select.ts';
import { pictureNames, sheet, slug } from './sheet.ts';
import { bounds, pixel, tilesOf } from './tiles.ts';
import { placeOf } from './transform.ts';
import { zip } from './zip.ts';

const dot = (
  d: Doc,
  l: string,
  f: string,
  x: number,
  y: number,
  s: number,
  n = 2,
) =>
  setTiles(
    d,
    l,
    f,
    tilesOf(new Uint8Array(n * n).fill(s), { x, y, w: n, h: n }, d.w, d.h),
  );

function five(): { d: Doc; ids: string[]; low: string; top: string } {
  let d = newDoc(40, 30, STARTER());
  const low = d.layers[0]!.id;
  let top: string;
  [d, top] = addLayer(d, low);
  d = dot(dot(d, low, d.frames[0]!.id, 1, 1, 9), top, d.frames[0]!.id, 0, 0, 1);
  for (let i = 1; i < 5; i++) {
    let id;
    [d, id] = addFrame(d, d.frames.at(-1)!.id, top, false);
    d = dot(d, top, id, i * 3, i, i + 1);
  }
  return { d, ids: d.frames.map(f => f.id), low, top };
}

const at = (d: Doc, l: string, i: number) =>
  pixel(tilesAt(d, l, d.frames[i]!.id), i * 3, i);

test('a new frame gives the chosen layer a new drawing, and the others hold theirs', () => {
  const { d, ids, low, top } = five();
  const l = d.layers[0]!;
  assert.equal(new Set(Object.values(l.cels)).size, 1);
  assert.ok(linked(l, ids[0], ids[4]));
  assert.equal(new Set(Object.values(d.layers[1]!.cels)).size, 5);

  const [e, id] = addFrame(d, ids[1]!, top, true);
  assert.deepEqual(
    e.frames.map(f => f.id),
    [ids[0], ids[1], id, ...ids.slice(2)],
  );
  assert.equal(pixel(tilesAt(e, top, id), 3, 1), 2);
  const f = dot(e, top, id, 3, 1, 7);
  assert.equal(pixel(tilesAt(f, top, ids[1]!), 3, 1), 2, 'a copy is its own drawing');
  assert.equal(
    pixel(tilesAt(dot(e, low, id, 1, 1, 8), low, ids[0]!), 1, 1),
    8,
    'a held one is the same drawing',
  );
});

test('clips follow their frames', () => {
  let { d, ids } = five();
  const a = addClip(d, 'walk', [ids[1]!, ids[3]!])!;
  d = a[0];
  assert.equal(addClip(d, 'x', [ids[3]!, ids[4]!]), null);
  const run = (d: Doc) =>
    d.clips
      .map(c =>
        [
          c.name,
          d.frames.findIndex(f => f.id === c.from),
          d.frames.findIndex(f => f.id === c.to),
        ].join(),
      )
      .join(' ');

  assert.equal(run(d), 'walk,1,3');
  assert.equal(run(dropFrames(d, [ids[1]!])), 'walk,1,2');
  assert.equal(run(dropFrames(d, ids.slice(1, 4))), '');
  assert.equal(dropFrames(d, ids).frames.length, 1);

  assert.equal(run(moveFrames(d, [ids[4]!], 0)), 'walk,2,4');
  assert.equal(run(moveFrames(d, [ids[1]!], 4)), 'walk,1,3');
  assert.equal(run(moveFrames(d, [ids[3]!], 1)), 'walk,1,3');
  assert.equal(run(moveFrames(d, [ids[0]!], 2)), 'walk,0,3');
  assert.equal(run(addFrame(d, ids[3]!, '', false)[0]), 'walk,1,4');
  assert.equal(run(copyFrames(d, [ids[2]!, ids[3]!])[0]), 'walk,1,5');

  assert.equal(clipOf(d, ids[2]!)!.name, 'walk');
  assert.deepEqual(
    runOf(d, ids[0]!).map(f => f.id),
    [ids[0], ids[4]],
  );
  assert.equal(runOf(d, ids[2]!).length, 3);
});

test('moving, copying, linking and unlinking frames keeps every pixel in its place', () => {
  const { d, ids, low, top } = five();
  const m = moveFrames(d, [ids[0]!, ids[1]!], 5);
  assert.deepEqual(
    m.frames.map(f => f.id),
    [...ids.slice(2), ids[0], ids[1]],
  );
  assert.equal(moveFrames(d, [ids[1]!], 2), d);

  const [c, made] = copyFrames(d, [ids[0]!, ids[1]!]);
  assert.equal(made.length, 2);
  assert.ok(linked(c.layers[0]!, made[0], made[1]));
  assert.ok(!linked(c.layers[0]!, ids[0], made[0]), 'a copy is no link');
  assert.equal(pixel(tilesAt(c, top, made[1]!), 3, 1), 2);

  const l = linkFrames(d, top, [ids[1]!, ids[2]!, ids[3]!]);
  assert.equal(at(l, top, 1), 2);
  assert.equal(pixel(tilesAt(l, top, ids[3]!), 3, 1), 2);
  assert.equal(l.cels.size, 4);
  const u = unlinkFrames(l, top, [ids[2]!, ids[3]!]);
  assert.ok(!linked(u.layers[1]!, ids[1], ids[2]));
  assert.equal(pixel(tilesAt(u, top, ids[2]!), 3, 1), 2);
  assert.ok(linked(u.layers[0]!, ids[0], ids[1]), 'other layers stay as they are');
  assert.ok(low);
});

test('what plays when: holds, loops, back and forth, and once', () => {
  let { d, ids } = five();
  d = setHold(d, [ids[1]!], () => 3);
  const l = order(d, d.frames, 10, 'loop');
  assert.deepEqual(
    l.map(s => s.ms),
    [100, 300, 100, 100, 100],
  );
  const seen = (loop: 'loop' | 'once' | 'pingpong', t: number) => {
    const o = order(d, d.frames, 10, loop);
    const i = stepAt(o, t, loop);
    return i === null ? null : ids.indexOf(o[i]!.frame);
  };

  assert.deepEqual(
    [0, 99, 100, 399, 400, 699, 700, 800].map(t => seen('loop', t)),
    [0, 0, 1, 1, 2, 4, 0, 1],
  );
  assert.equal(seen('once', 700), null);
  assert.deepEqual(
    [650, 750, 850, 950, 1200].map(t => seen('pingpong', t)),
    [4, 3, 2, 1, 0],
  );
});

test('the same move in several frames', () => {
  const { d, ids, top } = five();
  const piece = lift(tilesAt(d, top, ids[0]!), null)!;
  const to = { ...placeOf(piece), x: 1 + 10, y: 1 + 5 };
  const m = sameMove(d, top, [ids[1]!, ids[2]!], null, piece, to);
  assert.deepEqual(bounds(tilesAt(m, top, ids[1]!)), { x: 13, y: 6, w: 2, h: 2 });
  assert.deepEqual(bounds(tilesAt(m, top, ids[2]!)), { x: 16, y: 7, w: 2, h: 2 });
  assert.equal(tilesAt(m, top, ids[3]!), tilesAt(d, top, ids[3]!));

  const big = sameMove(d, top, [ids[1]!], null, piece, {
    ...placeOf(piece),
    sx: 2,
    sy: 2,
  });
  assert.deepEqual(
    bounds(tilesAt(big, top, ids[1]!)),
    { x: 5, y: 1, w: 4, h: 4 },
    'everything grows around the middle of the first piece',
  );
});

test('names of the pictures are those of the server', () => {
  let { d, ids } = five();
  assert.equal(pictureNames(d, 'Big Hat')[1]!.name, 'big_hat_02');
  d = nameFrame(nameFrame(d, ids[0]!, 'Front'), ids[3]!, 'front');
  assert.deepEqual(
    pictureNames(d, 'Hat').map(x => x.name),
    ['hat_front', 'hat_front_2'],
  );
  assert.equal(nameFrame(d, ids[0]!, '').frames[0]!.name, undefined);
});

const pic = (
  w: number,
  h: number,
  f: (x: number, y: number) => number[],
) => ({
  w,
  h,
  px: Uint8Array.from({ length: w * h }).length
    ? Uint8Array.from(
        Array.from({ length: w * h }, (_, i) => f(i % w, Math.floor(i / w))).flat(),
      )
    : new Uint8Array(),
});

test('sheets: rows, packed, and what the JSON says is where the pixels are', () => {
  let { d, ids } = five();
  d = addClip(d, 'run', ids.slice(0, 2))![0];
  d = changeClip(d, d.clips[0]!.id, { fps: 20, loop: 'pingpong' });
  const pics = ids.map((_, i) =>
    pic(8, 6, (x, y) =>
      x >= i && x < i + 3 && y >= 1 && y < 3
        ? [i === 4 ? 10 : 40 * i + 10, 0, 0, 255]
        : [0, 0, 0, 0],
    ),
  );

  for (const pack of [false, true]) {
    const { p, info } = sheet(d, pics, { name: 'a', pack, border: 2 });
    assert.equal(info.frames.length, 5);
    info.frames.forEach((c, i) => {
      for (let y = 0; y < c.h; y++) {
        for (let x = 0; x < c.w * 4; x++) {
          assert.equal(
            p.px[((c.y + y) * p.w + c.x) * 4 + x],
            pics[i]!.px[((c.y * 0 + (c.oy ?? 0) + y) * 8 + (c.ox ?? 0)) * 4 + x],
          );
        }
      }
    });
    if (pack) {
      assert.deepEqual(
        [info.frames[0]!.x, info.frames[0]!.y],
        [info.frames[4]!.x, info.frames[4]!.y],
        'equal pictures are stored once',
      );
      assert.ok(p.w * p.h < 200);
    } else {
      assert.deepEqual([p.w, p.h], [28, 14]);
    }
    assert.deepEqual(
      [info.frames[0]!.ms, info.frames[4]!.ms, info.clips[0]!.loop],
      [50, 83, 'pingpong'],
    );
  }
});

/** Reads a GIF as written here: one table, pictures of full size. */
function readGif(b: Uint8Array): {
  w: number;
  h: number;
  loop: boolean;
  shots: { cs: number; px: number[] }[];
} {
  const w = b[6]! | (b[7]! << 8);
  const h = b[8]! | (b[9]! << 8);
  const shots: { cs: number; px: number[] }[] = [];
  let i = 13 + 768;
  let cs = 0;
  let loop = false;

  for (;;) {
    if (b[i] === 0x3B) return { w, h, loop, shots };
    if (b[i] === 0x21) {
      if (b[i + 1] === 0xF9) cs = b[i + 4]! | (b[i + 5]! << 8);
      else loop = true;
      i += 2;
      while (b[i]) i += b[i]! + 1;
      i++;
      continue;
    }
    assert.equal(b[i], 0x2C);
    assert.equal(b[i + 10], 8);
    i += 11;
    const data: number[] = [];
    while (b[i]) {
      data.push(...b.subarray(i + 1, i + 1 + b[i]!));
      i += b[i]! + 1;
    }
    i++;

    let bits = 0;
    let held = 0;
    let width = 9;
    let at = 0;
    let prev: number[] | null = null;
    const px: number[] = [];
    let dict: number[][] = [];
    const reset = () => {
      dict = Array.from({ length: 258 }, (_, n) => (n < 256 ? [n] : []));
      width = 9;
      prev = null;
    };
    reset();
    for (;;) {
      while (bits < width) {
        held |= data[at++]! << bits;
        bits += 8;
      }
      const c = held & ((1 << width) - 1);
      held >>>= width;
      bits -= width;
      if (c === 256) {
        reset();
        continue;
      }
      if (c === 257) break;
      const e: number[] = dict[c] ?? [...prev!, prev![0]!];
      px.push(...e);
      if (prev && dict.length < 4096) {
        dict.push([...prev, e[0]!]);
        if (dict.length === 1 << width && width < 12) width++;
      }
      prev = e;
    }
    shots.push({ cs, px });
  }
}

test('a GIF can be read back: pixels, times, loop, and long tables that start over', () => {
  let s = 7;
  const r = (n: number) => (s = (s * 16807) % 2147483647) % n;
  const noise = pic(200, 150, () =>
    r(6) ? [r(8) * 30, r(8) * 30, 60, 255] : [0, 0, 0, 0],
  );
  const flat = pic(200, 150, () => [5, 6, 7, 255]);
  const g = gif(
    [
      { p: noise, ms: 1000 / 12 },
      { p: flat, ms: 1000 / 12 },
      { p: flat, ms: 1000 / 12 },
    ],
    true,
  );
  const o = readGif(g);

  assert.deepEqual(
    [o.w, o.h, o.loop, o.shots.map(x => x.cs)],
    [200, 150, true, [8, 9, 8]],
  );
  const table = g.subarray(13, 13 + 768);
  for (const [n, p] of [noise, flat, flat].entries()) {
    assert.equal(o.shots[n]!.px.length, 30000);
    o.shots[n]!.px.forEach((c, i) => {
      if (!c) return assert.equal(p.px[i * 4 + 3], 0);
      assert.deepEqual(
        [...table.subarray(c * 3, c * 3 + 3)],
        [...p.px.subarray(i * 4, i * 4 + 3)],
      );
    });
  }

  assert.equal(readGif(gif([{ p: flat, ms: 100 }], false)).loop, false);
  const many = pic(60, 60, (x, y) => [x * 4, y * 4, 0, 255]);
  assert.equal(readGif(gif([{ p: many, ms: 100 }], false)).shots[0]!.px.length, 3600);
});

test('an animated PNG numbers its parts, and a ZIP lists its files', async () => {
  const b = await apng(
    [
      { px: new Uint8Array(16), ms: 83 },
      { px: new Uint8Array(16).fill(255), ms: 100 },
    ],
    2,
    2,
    0,
  );
  const v = new DataView(b.buffer);
  const kinds: string[] = [];
  const seq: number[] = [];
  for (let i = 8; i < b.length; ) {
    const n = v.getUint32(i);
    const k = String.fromCharCode(...b.subarray(i + 4, i + 8));
    kinds.push(k);
    if (k === 'fcTL' || k === 'fdAT') seq.push(v.getUint32(i + 8));
    i += 12 + n;
  }
  assert.deepEqual(kinds, ['IHDR', 'acTL', 'fcTL', 'IDAT', 'fcTL', 'fdAT', 'IEND']);
  assert.deepEqual(seq, [0, 1, 2]);

  const z = zip([
    { name: 'a.txt', data: new TextEncoder().encode('hello') },
    { name: 'ä.txt', data: new Uint8Array() },
  ]);
  const e = new DataView(z.buffer, z.length - 22);
  assert.equal(e.getUint32(0, true), 0x06054b50);
  assert.equal(e.getUint16(10, true), 2);
  assert.equal(e.getUint32(12, true) + e.getUint32(16, true) + 22, z.length);
});

test('files are called the same here and on the server', () => {
  for (const [name, want] of JSON.parse(
    readFileSync(new URL('fixtures/names.json', import.meta.url), 'utf8'),
  ) as [string, string][]) {
    assert.equal(slug(name), want, name);
  }
});
