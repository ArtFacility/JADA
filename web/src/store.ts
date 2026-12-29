// What is on screen, and the library.
import { Store } from './tiny.ts';
import {
  api,
  fetchPeople,
  kept,
  Offline,
  SignedOut,
  type Item,
  type LabPerson,
  type Library,
  type Me,
  type Prefs,
  type ProjectRole,
  type RoleGrant,
  type Todo,
} from './api.ts';

export type Room = 'library' | 'draw' | 'palettes';

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(kept('jada')) ?? '{}');
  } catch {
    return {};
  }
})();

export const ui = new Store({
  room: (saved.room ?? 'library') as Room,
  project: (saved.project ?? '') as string,
  sheet: false,
  keys: false,
  /** the dialog that is open, and the drawing it is about */
  dlg: '' as '' | 'new' | 'versions' | 'export' | 'size' | 'offers' | 'outline' | 'replace' | 'tiles' | 'rough' | 'wobble' | 'heights' | 'painting' | 'type' | 'people',
  of: '',
  find: '',
  size: (saved.size ?? [1024, 1024]) as [number, number],
  /** the size for new pixel art, and which of both was made last */
  small: (saved.small ?? [64, 64]) as [number, number],
  mode: (saved.mode ?? 'draw') as 'draw' | 'pixel',
  /** new drawings are pieces of game UI */
  piece: !!saved.piece as boolean,
  tidy: (saved.tidy ?? 'changed') as 'changed' | 'name' | 'made',
  shelf: 'drawing' as 'drawing' | 'reference' | 'bin',
  focusTodo: '' as string,
  toast: '',
  toastBad: false,
});

const KEEP = ['room', 'project', 'tidy', 'size', 'small', 'mode', 'piece'] as const;
let wrote = '';
ui.sub(() => {
  const t = JSON.stringify(Object.fromEntries(KEEP.map(k => [k, ui.v[k]])));
  if (t !== wrote) localStorage.setItem(kept('jada'), (wrote = t));
});

export const go = (room: Room) => ui.set({ room });

let toastT = 0;

export function toast(t: string, bad = false) {
  ui.set({ toast: t, toastBad: bad });
  clearTimeout(toastT);
  toastT = window.setTimeout(() => ui.set({ toast: '' }), bad ? 9000 : 3500);
}

export const oops = (e: unknown) => {
  console.warn(e);
  toast(e instanceof Error ? e.message : String(e), true);
};

export const lib = new Store({
  stamp: '',
  items: [] as Item[],
  todos: [] as Todo[],
  prefs: {} as Prefs,
  me: { id: '', name: '', role: 'viewer' } as Me,
  version: '',
  locks: {} as Library['locks'],
  watching: {} as Record<string, number>,
  damaged: [] as string[],
  myRoles: {} as Record<string, ProjectRole>,
  projectRoles: {} as Record<string, Record<string, RoleGrant>>,
  peopleUrl: '',
  people: [] as LabPerson[],
  ready: false,
  /** whether the server answers */
  net: '' as '' | 'offline' | 'signedout',
});

let prefsAt = 0;
let itemsAt = 0;
let last = '';
let peopleLoaded = false;
const prefT: Record<string, number> = {};
/** settings the server may not have yet. Ours count until it does */
const unsent = new Map<string, unknown>();

export async function refresh() {
  const p = prefsAt;
  const n = itemsAt;
  let l: Library;
  try {
    const a = await api.library(lib.v.ready && !lib.v.net ? last : '');
    if ('same' in a) return;
    l = a;
  } catch (e) {
    const net = e instanceof SignedOut ? 'signedout' : e instanceof Offline ? 'offline' : '';
    if (net && net !== lib.v.net) lib.set({ net });
    throw e;
  }
  if (n !== itemsAt && lib.v.ready) return;
  const mine = p !== prefsAt;
  last = mine ? '' : l.stamp;
  lib.set(v => ({
    ...l,
    watching: l.watching ?? {},
    myRoles: l.myRoles ?? {},
    projectRoles: l.projectRoles ?? {},
    peopleUrl: l.peopleUrl ?? '',
    prefs: mine ? v.prefs : { ...l.prefs, ...Object.fromEntries(unsent) },
    ready: true,
    net: '',
  }));
  if (!peopleLoaded && l.peopleUrl && mayEdit('')) {
    peopleLoaded = true;
    void loadPeople();
  }
}

export async function loadPeople() {
  lib.set({ people: await fetchPeople(lib.v.peopleUrl) });
}

setInterval(() => {
  if (!document.hidden) refresh().catch(() => {});
}, 2000);

/** Changes a preference here at once, and on the server a moment later. */
export function setPref(k: string, v: unknown) {
  prefsAt++;
  if (mayEdit()) unsent.set(k, v);
  lib.set(l => ({ prefs: { ...l.prefs, [k]: v } }));
  clearTimeout(prefT[k]);
  if (mayEdit()) {
    prefT[k] = window.setTimeout(() => {
      const now = unsent.get(k);
      api.pref(k, now).catch(oops).finally(() => {
        prefsAt++;
        if (unsent.get(k) === now) unsent.delete(k);
      });
    }, 300);
  }
}

export const mayEdit = (project = ui.v.project) => {
  const { me, myRoles } = lib.v;
  if (me.role === 'owner' || me.role === 'editor') return true;
  if (project) return myRoles[project] === 'owner' || myRoles[project] === 'editor';
  return Object.values(myRoles).some(r => r === 'owner' || r === 'editor');
};

export const mayOwn = (project = ui.v.project) =>
  lib.v.me.role === 'owner' || (!!project && lib.v.myRoles[project] === 'owner');

export const putItem = (i: Item) => {
  itemsAt++;
  last = '';
  lib.set(v => ({ items: [i, ...v.items.filter(x => x.id !== i.id)] }));
};

export const dropItem = (id: string) => {
  itemsAt++;
  last = '';
  lib.set(v => ({ items: v.items.filter(x => x.id !== id) }));
};

/** Takes back an item whose making was cut off, so that no empty one stays. */
export const unmake = (id: string) => api.bin(id).then(() => api.erase(id)).then(() => dropItem(id), () => {});

export const putTodo = (t: Todo, gone = false) => {
  itemsAt++;
  last = '';
  lib.set(v => ({
    todos: gone
      ? v.todos.filter(x => x.id !== t.id)
      : v.todos.some(x => x.id === t.id)
        ? v.todos.map(x => (x.id === t.id ? t : x))
        : [...v.todos, t],
  }));
};

export const projects = (items: Item[], prefs: Prefs) => [
  ...new Set([
    ...items.filter(i => !i.deleted).map(i => i.project),
    ...(prefs.projects ?? []),
  ].filter(Boolean)),
].sort((a, b) => a.localeCompare(b));

export const itemOf = (id?: string) => lib.v.items.find(i => i.id === id);

/** The address of a drawing's small picture. It changes with the drawing and its colours, so the browser may keep it. */
export const pictureOf = (i: Item, state = '') =>
  `api/items/${i.id}/picture?state=${state}&v=${state === 'ready' ? i.ready?.at : i.docRev}-${((i.data?.pals ?? []) as string[]).map(p => lib.v.items.find(x => x.id === p)?.docRev ?? 0).join('.')}`;
