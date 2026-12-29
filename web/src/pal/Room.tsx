// The room for the shared palettes.
import { useEffect, useRef, useState } from 'react';
import { coloursOf, readPaletteFile, toGpl, toHex, toJasc, type Colour } from '../../../engine/palfile.ts';
import { colourOf, paletteOf, tableOf, type Palette } from '../../../engine/palette.ts';
import { STARTERS } from '../../../engine/starters.ts';
import { api, fileSafe, type Item } from '../api.ts';
import { pixels } from '../draw/clip.ts';
import { renameItem, save } from '../draw/Files.tsx';
import { openDrawing } from '../draw/file.ts';
import { shared } from '../draw/state.ts';
import { itemOf, lib, mayEdit, oops, projects, putItem, toast, ui } from '../store.ts';
import { Dialog, I, IB, Icon, Num, openMenu } from '../ui.tsx';
import { Book, Strip, type View } from './Editor.tsx';
import { addShared, canUndo, createPalette, load, palettesOf, undoPalette } from './pals.ts';

const inText = (l: readonly Colour[]) => paletteOf(l.map(s => (s.name ? [s.c, s.name] : s.c)));

function New({ close, project, chosen }: { close: () => void; project: string; chosen: (id: string) => void }) {
  const [name, setName] = useState(project || 'Palette');
  const [from, setFrom] = useState<{ id: string; make: () => Palette }>(STARTERS[0]!);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const [most, setMost] = useState(32);
  const [pic, setPic] = useState<Uint8ClampedArray | null>(null);
  const [read, setRead] = useState<Palette | null>(null);

  const take = async (f: File) => {
    try {
      if (f.type.startsWith('image/')) {
        setPic((await pixels(f, 1024)).px);
        setFrom({ id: 'file', make: () => paletteOf([]) });
      } else {
        setPic(null);
        const l = readPaletteFile(new Uint8Array(await f.arrayBuffer()));
        if (!l.length) throw new Error('No colours were found in this file.');
        setRead(inText(l.slice(0, 223)));
        if (l.length > 223) toast('A palette holds 223 colours. The first ones were taken.', true);
        setFrom({ id: 'file', make: () => paletteOf([]) });
      }
      setName(f.name.replace(/\.\w+$/, ''));
    } catch (e) {
      oops(e);
    }
  };

  useEffect(() => {
    if (pic) setRead(inText(coloursOf(pic, most).map(c => ({ c }))));
  }, [pic, most]);

  const p = from.id === 'file' ? read : null;

  const go = async () => {
    setBusy(true);
    try {
      chosen((await createPalette(name.trim() || 'Palette', project, p ?? from.make())).id);
      close();
    } catch (e) {
      oops(e);
      setBusy(false);
    }
  };

  return (
    <Dialog title="A new palette" close={close}>
      <form
        className="col"
        onSubmit={e => {
          e.preventDefault();
          void go();
        }}
        onDragOver={e => e.preventDefault()}
        onDrop={e => {
          e.preventDefault();
          const f = e.dataTransfer.files[0];
          if (f) void take(f);
        }}
      >
        <label>
          Name
          <input aria-label="Name of the palette" value={name} onChange={e => setName(e.target.value)} />
        </label>
        <div className="palettes" role="radiogroup" aria-label="Start with">
          {STARTERS.map(s => (
            <button
              type="button"
              key={s.id}
              role="radio"
              aria-checked={from.id === s.id}
              className={from.id === s.id ? 'on' : ''}
              onClick={() => setFrom(s)}
            >
              <span>
                {s.name} <span className="dim sm">{s.about}</span>
              </span>
              <Strip p={s.make()} />
            </button>
          ))}
          {read && (
            <button
              type="button"
              role="radio"
              aria-checked={from.id === 'file'}
              className={from.id === 'file' ? 'on' : ''}
              onClick={() => setFrom({ id: 'file', make: () => read })}
            >
              <span>
                From the file <span className="dim sm">{read.slots.length} colours</span>
              </span>
              <Strip p={read} />
            </button>
          )}
        </div>
        <div className="row wrap">
          <input
            ref={file}
            type="file"
            hidden
            aria-label="Palette file"
            accept=".gpl,.pal,.hex,.txt,image/png,image/jpeg,image/webp,image/gif"
            onChange={e => {
              const f = e.target.files?.[0];
              if (f) void take(f);
              e.target.value = '';
            }}
          />
          <button type="button" onClick={() => file.current?.click()}>From a file or picture…</button>
          {pic && from.id === 'file' && (
            <label className="row">
              At most <Num label="Most colours" v={most} min={2} max={223} set={v => setMost(Math.round(v))} />
            </label>
          )}
          <span className="dim sm">GPL, PAL, hex lists, or the colours of a picture</span>
        </div>
        <div className="row">
          <button type="submit" className="main" disabled={busy}>Make it</button>
          <button type="button" onClick={close}>Cancel</button>
        </div>
      </form>
    </Dialog>
  );
}

