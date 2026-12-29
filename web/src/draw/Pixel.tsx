// What pixel art needs beside the usual tools: dithering, outlines, replacing a colour, and tiles.
import { useEffect, useRef, useState } from 'react';
import { layerOf, setTiles, tilesAt } from '../../../engine/doc.ts';
import { colourOf, usable } from '../../../engine/palette.ts';
import { DITHERS, outlined, replaced, type Dither, type Where } from '../../../engine/pixel.ts';
import { paletteFor } from '../../../engine/render.ts';
import { addTile, asTiles, dropTiles, noTiles, NUMBER, setOf, tilePixels, turn, uses } from '../../../engine/tilemap.ts';
import { keyFor, register } from '../keys.ts';
import { toast, ui } from '../store.ts';
import { ask, Dialog, I, IB, Num, openMenu, Pop, Slide } from '../ui.tsx';
import { change, choose, mayPaint, settle } from './session.ts';
import { change as option, commit, ed, picked, settled, shared, sharedPalette, table } from './state.ts';

export function Dithers() {
  const s = ed.use(v => v.sets[v.tool]);
  return (
    <Pop i={I.dither} tip="Dithering" on={!!s.dither}>
      {() => (
        <div className="col sliders" style={{ width: 290 }}>
          <label className="row">
            Pattern
            <select
              aria-label="Dither pattern"
              value={s.dither}
              onChange={e => option({ dither: e.target.value as Dither | '' })}
            >
              <option value="">None</option>
              {DITHERS.map(([id, n]) => (
                <option key={id} value={id}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <Slide
            n="Filled"
            v={s.level}
            min={0}
            max={100}
            u=" %"
            set={level => option({ level })}
            done={() => {}}
          />
          <label className="row">
            <input
              type="checkbox"
              checked={s.both}
              onChange={e => option({ both: e.target.checked })}
            />
            The second colour in between
          </label>
        </div>
      )}
    </Pop>
  );
}

const Swatch = ({ n }: { n: number }) => {
  const v = ed.usePick(v => ({ doc: v.doc, layer: v.layer }));
  const l = layerOf(v.doc, v.layer)!;
  return <i className="now" style={n ? { background: colourOf(table(v.doc, l.pal), n) } : {}} />;
};

function Pick({ n, set, label, none }: { n: number; set: (n: number) => void; label: string; none?: boolean }) {
  const v = ed.usePick(v => ({ doc: v.doc, layer: v.layer }));
  const l = layerOf(v.doc, v.layer)!;
  return (
    <span className="row">
      <Swatch n={n} />
      <select aria-label={label} value={n} onChange={e => set(+e.target.value)}>
        {none && <option value={0}>Nothing</option>}
        {usable(paletteFor(v.doc, l.pal, sharedPalette), v.doc.local[l.pal]).map(s => (
          <option key={s.n} value={s.n}>
            {s.n} {s.name ?? s.c}
          </option>
        ))}
      </select>
    </span>
  );
}

function Outline() {
  const [inside, setIn] = useState(false);
  const [corners, setC] = useState(false);
  const [n, setN] = useState(ed.v.slot);
  const close = () => ui.set({ dlg: '' });
  const many = picked().length;
  const go = () => {
    close();
    settle();
    if (!mayPaint()) return;
    commit(
      {
        doc: settled(
          picked().reduce(
            (d, f) => setTiles(
              d,
              ed.v.layer,
              f,
              outlined(tilesAt(d, ed.v.layer, f), d.w, d.h, n, {
                inside,
                corners,
                wrap: !!d.wrap,
                sel: ed.v.sel,
              }),
            ),
            ed.v.doc,
          ),
        ),
      },
      'Outline',
    );
  };
  return (
    <Dialog title="Outline" close={close}>
      <div className="col">
        <span className="seg">
          <button className={`small ${inside ? '' : 'on'}`} aria-pressed={!inside} onClick={() => setIn(false)}>
            Around it
          </button>
          <button className={`small ${inside ? 'on' : ''}`} aria-pressed={inside} onClick={() => setIn(true)}>
            Along its inside
          </button>
        </span>
        <label className="row">
          Colour <Pick n={n} set={setN} label="Colour of the outline" />
        </label>
        <label className="row">
          <input type="checkbox" checked={corners} onChange={e => setC(e.target.checked)} />
          Fill the corners
        </label>
        <p className="dim sm">
          Everything on this layer{many > 1 ? `, in ${many} frames` : ''}{ed.v.sel ? ', inside the selection' : ''}.
        </p>
        <div className="row">
          <button className="main" onClick={go}>
            Draw the outline
          </button>
          <button onClick={close}>Cancel</button>
        </div>
      </div>
    </Dialog>
  );
}

function Replace() {
  const [a, setA] = useState(ed.v.slot);
  const [b, setB] = useState(ed.v.slot2);
  const [w, setW] = useState<Where>('cel');
  const close = () => ui.set({ dlg: '' });
  const go = () => {
    close();
    if (!mayPaint()) return;
    const old = ed.v.doc;
    change(d => {
      const n = replaced(d, ed.v.layer, ed.v.frame, a, b, w);
      return w === 'cel' ? settled(n) : n;
    }, 'Replace a colour');
    if (ed.v.doc === old) toast('Nothing there has this colour.');
  };
  return (
    <Dialog title="Replace a colour" close={close}>
      <div className="col">
        <label className="row">
          Instead of <Pick n={a} set={setA} label="Colour to replace" />
        </label>
        <label className="row">
          paint <Pick n={b} set={setB} label="New colour" none />
        </label>
        <label className="row">
          Where
          <select aria-label="Where" value={w} onChange={e => setW(e.target.value as Where)}>
            <option value="cel">This layer in this frame</option>
            <option value="layer">This layer in all frames</option>
            <option value="clip">This clip, all layers</option>
            <option value="file">The whole drawing</option>
          </select>
        </label>
        <p className="dim sm">Locked layers, and layers with another palette, stay as they are.</p>
        <div className="row">
          <button className="main" onClick={go}>
            Replace
          </button>
          <button onClick={close}>Cancel</button>
        </div>
      </div>
    </Dialog>
  );
}

function MakeTiles() {
  const [w, setW] = useState(16);
  const [h, setH] = useState(16);
  const [name, setName] = useState('Tiles');
  const close = () => ui.set({ dlg: '' });
  const go = () => {
    close();
    try {
      change(d => asTiles(d, ed.v.layer, w, h, name.trim() || 'Tiles'), 'Make a tilemap');
      choose({ tool: 'tile' });
      ed.set({ tile: setOf(ed.v.doc, ed.v.layer)?.tiles[0] ?? 0 });
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  return (
    <Dialog title="A tilemap" close={close}>
      <div className="col">
        <p>This layer is cut into tiles. Equal ones become one, also when they are mirrored or turned.</p>
        <label className="row">
          Name <input aria-label="Name of the tileset" value={name} maxLength={60} onChange={e => setName(e.target.value)} />
        </label>
        <div className="row">
          Tiles of <Num label="Width of a tile" v={w} min={4} max={256} set={n => setW(Math.round(n))} /> × <Num label="Height of a tile" v={h} min={4} max={256} set={n => setH(Math.round(n))} />
        </div>
        <div className="row">
          <button className="main" onClick={go}>
            Make tiles
          </button>
          <button onClick={close}>Cancel</button>
        </div>
      </div>
    </Dialog>
  );
}

export function PixelDialogs() {
  const d = ui.use(u => u.dlg);
  const on = ed.use(v => v.open);
  return !on ? null : d === 'outline' ? <Outline /> : d === 'replace' ? <Replace /> : d === 'tiles' ? <MakeTiles /> : null;
}

function TileShot({ px, w, h, colours }: { px: Uint8Array; w: number; h: number; colours: Uint8Array }) {
  const r = useRef<HTMLCanvasElement>(null);
  const had = useRef<unknown[]>([]);
  useEffect(() => {
    if (had.current[1] === colours && (had.current[0] as Uint8Array).every((v, i) => v === px[i])) return;
    had.current = [px, colours];
    const c = r.current!;
    c.width = w;
    c.height = h;
    const t = new Uint32Array(colours.buffer);
    const o = new Uint32Array(px.length);
    for (let i = 0; i < o.length; i++) {
      if (px[i]) o[i] = t[px[i]!]!;
    }
    c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(o.buffer), w, h), 0, 0);
  }, [px, w, h, colours]);
  return <canvas ref={r} />;
}

export const turnTile = (by: 'x' | 'y' | 'quarter') => {
  const s = setOf(ed.v.doc, ed.v.layer);
  if (!s) return;
  if (by === 'quarter' && s.w !== s.h) {
    toast('Only square tiles can be turned by a quarter.');
    return;
  }
  ed.set(v => ({ tile: turn(v.tile, by) }));
};

export function TilePanel({ frame: F }: { frame: React.ComponentType<{ id: string; title: string; tools?: React.ReactNode; children: React.ReactNode }> }) {
  shared.use(s => s.pals);
  const v = ed.usePick(v => ({ doc: v.doc, layer: v.layer, tool: v.tool, tile: v.tile, tiling: v.tiling }));
  const s = setOf(v.doc, v.layer);
  const l = layerOf(v.doc, v.layer);
  if (!s || !l) return null;
  const colours = table(v.doc, l.pal);
  const used = uses(v.doc, s.id);
  const now = v.tile & NUMBER;
  const take = (n: number) => {
    choose({ tool: 'tile' });
    ed.set({ tile: n });
  };
  const add = (from: number) => {
    try {
      settle();
      const [doc, n] = addTile(ed.v.doc, s.id, from);
      commit({ doc }, 'New tile');
      take(n);
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const more = (e: React.MouseEvent) =>
    openMenu(e, [
      { label: 'New empty tile', run: () => add(0) },
      { label: 'Copy of the chosen tile', run: () => add(v.tile), off: !s.tiles.includes(now) },
      {
        label: 'Remove tiles that are not used',
        run: () => change(d => dropTiles(d, s.id, s.tiles), 'Remove tiles'),
        off: s.tiles.every(n => used.has(n)),
      },
      {
        label: 'Rename…',
        run: () =>
          void ask('Name of the tileset', s.name, 'Rename').then(n => {
            if (n) {
              change(
                d => ({ ...d, sets: { ...d.sets, [s.id]: { ...d.sets![s.id]!, name: n.slice(0, 60) } } }),
                'Rename the tileset',
              );
            }
          }),
      },
      '-',
      {
        label: 'An ordinary layer again',
        run: () => {
          choose({ tool: 'brush' });
          change(d => noTiles(d, v.layer), 'No tilemap');
        },
      },
    ]);

  return (
    <F
      id="tiles"
      title={`Tiles: ${s.name}`}
      tools={
        <span className="end row" style={{ gap: 0 }}>
          <IB i={I.tile} tip="Place tiles" k={keyFor('tile') ?? ''} on={v.tool === 'tile'} run={() => choose({ tool: 'tile' })} />
          <IB i={I.more} tip="More for tiles" run={more} />
        </span>
      }
    >
      <div className="tilebox">
        <span className="seg two" role="group" aria-label="What drawing does">
          <button
            className={`small ${v.tiling === 'edit' ? 'on' : ''}`}
            aria-pressed={v.tiling === 'edit'}
            data-tip="Drawing changes the tile, and every place that shows it"
            onClick={() => ed.set({ tiling: 'edit' })}
          >
            Change tiles
          </button>
          <button
            className={`small ${v.tiling === 'make' ? 'on' : ''}`}
            aria-pressed={v.tiling === 'make'}
            data-tip="Drawing changes only this place. It becomes a new tile, or one that looks like it"
            onClick={() => ed.set({ tiling: 'make' })}
          >
            Make new ones
          </button>
        </span>
        <div className="tiles">
          {s.tiles.map(n => (
            <button
              key={n}
              className={n === now ? 'on' : ''}
              aria-pressed={n === now}
              aria-label={`Tile ${n}`}
              data-tip={`${n}  ·  used ${used.get(n) ?? 0} times`}
              onClick={() => take(n)}
            >
              <TileShot px={tilePixels(v.doc, s, n)} w={s.w} h={s.h} colours={colours} />
            </button>
          ))}
        </div>
        {v.tool === 'tile' && s.tiles.includes(now) && (
          <div className="row">
            <span className="tiles big">
              <TileShot px={tilePixels(v.doc, s, v.tile)} w={s.w} h={s.h} colours={colours} />
            </span>
            <IB i={I.mirror} tip="Flip it left and right" k={keyFor('flipx') ?? ''} run={() => turnTile('x')} />
            <IB i={I.mirrorv} tip="Flip it up and down" k={keyFor('flipy') ?? ''} run={() => turnTile('y')} />
            <IB i={I.turnr} tip="Turn it by a quarter" k={keyFor('quarter') ?? ''} off={s.w !== s.h} run={() => turnTile('quarter')} />
          </div>
        )}
      </div>
    </F>
  );
}

const W = 'draw' as const;
const dlg = (d: 'outline' | 'replace') => () => {
  if (layerOf(ed.v.doc, ed.v.layer)?.kind === 'paint') ui.set({ dlg: d });
};

register(
  { id: 'outline', group: 'Edit', name: 'Outline', keys: ['Shift+O'], where: W, run: dlg('outline') },
  { id: 'replace', group: 'Edit', name: 'Replace a colour', keys: ['Shift+K'], where: W, run: dlg('replace') },
  {
    id: 'tile',
    group: 'Tools',
    name: 'Place tiles, on a tilemap',
    keys: ['Shift+T'],
    where: W,
    run: () => {
      if (setOf(ed.v.doc, ed.v.layer)) choose({ tool: 'tile' });
      else if (layerOf(ed.v.doc, ed.v.layer)?.kind === 'paint') ui.set({ dlg: 'tiles' });
    },
  },
  {
    id: 'grid',
    group: 'View',
    name: 'Grid of pixels and tiles, on and off',
    keys: ['Shift+G'],
    where: W,
    run: () => ed.set(v => ({ grid: !v.grid })),
  },
);
