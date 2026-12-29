import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { changeLayer, layerOf, moveLayer, setAnchor, tilesAt, type Layer } from '../../../engine/doc.ts';
import { thumb } from '../../../engine/render.ts';
import type { Tiles } from '../../../engine/tiles.ts';
import { keyFor } from '../keys.ts';
import { Colours, PaletteDialogs } from '../pal/Editor.tsx';
import { NewForm } from '../New.tsx';
import { Dialog, I, IB, Icon, openMenu } from '../ui.tsx';
import { Canvas } from './Canvas.tsx';
import { asPaint, asReference, clear, onPaste, outside } from './clip.ts';
import { FillFrames, Lamp, PartDialogs } from './Heights.tsx';
import { layersOf } from '../../../engine/parts.ts';
import { actual, anchor, mergeLayer, mirrorView, newLayer, raise, removeLayer, selectNone, straighten, turnBy, twinLayer, wrap, zoomBy } from './commands.ts';
import { ui } from '../store.ts';
import { file } from './file.ts';
import { PixelDialogs, TilePanel } from './Pixel.tsx';
import { PieceDialogs, PiecePanel, PiecePreview } from './Piece.tsx';
import { play, toggleSmall } from './play.ts';
import { Timeline } from './Timeline.tsx';
import { LookBar, NoteBar } from './Files.tsx';
import { Options, Tools } from './OptionsBar.tsx';
import { change, choose, settle } from './session.ts';
import { ed, fitView, shared, sharedPalette, table } from './state.ts';

const k = (id: string) => ({ k: keyFor(id) ?? '' });

/** The edge of a part on the right, to drag it wider. The canvas always keeps some room. */
function Edge({
  of,
  name,
  least,
}: {
  of: 'right' | 'piece' | 'high';
  name: string;
  least: number;
}) {
  const r = useRef<HTMLDivElement>(null);
  const from = useRef<[number, number, number] | null>(null);
  const w = ed.use(v => v.wide[of]);
  const set = (n: number) => ed.set(v => ({ wide: { ...v.wide, [of]: Math.round(n) } }));
  const now = (): [number, number] => {
    const e = r.current!;
    const had = (e.nextElementSibling as HTMLElement).offsetWidth;
    return [
      had,
      Math.max(
        least,
        had + e.parentElement!.querySelector<HTMLElement>('.stage')!.offsetWidth - 200,
      ),
    ];
  };
  const fit = (n: number, most: number) => set(Math.max(least, Math.min(most, n)));
  return (
    <div
      ref={r}
      className="edge"
      role="separator"
      aria-orientation="vertical"
      aria-label={name}
      aria-valuenow={w}
      tabIndex={0}
      data-tip="Drag to make it wider. Double click: as it was"
      onDoubleClick={() => set(0)}
      onPointerDown={e => {
        if (e.button) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        from.current = [e.clientX, ...now()];
      }}
      onPointerMove={e => {
        const f = from.current;
        if (f && e.clientX !== f[0]) fit(f[1] + f[0] - e.clientX, f[2]);
      }}
      onPointerUp={() => {
        from.current = null;
      }}
      onPointerCancel={() => {
        from.current = null;
      }}
      onKeyDown={e => {
        const d = e.key === 'ArrowLeft' ? 20 : e.key === 'ArrowRight' ? -20 : 0;
        if (!d) return;
        e.preventDefault();
        e.stopPropagation();
        const [had, most] = now();
        fit(had + d, most);
      }}
    />
  );
}

/** A part of the side that folds. */
export function Panel({
  id,
  title,
  tools,
  grow,
  children,
}: {
  id: string;
  title: string;
  tools?: ReactNode;
  grow?: boolean;
  children: ReactNode;
}) {
  const shut = ed.use(v => v.shut.includes(id));
  return (
    <section className={`panel ${grow && !shut ? 'grow' : ''}`} aria-label={title}>
      <header>
        <button
          className="fold"
          aria-expanded={!shut}
          onClick={() =>
            ed.set(v => ({
              shut: shut ? v.shut.filter(x => x !== id) : [...v.shut, id],
            }))
          }
        >
          <Icon p={shut ? I.right : I.down} s={10} />
          {title}
        </button>
        {!shut && tools}
      </header>
      {!shut && children}
    </section>
  );
}

