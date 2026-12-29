// Tiles over the wire: uploading missing tiles, downloading batches, and fetching whole drawings.
import { decodeDoc, hexOf, pack, tileNames, unpack, type DocFile } from '../../../engine/file.ts';
import type { Doc } from '../../../engine/doc.ts';
import type { Tile } from '../../../engine/tiles.ts';
import { api, drafts, Refused, type Item } from '../api.ts';
import { ensure } from '../pal/pals.ts';

const each = async <X,>(l: readonly X[], n: number, f: (part: X[]) => Promise<void>, lanes = 3) => {
  const parts: X[][] = [];
  for (let i = 0; i < l.length; i += n) {
    parts.push(l.slice(i, i + n));
  }
  await Promise.all(
    Array.from({ length: lanes }, async () => {
      for (let p; (p = parts.shift()); ) {
        await f(p);
      }
    }),
  );
};

/** Uploads any tiles in `tiles` that are not yet in `known` and missing on the server. */
export async function sendTiles(id: string, tiles: ReadonlyMap<string, Tile>, known: Set<string>) {
  const names = [...tiles.keys()].filter(k => !known.has(k));
  const missing: string[] = [];
  await each(names, 4000, async p => {
    missing.push(...(await api.missing(id, p)));
  });
  await each(
    missing,
    96,
    async p => {
      const l = await Promise.all(
        p.map(async k => {
          const b = await pack(tiles.get(k)!);
          const h = new Uint8Array(36);
          for (let i = 0; i < 32; i++) {
            h[i] = parseInt(k.slice(i * 2, i * 2 + 2), 16);
          }
          new DataView(h.buffer).setUint32(32, b.length);
          return [h, b as Uint8Array<ArrayBuffer>];
        }),
      );
      await api.putTiles(id, new Blob(l.flat()));
    },
    2,
  );
  for (const k of names) known.add(k);
}

/** lost: the ones that the server has no longer, or only damaged. */
export async function getTiles(
  id: string,
  names: readonly string[],
  step: (done: number) => void = () => {},
): Promise<{ tiles: Map<string, Tile>; lost: string[] }> {
  const out = new Map<string, Tile>();
  const lost: string[] = [];
  const read = async (p: string[]) => {
    const b = await api.tiles(id, p);
    const v = new DataView(b.buffer);
    const l: Promise<void>[] = [];
    for (let at = 0; at < b.length; ) {
      const k = hexOf(b.subarray(at, at + 32));
      const n = v.getUint32(at + 32);
      const z = b.subarray(at + 36, at + 36 + n);
      l.push(
        unpack(z).then(
          t => {
            out.set(k, t);
          },
          () => {
            lost.push(k);
          },
        ),
      );
      at += 36 + n;
    }
    await Promise.all(l);
  };
  await each(
    names,
    160,
    async p => {
      try {
        await read(p);
      } catch (e) {
        if (!(e instanceof Refused) || e.code !== 404) throw e;
        const bad = new Set(await api.missing(id, p));
        const rest = p.filter(k => !bad.has(k));
        if (!bad.size) throw e;
        lost.push(...bad);
        if (rest.length) await read(rest);
      }
      step(out.size + lost.length);
    },
    4,
  );
  return { tiles: out, lost };
}

/** What to say about places that stay empty. */
export const holes = (n: number, of = 'this drawing') =>
  `${n === 1 ? 'A part' : `${n} parts`} of ${of} (256 × 256 pixels${n === 1 ? '' : ' each'}) ${n === 1 ? 'is' : 'are'} damaged on the server and ${n === 1 ? 'stays' : 'stay'} empty.`;

/** A stored state of a drawing, with all its tiles. lost: how many could not be read and are empty. healed: damaged ones that this browser still had. version: 0 for now, or the time of an older version. offer: a suggested one. */
export async function fetchDoc(
  id: string,
  version = 0,
  step?: (part: number) => void,
  offer = '',
): Promise<{
  item: Item | null;
  doc: Doc;
  names: Set<string>;
  lost: number;
  healed: Map<string, Tile>;
}> {
  const r = offer
    ? { item: null, doc: await api.offer(id, offer) }
    : version
      ? { item: null, doc: await api.version(id, version) }
      : await api.get(id);
  if (!r.doc) {
    throw new Error(
      'This drawing was never finished being made. Its unsaved state may still be in the browser it was made in.',
    );
  }
  await ensure((r.doc as DocFile).layers.map(l => l.pal));
  const f = r.doc as DocFile;
  const names = tileNames(f);
  const need = [...names];
  const { tiles, lost } = await getTiles(id, need, n => step?.(n / need.length));
  const healed = new Map<string, Tile>();
  for (const k of lost) {
    names.delete(k);
    const t = await drafts.tile(k).catch(e => {
      console.warn('draft tile', e);
      return undefined;
    });
    if (t) {
      tiles.set(k, t);
      healed.set(k, t);
    }
  }
  return {
    item: r.item,
    doc: decodeDoc(f, s => tiles.get(s)),
    names,
    lost: lost.length - healed.size,
    healed,
  };
}
