// Height maps: pictures whose slots are heights, 1 the lowest and 223 the highest. Raising, lowering, and what light makes of them.
import type { Painter } from './paint.ts';
import { AREA, key, type Tiles } from './tiles.ts';

export const LOW = 1;
export const HIGH = 223;
export const MIDDLE = 112;
/** The light, of 245 at most, in which a picture on a surface has exactly its own colours. */
export const BRIGHT = 150;

export interface ReliefSet {
  size: number;
  /** how many steps in the middle of the brush */
  strength: number;
  /** 0: a hard edge, 100: soft from the middle on */
  soft: number;
  up: boolean;
  mask?: Tiles | null | undefined;
  wrap?: boolean | undefined;
  mirror?: { x: number | null; y: number | null } | null | undefined;
  /** only over these slots */
  only?: ReadonlySet<number> | null | undefined;
}

/** One stroke that raises or lowers. A place gets the strongest touch of the stroke, not their sum, so going back and forth makes no ridges. Where nothing is painted nothing happens. */
export class Relief {
  private had = new Map<number, Uint8Array>();
  private x = 0;
  private y = 0;
  readonly p: Painter;
  private s: ReliefSet;

  constructor(p: Painter, s: ReliefSet) {
    this.p = p;
    this.s = s;
  }

  start(x: number, y: number) {
    this.x = x;
    this.y = y;
    this.both(x, y, x, y);
  }

  move(x: number, y: number) {
    if (x === this.x && y === this.y) return;
    this.both(this.x, this.y, x, y);
    this.x = x;
    this.y = y;
  }

  private both(ax: number, ay: number, bx: number, by: number) {
    const m = this.s.mirror;
    this.part(ax, ay, bx, by);
    if (!m) return;
    if (m.x !== null) this.part(2 * m.x - ax, ay, 2 * m.x - bx, by);
    if (m.y !== null) {
      this.part(ax, 2 * m.y - ay, bx, 2 * m.y - by);
      if (m.x !== null) this.part(2 * m.x - ax, 2 * m.y - ay, 2 * m.x - bx, 2 * m.y - by);
    }
  }

  private part(ax: number, ay: number, bx: number, by: number) {
    const { p, s } = this;
    const { w, h } = p;
    const r = Math.max(0.5, s.size / 2);
    const rr = r * r;
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    const hard = 1 - s.soft / 100;
    let x0 = Math.floor(Math.min(ax, bx) - r);
    let x1 = Math.ceil(Math.max(ax, bx) + r);
    let y0 = Math.floor(Math.min(ay, by) - r);
    let y1 = Math.ceil(Math.max(ay, by) + r);
    if (!s.wrap) {
      x0 = Math.max(0, x0);
      y0 = Math.max(0, y0);
      x1 = Math.min(w, x1);
      y1 = Math.min(h, y1);
      if (x0 >= x1 || y0 >= y1) return;
      for (let ty = y0 >> 8; ty <= (y1 - 1) >> 8; ty++) {
        const yStart = Math.max(y0, ty << 8);
        const yEnd = Math.min(y1, (ty + 1) << 8);
        for (let tx = x0 >> 8; tx <= (x1 - 1) >> 8; tx++) {
          const k = key(tx, ty);
          const base = p.base.get(k);
          if (!base) continue;
          const xStart = Math.max(x0, tx << 8);
          const xEnd = Math.min(x1, (tx + 1) << 8);
          const mask = s.mask?.get(k);
          if (s.mask && !mask) continue;
          let had = this.had.get(k);
          let work = p.work.get(k);
          let dirtied = false;
          for (let y = yStart; y < yEnd; y++) {
            const rowOff = (y & 255) << 8;
            const py = y + 0.5 - ay;
            for (let x = xStart; x < xEnd; x++) {
              const i = rowOff | (x & 255);
              const from = base[i];
              if (!from || (mask && !mask[i]) || (s.only && !s.only.has(from))) continue;
              const px = x + 0.5 - ax;
              const t = len ? Math.max(0, Math.min(1, (px * dx + py * dy) / len)) : 0;
              const ex = px - t * dx;
              const ey = py - t * dy;
              const d = ex * ex + ey * ey;
              if (d > rr) continue;
              const q = Math.sqrt(d) / r;
              const f = q <= hard ? 1 : (1 - q) / (1 - hard);
              const much = Math.round(s.strength * f * f * (3 - 2 * f));
              if (!much) continue;
              if (!had) {
                had = new Uint8Array(AREA);
                this.had.set(k, had);
              }
              if (had[i]! >= much) continue;
              had[i] = much;
              if (!work) {
                work = base.slice();
                p.work.set(k, work);
              }
              if (!dirtied) {
                p.dirty.add(k);
                dirtied = true;
              }
              work[i] = s.up ? Math.min(HIGH, from + much) : Math.max(LOW, from - much);
            }
          }
        }
      }
      return;
    }

    // Wrap-around path caches the active tile lookups across consecutive pixels.
    let lastK = -1;
    let lastBase: Uint8Array | undefined;
    let lastMask: Uint8Array | undefined;
    let lastHad: Uint8Array | undefined;
    let lastWork: Uint8Array | undefined;
    for (let y = y0; y < y1; y++) {
      const wy = ((y % h) + h) % h;
      const py = y + 0.5 - ay;
      for (let x = x0; x < x1; x++) {
        const px = x + 0.5 - ax;
        const t = len ? Math.max(0, Math.min(1, (px * dx + py * dy) / len)) : 0;
        const ex = px - t * dx;
        const ey = py - t * dy;
        const d = ex * ex + ey * ey;
        if (d > rr) continue;
        const q = Math.sqrt(d) / r;
        const f = q <= hard ? 1 : (1 - q) / (1 - hard);
        const much = Math.round(s.strength * f * f * (3 - 2 * f));
        if (!much) continue;
        const wx = ((x % w) + w) % w;
        const k = key(wx >> 8, wy >> 8);
        if (k !== lastK) {
          lastK = k;
          lastBase = p.base.get(k);
          lastMask = s.mask?.get(k);
          lastHad = this.had.get(k);
          lastWork = p.work.get(k);
        }
        const i = (wy & 255) << 8 | (wx & 255);
        const from = lastBase?.[i];
        if (!from || (s.mask && !lastMask?.[i]) || (s.only && !s.only.has(from))) continue;
        if (!lastHad) {
          lastHad = new Uint8Array(AREA);
          this.had.set(k, lastHad);
        }
        if (lastHad[i]! >= much) continue;
        lastHad[i] = much;
        if (!lastWork) {
          lastWork = lastBase!.slice();
          p.work.set(k, lastWork);
        }
        p.dirty.add(k);
        lastWork[i] = s.up ? Math.min(HIGH, from + much) : Math.max(LOW, from - much);
      }
    }
  }
}

