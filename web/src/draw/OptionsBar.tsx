import type { ReactNode } from 'react';
import { layerOf } from '../../../engine/doc.ts';
import { colourOf, usable } from '../../../engine/palette.ts';
import { paletteFor } from '../../../engine/render.ts';
import { setOf } from '../../../engine/tilemap.ts';
import { keyFor } from '../keys.ts';
import { I, IB, Num, Pop, Slide } from '../ui.tsx';
import { clear, copy, cut, pasteAny } from './clip.ts';
import { filling, respects } from './bucket.ts';
import { Parts } from './Heights.tsx';
import { onHeights } from './tools.ts';
import {
  goBack,
  goOn,
  goPart,
  selectAll,
  selectNone,
  selectRest,
  tool,
  turnPiece,
} from './commands.ts';
import { Dithers } from './Pixel.tsx';
import { adjust, dropSession, session, settle, type Session } from './session.ts';
import {
  change as option,
  ed,
  shared,
  sharedPalette,
  table,
  type Look,
  type SelKind,
  type Shape,
  type Tool,
} from './state.ts';

const k = (id: string) => ({ k: keyFor(id) ?? '' });

const TOOLS: [Tool, string, string][] = [
  ['brush', 'Brush', I.draw],
  ['eraser', 'Eraser', I.eraser],
  ['curve', 'Curve', I.curve],
  ['shape', 'Lines and shapes', I.shapes],
  ['fill', 'Fill', I.bucket],
  ['shade', 'Darker and lighter', I.shade],
  ['select', 'Select', I.select],
  ['move', 'Move, scale and turn', I.move],
  ['pick', 'Take a colour', I.pick],
  ['hand', 'Move the canvas', I.hand],
  ['tile', 'Place tiles', I.tile],
  ['guide', 'Move the guides', I.guide],
];

export function Tools() {
  const t = ed.use(v => v.tool);
  const high = ed.use(() => onHeights());
  const tiled = ed.use(v => !!setOf(v.doc, v.layer));
  const piece = ed.use(v => !!v.doc.ui);
  return (
    <div className="tools" role="toolbar" aria-label="Tools" aria-orientation="vertical">
      {TOOLS.filter(([id]) => (id !== 'tile' || tiled) && (id !== 'guide' || piece)).map(
        ([id, name, icon]) => (
          <IB
            key={id}
            i={icon}
            s={18}
            tip={id === 'shade' && high ? 'Higher and lower' : name}
            {...k(id)}
            on={t === id}
            run={() => tool(id)}
          />
        ),
      )}
    </div>
  );
}

function Seg<X extends string>({
  v,
  set,
  of,
}: {
  v: X;
  set: (x: X) => void;
  of: [X, string, string][];
}) {
  return (
    <span className="seg">
      {of.map(([id, name, icon]) => (
        <IB key={id} i={icon} tip={name} on={v === id} run={() => set(id)} />
      ))}
    </span>
  );
}

const Tick = ({
  on,
  set,
  tip,
  children,
}: {
  on: boolean;
  set: (b: boolean) => void;
  tip?: string;
  children: ReactNode;
}) => (
  <label data-tip={tip}>
    <input type="checkbox" checked={on} onChange={e => set(e.target.checked)} />
    {children}
  </label>
);

function Size() {
  const s = ed.use(v => v.sets[v.tool].size);
  return (
    <label data-tip={`${keyFor('smaller')} and ${keyFor('bigger')}, or Alt+wheel`}>
      Size{' '}
      <input
        type="range"
        aria-label="Brush size"
        min={0}
        max={100}
        value={(Math.log(s) / Math.log(500)) * 100}
        onChange={e => option({ size: Math.max(1, Math.round(500 ** (+e.target.value / 100))) })}
      />
      <Num
        label="Size in pixels"
        v={s}
        min={1}
        max={500}
        set={size => option({ size: Math.round(size) })}
      />
    </label>
  );
}

