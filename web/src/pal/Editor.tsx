// Editing a palette, beside the canvas (Colours) and in the room for palettes (Book). Both work on a View: a palette, and, if a drawing is
// open there, what that drawing changes about it.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { layerOf, newId, type Doc } from '../../../engine/doc.ts';
import { nearest, oklab } from '../../../engine/match.ts';
import { addExtra, changeOwn, changePalette, dropExtra, flattened, override, renamePalette, setExtra, slotsUsed, type PalOp } from '../../../engine/palops.ts';
import { colourOf, emptyPalette, rgb, tableOf, usable, type Hex, type Local, type Palette, type Slot } from '../../../engine/palette.ts';
import { paletteFor } from '../../../engine/render.ts';
import { api } from '../api.ts';
import { file } from '../draw/file.ts';
import { change } from '../draw/session.ts';
import { ed, shared, sharedPalette, table } from '../draw/state.ts';
import { keyFor } from '../keys.ts';
import { go, itemOf, lib, mayEdit, oops, toast, ui } from '../store.ts';
import { Store } from '../tiny.ts';
import { ask, confirmed, Dialog, I, IB, Icon, openMenu } from '../ui.tsx';
import { addShared, canUndo, createPalette, dropShared, edit, nameOfPalette, palettesOf, undoPalette } from './pals.ts';
import { grip, Picker } from './Picker.tsx';

/** variant: the name of the set of changes that is shown and edited, or ''. here: the open drawing is part of it. */
export interface View {
  id: string;
  p: Palette;
  l: Local | undefined;
  t: Uint8Array;
  own: boolean;
  here: boolean;
  may: boolean;
  variant: string;
  setVariant: (n: string) => void;
  n: number;
  n2: number;
  pick: (n: number) => void;
  pick2: (n: number) => void;
}

const variantOf = (v: View) =>
  v.p.variants.find(x => x.name.toLowerCase() === v.variant.toLowerCase() && v.variant);

const isExtra = (v: View, n: number) => !!v.l?.extra?.some(s => s.n === n);

export const listOf = (v: View): Slot[] => usable(v.p, v.l);

const tried = (f: () => void) => {
  try {
    f();
  } catch (e) {
    oops(e);
  }
};

/** Any change to the palette itself. */
export const order = (v: View, o: PalOp, label: string, key = '') =>
  tried(() => {
    if (v.own) change(d => changeOwn(d, v.id, o), label, key && key + v.id);
    else edit(v.id, o, key);
  });

function paint(v: View, n: number, c: Hex, only: boolean) {
  const x = variantOf(v);
  if (x) return order(v, { op: 'variant', id: x.id, over: { [n]: c } }, 'Colour', `v${n}/${grip.n}`);
  if (isExtra(v, n)) return change(d => setExtra(d, v.id, n, { c }), 'Colour', `x${n}/${grip.n}`);
  if (v.here && !v.own && (only || v.l?.over?.[n] !== undefined)) {
    return change(d => override(d, v.id, n, c), 'Colour for this drawing', `o${n}/${grip.n}`);
  }
  order(v, { op: 'set', n, c }, 'Colour', `c${n}/${grip.n}`);
}

const rename = (v: View, n: number, name: string) =>
  isExtra(v, n)
    ? change(d => setExtra(d, v.id, n, { name }), 'Name of a colour')
    : order(v, { op: 'set', n, name }, 'Name of a colour');

/** A new colour, at first the same as the chosen one. */
export async function add(v: View, only: boolean, c = colourOf(v.t, v.n) as Hex, name = '') {
  try {
    if (only) {
      let n = 0;
      change(d => {
        const [q, k] = addExtra(d, v.id, c, name);
        n = k;
        return q;
      }, 'New colour');
      v.pick(n);
    } else if (v.own) {
      const n = Math.max(v.p.next, 1);
      change(d => changeOwn(d, v.id, { op: 'add', c, name, after: v.n }), 'New colour');
      v.pick(n);
    } else {
      v.pick(await addShared(v.id, c, name, isExtra(v, v.n) ? 0 : v.n));
    }
    panel.set({ editing: true });
  } catch (e) {
    oops(e);
  }
}

