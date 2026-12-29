// The to-do list: art that a game still needs, written down here or asked for by an agent. After Fragor's.
import { useEffect, useRef, useState } from 'react';
import { MAX_ANIM, MAX_STILL, newDoc, newId, type Doc } from '../../engine/doc.ts';
import { STARTER, type Palette } from '../../engine/palette.ts';
import { api, fileUrl, type Item, type Todo, type TodoChange } from './api.ts';
import { asReference } from './draw/clip.ts';
import { createDrawing, openDrawing } from './draw/file.ts';
import { newHeights } from './draw/Heights.tsx';
import { choose } from './draw/session.ts';
import { ed } from './draw/state.ts';
import { createPalette, ensure, palettesOf } from './pal/pals.ts';
import { asPiece, KINDS as PIECES } from '../../engine/piece.ts';
import { PIECE_SIZES } from './New.tsx';
import { itemOf, lib, mayEdit, oops, pictureOf, projects, putTodo, toast, ui } from './store.ts';
import { ask, confirmed, I, IB, Icon, Num, openMenu } from './ui.tsx';

export const KINDS: Record<string, string> = {
  drawing: 'Drawing',
  texture: 'Texture',
  height: 'Height map',
  animation: 'Animation',
  pixel: 'Pixel art',
  ui: 'Game UI',
  other: 'Other',
};

const PRIO: Record<string, string> = { '1': 'High', '0': 'Normal', '-1': 'Low' };

const STATES: [Todo['status'], string][] = [
  ['look', 'Ready to look at'],
  ['doing', 'In progress'],
  ['open', 'Open'],
];

/** What a card of the library carries while it is dragged. */
export const DRAG = 'application/x-jada-item';

export const waitingFor = (l: Todo[], p: string) =>
  l
    .filter(t => t.status !== 'done' && t.status !== 'withdrawn' && (!p || t.project === p))
    .sort((a, b) => b.priority - a.priority || a.created.localeCompare(b.created));

const set = (t: Todo, c: TodoChange) => api.todo(t.id, c).then(putTodo, oops);

/** A drawing answers an entry; a picture is something to go by. */
export async function link(t: Todo, i: Item) {
  const k = i.kind === 'reference' ? 'refs' : 'items';
  if (i.kind === 'palette' || t[k].includes(i.id)) return;
  try {
    putTodo(await api.todo(t.id, { [k]: [...t[k], i.id] }));
    toast(
      k === 'refs'
        ? `"${i.name}" is a picture to go by for "${t.name}".`
        : `"${i.name}" belongs to "${t.name}" now.`,
    );
  } catch (e) {
    oops(e);
  }
}

/** The menu of a card: the same as dragging it onto an entry. */
export function linkMenu(at: { clientX: number; clientY: number }, i: Item) {
  const l = waitingFor(lib.v.todos, '').sort(
    (a, b) => +(b.project === i.project) - +(a.project === i.project),
  );
  openMenu({ ...at, preventDefault() {} }, [
    { text: `"${i.name}" belongs to:` },
    ...(l.length
      ? l.slice(0, 40).map(t => {
          const on = t.items.includes(i.id) || t.refs.includes(i.id);
          return {
            label: t.name + (t.project && t.project !== i.project ? ` (${t.project})` : '') + (on ? '  ✓' : ''),
            off: on,
            run: () => void link(t, i),
          };
        })
      : [{ text: 'There are no open entries.' }]),
  ]);
}

