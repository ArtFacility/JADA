// The stored drawings of every stage still open and still look the same. server/render_test.go checks the same files.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { decodeDoc, sumOf, unpack } from './file.ts';
import { png } from './png.ts';
import { compose, sized } from './render.ts';

/** The pixels of a PNG this app wrote: one IDAT, no filters. */
const raw = (b: Uint8Array) => {
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  let at = 8;
  let w = 0;
  let h = 0;
  let d = new Uint8Array();
  while (at < b.length) {
    const n = v.getUint32(at);
    const t = String.fromCharCode(...b.subarray(at + 4, at + 8));
    if (t === 'IHDR') {
      w = v.getUint32(at + 8);
      h = v.getUint32(at + 12);
    }
    if (t === 'IDAT') d = inflateSync(b.subarray(at + 8, at + 8 + n));
    at += 12 + n;
  }
  return { w, h, d };
};

const dir = join(import.meta.dirname, 'fixtures/render');

for (const name of readdirSync(dir)) {
  test(`the drawing "${name}" opens and looks the same`, async () => {
    const json = (f: string) =>
      JSON.parse(readFileSync(join(dir, name, f), 'utf8'));
    const tiles = new Map<string, Uint8Array>();
    for (const s of readdirSync(join(dir, name, 'tiles'))) {
      const t = await unpack(readFileSync(join(dir, name, 'tiles', s)));
      assert.equal(await sumOf(t), s);
      tiles.set(s, t);
    }

    const doc = decodeDoc(json('doc.json'), s => tiles.get(s)!);
    const { palettes, cases } = json('cases.json');
    assert(cases.length);
    for (const c of cases) {
      const p = sized(
        compose(doc, c.frame, id => palettes[id], { variant: c.variant }),
        c.scale,
        c.smooth,
      );
      const a = raw(await png(p.px, p.w, p.h));
      const b = raw(readFileSync(join(dir, name, c.file)));
      assert.deepEqual([a.w, a.h], [b.w, b.h]);
      assert(Buffer.compare(a.d, b.d) === 0, `${c.file} differs`);
    }
  });
}
