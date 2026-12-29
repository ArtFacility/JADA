// The open drawing and the server: opening, saving by itself, the lock, and what happens when something goes wrong.
// Nothing drawn may get lost: every change goes into this browser first and stays there until the server has it.
import { encodeDoc } from '../../../engine/file.ts';
import { newDoc, type Doc, type Mode } from '../../../engine/doc.ts';
import type { Palette } from '../../../engine/palette.ts';
import { api, drafts, kept, Offline, Refused, SignedOut, fileUrl, type Item } from '../api.ts';
import { go, itemOf, lib, mayEdit, oops, putItem, refresh, toast, unmake } from '../store.ts';
import { confirmed } from '../ui.tsx';
import { Store } from '../tiny.ts';
import { addPicture, pictures } from './clip.ts';
import { followGone } from '../../../engine/palops.ts';
import { follow } from '../../../engine/palette.ts';
import { clearRemoteTiles, setLiveBaseline, startWatching, stopWatching, syncPainter } from './liveWatch.ts';
import { live, rest, settle } from './session.ts';
import { filled } from './bucket.ts';
import { commit, ed, history, open, shared, sharedPalette } from './state.ts';
import { before, tab } from './tab.ts';
import { fetchDoc, holes, sendTiles } from './tileSync.ts';
import {
  clearDraft,
  hasOpenDraft,
  restoreDraft,
  scheduleDraft,
  waiting as waitingDrafts,
  writeDraft,
  type DraftContext,
} from './drafts.ts';

export { tab };
export { fetchDoc, holes };

/** trouble: the server answers, but could not save. */
export type Save = 'saved' | 'dirty' | 'saving' | 'offline' | 'signedout' | 'full' | 'trouble' | 'look';

export const file = new Store({
  item: null as Item | null,
  save: 'saved' as Save,
  /** what the server said when it could not save */
  why: '',
  /** whether this browser could keep what is not saved */
  kept: true,
  /** something to know about this drawing, until it is read */
  note: '',
  at: 0,
  /** who has the lock, while we only look */
  by: '',
  since: '',
  loading: '',
});

/** Tiles the server has of the open drawing. */
let have = new Set<string>();

const isExpectedNetErr = (e: unknown) =>
  e instanceof Offline || e instanceof SignedOut || e instanceof Refused;

const quietUnlock = (id: string) =>
  api.unlock(id, tab).catch(e => {
    if (!isExpectedNetErr(e)) console.warn('unlock', e);
  });

// ---- Saving ----
let changes = 0;
let since = 0;
let timer = 0;
let busy: Promise<void> | null = null;
let quiet = false;
let seen: Doc | null = null;

const silently = (f: () => void) => {
  quiet = true;
  try {
    f();
    seen = ed.v.doc;
  } finally {
    quiet = false;
  }
};

function syncLive(baseline?: Doc) {
  const item = file.v.item;
  const lookingNow = !!ed.v.look;
  if (baseline) setLiveBaseline(baseline);
  syncPainter(item?.id ?? '', tab, lookingNow, baseline ?? (item ? ed.v.doc : null));
  if (item && lookingNow) {
    startWatching(item.id, {
      onSaved: (rev, seqAtSave) => {
        if (file.v.item?.id === item.id && rev > file.v.item.docRev) {
          void again(item.id, false).then(() => clearRemoteTiles(seqAtSave));
        } else {
          clearRemoteTiles(seqAtSave);
        }
      },
      onLock: lock => {
        if (file.v.item?.id !== item.id) return;
        if (!lock && mayEdit(item.project)) {
          void renew();
        } else if (lock) {
          const by = DRAWS(lock);
          file.set({ by, since: lock.since ?? '' });
          ed.set({ look: looking(by) });
        } else {
          file.set({ by: '', since: '' });
        }
      },
    });
  } else {
    stopWatching();
  }
}

const draftCtx: DraftContext = {
  item: () => file.v.item,
  save: () => file.v.save,
  doc: () => ed.v.doc,
  have: () => have,
  changes: () => changes,
  pics: () => pictures.v.map,
  onKept: kept => {
    if (file.v.kept !== kept) file.set({ kept });
  },
  onAsCopy: (item, why) => asCopy(item, why),
  onOpen: (doc, keepView) => open(doc, keepView),
  silently: f => silently(f),
};

