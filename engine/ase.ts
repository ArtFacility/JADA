// Aseprite files (.ase, .aseprite) in and out, written from the published description of the format
// (github.com/aseprite/aseprite, docs/ase-file-specs.md).
import { speedOf, MAX_HOLD } from './anim.ts';
import { MAX_STILL, newId, setTiles, type Clip, type Doc, type Frame, type Layer } from './doc.ts';
import { deflate, inflate } from './file.ts';
import { nearest } from './match.ts';
import { coloursOf } from './palfile.ts';
import { emptyPalette, hex, rgb, SHARED, tableOf, usable, type Palette } from './palette.ts';
import { joined } from './png.ts';
import { paletteFor, tableFor, type Palettes } from './render.ts';
import { FLIP_X, FLIP_Y, inLine, mapOf, most, NUMBER, placed, setFrom, setOf, stripOf, SWAP, tilePixels } from './tilemap.ts';
import { bounds, EMPTY, read, tilesOf, type Box } from './tiles.ts';

// ---- In ----
class Reader {
  at: number;
  readonly v: DataView;
  readonly b: Uint8Array;

  constructor(b: Uint8Array, at = 0) {
    this.b = b;
    this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    this.at = at;
  }

  byte() {
    return this.v.getUint8(this.at++);
  }

  word() {
    const n = this.v.getUint16(this.at, true);
    this.at += 2;
    return n;
  }

  short() {
    const n = this.v.getInt16(this.at, true);
    this.at += 2;
    return n;
  }

  dword() {
    const n = this.v.getUint32(this.at, true);
    this.at += 4;
    return n;
  }

  skip(n: number) {
    this.at += n;
  }

  text() {
    const n = this.word();
    const t = new TextDecoder().decode(this.b.subarray(this.at, this.at + n));
    this.at += n;
    return t;
  }

  rest(end: number) {
    const r = this.b.subarray(this.at, end);
    this.at = end;
    return r;
  }
}

interface RawCel {
  layer: number;
  frame: number;
  x: number;
  y: number;
  opacity: number;
  z: number;
  link?: number;
  w: number;
  h: number;
  data: Uint8Array;
  map?: { id: number; x: number; y: number; swap: number };
}

interface RawLayer {
  flags: number;
  type: number;
  level: number;
  blend: number;
  opacity: number;
  name: string;
  set: number;
}

interface RawSet {
  id: number;
  flags: number;
  n: number;
  w: number;
  h: number;
  name: string;
  data: Uint8Array | null;
}

/** A file as a drawing with a palette of its own. notes: what of it could not be kept. */
export async function readAse(file: Uint8Array): Promise<{ doc: Doc; notes: string[] }> {
  try {
    return await parse(file);
  } catch (e) {
    if (e instanceof RangeError || e instanceof TypeError) {
      throw new Error('This file is damaged, or it is no Aseprite file.');
    }
    throw e;
  }
}

