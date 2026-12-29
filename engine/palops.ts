// Changes to a palette. Palettes have no lock: every change is a small order that the server carries out in turn, so two people
// can work on one palette. server/palettes.go does the same; engine/fixtures/palette-ops.json holds cases on which both must agree.
import { changeLayer, layerOf, tidy, type Doc } from './doc.ts';
import { convert } from './match.ts';
import { emptyPalette, follow, OWN_FIRST, SHARED, usable, type Hex, type Local, type Palette, type Slot } from './palette.ts';
import { stillMade } from './piece.ts';
import { count, mapped, type Tiles } from './tiles.ts';

export type PalOp =
  | { op: 'set'; n: number; c?: Hex; name?: string }
  | { op: 'add'; c: Hex; name?: string; after?: number }
  | { op: 'drop'; n: number; to: number }
  | { op: 'order'; slots: number[] }
  | { op: 'ramps'; ramps: Palette['ramps'] }
  | { op: 'variant'; id: string; name?: string; over?: Record<number, Hex | null> }
  | { op: 'novariant'; id: string };

const isHex = (c: unknown): c is Hex => typeof c === 'string' && /^#[0-9a-f]{6}$/.test(c);
const must = (ok: unknown, why: string) => {
  if (!ok) throw new Error(why);
};

/** The palette after a change. Throws if the change makes no sense. */
export function applyOp(p: Palette, o: PalOp): Palette {
  const has = (n: number) => p.slots.some(s => s.n === n);
  const here = 'This colour is not in the palette any more.';

  switch (o.op) {
    case 'set': {
      must(has(o.n), here);
      must(o.c === undefined || isHex(o.c), 'That is no colour.');
      return {
        ...p,
        slots: p.slots.map(s => {
          if (s.n !== o.n) return s;
          const r: Slot = { ...s, c: o.c ?? s.c };
          if (o.name !== undefined) {
            if (o.name) r.name = o.name.slice(0, 60);
            else delete r.name;
          }
          return r;
        }),
      };
    }
    case 'add': {
      must(isHex(o.c), 'That is no colour.');
      const n = Math.max(
        p.next || 1,
        ...p.slots.filter(s => s.n <= SHARED).map(s => s.n + 1),
        ...Object.keys(p.gone).map(k => +k + 1),
      );
      must(n <= SHARED, `This palette is full. It holds ${SHARED} colours, deleted ones included.`);
      const s: Slot = o.name ? { n, c: o.c, name: o.name.slice(0, 60) } : { n, c: o.c };
      const i = p.slots.findIndex(x => x.n === o.after);
      return {
        ...p,
        next: n + 1,
        slots: i < 0 ? [...p.slots, s] : [...p.slots.slice(0, i + 1), s, ...p.slots.slice(i + 1)],
      };
    }
    case 'drop': {
      must(has(o.n), here);
      must(has(o.to) && o.to !== o.n, 'Another colour of the palette has to take its place.');
      return {
        ...p,
        slots: p.slots.filter(s => s.n !== o.n),
        gone: { ...p.gone, [o.n]: o.to },
        ramps: p.ramps.map(r => ({ ...r, slots: r.slots.filter(n => n !== o.n) })),
        variants: p.variants.map(v => {
          const over = { ...v.over };
          delete over[o.n];
          return { ...v, over };
        }),
      };
    }
    case 'order': {
      const at = new Map(o.slots.map((n, i) => [n, i]));
      return {
        ...p,
        slots: p.slots
          .map((s, i) => [at.get(s.n) ?? 1000 + i, s] as const)
          .sort((a, b) => a[0] - b[0])
          .map(x => x[1]),
      };
    }
    case 'ramps':
      return {
        ...p,
        ramps: o.ramps.slice(0, 100).map(r => ({
          id: r.id.slice(0, 40),
          name: r.name.slice(0, 60),
          slots: r.slots.filter((n, i, l) => has(n) && l.indexOf(n) === i),
        })),
      };
    case 'variant': {
      must(o.id && Object.values(o.over ?? {}).every(c => c === null || isHex(c)), 'That is no colour.');
      const was = p.variants.find(v => v.id === o.id);
      const over = { ...was?.over };
      must(was || p.variants.length < 50, 'There are too many variants.');
      for (const [k, c] of Object.entries(o.over ?? {})) {
        if (c === null) delete over[+k];
        else if (+k > 0 && +k < 256) over[+k] = c;
      }
      const v = {
        id: o.id.slice(0, 40),
        name: (o.name ?? was?.name ?? 'Variant').slice(0, 60),
        over,
      };
      return {
        ...p,
        variants: was ? p.variants.map(x => (x === was ? v : x)) : [...p.variants, v],
      };
    }
    case 'novariant':
      return { ...p, variants: p.variants.filter(v => v.id !== o.id) };
  }
}