const addMenu = (v: View) => (e: React.MouseEvent) =>
  v.here && !v.own
    ? openMenu(e, [
        { label: `Add to "${nameOfPalette(v.id)}"`, run: () => void add(v, false) },
        { label: 'Add for this drawing only', run: () => void add(v, true) },
      ])
    : void add(v, false);

/** Which dialog is open. */
const box = new Store<{ d: null | { kind: 'drop'; v: View; n: number } | { kind: 'swap' } | { kind: 'full' } }>({
  d: null,
});

const shut = () => box.set({ d: null });

export const panel = new Store({ editing: false });

export function Swatches({ v, names, drag = true }: { v: View; names?: boolean; drag?: boolean }) {
  const [from, setFrom] = useState(0);
  const [over, setOver] = useState(0);
  const l = listOf(v);
  const x = variantOf(v);

  const drop = (to: number) => {
    if (from && from !== to && !isExtra(v, from) && !isExtra(v, to)) {
      const s = v.p.slots.map(q => q.n);
      const a = s.indexOf(from);
      const b = s.indexOf(to);
      s.splice(a, 1);
      s.splice(b, 0, from);
      order(v, { op: 'order', slots: s }, 'Order of the colours');
    }
    setFrom(0);
    setOver(0);
  };

  return (
    <div className={`swatches ${names ? 'named' : ''}`}>
      {l.map(s => {
        const c = colourOf(v.t, s.n);
        const mark = x ? x.over[s.n] !== undefined : v.l?.over?.[s.n] !== undefined;
        const own = isExtra(v, s.n);
        return (
          <button
            key={s.n}
            className={`${v.n === s.n ? 'on' : ''} ${mark ? 'over' : ''} ${own ? 'mine' : ''} ${over === s.n && from ? 'drop' : ''}`}
            style={names ? {} : { background: c }}
            aria-label={s.name || `Colour ${s.n}`}
            aria-pressed={v.n === s.n}
            data-tip={`${s.name ? s.name + ', ' : ''}slot ${s.n}${
              mark ? (x ? ', changed in this variant' : ', changed in this drawing') : own ? ', only in this drawing' : ''
            }`}
            onClick={() => v.pick(s.n)}
            onDoubleClick={() => panel.set({ editing: true })}
            onContextMenu={e => {
              e.preventDefault();
              v.pick2(s.n);
            }}
            draggable={drag && v.may && !own}
            onDragStart={e => {
              setFrom(s.n);
              e.dataTransfer.setData('text/plain', c);
            }}
            onDragOver={e => {
              if (from) {
                e.preventDefault();
                setOver(s.n);
              }
            }}
            onDragEnd={() => {
              setFrom(0);
              setOver(0);
            }}
            onDrop={e => {
              e.preventDefault();
              drop(s.n);
            }}
          >
            {names && (
              <>
                <i style={{ background: c }} />
                <span className="cut">{s.name || <span className="dim">no name</span>}</span>
                <span className="mono dim">{s.n}</span>
              </>
            )}
          </button>
        );
      })}
      {v.may && (
        <button className="new" aria-label="Add a colour" data-tip="Add a colour" onClick={addMenu(v)}>
          <Icon p={I.plus} s={12} />
          {names && 'Add a colour'}
        </button>
      )}
    </div>
  );
}