async function parse(file: Uint8Array): Promise<{ doc: Doc; notes: string[] }> {
  const r = new Reader(file);
  const notes = new Set<string>();
  r.skip(4);
  if (file.length < 128 || r.word() !== 0xa5e0) throw new Error('This is no Aseprite file.');
  const count = r.word();
  const W = r.word();
  const H = r.word();
  const depth = r.word();
  const flags = r.dword();
  const speed = r.word();
  r.skip(8);
  const clear = r.byte();
  if (W < 1 || H < 1 || W > MAX_STILL || H > MAX_STILL) {
    throw new Error(`This file is ${W} × ${H}. The most here is ${MAX_STILL} × ${MAX_STILL}.`);
  }
  if (![8, 16, 32].includes(depth)) {
    throw new Error('This file has a colour depth that is not known here.');
  }
  if (count < 1 || count > 5000) throw new Error('This file has too many frames.');

  const layers: RawLayer[] = [];
  const cels: RawCel[] = [];
  const times: number[] = [];
  const sets: RawSet[] = [];
  const tags: { from: number; to: number; way: number; times: number; name: string }[] = [];
  const colours: { c: string; a: number; name: string }[] = [];
  let modern = false;
  let painted = false;
  r.at = 128;

  for (let f = 0; f < count; f++) {
    const start = r.at;
    const size = r.dword();
    if (r.word() !== 0xf1fa) throw new Error('This file is damaged.');
    const old = r.word();
    times.push(r.word() || speed || 100);
    r.skip(2);
    const chunks = r.dword() || old;
    for (let i = 0; i < chunks; i++) {
      const from = r.at;
      const n = r.dword();
      const type = r.word();
      const end = from + n;
      if (n < 6 || end > file.length) throw new Error('This file is damaged.');
      if (type === 0x2004) {
        const l = { flags: r.word(), type: r.word(), level: r.word(), blend: 0, opacity: 255, name: '', set: 0 };
        r.skip(4);
        l.blend = r.word();
        l.opacity = flags & 1 ? r.byte() : (r.skip(1), 255);
        r.skip(3);
        l.name = r.text();
        if (l.type === 2) l.set = r.dword();
        layers.push(l);
      } else if (type === 0x2005) {
        const c: RawCel = {
          layer: r.word(),
          frame: f,
          x: r.short(),
          y: r.short(),
          opacity: r.byte(),
          z: 0,
          w: 0,
          h: 0,
          data: new Uint8Array(),
        };
        const kind = r.word();
        c.z = r.short();
        r.skip(5);
        if (kind === 1) {
          c.link = r.word();
        } else {
          c.w = r.word();
          c.h = r.word();
          if (kind === 3) {
            if (r.word() !== 32) throw new Error('This file has tiles in a form that is not known here.');
            c.map = { id: r.dword(), x: r.dword(), y: r.dword(), swap: r.dword() };
            r.skip(10);
          }
          c.data = kind === 0 ? r.rest(end) : await inflate(r.rest(end));
          if (kind > 3 || c.data.length < c.w * c.h * (kind === 3 ? 4 : depth / 8)) {
            throw new Error('A picture in this file is damaged.');
          }
        }
        cels.push(c);
      } else if (type === 0x2019) {
        if (f && painted) {
          notes.add('The palette changes between frames. Only the first one is used.');
        } else {
          modern = true;
          const all = r.dword();
          const a = r.dword();
          const b = r.dword();
          r.skip(8);
          while (colours.length < Math.min(all, 256)) {
            colours.push({ c: '#000000', a: 255, name: '' });
          }
          for (let k = a; k <= b; k++) {
            const has = r.word() & 1;
            const c = hex(r.byte(), r.byte(), r.byte());
            const al = r.byte();
            const name = has ? r.text() : '';
            if (k < 256) colours[k] = { c, a: al, name };
          }
        }
      } else if ((type === 4 || type === 0x11) && !modern && !(f && painted)) {
        let k = 0;
        for (let p = r.word(); p > 0; p--) {
          k += r.byte();
          for (let m = r.byte() || 256; m > 0; m--, k++) {
            const s = type === 4 ? 1 : 255 / 63;
            const c = hex(r.byte() * s, r.byte() * s, r.byte() * s);
            while (colours.length < k) colours.push({ c: '#000000', a: 255, name: '' });
            if (k < 256) colours[k] = { c, a: 255, name: '' };
          }
        }
      } else if (type === 0x2018) {
        const m = r.word();
        r.skip(8);
        for (let k = 0; k < m; k++) {
          const t = { from: r.word(), to: r.word(), way: r.byte(), times: r.word(), name: '' };
          r.skip(10);
          t.name = r.text();
          tags.push(t);
        }
      } else if (type === 0x2023) {
        const s: RawSet = {
          id: r.dword(),
          flags: r.dword(),
          n: r.dword(),
          w: r.word(),
          h: r.word(),
          name: '',
          data: null,
        };
        r.skip(16);
        s.name = r.text();
        if (s.flags & 1) r.skip(8);
        if (s.flags & 2) {
          const m = r.dword();
          s.data = await inflate(r.b.subarray(r.at, r.at + m));
          if (s.data.length < s.w * s.h * s.n * depth / 8) {
            throw new Error('A tileset in this file is damaged.');
          }
        } else {
          notes.add(`The tileset "${s.name}" is in another file, so its tiles are missing.`);
        }
        sets.push(s);
      } else if (type === 0x2022) {
        notes.add('Slices are left out.');
      }
      r.at = end;
    }
    r.at = Math.max(r.at, start + size);
    painted = true;
  }

  // Colours: an index keeps its number where that is possible, so a palette of another program stays recognisable.
  const p: Palette = emptyPalette();
  const back = layers.findIndex(l => l.flags & 8);
  const pictures = [
    ...cels.filter(c => !c.map && c.link === undefined).map(c => ({ data: c.data, back: c.layer === back })),
    ...sets.flatMap(s => (s.data ? [{ data: s.data, back: false }] : [])),
  ];
  let slot: (d: Uint8Array, back: boolean) => Uint8Array;
  if (depth === 8) {
    const used = new Uint8Array(256);
    let under = false;
    for (const c of pictures) {
      for (const v of c.data) {
        used[v] = 1;
        if (c.back && v === clear) under = true;
      }
    }
    used[clear] = 0;
    const to = new Uint8Array(256);
    const free = () => {
      for (let n = 1; n <= SHARED; n++) {
        if (!p.slots.some(s => s.n === n)) return n;
      }
      return 0;
    };
    const few = colours.length <= SHARED;
    const add = (i: number, n: number) => {
      const c = colours[i] ?? { c: '#000000', name: '' };
      p.slots.push({ n, c: c.c, ...(c.name ? { name: c.name } : {}) });
      return n;
    };
    for (let i = 1; i <= SHARED; i++) {
      if (i !== clear && (used[i] || (i < colours.length && few))) to[i] = add(i, i);
    }
    for (const i of [0, ...Array.from({ length: 32 }, (_, k) => 224 + k)]) {
      if (i !== clear && used[i]) {
        const n = free();
        if (n) {
          to[i] = add(i, n);
        } else {
          notes.add(`More than ${SHARED} colours: the last ones became the closest others.`);
          to[i] = nearest(tableOf(p), p.slots.map(s => s.n))(...rgb(colours[i]?.c ?? '#000000'));
        }
      }
    }
    const low = to.slice();
    if (under) {
      const n = free();
      low[clear] = n ? add(clear, n) : 1;
    }
    if (colours.some((c, i) => i !== clear && used[i] && c.a < 255)) {
      notes.add('Half transparent colours became solid.');
    }
    p.slots.sort((a, b) => a.n - b.n);
    slot = (d, back) => {
      const m = back ? low : to;
      const o = new Uint8Array(d.length);
      for (let i = 0; i < d.length; i++) o[i] = m[d[i]!]!;
      return o;
    };
  } else {
    const wide = (d: Uint8Array) => {
      if (depth === 32) return d;
      const o = new Uint8Array(d.length * 2);
      for (let i = 0; i < d.length; i += 2) {
        o[i * 2] = o[i * 2 + 1] = o[i * 2 + 2] = d[i]!;
        o[i * 2 + 3] = d[i + 1]!;
      }
      return o;
    };
    const all = pictures.map(c => wide(c.data));
    const seen = new Set<number>();
    let half = false;
    for (const d of all) {
      for (let i = 0; i + 3 < d.length; i += 4) {
        const a = d[i + 3]!;
        if (a && a < 255) half = true;
        if (a > 127) seen.add(d[i]! << 16 | d[i + 1]! << 8 | d[i + 2]!);
      }
    }
    if (half) notes.add('Half transparent pixels became solid or clear.');
    const of = (c: string) => parseInt(c.slice(1), 16);
    const given = depth === 32
      ? [...new Map(colours.filter(c => c.a > 127).map(c => [c.c, c])).values()]
      : [];
    const missing = [...seen].filter(n => !given.some(c => of(c.c) === n)).sort((a, b) => a - b);
    let list = given;
    if (given.length + missing.length > SHARED) list = given.filter(c => seen.has(of(c.c)));
    const exact = list.length + missing.length <= SHARED;
    if (exact) {
      for (const n of missing) {
        list = [...list, { c: '#' + n.toString(16).padStart(6, '0'), a: 255, name: '' }];
      }
    } else {
      notes.add(`The ${seen.size} colours became ${SHARED}: similar ones were put together.`);
      list = coloursOf(joined(all.filter(d => d.length)), SHARED).map(c => ({ c, a: 255, name: '' }));
    }
    for (const c of list) {
      p.slots.push({ n: p.slots.length + 1, c: c.c, ...(c.name ? { name: c.name } : {}) });
    }
    const near = exact ? null : nearest(tableOf(p), p.slots.map(s => s.n));
    const known = new Map<number, number>(p.slots.map(s => [of(s.c), s.n] as const).reverse());
    slot = raw => {
      const d = wide(raw);
      const o = new Uint8Array(d.length >> 2);
      for (let i = 0, q = 0; i < o.length; i++, q += 4) {
        if (d[q + 3]! > 127) {
          const k = d[q]! << 16 | d[q + 1]! << 8 | d[q + 2]!;
          let n = known.get(k);
          if (n === undefined) {
            n = near!(d[q]!, d[q + 1]!, d[q + 2]!);
            known.set(k, n);
          }
          o[i] = n;
        }
      }
      return o;
    };
  }
  p.next = Math.max(0, ...p.slots.map(s => s.n)) + 1;
  const own = newId();
  const pal = 'own:' + own;

  // Time: the slowest speed at which every frame lasts a whole number of steps.
  const miss = (f: number) =>
    Math.max(
      ...times.map(
        t => Math.abs(Math.min(MAX_HOLD, Math.max(1, Math.round(t * f / 1000))) * 1000 / f - t) / t,
      ),
    );
  const speeds = Array.from({ length: 60 }, (_, i) => i + 1);
  const fps = speeds.find(f => miss(f) <= 0.02) ?? speeds.reduce((a, b) => (miss(b) < miss(a) - 1e-9 ? b : a));
  if (miss(fps) > 0.1) notes.add('Some frames last a little longer or shorter than before.');
  const frames: Frame[] = times.map(t => ({
    id: newId(),
    hold: Math.min(MAX_HOLD, Math.max(1, Math.round(t * fps / 1000))),
  }));
  const clips: Clip[] = [];
  const taken = new Set<number>();
  for (const t of tags) {
    const span = Array.from({ length: Math.max(0, Math.min(count - 1, t.to) - t.from + 1) }, (_, i) => t.from + i);
    if (!span.length) continue;
    if (span.some(i => taken.has(i))) {
      notes.add(`The tag "${t.name}" shares frames with another one and was left out.`);
      continue;
    }
    for (const i of span) taken.add(i);
    if (t.way & 1) notes.add(`The tag "${t.name}" plays backwards. Here it plays forwards.`);
    clips.push({
      id: newId(),
      name: t.name || 'Clip',
      from: frames[span[0]!]!.id,
      to: frames[span.at(-1)!]!.id,
      fps,
      loop: t.way > 1 ? 'pingpong' : t.times === 1 ? 'once' : 'loop',
    });
  }

  // Layers. Groups are folded into the names.
  const out: { raw: number; l: Layer }[] = [];
  const path: { name: string; shown: boolean }[] = [];
  layers.forEach((l, raw) => {
    path.length = Math.min(path.length, l.level);
    const shown = !!(l.flags & 1) && path.every(g => g.shown);
    const full = [...path.map(g => g.name), l.name].join(' / ');
    if (l.type === 1) {
      path.push({ name: l.name, shown: !!(l.flags & 1) });
      notes.add('Groups were opened: their layers have the name of the group in front.');
      return;
    }
    if (l.flags & 64) {
      notes.add(`The reference layer "${l.name}" was left out.`);
      return;
    }
    if (l.blend) notes.add(`"${l.name}" mixes its colours with those below. Here it covers them.`);
    if (l.opacity < 255) notes.add(`"${l.name}" is half transparent there. Here it is solid.`);
    out.push({
      raw,
      l: {
        id: newId(),
        name: full.slice(0, 80) || 'Layer',
        kind: 'paint',
        pal,
        cels: {},
        ...(shown ? {} : { hidden: true }),
        ...(l.flags & 2 ? {} : { locked: true }),
      },
    });
  });
  if (!out.length) {
    out.push({ raw: -1, l: { id: newId(), name: 'Layer 1', kind: 'paint', pal, cels: {} } });
  }
  let doc: Doc = {
    version: 1,
    w: W,
    h: H,
    mode: 'pixel',
    layers: out.map(o => o.l),
    frames,
    clips,
    fps,
    cels: new Map(),
    local: {},
    own: { [own]: p },
    sets: {},
    maps: {},
  };

  const kept = new Map<number, { id: string; tiles: Uint8Array[]; zero: number }>();
  for (const s of sets) {
    if (!s.data || !layers.some(l => l.type === 2 && l.set === s.id)) continue;
    const px = slot(s.data, false);
    const n = s.w * s.h;
    const zero = s.flags & 4 ? 0 : 1;
    const tiles = Array.from({ length: s.n }, (_, i) => px.slice(i * n, (i + 1) * n));
    if (!zero) tiles.shift();
    const id = newId();
    const fits = s.w > 0 && s.w <= 256 && s.h <= 256 && tiles.length <= most(s);
    kept.set(s.id, { id: fits ? id : '', tiles, zero });
    if (!fits) {
      notes.add(`The tileset "${s.name}" is too big for tiles here. Its layers became ordinary ones.`);
      continue;
    }
    const m = setFrom(tiles, { id, name: s.name || 'Tiles', w: s.w, h: s.h, pal });
    doc = { ...doc, sets: { ...doc.sets, [id]: m.set }, cels: new Map(doc.cels).set(stripOf(id), m.strip) };
  }

  for (const o of out) {
    const raw = layers[o.raw];
    const set = raw?.type === 2 ? sets.find(s => s.id === raw.set) : undefined;
    const has = set && kept.get(set.id);
    if (has?.id) {
      doc = { ...doc, layers: doc.layers.map(l => (l.id === o.l.id ? { ...l, set: has.id } : l)) };
    }
    for (const c of cels.filter(c => c.layer === o.raw).sort((a, b) => a.frame - b.frame)) {
      if (c.z) notes.add('The order of layers that changes from frame to frame was left out.');
      if (c.opacity < 255) notes.add('Half transparent cels became solid.');
      const f = frames[c.frame]!.id;
      if (c.link !== undefined) {
        const id = doc.layers.find(l => l.id === o.l.id)!.cels[frames[c.link]?.id ?? ''];
        if (id) {
          doc = {
            ...doc,
            layers: doc.layers.map(l => (l.id === o.l.id ? { ...l, cels: { ...l.cels, [f]: id } } : l)),
          };
        }
        continue;
      }
      if (!c.map) {
        doc = setTiles(
          doc,
          o.l.id,
          f,
          tilesOf(slot(c.data, o.raw === back), { x: c.x, y: c.y, w: c.w, h: c.h }, W, H),
        );
        continue;
      }
      if (!set || !has) continue;
      const v = new DataView(c.data.buffer, c.data.byteOffset, c.data.byteLength);
      const cells: [number, number, number][] = [];
      const shift = Math.log2((c.map.id & -c.map.id) >>> 0) || 0;
      for (let y = 0; y < c.h; y++) {
        for (let x = 0; x < c.w; x++) {
          const t = v.getUint32((y * c.w + x) * 4, true);
          if (t === 0xffffffff) continue;
          const n = ((t & c.map.id) >>> shift) + has.zero;
          if (n && n <= has.tiles.length && n <= NUMBER) {
            cells.push([
              x,
              y,
              n | (t & c.map.x ? FLIP_X : 0) | (t & c.map.y ? FLIP_Y : 0) | (t & c.map.swap ? SWAP : 0),
            ]);
          }
        }
      }
      if (has.id && c.x % set.w === 0 && c.y % set.h === 0) {
        doc = placed(doc, o.l.id, f, cells.map(([x, y, t]) => [x + c.x / set.w, y + c.y / set.h, t]));
        if (!doc.layers.find(l => l.id === o.l.id)!.cels[f]) doc = setTiles(doc, o.l.id, f, new Map());
        continue;
      }
      const big: Doc = {
        ...doc,
        w: c.w * set.w,
        h: c.h * set.h,
        layers: [{ ...o.l, set: 't', cels: {} }],
        sets: { t: { id: 't', name: '', w: set.w, h: set.h, pal, next: has.tiles.length + 1, tiles: [] } },
        maps: {},
        cels: new Map([[stripOf('t'), setFrom(has.tiles, { id: 't', name: '', w: set.w, h: set.h, pal }).strip]]),
      };
      const drawn = placed(big, o.l.id, f, cells);
      const t = drawn.cels.get(drawn.layers[0]!.cels[f] ?? '') ?? EMPTY;
      doc = setTiles(
        doc,
        o.l.id,
        f,
        tilesOf(read(t, { x: 0, y: 0, w: big.w, h: big.h }), { x: c.x, y: c.y, w: big.w, h: big.h }, W, H),
      );
      if (has.id) notes.add(`"${o.l.name}" does not lie on the grid of its tiles. It was cut into tiles again.`);
    }
  }
  if (Object.keys(doc.sets!).length) {
    doc = inLine({ ...doc, cels: new Map(), maps: {} }, doc, false);
  } else {
    const { sets: _, maps: __, ...rest } = doc;
    doc = rest;
  }
  return { doc, notes: [...notes] };
}

