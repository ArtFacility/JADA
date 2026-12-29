// Palettes as other programs write them: GIMP (.gpl), JASC and Paint Shop Pro (.pal), Microsoft (.pal), and plain lists of hex colours.
import { hex, rgb, type Hex } from './palette.ts';
import { oklab } from './match.ts';

export interface Colour {
  c: Hex;
  name?: string;
}

export function readPaletteFile(b: Uint8Array): Colour[] {
  const tag = (i: number) => String.fromCharCode(...b.subarray(i, i + 4));
  if (tag(0) === 'RIFF' && tag(8) === 'PAL ') {
    const n = b[22]! | b[23]! << 8;
    return Array.from({ length: Math.min(n, (b.length - 24) >> 2) }, (_, i) => ({
      c: hex(b[24 + i * 4]!, b[25 + i * 4]!, b[26 + i * 4]!),
    }));
  }
  const t = new TextDecoder().decode(b).replace(/^\uFEFF/, '');
  const lines = t.split(/\r?\n/).map(l => l.trim());
  const three = (l: string): Colour | null => {
    const m = /^(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:\s+(.*))?$/.exec(l);
    if (!m || [1, 2, 3].some(i => +m[i]! > 255)) return null;
    const name = m[4]?.trim();
    return {
      c: hex(+m[1]!, +m[2]!, +m[3]!),
      ...(name && !/^(untitled|index \d+|\d+|#?[0-9a-f]{6})$/i.test(name) ? { name } : {}),
    };
  };
  if (/^GIMP Palette/i.test(lines[0]!)) {
    return lines
      .slice(1)
      .filter(l => l && l[0] !== '#' && !/^(name|columns):/i.test(l))
      .map(three)
      .filter(x => !!x);
  }
  if (/^JASC-PAL/i.test(lines[0]!)) return lines.slice(3).map(three).filter(x => !!x);
  // Hex lists: one or many a line, with # or not, a leading alpha pair as Paint.NET writes it, comments behind ; or //
  return lines.flatMap(l => {
    l = l.replace(/^;.*|\/\/.*/, '');
    return [...l.matchAll(/(?:#|0x|\b)([0-9a-f]{8}|[0-9a-f]{6}|(?<=#)[0-9a-f]{3})\b/gi)].map(m => {
      const h = m[1]!.toLowerCase();
      return {
        c: '#' + (h.length === 8 ? h.slice(2) : h.length === 3 ? [...h].map(x => x + x).join('') : h),
      };
    });
  });
}

export const toGpl = (name: string, l: readonly Colour[]) =>
  `GIMP Palette\nName: ${name.replace(/\n/g, ' ')}\nColumns: 8\n#\n${l.map(s => `${rgb(s.c).map(v => String(v).padStart(3)).join(' ')}\t${s.name || 'Untitled'}`).join('\n')}\n`;

export const toJasc = (l: readonly Colour[]) =>
  ['JASC-PAL', '0100', l.length, ...l.map(s => rgb(s.c).join(' '))].join('\r\n') + '\r\n';

export const toHex = (l: readonly Colour[]) => l.map(s => s.c.slice(1)).join('\n') + '\n';

/** The colours of a picture. If it has more than wanted, boxes of similar colours are halved until there are enough (median cut), and each gives its average. */
export function coloursOf(px: Uint8Array | Uint8ClampedArray, most: number): Hex[] {
  const n = new Map<number, number>();
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3]! > 127) {
      const k = px[i]! << 16 | px[i + 1]! << 8 | px[i + 2]!;
      n.set(k, (n.get(k) ?? 0) + 1);
    }
  }
  let l = [...n].map(([k, w]) => ({ v: [k >> 16, k >> 8 & 255, k & 255], w }));
  const out = (v: number[]) => hex(v[0]!, v[1]!, v[2]!);
  const light = (c: Hex) => {
    const [r, g, b] = rgb(c);
    return oklab(r!, g!, b!)[0];
  };
  if (l.length > most) {
    const boxes = [l];
    const spread = (b: typeof l) =>
      [0, 1, 2].map(i => {
        let a = 255;
        let z = 0;
        for (const x of b) {
          a = Math.min(a, x.v[i]!);
          z = Math.max(z, x.v[i]!);
        }
        return z - a;
      });
    while (boxes.length < most) {
      let at = -1;
      let best = 0;
      boxes.forEach((b, i) => {
        const s = b.length > 1 ? Math.max(...spread(b)) * Math.cbrt(b.reduce((a, x) => a + x.w, 0)) : 0;
        if (s > best) {
          best = s;
          at = i;
        }
      });
      if (at < 0) break;
      const b = boxes[at]!;
      const s = spread(b);
      const ax = s.indexOf(Math.max(...s));
      b.sort((p, q) => p.v[ax]! - q.v[ax]!);
      const half = b.reduce((a, x) => a + x.w, 0) / 2;
      let sum = 0;
      let cut = 0;
      while (cut < b.length - 1 && (cut === 0 || sum + b[cut]!.w <= half)) sum += b[cut++]!.w;
      boxes.splice(at, 1, b.slice(0, cut), b.slice(cut));
    }
    l = boxes.map(b => {
      const w = b.reduce((a, x) => a + x.w, 0);
      return { v: [0, 1, 2].map(i => b.reduce((a, x) => a + x.v[i]! * x.w, 0) / w), w };
    });
  }
  return [...new Set(l.map(x => out(x.v)))].sort((a, b) => light(a) - light(b));
}