/** Makes the drawing an entry asks for, with everything it says, and opens it. */
export async function startOn(t: Todo) {
  try {
    const mode = t.kind === 'pixel' ? 'pixel' : 'draw';
    const [W, H] = mode === 'pixel' ? ui.v.small : ui.v.size;
    const most = t.frames.length > 1 ? MAX_ANIM : MAX_STILL;
    const w = Math.min(most, t.w || W);
    const h = Math.min(most, t.h || H);
    const n = t.items.filter(id => itemOf(id)).length;
    const has = palettesOf(t.project).find(p => p.project === t.project && t.project);
    const known = t.palette && itemOf(t.palette) && !itemOf(t.palette)!.deleted ? t.palette : '';
    let doc: Doc;
    if (t.kind === 'height') {
      doc = newHeights(w, h);
    } else {
      let use: string | Palette = known || has?.id || '';
      if (!use) {
        use = t.project ? (await createPalette(t.project, t.project, STARTER())).id : STARTER();
      }
      if (typeof use === 'string') await ensure([use]);
      doc = newDoc(w, h, use, mode);
    }
    if (t.kind === 'texture') doc = { ...doc, wrap: true };
    if (t.kind === 'ui') {
      const said = `${t.name} ${t.note}`.toLowerCase();
      const k = PIECES.find(([k]) => new RegExp(k === 'tick' ? 'tick|check' : `\\b${k}`).test(said))?.[0] ?? 'window';
      if (!t.w || !t.h) {
        doc = newDoc(
          ...PIECE_SIZES[k][0],
          doc.layers[0]!.pal.startsWith('own:') ? Object.values(doc.own)[0]! : doc.layers[0]!.pal,
          mode,
        );
      }
      doc = asPiece(doc, k);
    }
    if (t.frames.length && !doc.ui) {
      doc = {
        ...doc,
        frames: t.frames.map((name, i) => ({
          id: i ? newId() : doc.frames[0]!.id,
          hold: 1,
          name,
        })),
      };
    }
    const i = await createDrawing({
      name: n ? `${t.name} ${n + 1}` : t.name,
      project: t.project,
      w,
      h,
      pal: '',
      mode,
      doc,
    });
    if (!i) return;
    putTodo(await api.todo(t.id, { items: [...t.items, i.id] }));
    const paint = ed.v.layer;
    for (const id of t.refs) {
      const r = itemOf(id);
      const src = r && (r.kind === 'reference' ? r.files[0] && fileUrl(r, r.files[0]) : r.docRev ? pictureOf(r) : '');
      if (src) await asReference(await (await fetch(src)).blob());
    }
    if (t.refs.length) choose({ layer: paint, tool: 'brush' });
  } catch (e) {
    oops(e);
  }
}