// ---- Out ----
class Writer {
  private readonly l: Uint8Array[] = [];
  n = 0;

  add(b: Uint8Array) {
    this.l.push(b);
    this.n += b.length;
    return this;
  }

  int(v: number, size: 1 | 2 | 4) {
    const b = new Uint8Array(size);
    for (let i = 0; i < size; i++) b[i] = v >> i * 8;
    return this.add(b);
  }

  byte(...v: number[]) {
    return this.add(Uint8Array.from(v));
  }

  word(...v: number[]) {
    for (const x of v) this.int(x, 2);
    return this;
  }

  dword(...v: number[]) {
    for (const x of v) this.int(x | 0, 4);
    return this;
  }

  zero(n: number) {
    return this.add(new Uint8Array(n));
  }

  text(t: string) {
    const b = new TextEncoder().encode(t);
    return this.word(b.length).add(b);
  }

  done() {
    return joined(this.l);
  }
}

const chunkOf = (type: number, w: Writer) =>
  new Writer().dword(w.n + 6).word(type).add(w.done()).done();

/** Can the file hold slot numbers, or must it hold colours? That needs one palette for all layers. */
export const oneBook = (d: Doc) =>
  new Set(d.layers.filter(l => l.kind === 'paint').map(l => l.pal)).size === 1;