function Only() {
  shared.use(s => s.pals);
  const v = ed.usePick(v => ({ doc: v.doc, layer: v.layer, over: v.over }));
  const l = layerOf(v.doc, v.layer);
  if (!l) return null;
  const t = table(v.doc, l.pal);
  const list = usable(paletteFor(v.doc, l.pal, sharedPalette), v.doc.local[l.pal]);
  return (
    <Pop i={I.only} tip="Paint only over some colours" on={!!v.over.length}>
      {() => (
        <div className="col" style={{ width: 232 }}>
          <p className="sm">
            Everything else stays as it is. {v.over.length ? '' : 'Now: over everything.'}
          </p>
          <div className="swatches">
            {list.map(s => (
              <button
                key={s.n}
                className={v.over.includes(s.n) ? 'on' : ''}
                aria-pressed={v.over.includes(s.n)}
                aria-label={`Over ${s.name || 'slot ' + s.n}`}
                style={{ background: colourOf(t, s.n) }}
                onClick={() =>
                  ed.set({
                    over: v.over.includes(s.n)
                      ? v.over.filter(x => x !== s.n)
                      : [...v.over, s.n],
                  })
                }
              />
            ))}
          </div>
          <div className="row">
            <button
              className="small"
              aria-pressed={v.over.includes(0)}
              onClick={() =>
                ed.set({
                  over: v.over.includes(0) ? v.over.filter(x => x) : [...v.over, 0],
                })
              }
            >
              {v.over.includes(0) ? 'Also where nothing is ✓' : 'Also where nothing is'}
            </button>
            <button
              className="small"
              disabled={!v.over.length}
              onClick={() => ed.set({ over: [] })}
            >
              Everything
            </button>
          </div>
        </div>
      )}
    </Pop>
  );
}

function Mirrors() {
  const m = ed.use(v => v.mirror);
  return (
    <span className="seg">
      <IB
        i={I.mirror}
        tip="Mirror what you draw, left and right"
        {...k('mirrorx')}
        on={m.x}
        run={() => ed.set({ mirror: { ...m, x: !m.x } })}
      />
      <IB
        i={I.mirrorv}
        tip="Mirror what you draw, up and down"
        {...k('mirrory')}
        on={m.y}
        run={() => ed.set({ mirror: { ...m, y: !m.y } })}
      />
    </span>
  );
}

function Ends() {
  const s = ed.use(v => v.sets[v.tool]);
  const n = () => {};
  return (
    <Pop i={I.taper} tip="Thin ends" on={!!(s.taperIn || s.taperOut)}>
      {() => (
        <div className="col sliders" style={{ width: 300 }}>
          <Slide
            n="Start"
            v={s.taperIn}
            min={0}
            max={400}
            u=" px"
            set={taperIn => option({ taperIn })}
            done={n}
          />
          <Slide
            n="End"
            v={s.taperOut}
            min={0}
            max={400}
            u=" px"
            set={taperOut => option({ taperOut })}
            done={n}
          />
          <p className="dim sm">
            Over this length the line grows to its full width, and thins out again. The end appears
            when you let go.
          </p>
        </div>
      )}
    </Pop>
  );
}

function Pen() {
  const p = ed.use(v => v.pen);
  const set = (x: Partial<typeof p>) => ed.set({ pen: { ...p, ...x } });
  const n = () => {};
  return (
    <Pop i={I.pen} tip="Pen pressure" on={p.on}>
      {() => (
        <div className="col sliders" style={{ width: 300 }}>
          <Tick on={p.on} set={on => set({ on })}>
            Pressure changes the width
          </Tick>
          <Slide
            n="Thinnest"
            v={Math.round(p.min * 100)}
            min={0}
            max={100}
            u=" %"
            set={v => set({ min: v / 100 })}
            done={n}
          />
          <Slide
            n="Firmness"
            v={p.curve}
            min={0.3}
            max={3}
            st={0.1}
            tip="Higher: press harder for the same width"
            set={curve => set({ curve })}
            done={n}
          />
          <p className="dim sm">Only for pens. A mouse always draws at full width.</p>
        </div>
      )}
    </Pop>
  );
}

function Smooth() {
  const smooth = ed.use(v => v.sets[v.tool].smooth);
  return (
    <label data-tip="Steadies the line. It follows a little behind and catches up when you let go">
      Smooth{' '}
      <input
        type="range"
        aria-label="Smoothing"
        min={0}
        max={100}
        value={smooth}
        onChange={e => option({ smooth: +e.target.value })}
      />
      <span className="mono num">{smooth}</span>
    </label>
  );
}