/** The heights of a picture, 0 to 255: its red part, and the lowest where nothing is. */
export function greyOf(px: Uint8Array): Uint8Array {
  const o = new Uint8Array(px.length / 4);
  for (let i = 0; i < o.length; i++) o[i] = px[i * 4 + 3] ? px[i * 4]! : 0;
  return o;
}

/** A normal map, made as Godot's Image.bump_map_to_normal_map makes it: the slope to the pixel on the right and to the one below, over the edges too, with green pointing up. Measured on Godot 4.7.2; tools/e2e/heights.mjs compares. */
export function normalMap(g: Uint8Array, w: number, h: number, scale: number): Uint8Array {
  const o = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    const a = (y < h - 1 ? y + 1 : 0) * w;
    for (let x = 0; x < w; x++) {
      const here = g[r + x]! / 255;
      const right = g[r + (x + 1) % w]! / 255;
      const below = g[a + x]! / 255;
      const nx = -(right - here) * scale;
      const ny = (below - here) * scale;
      const l = Math.sqrt(nx * nx + ny * ny + 1);
      const i = (r + x) * 4;
      o[i] = Math.floor(127.5 + nx / l * 127.5);
      o[i + 1] = Math.floor(127.5 + ny / l * 127.5);
      o[i + 2] = Math.floor(127.5 + 1 / l * 127.5);
      o[i + 3] = 255;
    }
  }
  return o;
}

/** How a surface looks under a lamp. step: how many pixels of the drawing lie between two heights. lamp: from -1 to 1 across and down.
 *  skin: a picture of the same size that lies on it, as red, green, blue, alpha. Where it is clear the bare surface shows. It gets a little more light, or a painting would look like dusk. */
export function lit(
  g: Float32Array | Uint8Array,
  w: number,
  h: number,
  step: number,
  scale: number,
  lamp: readonly [number, number],
  skin?: Uint8ClampedArray | null,
): Uint8ClampedArray<ArrayBuffer> {
  const o = new Uint8ClampedArray(new ArrayBuffer(w * h * 4));
  const k = scale / 255 / step;
  const big = Math.max(w, h) / 2;
  const lx = w / 2 + lamp[0] * w / 2;
  const ly = h / 2 + lamp[1] * h / 2;
  const lz = big * 0.55;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const v = g[i]!;
      const nx = -(g[i + (x < w - 1 ? 1 : 0)]! - v) * k;
      const ny = -(v - g[i - (y ? w : 0)]!) * k;
      const n = Math.sqrt(nx * nx + ny * ny + 1);
      const dx = lx - x;
      const dy = ly - y;
      const d = Math.sqrt(dx * dx + dy * dy + lz * lz);
      const c = Math.max(0, (nx * dx + ny * dy + lz) / n / d);
      const b = 20 + 225 * c * Math.min(1, 2 * big / (d + big));
      const j = i * 4;
      const a = skin ? skin[j + 3]! / 255 : 0;
      o[j] = b;
      o[j + 1] = b * 0.97;
      o[j + 2] = b * 0.92;
      o[j + 3] = 255;
      if (a) {
        for (let c = 0; c < 3; c++) {
          o[j + c] = o[j + c]! * (1 - a) + skin![j + c]! * a * b / BRIGHT;
        }
      }
    }
  }
  return o;
}