export async function writeAse(
  d: Doc,
  shared: Palettes,
  o: { full?: boolean; variant?: string } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const layers = d.layers.filter(l => l.kind === 'paint');
  const full = !!o.full || !oneBook(d);
  const bpp = full ? 4 : 1;
  const tables = new Map(layers.map(l => [l.id, tableFor(d, l, shared, o.variant)]));
  const as = (px: Uint8Array, l: Layer) => {
    if (!full) return px;
    const t = new Uint32Array(tables.get(l.id)!.buffer);
    const n = new Uint32Array(px.length);
    for (let i = 0; i < px.length; i++) n[i] = px[i] ? t[px[i]!]! : 0;
    return new Uint8Array(n.buffer);
  };
  const first: Uint8Array[] = [chunkOf(0x2007, new Writer().word(1, 0).dword(0).zero(8))];
  const list = new Map<number, { c: string; name: string }>();
  for (const l of layers) {
    const t = tables.get(l.id)!;
    for (const s of usable(paletteFor(d, l.pal, shared), d.local[l.pal])) {
      const c = hex(t[s.n * 4]!, t[s.n * 4 + 1]!, t[s.n * 4 + 2]!);
      const n = full ? list.size + 1 : s.n;
      if (n < 256 && !(full && [...list.values()].some(x => x.c === c))) {
        list.set(n, { c, name: s.name ?? '' });
      }
    }
  }
  const last = Math.max(0, ...list.keys());
  const pal = new Writer().dword(last + 1, 0, last).zero(8);
  for (let n = 0; n <= last; n++) {
    const s = list.get(n);
    pal.word(s?.name ? 1 : 0).byte(...rgb(s?.c ?? '#000000'), n ? 255 : 0);
    if (s?.name) pal.text(s.name);
  }
  first.push(chunkOf(0x2019, pal));
  const sets = [...new Set(layers.flatMap(l => (l.set && d.sets?.[l.set] ? [l.set] : [])))].map(
    id => d.sets![id]!,
  );
  for (const [i, s] of sets.entries()) {
    const user = layers.find(l => l.set === s.id)!;
    const z = await deflate(
      joined(Array.from({ length: s.next }, (_, n) => as(n ? tilePixels(d, s, n) : new Uint8Array(s.w * s.h), user))),
    );
    first.push(
      chunkOf(
        0x2023,
        new Writer().dword(i, 2 | 4, s.next).word(s.w, s.h, 1).zero(14).text(s.name).dword(z.length).add(z),
      ),
    );
  }
  for (const l of layers) {
    const t = l.set && d.sets?.[l.set];
    first.push(
      chunkOf(
        0x2004,
        new Writer()
          .word((l.hidden ? 0 : 1) | (l.locked ? 0 : 2), t ? 2 : 0, 0, 0, 0, 0)
          .byte(255)
          .zero(3)
          .text(l.name)
          .add(t ? new Writer().dword(sets.indexOf(t)).done() : new Uint8Array()),
      ),
    );
  }
  if (d.clips.length) {
    const w = new Writer().word(d.clips.length).zero(8);
    for (const c of d.clips) {
      w.word(
        d.frames.findIndex(f => f.id === c.from),
        d.frames.findIndex(f => f.id === c.to),
      )
        .byte(c.loop === 'pingpong' ? 2 : 0)
        .word(c.loop === 'once' ? 1 : 0)
        .zero(6)
        .byte(0, 0, 0, 0)
        .text(c.name);
    }
    first.push(chunkOf(0x2018, w));
  }
  const body: Uint8Array[] = [];
  const times: number[] = [];
  for (const [i, f] of d.frames.entries()) {
    const chunks = i ? [] : first;
    for (const [n, l] of layers.entries()) {
      const c = l.cels[f.id];
      const t = c && d.cels.get(c);
      if (!c || !t) continue;
      const before = d.frames.findIndex(g => l.cels[g.id] === c);
      const s = setOf(d, l.id);
      const m = mapOf(d, l.id, f.id);
      const head = (b: { x: number; y: number }, kind: number) =>
        new Writer().word(n, b.x, b.y).byte(255).word(kind, 0).zero(5);
      if (before < i && (s ? !!m : !!bounds(t))) {
        chunks.push(chunkOf(0x2005, head({ x: 0, y: 0 }, 1).word(before)));
        continue;
      }
      if (s && m) {
        const at = new Uint32Array(m.at.length);
        m.at.forEach((v, k) => {
          at[k] =
            ((v & NUMBER) |
              (v & FLIP_X ? 0x80000000 : 0) |
              (v & FLIP_Y ? 0x40000000 : 0) |
              (v & SWAP ? 0x20000000 : 0)) >>>
            0;
        });
        chunks.push(
          chunkOf(
            0x2005,
            head({ x: 0, y: 0 }, 3)
              .word(m.w, m.h, 32)
              .dword(0x1fffffff, 0x80000000, 0x40000000, 0x20000000)
              .zero(10)
              .add(await deflate(new Uint8Array(at.buffer))),
          ),
        );
        continue;
      }
      const b: Box | null = bounds(t);
      if (b) {
        chunks.push(chunkOf(0x2005, head(b, 2).word(b.w, b.h).add(await deflate(as(read(t, b), l)))));
      }
    }
    const data = joined(chunks);
    const ms = Math.min(65535, Math.round(1000 * f.hold / speedOf(d, f.id)));
    times.push(ms);
    body.push(
      new Writer()
        .dword(data.length + 16)
        .word(0xf1fa, Math.min(0xffff, chunks.length), ms)
        .zero(2)
        .dword(chunks.length)
        .add(data)
        .done(),
    );
  }
  const all = joined(body);
  return new Writer()
    .dword(all.length + 128)
    .word(0xa5e0, d.frames.length, d.w, d.h, bpp * 8)
    .dword(1)
    .word(times[0]!)
    .zero(8)
    .byte(0, 0, 0, 0)
    .word(last + 1)
    .byte(1, 1)
    .word(0, 0, sets[0]?.w ?? 16, sets[0]?.h ?? 16)
    .zero(84)
    .add(all)
    .done();
}
