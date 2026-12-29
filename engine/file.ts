// How a drawing is stored: a JSON with the names of its tiles, and the tiles, each named by the SHA-256 of its 65536 bytes.
// Files of every version must open for good. Add fields; never change what one means.
import type { Doc } from './doc.ts';
import { AREA, key, keyX, keyY, type Tile, type Tiles } from './tiles.ts';

export interface DocFile extends Omit<Doc, 'cels'> {
  cels: Record<string, Record<string, string>>;
}

const sums = new WeakMap<Tile, string>();

export const hexOf = (b: ArrayBuffer | Uint8Array) =>
  Array.from(b instanceof Uint8Array ? b : new Uint8Array(b), v => v.toString(16).padStart(2, '0')).join('');

export async function sumOf(t: Tile): Promise<string> {
  let s = sums.get(t);
  if (!s) {
    s = hexOf(await crypto.subtle.digest('SHA-256', t as Uint8Array<ArrayBuffer>));
    sums.set(t, s);
  }
  return s;
}

export const knownSum = (t: Tile, sum: string) => {
  sums.set(t, sum);
  return t;
};

export async function encodeDoc(d: Doc): Promise<{ file: DocFile; tiles: Map<string, Tile> }> {
  const tiles = new Map<string, Tile>();
  const cels: DocFile['cels'] = {};
  for (const [id, c] of d.cels) {
    const l = [...c].sort((a, b) => a[0] - b[0]);
    const s = await Promise.all(l.map(x => sumOf(x[1])));
    const o: Record<string, string> = {};
    l.forEach(([k, t], i) => {
      o[`${keyX(k)},${keyY(k)}`] = s[i]!;
      tiles.set(s[i]!, t);
    });
    cels[id] = o;
  }
  return { file: { ...d, cels }, tiles };
}

export const tileNames = (f: DocFile): Set<string> =>
  new Set(Object.values(f.cels).flatMap(c => Object.values(c)));

export class TooNew extends Error {
  constructor() {
    super('This drawing was made with a newer version of the app. Reload the page.');
  }
}

/** Opens a stored drawing. Equal tiles become one object, so they stay shared in memory. A tile that is lost leaves its place empty. */
export function decodeDoc(f: DocFile, tile: (sum: string) => Tile | undefined): Doc {
  if (f.version > 1) throw new TooNew();
  const cels = new Map<string, Tiles>();
  for (const [id, c] of Object.entries(f.cels ?? {})) {
    const m = new Map<number, Tile>();
    for (const [at, s] of Object.entries(c)) {
      const [x, y] = at.split(',').map(Number) as [number, number];
      const t = tile(s);
      if (!t) continue;
      if (t.length !== AREA) throw new Error('a tile has the wrong size');
      m.set(key(x, y), knownSum(t, s));
    }
    cels.set(id, m);
  }
  return {
    ...f,
    mode: f.mode ?? 'draw',
    clips: f.clips ?? [],
    fps: f.fps ?? 12,
    local: f.local ?? {},
    own: f.own ?? {},
    cels,
  };
}

const through = async (b: Uint8Array, s: CompressionStream | DecompressionStream) =>
  new Uint8Array(
    await new Response(
      new Blob([b as Uint8Array<ArrayBuffer>]).stream().pipeThrough(
        s as ReadableWritablePair<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>,
      ),
    ).arrayBuffer(),
  );

export const inflate = (b: Uint8Array) => through(b, new DecompressionStream('deflate'));
export const deflate = (b: Uint8Array) => through(b, new CompressionStream('deflate'));
export const pack = deflate;

/** One tile. A damaged one, or one of another size, throws. */
export async function unpack(b: Uint8Array): Promise<Tile> {
  const s = new DecompressionStream('deflate');
  const w = s.writable.getWriter();
  const r = s.readable.getReader();
  const out = new Uint8Array(AREA);
  let at = 0;
  const sent = w.write(b as Uint8Array<ArrayBuffer>).then(() => w.close());
  sent.catch(() => {});
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    if (at + value.length > AREA) {
      void r.cancel().catch(() => {});
      throw new Error('A tile is bigger than it may be.');
    }
    out.set(value, at);
    at += value.length;
  }
  await sent;
  if (at !== AREA) throw new Error('A tile is smaller than it must be.');
  return out;
}
