// Everything the page asks of the server, and what it keeps in this browser.
import type { PalOp } from '../../engine/palops.ts';
import { slug } from '../../engine/sheet.ts';

export interface FileRef {
  name: string;
  size: number;
  sum: string;
}

export type Kind = 'drawing' | 'palette' | 'reference';

export interface Item {
  id: string;
  kind: Kind;
  name: string;
  project: string;
  tags: string[];
  rev: number;
  created: string;
  updated: string;
  deleted?: string;
  files: FileRef[];
  by?: string;
  data?: any;
  docRev: number;
  ready?: { docRev: number; at: string };
  offers?: Offer[];
}

/** A version of a drawing that an agent suggests. */
export interface Offer {
  id: string;
  from: string;
  note: string;
  frame: string;
  at: string;
  status: 'waiting' | 'taken' | 'refused';
  reply?: string;
}

export interface Todo {
  id: string;
  ref?: string;
  owner?: string;
  project: string;
  kind: string;
  name: string;
  note: string;
  priority: number;
  w: number;
  h: number;
  palette: string;
  frames: string[];
  refs: string[];
  items: string[];
  person: string;
  personId?: string;
  status: 'open' | 'doing' | 'look' | 'done' | 'withdrawn';
  reply: string;
  reason?: string;
  from?: string;
  created: string;
  updated: string;
}

export type TodoChange = Partial<Omit<Todo, 'id' | 'ref' | 'owner' | 'from' | 'created' | 'updated'>>;

export type ProjectRole = 'owner' | 'editor' | 'viewer';

export interface RoleGrant {
  name?: string;
  role: ProjectRole;
}

export interface LabPerson {
  id: string;
  name: string;
  role: string;
}

export interface Me {
  id: string;
  name: string;
  role: 'owner' | 'editor' | 'viewer' | 'member';
}

export interface About {
  mode: 'labs' | 'local' | 'accounts';
  version: string;
  setup?: boolean;
  user?: { id: string; name: string; admin: boolean };
}

export interface AccountPerson {
  id: string;
  name: string;
  role: string;
  admin?: boolean;
  off?: boolean;
}

export interface Prefs {
  projects?: string[];
  tips?: string[];
  [k: string]: unknown;
}

export class SignedOut extends Error {
  constructor() {
    super('Your login has run out. Sign in again.');
  }
}

export class Offline extends Error {
  constructor() {
    super('The server cannot be reached.');
  }
}

export class Refused extends Error {
  code: number;
  answer: any;

  constructor(m: string, code: number, answer: any) {
    super(m);
    this.code = code;
    this.answer = answer;
  }
}

export async function call<T>(method: string, path: string, body?: BodyInit): Promise<T> {
  const r = await raw(method, path, body);
  const json = r.headers.get('Content-Type')?.includes('json');
  if (r.type === 'opaqueredirect' || r.status === 401 || (r.ok && !json)) {
    throw new SignedOut(); // the login page of the site in front
  }
  if (!json) {
    throw new Refused(`The server answered ${r.status}.`, r.status, null);
  }
  const j = await r.json();
  if (!r.ok) {
    throw new Refused(j.error ?? `The server answered ${r.status}.`, r.status, j);
  }
  return j;
}

export async function raw(method: string, path: string, body?: BodyInit): Promise<Response> {
  let r: Response;
  try {
    r = await fetch('api/' + path, {
      method,
      body: body ?? null,
      redirect: 'manual',
      headers: body ? { 'Content-Type': 'application/octet-stream' } : {},
    });
  } catch {
    throw new Offline();
  }
  if (r.status >= 502 && r.status <= 504) {
    throw new Offline();
  }
  return r; // the site in front is there, JADA behind it is not
}

export const js = (v: unknown) => JSON.stringify(v);

export interface Library {
  items: Item[];
  prefs: Prefs;
  me: Me;
  version: string;
  locks: Record<string, Lock>;
  watching?: Record<string, number>;
  todos: Todo[];
  /** what the server could not read: items, by id, and files it put aside */
  damaged: string[];
  myRoles?: Record<string, ProjectRole>;
  projectRoles?: Record<string, Record<string, RoleGrant>>;
  peopleUrl?: string;
  /** changes with anything in it */
  stamp: string;
}

export interface Lock {
  who: string;
  name: string;
  since: string;
}

