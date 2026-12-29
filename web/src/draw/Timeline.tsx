// Layers down, frames across. In quick mode only a strip of small pictures.
import { memo, useEffect, useRef, useState } from 'react';
import { changeClip, clipOf, dropClip, frameName, linked, MAX_HOLD } from '../../../engine/anim.ts';
import { frameAt, tilesAt, type Clip, type Doc, type Layer } from '../../../engine/doc.ts';
import { layersOf, only } from '../../../engine/parts.ts';
import { thumb } from '../../../engine/render.ts';
import { keyFor } from '../keys.ts';
import { ask, I, IB, Num, openMenu, Pop, Slide } from '../ui.tsx';
import { dropThem, holdFor, link, newClip, newFrame, onion, quick, rename, shift, twinFrames, unlink } from './frames.ts';
import { play, toggle, toggleSmall } from './play.ts';
import { change, choose } from './session.ts';
import { ed, picked, shared, sharedPalette, table } from './state.ts';

const k = (id: string) => ({ k: keyFor(id) ?? '' });

/** A small picture of a whole frame. It is made again only if something in it changed. */
const Shot = memo(function Shot({ d, frame, size, colours }: { d: Doc; frame: string; size: number; colours: string }) {
  const r = useRef<HTMLCanvasElement>(null);
  const had = useRef<unknown[]>([]);
  useEffect(() => {
    const c = r.current!;
    const l = d.layers.filter(x => x.kind === 'paint' && !x.hidden);
    const key = [size, d.w, d.h, colours, ...l.flatMap(x => [tilesAt(d, x.id, frame), table(d, x.pal)])];
    if (key.length === had.current.length && key.every((x, i) => x === had.current[i])) return;
    had.current = key;
    const z = Math.min(size * 1.5 / d.w, size / d.h);
    c.width = Math.max(1, Math.round(d.w * z));
    c.height = Math.max(1, Math.round(d.h * z));
    const g = c.getContext('2d')!;
    for (const x of l) {
      const t = tilesAt(d, x.id, frame);
      if (!t.size) continue;
      const p = thumb(t, table(d, x.pal), d.w, d.h, Math.max(c.width, c.height));
      const q = new OffscreenCanvas(p.w, p.h);
      q.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(p.px.buffer), p.w, p.h), 0, 0);
      g.drawImage(q, 0, 0, c.width, c.height);
    }
  });
  return <canvas ref={r} className="shot" />;
});

function pick(e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }, id: string, layer?: string) {
  const d = ed.v.doc;
  const now = picked();
  if (e.shiftKey) {
    const a = frameAt(d, ed.v.frame);
    const b = frameAt(d, id);
    choose({ ...(layer ? { layer } : {}), picked: d.frames.slice(Math.min(a, b), Math.max(a, b) + 1).map(f => f.id) });
    return;
  }
  if (e.ctrlKey || e.metaKey) {
    const l = now.includes(id) ? now.filter(x => x !== id) : [...now, id];
    if (l.length) {
      choose({
        frame: l.includes(ed.v.frame) ? ed.v.frame : l[0]!,
        picked: l.length > 1 ? l : [],
        ...(layer ? { layer } : {}),
      });
    }
    return;
  }
  choose({ frame: id, ...(layer ? { layer } : {}), picked: [] });
}

const menu = (e: React.MouseEvent, id: string, layer?: string) => {
  if (!picked().includes(id)) choose({ frame: id, picked: [] });
  if (layer) choose({ layer });
  const n = picked().length;
  const d = ed.v.doc;
  const own = d.layers.find(l => l.id === ed.v.layer);
  const c = own?.cels[id];
  const many = n > 1 ? `these ${n} frames` : 'this frame';
  openMenu(e, [
    { label: 'New empty frame after it', run: () => newFrame(false) },
    { label: `Duplicate ${many}`, run: twinFrames },
    { label: 'Name it…', run: () => void rename(id) },
    '-',
    ...[1, 2, 3, 4].map(h => ({ label: `Hold for ${h}`, run: () => holdFor(() => h) })),
    '-',
    { label: `One drawing for ${many}, on this layer`, run: link, off: n < 2 },
    {
      label: 'A drawing of its own again',
      run: unlink,
      off: !c || Object.values(own!.cels).filter(x => x === c).length < 2,
    },
    { label: 'Make a clip of them…', run: () => void newClip() },
    '-',
    { label: `Take out ${many}`, bad: true, run: dropThem },
  ]);
};

