// Copy and paste, within a drawing, between drawings and tabs, and with other programs. And the pictures of reference layers.
import { addLayer, layerOf, newId, tilesAt } from '../../../engine/doc.ts';
import { convert, indexed, nearest } from '../../../engine/match.ts';
import { follow, usable } from '../../../engine/palette.ts';
import { png } from '../../../engine/png.ts';
import { paletteFor } from '../../../engine/render.ts';
import { lift, without, type Piece } from '../../../engine/select.ts';
import { toDoc } from '../../../engine/view.ts';
import { kept } from '../api.ts';
import { toast } from '../store.ts';
import { Store } from '../tiny.ts';
import { area, cel, commit, ed, settled, sharedPalette, table, picked } from './state.ts';
import { change, choose, hand, mayPaint, put, session, settle } from './session.ts';
import { setTiles } from '../../../engine/doc.ts';
import { placeOf } from '../../../engine/transform.ts';

/** Pictures of reference layers by file name. sent: the server has it. */
export interface Pic {
  bitmap: ImageBitmap;
  blob: Blob;
  sent: boolean;
}

export const pictures = new Store<{ map: Map<string, Pic> }>({ map: new Map() });
export const addPicture = (name: string, p: Pic) =>
  pictures.set(v => ({ map: new Map(v.map).set(name, p) }));

interface Clip {
  piece: Piece;
  pal: string;
  table: Uint8Array<ArrayBuffer>;
  /** the other program's clipboard has it too */
  out: boolean;
}

let clip: Clip | null = null;
const wire = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(kept('jada-clip'));
if (wire) {
  wire.onmessage = e => {
    clip = e.data as Clip;
  };
}

const colours = (c: { piece: Piece; table: Uint8Array }) => {
  const s = new Uint32Array(c.piece.px.length);
  const t = new Uint32Array(c.table.buffer);
  c.piece.px.forEach((n, i) => {
    s[i] = n ? t[n]! : 0;
  });
  return new Uint8Array(s.buffer);
};

export function copy(): boolean {
  const f = session.v.s;
  const l = layerOf(ed.v.doc, ed.v.layer);
  if (l?.kind !== 'paint') return false;
  const piece = f?.kind === 'float' ? f.piece : lift(cel(), ed.v.sel);
  if (!piece) {
    toast('There is nothing to copy here.');
    return false;
  }
  const c: Clip = { piece, pal: l.pal, table: table(ed.v.doc, l.pal), out: false };
  clip = c;
  wire?.postMessage(c);
  if (navigator.clipboard?.write) {
    navigator.clipboard
      .write([
        new ClipboardItem({
          'image/png': png(colours(c), piece.box.w, piece.box.h).then(
            b => new Blob([b], { type: 'image/png' }),
          ),
        }),
      ])
      .then(
        () => {
          c.out = true;
          wire?.postMessage(c);
        },
        () => {},
      );
  }
  return true;
}

export function clear(label = 'Clear') {
  if (session.v.s) settle();
  if (!mayPaint()) return;
  commit(
    {
      doc: settled(
        picked().reduce(
          (d, f) => setTiles(d, ed.v.layer, f, without(tilesAt(d, ed.v.layer, f), ed.v.sel)),
          ed.v.doc,
        ),
      ),
    },
    label,
  );
}

export function cut() {
  if (session.v.s) settle();
  if (mayPaint() && copy()) clear('Cut');
}

/** Puts a piece in the middle of what is in view, or where it was if one can see that, ready to be moved. */
function drop(piece: Piece, label: string) {
  hand.up();
  settle();
  if (!mayPaint()) return;
  const [cx, cy] = toDoc(ed.v.view, area.w, area.h, area.w / 2, area.h / 2);
  const z = ed.v.view.zoom;
  const o = placeOf(piece);
  const seen = Math.abs(o.x - cx) < area.w / z / 2 && Math.abs(o.y - cy) < area.h / z / 2;
  const { w, h } = ed.v.doc;
  const keep = (v: number, max: number) => Math.max(0, Math.min(max, v));
  choose({ tool: 'move' });
  put({
    kind: 'float',
    piece,
    place: seen ? o : { ...o, x: keep(cx, w), y: keep(cy, h) },
    rest: cel(),
    sel: null,
    label,
  });
}

export function pasteOwn(): boolean {
  if (!clip) return false;
  const l = layerOf(ed.v.doc, ed.v.layer);
  if (!l) return false;
  let px = clip.piece.px;
  const pal = paletteFor(ed.v.doc, l.pal, sharedPalette);
  const have = new Set(usable(pal, ed.v.doc.local[l.pal]).map(s => s.n));
  const kept = (n: number) => {
    const f = follow(pal, n);
    return have.has(f) &&
      (f < 224 ||
        same(
          clip!.table.subarray(n * 4, n * 4 + 4),
          table(ed.v.doc, l.pal).subarray(f * 4, f * 4 + 4),
        ))
      ? f
      : 0;
  };
  if (l.pal === clip.pal || !same(clip.table, table(ed.v.doc, l.pal))) {
    const near = convert(
      clip.table,
      table(ed.v.doc, l.pal),
      usable(paletteFor(ed.v.doc, l.pal, sharedPalette), ed.v.doc.local[l.pal]).map(s => s.n),
    );
    const m = near.map((v, n) => (n && l.pal === clip!.pal ? kept(n) || v : v));
    px = px.map(n => m[n]!);
  }
  drop({ box: clip.piece.box, px }, 'Paste');
  return true;
}