export const Thumb = memo(function Thumb({
  tiles,
  colours,
  size = 34,
}: {
  tiles: Tiles;
  colours: Uint8Array;
  size?: number;
}) {
  const r = useRef<HTMLCanvasElement>(null);
  const w = ed.use(v => v.doc.w);
  const h = ed.use(v => v.doc.h);
  useEffect(() => {
    let idle = 0;
    const t = setTimeout(() => {
      idle = requestIdleCallback(() => {
        idle = 0;
        const c = r.current;
        if (!c) return;
        const p = thumb(tiles, colours, w, h, size);
        c.width = p.w;
        c.height = p.h;
        c.getContext('2d')!.putImageData(
          new ImageData(new Uint8ClampedArray(p.px.buffer), p.w, p.h),
          0,
          0,
        );
      });
    }, 120);
    return () => {
      clearTimeout(t);
      if (idle) cancelIdleCallback(idle);
    };
  }, [tiles, colours, w, h, size]);
  return <canvas ref={r} className="thumb" />;
});

function Layers() {
  shared.use(s => s.pals);
  const v = ed.usePick(v => ({ doc: v.doc, layer: v.layer, frame: v.frame, part: v.part }));
  const chosen = layerOf(v.doc, v.layer);
  const [name, setName] = useState('');
  const [drag, setDrag] = useState('');
  const [over, setOver] = useState('');
  const flag = (l: Layer, key: 'hidden' | 'locked' | 'keep', label: string) =>
    change(d => changeLayer(d, l.id, { [key]: !l[key] }), label);
  const menu = (e: React.MouseEvent, l: Layer) => {
    choose({ layer: l.id });
    openMenu(e, [
      { label: 'Rename', run: () => setName(l.id) },
      { label: 'Duplicate', run: twinLayer },
      { label: 'Merge onto the layer below', run: mergeLayer, off: l.kind !== 'paint' },
      '-',
      {
        label: l.anchor ? 'No longer the anchor' : 'Make it the anchor for fills',
        run: anchor,
        off: l.kind !== 'paint',
      },
      {
        label: l.keep ? 'Paint anywhere' : 'Paint only where there is paint',
        run: () => flag(l, 'keep', 'Keep transparency'),
        off: l.kind !== 'paint',
      },
      { label: 'Outline…', run: () => ui.set({ dlg: 'outline' }), off: l.kind !== 'paint' },
      { label: 'Replace a colour…', run: () => ui.set({ dlg: 'replace' }), off: l.kind !== 'paint' },
      {
        label: 'Make it a tilemap…',
        run: () => ui.set({ dlg: 'tiles' }),
        off: l.kind !== 'paint' || !!l.set,
      },
      {
        label: 'Clear in this frame',
        run: () => {
          selectNone();
          clear();
        },
        off: l.kind !== 'paint',
      },
      '-',
      { label: 'Delete', run: removeLayer, bad: true },
    ]);
  };
  return (
    <Panel
      id="layers"
      title="Layers"
      grow
      tools={
        <span className="end row" style={{ gap: 0 }}>
          <IB i={I.plus} tip="New layer" {...k('newlayer')} run={newLayer} />
          <IB i={I.copy} tip="Duplicate" {...k('twin')} run={twinLayer} />
          <IB i={I.merge} tip="Merge onto the layer below" {...k('merge')} run={mergeLayer} />
          <IB i={I.bin} tip="Delete the layer" run={removeLayer} />
        </span>
      }
    >
      <ul className="layers">
        {[...layersOf(v.doc, v.part, sharedPalette)].reverse().map(l => (
          <li
            key={l.id}
            className={`${l.id === v.layer ? 'on' : ''} ${over === l.id ? 'drop' : ''}`}
            draggable={name !== l.id}
            onDragStart={e => {
              setDrag(l.id);
              e.dataTransfer.setData('text/plain', l.name);
            }}
            onDragOver={e => {
              if (drag) {
                e.preventDefault();
                setOver(l.id);
              }
            }}
            onDragLeave={() => setOver('')}
            onDragEnd={() => {
              setDrag('');
              setOver('');
            }}
            onDrop={e => {
              e.preventDefault();
              setOver('');
              if (drag && drag !== l.id) {
                change(
                  d => moveLayer(d, drag, d.layers.findIndex(x => x.id === l.id)),
                  'Move layer',
                );
              }
              setDrag('');
            }}
            onContextMenu={e => menu(e, l)}
          >
            <IB
              i={l.hidden ? I.eyeoff : I.eye}
              tip={l.hidden ? `Show ${l.name}` : `Hide ${l.name}`}
              cls={l.hidden ? 'faint' : ''}
              run={() => flag(l, 'hidden', l.hidden ? 'Show layer' : 'Hide layer')}
            />
            {name === l.id ? (
              <input
                autoFocus
                aria-label="Layer name"
                defaultValue={l.name}
                onFocus={e => e.target.select()}
                onKeyDown={e => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') {
                    e.currentTarget.value = l.name;
                    e.currentTarget.blur();
                  }
                  e.stopPropagation();
                }}
                onBlur={e => {
                  const n = e.target.value.trim().slice(0, 80);
                  setName('');
                  if (n && n !== l.name) change(d => changeLayer(d, l.id, { name: n }), 'Rename layer');
                }}
              />
            ) : (
              <button
                className="who"
                aria-pressed={l.id === v.layer}
                aria-label={l.name}
                onClick={() => choose({ layer: l.id })}
                onDoubleClick={() => setName(l.id)}
              >
                {l.ref ? (
                  <span className="thumb">
                    <Icon p={I.picture} />
                  </span>
                ) : (
                  <Thumb tiles={tilesAt(v.doc, l.id, v.frame)} colours={table(v.doc, l.pal)} />
                )}
                <span className="cut">{l.name}</span>
              </button>
            )}
            {l.anchor && (
              <span className="mark" data-tip="The anchor: fills respect these outlines">
                <Icon p={I.anchor} s={13} />
              </span>
            )}
            {l.set && (
              <span className="mark" data-tip="A tilemap">
                <Icon p={I.tile} s={13} />
              </span>
            )}
            {l.keep && (
              <span className="mark" data-tip="Painted only where there is paint">
                <Icon p={I.keep} s={13} />
              </span>
            )}
            <IB
              i={l.locked ? I.lock : I.unlock}
              tip={l.locked ? `Unlock ${l.name}` : `Lock ${l.name}`}
              cls={l.locked ? '' : 'faint'}
              run={() => flag(l, 'locked', l.locked ? 'Unlock layer' : 'Lock layer')}
            />
          </li>
        ))}
      </ul>
      {chosen && (
        <div className="row under">
          {chosen.ref ? (
            <label className="row grow sm">
              Strength{' '}
              <input
                type="range"
                aria-label="Strength of the reference"
                min={5}
                max={100}
                value={chosen.ref.dim * 100}
                onChange={e =>
                  change(
                    d =>
                      changeLayer(d, chosen.id, {
                        ref: { ...chosen.ref!, dim: +e.target.value / 100 },
                      }),
                    'Reference strength',
                    'dim',
                  )
                }
              />
            </label>
          ) : (
            <>
              <IB
                i={I.anchor}
                tip="Anchor: fills respect the outlines on this layer"
                on={!!chosen.anchor}
                run={() => change(d => setAnchor(d, chosen.anchor ? null : chosen.id), 'Anchor')}
              />
              <IB
                i={I.keep}
                tip="Paint only where there is paint"
                on={!!chosen.keep}
                run={() => flag(chosen, 'keep', 'Keep transparency')}
              />
            </>
          )}
          <IB cls="end" i={I.up} tip="Move up" {...k('raise')} run={() => raise(1)} />
          <IB i={I.down} tip="Move down" {...k('lower')} run={() => raise(-1)} />
        </div>
      )}
    </Panel>
  );
}

