import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convert, oklab } from './match.ts';
import { paletteOf, tableOf } from './palette.ts';
import { around as wrapBox, lassoIn } from './select.ts';
import { corners, snapped } from './transform.ts';
import { pixel } from './tiles.ts';
import { around, fit, MAX_ZOOM, MIN_ZOOM, moved, START, toDoc, toScreen, zoomStep } from './view.ts';

test('view: fit, moved, around with turn/flip/clamp, and zoomStep', () => {
  const f = fit(START, 800, 600, 100, 100);
  assert.deepEqual([f.x, f.y, f.zoom], [50, 50, 5]);

  const small = fit({ ...START, turn: Math.PI / 4 }, 400, 300, 2000, 2000);
  assert.ok(small.zoom < 1 && small.zoom > MIN_ZOOM);

  const m = moved({ x: 100, y: 100, zoom: 2, turn: 0, flip: false }, 20, -10);
  assert.deepEqual([m.x, m.y], [90, 105]);

  const v = around({ x: 50, y: 50, zoom: 2, turn: 0.3, flip: true }, 800, 600, 220, 180, {
    zoom: 4,
    turn: 1.1,
    flip: false,
  });
  const before = toDoc({ x: 50, y: 50, zoom: 2, turn: 0.3, flip: true }, 800, 600, 220, 180);
  const after = toScreen(v, 800, 600, before[0], before[1]);
  assert.ok(Math.hypot(after[0] - 220, after[1] - 180) < 1e-6);

  assert.equal(around(START, 100, 100, 50, 50, { zoom: 999 }).zoom, MAX_ZOOM);
  assert.equal(around(START, 100, 100, 50, 50, { zoom: 0 }).zoom, MIN_ZOOM);

  assert.equal(zoomStep(1, 1), 1.5);
  assert.equal(zoomStep(1, -1), 2 / 3);
  assert.equal(zoomStep(MAX_ZOOM, 1), MAX_ZOOM);
  assert.equal(zoomStep(MIN_ZOOM, -1), MIN_ZOOM);
});

test('match: oklab lightness and non-trivial convert', () => {
  const black = oklab(0, 0, 0);
  const grey = oklab(128, 128, 128);
  const white = oklab(255, 255, 255);
  assert.ok(black[0] < grey[0] && grey[0] < white[0]);
  assert.ok(Math.abs(grey[1]) < 1e-4 && Math.abs(grey[2]) < 1e-4);

  const src = tableOf(paletteOf(['#ff1010', '#1010ff', '#f0f0f0']));
  const dst = tableOf(paletteOf(['#0000ee', '#ee0000']));
  const map = convert(src, dst, [1, 2]);
  assert.equal(map[1], 2);
  assert.equal(map[2], 1);
});

test('transform: snapped aligns right-angle turns and preserves free rotation', () => {
  const piece = { box: { x: 10, y: 20, w: 30, h: 10 }, px: new Uint8Array(300).fill(1) };
  const right = snapped(piece, { x: 100.3, y: 100.3, sx: 1, sy: 1, turn: Math.PI / 2 + 1e-8 });
  assert.equal(right.turn, Math.PI / 2);
  assert.equal(right.x, 100);
  assert.equal(right.y, 100);

  const free = { x: 100.3, y: 100.3, sx: 1.5, sy: 1.5, turn: 0.4 };
  assert.deepEqual(snapped(piece, free), free);
  assert.equal(corners(piece, free).length, 4);
});

test('select: wrap-around box and lassoIn wrap over edges', () => {
  const b = wrapBox({ x: -5, y: -3, w: 10, h: 6 }, 100, 80);
  assert.equal(pixel(b, 0, 0), 1);
  assert.equal(pixel(b, 99, 79), 1);
  assert.equal(pixel(b, 50, 40), 0);

  const l = lassoIn([-4, -4, 4, -4, 4, 4, -4, 4], 100, 80, true);
  assert.equal(pixel(l, 2, 2), 1);
  assert.equal(pixel(l, 98, 78), 1);
});
