// Moving, scaling and turning a piece of a picture. Every pixel takes the slot of the nearest one, so no colour is new.
import type { Painter } from './paint.ts';
import type { Piece } from './select.ts';

/** Where the middle of the piece goes, how much bigger it is, and how far it is turned. Negative sizes are mirror images. */
export interface Place {
  x: number;
  y: number;
  sx: number;
  sy: number;
  turn: number;
}

export const placeOf = (p: Piece): Place => ({
  x: p.box.x + p.box.w / 2,
  y: p.box.y + p.box.h / 2,
  sx: 1,
  sy: 1,
  turn: 0,
});

const square = (turn: number) => {
  const q = turn / (Math.PI / 2);
  const r = Math.round(q);
  return Math.abs(q - r) < 1e-6 ? ((r % 4) + 4) % 4 : -1;
};

/** Edges on whole pixels, as long as the piece is not turned freely. Otherwise rows would be doubled or lost. */
export function snapped(p: Piece, at: Place): Place {
  const q = square(at.turn);
  if (q < 0) return at;
  const w = Math.max(1, Math.round(Math.abs(p.box.w * at.sx)));
  const h = Math.max(1, Math.round(Math.abs(p.box.h * at.sy)));
  const [W, H] = q & 1 ? [h, w] : [w, h];
  return {
    x: Math.round(at.x - W / 2) + W / 2,
    y: Math.round(at.y - H / 2) + H / 2,
    sx: Math.sign(at.sx || 1) * w / p.box.w,
    sy: Math.sign(at.sy || 1) * h / p.box.h,
    turn: q * Math.PI / 2,
  };
}

/** The corners, from the top left one round. */
export function corners(p: Piece, at: Place): [number, number][] {
  const c = Math.cos(at.turn);
  const s = Math.sin(at.turn);
  const w = p.box.w * at.sx / 2;
  const h = p.box.h * at.sy / 2;
  return ([[-w, -h], [w, -h], [w, h], [-w, h]] as const).map(([x, y]) => [
    at.x + c * x - s * y,
    at.y + s * x + c * y,
  ]);
}

export function lay(out: Painter, p: Piece, to: Place): void {
  const at = snapped(p, to);
  const { box, px } = p;
  const q = corners(p, at);
  const y0 = Math.floor(Math.min(...q.map(v => v[1])) + 1e-6);
  const y1 = Math.ceil(Math.max(...q.map(v => v[1])) - 1e-6);
  const x0 = Math.floor(Math.min(...q.map(v => v[0])) + 1e-6);
  const x1 = Math.ceil(Math.max(...q.map(v => v[0])) - 1e-6);

  if (at.sx === 1 && at.sy === 1 && at.turn === 0) {
    for (let y = 0; y < box.h; y++) {
      out.lay(y0 + y, x0, px, y * box.w, box.w);
    }
    return;
  }

  const c = Math.cos(at.turn);
  const s = Math.sin(at.turn);
  const ux = c / at.sx;
  const uy = -s / at.sy;
  const vx = s / at.sx;
  const vy = c / at.sy;
  const row = new Uint8Array(x1 - x0);
  const e = 1e-9;

  for (let y = y0; y < y1; y++) {
    const dx = x0 + 0.5 - at.x;
    const dy = y + 0.5 - at.y;
    let u = dx * ux + dy * vx + box.w / 2 + e;
    let v = dx * uy + dy * vy + box.h / 2 + e;
    for (let i = 0; i < row.length; i++, u += ux, v += uy) {
      const a = Math.floor(u);
      const b = Math.floor(v);
      row[i] = a >= 0 && b >= 0 && a < box.w && b < box.h ? px[b * box.w + a]! : 0;
    }
    out.lay(y, x0, row, 0, row.length);
  }
}