export function ColourEditor({ v }: { v: View }) {
  const s = listOf(v).find(x => x.n === v.n);
  const x = variantOf(v);
  const over = v.l?.over?.[v.n];
  const extra = isExtra(v, v.n);
  const [only, setOnly] = useState(false);

  if (!s) return <p className="dim sm">Choose a colour.</p>;

  const wide = v.here && !v.own && !extra && !x;
  const hasOver = over !== undefined;
  const on = hasOver || only;

  return (
    <div className="col colour">
      <input
        aria-label="Name of the colour"
        placeholder="Name"
        maxLength={60}
        key={v.n + (s.name ?? '')}
        defaultValue={s.name ?? ''}
        disabled={!v.may}
        onKeyDown={e => {
          e.stopPropagation();
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
        }}
        onBlur={e => {
          const n = e.target.value.trim();
          if (n !== (s.name ?? '')) rename(v, v.n, n);
        }}
      />
      {wide && (
        <span className="seg two">
          <button
            className={`small ${on ? '' : 'on'}`}
            aria-pressed={!on}
            disabled={!v.may}
            data-tip="Every drawing with this palette changes"
            onClick={() => {
              setOnly(false);
              if (hasOver) change(d => override(d, v.id, v.n, null), 'Colour of the project');
            }}
          >
            Everywhere
          </button>
          <button
            className={`small ${on ? 'on' : ''}`}
            aria-pressed={on}
            disabled={!v.may}
            data-tip="Only this drawing changes"
            onClick={() => setOnly(true)}
          >
            Only here
          </button>
        </span>
      )}
      {x && <p className="dim sm">You are changing "{x.name}".</p>}
      <Picker key={`${v.id}/${v.n}/${v.variant}`} c={colourOf(v.t, v.n)} off={!v.may} set={c => paint(v, v.n, c, only)} />
      <div className="row wrap">
        {hasOver && !x && (
          <button
            className="small"
            disabled={!v.may}
            onClick={() => {
              setOnly(false);
              change(d => override(d, v.id, v.n, null), 'Colour of the project');
            }}
          >
            Take the project's colour again
          </button>
        )}
        {x && x.over[v.n] !== undefined && (
          <button
            className="small"
            disabled={!v.may}
            onClick={() => order(v, { op: 'variant', id: x.id, over: { [v.n]: null } }, 'Colour')}
          >
            As in the palette again
          </button>
        )}
        {!x && (
          <button
            className="small"
            disabled={!v.may || listOf(v).length < 2}
            onClick={() => box.set({ d: { kind: 'drop', v, n: v.n } })}
          >
            Delete…
          </button>
        )}
        {!v.own && canUndo(v.id) && v.may && (
          <button
            className="small"
            data-tip="The last change to the shared palette. Ctrl+Z is for the drawing"
            onClick={() => undoPalette(v.id)}
          >
            Undo in palette
          </button>
        )}
      </div>
    </div>
  );
}

function VariantRow({ v }: { v: View }) {
  const x = variantOf(v);

  const fresh = async () => {
    const n = await ask('Name of the variant, like "night" or "hurt"', '', 'Add');
    if (!n) return;
    if (v.p.variants.some(q => q.name.toLowerCase() === n.toLowerCase())) {
      return toast('There is one with this name.', true);
    }
    order(v, { op: 'variant', id: newId(), name: n }, 'New variant');
    v.setVariant(n);
  };

  const more = (e: React.MouseEvent) =>
    openMenu(e, [
      {
        label: 'Rename…',
        run: () =>
          void ask('New name', x!.name, 'Rename').then(n => {
            if (n) {
              order(v, { op: 'variant', id: x!.id, name: n }, 'Name of a variant');
              v.setVariant(n);
            }
          }),
      },
      {
        label: 'Delete',
        bad: true,
        run: () =>
          void confirmed(
            `Delete "${x!.name}"?`,
            'The colours it changes go back to those of the palette.',
            'Delete',
          ).then(ok => {
            if (ok) {
              order(v, { op: 'novariant', id: x!.id }, 'Delete a variant');
              v.setVariant('');
            }
          }),
      },
    ]);

  return (
    <div className="row wrap variants" role="group" aria-label="Variants">
      <button className={`small ${x ? '' : 'on'}`} aria-pressed={!x} onClick={() => v.setVariant('')}>
        Normal
      </button>
      {v.p.variants.map(q => (
        <button
          key={q.id}
          className={`small ${x === q ? 'on' : ''}`}
          aria-pressed={x === q}
          onClick={() => v.setVariant(q.name)}
        >
          {q.name}
        </button>
      ))}
      {v.may && (
        <button className="small" onClick={() => void fresh()}>
          + Variant
        </button>
      )}
      {x && v.may && <IB i={I.more} tip={`More for ${x.name}`} run={more} />}
    </div>
  );
}

