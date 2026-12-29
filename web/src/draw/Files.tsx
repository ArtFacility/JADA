// The open drawing as a file: its name and state in the top bar, versions, export, the size of the canvas, and looking only.
import { useEffect, useState } from 'react';
import { bounds } from '../../../engine/tiles.ts';
import { content, MAX_ANIM, MAX_STILL, resize } from '../../../engine/doc.ts';
import { face, has } from '../../../engine/parts.ts';
import { compose, sized, type Picture } from '../../../engine/render.ts';
import { api, type Item } from '../api.ts';
import { itemOf, lib, mayEdit, mayOwn, oops, pictureOf, putItem, toast, ui } from '../store.ts';
import { ask, Dialog, I, IB, Icon, Num, openMenu, Pop } from '../ui.tsx';
import { bringBack, createDrawing, fetchDoc, file, holes, leave, markReady, openDrawing, saveNow, tab, takeLock, type Save } from './file.ts';
import { asPiece, KINDS, movedGuides, noPiece, stillMade, type Kind } from '../../../engine/piece.ts';
import { Offers, suggested } from './Offers.tsx';
import { TaskNote } from '../Todo.tsx';
import { Export, Scale, SCALES, Shown, save, useDoc, variantsOf } from './ExportDialog.tsx';
import { remoteState } from './liveWatch.ts';
import { change } from './session.ts';
import { commit, ed, sharedPalette } from './state.ts';

export { SCALES, Shown, save, useDoc, variantsOf };

const close = () => ui.set({ dlg: '' });

export const when = (t: string | number) =>
  new Date(t).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

/** The state of the open drawing in a few words, and what one can do. */
function says({ save, why, kept }: { save: Save; why: string; kept: boolean }): [string, string] {
  const [t, tip] = SAYS[save];
  const more =
    save === 'full'
      ? `${why.slice(0, 1).toUpperCase()}${why.slice(1)}. Then this is saved by itself`
      : save === 'trouble'
        ? `It says: ${why}. This is tried again every 15 seconds, so go on drawing. If it stays like this, the server needs a look`
        : tip;
  if (kept || save === 'saved' || save === 'look') return [t, more];
  return [
    `${save === 'dirty' || save === 'saving' ? 'Not saved yet' : t.split('.')[0]}. Leave this tab open`,
    `This browser could not keep your last changes, so they are only in this tab. It may be out of room. ${more}`,
  ];
}

const SAYS: Record<Save, [string, string]> = {
  saved: ['Saved', 'Everything is on the server'],
  dirty: ['Not saved yet', 'Saved two seconds after the last change. Until then it is kept in this browser'],
  saving: ['Saving…', 'On its way to the server'],
  offline: ['No connection. Kept in this browser', 'Go on drawing. It is saved as soon as the server answers'],
  signedout: ['Your login has run out. Kept in this browser', 'Sign in again in another tab, then this one can save'],
  full: ['The server is full. Kept in this browser', ''],
  trouble: ['The server could not save this. Kept in this browser', ''],
  look: ['Looking only', 'Nothing here can be changed now'],
};

export async function renameItem(i: Item) {
  const n = await ask('New name', i.name, 'Rename');
  if (n && n !== i.name) {
    try {
      putItem(await api.save(i.id, { rev: i.rev, name: n.slice(0, 120), ...(file.v.item?.id === i.id ? { tab } : {}) }));
    } catch (e) {
      oops(e);
    }
  }
}

export async function copyItem(i: Item) {
  try {
    if (file.v.item?.id === i.id) await saveNow();
    const c = await api.copy(i.id, i.name + ' copy', i.project);
    putItem(c);
    toast(`"${c.name}" is in the library.`);
  } catch (e) {
    oops(e);
  }
}

