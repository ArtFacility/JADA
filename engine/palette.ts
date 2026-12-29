// Palettes. A slot keeps its number for good: colours move only in the order on screen, and the number of a deleted colour
// is never given to another one, because older drawings still have it in their pixels.
export const SHARED = 223;
export const OWN_FIRST = 224;
export const SLOTS = 256;
export type Hex = string; // #rrggbb

export interface Slot {
  n: number;
  c: Hex;
  name?: string;
}

export interface Variant {
  id: string;
  name: string;
  over: Record<number, Hex>;
}

export interface Palette {
  version: 1;
  /** in the order they are shown */
  slots: Slot[];
  /** the next number that was never used */
  next: number;
  /** deleted colours, and the slot that took their place */
  gone: Record<number, number>;
  /** from dark to light, for the darker and lighter brush */
  ramps: { id: string; name: string; slots: number[] }[];
  variants: Variant[];
  /** a grey palette whose slot number is the height */
  height?: boolean;
}

/** What a drawing changes about a palette, for itself only. */
export interface Local {
  over?: Record<number, Hex>;
  extra?: Slot[];
  next?: number;
  /** how many deletions of the shared palette the pixels have followed */
  done?: number;
}

export const emptyPalette = (): Palette => ({
  version: 1,
  slots: [],
  next: 1,
  gone: {},
  ramps: [],
  variants: [],
});

export function paletteOf(colours: readonly (Hex | [Hex, string])[]): Palette {
  const p = emptyPalette();
  for (const c of colours) {
    const [hex, name] = typeof c === 'string' ? [c, ''] : c;
    p.slots.push(name ? { n: p.next++, c: hex, name } : { n: p.next++, c: hex });
  }
  return p;
}

export const rgb = (c: Hex): [number, number, number] => {
  const v = parseInt(c.slice(1), 16);
  return [v >> 16 & 255, v >> 8 & 255, v & 255];
};

export const hex = (r: number, g: number, b: number): Hex =>
  '#' + ((1 << 24) + (Math.round(r) << 16) + (Math.round(g) << 8) + Math.round(b)).toString(16).slice(1);

/** The slot that stands for this one today. */
export function follow(p: Palette, n: number): number {
  for (let i = 0; i < 256 && p.gone[n] !== undefined; i++) n = p.gone[n]!;
  return n;
}

/** The colours as the graphics card and the renderers want them: 256 times red, green, blue, alpha. Slots nobody defined are magenta, so a mistake shows. */
export function tableOf(p: Palette, local: Local = {}, variant = ''): Uint8Array<ArrayBuffer> {
  const t = new Uint8Array(new ArrayBuffer(1024));
  const v =
    (variant && p.variants.find(x => x.id === variant || x.name.toLowerCase() === variant.toLowerCase())?.over) ||
    {};
  for (let n = 1; n < 256; n++) t.set([255, 0, 255, 255], n * 4);
  const put = (n: number, c: Hex) => t.set([...rgb(c), 255], n * 4);
  for (const s of p.slots) put(s.n, v[s.n] ?? local.over?.[s.n] ?? s.c);
  for (const s of local.extra ?? []) put(s.n, v[s.n] ?? s.c);
  for (const g of Object.keys(p.gone)) {
    const n = +g;
    const to = follow(p, n);
    t.copyWithin(n * 4, to * 4, to * 4 + 4);
  }
  return t;
}

export const colourOf = (t: Uint8Array, n: number): Hex => hex(t[n * 4]!, t[n * 4 + 1]!, t[n * 4 + 2]!);

export const STARTER = (): Palette => {
  const p = paletteOf([
    ['#17151c', 'ink'],
    ['#3b3646', 'shadow'],
    ['#6d6678', 'stone'],
    ['#a8a2ae', 'mist'],
    ['#f4efe6', 'paper'],
    ['#5a2a2e', 'dark red'],
    ['#a8433e', 'red'],
    ['#df7b54', 'orange'],
    ['#f2c14e', 'yellow'],
    ['#8a5a3c', 'brown'],
    ['#e2b48c', 'skin'],
    ['#b87f63', 'skin shadow'],
    ['#2f4a3a', 'dark green'],
    ['#5b8c4e', 'green'],
    ['#a9c96b', 'light green'],
    ['#22405c', 'dark blue'],
    ['#3f7fae', 'blue'],
    ['#8fcbe0', 'light blue'],
    ['#4b3570', 'dark violet'],
    ['#8a63b8', 'violet'],
    ['#d99fc9', 'pink'],
  ]);
  p.ramps = [
    { id: 'grey', name: 'grey', slots: [1, 2, 3, 4, 5] },
    { id: 'warm', name: 'warm', slots: [6, 7, 8, 9] },
    { id: 'skin', name: 'skin', slots: [10, 12, 11] },
    { id: 'green', name: 'green', slots: [13, 14, 15] },
    { id: 'blue', name: 'blue', slots: [16, 17, 18] },
    { id: 'violet', name: 'violet', slots: [19, 20, 21] },
  ];
  return p;
};

/** For the brush that shades: each colour becomes its neighbour in its ramp. Colours in no ramp stay. */
export function shade(p: Palette, by: 1 | -1): Uint8Array {
  const m = Uint8Array.from({ length: 256 }, (_, i) => i);
  const done = new Set<number>();
  for (const r of p.ramps) {
    r.slots.forEach((n, i) => {
      if (!done.has(n)) {
        done.add(n);
        m[n] = r.slots[Math.max(0, Math.min(r.slots.length - 1, i + by))]!;
      }
    });
  }
  return m;
}

/** The slots one can paint with, the drawing's own included. */
export const usable = (p: Palette, l?: Local): Slot[] => [...p.slots, ...(l?.extra ?? [])];
