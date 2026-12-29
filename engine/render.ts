// From slots to colours. server/render.go does the same; engine/fixtures/render holds drawings on which both must agree to the pixel.
import { tilesAt, type Doc, type Layer } from './doc.ts';
import { emptyPalette, tableOf, type Palette } from './palette.ts';
import { key, T, type Box, type Tiles } from './tiles.ts';

export type Palettes = (id: string) => Palette | undefined;
export const paletteFor = (d: Doc, id: string, shared: Palettes): Palette =>
  (id.startsWith('own:') ? d.own[id.slice(4)] : shared(id)) ?? emptyPalette();
export const tableFor = (d: Doc, l: Layer, shared: Palettes, variant = '') =>
  tableOf(paletteFor(d, l.pal, shared), d.local[l.pal], variant);

export interface Picture {
  w: number;
  h: number;
  px: Uint8Array<ArrayBuffer>;
}

/** One frame, as red, green, blue, alpha. Alpha is 0 or 255. */
export function compose(
  d: Doc,
  frame: string,
  shared: Palettes,
  o: { box?: Box; variant?: string; layers?: readonly string[] } = {},
): Picture {
  const b = o.box ?? { x: 0, y: 0, w: d.w, h: d.h };
  const out = new Uint32Array(b.w * b.h);
  for (const l of d.layers) {
    if (l.kind !== 'paint' || (o.layers ? !o.layers.includes(l.id) : l.hidden)) continue;
    const tiles = tilesAt(d, l.id, frame);
    if (!tiles.size) continue;
    const table = new Uint32Array(tableFor(d, l, shared, o.variant).buffer);
    for (let ty = Math.max(0, b.y >> 8); ty <= (b.y + b.h - 1) >> 8; ty++) {
      for (let tx = Math.max(0, b.x >> 8); tx <= (b.x + b.w - 1) >> 8; tx++) {
        const t = tiles.get(key(tx, ty));
        if (!t) continue;
        const ox = tx << 8;
        const oy = ty << 8;
        const x0 = Math.max(b.x, ox);
        const x1 = Math.min(b.x + b.w, ox + T);
        const y1 = Math.min(b.y + b.h, oy + T);
        for (let y = Math.max(b.y, oy); y < y1; y++) {
          let s = (y - oy) * T + x0 - ox;
          let p = (y - b.y) * b.w + x0 - b.x;
          for (let x = x0; x < x1; x++, s++, p++) {
            if (t[s]) out[p] = table[t[s]!]!;
          }
        }
      }
    }
  }
  return { w: b.w, h: b.h, px: new Uint8Array(out.buffer) };
}

/** Bigger by a whole number, or smaller by one (n is 2 for half size). Smaller keeps edges hard by taking the most common colour of each
 *  square (of two that are as common, the one that comes first); smooth takes the average, which leaves half transparent pixels along the outline. */
export function scaled(p: Picture, up: number, down = 1, smooth = false): Picture {
  if (up > 1) {
    const w = p.w * up;
    const h = p.h * up;
    const s = new Uint32Array(p.px.buffer);
    const o = new Uint32Array(w * h);
    for (let y = 0; y < h; y++) {
      const r = Math.floor(y / up) * p.w;
      for (let x = 0; x < w; x++) {
        o[y * w + x] = s[r + Math.floor(x / up)]!;
      }
    }
    return { w, h, px: new Uint8Array(o.buffer) };
  }
  if (down <= 1) return p;

  const w = Math.max(1, Math.floor(p.w / down));
  const h = Math.max(1, Math.floor(p.h / down));
  const s = new Uint32Array(p.px.buffer);
  const px = new Uint8Array(w * h * 4);
  const o = new Uint32Array(px.buffer);
  const n = down * down;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (smooth) {
        let r = 0;
        let g = 0;
        let b = 0;
        let c = 0;
        for (let v = 0; v < down; v++) {
          for (let u = 0; u < down; u++) {
            const i = ((y * down + v) * p.w + x * down + u) * 4;
            if (p.px[i + 3]) {
              r += p.px[i]!;
              g += p.px[i + 1]!;
              b += p.px[i + 2]!;
              c++;
            }
          }
        }
        if (c) {
          const i = (y * w + x) * 4;
          px[i] = Math.floor((2 * r + c) / (2 * c));
          px[i + 1] = Math.floor((2 * g + c) / (2 * c));
          px[i + 2] = Math.floor((2 * b + c) / (2 * c));
          px[i + 3] = Math.floor((2 * 255 * c + n) / (2 * n));
        }
      } else {
        const seen: number[] = [];
        const many: number[] = [];
        for (let v = 0; v < down; v++) {
          for (let u = 0; u < down; u++) {
            const c = s[(y * down + v) * p.w + x * down + u]!;
            const i = seen.indexOf(c);
            if (i < 0) {
              seen.push(c);
              many.push(1);
            } else {
              many[i]!++;
            }
          }
        }
        let best = 0;
        for (let i = 1; i < seen.length; i++) {
          if (many[i]! > many[best]!) best = i;
        }
        o[y * w + x] = seen[best]!;
      }
    }
  }
  return { w, h, px };
}

/** The scale of an export: 0.25, 0.5, 1, 2 … 16. */
export const sized = (p: Picture, scale: number, smooth = false) =>
  (scale >= 1 ? scaled(p, Math.round(scale)) : scaled(p, 1, Math.round(1 / scale), smooth));

/** A small picture of one layer, for lists. Every pixel of it is the average of a few looks. */
export function thumb(t: Tiles, table: Uint8Array, w: number, h: number, size: number): Picture {
  const k = Math.min(size / w, size / h);
  const W = Math.max(1, Math.round(w * k));
  const H = Math.max(1, Math.round(h * k));
  const px = new Uint8Array(new ArrayBuffer(W * H * 4));
  if (!t.size) return { w: W, h: H, px };
  const n = 4;
  let lastKey = -1;
  let lastTile: Uint8Array | undefined;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let c = 0;
      for (let v = 0; v < n; v++) {
        const py = Math.floor(((y + (v + 0.5) / n) * h) / H);
        const ty = py >> 8;
        const ry = (py & 255) << 8;
        for (let u = 0; u < n; u++) {
          const pxx = Math.floor(((x + (u + 0.5) / n) * w) / W);
          if (pxx < 0 || py < 0) continue;
          const kTile = (ty << 8) | (pxx >> 8);
          if (kTile !== lastKey) {
            lastKey = kTile;
            lastTile = t.get(kTile);
          }
          const s = lastTile ? lastTile[ry | (pxx & 255)]! : 0;
          if (s) {
            const j = s * 4;
            r += table[j]!;
            g += table[j + 1]!;
            b += table[j + 2]!;
            c++;
          }
        }
      }
      if (c) {
        const o = (y * W + x) * 4;
        px[o] = r / c;
        px[o + 1] = g / c;
        px[o + 2] = b / c;
        px[o + 3] = Math.min(255, c * 40);
      }
    }
  }
  return { w: W, h: H, px };
}