export const api = {
  about: async (): Promise<About> => {
    try {
      const r = await fetch('api/about', { redirect: 'manual' });
      if (r.ok && r.headers.get('Content-Type')?.includes('json')) {
        return (await r.json()) as About;
      }
    } catch {
      // Fall back to library error handling when unreachable.
    }
    return { mode: 'local', version: '' };
  },
  setup: (code: string, name: string, password: string) =>
    call<{ ok: boolean }>('POST', 'setup', js({ code, name, password })),
  login: (name: string, password: string) =>
    call<{ ok: boolean }>('POST', 'login', js({ name, password })),
  logout: () => call<{ ok: boolean }>('POST', 'logout'),
  changePassword: (oldPass: string, newPass: string) =>
    call<{ ok: boolean }>('PUT', 'me/password', js({ old: oldPass, new: newPass })),
  accounts: () => call<{ people: AccountPerson[] }>('GET', 'people'),
  addAccount: (name: string, password: string, admin: boolean) =>
    call<AccountPerson>('POST', 'people', js({ name, password, admin })),
  setAccount: (id: string, patch: { password?: string; admin?: boolean; off?: boolean }) =>
    call<AccountPerson>('PUT', 'people/' + id, js(patch)),
  library: (have = '') => call<Library | { same: true }>('GET', 'library' + (have && '?have=' + have)),
  pref: (name: string, v: unknown) => call<Prefs>('PUT', 'prefs/' + name, js(v)),
  get: (id: string) => call<{ item: Item; doc: any }>('GET', 'items/' + id),
  create: (c: Partial<Item> & { doc?: unknown }) => call<Item>('POST', 'items', js(c)),
  save: (id: string, c: Partial<Item> & { rev: number; doc?: unknown; tab?: string }) =>
    call<Item>('PUT', 'items/' + id, js(c)),
  copy: (id: string, name: string, project: string) =>
    call<Item>('POST', `items/${id}/copy`, js({ name, project })),
  ready: (id: string, on: boolean, tab = '') =>
    call<Item>('PUT', `items/${id}/ready`, js({ on, ...(tab ? { tab } : {}) })),
  renameProject: (from: string, to: string) =>
    call<{ items: number }>('POST', 'projects/rename', js({ from, to })),
  setProjectRole: (project: string, id: string, name: string, role: ProjectRole | '') =>
    call<Record<string, RoleGrant>>('POST', 'projects/roles', js({ project, id, name, role })),
  lock: (id: string, tab: string, before = '', fresh = false) =>
    call<{ item: Item }>('POST', `items/${id}/lock`, js({ tab, before, fresh })),
  unlock: (id: string, tab: string, force = false) =>
    call('POST', `items/${id}/unlock`, js({ tab, force })),
  livePush: (id: string, body: unknown) =>
    call<{ watchers: number }>('POST', `items/${id}/live`, js(body)),
  versions: (id: string) => call<number[]>('GET', `items/${id}/versions`),
  keep: (id: string, tab = '') =>
    call<number[]>('POST', `items/${id}/versions`, tab ? js({ tab }) : undefined),
  version: (id: string, at: number) => call<any>('GET', `items/${id}/versions/${at}`),
  missing: (id: string, sums: string[]) => call<string[]>('POST', `items/${id}/tiles/missing`, js(sums)),
  putTiles: (id: string, b: Blob) => call('PUT', `items/${id}/tiles`, b),
  tiles: async (id: string, sums: string[]) => {
    const r = await raw('POST', `items/${id}/tiles`, js(sums));
    if (r.type === 'opaqueredirect' || r.status === 401) throw new SignedOut();
    if (!r.ok) throw new Refused('A part of this drawing could not be read.', r.status, null);
    return new Uint8Array(await r.arrayBuffer());
  },
  /** A file of an item, in parts below the limit of the site in front. */
  file: async (id: string, name: string, b: Blob) => {
    const key = [...crypto.getRandomValues(new Uint8Array(8))]
      .map(v => v.toString(16).padStart(2, '0'))
      .join('');
    let i: Item | null = null;
    for (let at = 0; at < b.size; at += 8 << 20) {
      i = await call<Item>(
        'PUT',
        `items/${id}/files/${encodeURIComponent(name)}?offset=${at}&total=${b.size}&key=${key}`,
        b.slice(at, at + (8 << 20)),
      );
    }
    return i!;
  },
  palette: (id: string, ops: PalOp[]) => call<{ item: Item; doc: any; made: number[] }>('POST', `items/${id}/palette`, js({ ops })),
  uses: (id: string) => call<{ id: string; slots: number[] }[]>('GET', `items/${id}/uses`),
  addTodo: (c: TodoChange) => call<Todo>('POST', 'todos', js(c)),
  todo: (id: string, c: TodoChange) => call<Todo>('PUT', 'todos/' + id, js(c)),
  dropTodo: (id: string) => call('DELETE', 'todos/' + id),
  offer: (id: string, offer: string) => call<any>('GET', `items/${id}/offers/${offer}`),
  answer: (id: string, offer: string, take: boolean, reply: string) => call<Item>('POST', `items/${id}/offers/${offer}`, js({ take, reply })),
  bin: (id: string, tab = '') =>
    call<Item>('DELETE', `items/${id}${tab ? '?tab=' + encodeURIComponent(tab) : ''}`),
  /** for good, out of the bin */
  erase: (id: string) => call<{ gone: string }>('DELETE', `items/${id}/forever`),
  restore: (id: string) => call<Item>('POST', `items/${id}/restore`),
};