function Clips({ d }: { d: Doc }) {
  return (
    <>
      {d.clips.map(c => {
        const a = frameAt(d, c.from);
        const b = frameAt(d, c.to);
        return (
          <div key={c.id} className="clip" style={{ gridColumn: `${a + 2} / ${b + 3}` }}>
            <Pop
              i=""
              tip={`Clip ${c.name}`}
              label={
                <span className="cut">
                  {c.name} · {c.fps}
                  {c.loop === 'loop' ? '' : c.loop === 'once' ? ' · once' : ' · and back'}
                </span>
              }
            >
              {shut => <Settings c={c} shut={shut} />}
            </Pop>
          </div>
        );
      })}
    </>
  );
}

function Settings({ c, shut }: { c: Clip; shut: () => void }) {
  const d = ed.use(v => v.doc);
  const now = d.clips.find(x => x.id === c.id);
  if (!now) return null;
  const set = (p: Partial<Clip>, key = '') => change(x => changeClip(x, c.id, p), 'Change the clip', key);
  return (
    <div className="col" style={{ width: 250 }}>
      <div className="row">
        <b className="grow cut">{now.name}</b>
        <button
          className="small"
          onClick={() =>
            void ask('Name of the clip', now.name, 'Rename').then(n => {
              if (n) set({ name: n.slice(0, 60) });
            })
          }
        >
          Rename…
        </button>
      </div>
      <label className="row">
        Pictures a second <Num label="Speed of the clip" v={now.fps} min={1} max={60} set={fps => set({ fps })} />
      </label>
      <Loops v={now.loop} set={loop => set({ loop })} />
      <button
        className="small"
        onClick={() => {
          shut();
          change(x => dropClip(x, c.id), 'Remove the clip');
        }}
      >
        Remove the clip, keep its frames
      </button>
    </div>
  );
}

const Loops = ({ v, set }: { v: Clip['loop']; set: (l: Clip['loop']) => void }) => (
  <span className="seg" role="group" aria-label="How it repeats">
    {([['loop', 'Round'], ['pingpong', 'Back and forth'], ['once', 'Once']] as const).map(([id, n]) => (
      <button key={id} className={`small ${v === id ? 'on' : ''}`} aria-pressed={v === id} onClick={() => set(id)}>
        {n}
      </button>
    ))}
  </span>
);

function Onion() {
  const o = ed.use(v => v.onion);
  const set = (p: Partial<typeof o>) => ed.set(v => ({ onion: { ...v.onion, ...p } }));
  const n = () => {};
  return (
    <>
      <IB i={I.onion} tip="Onion skin" {...k(ed.v.quick ? 'qonion' : 'onions')} on={o.on} run={onion} />
      <Pop i={I.down} tip="How the onion skin looks">
        {() => (
          <div className="col sliders" style={{ width: 280 }}>
            <Slide n="Before" v={o.before} min={0} max={5} set={before => set({ before })} done={n} />
            <Slide n="After" v={o.after} min={0} max={5} set={after => set({ after })} done={n} />
            <Slide n="Strength" v={Math.round(o.strength * 100)} min={5} max={100} u=" %" set={v => set({ strength: v / 100 })} done={n} />
            <Slide
              n="Colour"
              v={Math.round(o.tint * 100)}
              min={0}
              max={100}
              u=" %"
              tip="0 keeps the colours of the drawing"
              set={v => set({ tint: v / 100 })}
              done={n}
            />
            <div className="row">
              <input type="color" aria-label="Colour of the frames before" value={o.was} onChange={e => set({ was: e.target.value })} />
              before
              <input type="color" aria-label="Colour of the frames after" value={o.next} onChange={e => set({ next: e.target.value })} />
              after
            </div>
            <label className="row">
              <input type="checkbox" checked={o.all} onChange={e => set({ all: e.target.checked })} />
              Of all layers, not only this one
            </label>
          </div>
        )}
      </Pop>
    </>
  );
}

