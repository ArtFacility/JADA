// Helpers for the tests: random numbers that repeat, and drawings made with them.
import { Painter, solid } from './paint.ts';
import { drawLine, type BrushSet } from './brush.ts';
import { addLayer, newDoc, newId, setTiles, type Doc } from './doc.ts';
import { paletteOf, type Palette } from './palette.ts';
import type { Tiles } from './tiles.ts';
import { EMPTY } from './tiles.ts';

export function dice(seed: number) {
  return () => {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

export const BRUSH: BrushSet = { size: 12, square: false, smooth: 0, taperIn: 0, taperOut: 0, crisp: false };

export function scribble(base: Tiles, w: number, h: number, slot: number, r: () => number, n = 6, size = 12): Tiles {
  const p = new Painter(base, w, h, { map: solid(slot) });
  for (let i = 0; i < n; i++) {
    let x = r() * w;
    let y = r() * h;
    let at = 0;
    const l = [{ x, y, p: 1, at }];
    for (let k = 0; k < 8; k++) {
      const nx = x + (r() - 0.5) * w * 0.4;
      const ny = y + (r() - 0.5) * h * 0.4;
      at += Math.hypot(nx - x, ny - y);
      x = nx;
      y = ny;
      l.push({ x, y, p: 0.3 + r() * 0.7, at });
    }
    drawLine(p, l, { ...BRUSH, size: 1 + Math.floor(r() * size), square: r() < 0.3 });
  }
  return p.done();
}

/** Two palettes, three layers, two frames, an override, an own colour, a deleted colour and a variant. */
export function sample(seed = 1, w = 300, h = 270): { doc: Doc; palettes: Record<string, Palette> } {
  const r = dice(seed);
  const body = paletteOf(['#201820', '#c04030', '#f0d090', '#40a060', '#3050c0']);
  const sword: Palette = { ...paletteOf(['#112233', '#99aabb', '#ffffff']), gone: { 3: 2 } };
  sword.slots.pop();
  body.variants = [{ id: 'night', name: 'Night', over: { 2: '#402050', 224: '#010203' } }];

  let d = newDoc(w, h, 'body');
  const f2 = newId();
  d = {
    ...d,
    frames: [...d.frames, { id: f2, hold: 2, name: 'side' }],
    local: { body: { over: { 4: '#80ff80' }, extra: [{ n: 224, c: '#ff8000' }] } },
  };
  const a = d.layers[0]!.id;
  const [d2, b] = addLayer(d, a, { pal: 'sword' });
  const [d3, c] = addLayer(d2, b, { pal: 'body', hidden: true });
  d = d3;

  for (const f of d.frames) {
    let t: Tiles = EMPTY;
    for (const s of [1, 2, 3, 4, 5, 224]) {
      t = scribble(t, w, h, s, r, 2, 40);
    }
    d = setTiles(d, a, f.id, t);
    d = setTiles(d, b, f.id, scribble(scribble(EMPTY, w, h, 2, r, 1, 14), w, h, 3, r, 1, 14));
    d = setTiles(d, c, f.id, scribble(EMPTY, w, h, 5, r, 9, 90));
  }
  return { doc: d, palettes: { body, sword } };
}