function Round() {
  const square = ed.use(v => v.sets[v.tool].square);
  return (
    <Seg
      v={square ? 'square' : 'round'}
      set={x => option({ square: x === 'square' })}
      of={[
        ['round', 'Round', I.round],
        ['square', 'Square', I.square],
      ]}
    />
  );
}

function Rest({ dither = true }: { dither?: boolean }) {
  return (
    <>
      <i className="sep" />
      <Only />
      {dither && <Dithers />}
      <Mirrors />
    </>
  );
}

type FloatSession = Extract<Session, { kind: 'float' }>;
type FloatBox = NonNullable<FloatSession['piece']['box']>;

function FloatOptions({ f, b }: { f: FloatSession; b: FloatBox }) {
  return (
    <>
      <label>
        X{' '}
        <Num
          label="Left"
          v={f.place.x - (b.w * Math.abs(f.place.sx)) / 2}
          min={-9999}
          max={9999}
          set={x => adjust({ x: x + (b.w * Math.abs(f.place.sx)) / 2 })}
        />
      </label>
      <label>
        Y{' '}
        <Num
          label="Top"
          v={f.place.y - (b.h * Math.abs(f.place.sy)) / 2}
          min={-9999}
          max={9999}
          set={y => adjust({ y: y + (b.h * Math.abs(f.place.sy)) / 2 })}
        />
      </label>
      <label data-tip="In percent">
        W{' '}
        <Num
          label="Width in percent"
          v={Math.abs(f.place.sx) * 100}
          min={1}
          max={6400}
          set={x => adjust({ sx: (x / 100) * Math.sign(f.place.sx) })}
        />
      </label>
      <label data-tip="In percent">
        H{' '}
        <Num
          label="Height in percent"
          v={Math.abs(f.place.sy) * 100}
          min={1}
          max={6400}
          set={y => adjust({ sy: (y / 100) * Math.sign(f.place.sy) })}
        />
      </label>
      <label>
        Turn{' '}
        <Num
          label="Turn in degrees"
          v={(f.place.turn * 180) / Math.PI}
          min={-360}
          max={360}
          set={x => adjust({ turn: (x * Math.PI) / 180 })}
        />°
      </label>
      <Flips />
      <button className="main small" onClick={settle}>
        Done
      </button>
      <button className="small" onClick={dropSession}>
        Cancel
      </button>
      <span className="dim sm">Shift keeps the shape. Enter is done, Escape drops it.</span>
    </>
  );
}

function BrushOptions() {
  return (
    <>
      <Size />
      <Round />
      <Smooth />
      <Ends />
      <Pen />
      <Rest />
    </>
  );
}

function FillOptions() {
  const v = ed.usePick(v => ({ doc: v.doc, layer: v.layer, part: v.part, s: v.sets.fill }));
  const s = v.s;
  const how = respects(v.doc, v.layer);
  const a = v.doc.layers.find(l => l.anchor);
  const busy = filling.use(f => f.busy);
  const low =
    how === 'anchor' &&
    a &&
    v.doc.layers.indexOf(a) < v.doc.layers.findIndex(l => l.id === v.layer);
  return (
    <>
      <Seg
        v={s.fill}
        set={fill => option({ fill })}
        of={[
          ['spot', 'Fill where you click', I.bucket],
          ['loop', 'Fill everything closed inside a loop', I.lasso],
        ]}
      />
      <label data-tip="What stops the fill">
        Respect{' '}
        <select
          aria-label="What the fill respects"
          value={how}
          onChange={e => option({ look: e.target.value as Look })}
        >
          <option value="anchor" disabled={!a || a.id === v.layer}>
            The anchor{a ? ` (${a.name})` : ''}
          </option>
          <option value="layer">This layer</option>
          <option value="all">All layers</option>
        </select>
      </label>
      <Slide
        short
        n="Ignore gaps"
        v={s.gap}
        min={0}
        max={40}
        u=" px"
        tip="Openings up to this wide count as closed"
        set={gap => option({ gap })}
      />
      <Slide
        short
        n="Overfill"
        v={s.over}
        min={0}
        max={20}
        u=" px"
        tip="How far the colour goes under the lines, so no light seam shows. It never comes out on the other side"
        set={over => option({ over })}
      />
      {v.doc.frames.length > 1 && (
        <Tick
          on={s.frames}
          set={frames => option({ frames })}
          tip="The same spot in every frame of this clip. You see the result first"
        >
          Every frame
        </Tick>
      )}
      <Only />
      <Dithers />
      <span className="dim sm" role="status">
        {busy
          ? 'Filling…'
          : low && v.part === 'paint'
            ? 'The anchor lies below this layer, so nothing goes under its lines.'
            : !a
              ? 'Tip: mark the layer with the outlines as the anchor.'
              : s.fill === 'loop'
                ? 'Draw a loop around the areas.'
                : 'The right button clears an area.'}
      </span>
    </>
  );
}

