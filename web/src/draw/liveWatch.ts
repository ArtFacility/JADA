// Live drawing feedback from whoever holds the lock to read-only viewers of the same drawing.
import { tilesAt, type Doc } from '../../../engine/doc.ts';
import { pack, unpack } from '../../../engine/file.ts';
import { blank, EMPTY, type Tile } from '../../../engine/tiles.ts';
import { api, type Lock } from '../api.ts';
import { lib } from '../store.ts';
import { Store } from '../tiny.ts';
import { live, liveTile, redraw } from './session.ts';
import { ed } from './state.ts';

export interface WatchCallbacks {
  onSaved: (docRev: number, seqAtSave: number) => void;
  onLock: (lock: Lock | null) => void;
}

export interface RemoteCursor {
  name: string;
  x: number;
  y: number;
  size: number;
  down: boolean;
  frame: string;
  at: number;
}

interface RemoteTileEntry {
  tile: Tile | undefined;
  seq: number;
}

interface LiveMsg {
  kind: 'tiles' | 'cursor' | 'saved' | 'lock';
  who?: string;
  name?: string;
  frame?: string;
  layer?: string;
  x?: number;
  y?: number;
  size?: number;
  down?: boolean;
  tiles?: { k: number; d: string }[];
  docRev?: number;
  lock?: Lock | null;
}

export const remoteState = new Store({
  connected: false,
  tilesSeq: 0,
});

const remoteTiles = new Map<string, Map<number, RemoteTileEntry>>();
let remoteCur: RemoteCursor | null = null;
let es: EventSource | null = null;
let watchedId = '';
let watchCbs: WatchCallbacks | null = null;
let msgSeq = 0;