/** Writing an entry down, or changing one. */
function Form({ t, project, done }: { t?: Todo; project: string; done: () => void }) {
  const [v, setV] = useState({
    name: t?.name ?? '',
    note: t?.note ?? '',
    project: t?.project ?? project,
    kind: t?.kind ?? 'drawing',
    priority: String(t?.priority ?? 0),
    palette: t?.palette ?? '',
    frames: t?.frames.join(', ') ?? '',
    person: t?.person ?? '',
    personId: t?.personId ?? '',
  });
  const [size, setSize] = useState<[number, number]>([t?.w ?? 0, t?.h ?? 0]);
  const [busy, setBusy] = useState(false);

  const on = (k: keyof typeof v) => (e: { target: { value: string } }) =>
    setV(x => ({ ...x, [k]: e.target.value }));
  const items = lib.use(l => l.items);
  const prefs = lib.use(l => l.prefs);
  const people = lib.use(l => l.people);
  const pals = palettesOf(v.project, items);

  const save = async () => {
    setBusy(true);
    try {
      const c: TodoChange = {
        ...v,
        priority: +v.priority,
        w: Math.round(size[0]),
        h: Math.round(size[1]),
        frames: v.frames.split(',').map(f => f.trim()).filter(Boolean),
      };
      putTodo(t ? await api.todo(t.id, c) : await api.addTodo(c));
      done();
    } catch (e) {
      oops(e);
      setBusy(false);
    }
  };

  return (
    <form
      className="todo-form col"
      aria-label={t ? `Change ${t.name}` : 'New entry'}
      onSubmit={e => {
        e.preventDefault();
        if (v.name.trim()) void save();
      }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Escape') done();
      }}
    >
      <input
        autoFocus
        aria-label="What is needed"
        placeholder="What is needed?"
        maxLength={120}
        value={v.name}
        onChange={on('name')}
      />
      <textarea
        aria-label="Note"
        placeholder="Note: where it is seen, what it should look like"
        rows={3}
        maxLength={4000}
        value={v.note}
        onChange={on('note')}
      />
      <div className="two">
        <label>
          Kind
          <select value={v.kind} onChange={on('kind')}>
            {Object.entries(KINDS).map(([k, n]) => (
              <option key={k} value={k}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          Priority
          <select value={v.priority} onChange={on('priority')}>
            {['1', '0', '-1'].map(k => (
              <option key={k} value={k}>{PRIO[k]}</option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Project
        <input
          aria-label="Project of the entry"
          list="todo-projects"
          placeholder="None"
          maxLength={80}
          value={v.project}
          onChange={on('project')}
        />
        <datalist id="todo-projects">
          {projects(items, prefs).map(p => (
            <option key={p} value={p} />
          ))}
        </datalist>
      </label>
      <div>
        <span className="dim sm">Size in pixels, 0 if it does not matter</span>
        <div className="row">
          <Num label="Wanted width" v={size[0]} min={0} max={MAX_STILL} set={w => setSize([w, size[1]])} width={74} />
          <span className="dim">×</span>
          <Num label="Wanted height" v={size[1]} min={0} max={MAX_STILL} set={h => setSize([size[0], h])} width={74} />
        </div>
      </div>
      <label>
        Colours
        <select aria-label="Colours of the entry" value={v.palette} onChange={on('palette')}>
          <option value="">Any, or those of the project</option>
          {pals.map(p => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
      </label>
      <label>
        Pictures
        <input aria-label="Pictures" placeholder="front, side, back" value={v.frames} onChange={on('frames')} />
      </label>
      <label>
        Who does it
        {people.length > 0 && (
          <select
            aria-label="Pick a person"
            value={v.personId}
            onChange={e => {
              const p = people.find(x => x.id === e.target.value);
              setV(x => ({ ...x, personId: p?.id ?? '', person: p ? p.name : '' }));
            }}
          >
            <option value="">Free name below, or choose…</option>
            {people.map(p => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        )}
        <input
          aria-label="Who does it"
          maxLength={80}
          value={v.person}
          onChange={e => setV(x => ({ ...x, person: e.target.value, personId: '' }))}
        />
      </label>
      <div className="row">
        <button className="main" disabled={busy || !v.name.trim()}>{t ? 'Save' : 'Add'}</button>
        <button type="button" className="ghost" onClick={done}>Cancel</button>
      </div>
    </form>
  );
}

const assigneeName = (t: Todo) =>
  (t.personId && lib.v.people.find(p => p.id === t.personId)?.name) || t.person;

const facts = (t: Todo, all: boolean) => {
  const who = assigneeName(t);
  return [
    KINDS[t.kind],
    all && t.project,
    t.w && t.h ? `${t.w} × ${t.h}` : '',
    t.palette && itemOf(t.palette)?.name,
    t.frames.join(', '),
    who && `for ${who}`,
    !t.ref && t.from && `from ${t.from}`,
  ]
    .filter(Boolean)
    .join(' · ');
};

const remove = async (t: Todo) => {
  if (await confirmed(`Delete "${t.name}"?`, 'The entry is gone for good. Its drawings stay.', 'Delete')) {
    try {
      await api.dropTodo(t.id);
      putTodo(t, true);
    } catch (e) {
      oops(e);
    }
  }
};

const answer = async (t: Todo) => {
  const r = await ask(`Your reply to "${t.name}"`, t.reply || ' ', 'Save the reply');
  if (r !== null) void set(t, { reply: r });
};

function Entry({ t, all, focused }: { t: Todo; all: boolean; focused?: boolean }) {
  const [form, setForm] = useState(false);
  const [over, setOver] = useState(false);
  const items = lib.use(l => l.items);
  const myRoles = lib.use(l => l.myRoles);
  void myRoles;
  const may = mayEdit(t.project);
  const of = (ids: string[]) => ids.flatMap(id => items.find(i => i.id === id && !i.deleted) ?? []);
  const made = of(t.items);
  const refs = of(t.refs);

  if (form) return <Form t={t} project={t.project} done={() => setForm(false)} />;

  const more = (e: React.MouseEvent) =>
    openMenu(e, [
      { label: 'Change…', run: () => setForm(true) },
      { label: t.reply ? 'Change your reply…' : 'Reply…', run: () => void answer(t) },
      ...(made.length ? [{ label: 'Start another drawing', run: () => void startOn(t) }] : []),
      '-',
      ...STATES.filter(([s]) => s !== t.status).map(([s, n]) => ({
        label: `Set to: ${n.toLowerCase()}`,
        run: () => void set(t, { status: s }),
      })),
      '-',
      ...[...made, ...refs].map(i => ({
        label: `Unlink "${i.name}"`,
        run: () =>
          void set(t, {
            items: t.items.filter(x => x !== i.id),
            refs: t.refs.filter(x => x !== i.id),
          }),
      })),
      ...(made.length + refs.length ? ['-' as const] : []),
      { label: 'Delete', bad: true, run: () => void remove(t) },
    ]);

  const drop = may
    ? {
        onDragOver: (e: React.DragEvent) => {
          if (e.dataTransfer.types.includes(DRAG)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'link';
            setOver(true);
          }
        },
        onDragLeave: (e: React.DragEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
        },
        onDrop: (e: React.DragEvent) => {
          const i = itemOf(e.dataTransfer.getData(DRAG));
          if (!i) return;
          e.preventDefault();
          e.stopPropagation();
          setOver(false);
          void link(t, i);
        },
      }
    : {};

  return (
    <article
      className={`todo ${over ? 'over' : ''} ${t.priority > 0 ? 'high' : ''} ${focused ? 'focused' : ''}`}
      data-todo-id={t.id}
      aria-label={t.name}
      onContextMenu={may ? more : undefined}
      {...drop}
    >
      <div className="row head">
        <input
          type="checkbox"
          aria-label={`Done: ${t.name}`}
          data-tip="Tick it off"
          checked={false}
          disabled={!may}
          onChange={() => void set(t, { status: 'done' })}
        />
        <h3 className="grow">{t.name}</h3>
        {t.priority !== 0 && <span className="prio">{PRIO[t.priority]}</span>}
        {may && <IB i={I.more} tip={`More for "${t.name}"`} run={more} />}
      </div>
      {t.note && <p className="dim note">{t.note}</p>}
      <div className="row wrap sm dim">
        {facts(t, all)}
        {t.ref && t.from && <span className="source" data-tip={t.ref}>from {t.from}</span>}
      </div>
      {t.reason && <p className="sm reason">Look again: {t.reason}</p>}
      {t.reply && <p className="sm reply">Your reply: {t.reply}</p>}
      {refs.length > 0 && (
        <div className="row wrap">
          {refs.map(r => (
            <img
              key={r.id}
              className="ref"
              alt={r.name}
              data-tip={`To go by: ${r.name}`}
              src={r.kind === 'reference' ? (r.files[0] ? fileUrl(r, r.files[0]) : '') : pictureOf(r)}
            />
          ))}
        </div>
      )}
      {made.map(i => (
        <button
          key={i.id}
          className="small made row"
          data-tip={i.ready ? 'Ready for the games' : 'Not marked ready yet'}
          onClick={() => void openDrawing(i.id)}
        >
          <span className={`mark ${i.ready ? 'ready' : ''}`}>
            <Icon p={i.ready ? I.ready : I.draw} s={12} />
          </span>
          <span className="cut">{i.name}</span>
        </button>
      ))}
      {may && !made.length && (
        <div className="row">
          <button className="small" onClick={() => void startOn(t)}>Start</button>
        </div>
      )}
    </article>
  );
}

export function TodoPanel() {
  const todos = lib.use(l => l.todos);
  const project = ui.use(u => u.project);
  const focusTodo = ui.use(u => u.focusTodo);
  const [add, setAdd] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const pastRef = useRef<HTMLDetailsElement>(null);
  const open = waitingFor(todos, project);
  const past = todos
    .filter(t => (t.status === 'done' || t.status === 'withdrawn') && (!project || t.project === project))
    .sort((a, b) => b.updated.localeCompare(a.updated));
  const others = waitingFor(todos, '').length - open.length;
  const myRoles = lib.use(l => l.myRoles);
  void myRoles;
  const may = mayEdit(project);

  useEffect(() => {
    if (!focusTodo) return;
    if (past.some(t => t.id === focusTodo) && pastRef.current) {
      pastRef.current.open = true;
    }
    panelRef.current
      ?.querySelector<HTMLElement>(`[data-todo-id="${CSS.escape(focusTodo)}"]`)
      ?.scrollIntoView({ block: 'center' });
    const timer = window.setTimeout(() => {
      if (ui.v.focusTodo === focusTodo) ui.set({ focusTodo: '' });
    }, 4000);
    return () => clearTimeout(timer);
  }, [focusTodo, todos]);

  return (
    <aside ref={panelRef} className="right todos" aria-label="To do">
      <header className="row">
        <h2 className="grow">To do</h2>
        {may && (
          <button
            className={`small ${add ? 'on' : ''}`}
            aria-expanded={add}
            onClick={() => setAdd(!add)}
          >
            Add
          </button>
        )}
      </header>
      {add && <Form project={project} done={() => setAdd(false)} />}
      {STATES.map(([s, n]) => {
        const l = open.filter(t => t.status === s);
        return (
          l.length > 0 && (
            <section key={s} aria-label={n}>
              <h2 className="group">
                {n} <span className="dim">{l.length}</span>
              </h2>
              {l.map(t => (
                <Entry key={t.id} t={t} all={!project} focused={focusTodo === t.id} />
              ))}
            </section>
          )
        );
      })}
      {!open.length && !add && (
        <p className="dim sm">
          Nothing to do here. Write down what your game still needs. Agents can ask for art here too.
        </p>
      )}
      {open.length > 0 && may && (
        <p className="dim sm">Drag a drawing or a reference onto an entry to link them.</p>
      )}
      {others > 0 && (
        <button className="small ghost" onClick={() => ui.set({ project: '' })}>
          {others} more in other projects
        </button>
      )}
      {past.length > 0 && (
        <details ref={pastRef} className="past">
          <summary>Done ({past.length})</summary>
          {past.slice(0, 200).map(t => (
            <div key={t.id} data-todo-id={t.id} className={`row ${focusTodo === t.id ? 'focused' : ''}`}>
              <span className="cut grow">{t.name}</span>
              {t.status === 'withdrawn' && (
                <span className="dim sm" data-tip={t.reason || undefined}>not needed</span>
              )}
              {may && (
                <IB
                  i={I.more}
                  tip={`More for "${t.name}"`}
                  run={e =>
                    openMenu(e, [
                      { label: 'Open it again', run: () => void set(t, { status: 'open' }) },
                      { label: t.reply ? 'Change your reply…' : 'Reply…', run: () => void answer(t) },
                      { label: 'Delete', bad: true, run: () => void remove(t) },
                    ])
                  }
                />
              )}
            </div>
          ))}
        </details>
      )}
    </aside>
  );
}

/** While drawing: what the entry of this drawing says. */
export function TaskNote({ id }: { id: string }) {
  const l = lib.use(l => l.todos).filter(t => t.items.includes(id));
  return (
    <div className="col task">
      {l.map(t => (
        <div key={t.id} className="col">
          <h3>{t.name}</h3>
          {t.note && <p className="note">{t.note}</p>}
          <p className="sm dim">{facts(t, true)}{t.ref && t.from ? ` · from ${t.from}` : ''}</p>
          {t.reason && <p className="sm reason">Look again: {t.reason}</p>}
          {t.reply && <p className="sm reply">Your reply: {t.reply}</p>}
        </div>
      ))}
    </div>
  );
}