/** The folder the app is served from. A copy for somebody else has another folder, and must not share what the browser keeps. */
export const appId = () => {
  const at = location.pathname.split('/')[1] ?? '';
  return at === '' || at === 'jada' || at.includes('.') ? 'jada' : at;
};

export async function fetchPeople(base: string): Promise<LabPerson[]> {
  if (!base) return [];
  try {
    const sep = base.includes('?') ? '&' : '?';
    const r = await fetch(`${base}${sep}app=${encodeURIComponent(appId())}`);
    if (!r.ok) return [];
    const j = (await r.json()) as { people?: LabPerson[] };
    return Array.isArray(j.people) ? j.people : [];
  } catch {
    return [];
  }
}

export const kept = (name: string) => {
  const at = location.pathname.split('/')[1] ?? '';
  return at === '' || at === 'jada' || at.includes('.') ? name : `${name}@${at}`;
};

export const fileUrl = (i: Item, f: FileRef) => `api/items/${i.id}/files/${encodeURIComponent(f.name)}?sum=${f.sum.slice(0, 16)}`;

export const fileSafe = (s: string) => slug(s) || 'untitled';

// ---- What is not saved yet, in this browser ----
export interface Draft {
  id: string;
  rev: number;
  name: string;
  project: string;
  file: any;
  pics: { name: string; blob: Blob }[];
  at: number;
}

const db = new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open(kept('jada'), 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('drafts', { keyPath: 'id' });
    r.result.createObjectStore('tiles');
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
db.catch(() => {});

const done = (t: IDBTransaction) => new Promise<void>((ok, no) => {
  t.oncomplete = () => ok();
  t.onerror = t.onabort = () => no(t.error);
});

const one = <X,>(r: IDBRequest<X>) => new Promise<X>((ok, no) => {
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});

export const drafts = {
  /** The tiles go first and with it, so a draft never lacks one. */
  put: async (d: Draft, tiles: ReadonlyMap<string, Uint8Array>) => {
    const t = (await db).transaction(['drafts', 'tiles'], 'readwrite', { durability: 'relaxed' });
    for (const [k, v] of tiles) t.objectStore('tiles').put(v, k);
    t.objectStore('drafts').put(d);
    await done(t);
  },
  get: async (id: string) => one<Draft | undefined>((await db).transaction('drafts').objectStore('drafts').get(id)),
  all: async () => one<Draft[]>((await db).transaction('drafts').objectStore('drafts').getAll()),
  tile: async (k: string) => one<Uint8Array | undefined>((await db).transaction('tiles').objectStore('tiles').get(k)),
  del: async (id: string) => {
    const t = (await db).transaction(['drafts', 'tiles'], 'readwrite');
    const s = t.objectStore('drafts');
    const tiles = t.objectStore('tiles');
    s.delete(id);
    s.getAll().onsuccess = e => {
      const rest = (e.target as IDBRequest<Draft[]>).result;
      if (!rest.length) {
        tiles.clear();
        return;
      }
      const keep = new Set<string>();
      for (const d of rest) {
        for (const cel of Object.values((d.file?.cels ?? {}) as Record<string, Record<string, string>>)) {
          for (const sum of Object.values(cel)) keep.add(sum);
        }
      }
      tiles.openKeyCursor().onsuccess = ce => {
        const cur = (ce.target as IDBRequest<IDBCursor | null>).result;
        if (!cur) return;
        if (!keep.has(String(cur.key))) cur.delete();
        cur.continue();
      };
    };
    await done(t);
  },
};
