import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coloursOf, readPaletteFile, toGpl, toHex, toJasc } from './palfile.ts';
import { tableOf } from './palette.ts';
import { HEIGHTS, STARTERS } from './starters.ts';

const read = (s: string) => readPaletteFile(new TextEncoder().encode(s));

const L = [
  { c: '#0a141e', name: 'skin shadow' },
  { c: '#ffffff' },
  { c: '#00ff7f' },
];

test('palette files go out and come back', () => {
  assert.deepEqual(read(toGpl('A', L)), L);
  assert.deepEqual(
    read(toJasc(L)),
    L.map(x => ({ c: x.c })),
  );
  assert.deepEqual(
    read(toHex(L)),
    L.map(x => ({ c: x.c })),
  );
});

test('files of other programs', () => {
  assert.deepEqual(
    read(
      'GIMP Palette\r\nName: X\r\nColumns: 16\r\n# note\r\n  0   0   0\tIndex 0\r\n255 128  0 Orange\r\n',
    ),
    [{ c: '#000000' }, { c: '#ff8000', name: 'Orange' }],
  );
  assert.deepEqual(
    read('; paint.net Palette File\n; 000000\nFFFF0000\nFF00FF00\n').map(
      x => x.c,
    ),
    ['#ff0000', '#00ff00'],
  );
  assert.deepEqual(
    read('#fff, #A0b1C2 0x010203').map(x => x.c),
    ['#ffffff', '#a0b1c2', '#010203'],
  );

  const r = new Uint8Array(32);
  r.set([...'RIFF'].map(c => c.charCodeAt(0)));
  r.set([...'PAL data'].map(c => c.charCodeAt(0)), 8);
  r[22] = 2;
  r.set([1, 2, 3, 0, 255, 0, 9, 0], 24);
  assert.deepEqual(
    readPaletteFile(r).map(x => x.c),
    ['#010203', '#ff0009'],
  );
  assert.deepEqual(read('no palette at all'), []);
});

test('the colours of a picture, exact or reduced', () => {
  const px = new Uint8Array(400);
  for (let i = 0; i < 100; i++) {
    px.set([(i % 4) * 60, 0, 0, i === 99 ? 0 : 255], i * 4);
  }
  assert.deepEqual(
    coloursOf(px, 16),
    ['#000000', '#3c0000', '#780000', '#b40000'],
  );

  const many = new Uint8Array(65536 * 4);
  for (let i = 0; i < 65536; i++) {
    many.set([i & 255, i >> 8, 128, 255], i * 4);
  }
  const l = coloursOf(many, 24);
  assert(l.length <= 24 && l.length > 20);
});

test('the palettes to start with are sound', () => {
  for (const s of STARTERS) {
    const p = s.make();
    const n = p.slots.map(x => x.n);
    assert.equal(new Set(n).size, n.length, s.name);
    assert.equal(p.next, n.length + 1);
    assert(
      p.slots.every(x => /^#[0-9a-f]{6}$/.test(x.c)),
      s.name,
    );
    for (const r of p.ramps) assert(r.slots.every(x => n.includes(x)));
  }
  const t = tableOf(HEIGHTS());
  assert.deepEqual([t[4], t[223 * 4]], [0, 255]);
});