/** What kind of drawing it is decides which settings are there. Nothing that is drawn changes. */
function Type() {
  const d = ed.v.doc;
  const [mode, setMode] = useState<Made>(d.mode === 'pixel' ? 'pixel' : 'draw');
  const [piece, setPiece] = useState(!!d.ui);
  const [kind, setKind] = useState<Kind>(d.ui?.kind ?? 'window');
  const marks = !!d.ui && !piece;
  const high = piece && has(d, 'high', sharedPalette);
  const go = () => {
    close();
    change(
      d => {
        const x = d.mode === mode ? d : { ...d, mode };
        return piece ? (x.ui?.kind === kind ? x : asPiece(x, kind)) : x.ui ? noPiece(x) : x;
      },
      'Type of drawing',
      '',
      !piece && ed.v.tool === 'guide' ? { tool: 'brush' } : {},
    );
  };
  return (
    <Dialog title="Type of drawing" close={close}>
      <form
        className="col form"
        onSubmit={e => {
          e.preventDefault();
          go();
        }}
      >
        <Types
          mode={mode}
          piece={piece}
          kind={kind}
          set={(m, p) => {
            setMode(m);
            setPiece(p);
          }}
          setKind={setKind}
        />
        <p className="dim sm">
          This changes which settings you have. What you have drawn stays as it is.
          {marks && ' The guides, the wobble and the tie between its pictures go.'}
          {high && ' Its heights stay too.'}
        </p>
        <div className="row">
          <button type="submit" className="main">
            Change it
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

type Made = 'draw' | 'pixel';

/** The three types of drawing, for a new one and for one that changes. */
export function Types({
  mode,
  piece,
  kind,
  set,
  setKind,
}: {
  mode: Made;
  piece: boolean;
  kind: Kind;
  set: (mode: Made, piece: boolean) => void;
  setKind: (k: Kind) => void;
}) {
  const B = ({ on, n, run }: { on: boolean; n: string; run: () => void }) => (
    <button
      type="button"
      className={`small ${on ? 'on' : ''}`}
      aria-pressed={on}
      onClick={run}
    >
      {n}
    </button>
  );
  return (
    <>
      <span className="seg three" role="group" aria-label="What it will be">
        <B on={!piece && mode === 'draw'} n="Drawing" run={() => set('draw', false)} />
        <B on={!piece && mode === 'pixel'} n="Pixel art" run={() => set('pixel', false)} />
        <B on={piece} n="Game UI" run={() => set(mode, true)} />
      </span>
      {piece && (
        <>
          <label>
            Which piece
            <select
              aria-label="What it is for"
              value={kind}
              onChange={e => setKind(e.target.value as Kind)}
            >
              {KINDS.map(([id, n]) => (
                <option key={id} value={id}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <span className="seg two" role="group" aria-label="How it is made">
            <B on={mode === 'draw'} n="Drawn" run={() => set('draw', true)} />
            <B on={mode === 'pixel'} n="In pixels" run={() => set('pixel', true)} />
          </span>
        </>
      )}
    </>
  );
}

export function FileBar() {
  const todos = lib.use(l => l.todos);
  const items = lib.use(l => l.items);
  const f = file.use(f => f);
  const { item, save } = f;
  const said = says(f);
  const out = ed.use(v => v.doc.out) ?? { scale: 1, smooth: false };
  const d = ed.use(v => v.doc);
  if (!item) return null;
  const r = item.ready;
  const moved = r && r.docRev !== item.docRev;
  const may = mayEdit(item.project);
  const on = !ed.v.look;
  const set = (scale: number, smooth: boolean) =>
    change(d => ({ ...d, out: { scale, smooth } }), 'Size for the games', 'out');
  const menu = (e: React.MouseEvent) =>
    openMenu(e, [
      { label: 'Rename…', run: () => void renameItem(item), off: !may },
      { label: 'Duplicate', run: () => void copyItem(item), off: !may },
      '-',
      { label: 'Size of the canvas…', run: () => ui.set({ dlg: 'size' }), off: !on },
      { label: 'Export a picture…', run: () => ui.set({ dlg: 'export', of: item.id }) },
      { label: 'Older versions…', run: () => ui.set({ dlg: 'versions', of: item.id }) },
      { label: 'Type of drawing…', run: () => ui.set({ dlg: 'type' }), off: !on || !may },
      '-',
      {
        label: 'Close the drawing',
        run: () =>
          void leave().then(ok => {
            if (ok) ui.set({ room: 'library' });
          }),
      },
    ]);
  return (
    <div className="filebar row">
      <button
        className="ghost who cut"
        aria-label="The drawing"
        data-tip={`${item.name}${item.project ? ' in ' + item.project : ''}`}
        onClick={menu}
      >
        {item.name} <Icon p={I.down} s={10} />
      </button>
      <span
        role="status"
        className={`state sm cut ${f.kept || save === 'saved' ? save : 'full'}`}
        data-tip={said[1]}
      >
        {said[0]}
      </span>
      <Pop
        i={I.ready}
        tip={
          r
            ? moved
              ? 'Ready, but drawn on since'
              : 'Ready for the games'
            : 'Mark ready for the games'
        }
        on={!!r}
      >
        {shut => (
          <div className="col" style={{ width: 340 }}>
            <p>
              {r ? (
                <>
                  Ready since {when(r.at)}.{' '}
                  {moved
                    ? 'You have changed the drawing since. Agents still get it as it was then.'
                    : 'Agents get it exactly like this.'}
                </>
              ) : (
                'Not ready yet, so agents get nothing. You can go on drawing after marking it: they keep what you marked.'
              )}
            </p>
            {may && on && <Scale d={d} v={out.scale} smooth={out.smooth} set={set} />}
            {may && (
              <div className="row">
                <button
                  className="main"
                  disabled={!on || (!!r && !moved && save === 'saved')}
                  onClick={() => {
                    shut();
                    void markReady(item.id, true);
                  }}
                >
                  {r ? 'Mark ready again' : 'Mark ready'}
                </button>
                {r && (
                  <button
                    onClick={() => {
                      shut();
                      void markReady(item.id, false);
                    }}
                  >
                    Not ready any more
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </Pop>
      {items.some(i => i.id === item.id && suggested(i).length > 0) && (
        <button className="small on" onClick={() => ui.set({ dlg: 'offers', of: item.id })}>
          Suggested version
        </button>
      )}
      {todos.some(t => t.items.includes(item.id)) && (
        <Pop i={I.note} tip="What it is for">
          {() => <TaskNote id={item.id} />}
        </Pop>
      )}
      {moved && (
        <span className="sm dim cut" data-tip="Agents get the drawing as it was when you marked it">
          Changed since ready
        </span>
      )}
      <IB
        i={I.clock}
        tip="Older versions"
        run={() => ui.set({ dlg: 'versions', of: item.id })}
      />
      <IB
        i={I.send}
        tip="Export a picture"
        run={() => ui.set({ dlg: 'export', of: item.id })}
      />
    </div>
  );
}

/** Something to know about the open drawing, such as a part that is damaged. */
export function NoteBar() {
  const { note, item } = file.use(f => f);
  return note && item ? (
    <div className="lookbar row" role="status">
      <Icon p={I.note} />
      <span className="grow">{note}</span>
      <button className="small" onClick={() => ui.set({ dlg: 'versions', of: item.id })}>
        Older versions…
      </button>
      <button className="small" onClick={() => file.set({ note: '' })}>
        OK
      </button>
    </div>
  ) : null;
}

/** Why this can only be looked at, and what one can do about it. */
export function LookBar() {
  const look = ed.use(v => v.look);
  const { item, by } = file.use(f => f);
  const liveConnected = remoteState.use(r => r.connected);
  const myRoles = lib.use(l => l.myRoles);
  void myRoles;
  if (!look || !item) return null;
  const mine = by.startsWith('You');
  const may = mayEdit(item.project);
  const twin = async () => {
    const d = ed.v.doc;
    await createDrawing({
      name: item.name + ' (my copy)',
      project: item.project,
      w: d.w,
      h: d.h,
      pal: '',
      mode: d.mode,
      doc: d,
      tags: item.tags,
    });
  };
  return (
    <div className="lookbar row" role="status">
      <Icon p={I.eye} />
      <span className="grow">{look}</span>
      {liveConnected && by && (
        <span className="live-badge row sm" data-tip="Seeing live drawing progress">
          <span className="live-dot" aria-hidden="true" />
          Live
        </span>
      )}
      {may && !by && (
        <button className="main small" onClick={() => void takeLock()}>
          Draw on it
        </button>
      )}
      {may && by && (mine || mayOwn(item.project)) && (
        <button
          className="small"
          data-tip="What is not saved there becomes a copy"
          onClick={() => void takeLock(true)}
        >
          {mine ? 'Draw here instead' : `End the lock of ${by}`}
        </button>
      )}
      {may && (
        <button className="small" onClick={() => void twin()}>
          Work on a copy
        </button>
      )}
    </div>
  );
}

function Versions({ id }: { id: string }) {
  const item = itemOf(id);
  const [l, setL] = useState<number[] | null>(null);
  const [at, setAt] = useState(0);
  const [p, setP] = useState<Picture | null>(null);
  const [gone, setGone] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.versions(id).then(v => {
      const s = [...v].sort((a, b) => b - a);
      setL(s);
      setAt(s[0] ?? 0);
    }, oops);
  }, [id]);

  useEffect(() => {
    if (!at) return;
    let on = true;
    setP(null);
    setGone(0);
    fetchDoc(id, at).then(
      r => {
        if (on) setGone(r.lost);
        if (on) {
          setP(
            sized(
              compose(face(r.doc, sharedPalette), r.doc.frames[0]!.id, sharedPalette),
              1 / Math.max(1, Math.ceil(Math.max(r.doc.w, r.doc.h) / 1400)),
            ),
          );
        }
      },
      e => {
        if (on) oops(e);
      },
    );
    return () => {
      on = false;
    };
  }, [id, at]);

  if (!item) return null;

  const go = async () => {
    setBusy(true);
    try {
      if (file.v.item?.id !== id && !(await openDrawing(id))) return;
      if (ed.v.look) {
        toast(ed.v.look, true);
        return;
      }
      await bringBack(at);
      close();
      toast('This version is back. What you had before is among the older versions.');
    } catch (e) {
      oops(e);
    } finally {
      setBusy(false);
    }
  };

  const twin = async () => {
    setBusy(true);
    try {
      const { doc } = await fetchDoc(id, at);
      if (
        await createDrawing({
          name: `${item.name} (${when(at)})`,
          project: item.project,
          w: doc.w,
          h: doc.h,
          pal: '',
          mode: doc.mode,
          doc,
          tags: item.tags,
        })
      ) {
        close();
      }
    } catch (e) {
      oops(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={`Older versions of ${item.name}`} close={close}>
      <div className="versions">
        {l && !l.length ? (
          <p className="dim">
            There are none yet. The state before your changes is kept every ten minutes while you
            draw, the last twenty of them.
          </p>
        ) : (
          <>
            <ul>
              {l?.map(v => (
                <li key={v}>
                  <button
                    className={v === at ? 'on' : ''}
                    aria-pressed={v === at}
                    onClick={() => setAt(v)}
                  >
                    <img loading="lazy" alt="" src={pictureOf(item, String(v))} />
                    <span className="sm">{when(v)}</span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="col grow">
              <div className="preview tall">
                {p ? <Shown p={p} /> : <span className="dim">Opening…</span>}
              </div>
              {gone > 0 && <p className="sm">{holes(gone, 'this version')}</p>}
              {mayEdit(item.project) && (
                <div className="row">
                  <button className="main" disabled={busy || !p} onClick={() => void go()}>
                    Bring it back
                  </button>
                  <button disabled={busy || !p} onClick={() => void twin()}>
                    Open it as a new drawing
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

function Size() {
  const d = ed.v.doc;
  const max = d.frames.length > 1 ? MAX_ANIM : MAX_STILL;
  const [w, setW] = useState(d.w);
  const [h, setH] = useState(d.h);
  const [ax, setX] = useState(1);
  const [ay, setY] = useState(1);
  const W = Math.round(w);
  const H = Math.round(h);
  const c = content(face(d, sharedPalette));
  const s = ed.v.sel && bounds(ed.v.sel);
  const put = (w: number, h: number, x: number, y: number) => {
    close();
    if (w === d.w && h === d.h && !x && !y) return;
    const n = resize(d, w, h, x, y);
    commit(
      {
        doc: d.ui ? stillMade(d, { ...n, ui: movedGuides(n, d.ui, d.w, d.h, x, y) }) : n,
        sel: null,
      },
      'Size of the canvas',
    );
  };
  return (
    <Dialog title="Size of the canvas" close={close}>
      <form
        className="col"
        onSubmit={e => {
          e.preventDefault();
          put(W, H, Math.round(((W - d.w) * ax) / 2), Math.round(((H - d.h) * ay) / 2));
        }}
      >
        <div className="row">
          <Num label="New width" v={w} min={1} max={max} set={setW} width={80} />
          <span className="dim">×</span>
          <Num label="New height" v={h} min={1} max={max} set={setH} width={80} />
          <span className="dim sm">
            now {d.w} × {d.h}
          </span>
        </div>
        <div className="row">
          <div className="nine" role="group" aria-label="Where the drawing stays">
            {[0, 1, 2].flatMap(y =>
              [0, 1, 2].map(x => (
                <button
                  type="button"
                  key={`${x}${y}`}
                  aria-label={`${['Top', 'Middle', 'Bottom'][y]} ${['left', 'centre', 'right'][x]}`}
                  aria-pressed={ax === x && ay === y}
                  className={ax === x && ay === y ? 'on' : ''}
                  onClick={() => {
                    setX(x);
                    setY(y);
                  }}
                />
              )),
            )}
          </div>
          <p className="dim sm">
            The drawing stays here. Nothing is scaled; what falls outside is cut off, and undo
            brings it back.
          </p>
        </div>
        <div className="row wrap">
          <button type="submit" className="main">
            Change the size
          </button>
          <button type="button" disabled={!c} onClick={() => c && put(c.w, c.h, -c.x, -c.y)}>
            Crop to what is painted
          </button>
          <button type="button" disabled={!s} onClick={() => s && put(s.w, s.h, -s.x, -s.y)}>
            Crop to the selection
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function FileDialogs() {
  const dlg = ui.use(u => u.dlg);
  const of = ui.use(u => u.of);
  return dlg === 'export' ? (
    <Export id={of} />
  ) : dlg === 'versions' ? (
    <Versions id={of} />
  ) : dlg === 'size' ? (
    <Size />
  ) : dlg === 'type' ? (
    <Type />
  ) : dlg === 'offers' ? (
    <Offers id={of} />
  ) : null;
}