function Status() {
  const v = ed.usePick(v => ({
    w: v.doc.w,
    h: v.doc.h,
    mode: v.doc.mode,
    sets: v.doc.sets,
    ui: v.doc.ui,
    wrap: v.doc.wrap,
    frames: v.doc.frames.length,
    view: v.view,
    ground: v.ground,
    grid: v.grid,
    mini: v.mini,
    shut: v.shut,
    strip: v.strip,
  }));
  const z = v.view.zoom;
  const turn = Math.round((((v.view.turn * 180) / Math.PI) % 360 + 360) % 360);
  const ground = (e: React.MouseEvent) =>
    openMenu(
      e,
      [
        ['check', 'Checkerboard'],
        ['dark', 'Dark'],
        ['light', 'Light'],
        ['#7fae8a', 'Green'],
        ['#c86ab0', 'Pink'],
      ].map(([id, label]) => ({
        label: label + (v.ground === id ? '  ✓' : ''),
        run: () => ed.set({ ground: id! }),
      })),
    );
  const small = play.use(p => p.small);
  const size = (e: React.MouseEvent) =>
    openMenu(
      e,
      [
        [0, 'Fits'],
        [1, '1 time'],
        [2, '2 times'],
        [3, '3 times'],
        [4, '4 times'],
      ].map(([n, t]) => ({
        label: `${t}${v.mini === n ? '  ✓' : ''}`,
        run: () => {
          ed.set({ mini: n as number });
          if (!play.v.small) toggleSmall();
        },
      })),
    );
  return (
    <div className="status">
      <span className="mono">
        {v.w} × {v.h}
      </span>
      <span className="grow" />
      <button
        className="ghost small"
        onClick={ground}
        data-tip="What shows through where nothing is painted"
      >
        Ground
      </button>
      <IB
        i={I.mirror}
        tip="Mirror the view"
        {...k('mirrorview')}
        on={v.view.flip}
        run={mirrorView}
      />
      <IB i={I.turnl} tip="Turn left" {...k('turnleft')} run={() => turnBy(-15)} />
      {!!turn && (
        <button className="ghost small mono" data-tip="Straighten" onClick={straighten}>
          {turn}°
        </button>
      )}
      <IB i={I.turnr} tip="Turn right" {...k('turnright')} run={() => turnBy(15)} />
      {(v.mode === 'pixel' || !!v.sets || !!v.ui) && (
        <IB
          i={I.tile}
          tip="Grid and guides"
          {...k('grid')}
          on={v.grid}
          run={() => ed.set({ grid: !v.grid })}
        />
      )}
      <IB i={I.small} tip="A small window with the drawing" on={small} run={toggleSmall} />
      <button
        className="ghost small mono"
        aria-label="Size of the small window"
        onClick={size}
      >
        {v.mini ? `${v.mini}×` : 'fit'}
      </button>
      <IB
        i={I.film}
        tip="Frames, for animations"
        on={v.frames > 1 ? !v.shut.includes('frames') : v.strip}
        run={() =>
          ed.set(x =>
            x.doc.frames.length > 1
              ? {
                  shut: x.shut.includes('frames')
                    ? x.shut.filter(s => s !== 'frames')
                    : [...x.shut, 'frames'],
                }
              : { strip: !x.strip },
          )
        }
      />
      <IB
        i={I.repeat}
        tip="A texture that repeats: everything goes over the edge"
        {...k('wrap')}
        on={!!v.wrap}
        run={wrap}
      />
      <i className="sep" />
      <IB i={I.minus} tip="Zoom out" {...k('zoomout')} run={() => zoomBy(-1)} />
      <button
        className="ghost small mono zoom"
        data-tip={`Real size  ·  ${keyFor('actual')}`}
        onClick={actual}
      >
        {z < 0.1 ? (z * 100).toFixed(1) : Math.round(z * 100)}%
      </button>
      <IB i={I.plus} tip="Zoom in" {...k('zoomin')} run={() => zoomBy(1)} />
      <IB i={I.fit} tip="Whole drawing" {...k('fit')} run={fitView} />
    </div>
  );
}

