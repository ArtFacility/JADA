// All frames in one picture, and the JSON that says where each one is. The server makes sheets in rows too (server/agents.go);
// the JSON means the same.
import { frameAt, type Clip, type Doc } from './doc.ts';
import type { Picture } from './render.ts';

/** x, y, w, h: in the sheet. ox, oy: where that part lies in the whole picture, if empty edges were cut off. */
export interface Cell {
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  ox?: number;
  oy?: number;
  hold: number;
  ms: number;
}

export interface SheetInfo {
  version: 1;
  image: string;
  w: number;
  h: number;
  fps: number;
  frames: Cell[];
  clips: { name: string; from: number; to: number; fps: number; loop: Clip['loop'] }[];
  pivot: [number, number];
}

const filled = (p: Picture): { x: number; y: number; w: number; h: number } => {
  let x0 = p.w;
  let y0 = p.h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < p.h; y++) {
    for (let x = 0; x < p.w; x++) {
      if (p.px[(y * p.w + x) * 4 + 3]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
  }
  return x1 < 0 ? { x: 0, y: 0, w: 1, h: 1 } : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
};

function blit(to: Picture, x: number, y: number, p: Picture, b: { x: number; y: number; w: number; h: number }) {
  for (let r = 0; r < b.h; r++) {
    to.px.set(
      p.px.subarray(((b.y + r) * p.w + b.x) * 4, ((b.y + r) * p.w + b.x + b.w) * 4),
      ((y + r) * to.w + x) * 4,
    );
  }
}

/** pack: cuts empty edges off and shows equal pictures only once. border: empty pixels between them. */
export function sheet(
  d: Doc,
  pics: readonly Picture[],
  o: { name: string; pack: boolean; border: number; most?: number },
): { p: Picture; info: SheetInfo } {
  const { w, h } = pics[0]!;
  const n = pics.length;
  const g = o.border;
  const spots: { x: number; y: number; b: { x: number; y: number; w: number; h: number } }[] = [];
  let W = 0;
  let H = 0;

  if (!o.pack) {
    const cols = Math.ceil(Math.sqrt(n));
    pics.forEach((_, i) =>
      spots.push({
        x: i % cols * (w + g),
        y: Math.floor(i / cols) * (h + g),
        b: { x: 0, y: 0, w, h },
      }),
    );
    W = cols * (w + g) - g;
    H = Math.ceil(n / cols) * (h + g) - g;
  } else {
    const boxes = pics.map(filled);
    const seen = new Map<string, number>();
    const first = pics.map((p, i) => {
      const b = boxes[i]!;
      const bytes = new Uint8Array(b.w * b.h * 4);
      for (let r = 0; r < b.h; r++) {
        bytes.set(
          p.px.subarray(((b.y + r) * p.w + b.x) * 4, ((b.y + r) * p.w + b.x + b.w) * 4),
          r * b.w * 4,
        );
      }
      let z = 2166136261;
      for (const v of new Uint32Array(bytes.buffer)) {
        z = Math.imul(z ^ v, 16777619);
      }
      const k = `${b.w},${b.h},${z}`;
      const had = seen.get(k);
      if (had === undefined) {
        seen.set(k, i);
        return i;
      }
      return equal(pics[had]!, boxes[had]!, p, b) ? had : i;
    });

    // Shelves: the high ones first, side by side in rows of about the width of a square.
    const list = pics
      .map((_, i) => i)
      .filter(i => first[i] === i)
      .sort((a, b) => boxes[b]!.h - boxes[a]!.h || boxes[b]!.w - boxes[a]!.w);
    const wide = Math.max(
      ...list.map(i => boxes[i]!.w),
      Math.ceil(Math.sqrt(list.reduce((s, i) => s + (boxes[i]!.w + g) * (boxes[i]!.h + g), 0)) * 1.05),
    );
    const at: { x: number; y: number }[] = [];
    let x = 0;
    let y = 0;
    let row = 0;
    for (const i of list) {
      const b = boxes[i]!;
      if (x && x + b.w > wide) {
        x = 0;
        y += row + g;
        row = 0;
      }
      at[i] = { x, y };
      x += b.w + g;
      row = Math.max(row, b.h);
      W = Math.max(W, x - g);
      H = Math.max(H, y + row);
    }
    pics.forEach((_, i) => spots.push({ ...at[first[i]!]!, b: boxes[i]! }));
  }

  if (W > (o.most ?? 16384) || H > (o.most ?? 16384) || W * H > 2 ** 27) {
    throw new Error(`A sheet of ${W} × ${H} is too big. Choose a smaller size, or single pictures.`);
  }
  const p: Picture = { w: W, h: H, px: new Uint8Array(W * H * 4) };
  pics.forEach((q, i) => blit(p, spots[i]!.x, spots[i]!.y, q, spots[i]!.b));
  const fps = (i: number) => d.clips.find(c => frameAt(d, c.from) <= i && i <= frameAt(d, c.to))?.fps || d.fps || 12;

  return {
    p,
    info: {
      version: 1,
      image: `${o.name}.png`,
      w,
      h,
      fps: d.fps,
      frames: d.frames.map((f, i) => ({
        name: f.name || String(i + 1),
        x: spots[i]!.x,
        y: spots[i]!.y,
        w: spots[i]!.b.w,
        h: spots[i]!.b.h,
        ...(o.pack ? { ox: spots[i]!.b.x, oy: spots[i]!.b.y } : {}),
        hold: f.hold,
        ms: Math.round(1000 * f.hold / fps(i)),
      })),
      clips: d.clips.map(c => ({
        name: c.name,
        from: frameAt(d, c.from),
        to: frameAt(d, c.to),
        fps: c.fps,
        loop: c.loop,
      })),
      pivot: [0.5, 0.5],
    },
  };
}

function equal(a: Picture, p: { x: number; y: number; w: number; h: number }, b: Picture, q: { x: number; y: number }): boolean {
  for (let y = 0; y < p.h; y++) {
    for (let x = 0; x < p.w * 4; x++) {
      if (a.px[((p.y + y) * a.w + p.x) * 4 + x] !== b.px[((q.y + y) * b.w + q.x) * 4 + x]) return false;
    }
  }
  return true;
}

const SPECIAL: Record<string, string> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  ł: 'l',
  đ: 'd',
  ð: 'd',
  þ: 'th',
  ı: 'i',
  ħ: 'h',
  ŋ: 'n',
  ŧ: 't',
  ĸ: 'k',
};