function Ramps({ v }: { v: View }) {
  const put = (r: Palette['ramps']) => order(v, { op: 'ramps', ramps: r }, 'Ramps', 'ramps');
  const L = v.p.ramps;
  const set = (i: number, q: Partial<Palette['ramps'][0]>) =>
    put(L.map((r, k) => (k === i ? { ...r, ...q } : r)));
  const light = (n: number) => oklab(...rgb(colourOf(tableOf(v.p), n)))[0];
  const extra = isExtra(v, v.n);

  return (
    <section aria-label="Ramps">
      <h3>Ramps</h3>
      <p className="dim sm">From dark to light. The "Darker and lighter" brush goes along them.</p>
      {L.map((r, i) => (
        <div className="row ramp" key={r.id}>
          <input
            aria-label={`Name of ramp ${i + 1}`}
            defaultValue={r.name}
            key={r.name}
            disabled={!v.may}
            onKeyDown={e => {
              e.stopPropagation();
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            onBlur={e => {
              const n = e.target.value.trim();
              if (n && n !== r.name) set(i, { name: n });
            }}
          />
          <span className="row wrap grow" style={{ gap: 2 }}>
            {r.slots.map(n => (
              <button
                key={n}
                className={`chip ${n === v.n ? 'on' : ''}`}
                style={{ background: colourOf(v.t, n) }}
                aria-label={v.p.slots.find(s => s.n === n)?.name || `Colour ${n}`}
                onClick={() => v.pick(n)}
              />
            ))}
          </span>
          {v.may && (
            <>
              {r.slots.includes(v.n) ? (
                <IB
                  i={I.minus}
                  tip="Take the chosen colour out"
                  run={() => set(i, { slots: r.slots.filter(n => n !== v.n) })}
                />
              ) : (
                <IB
                  i={I.plus}
                  tip="Add the chosen colour"
                  off={extra}
                  run={() => set(i, { slots: [...r.slots, v.n] })}
                />
              )}
              <IB
                i={I.shade}
                tip="Sort from dark to light"
                run={() => set(i, { slots: [...r.slots].sort((a, b) => light(a) - light(b)) })}
              />
              <IB
                i={I.bin}
                tip={`Delete the ramp ${r.name}`}
                run={() => put(L.filter(x => x !== r))}
              />
            </>
          )}
        </div>
      ))}
      {v.may && (
        <button
          className="small"
          onClick={() => put([...L, { id: newId(), name: `ramp ${L.length + 1}`, slots: extra ? [] : [v.n] }])}
        >
          New ramp
        </button>
      )}
    </section>
  );
}

/** Everything about a palette. */
export function Book({ v, more }: { v: View; more?: ReactNode }) {
  return (
    <div className="book">
      <div className="grow col">
        <VariantRow v={v} />
        <Swatches v={v} names />
        <Ramps v={v} />
        {more}
      </div>
      <div className="edit">
        <ColourEditor v={v} />
      </div>
    </div>
  );
}

function DropDialog({ v, n }: { v: View; n: number }) {
  const l = listOf(v).filter(s => s.n !== n);
  const t = useMemo(() => tableOf(v.p, v.l), [v]);
  const me = listOf(v).find(s => s.n === n);
  const extra = isExtra(v, n);
  const able = extra ? l : v.p.slots.filter(s => s.n !== n);
  const [to, setTo] = useState(() => nearest(t, able.map(s => s.n))(...rgb(colourOf(t, n))));
  const [use, setUse] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const mine = v.here && slotsUsed(ed.v.doc, v.id)[n]! > 0 ? [file.v.item?.name ?? 'This drawing'] : [];
    if (v.own || extra) return setUse(mine);
    api.uses(v.id).then(
      u => setUse([
        ...mine,
        ...u.filter(x => x.slots.includes(n) && x.id !== (v.here ? file.v.item?.id : '')).map(x => itemOf(x.id)?.name ?? '?'),
      ]),
      () => setUse(mine),
    );
  }, []);

  const run = async () => {
    setBusy(true);
    try {
      if (extra) change(d => dropExtra(d, v.id, n, to), 'Delete a colour');
      else if (v.own) change(d => changeOwn(d, v.id, { op: 'drop', n, to }), 'Delete a colour');
      else await dropShared(v.id, n, to);
      v.pick(to);
      shut();
    } catch (e) {
      oops(e);
      setBusy(false);
    }
  };

  return (
    <Dialog title={`Delete ${me?.name || `colour ${n}`}`} close={shut}>
      <div className="col">
        <p>
          {use === null
            ? 'Looking where it is used…'
            : use.length
              ? `Used in ${use.slice(0, 12).map(x => `"${x}"`).join(', ')}${use.length > 12 ? ` and ${use.length - 12} more` : ''}.`
              : 'No drawing uses it.'}{' '}
          Which colour takes its place?
        </p>
        <div className="row">
          <i className="now" style={{ background: colourOf(t, n) }} />
          <Icon p={I.right} />
          <i className="now" style={{ background: colourOf(t, to) }} />
          <span>{able.find(s => s.n === to)?.name || `slot ${to}`}</span>
        </div>
        <div className="swatches" role="group" aria-label="Replacement">
          {able.map(s => (
            <button
              key={s.n}
              className={s.n === to ? 'on' : ''}
              aria-pressed={s.n === to}
              aria-label={`Replace with ${s.name || `colour ${s.n}`}`}
              style={{ background: colourOf(t, s.n) }}
              onClick={() => setTo(s.n)}
            />
          ))}
        </div>
        {!extra && !v.own && (
          <p className="dim sm">
            Its number is never given to another colour, so older versions keep looking right. This can't be undone.
          </p>
        )}
        <div className="row">
          <button className="main" disabled={busy || use === null} onClick={() => void run()}>
            Delete and replace
          </button>
          <button onClick={shut}>Cancel</button>
        </div>
      </div>
    </Dialog>
  );
}