const same = (a: Uint8Array, b: Uint8Array) => a.every((v, i) => v === b[i]);

export async function pixels(
  b: Blob,
  most = Infinity,
): Promise<{ bitmap: ImageBitmap; w: number; h: number; px: Uint8ClampedArray }> {
  let bitmap = await createImageBitmap(b, {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  const k = Math.min(1, most / Math.max(bitmap.width, bitmap.height));
  if (k < 1) {
    bitmap = await createImageBitmap(b, {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
      resizeWidth: Math.round(bitmap.width * k),
      resizeHeight: Math.round(bitmap.height * k),
      resizeQuality: 'high',
    });
  }
  const { width: w, height: h } = bitmap;
  const c = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
  c.drawImage(bitmap, 0, 0);
  return { bitmap, w, h, px: c.getImageData(0, 0, w, h).data };
}

/** Asks what a picture from outside should become. Shown by Asked in Draw.tsx. */
export const outside = new Store<{ blob: Blob | null }>({ blob: null });

export async function take(b: Blob) {
  if (!ed.v.open) {
    toast('Open a drawing first.');
    return;
  }
  try {
    const p = await pixels(b, 4096);
    if (
      clip &&
      p.w === clip.piece.box.w &&
      p.h === clip.piece.box.h &&
      colours(clip).every((v, i) => v === p.px[i])
    ) {
      pasteOwn();
      return;
    }
    outside.set({ blob: b });
  } catch {
    toast('This picture could not be read.', true);
  }
}

export async function asReference(b: Blob) {
  const p = await pixels(b, 4096);
  const { w, h } = ed.v.doc;
  const k = Math.min(1, w / p.w, h / p.h);
  const W = p.w * k;
  const H = p.h * k;
  const file = `ref-${newId()}.png`;
  let blob = b;
  if (b.type !== 'image/png' || p.bitmap.width === 4096 || p.bitmap.height === 4096) {
    const c = new OffscreenCanvas(p.w, p.h);
    c.getContext('2d')!.drawImage(p.bitmap, 0, 0);
    blob = await c.convertToBlob({ type: 'image/png' });
  }
  addPicture(file, { bitmap: p.bitmap, blob, sent: false });
  settle();
  const [doc, id] = addLayer(ed.v.doc, ed.v.layer, {
    kind: 'ref',
    ref: { file, x: (w - W) / 2, y: (h - H) / 2, w: W, h: H, dim: 0.5 },
  });
  commit({ doc }, 'Add a reference', '', { layer: id, tool: 'move' });
}

export async function asPaint(b: Blob) {
  const { w, h } = ed.v.doc;
  const l = layerOf(ed.v.doc, ed.v.layer);
  if (l?.kind !== 'paint') {
    change(d => addLayer(d, ed.v.layer)[0], 'New layer');
    choose({
      layer: ed.v.doc.layers[ed.v.doc.layers.findIndex(x => x.id === ed.v.layer) + 1]!.id,
    });
  }
  const p = await pixels(b, Math.max(w, h));
  const to = layerOf(ed.v.doc, ed.v.layer)!;
  const t = table(ed.v.doc, to.pal);
  drop(
    {
      box: { x: Math.round((w - p.w) / 2), y: Math.round((h - p.h) / 2), w: p.w, h: p.h },
      px: indexed(
        p.px,
        nearest(
          t,
          usable(paletteFor(ed.v.doc, to.pal, sharedPalette), ed.v.doc.local[to.pal]).map(s => s.n),
        ),
      ),
    },
    'Paste',
  );
}

export async function onPaste(e: ClipboardEvent) {
  const f = [...(e.clipboardData?.items ?? [])]
    .find(i => i.type.startsWith('image/'))
    ?.getAsFile();
  e.preventDefault();
  if (f && (!clip || clip.out)) {
    await take(f);
  } else if (!pasteOwn() && !f) {
    toast('There is nothing to paste.');
  } else if (f && !clip) {
    await take(f);
  }
}

/** Paste from a menu, where the browser may ask for permission. */
export async function pasteAny() {
  if (clip && !clip.out) {
    pasteOwn();
    return;
  }
  try {
    for (const i of await navigator.clipboard.read()) {
      const t = i.types.find(x => x.startsWith('image/'));
      if (t) {
        await take(await i.getType(t));
        return;
      }
    }
  } catch {
    /* not allowed */
  }
  if (!pasteOwn()) {
    toast('There is nothing to paste. Ctrl+V may work where this button does not.');
  }
}
