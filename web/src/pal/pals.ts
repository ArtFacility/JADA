// Shared palettes in this browser. A change shows at once and goes to the server as a small order; changes by others arrive with the
// library. What is shown is always the server's state with our own waiting changes on top.
import { applyOp, inverse, readPalette, type PalOp } from '../../../engine/palops.ts';
import type { Palette } from '../../../engine/palette.ts';
import { api, Offline, Refused, SignedOut, type Item } from '../api.ts';
import { itemOf, lib, oops, putItem } from '../store.ts';
import { shared } from '../draw/state.ts';

interface Book {
  base: Palette;
  rev: number;
  sending: PalOp[];
  waiting: PalOp[];
  timer: number;
  undo: { key: string; ops: PalOp[]; at: number }[];
  busy: Promise<void> | null;
}

const books = new Map<string, Book>();
const loading = new Map<string, Promise<void>>();

const tolerant = (p: Palette, l: PalOp[]) =>
  l.reduce((q, o) => {
    try {
      return applyOp(q, o);
    } catch {
      return q;
    }
  }, p);

const show = (id: string) => {
  const b = books.get(id)!;
  shared.set(v => ({
    pals: {
      ...v.pals,
      [id]: b.sending.length || b.waiting.length ? tolerant(b.base, [...b.sending, ...b.waiting]) : b.base,
    },
  }));
};

function take(id: string, p: Partial<Palette> | null, rev: number) {
  const b = books.get(id);
  if (b && b.rev >= rev) return;
  if (b) {
    b.base = readPalette(p);
    b.rev = rev;
  } else {
    books.set(id, {
      base: readPalette(p),
      rev,
      sending: [],
      waiting: [],
      timer: 0,
      undo: [],
      busy: null,
    });
  }
  show(id);
}

export function load(id: string): Promise<void> {
  const had = loading.get(id);
  if (had) return had;
  const p = api
    .get(id)
    .then(r => take(id, r.doc, r.item.docRev))
    .finally(() => loading.delete(id));
  loading.set(id, p);
  return p;
}

/** Makes sure that these palettes are here, in their newest state. */
export const ensure = (ids: Iterable<string>) =>
  Promise.all(
    [...new Set(ids)]
      .filter(id => id && !id.startsWith('own:'))
      .map(id =>
        load(id).catch(e => {
          if (e instanceof Offline || e instanceof SignedOut) throw e;
          console.warn('palette', id, e);
        }),
      ),
  );

lib.sub(() => {
  for (const i of lib.v.items) {
    if (i.kind === 'palette') {
      const b = books.get(i.id);
      if ((!b || b.rev < i.docRev) && !b?.busy) load(i.id).catch(() => {});
    }
  }
});

const same = (a: PalOp, b: PalOp) =>
  a.op === b.op &&
  (a.op === 'set'
    ? a.n === (b as typeof a).n
    : a.op === 'variant'
      ? a.id === (b as typeof a).id
      : a.op === 'order' || a.op === 'ramps');

const joined = (a: PalOp, b: PalOp): PalOp =>
  a.op === 'variant' && b.op === 'variant'
    ? { ...a, ...b, over: { ...a.over, ...b.over } }
    : ({ ...a, ...b } as PalOp);

/** Changes a shared palette. key: changes with the same key that follow each other are one step of undo. */
export function edit(id: string, o: PalOp, key = '', undoable = true) {
  const b = books.get(id);
  if (!b) return;
  const now = shared.v.pals[id]!;
  applyOp(now, o);
  if (undoable) {
    const i = inverse(now, o);
    const l = b.undo.at(-1);
    if (i && !(key && l?.key === key && Date.now() - l.at < 1500)) {
      b.undo.push({ key, ops: [i], at: Date.now() });
      if (b.undo.length > 200) b.undo.shift();
    } else if (l) {
      l.at = Date.now();
    }
  }
  const at = b.waiting.findIndex(w => same(w, o));
  if (at >= 0 && at === b.waiting.length - 1) b.waiting[at] = joined(b.waiting[at]!, o);
  else b.waiting.push(o);
  show(id);
  b.timer ||= window.setTimeout(() => void flush(id), 120);
}

