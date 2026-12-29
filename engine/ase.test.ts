// The files of another program are not kept here. They were tried by hand: see the Log of stage 9 in docs/PLAN.md.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readAse, writeAse } from './ase.ts';
import { addFrame, addClip, setHold } from './anim.ts';
import { newDoc, setTiles, tilesAt, type Doc } from './doc.ts';
import { indexPicture, palettePicture, tileFiles, tileSet } from './godot.ts';
import { Painter, solid } from './paint.ts';
import { STARTER } from './palette.ts';
import { compose } from './render.ts';
import { sample } from './testing.ts';
import { asTiles, mapOf, setOf } from './tilemap.ts';

const none = () => undefined;

const put = (
  d: Doc,
  f: string,
  x: number,
  y: number,
  w: number,
  h: number,
  c: number,
) => {
  const l = d.layers[0]!.id;
  const p = new Painter(tilesAt(d, l, f), d.w, d.h, { map: solid(c) });
  for (let i = 0; i < h; i++) p.span(y + i, x, x + w);
  return setTiles(d, l, f, p.done());
};

const looks = (d: Doc, pals: Parameters<typeof compose>[2] = none) =>
  d.frames.map(f => Buffer.from(compose(d, f.id, pals).px).toString('base64'));

function small() {
  let d = newDoc(64, 48, STARTER(), 'pixel');
  const l = d.layers[0]!.id;
  const a = d.frames[0]!.id;
  d = put(d, a, 0, 0, 3, 5, 2);
  d = put(d, a, 45, 0, 3, 5, 2);
  d = put(d, a, 16, 32, 16, 16, 7);
  let b;
  let c;
  [d, b] = addFrame(d, a, l, true);
  d = put(d, b, 5, 5, 2, 2, 4);
  [d, c] = addFrame(d, b, '', false);
  d = setHold(d, [c], () => 3);
  d = addClip(d, 'walk', [a, b])![0];
  return { d, l, a };
}

test('there and back: pictures, holds, clips, links and slot numbers', async () => {
  const { d, l } = small();
  const { doc, notes } = await readAse(await writeAse(d, none));
  assert.deepEqual(notes, []);
  assert.deepEqual(looks(doc), looks(d));
  assert.deepEqual(
    doc.frames.map(f => (f.hold * 1000) / doc.fps).map(Math.round),
    d.frames.map(f => Math.round((f.hold * 1000) / 12)),
  );
  assert.deepEqual(
    [
      doc.clips[0]!.name,
      doc.clips[0]!.loop,
      doc.frames.findIndex(f => f.id === doc.clips[0]!.to),
    ],
    ['walk', 'loop', 1],
  );

  const x = doc.layers[0]!;
  assert.equal(x.cels[doc.frames[1]!.id], x.cels[doc.frames[2]!.id], 'linked');
  assert.deepEqual(
    [...indexPicture(doc, doc.frames[0]!.id)!],
    [...indexPicture(d, d.frames[0]!.id)!],
  );
  assert.equal(
    Object.values(doc.own)[0]!.slots[1]!.name,
    Object.values(d.own)[0]!.slots[1]!.name,
  );
  assert.ok(l);

  const s = sample(7);
  const pals = (id: string) => s.palettes[id];
  const full = await readAse(await writeAse(s.doc, pals));
  assert.deepEqual(looks(full.doc), looks(s.doc, pals), 'two palettes: full colour');
});

test('a tilemap stays one', async () => {
  const { d, l, a } = small();
  const t = asTiles(d, l, 16, 16, 'ground');
  const { doc, notes } = await readAse(await writeAse(t, none));
  const m = mapOf(t, l, a)!;
  const n = mapOf(doc, doc.layers[0]!.id, doc.frames[0]!.id)!;
  assert.deepEqual(notes, []);
  assert.deepEqual(looks(doc), looks(d));
  assert.deepEqual(n, m);
  assert.ok(
    m.at.some(v => v > 65535),
    'with a mirrored one',
  );

  const s = setOf(t, l)!;
  const { p, info } = tileFiles(t, s, 'x.png', none);
  assert.deepEqual([p.w, p.h], [256, 16]);
  assert.equal(p.px[(16 + 0) * 4 + 3], 255);
  assert.equal(p.px[3], 0);
  assert.equal((info as { maps: unknown[] }).maps.length, 3);
  assert.match(tileSet('x.png', s), /\n1:0\/0 = 0\n2:0\/0 = 0\n/);
  assert.equal(palettePicture(t, t.layers[0]!, none).p.px.length, 1024);
});

test('what is damaged is refused, and never hangs', async () => {
  const b = await writeAse(small().d, none);
  await assert.rejects(readAse(new Uint8Array(200)), /no Aseprite file/);
  await assert.rejects(readAse(b.slice(0, 90)));
  for (let i = 130; i < b.length; i += 7) {
    const c = b.slice();
    c[i] = c[i]! ^ 0x55;
    await readAse(c).then(
      ({ doc }) => assert.ok(doc.frames.length),
      e => assert.ok(e instanceof Error),
    );
  }
});
