import { useEffect, useRef, useState } from 'react';
import { createDrawing } from './draw/file.ts';
import { readAse } from '../../engine/ase.ts';
import { api, fileUrl, type Draft, type Item } from './api.ts';
import { copyItem, renameItem, when } from './draw/Files.tsx';
import { DRAWS, file, leave, markReady, openDrawing, tab, waiting } from './draw/file.ts';
import { suggested } from './draw/Offers.tsx';
import { DRAG, linkMenu, TodoPanel } from './Todo.tsx';
import { ask, confirmed, Dialog, I, IB, Icon, openMenu } from './ui.tsx';
import { dropItem, lib, mayEdit, oops, pictureOf, projects, putItem, toast, ui, unmake } from './store.ts';

const TIDY: [typeof ui.v.tidy, string][] = [
  ['changed', 'Last changed'],
  ['name', 'By name'],
  ['made', 'Newest first'],
];

const SHELVES: [typeof ui.v.shelf, string][] = [
  ['drawing', 'Drawings'],
  ['reference', 'References'],
  ['bin', 'Bin'],
];

const put = async (i: Item, c: Partial<Item>) => {
  try {
    putItem(await api.save(i.id, { rev: i.rev, ...c }));
  } catch (e) {
    oops(e);
  }
};

const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean);

/** Every word must be in the name, the project or a tag; #word only in the tags. */
export const matches = (i: Item, q: string) =>
  words(q).every(w =>
    w[0] === '#'
      ? i.tags.some(t => t.toLowerCase().startsWith(w.slice(1)))
      : [i.name, i.project, ...i.tags].some(t => t.toLowerCase().includes(w)),
  );

export async function addPictures(files: Iterable<File>, project: string) {
  let n = 0;
  let some = false;
  for (const f of files) {
    if (/^image\/(png|jpeg|webp|gif)$/.test(f.type)) {
      some = true;
      let id = '';
      try {
        id = (await api.create({
          kind: 'reference',
          name: f.name.replace(/\.\w+$/, '') || 'Picture',
          project,
          tags: [],
        })).id;
        putItem(await api.file(id, 'picture.' + f.type.slice(6).replace('jpeg', 'jpg'), f));
        n++;
      } catch (e) {
        oops(e);
        if (id) void unmake(id);
      }
    }
  }
  if (n) toast(n === 1 ? 'One reference added.' : `${n} references added.`);
  else if (!some) toast('Only pictures can be added here.', true);
}

async function bin(i: Item) {
  try {
    if (file.v.item?.id === i.id) await leave();
    putItem(await api.bin(i.id, tab));
    toast(`"${i.name}" is in the bin for 30 days.`);
  } catch (e) {
    oops(e);
  }
}

/** Deletes these for good: drawings first, because palettes stay as long as a drawing uses them. */
async function erase(l: Item[]) {
  const many = l.length > 1;
  if (!l.length || !(await confirmed(
    many ? `Delete ${l.length} things for good?` : `Delete "${l[0]!.name}" for good?`,
    'This cannot be undone. Only the nightly copy still has it, for a while.',
    many ? 'Empty the bin' : 'Delete for good',
  ))) {
    return;
  }
  let gone = 0;
  let why = '';
  for (const i of [...l].sort((a, b) => +(a.kind === 'palette') - +(b.kind === 'palette'))) {
    try {
      await api.erase(i.id);
      dropItem(i.id);
      gone++;
    } catch (e) {
      why = (e as Error).message;
    }
  }
  if (why) toast(gone ? `${gone} deleted. ${why}` : why, true);
  else toast(many ? 'The bin is empty.' : 'Deleted.');
}