ed.sub(() => {
  const d = ed.v.doc;
  if (d === seen) return;
  seen = d;
  if (quiet || !file.v.item || ed.v.look) return;
  changes++;
  since ||= Date.now();
  if (['saved', 'dirty'].includes(file.v.save)) file.set({ save: 'dirty' });
  scheduleDraft(draftCtx);
  clearTimeout(timer);
  timer = window.setTimeout(
    () => void saveNow(),
    Math.max(0, Math.min(2000, since + 12000 - Date.now())),
  );
});

/** A colour was deleted, here or by somebody else: the pixels take the number of the one in its place, in every step of undo too. */
const followed = (d: Doc) =>
  [...new Set(d.layers.map(l => l.pal))].reduce((q, id) => {
    const p = !id.startsWith('own:') && sharedPalette(id);
    return p ? followGone(q, id, p) : q;
  }, d);

let following = false;
let lastFollowed: Doc | null = null;

function followOpen() {
  if (following || !ed.v.open) return;
  const cur = ed.v.doc;
  if (cur === lastFollowed) return;
  following = true;
  try {
    if (followed(cur) === cur) {
      lastFollowed = cur;
      return;
    }
    settle();
    if (live.painter) return;
    history.replace(s => ({ ...s, doc: followed(s.doc) }));
    const doc = history.now.doc;
    lastFollowed = doc;
    const p = doc.layers.map(l => sharedPalette(l.pal)).find(x => x);
    ed.set(v => ({
      doc,
      slot: p ? follow(p, v.slot) : v.slot,
      slot2: p ? follow(p, v.slot2) : v.slot2,
      over: p ? [...new Set(v.over.map(n => follow(p, n)))] : v.over,
    }));
  } finally {
    following = false;
  }
}

ed.sub(followOpen);
shared.sub(() => {
  lastFollowed = null;
  followOpen();
});

export const facts = (d: Doc) => ({
  w: d.w,
  h: d.h,
  frames: d.frames.length,
  mode: d.mode,
  ...(d.ui ? { ui: d.ui.kind } : {}),
  pals: [...new Set(d.layers.map(l => l.pal).filter(p => p && !p.startsWith('own:')))],
});

/** Saves if there is anything to save. Never throws; the top bar says how it went. */
export async function saveNow(): Promise<void> {
  clearTimeout(timer);
  if (busy) {
    await busy;
    if (file.v.save === 'saved') return;
  }
  const i = file.v.item;
  if (!i || ed.v.look || file.v.save === 'saved') return;
  busy = save(i).finally(() => {
    busy = null;
  });
  await busy;
}

/** What was on its way when the answer got lost. If the server has exactly that, nobody else changed the drawing. */
let unsure: { id: string; text: string } | null = null;
let told = false;

async function save(i: Item, again = false): Promise<void> {
  const n = changes;
  const doc = ed.v.doc;
  since = 0;
  file.set({ save: 'saving' });
  let sent = '';
  try {
    const { file: f, tiles } = await encodeDoc(doc);
    await sendTiles(i.id, tiles, have);
    await sendPictures(i.id, doc);
    sent = JSON.stringify(f);
    const next = await api.save(i.id, { rev: i.docRev, doc: f, data: facts(doc), tab } as never);
    unsure = null;
    told = false;
    putItem(next);
    if (file.v.item?.id !== i.id) return;
    file.set({
      item: { ...next },
      save: n === changes ? 'saved' : 'dirty',
      at: Date.now(),
    });
    setLiveBaseline(doc);
    if (n === changes) {
      await clearDraft(i.id, () => n === changes);
    } else {
      timer = window.setTimeout(() => void saveNow(), 2000);
    }
  } catch (e) {
    if (file.v.item?.id !== i.id) return;
    if (sent && !(e instanceof Refused)) unsure = { id: i.id, text: sent };
    const later = (save: Save, ms: number, why = '') => {
      file.set({ save, why });
      clearTimeout(timer);
      timer = window.setTimeout(() => void saveNow(), ms);
    };
    if (e instanceof SignedOut) later('signedout', 15000);
    else if (e instanceof Offline) later('offline', 5000);
    else if (e instanceof Refused && e.code === 409 && !again && (await mine(i.id))) {
      await save(file.v.item!, true);
    } else if (e instanceof Refused && (e.code === 409 || e.code === 423)) {
      await asCopy(
        i,
        e.code === 423
          ? 'Somebody else has this drawing now.'
          : 'Somebody else changed this drawing in the meantime.',
      );
    } else if (e instanceof Refused && e.code === 404) {
      await asCopy(i, 'This drawing is in the bin.');
    } else if (e instanceof Refused && e.code === 507) {
      later('full', 30000, e.message);
      if (!told) {
        toast(
          `${e.message[0]!.toUpperCase()}${e.message.slice(1)}. Your work stays in this browser until then.`,
          true,
        );
      }
      told = true;
    } else if (e instanceof Refused && e.code === 400 && !again) {
      have = new Set();
      await save(i, true);
    } else {
      console.warn(e);
      later('trouble', 15000, (e as Error).message);
    }
  }
}