/** A picture came from outside: what should it be? */
function Outside() {
  const b = outside.use(o => o.blob);
  const close = () => outside.set({ blob: null });
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!b) return;
    const u = URL.createObjectURL(b);
    setUrl(u);
    return () => {
      setUrl('');
      URL.revokeObjectURL(u);
    };
  }, [b]);
  if (!b) return null;
  return (
    <Dialog title="A picture from outside" close={close}>
      <div className="col">
        {url && <img src={url} alt="" className="outside" />}
        <button
          className="main"
          onClick={() => {
            close();
            void asReference(b);
          }}
        >
          To draw after, on a layer of its own
        </button>
        <p className="dim sm">Dimmed, and never exported.</p>
        <button
          onClick={() => {
            close();
            void asPaint(b);
          }}
        >
          As paint, in the colours of this palette
        </button>
        <p className="dim sm">
          Every pixel takes the closest colour. What is more than half transparent stays clear.
        </p>
        <button onClick={close}>Cancel</button>
      </div>
    </Dialog>
  );
}

function Start() {
  const wait = file.use(f => f.loading);
  return wait ? (
    <main className="empty">
      <h1>{wait}</h1>
    </main>
  ) : (
    <main className="empty">
      <div className="start">
        <h1>A new drawing</h1>
        <NewForm />
      </div>
    </main>
  );
}