function Card({ i, wait, look }: { i: Item; wait: boolean; look: (i: Item) => void }) {
  const lock = lib.use(l => l.locks[i.id]);
  const here = file.use(f => f.item?.id === i.id);
  const myRoles = lib.use(l => l.myRoles);
  void myRoles;
  const may = mayEdit(i.project);
  const moved = i.ready && i.ready.docRev !== i.docRev;
  const all = lib.use(l => l.items);
  const prefs = lib.use(l => l.prefs);
  const gone = !!i.deleted;
  const draw = i.kind === 'drawing';
  const sug = suggested(i).length;

  const open = () => {
    if (gone) return;
    if (draw) void openDrawing(i.id);
    else look(i);
  };

  const move = (e: { clientX: number; clientY: number }) =>
    openMenu(
      { ...e, clientX: e.clientX, clientY: e.clientY, preventDefault() {} },
      [
        ...['', ...projects(all, prefs)].map(p => ({
          label: (p || 'No project') + (p === i.project ? '  ✓' : ''),
          run: () => void put(i, { project: p }),
        })),
        '-',
        {
          label: 'New project…',
          run: () =>
            void ask('Name of the new project', '', 'Move there').then(n => {
              if (n) void put(i, { project: n });
            }),
        },
      ],
    );

  const tags = async () => {
    const t = await ask('Tags, with commas between them', i.tags.join(', ') || ' ', 'Set the tags');
    if (t !== null) {
      void put(i, { tags: [...new Set(t.split(',').map(x => x.trim()).filter(Boolean))] });
    }
  };

  const menu = (e: React.MouseEvent) =>
    openMenu(
      e,
      gone
        ? [
            { label: 'Bring it back', run: () => void api.restore(i.id).then(putItem, oops), off: !may },
            '-',
            { label: 'Delete for good…', run: () => void erase([i]), bad: true, off: !may },
          ]
        : [
            { label: draw ? 'Open' : 'Look at it', run: open },
            '-',
            { label: 'Rename…', run: () => void renameItem(i), off: !may },
            { label: 'Tags…', run: () => void tags(), off: !may },
            { label: 'Move to a project…', run: () => move(e), off: !may },
            { label: 'Duplicate', run: () => void copyItem(i), off: !may },
            ...(i.kind === 'palette'
              ? []
              : [{ label: 'Link to an entry…', run: () => linkMenu(e, i), off: !may }]),
            ...(sug
              ? [{ label: 'Look at the suggested version…', run: () => ui.set({ dlg: 'offers', of: i.id }) }]
              : []),
            ...(draw
              ? [
                  '-' as const,
                  {
                    label: i.ready ? (moved ? 'Mark ready again' : 'Ready ✓') : 'Mark ready',
                    run: () => void markReady(i.id, true),
                    off: !may || !i.docRev || (!!i.ready && !moved),
                  },
                  ...(i.ready
                    ? [{ label: 'Not ready any more', run: () => void markReady(i.id, false), off: !may }]
                    : []),
                  { label: 'Export a picture…', run: () => ui.set({ dlg: 'export', of: i.id }), off: !i.docRev },
                  { label: 'Older versions…', run: () => ui.set({ dlg: 'versions', of: i.id }) },
                ]
              : []),
            '-',
            { label: 'Put in the bin', run: () => void bin(i), bad: true, off: !may },
          ],
    );

  const pic = draw
    ? (i.docRev ? pictureOf(i) : '')
    : i.files[0]
      ? fileUrl(i, i.files[0])
      : '';

  return (
    <li
      className={`card ${here ? 'here' : ''}`}
      onContextMenu={menu}
      draggable={may && !gone}
      onDragStart={e => {
        e.dataTransfer.setData(DRAG, i.id);
        e.dataTransfer.effectAllowed = 'link';
      }}
    >
      <button className="face" aria-label={i.name} onClick={open} disabled={gone}>
        <span className="pic">
          {pic ? (
            <img
              loading="lazy"
              className={i.data?.w < 200 && i.data?.h < 150 ? 'tiny' : ''}
              alt=""
              src={pic}
              draggable={false}
            />
          ) : (
            <Icon p={i.kind === 'palette' ? I.palettes : I.picture} s={26} />
          )}
        </span>
      </button>
      <div className="row foot">
        <span className="cut grow" data-tip={`${i.name}  ·  changed ${when(i.updated)}`}>
          {i.name}
        </span>
        {wait && (
          <span className="mark" data-tip="Changes wait in this browser. They are saved when you open it">
            <Icon p={I.clock} s={13} />
          </span>
        )}
        {lock && !here && (
          <span
            className="mark"
            data-tip={`${DRAWS(lock).replace(/,$/, '')} ${DRAWS(lock).startsWith('You') ? 'have' : 'has'} it open`}
          >
            <Icon p={I.lock} s={13} />
          </span>
        )}
        {i.ready && (
          <span
            className={`mark ${moved ? 'moved' : 'ready'}`}
            data-tip={moved ? 'Ready, but changed since' : `Ready since ${when(i.ready.at)}`}
          >
            <Icon p={I.ready} s={13} />
          </span>
        )}
        <IB i={I.more} tip={`More for ${i.name}`} run={menu} />
      </div>
      <div className="row sm dim meta">
        {draw && i.data?.w && <span className="mono">{i.data.w} × {i.data.h}</span>}
        {i.data?.frames > 1 && <span>{i.data.frames} frames</span>}
        {sug > 0 && (
          <button className="tag sug" onClick={() => ui.set({ dlg: 'offers', of: i.id })}>
            {sug === 1 ? 'Suggested version' : `${sug} suggested versions`}
          </button>
        )}
        {i.by && <span data-tip="An agent handed this in">{i.by}</span>}
        {i.tags.map(t => (
          <button key={t} className="tag" onClick={() => ui.set({ find: '#' + t })}>
            {t}
          </button>
        ))}
      </div>
    </li>
  );
}