function toB64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) {
    s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function celKey(layer: string, frame: string): string {
  return `${layer}\0${frame}`;
}

function putRemoteTile(layer: string, frame: string, k: number, tile: Tile | undefined, seq: number) {
  const ck = celKey(layer, frame);
  let m = remoteTiles.get(ck);
  if (!m) {
    m = new Map();
    remoteTiles.set(ck, m);
  }
  const prev = m.get(k);
  if (prev && prev.seq > seq) return;
  m.set(k, { tile, seq });
}

export function clearRemoteTiles(uptoSeq = Infinity) {
  let changed = false;
  for (const [ck, m] of remoteTiles) {
    for (const [k, entry] of m) {
      if (entry.seq <= uptoSeq) {
        if (entry.tile) redraw.tile(entry.tile);
        m.delete(k);
        changed = true;
      }
    }
    if (m.size === 0) remoteTiles.delete(ck);
  }
  if (changed) {
    remoteState.set(v => ({ tilesSeq: v.tilesSeq + 1 }));
    redraw.now();
  }
}

export function startWatching(id: string, cbs: WatchCallbacks) {
  watchCbs = cbs;
  if (es && watchedId === id) return;
  stopWatching();
  watchedId = id;
  watchCbs = cbs;
  if (typeof EventSource === 'undefined') return;
  const src = new EventSource(`api/items/${id}/live`);
  es = src;
  src.onopen = () => {
    if (es !== src) return;
    remoteState.set({ connected: true });
  };
  src.onmessage = ev => {
    if (es !== src) return;
    let m: LiveMsg;
    try {
      m = JSON.parse(ev.data) as LiveMsg;
    } catch {
      return;
    }
    if (!remoteState.v.connected) remoteState.set({ connected: true });
    if (m.kind === 'tiles' && m.layer && m.frame) {
      const seq = ++msgSeq;
      if (typeof m.x === 'number' && typeof m.y === 'number') {
        remoteCur = {
          name: m.name || '',
          x: m.x,
          y: m.y,
          size: m.size ?? 1,
          down: !!m.down,
          frame: m.frame,
          at: Date.now(),
        };
      }
      const layer = m.layer;
      const frame = m.frame;
      for (const td of m.tiles ?? []) {
        if (td.d === '') {
          putRemoteTile(layer, frame, td.k, undefined, seq);
        } else {
          void unpack(fromB64(td.d))
            .then(tile => {
              if (es !== src || watchedId !== id) return;
              putRemoteTile(layer, frame, td.k, tile, seq);
              redraw.tile(tile);
              remoteState.set(v => ({ tilesSeq: v.tilesSeq + 1 }));
              redraw.now();
            })
            .catch(() => {});
        }
      }
      remoteState.set(v => ({ tilesSeq: v.tilesSeq + 1 }));
      redraw.now();
      return;
    }
    if (m.kind === 'cursor' && m.frame && typeof m.x === 'number' && typeof m.y === 'number') {
      remoteCur = {
        name: m.name || '',
        x: m.x,
        y: m.y,
        size: m.size ?? 1,
        down: !!m.down,
        frame: m.frame,
        at: Date.now(),
      };
      redraw.now();
      return;
    }
    if (m.kind === 'saved' && typeof m.docRev === 'number') {
      watchCbs?.onSaved(m.docRev, msgSeq);
      return;
    }
    if (m.kind === 'lock') {
      remoteTiles.clear();
      remoteCur = null;
      remoteState.set(v => ({ tilesSeq: v.tilesSeq + 1 }));
      redraw.now();
      watchCbs?.onLock(m.lock ?? null);
    }
  };
}

export function stopWatching() {
  watchedId = '';
  watchCbs = null;
  if (es) {
    es.close();
    es = null;
  }
  remoteTiles.clear();
  remoteCur = null;
  if (remoteState.v.connected) remoteState.set({ connected: false });
}

export function remoteTile(layer: string, frame: string, k: number): Tile | undefined | null {
  if (!ed.v.look || !remoteTiles.size) return null;
  const entry = remoteTiles.get(celKey(layer, frame))?.get(k);
  return entry ? entry.tile : null;
}

export function remoteCursor(): RemoteCursor | null {
  if (!ed.v.look || !remoteCur) return null;
  if (remoteCur.frame !== ed.v.frame || Date.now() - remoteCur.at > 5000) return null;
  return remoteCur;
}

// ---- Painter side ----
let openId = '';
let openTab = '';
let looking = false;
let baselineDoc: Doc | null = null;
let lastEdDoc: Doc | null = null;
let wasWatched = false;

const pendingDirty = new Map<string, Set<number>>();
let pendingCursor: {
  frame: string;
  layer: string;
  x?: number;
  y?: number;
  size: number;
  down: boolean;
} | null = null;
let pushTimer = 0;
let pushInFlight = false;
let pushAgain = false;

const isWatched = () => !!openId && !looking && (lib.v.watching[openId] ?? 0) > 0;

function addDirtyKeys(layer: string, frame: string, keys: Iterable<number>) {
  const ck = celKey(layer, frame);
  let set = pendingDirty.get(ck);
  if (!set) {
    set = new Set();
    pendingDirty.set(ck, set);
  }
  for (const k of keys) set.add(k);
}

function schedulePush(ms: number) {
  if (pushTimer) return;
  pushTimer = window.setTimeout(() => {
    pushTimer = 0;
    void flushPush();
  }, ms);
}

async function flushPush() {
  if (!isWatched()) return;
  if (pushInFlight) {
    pushAgain = true;
    return;
  }
  const id = openId;
  const tab = openTab;
  const activeLayer = live.painter ? live.layer : ed.v.layer;
  const activeFrame = live.painter ? live.frame : ed.v.frame;

  let sendLayer = activeLayer;
  let sendFrame = activeFrame;
  let keys: number[] = [];

  const activeKey = celKey(activeLayer, activeFrame);
  const activeSet = pendingDirty.get(activeKey);
  if (activeSet && activeSet.size > 0) {
    keys = [...activeSet];
    pendingDirty.delete(activeKey);
  } else {
    for (const [ck, set] of pendingDirty) {
      if (set.size > 0) {
        const [l, f] = ck.split('\0') as [string, string];
        sendLayer = l;
        sendFrame = f;
        keys = [...set];
        pendingDirty.delete(ck);
        break;
      }
    }
  }

  const cur = pendingCursor;
  pendingCursor = null;
  if (keys.length === 0 && !cur) return;

  if (keys.length > 64) {
    keys = keys.slice(0, 64);
  }

  const doc = ed.v.doc;
  const cel = tilesAt(doc, sendLayer, sendFrame);
  const deltas: { k: number; d: string }[] = [];
  pushInFlight = true;
  try {
    const packed = await Promise.all(
      keys.map(async k => {
        const lt = liveTile(sendLayer, sendFrame, k);
        const tile = lt === null ? cel.get(k) : lt;
        if (!tile || blank(tile)) return { k, d: '' };
        return { k, d: toB64(await pack(tile)) };
      }),
    );
    deltas.push(...packed);
    if (!isWatched() || openId !== id) return;
    await api.livePush(id, {
      tab,
      kind: deltas.length > 0 ? 'tiles' : 'cursor',
      frame: deltas.length > 0 ? sendFrame : cur!.frame,
      layer: deltas.length > 0 ? sendLayer : cur!.layer,
      ...(cur ? { x: cur.x, y: cur.y, size: cur.size, down: cur.down } : { size: ed.v.sets[ed.v.tool].size, down: !!live.painter }),
      ...(deltas.length > 0 ? { tiles: deltas } : {}),
    });
  } catch {
    // Expected if offline, signed out, or lock was ended; autosave/renew handles recovery.
  } finally {
    pushInFlight = false;
    if (pushAgain || pendingDirty.size > 0 || pendingCursor) {
      pushAgain = false;
      schedulePush(80);
    }
  }
}

function queueCelDiff(a: Doc | null, b: Doc, layer: string, frame: string) {
  const prev = a ? tilesAt(a, layer, frame) : EMPTY;
  const cur = tilesAt(b, layer, frame);
  const changed: number[] = [];
  for (const [k, t] of cur) {
    if (prev.get(k) !== t) changed.push(k);
  }
  for (const k of prev.keys()) {
    if (!cur.has(k)) changed.push(k);
  }
  if (changed.length > 0 && changed.length <= 64) {
    addDirtyKeys(layer, frame, changed);
  }
}

export function syncPainter(id: string, tab: string, lookingNow: boolean, doc: Doc | null) {
  openId = id;
  openTab = tab;
  looking = lookingNow;
  baselineDoc = doc;
  lastEdDoc = doc;
  pendingDirty.clear();
  pendingCursor = null;
  clearTimeout(pushTimer);
  pushTimer = 0;
  wasWatched = isWatched();
}

export function setLiveBaseline(doc: Doc) {
  baselineDoc = doc;
  lastEdDoc = doc;
}

export function noteLiveDirty(layer: string, frame: string, keys: Iterable<number>) {
  if (!openId || looking || !isWatched()) return;
  addDirtyKeys(layer, frame, keys);
  schedulePush(120);
}

export function notePointer(x: number, y: number, down: boolean) {
  if (!openId || looking || !isWatched()) return;
  pendingCursor = {
    frame: ed.v.frame,
    layer: ed.v.layer,
    x,
    y,
    size: ed.v.sets[ed.v.tool].size,
    down,
  };
  schedulePush(down ? 120 : 180);
}

ed.sub(() => {
  const doc = ed.v.doc;
  if (!openId || looking || !isWatched()) {
    lastEdDoc = doc;
    return;
  }
  if (doc !== lastEdDoc) {
    queueCelDiff(lastEdDoc, doc, ed.v.layer, ed.v.frame);
    lastEdDoc = doc;
    if (pendingDirty.size > 0) schedulePush(60);
  }
});

lib.sub(() => {
  const watched = isWatched();
  if (watched && !wasWatched) {
    const curDoc = ed.v.doc;
    queueCelDiff(baselineDoc, curDoc, ed.v.layer, ed.v.frame);
    if (live.painter) {
      addDirtyKeys(live.layer, live.frame, live.painter.work.keys());
    }
    if (pendingDirty.size > 0) schedulePush(20);
  }
  wasWatched = watched;
});