function ShadeOptions() {
  const s = ed.use(v => v.sets[v.tool]);
  const high = ed.use(() => onHeights());
  if (high) {
    return (
      <>
        <Size />
        <Seg
          v={s.lighter ? 'l' : 'd'}
          set={x => option({ lighter: x === 'l' })}
          of={[
            ['l', 'Higher', I.up],
            ['d', 'Lower', I.down],
          ]}
        />
        <Slide
          short
          n="Strength"
          v={s.strength}
          min={0}
          max={111}
          tip="How many of the 223 steps the middle of the brush goes in one stroke"
          set={x => option({ strength: Math.max(1, x) })}
        />
        <Slide
          short
          n="Soft"
          v={s.soft}
          min={0}
          max={100}
          u=" %"
          tip="0 has a hard edge, 100 is a round hill"
          set={soft => option({ soft })}
        />
        <Rest dither={false} />
        <span className="dim sm">The right button does the opposite.</span>
      </>
    );
  }
  return (
    <>
      <Size />
      <Round />
      <Seg
        v={s.lighter ? 'l' : 'd'}
        set={x => option({ lighter: x === 'l' })}
        of={[
          ['d', 'Darker', I.moon],
          ['l', 'Lighter', I.sun],
        ]}
      />
      <Rest dither={false} />
      <span className="dim sm">
        One step along the colour's ramp for each stroke. The right button does the opposite.
      </span>
    </>
  );
}

function CurveOptions() {
  const f = session.use(x => x.s);
  return (
    <>
      <Size />
      <Round />
      <Ends />
      <Rest />
      {f ? (
        <>
          <button className="main small" onClick={settle}>
            Done
          </button>
          <button className="small" onClick={dropSession}>
            Cancel
          </button>
        </>
      ) : null}
      <span className="dim sm">
        {f
          ? 'Drag the points, or add more. Backspace takes the last one away.'
          : 'Click along the line you want.'}
      </span>
    </>
  );
}

function ShapeOptions() {
  const s = ed.use(v => v.sets[v.tool]);
  return (
    <>
      <Seg<Shape>
        v={s.shape}
        set={shape => {
          settle();
          option({ shape });
        }}
        of={[
          ['line', 'Line', I.line],
          ['rect', 'Rectangle', I.square],
          ['ellipse', 'Ellipse', I.round],
          ['polygon', 'Polygon', I.polygon],
        ]}
      />
      {s.shape !== 'line' && (
        <Seg
          v={s.body}
          set={body => option({ body })}
          of={[
            ['line', 'Outline', I.outline],
            ['fill', 'Filled', I.filled],
            ['both', 'Both', I.bothfill],
          ]}
        />
      )}
      <Size />
      <Round />
      {s.shape === 'line' && <Ends />}
      <Rest />
      <span className="dim sm">
        {s.shape === 'polygon'
          ? 'Click the corners. Enter closes it.'
          : 'Shift keeps it even, Ctrl draws from the middle.'}
      </span>
    </>
  );
}

function SelectOptions() {
  const v = ed.usePick(v => ({ s: v.sets[v.tool], sel: v.sel }));
  const s = v.s;
  return (
    <>
      <Seg<SelKind>
        v={s.sel}
        set={sel => option({ sel })}
        of={[
          ['rect', 'Rectangle', I.select],
          ['lasso', 'Freehand', I.lasso],
          ['wand', 'What touches', I.wand],
          ['colour', 'All of one colour', I.drop],
        ]}
      />
      {(s.sel === 'wand' || s.sel === 'colour') && (
        <Tick
          on={s.all}
          set={all => option({ all })}
          tip="Otherwise only the chosen layer"
        >
          Look at all layers
        </Tick>
      )}
      <i className="sep" />
      <button className="small" data-tip={keyFor('all')} onClick={selectAll}>
        All
      </button>
      <button className="small" disabled={!v.sel} data-tip={keyFor('none')} onClick={selectNone}>
        None
      </button>
      <button className="small" data-tip={keyFor('invert')} onClick={selectRest}>
        Invert
      </button>
      <Flips />
      <Edit />
      <span className="dim sm">Ctrl adds, Alt or the right button takes away.</span>
    </>
  );
}