export function LibraryRoom() {
  const { items, ready, prefs, damaged, myRoles } = lib.usePick(l => ({ items: l.items, ready: l.ready, prefs: l.prefs, damaged: l.damaged, myRoles: l.myRoles }));
  void myRoles;
  const { project, shelf, tidy, find } = ui.usePick(u => ({ project: u.project, shelf: u.shelf, tidy: u.tidy, find: u.find }));
  const [wait, setWait] = useState<Draft[]>([]);
  const [look, setLook] = useState<Item | null>(null);
  const [over, setOver] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const may = mayEdit(project);

  useEffect(() => {
    void waiting().then(setWait);
  }, [items]);

  const here = items.filter(
    i => (!project || i.project === project) && (shelf === 'bin' ? !!i.deleted : !i.deleted && i.kind === shelf),
  );
  const l = here
    .filter(i => matches(i, find))
    .sort((a, b) =>
      tidy === 'name'
        ? a.name.localeCompare(b.name, undefined, { numeric: true })
        : tidy === 'made'
          ? b.created.localeCompare(a.created)
          : b.updated.localeCompare(a.updated),
    );
  const groups = project ? [project] : ['', ...projects(items, prefs)].filter(p => l.some(i => i.project === p));
  const lost = wait.filter(d => !items.some(i => i.id === d.id && !i.deleted));

  const pickAse = useRef<HTMLInputElement>(null);
  const openAse = async (f: File) => {
    try {
      const { doc, notes } = await readAse(new Uint8Array(await f.arrayBuffer()));
      if (
        await createDrawing({
          name: f.name.replace(/\.[^.]*$/, ''),
          project,
          w: doc.w,
          h: doc.h,
          pal: '',
          mode: 'pixel',
          doc,
        }) &&
        notes.length
      ) {
        toast(notes.join(' '));
      }
    } catch (e) {
      oops(e);
    }
  };

  const drop = (e: React.DragEvent) => {
    e.preventDefault();
    setOver(false);
    const ase = [...e.dataTransfer.files].find(f => /\.(ase|aseprite)$/i.test(f.name));
    if (may && ase) return void openAse(ase);
    if (may && e.dataTransfer.files.length) {
      ui.set({ shelf: 'reference' });
      void addPictures([...e.dataTransfer.files], project);
    }
  };

  return (
    <div
      className="library"
      onDragOver={e => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
      }}
      onDrop={drop}
    >
      <div className="bar" role="toolbar" aria-label="Library">
        <span className="seg">
          {SHELVES.map(([id, n]) => (
            <button
              key={id}
              className={`small ${shelf === id ? 'on' : ''}`}
              aria-pressed={shelf === id}
              onClick={() => ui.set({ shelf: id })}
            >
              {n}
            </button>
          ))}
        </span>
        <input
          type="search"
          aria-label="Search"
          placeholder="Search names and #tags"
          value={find}
          onChange={e => ui.set({ find: e.target.value })}
          style={{ width: 210 }}
        />
        <label>
          Order{' '}
          <select
            aria-label="Order"
            value={tidy}
            onChange={e => ui.set({ tidy: e.target.value as typeof tidy })}
          >
            {TIDY.map(([id, n]) => (
              <option key={id} value={id}>{n}</option>
            ))}
          </select>
        </label>
        <span className="end" />
        {shelf === 'bin' && may && (
          <button
            className="small bad"
            disabled={!here.length}
            data-tip={project ? `What is in the bin of ${project}` : 'Everything in the bin'}
            onClick={() => void erase(here)}
          >
            Empty the bin…
          </button>
        )}
        {shelf === 'reference' && may && (
          <>
            <input
              ref={pick}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              onChange={e => {
                void addPictures([...(e.target.files ?? [])], project);
                e.target.value = '';
              }}
            />
            <button className="small" onClick={() => pick.current?.click()}>Add pictures…</button>
          </>
        )}
        {shelf === 'drawing' && may && (
          <>
            <input
              ref={pickAse}
              type="file"
              accept=".ase,.aseprite"
              hidden
              aria-label="Aseprite file"
              onChange={e => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void openAse(f);
              }}
            />
            <button
              className="small"
              data-tip="With layers, frames, tags, tiles and palette"
              onClick={() => pickAse.current?.click()}
            >
              Open an Aseprite file…
            </button>
          </>
        )}
        {may && (
          <button className="main small" onClick={() => ui.set({ dlg: 'new' })}>New drawing…</button>
        )}
      </div>
      <div className="desk">
        <main className={`shelf ${over ? 'over' : ''}`}>
          {!!damaged.length && (
            <p className="advice">
              The server can't read {damaged.join(', ')}. {damaged.length === 1 ? 'It was' : 'They were'} left as{' '}
              {damaged.length === 1 ? 'it is' : 'they are'}, and everything else works. The nightly copy still has{' '}
              {damaged.length === 1 ? 'it' : 'them'}: "Bring something back" in docs/OPERATIONS.md says how.
            </p>
          )}
          {!!lost.length && (
            <p className="advice">
              {lost.map(d => `"${d.name}"`).join(', ')} {lost.length === 1 ? 'has' : 'have'} changes that are only in
              this browser, and the drawing is in the bin. Bring it back from there and open it.
            </p>
          )}
          {ready && !here.length ? (
            <div className="empty">
              <Icon p={shelf === 'bin' ? I.bin : I.library} s={34} />
              <h1>{shelf === 'bin' ? 'The bin is empty' : 'Nothing here yet'}</h1>
              <p className="dim">
                {shelf === 'bin'
                  ? 'What you delete stays here for 30 days.'
                  : shelf === 'reference'
                    ? 'Drop pictures here to draw after them.'
                    : project
                      ? `Drawings of ${project} will be here.`
                      : 'Your drawings will be here.'}
              </p>
              {shelf === 'drawing' && may && (
                <button className="main" onClick={() => ui.set({ dlg: 'new' })}>New drawing…</button>
              )}
            </div>
          ) : ready && !l.length ? (
            <div className="empty">
              <h1>Nothing fits "{find}"</h1>
              <button onClick={() => ui.set({ find: '' })}>Show everything</button>
            </div>
          ) : (
            groups.map(g => (
              <section key={g} aria-label={g || 'No project'}>
                {!project && <h2>{g || 'No project'}</h2>}
                <ul className="cards">
                  {l.filter(i => project || i.project === g).map(i => (
                    <Card key={i.id} i={i} wait={wait.some(d => d.id === i.id)} look={setLook} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </main>
        <TodoPanel />
      </div>
      {look && (
        <Dialog title={look.name} close={() => setLook(null)}>
          <div className="preview tall">
            {look.files[0] && <img src={fileUrl(look, look.files[0])} alt={look.name} />}
          </div>
        </Dialog>
      )}
    </div>
  );
}