/** What files are called: small plain letters, digits and _. As slug in server/push.go; engine/fixtures/names.json holds cases on which both must agree. Empty for names without any of those. */
export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\u00c0-\u024f\u1e00-\u1eff]/g, c => SPECIAL[c] ?? c.normalize('NFKD'))
    .replace(/[^a-z0-9 _-]/g, '')
    .replace(/[ _-]+/g, '_')
    .replace(/^_|_$/g, '');

/** Which frames go to the games and what the files are called, as server/agents.go has it: the ones with names, or else all, numbered. */
export function pictureNames(d: Doc, stem: string): { frame: string; name: string }[] {
  const taken = new Set<string>();
  const free = (n: string) => {
    let m = n;
    for (let i = 2; taken.has(m); i++) m = `${n}_${i}`;
    taken.add(m);
    return m;
  };
  const s = slug(stem) || 'drawing';
  const named = d.frames.filter(f => f.name && slug(f.name));
  if (named.length) {
    return named.map(f => ({ frame: f.id, name: free(`${s}_${slug(f.name!)}`) }));
  }
  return d.frames.map((f, i) => ({
    frame: f.id,
    name: d.frames.length === 1
      ? s
      : `${s}_${String(i + 1).padStart(Math.max(2, String(d.frames.length).length), '0')}`,
  }));
}