export const canUndo = (id: string) => !!books.get(id)?.undo.length;

export function undoPalette(id: string) {
  const s = books.get(id)?.undo.pop();
  if (!s) return;
  for (const o of s.ops) {
    try {
      edit(id, o, '', false);
    } catch {
      /* the colour is gone */
    }
  }
}

/** Sends changes. If the server refuses one of several, the others go alone, so that one mistake doesn't take them along. */
async function send(id: string, b: Book) {
  try {
    return await api.palette(id, b.sending);
  } catch (e) {
    if (!(e instanceof Refused) || e.code !== 400 || b.sending.length < 2) throw e;
  }
  let r: Awaited<ReturnType<typeof api.palette>> | null = null;
  let why: unknown;
  while (b.sending.length) {
    try {
      r = await api.palette(id, [b.sending[0]!]);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      why = e;
    }
    b.sending = b.sending.slice(1);
  }
  if (!r) throw why;
  if (why) oops(why);
  return r;
}

export async function flush(id: string): Promise<void> {
  const b = books.get(id);
  if (!b) return load(id);
  clearTimeout(b.timer);
  b.timer = 0;
  if (b.busy) {
    await b.busy;
    if (b.waiting.length) return flush(id);
    return;
  }
  if (!b.waiting.length) return;
  b.sending = b.waiting;
  b.waiting = [];
  b.busy = send(id, b)
    .then(
      r => {
        b.sending = [];
        b.base = readPalette(r.doc);
        b.rev = r.item.docRev;
        show(id);
        putItem(r.item);
      },
      e => {
        if (e instanceof Offline || e instanceof SignedOut) {
          b.waiting = [...b.sending, ...b.waiting];
          b.sending = [];
          b.timer = window.setTimeout(() => void flush(id), 4000);
        } else {
          b.sending = [];
          show(id);
          void load(id).catch(() => {});
          oops(e);
        }
      },
    )
    .finally(() => {
      b.busy = null;
    });
  await b.busy;
  if (b.waiting.length && !b.timer) {
    b.timer = window.setTimeout(() => void flush(id), 60);
  }
}

/** The number comes from the server, because somebody else may add a colour at the same moment. */
export async function addShared(id: string, c: string, name = '', after = 0): Promise<number> {
  await flush(id);
  const r = await api.palette(id, [{ op: 'add', c, ...(name ? { name } : {}), after }]);
  take(id, r.doc, r.item.docRev);
  putItem(r.item);
  return r.made[0]!;
}

export async function dropShared(id: string, n: number, to: number) {
  await flush(id);
  const r = await api.palette(id, [{ op: 'drop', n, to }]);
  take(id, r.doc, r.item.docRev);
  putItem(r.item);
}

export async function createPalette(name: string, project: string, p: Palette): Promise<Item> {
  const i = await api.create({ kind: 'palette', name, project, tags: [], doc: p });
  take(i.id, p, i.docRev);
  putItem(i);
  return i;
}

export const palettesOf = (project: string, items = lib.v.items) =>
  items
    .filter(i => i.kind === 'palette' && !i.deleted)
    .sort((a, b) => +(b.project === project) - +(a.project === project) || a.name.localeCompare(b.name));

export const nameOfPalette = (id: string) =>
  id.startsWith('own:') ? 'Only in this drawing' : itemOf(id)?.name ?? 'A palette that is gone';

addEventListener('pagehide', () => {
  for (const [id, b] of books) {
    if (b.waiting.length) {
      navigator.sendBeacon?.(`api/items/${id}/palette`, JSON.stringify({ ops: b.waiting }));
    }
  }
});