async function mine(id: string): Promise<boolean> {
  const u = unsure;
  unsure = null;
  if (u?.id !== id) return false;
  try {
    const r = await api.get(id);
    if (JSON.stringify(r.doc) !== u.text || file.v.item?.id !== id) return false;
    file.set({ item: r.item });
    return true;
  } catch {
    return false;
  }
}

async function sendPictures(id: string, d: Doc) {
  for (const l of d.layers) {
    const p = l.ref && pictures.v.map.get(l.ref.file);
    if (p && !p.sent) {
      const i = await api.file(id, l.ref!.file, p.blob);
      p.sent = true;
      putItem(i);
      if (file.v.item?.id === id) {
        file.set(v => ({ item: { ...v.item!, files: i.files } }));
      }
    }
  }
}

/** What cannot go into the drawing any more becomes a drawing of its own. We go on in the copy. After a failure the next try goes on with the same one. */
let copied: { of: string; copy: Item } | null = null;

async function asCopy(i: Item, why: string) {
  try {
    const doc = ed.v.doc;
    const n = changes;
    if (copied?.of !== i.id) {
      copied = {
        of: i.id,
        copy: await api.create({
          kind: 'drawing',
          name: i.name + ' (my copy)',
          project: i.project,
          tags: i.tags,
        }),
      };
    }
    const c = copied.copy;
    const all = new Set<string>();
    const { file: f, tiles } = await encodeDoc(doc);
    await sendTiles(c.id, tiles, all);
    for (const [, p] of pictures.v.map) p.sent = false;
    await sendPictures(c.id, doc);
    const rev = (await api.get(c.id)).item.docRev;
    const next = await api.save(c.id, { rev, doc: f, data: facts(doc), tab } as never);
    copied = null;
    await clearDraft(i.id, undefined, n === changes);
    have = all;
    putItem(next);
    file.set({
      item: next,
      save: n === changes ? 'saved' : 'dirty',
      at: Date.now(),
      by: '',
    });
    ed.set({ look: '' });
    syncLive(doc);
    toast(`${why} Your version is kept as "${next.name}", and you are in it now.`, true);
    void refresh().catch(() => {});
    if (n !== changes) timer = window.setTimeout(() => void saveNow(), 500);
  } catch (e) {
    if (e instanceof Refused && e.code === 404) copied = null;
    const m = (e as Error).message;
    file.set(
      e instanceof SignedOut
        ? { save: 'signedout' }
        : e instanceof Offline
          ? { save: 'offline' }
          : { save: e instanceof Refused && e.code === 507 ? 'full' : 'trouble', why: m },
    );
    timer = window.setTimeout(() => void saveNow(), 8000);
  }
}

// ---- Opening ----
export const DRAWS = (l: { name?: string; who?: string } | undefined) =>
  l && l.who === lib.v.me.id ? 'You, in another tab or browser,' : l?.name || 'Somebody';

const LAST = kept('jada-last');

const looking = (by: string) =>
  `${by} ${by.startsWith('You') ? 'have' : 'has'} this drawing open. You can look, not change it.`;

async function loadPictures(i: Item, d: Doc) {
  for (const l of d.layers) {
    if (l.ref && !pictures.v.map.has(l.ref.file)) {
      const f = i.files.find(x => x.name === l.ref!.file);
      if (!f) continue;
      try {
        const blob = await (await fetch(fileUrl(i, f))).blob();
        addPicture(f.name, { blob, bitmap: await createImageBitmap(blob), sent: true });
      } catch {
        toast('A reference picture could not be loaded.', true);
      }
    }
  }
}