function GuideOptions() {
  const guide = ed.use(v => v.guide);
  return (
    <>
      <span className="seg">
        <button
          className={`small ${guide === 'cut' ? 'on' : ''}`}
          aria-pressed={guide === 'cut'}
          onClick={() => ed.set({ guide: 'cut' })}
        >
          Where it is cut
        </button>
        <button
          className={`small ${guide === 'room' ? 'on' : ''}`}
          aria-pressed={guide === 'room'}
          onClick={() => ed.set({ guide: 'room' })}
        >
          Where the text goes
        </button>
      </span>
      <span className="dim sm">Drag the lines. Outside of the cuts nothing is stretched.</span>
    </>
  );
}

export function Options() {
  const v = ed.usePick(v => ({ tool: v.tool, canUndo: v.canUndo, canRedo: v.canRedo, doc: v.doc, layer: v.layer }));
  const f = session.use(x => x.s);
  const t = v.tool;
  const b = f?.kind === 'float' && f.piece.box;
  return (
    <div className="bar" role="toolbar" aria-label="Options">
      <Parts go={goPart} />
      <IB i={I.undo} tip="Undo" {...k('undo')} off={!v.canUndo && !f} run={goBack} />
      <IB i={I.redo} tip="Redo" {...k('redo')} off={!v.canRedo} run={goOn} />
      <i className="sep" />
      {f?.kind === 'float' && b ? (
        <FloatOptions f={f} b={b} />
      ) : t === 'brush' || t === 'eraser' ? (
        <BrushOptions />
      ) : t === 'fill' ? (
        <FillOptions />
      ) : t === 'shade' ? (
        <ShadeOptions />
      ) : t === 'curve' ? (
        <CurveOptions />
      ) : t === 'shape' ? (
        <ShapeOptions />
      ) : t === 'select' ? (
        <SelectOptions />
      ) : t === 'move' ? (
        <>
          <Flips />
          <Edit />
          <span className="dim sm">
            {layerOf(v.doc, v.layer)?.ref
              ? 'Drag the picture or its corners.'
              : 'Click to pick up the selection, or the whole layer.'}
          </span>
        </>
      ) : t === 'tile' ? (
        <>
          <Flips />
          <span className="dim sm">
            Click or drag to place the tile. The right button takes tiles away, Alt+click takes the
            one there.
          </span>
        </>
      ) : t === 'guide' ? (
        <GuideOptions />
      ) : t === 'pick' ? (
        <span className="dim sm">
          Left for the first colour, right for the second. Alt+click does this with any tool.
        </span>
      ) : (
        <span className="dim sm">Holding Space does this with any tool.</span>
      )}
    </div>
  );
}

const Flips = () => (
  <span className="seg">
    <IB
      i={I.mirror}
      tip="Flip left and right"
      {...k('flipx')}
      run={() => turnPiece({ sx: -1 })}
    />
    <IB
      i={I.mirrorv}
      tip="Flip up and down"
      {...k('flipy')}
      run={() => turnPiece({ sy: -1 })}
    />
    <IB
      i={I.turnr}
      tip="Turn by a quarter"
      {...k('quarter')}
      run={() => turnPiece({ turn: Math.PI / 2 })}
    />
  </span>
);

const Edit = () => (
  <span className="seg">
    <IB i={I.cut} tip="Cut" {...k('cut')} run={cut} />
    <IB i={I.copy} tip="Copy" {...k('copy')} run={() => copy()} />
    <IB i={I.paste} tip="Paste" k="Ctrl+V" run={() => void pasteAny()} />
    <IB i={I.bin} tip="Clear" {...k('clear')} run={() => clear()} />
  </span>
);