export const applyOps = (p: Palette, l: readonly PalOp[]) => l.reduce(applyOp, p);

/** What takes a change back, or null where that can't be done. */
export function inverse(p: Palette, o: PalOp): PalOp | null {
  switch (o.op) {
    case 'set': {
      const s = p.slots.find(x => x.n === o.n);
      return s
        ? {
          op: 'set',
          n: o.n,
          ...(o.c === undefined ? {} : { c: s.c }),
          ...(o.name === undefined ? {} : { name: s.name ?? '' }),
        }
        : null;
    }
    case 'order':
      return { op: 'order', slots: p.slots.map(s => s.n) };
    case 'ramps':
      return { op: 'ramps', ramps: p.ramps };
    case 'variant': {
      const v = p.variants.find(x => x.id === o.id);
      return v
        ? {
          op: 'variant',
          id: v.id,
          name: v.name,
          over: Object.fromEntries(Object.keys(o.over ?? {}).map(k => [k, v.over[+k] ?? null])),
        }
        : { op: 'novariant', id: o.id };
    }
    case 'novariant': {
      const v = p.variants.find(x => x.id === o.id);
      return v ? { op: 'variant', ...v } : null;
    }
    default:
      return null;
  }
}

// ---- Palettes in a drawing ----
const slots = () => Uint8Array.from({ length: 256 }, (_, i) => i);

/** Every pixel of the layers with this palette through a table. */
export function mapSlots(d: Doc, pal: string, table: Uint8Array): Doc {
  const ids = new Set(
    d.layers
      .filter(l => l.kind === 'paint' && l.pal === pal)
      .flatMap(l => [...Object.values(l.cels), ...(l.set ? ['set:' + l.set] : [])]),
  );
  let cels: Map<string, Tiles> | null = null;
  for (const id of ids) {
    const t = d.cels.get(id);
    if (!t) continue;
    const m = mapped(t, table);
    if (m !== t) (cels ??= new Map(d.cels)).set(id, m);
  }
  return cels ? { ...d, cels } : d;
}

/** Which slots a drawing really uses of a palette, and how many pixels each has. */
export function slotsUsed(d: Doc, pal: string): Float64Array {
  const n = new Float64Array(256);
  const seen = new Set<string>();
  for (const l of d.layers) {
    if (l.kind === 'paint' && l.pal === pal) {
      for (const c of Object.values(l.cels)) {
        if (!seen.has(c)) {
          seen.add(c);
          const t = d.cels.get(c);
          if (t) count(t, n);
        }
      }
    }
  }
  return n;
}

const local = (d: Doc, pal: string, l: Local): Doc => ({ ...d, local: { ...d.local, [pal]: l } });

/** Pixels of deleted colours take the number of the colour that took their place. done says how many deletions a drawing has followed. */
export function followGone(d: Doc, pal: string, p: Palette): Doc {
  const n = Object.keys(p.gone).length;
  const l = d.local[pal] ?? {};
  if (!n || (l.done ?? 0) >= n || !d.layers.some(x => x.pal === pal)) return d;
  const m = slots();
  for (const k of Object.keys(p.gone)) {
    m[+k] = follow(p, +k);
  }
  const over = l.over && Object.fromEntries(Object.entries(l.over).filter(([k]) => p.gone[+k] === undefined));
  return local(stillMade(d, mapSlots(d, pal, m)), pal, { ...l, ...(over ? { over } : {}), done: n });
}