// ---- Beside the canvas ----
/** The palette of the chosen layer, as the drawing shows it. */
export function useView(): View | null {
  const v = ed.usePick(v => ({ doc: v.doc, layer: v.layer, variant: v.variant, look: v.look, slot: v.slot, slot2: v.slot2 }));
  const pals = shared.use(s => s.pals);
  const cur = file.use(f => f.item);
  const myRoles = lib.use(l => l.myRoles);
  const meRole = lib.use(l => l.me.role);
  void meRole;
  void myRoles;
  const l = layerOf(v.doc, v.layer);
  void pals;
  if (!l || (l.kind !== 'paint' && !l.pal)) return null;
  const p = paletteFor(v.doc, l.pal, sharedPalette);
  return {
    id: l.pal,
    p,
    l: v.doc.local[l.pal],
    t: table(v.doc, l.pal),
    own: l.pal.startsWith('own:'),
    here: true,
    may: mayEdit(cur?.project ?? '') && !v.look,
    variant: v.variant,
    setVariant: variant => ed.set({ variant }),
    n: v.slot,
    n2: v.slot2,
    pick: slot => ed.set({ slot }),
    pick2: slot2 => ed.set({ slot2 }),
  };
}

/** Takes the palette of the chosen layer out of the shared ones, as this drawing shows it now. */
function makeOwn(v: View) {
  const to = 'own:' + newId();
  change(d => {
    const n = renamePalette(d, v.id, to, flattened(v.p, v.l));
    const local = { ...n.local };
    delete local[to];
    return { ...n, local };
  }, 'A palette of its own');
  toast("The drawing has its own palette now. Changes to the project's no longer reach it.");
}