/** Marks what plays, without making the whole timeline again. */
function Marker({ d }: { d: Doc }) {
  const at = play.use(p => (p.on || p.small ? p.frame : ''));
  const i = at ? frameAt(d, at) : -1;
  return i < 0 ? null : <i className="playing" style={{ gridColumn: i + 2 }} />;
}

const NONE: readonly string[] = [];

export function Timeline() {
  shared.use(s => s.pals);
  const d = ed.use(v => v.doc);
  const frame = ed.use(v => v.frame);
  const layer = ed.use(v => v.layer);
  const part = ed.use(v => v.part);
  const many = ed.use(v => v.picked);
  const wide = Math.max(44, Math.ceil(Math.min(81, 54 * d.w / d.h)) + 8);
  const fast = ed.use(v => v.quick);
  const variant = ed.use(v => v.variant);
  const on = play.use(p => p.on);
  const small = play.use(p => p.small);
  const [drag, setDrag] = useState<string[]>([]);
  const [over, setOver] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  const clip = clipOf(d, frame);
  const i = frameAt(d, frame);
  const set = new Set(many.length ? many : [frame]);
  const hold = d.frames[i]?.hold ?? 1;
  const fps = clip?.fps ?? d.fps;

  useEffect(() => {
    const t = setTimeout(() => {
      box.current?.querySelector('.fr.cur')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, 0);
    return () => clearTimeout(t);
  }, [frame, d.frames.length]);

  const speed = (n: number) => change(x => (clip ? changeClip(x, clip.id, { fps: n }) : { ...x, fps: n }), 'Speed', 'speed');
  const drop = (n: number) => {
    if (drag.length && n >= 0) shift(drag, n);
    setDrag([]);
    setOver(-1);
  };
  const rows: readonly Layer[] = fast ? [] : layersOf(d, part, sharedPalette).filter(l => l.kind === 'paint').reverse();
  const shown = only(d, part, sharedPalette);

  return (
    <section className={`tl ${fast ? 'fast' : ''}`} aria-label="Frames">
      <div className="bar" role="toolbar" aria-label="Frame tools">
        <IB i={on ? I.stop : I.play} tip={on ? 'Stop' : 'Play'} {...k(fast ? 'qplay' : 'playstop')} on={on} run={toggle} />
        <IB i={I.small} tip="Play in a small window while you draw" on={small} run={toggleSmall} />
        <label data-tip={clip ? `The speed of "${clip.name}"` : 'The speed of frames that are in no clip'}>
          <Num label="Pictures a second" v={fps} min={1} max={60} width={48} set={speed} /> a second
        </label>
        <i className="sep" />
        <IB i={I.plus} tip="New empty frame" {...k(fast ? 'qnew' : 'addframe')} run={() => newFrame(false)} />
        <IB
          i={I.copy}
          tip={many.length > 1 ? 'Duplicate these frames' : 'New frame with a copy of this drawing'}
          {...k(fast ? 'qcopy' : 'twinframe')}
          run={() => (many.length > 1 ? twinFrames() : newFrame(true))}
        />
        <IB i={I.bin} tip="Take the chosen frames out" {...(fast ? k('qdrop') : {})} run={dropThem} />
        <label data-tip="For how many pictures it stays">
          Hold <Num label="Hold" v={hold} min={1} max={MAX_HOLD} width={48} set={n => holdFor(() => Math.round(n))} />
        </label>
        <i className="sep" />
        <Onion />
        {!fast && (
          <>
            <i className="sep" />
            <IB i={I.link} tip="One drawing for the chosen frames, on this layer" off={set.size < 2} run={link} />
            <IB
              i={I.unlink}
              tip="A drawing of its own again"
              off={!d.layers.some(l => l.id === layer && [...set].some(f => l.cels[f] && Object.values(l.cels).filter(c => c === l.cels[f]).length > 1))}
              run={unlink}
            />
            <button className="small" onClick={() => void newClip()}>
              Clip…
            </button>
          </>
        )}
        <span className="end dim sm" role="status">
          {many.length > 1
            ? `${many.length} frames chosen. Moving and turning goes for all of them`
            : `Frame ${i + 1} of ${d.frames.length}`}
        </span>
        <button
          className={`small ${fast ? 'on' : ''}`}
          aria-pressed={fast}
          data-tip={`Quick mode: single keys for frames  ·  ${keyFor('quick')}`}
          onClick={quick}
        >
          {fast ? 'Leave quick mode' : 'Quick'}
        </button>
      </div>
      <div className="cells" ref={box}>
        <div
          className="grid"
          style={{ gridTemplateColumns: `${fast ? 0 : 128}px repeat(${d.frames.length}, ${fast ? wide : 34}px) 34px` }}
          onDragLeave={e => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(-1);
          }}
        >
          <Clips d={d} />
          <Marker d={d} />
          {d.frames.map((f, n) => (
            <button
              key={f.id}
              className={`fr ${f.id === frame ? 'cur' : ''} ${set.has(f.id) ? 'on' : ''} ${over === n ? 'drop' : ''}`}
              style={{ gridColumn: n + 2 }}
              aria-label={`Frame ${frameName(d, n)}`}
              aria-current={f.id === frame}
              data-tip={f.name && !fast ? f.name : undefined}
              draggable
              onDragStart={e => {
                setDrag(set.has(f.id) ? [...set] : [f.id]);
                e.dataTransfer.setData('text/plain', frameName(d, n));
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragOver={e => {
                if (!drag.length) return;
                e.preventDefault();
                const b = e.currentTarget.getBoundingClientRect();
                setOver(e.clientX > b.left + b.width / 2 ? n + 1 : n);
              }}
              onDrop={e => {
                e.preventDefault();
                drop(over);
              }}
              onDragEnd={() => {
                setDrag([]);
                setOver(-1);
              }}
              onClick={e => pick(e, f.id)}
              onDoubleClick={() => void rename(f.id)}
              onContextMenu={e => menu(e, f.id)}
            >
              {fast && <Shot d={shown} frame={f.id} size={54} colours={variant} />}
              <span className="cut">{frameName(d, n)}</span>
              {f.hold > 1 && <small>×{f.hold}</small>}
            </button>
          ))}
          <i className={over === d.frames.length ? 'drop last' : 'last'} style={{ gridColumn: d.frames.length + 2 }} />
          {rows.map((l, r) => (
            <Row
              key={l.id}
              d={d}
              l={l}
              r={r}
              active={l.id === layer}
              cur={l.id === layer ? frame : ''}
              picked={l.id === layer ? many : NONE}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

const Row = memo(function Row({
  d,
  l,
  r,
  active,
  cur,
  picked,
}: {
  d: Doc;
  l: Layer;
  r: number;
  active: boolean;
  cur: string;
  picked: readonly string[];
}) {
  const row = r + 3;
  const set = active && picked.length ? new Set(picked) : null;
  return (
    <>
      <button className={`lname cut ${active ? 'on' : ''}`} style={{ gridRow: row }} onClick={() => choose({ layer: l.id })}>
        {l.name}
      </button>
      {d.frames.map((f, n) => {
        const c = l.cels[f.id];
        const full = !!c && !!d.cels.get(c)?.size;
        const held = linked(l, d.frames[n - 1]?.id, f.id);
        const go = linked(l, f.id, d.frames[n + 1]?.id);
        return (
          <button
            key={f.id}
            className={`cel ${active && f.id === cur ? 'cur' : set?.has(f.id) ? 'on' : ''} ${full ? 'full' : ''} ${held ? 'held' : ''} ${go ? 'go' : ''}`}
            style={{ gridRow: row, gridColumn: n + 2 }}
            aria-label={`${l.name}, frame ${frameName(d, n)}${held ? ', held' : full ? '' : ', empty'}`}
            onClick={e => pick(e, f.id, l.id)}
            onContextMenu={e => menu(e, f.id, l.id)}
          />
        );
      })}
    </>
  );
});
