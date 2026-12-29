// Local draft scheduling, IndexedDB persistence, and recovery on reopen.
import { decodeDoc, encodeDoc, tileNames, type DocFile } from '../../../engine/file.ts';
import type { Doc } from '../../../engine/doc.ts';
import type { Tile } from '../../../engine/tiles.ts';
import { drafts, type Draft, type Item } from '../api.ts';
import { toast } from '../store.ts';
import { addPicture, type Pic } from './clip.ts';
import { getTiles } from './tileSync.ts';

export interface DraftContext {
  item: () => Item | null;
  save: () => string;
  doc: () => Doc;
  have: () => ReadonlySet<string>;
  changes: () => number;
  pics: () => ReadonlyMap<string, Pic>;
  onKept: (kept: boolean) => void;
  onAsCopy: (item: Item, why: string) => Promise<void>;
  onOpen: (doc: Doc, keepView?: boolean) => void;
  silently: (f: () => void) => void;
}

let drafted = Promise.resolve();
let draftT = 0;
let inDraft = new Set<string>();
let draftOpen = false;

/** Whether a local draft write is still pending or open for unsaved changes. */
export const hasOpenDraft = () => draftOpen;

/** Schedules a debounced local draft write for the open drawing. */
export function scheduleDraft(ctx: DraftContext, ms = 120): void {
  draftOpen = true;
  clearTimeout(draftT);
  draftT = window.setTimeout(() => {
    drafted = drafted.then(() => writeDraft(ctx)).then(
      () => {
        ctx.onKept(true);
      },
      e => {
        console.warn('draft', e);
        ctx.onKept(false);
        scheduleDraft(ctx, 4000);
      },
    );
  }, ms);
}

/** Writes the current unsaved drawing state and fresh tiles to IndexedDB. */
export async function writeDraft(ctx: DraftContext): Promise<void> {
  const i = ctx.item();
  if (!i || ctx.save() === 'saved') {
    draftOpen = false;
    return;
  }
  const n = ctx.changes();
  const { file: f, tiles } = await encodeDoc(ctx.doc());
  const have = ctx.have();
  const fresh = new Map([...tiles].filter(([k]) => !have.has(k) && !inDraft.has(k)));
  const current = ctx.item();
  if (current?.id !== i.id) return;
  await drafts.put(
    {
      id: i.id,
      rev: current.docRev,
      name: i.name,
      project: i.project,
      file: f,
      pics: [...ctx.pics()]
        .filter(([, p]) => !p.sent)
        .map(([name, p]) => ({ name, blob: p.blob })),
      at: Date.now(),
    },
    fresh,
  );
  for (const k of fresh.keys()) inDraft.add(k);
  if (n === ctx.changes()) draftOpen = false;
}

/** Rebuilds a Doc from a stored local draft, fetching any missing tiles from the server. */
export async function fromDraft(d: Draft, known: ReadonlyMap<string, Tile>, id: string): Promise<Doc> {
  const f = d.file as DocFile;
  const l = new Map<string, Tile>();
  const ask: string[] = [];
  for (const k of tileNames(f)) {
    const t = known.get(k) ?? (await drafts.tile(k));
    if (t) l.set(k, t);
    else ask.push(k);
  }
  if (ask.length) {
    for (const [k, t] of (await getTiles(id, ask)).tiles) {
      l.set(k, t);
    }
  }
  for (const p of d.pics) {
    addPicture(p.name, {
      blob: p.blob,
      bitmap: await createImageBitmap(p.blob),
      sent: false,
    });
  }
  return decodeDoc(f, k => l.get(k));
}

/** Restores a local draft on top of a reopened drawing, branching to a copy if the server moved ahead. */
export async function restoreDraft(
  d: Draft,
  item: Item,
  doc: Doc,
  ctx: DraftContext,
): Promise<void> {
  const known = new Map<string, Tile>();
  const { file: curFile, tiles } = await encodeDoc(doc);
  for (const [k, t] of tiles) known.set(k, t);
  if (JSON.stringify(d.file) === JSON.stringify(curFile)) {
    await drafts.del(d.id);
    return;
  }
  const was = await fromDraft(d, known, item.id);
  if (d.rev !== item.docRev) {
    ctx.silently(() => ctx.onOpen(was, true));
    await ctx.onAsCopy(
      { ...item, name: d.name },
      'This drawing was changed elsewhere after your last visit.',
    );
    return;
  }
  ctx.onOpen(was, true);
  toast('Brought back what had not been saved yet.');
}

/** Clears local draft tracking, and deletes the stored draft for `id` after pending writes settle. */
export async function clearDraft(
  id?: string,
  stillCurrent?: () => boolean,
  resetOpen = true,
): Promise<void> {
  if (!id) {
    inDraft.clear();
    draftOpen = false;
    return;
  }
  await drafted;
  if (stillCurrent && !stillCurrent()) return;
  await drafts.del(id).catch(e => console.warn('draft del', e));
  inDraft.clear();
  if (resetOpen) draftOpen = false;
}

/** Drawings whose unsaved state is only in this browser. */
export const waiting = async (openId?: string): Promise<Draft[]> =>
  (
    await drafts.all().catch(e => {
      console.warn('drafts all', e);
      return [];
    })
  ).filter(d => d.id !== openId);
