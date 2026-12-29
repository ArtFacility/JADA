// Writes GIF files. One table of 255 colours for all pictures; if there are more, the rare ones take the closest.
import { joined } from './png.ts';
import type { Picture } from './render.ts';

export interface Shot {
  p: Picture;
  ms: number;
}

/** Packs numbers of a growing width, as GIF wants them. */
function lzw(px: Uint8Array): number[] {
  const out: number[] = [];
  const CLEAR = 256;
  const END = 257;
  let bits = 0;
  let held = 0;
  let width = 9;
  let next = 258;
  const put = (c: number) => {
    held |= c << bits;
    bits += width;
    while (bits >= 8) {
      out.push(held & 255);
      held >>>= 8;
      bits -= 8;
    }
  };
  // The code of "this run, then this colour" sits at run * 256 + colour.
  const codes = new Int16Array(4096 * 256);
  put(CLEAR);
  let run = px[0]!;
  for (let i = 1; i < px.length; i++) {
    const k = px[i]!;
    const had = codes[run << 8 | k]!;
    if (had) {
      run = had;
      continue;
    }
    put(run);
    if (next < 4096) {
      codes[run << 8 | k] = next;
      if (next === 1 << width) width++;
      next++;
    } else {
      put(CLEAR);
      codes.fill(0);
      width = 9;
      next = 258;
    }
    run = k;
  }
  put(run);
  put(END);
  if (bits) out.push(held & 255);
  return out;
}

/** loop: for ever, or once. */
export function gif(l: readonly Shot[], loop: boolean): Uint8Array<ArrayBuffer> {
  const { w, h } = l[0]!.p;
  const many = new Map<number, number>();
  for (const { p } of l) {
    const v = new Uint32Array(p.px.buffer, p.px.byteOffset, w * h);
    for (const c of v) {
      if (c >>> 24 >= 128) many.set(c & 0xffffff, (many.get(c & 0xffffff) ?? 0) + 1);
    }
  }
  const list = [...many].sort((a, b) => b[1] - a[1]).map(x => x[0]);
  const table = list.slice(0, 255);
  const as = new Map(table.map((c, i) => [c, i + 1]));
  for (const c of list.slice(255)) {
    let best = 1;
    let far = Infinity;
    table.forEach((t, i) => {
      const d =
        ((t & 255) - (c & 255)) ** 2 +
        ((t >> 8 & 255) - (c >> 8 & 255)) ** 2 +
        ((t >> 16) - (c >> 16)) ** 2;
      if (d < far) {
        far = d;
        best = i + 1;
      }
    });
    as.set(c, best);
  }
  const out: Uint8Array[] = [];
  const put = (...b: number[]) => out.push(Uint8Array.from(b));
  const word = (n: number) => [n & 255, n >> 8 & 255];
  out.push(new TextEncoder().encode('GIF89a'));
  put(...word(w), ...word(h), 0xF7, 0, 0);
  const colours = new Uint8Array(768);
  table.forEach((c, i) => {
    colours[i * 3 + 3] = c & 255;
    colours[i * 3 + 4] = c >> 8 & 255;
    colours[i * 3 + 5] = c >> 16;
  });
  out.push(colours);
  if (loop) put(0x21, 0xFF, 11, ...new TextEncoder().encode('NETSCAPE2.0'), 3, 1, 0, 0, 0);
  let time = 0;
  let told = 0;
  for (const { p, ms } of l) {
    time += ms;
    const hundredths = Math.max(2, Math.round(time / 10) - told);
    told += hundredths; // what rounding takes from one picture, the next one gets
    put(0x21, 0xF9, 4, 2 << 2 | 1, ...word(hundredths), 0, 0, 0x2C, 0, 0, 0, 0, ...word(w), ...word(h), 0, 8);
    const v = new Uint32Array(p.px.buffer, p.px.byteOffset, w * h);
    const px = new Uint8Array(w * h);
    let c0 = 0;
    let n0 = 0;
    for (let i = 0; i < px.length; i++) {
      const c = v[i]!;
      if (c >>> 24 < 128) continue;
      if (c !== c0) {
        c0 = c;
        n0 = as.get(c & 0xffffff)!;
      }
      px[i] = n0;
    }
    const b = lzw(px);
    for (let i = 0; i < b.length; i += 255) {
      const part = b.slice(i, i + 255);
      out.push(Uint8Array.from([part.length, ...part]));
    }
    put(0);
  }
  put(0x3B);
  return joined(out);
}