async function makeShared(v: View) {
  const i = file.v.item;
  const name = await ask('Name of the shared palette', i?.project || i?.name || 'Palette', 'Move it there');
  if (!name) return;
  try {
    const low = { ...v.p, slots: v.p.slots.filter(s => s.n < 224) };
    const extra = v.p.slots.filter(s => s.n > 223);
    const item = await createPalette(name, i?.project ?? '', low);
    change(d => {
      const n = renamePalette(d, v.id, item.id);
      const done = Object.keys(low.gone).length;
      return {
        ...n,
        local: {
          ...n.local,
          [item.id]: { ...n.local[item.id], ...(extra.length ? { extra } : {}), done },
        },
      };
    }, 'Share the palette');
    toast(`Other drawings can use "${name}" now.`);
  } catch (e) {
    oops(e);
  }
}

export function swapTo(d: Doc, layers: string[], to: string, how: 'number' | 'nearest'): Doc {
  const p = to.startsWith('own:') ? d.own[to.slice(4)] ?? emptyPalette() : sharedPalette(to) ?? emptyPalette();
  return layers.reduce((q, id) => {
    const l = layerOf(q, id);
    if (!l) return q;
    const f = paletteFor(q, l.pal, sharedPalette);
    return changePalette(q, id, to, how, { p: f, t: tableOf(f, q.local[l.pal]) }, { p, t: tableOf(p, q.local[to]) });
  }, d);
}