export async function openDrawing(id: string): Promise<boolean> {
  let locked = false;
  if (file.v.item?.id === id && ed.v.open) {
    go('draw');
    return true;
  }
  if (!(await leave())) return false;
  const name = itemOf(id)?.name ?? 'the drawing';
  file.set({ loading: `Opening ${name}` });
  go('draw');
  try {
    let by = '';
    let since = '';
    const may = mayEdit(itemOf(id)?.project ?? '');
    if (may) {
      try {
        await api.lock(id, tab, await before, true);
        locked = true;
      } catch (e) {
        if (!(e instanceof Refused) || e.code !== 423) throw e;
        by = DRAWS(e.answer?.lock);
        since = e.answer?.lock?.since ?? '';
      }
    }
    const { item, doc, names, lost, healed } = await fetchDoc(id, 0, p =>
      file.set({ loading: `Opening ${name}, ${Math.round(p * 100)}%` }),
    );
    have = names;
    if (locked && healed.size) {
      await sendTiles(id, healed, have).catch(e => console.warn('healing', e));
    }
    if (lost && locked) {
      await api.keep(id, tab).catch(e => console.warn('keeping', e)); // the state with the damaged part stays among the versions
    }
    void clearDraft();
    const d = may
      ? await drafts.get(id).catch(e => {
          console.warn('draft get', e);
          return undefined;
        })
      : undefined;
    await loadPictures(item!, doc);
    silently(() => {
      ed.set({
        look: may ? (by ? looking(by) : '') : 'You may look at this, not change it.',
      });
      open(doc);
      file.set({
        item: item!,
        save: may && !by ? 'saved' : 'look',
        at: Date.parse(item!.updated),
        by,
        since,
        loading: '',
        note: lost
          ? `${holes(lost)} The rest is all there. An older version may still have it, and the nightly copy too.`
          : '',
      });
    });
    syncLive(doc);
    if (d && !by) await restoreDraft(d, item!, doc, draftCtx);
    return true;
  } catch (e) {
    file.set({ loading: '', item: null });
    ed.set({ open: false });
    if (locked) void quietUnlock(id);
    oops(e);
    return false;
  }
}

/** Leaves the open drawing. What could not be saved stays in this browser and comes back with the drawing. */
export async function leave(): Promise<boolean> {
  rest();
  await filled();
  const i = file.v.item;
  if (!i) return true;
  if (file.v.save !== 'saved' && file.v.save !== 'look') {
    await saveNow();
    if ((file.v.save as Save) !== 'saved') {
      try {
        await writeDraft(draftCtx);
      } catch {
        if (
          !(await confirmed(
            `Leave "${i.name}" and lose what is not saved?`,
            'Neither the server nor this browser could keep your last changes. Stay, and they are tried again by themselves.',
            'Leave and lose them',
          ))
        ) {
          go('draw');
          return false;
        }
      }
      if (file.v.kept) {
        toast(
          `"${i.name}" is not on the server yet. It waits in this browser and is saved when you open it again.`,
          true,
        );
      }
    }
  }
  if (!ed.v.look) void quietUnlock(i.id);
  stopWatching();
  syncPainter('', tab, false, null);
  clearTimeout(timer);
  file.set({ item: null, save: 'saved', by: '', note: '', kept: true });
  sessionStorage.removeItem(LAST);
  ed.set({ open: false, look: '', sel: null });
  pictures.set({ map: new Map() });
  return true;
}

export async function createDrawing(o: {
  name: string;
  project: string;
  w: number;
  h: number;
  pal: string | Palette;
  mode: Mode;
  doc?: Doc;
  tags?: string[];
}): Promise<Item | null> {
  if (!(await leave())) return null;
  let made = '';
  try {
    const doc = o.doc ?? newDoc(o.w, o.h, o.pal, o.mode);
    const c = await api.create({
      kind: 'drawing',
      name: o.name,
      project: o.project,
      tags: o.tags ?? [],
      data: facts(doc),
    });
    made = c.id;
    have = new Set();
    const { file: f, tiles } = await encodeDoc(doc);
    await sendTiles(c.id, tiles, have);
    await sendPictures(c.id, doc);
    const item = await api.save(c.id, {
      rev: 0,
      doc: f,
      data: facts(doc),
      tab,
    } as never);
    putItem(item);
    silently(() => {
      ed.set({ look: '' });
      open(doc);
      file.set({ item, save: 'saved', at: Date.now(), by: '', note: '' });
    });
    syncLive(doc);
    go('draw');
    return item;
  } catch (e) {
    if (made) void unmake(made);
    oops(e);
    return null;
  }
}