/** A palette of the drawing's own, changed. */
export function changeOwn(d: Doc, pal: string, o: PalOp): Doc {
  const id = pal.slice(4);
  const was = d.own[id];
  if (!was) return d;
  const p = applyOp(was, o);
  const n = { ...d, own: { ...d.own, [id]: p } };
  return o.op === 'drop' ? followGone(n, pal, p) : n;
}

/** Another colour for a shared slot, in this drawing only. null takes it back. */
export function override(d: Doc, pal: string, n: number, c: Hex | null): Doc {
  const l = d.local[pal] ?? {};
  const over = { ...l.over };
  if (c === null) delete over[n];
  else over[n] = c;
  return local(d, pal, { ...l, over });
}

/** Adds a colour to this drawing only. */
export function addExtra(d: Doc, pal: string, c: Hex, name = ''): [Doc, number] {
  const l = d.local[pal] ?? {};
  const extra = l.extra ?? [];
  let n = OWN_FIRST;
  while (extra.some(s => s.n === n)) n++;
  if (n > 255) throw new Error('A drawing can have 32 colours of its own beside a shared palette.');
  return [local(d, pal, { ...l, extra: [...extra, name ? { n, c, name } : { n, c }] }), n];
}

export const setExtra = (d: Doc, pal: string, n: number, q: { c?: Hex; name?: string }): Doc =>
  local(d, pal, {
    ...d.local[pal],
    extra: (d.local[pal]?.extra ?? []).map(s => (s.n === n ? { ...s, ...q } : s)),
  });

export function dropExtra(d: Doc, pal: string, n: number, to: number): Doc {
  const m = slots();
  m[n] = to;
  const l = d.local[pal] ?? {};
  return local(stillMade(d, mapSlots(d, pal, m)), pal, {
    ...l,
    extra: (l.extra ?? []).filter(s => s.n !== n),
  });
}

/** Gives a layer another palette. number: the pixels keep their numbers where the new palette has them; nearest: every colour takes the closest one. */
export function changePalette(
  d: Doc,
  layer: string,
  pal: string,
  how: 'number' | 'nearest',
  from: { p: Palette; t: Uint8Array },
  to: { p: Palette; t: Uint8Array },
): Doc {
  const l = layerOf(d, layer);
  if (!l || l.pal === pal) return d;
  const have = usable(to.p, d.local[pal]).map(s => s.n);
  const near = convert(from.t, to.t, have);
  const m = how === 'nearest' ? near : near.map((v, i) => (have.includes(i) ? i : v));
  const cels = new Map(d.cels);
  for (const c of new Set(Object.values(l.cels))) {
    const t = d.cels.get(c);
    if (t) cels.set(c, mapped(t, m));
  }
  const n = changeLayer({ ...d, cels }, layer, { pal });
  return tidyPalettes(
    tidy(d.local[pal] || !Object.keys(to.p.gone).length ? n : local(n, pal, { done: Object.keys(to.p.gone).length })),
  );
}

/** The same numbers under another name: a palette moved out of the drawing into the project, or the other way round. */
export function renamePalette(d: Doc, from: string, to: string, own?: Palette): Doc {
  const loc = { ...d.local };
  const had = loc[from];
  delete loc[from];
  if (had) loc[to] = had;
  return tidyPalettes({
    ...d,
    local: loc,
    own: own ? { ...d.own, [to.slice(4)]: own } : d.own,
    layers: d.layers.map(l => (l.pal === from ? { ...l, pal: to } : l)),
  });
}

/** A palette as this drawing shows it, overrides and own colours included, for a palette of its own. */
export function flattened(p: Palette, l: Local = {}): Palette {
  return {
    ...p,
    slots: [...p.slots.map(s => ({ ...s, c: l.over?.[s.n] ?? s.c })), ...(l.extra ?? [])],
  };
}

/** Drops what no layer uses any more. */
function tidyPalettes(d: Doc): Doc {
  const used = new Set(d.layers.map(l => l.pal));
  return {
    ...d,
    own: Object.fromEntries(Object.entries(d.own).filter(([k]) => used.has('own:' + k))),
    local: Object.fromEntries(Object.entries(d.local).filter(([k]) => used.has(k))),
  };
}

/** Opens stored palettes whatever they lack. */
export const readPalette = (v: Partial<Palette> | null): Palette => ({ ...emptyPalette(), ...v });