export function PalettesRoom() {
  const items = lib.use(l => l.items);
  const ready = lib.use(l => l.ready);
  const meRole = lib.use(l => l.me.role);
  const myRoles = lib.use(l => l.myRoles);
  void meRole;
  void myRoles;
  const project = ui.use(u => u.project);
  const of = ui.use(u => u.of);
  const pals = shared.use(s => s.pals);
  const all = palettesOf(project, items).filter(i => !project || i.project === project || i.id === of);
  const id = all.some(i => i.id === of) ? of : all[0]?.id ?? '';
  const [fresh, setFresh] = useState(false);
  const [n, setN] = useState(1);
  const [variant, setVariant] = useState('');
  const [use, setUse] = useState<{ id: string; slots: number[] }[]>([]);
  const item = itemOf(id);
  const p = pals[id];
  const may = mayEdit(item?.project ?? project);
  const add = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setVariant('');
    if (!id) return;
    if (!shared.v.pals[id]) load(id).catch(oops);
    let on = true;
    setUse([]);
    api.uses(id).then(
      u => {
        if (on) setUse(u);
      },
      () => {},
    );
    return () => {
      on = false;
    };
  }, [id]);

  const choose = (i: string) => ui.set({ of: i });
  const v: View | null = p
    ? {
        id,
        p,
        l: undefined,
        t: tableOf(p, {}, variant),
        own: false,
        here: false,
        may,
        variant,
        setVariant,
        n: p.slots.some(s => s.n === n) ? n : p.slots[0]?.n ?? 0,
        n2: 0,
        pick: setN,
        pick2: setN,
      }
    : null;

  const out = (ext: string, text: (l: Colour[]) => string) => () => {
    if (!v || !item) return;
    save(
      new Blob([text(v.p.slots.map(s => ({ ...s, c: colourOf(v.t, s.n) })))], { type: 'text/plain' }),
      `${fileSafe(item.name)}${variant ? '_' + fileSafe(variant) : ''}.${ext}`,
    );
  };

  const into = async (f: File) => {
    if (!v) return;
    try {
      const l = f.type.startsWith('image/')
        ? coloursOf((await pixels(f, 1024)).px, 64).map(c => ({ c }) as Colour)
        : readPaletteFile(new Uint8Array(await f.arrayBuffer()));
      const have = new Set(v.p.slots.map(s => s.c));
      let k = 0;
      for (const s of l) {
        if (!have.has(s.c)) {
          have.add(s.c);
          await addShared(id, s.c, s.name ?? '');
          k++;
        }
      }
      toast(k ? `${k} colours added.` : 'All of its colours are here already.');
    } catch (e) {
      oops(e);
    }
  };

  const twin = async (i: Item) => {
    try {
      choose((await createPalette(i.name + ' copy', i.project, shared.v.pals[i.id] ?? (await api.get(i.id)).doc)).id);
    } catch (e) {
      oops(e);
    }
  };

  const bin = async (i: Item) => {
    try {
      putItem(await api.bin(i.id));
      toast(`"${i.name}" is in the bin. Drawings that use it keep their colours.`);
    } catch (e) {
      oops(e);
    }
  };

  const menu = (e: React.MouseEvent, i: Item) => {
    choose(i.id);
    const { clientX, clientY } = e;
    openMenu(e, [
      { label: 'Rename…', run: () => void renameItem(i), off: !may },
      { label: 'Duplicate', run: () => void twin(i), off: !may },
      {
        label: 'Move to a project…',
        off: !may,
        run: () =>
          openMenu(
            { clientX, clientY, preventDefault() {} },
            ['', ...projects(lib.v.items, lib.v.prefs)].map(x => ({
              label: (x || 'No project') + (x === i.project ? '  ✓' : ''),
              run: () => void api.save(i.id, { rev: i.rev, project: x }).then(putItem, oops),
            })),
          ),
      },
      '-',
      { label: 'Put in the bin', run: () => void bin(i), bad: true, off: !may },
    ]);
  };

  const files = (e: React.MouseEvent) =>
    openMenu(e, [
      { label: 'Save as GPL (GIMP, Krita, Aseprite)', run: out('gpl', l => toGpl(item!.name, l)) },
      { label: 'Save as PAL (JASC)', run: out('pal', toJasc) },
      { label: 'Save as a hex list', run: out('hex', toHex) },
      '-',
      { label: 'Add the colours of a file or picture…', run: () => add.current?.click(), off: !may },
    ]);

  return (
    <div className="library">
      <div className="bar" role="toolbar" aria-label="Palettes">
        <h2>{item?.name ?? 'Palettes'}</h2>
        {item && <span className="dim sm">{item.project || 'No project'}</span>}
        {v && <button className="small" onClick={files}>Files</button>}
        {v && may && (
          <IB i={I.undo} tip="Undo in this palette" off={!canUndo(id)} run={() => undoPalette(id)} />
        )}
        <input
          ref={add}
          type="file"
          hidden
          aria-label="Colours from a file"
          accept=".gpl,.pal,.hex,.txt,image/png,image/jpeg,image/webp,image/gif"
          onChange={e => {
            const f = e.target.files?.[0];
            if (f) void into(f);
            e.target.value = '';
          }}
        />
        <span className="end" />
        {may && (
          <button className="main small" onClick={() => setFresh(true)}>New palette…</button>
        )}
      </div>
      {ready && !all.length ? (
        <main className="empty">
          <Icon p={I.palettes} s={34} />
          <h1>No palettes yet</h1>
          <p className="dim">
            A shared palette gives all drawings of a game the same colours. Change one, and every drawing follows.
          </p>
          {may && (
            <button className="main" onClick={() => setFresh(true)}>New palette…</button>
          )}
        </main>
      ) : (
        <div className="desk">
          <aside className="palettes side" aria-label="All palettes">
            {all.map(i => (
              <button
                key={i.id}
                className={i.id === id ? 'on' : ''}
                aria-label={i.name}
                aria-pressed={i.id === id}
                onClick={() => choose(i.id)}
                onContextMenu={e => menu(e, i)}
              >
                <span className="row">
                  <span className="cut grow">{i.name}</span>
                  {!project && <span className="dim sm cut">{i.project}</span>}
                </span>
                {pals[i.id] && <Strip p={pals[i.id]!} />}
              </button>
            ))}
            {item && may && (
              <button className="ghost small" onClick={e => menu(e, item)}>
                More for {item.name}…
              </button>
            )}
          </aside>
          <main className="shelf">
            {v ? (
              <Book
                key={id}
                v={v}
                more={
                  <section aria-label="Used in">
                    <h3>Used in</h3>
                    {use.length ? (
                      <div className="row wrap">
                        {use.map(u => (
                          <button
                            key={u.id}
                            className={`small ${u.slots.includes(v.n) ? 'on' : ''}`}
                            data-tip={u.slots.includes(v.n) ? 'Uses the chosen colour' : 'Does not use the chosen colour'}
                            onClick={() => void openDrawing(u.id)}
                          >
                            {itemOf(u.id)?.name ?? '?'}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="dim sm">No drawing uses this palette yet.</p>
                    )}
                  </section>
                }
              />
            ) : (
              <p className="dim">Opening…</p>
            )}
          </main>
        </div>
      )}
      {fresh && <New close={() => setFresh(false)} project={project} chosen={choose} />}
    </div>
  );
}