function Swap() {
  const v = ed.usePick(v => ({ doc: v.doc, layer: v.layer }));
  const items = lib.use(l => l.items);
  const me = layerOf(v.doc, v.layer)!;
  const options = [
    ...palettesOf(file.v.item?.project ?? '', items).map(i => i.id),
    ...Object.keys(v.doc.own).map(k => 'own:' + k),
  ].filter(id => id !== me.pal && !paletteFor(v.doc, id, sharedPalette).height);
  const [to, setTo] = useState(options[0] ?? '');
  const [how, setHow] = useState<'number' | 'nearest'>('nearest');
  const same = v.doc.layers.filter(l => l.kind === 'paint' && l.pal === me.pal);
  const [all, setAll] = useState(true);

  return (
    <Dialog title="Another palette" close={shut}>
      {options.length ? (
        <div className="col">
          <div className="palettes" role="radiogroup" aria-label="Palette">
            {options.map(id => (
              <button
                key={id}
                role="radio"
                aria-checked={id === to}
                className={id === to ? 'on' : ''}
                onClick={() => setTo(id)}
              >
                <span>{nameOfPalette(id)}</span>
                <Strip p={paletteFor(v.doc, id, sharedPalette)} />
              </button>
            ))}
          </div>
          <label className="row">
            <input type="radio" name="how" checked={how === 'nearest'} onChange={() => setHow('nearest')} />
            Every colour becomes the closest one
          </label>
          <label className="row">
            <input type="radio" name="how" checked={how === 'number'} onChange={() => setHow('number')} />
            Keep the numbers, for palettes made alike
          </label>
          {same.length > 1 && (
            <label className="row">
              <input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} />
              All {same.length} layers that have this palette
            </label>
          )}
          <div className="row">
            <button
              className="main"
              disabled={!to}
              onClick={() => {
                change(d => swapTo(d, all ? same.map(l => l.id) : [me.id], to, how), 'Another palette');
                shut();
              }}
            >
              Change it
            </button>
            <button onClick={shut}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="col">
          <p>There is no other palette yet. Make one in the room "Palettes".</p>
          <div className="row">
            <button
              className="main"
              onClick={() => {
                shut();
                go('palettes');
              }}
            >
              To the palettes
            </button>
            <button onClick={shut}>Cancel</button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

export const Strip = ({ p }: { p: Palette }) => (
  <span className="strip" aria-hidden="true">
    {p.slots
      .filter((_, i, l) => l.length <= 64 || i % Math.ceil(l.length / 64) === 0)
      .map(s => (
        <i key={s.n} style={{ background: s.c }} />
      ))}
  </span>
);

export function Colours({
  frame: Panel,
}: {
  frame: (p: { id: string; title: string; tools?: ReactNode; children: ReactNode }) => ReactNode;
}) {
  const v = useView();
  const editing = panel.use(p => p.editing);
  if (!v) return null;
  const s = listOf(v).find(x => x.n === v.n);

  const menu = (e: React.MouseEvent) =>
    openMenu(e, [
      { text: v.own ? 'This palette is only in this drawing.' : `The shared palette "${nameOfPalette(v.id)}".` },
      { label: 'Ramps and variants…', run: () => box.set({ d: { kind: 'full' } }) },
      { label: 'Another palette for the layer…', run: () => box.set({ d: { kind: 'swap' } }), off: !v.may || !!v.p.height },
      '-',
      v.own
        ? { label: 'Share it with other drawings…', run: () => void makeShared(v), off: !v.may || !!v.p.height }
        : { label: "Make it this drawing's own", run: () => makeOwn(v), off: !v.may },
      ...(v.own
        ? []
        : [
            {
              label: 'Open in Palettes',
              run: () => {
                ui.set({ of: v.id });
                go('palettes');
              },
            },
          ]),
    ]);

  return (
    <Panel
      id="colours"
      title="Colours"
      tools={
        <span className="end row" style={{ gap: 0 }}>
          <IB i={I.edit} tip="Edit the chosen colour" on={editing} run={() => panel.set({ editing: !editing })} />
          <IB i={I.more} tip="The palette" run={menu} />
        </span>
      }
    >
      <button
        className="palname cut dim sm"
        data-tip={v.own ? 'Its colours belong to this drawing' : 'Shared: a change reaches every drawing that uses it'}
        onClick={menu}
      >
        {nameOfPalette(v.id)}
      </button>
      <div className="row">
        <div className="chosen" data-tip={`Left button: the front one. ${keyFor('swap')} swaps them`}>
          <i style={{ background: colourOf(v.t, v.n2) }} />
          <i style={{ background: colourOf(v.t, v.n) }} />
        </div>
        <div className="sm" style={{ minWidth: 0 }}>
          <div className="cut">{s?.name || 'no name'}</div>
          <div className="dim mono">{v.n} · {colourOf(v.t, v.n)}</div>
        </div>
      </div>
      {!!v.p.variants.length && <VariantRow v={v} />}
      {v.p.height ? (
        <label className="height sm">
          Height{' '}
          <input
            type="range"
            aria-label="Height"
            min={1}
            max={223}
            value={Math.min(223, v.n)}
            onChange={e => ed.set({ slot: +e.target.value })}
          />
        </label>
      ) : (
        <Swatches v={v} />
      )}
      {editing && !v.p.height && <ColourEditor v={v} />}
    </Panel>
  );
}

function Full() {
  const v = useView();
  return (
    v && (
      <Dialog title={v.own ? 'The palette of this drawing' : nameOfPalette(v.id)} close={shut}>
        <div className="wide">
          <Book v={v} />
          <div className="row">
            <button className="main" onClick={shut}>Done</button>
          </div>
        </div>
      </Dialog>
    )
  );
}

export function PaletteDialogs() {
  const d = box.use(b => b.d);
  return !d ? null : d.kind === 'drop' ? <DropDialog v={d.v} n={d.n} /> : d.kind === 'swap' ? <Swap /> : <Full />;
}