// ---- The lock, as long as the drawing is open ----
async function renew() {
  const i = file.v.item;
  if (!i || !mayEdit(i.project) || file.v.loading || busy) return;
  const was = file.v.by;
  try {
    const r = await api.lock(i.id, tab);
    if (file.v.item?.id !== i.id) return;
    const fresh = r.item.docRev !== file.v.item.docRev;
    if (was || (fresh && file.v.save === 'saved')) rest();
    if (was) {
      await again(i.id);
      toast(`${was.startsWith('You') ? 'The other tab is' : was + ' is'} done. You can draw now.`);
    } else if (fresh && file.v.save === 'saved') {
      await again(i.id);
      toast('This drawing was changed elsewhere. You see the newest state.');
    } else if (fresh) {
      void saveNow();
    }
    if (['offline', 'signedout', 'trouble'].includes(file.v.save)) void saveNow();
  } catch (e) {
    if (!(e instanceof Refused) || e.code !== 423 || file.v.item?.id !== i.id) return;
    const by = DRAWS(e.answer?.lock);
    const item = e.answer?.item as Item;
    if (!was) rest();
    if (!was && file.v.save !== 'saved') {
      await saveNow();
      return;
    }
    if (!was) {
      toast(
        e.answer?.lock
          ? `${by} took over this drawing.`
          : 'Your lock was ended. Everything was saved.',
        true,
      );
    }
    file.set({ save: 'look', by, since: e.answer?.lock?.since ?? '' });
    ed.set({
      look: e.answer?.lock
        ? looking(by)
        : 'Your lock was ended. Take it again to go on drawing.',
    });
    syncLive();
    if (item && item.docRev !== file.v.item?.docRev) await again(i.id, false);
  }
}

/** Loads the newest state of the open drawing. */
async function again(id: string, edit = true) {
  const { item, doc, names } = await fetchDoc(id);
  if (file.v.item?.id !== id) return;
  have = names;
  await loadPictures(item!, doc);
  silently(() => {
    if (edit) ed.set({ look: '' });
    open(doc, true);
    file.set({
      item: item!,
      at: Date.parse(item!.updated),
      ...(edit ? { save: 'saved' as Save, by: '' } : {}),
    });
  });
  syncLive(doc);
}

/** Puts an older version in the place of the present one, which stays among the versions. Undo takes it back. */
export async function bringBack(at: number) {
  const i = file.v.item;
  if (!i) return;
  rest();
  await saveNow();
  const { doc, lost } = await fetchDoc(i.id, at);
  if (lost) {
    file.set({
      note: `${holes(lost, 'the older version')} Undo takes you back to what you had.`,
    });
  }
  await loadPictures(i, doc);
  await api.keep(i.id, tab);
  commit({ doc, sel: null }, 'Bring back a version');
}

/** Freezes what the agents get, as the drawing is now, or takes that back. */
export async function markReady(id: string, on: boolean) {
  try {
    if (file.v.item?.id === id && on) {
      rest();
      await filled();
      await saveNow();
      if (file.v.save !== 'saved' && file.v.save !== 'look') {
        toast('This can be marked ready once it is saved.', true);
        return;
      }
    }
    putItem(await api.ready(id, on, file.v.item?.id === id ? tab : ''));
    toast(on ? 'Ready. Agents get it as it is now.' : 'Not ready any more.');
  } catch (e) {
    oops(e);
  }
}

// A new name, tags or a mark from elsewhere.
lib.sub(() => {
  const i = file.v.item;
  const n = i && itemOf(i.id);
  if (n && n !== i && n.docRev === i.docRev && n.rev !== i.rev) {
    file.set({ item: n });
  }
});

file.sub(() => {
  const id = file.v.item?.id;
  if (id && sessionStorage.getItem(LAST) !== id) sessionStorage.setItem(LAST, id);
});

/** After a reload: the drawing that was open. */
export async function reopen() {
  const id = sessionStorage.getItem(LAST);
  if (id && !file.v.item && itemOf(id) && !itemOf(id)!.deleted) {
    await openDrawing(id);
  }
}

/** Takes the lock on purpose. force: ends somebody else's first. */
export async function takeLock(force = false) {
  const i = file.v.item;
  if (!i) return;
  try {
    if (force) await api.unlock(i.id, tab, true);
    await api.lock(i.id, tab, '', true);
    await again(i.id);
  } catch (e) {
    oops(e);
  }
}

setInterval(() => void renew(), 20000);
setInterval(() => {
  if (file.v.by) void renew();
}, 5000);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    rest();
    void saveNow();
  } else {
    void renew();
  }
});

addEventListener('online', () => void saveNow());
addEventListener('pageshow', e => {
  if (e.persisted) void renew();
});
addEventListener('pagehide', () => {
  const i = file.v.item;
  if (i && !ed.v.look) {
    navigator.sendBeacon?.(`api/items/${i.id}/unlock`, JSON.stringify({ tab }));
  }
  stopWatching();
});
addEventListener('beforeunload', e => {
  if (hasOpenDraft() && file.v.save !== 'saved') e.preventDefault();
});

/** Drawings whose unsaved state is only in this browser. */
export const waiting = (openId = file.v.item?.id) => waitingDrafts(openId);