export function DrawRoom() {
  const on = ed.use(v => v.open);
  const bare = ed.use(v => v.bare);
  const fast = ed.use(v => v.quick);
  const high = ed.use(v => v.part === 'high');
  const wide = ed.use(v => v.wide[v.part === 'high' ? 'high' : 'right']);
  const piece = ed.use(v => !!v.doc.ui);
  const film = ed.use(
    v => v.quick || (v.doc.frames.length > 1 ? !v.shut.includes('frames') : v.strip),
  );
  useEffect(() => {
    if (!on) return;
    const f = (e: ClipboardEvent) => {
      if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
      void onPaste(e);
    };
    addEventListener('paste', f);
    return () => {
      removeEventListener('paste', f);
      settle();
    };
  }, [on]);
  return on ? (
    <div className="draw">
      {!bare && !fast && <Options />}
      <LookBar />
      <NoteBar />
      <div className="desk">
        {!bare && !fast && <Tools />}
        <Canvas />
        {!bare && !fast && piece && <Edge of="piece" name="Width of the preview" least={250} />}
        {!bare && !fast && <PiecePreview />}
        {!bare && !fast && (
          <Edge of={high ? 'high' : 'right'} name="Width of the side" least={226} />
        )}
        {!bare && !fast && (
          <aside className={high ? 'right high' : 'right'} style={wide ? { width: wide } : undefined}>
            <PiecePanel frame={Panel} />
            <Lamp frame={Panel} />
            <Colours frame={Panel} />
            <TilePanel frame={Panel} />
            <Layers />
          </aside>
        )}
      </div>
      {!bare && film && <Timeline />}
      {!bare && <Status />}
      <Outside />
      <PaletteDialogs />
      <PixelDialogs />
      <PieceDialogs />
      <FillFrames />
      <PartDialogs />
    </div>
  ) : (
    <Start />
  );
}
