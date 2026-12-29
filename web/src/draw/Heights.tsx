// The heights of a drawing: how they begin, and what they look like under a lamp while one draws. And the question about a fill in several frames.
import { useEffect, useRef, useState } from 'react';
import { changeLayer, layerOf, newDoc, setTiles, type Doc, type Layer } from '../../../engine/doc.ts';
import { lit, MIDDLE } from '../../../engine/height.ts';
import { solid } from '../../../engine/paint.ts';
import { has, layersOf, only, painted, sharing, startHeights } from '../../../engine/parts.ts';
import { linkFrames } from '../../../engine/anim.ts';
import { compose, sized, type Picture } from '../../../engine/render.ts';
import { pour } from '../../../engine/fill.ts';
import { box } from '../../../engine/select.ts';
import { HEIGHTS } from '../../../engine/starters.ts';
import { EMPTY, key, type Tiles } from '../../../engine/tiles.ts';
import { STARTER, type Palette } from '../../../engine/palette.ts';
import { ensure, palettesOf } from '../pal/pals.ts';
import { lib, oops, ui } from '../store.ts';
import { fileSafe } from '../api.ts';
import { file } from './file.ts';
import { Dialog, I, IB } from '../ui.tsx';
import { filling, poured, sure, type Seen } from './bucket.ts';
import { pictures } from './clip.ts';
import { Shown } from './Files.tsx';
import { change, live, liveTile, onLive, settle } from './session.ts';
import { area, commit, ed, shared, sharedPalette, table } from './state.ts';

/** A height map with no painting, for an entry that asks for one. Flat ground in the middle, so there is room to go up and down. where: only there. */
export function newHeights(w: number, h: number, where?: Tiles): Doc {
  const d = newDoc(w, h, HEIGHTS());
  const l = d.layers[0]!;
  return changeLayer(
    setTiles(d, l.id, d.frames[0]!.id, pour(EMPTY, where ?? box({ x: 0, y: 0, w, h }, w, h), w, h, { map: solid(MIDDLE) })),
    l.id,
    { name: 'Height' },
  );
}

/** What the lamp shines on: the heights, and what lies on them. That is the painting, or as long as there is none, a reference picture. Hidden
 *  layers count only where all of their kind are hidden. */
function split(d: Doc): { ground: Layer[]; skin: Layer[] } {
  const seen = (l: readonly Layer[]) => (l.some(x => !x.hidden) ? l.filter(x => !x.hidden) : [...l]);
  const high = layersOf(d, 'high', sharedPalette);
  const paint = layersOf(d, 'paint', sharedPalette);
  const full = paint.filter(l => l.kind === 'paint' && Object.values(l.cels).some(c => d.cels.get(c)?.size));
  return {
    ground: seen(high.filter(l => l.kind === 'paint')),
    skin: seen(full.length ? full : [...paint, ...high].filter(l => l.ref && pictures.v.map.has(l.ref.file))),
  };
}

/** Where to look: from x0, y0 on, W times H looks that are step pixels apart. */
interface Spot {
  W: number;
  H: number;
  x0: number;
  y0: number;
  step: number;
}

/** Goes through the topmost painted slot at every look, a stroke that is not done included. */
function looks(list: Layer[], { W, H, x0, y0, step }: Spot, put: (i: number, table: Uint8Array, slot: number) => void) {
  const { doc: d, frame } = ed.v;
  const l = [...list].reverse().map(l => ({
    id: l.id,
    t: d.cels.get(l.cels[frame] ?? '') ?? EMPTY,
    c: table(d, l.pal),
  }));
  const seen = l.map(() => new Map<number, Uint8Array | null>());
  const at = (i: number, k: number) => {
    let t = seen[i]!.get(k);
    if (t === undefined) {
      const x = liveTile(l[i]!.id, frame, k);
      t = (x === null ? l[i]!.t.get(k) : x) ?? null;
      seen[i]!.set(k, t);
    }
    return t;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let X = Math.floor(x0 + (x + 0.5) * step);
      let Y = Math.floor(y0 + (y + 0.5) * step);
      if (d.wrap) {
        X = ((X % d.w) + d.w) % d.w;
        Y = ((Y % d.h) + d.h) % d.h;
      } else if (X < 0 || Y < 0 || X >= d.w || Y >= d.h) {
        continue;
      }
      for (let i = 0; i < l.length; i++) {
        const s = at(i, key(X >> 8, Y >> 8))?.[(Y & 255) << 8 | X & 255];
        if (s) {
          put(y * W + x, l[i]!.c, s);
          break;
        }
      }
    }
  }
}

const heights = (l: Layer[], s: Spot) => {
  const o = new Float32Array(s.W * s.H);
  looks(l, s, (i, c, n) => {
    o[i] = c[n * 4]!;
  });
  return o;
};

/** The picture on the heights. Reference pictures count in full, however faint they are on the canvas. */
function skinOf(list: Layer[], s: Spot): Uint8ClampedArray {
  const { W, H, x0, y0, step } = s;
  const d = ed.v.doc;
  const c = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!;
  const part = new OffscreenCanvas(W, H);
  const p = part.getContext('2d')!;
  c.imageSmoothingQuality = 'high';
  for (const l of list) {
    if (!l.ref) {
      const o = new ImageData(W, H);
      const to = new Uint32Array(o.data.buffer);
      let was: Uint8Array | null = null;
      let t = new Uint32Array(0);
      looks([l], s, (i, c, n) => {
        if (c !== was) {
          was = c;
          t = new Uint32Array(c.buffer as ArrayBuffer);
        }
        to[i] = t[n]!;
      });
      p.putImageData(o, 0, 0);
      c.drawImage(part, 0, 0);
      continue;
    }
    const b = pictures.v.map.get(l.ref.file)?.bitmap;
    if (!b) continue;
    const r = l.ref;
    const all = (from: number, len: number, size: number) => (
      d.wrap
        ? [Math.floor(from / size), Math.floor((from + len) / size)] as const
        : [0, 0] as const
    );
    const [ax, bx] = all(x0, W * step, d.w);
    const [ay, by] = all(y0, H * step, d.h);
    for (let v = ay; v <= by; v++) {
      for (let u = ax; u <= bx; u++) {
        const x = u * d.w - x0;
        const y = v * d.h - y0;
        c.save();
        c.beginPath();
        c.rect(x / step, y / step, d.w / step, d.h / step);
        c.clip();
        c.drawImage(b, (x + r.x) / step, (y + r.y) / step, r.w / step, r.h / step);
        c.restore();
      }
    }
  }
  return c.getImageData(0, 0, W, H).data;
}

let lamp: [number, number] = [-0.6, -0.7];
let depth = 2.5;
let close = false;

export function Lamp({ frame: Panel }: { frame: typeof import('./Draw.tsx').Panel }) {
  pictures.use(p => p.map);
  shared.use(s => s.pals);
  const on = ed.use(v => v.part === 'high' && !!split(v.doc).ground.length);
  const skinned = ed.use(v => !!split(v.doc).skin.length);
  const want = ed.use(v => v.skin);
  const w = ed.use(v => v.doc.w);
  const h = ed.use(v => v.doc.h);
  const cv = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState(252);
  const [, again] = useState(0);
  const dirty = useRef(true);
  const kick = useRef<() => void>(() => {});
  const dress = skinned && want;
  const through = ed.use(v => v.through);
  const dragged = ed.use(v => v.wide.high > 0); // as long as nobody made the side wider, the layers below it stay in sight
  const room = Math.max(120, side - 24);
  const most = Math.max(228, Math.min(room, Math.round(innerHeight * (dragged ? 0.55 : 0.4))));
  const k = Math.min(room / w, most / h);
  const wide = close ? room : Math.max(1, Math.round(w * k));
  const high = close ? Math.round(most * 0.88) : Math.max(1, Math.round(h * k));
  const W = close ? wide : Math.min(w, wide);
  const H = close ? high : Math.min(h, high); // small ones are drawn as they are and shown bigger

  useEffect(() => {
    const e = box.current?.closest<HTMLElement>('.right');
    if (!e) return;
    const o = new ResizeObserver(() => setSide(e.offsetWidth));
    o.observe(e);
    return () => o.disconnect();
  }, [on]);

  useEffect(() => {
    if (!on) return;
    let was = '';
    let doc: unknown = null;
    let rest = 0;
    let worn: { of: unknown[]; px: Uint8ClampedArray } | null = null;
    let timer: ReturnType<typeof setTimeout> | 0 = 0;
    const draw = () => {
      timer = 0;
      const c = cv.current;
      const v = ed.v;
      const now = `${live.n}/${v.frame}/${v.variant}/${close && [v.view.x, v.view.y]}`;
      if (!c) return;
      const wait = rest - performance.now();
      if (wait > 0) {
        timer = setTimeout(draw, Math.ceil(wait));
        return;
      }
      if (!dirty.current && now === was && doc === v.doc) return;
      was = now;
      doc = v.doc;
      dirty.current = false;
      const t0 = performance.now();
      const step = close ? 1 : v.doc.w / W;
      const spot = {
        W,
        H,
        step,
        x0: close ? Math.round(v.view.x - W / 2) : 0,
        y0: close ? Math.round(v.view.y - H / 2) : 0,
      };
      const { ground, skin } = split(v.doc);
      if (dress) {
        const of = [
          v.doc,
          v.frame,
          v.variant,
          spot.x0,
          spot.y0,
          pictures.v.map,
          shared.v.pals,
          live.painter && skin.some(l => l.id === live.layer) ? live.n : '',
        ];
        if (!worn || worn.of.some((x, i) => x !== of[i])) {
          worn = { of, px: skinOf(skin, spot) };
        }
      }
      c.getContext('2d')!.putImageData(
        new ImageData(lit(heights(ground, spot), W, H, step, depth, lamp, dress ? worn!.px : null), W, H),
        0,
        0,
      );
      rest = performance.now() + 3 * (performance.now() - t0); // a big one leaves the brush its time
    };
    const schedule = () => {
      if (!timer) timer = setTimeout(draw, 0);
    };
    kick.current = schedule;
    dirty.current = true;
    schedule();
    const unEd = ed.sub(schedule);
    const unShared = shared.sub(schedule);
    const unPics = pictures.sub(schedule);
    const unLive = onLive(schedule);
    return () => {
      clearTimeout(timer);
      kick.current = () => {};
      unEd();
      unShared();
      unPics();
      unLive();
    };
  }, [on, W, H, close, dress, pictures.v.map, shared.v.pals]);

  if (!on) return null;

  const go = (e: React.PointerEvent) => {
    const b = cv.current!.getBoundingClientRect();
    const n = (v: number) => Math.max(-1, Math.min(1, v));
    lamp = [n((e.clientX - b.left) / b.width * 2 - 1), n((e.clientY - b.top) / b.height * 2 - 1)];
    dirty.current = true;
    kick.current();
    again(x => x + 1);
  };

  return (
    <Panel
      id="lamp"
      title="Under a lamp"
      tools={
        <span className="end row" style={{ gap: 0 }}>
          <IB
            i={I.picture}
            tip={!skinned ? 'Nothing is painted yet that could lie on the heights' : want ? 'Only the heights' : 'With the painting on it'}
            on={dress}
            off={!skinned}
            run={() => ed.set({ skin: !want })}
          />
          <IB
            i={I.search}
            tip={close ? 'Show all of it' : 'Show real pixels, where you are drawing'}
            on={close}
            run={() => {
              close = !close;
              dirty.current = true;
              kick.current();
              again(x => x + 1);
            }}
          />
        </span>
      }
    >
      <div className="lamp" ref={box}>
        <div style={{ position: 'relative', width: wide, height: high, margin: '0 auto' }}>
          <canvas
            ref={cv}
            width={W}
            height={H}
            aria-label="The heights under a lamp"
            data-tip="Drag the lamp"
            onPointerDown={e => {
              e.currentTarget.setPointerCapture(e.pointerId);
              go(e);
            }}
            onPointerMove={e => {
              if (e.buttons) go(e);
            }}
          />
          <i className="bulb" style={{ left: `${(lamp[0] + 1) * 50}%`, top: `${(lamp[1] + 1) * 50}%` }} />
        </div>
        <label className="row sm">
          Depth
          <input
            type="range"
            aria-label="Depth under the lamp"
            min={0.5}
            max={40}
            step={0.5}
            value={depth}
            onChange={e => {
              depth = +e.target.value;
              dirty.current = true;
              kick.current();
              again(x => x + 1);
            }}
          />
          <span className="mono num">{depth}</span>
        </label>
        <Painting v={through} />
      </div>
      <Shared />
    </Panel>
  );
}

const Painting = ({ v }: { v: number }) => {
  const any = ed.use(v => painted(v.doc, 'paint', sharedPalette));
  return any ? (
    <label className="row sm" data-tip="How strongly the painting shows over its heights on the canvas">
      Painting
      <input
        type="range"
        aria-label="The painting over the heights"
        min={0}
        max={90}
        step={5}
        value={v}
        onChange={e => ed.set({ through: +e.target.value })}
      />
      <span className="mono num">{v}%</span>
    </label>
  ) : null;
};

/** In an animation: whether this frame has heights of its own. */
function Shared() {
  const d = ed.use(v => v.doc);
  const frame = ed.use(v => v.frame);
  const id = ed.use(v => v.layer);
  const l = layerOf(d, id);
  if (d.frames.length < 2 || l?.kind !== 'paint') return null;
  const { n, home } = sharing(d, l, frame);
  const at = (f: string) => d.frames.findIndex(x => x.id === f);
  const i = at(frame);
  const first = d.frames.find((f, k) => k !== i && l.cels[f.id] && l.cels[f.id] !== l.cels[frame]);
  return (
    <div className="sm shared" role="status">
      {n === d.frames.length
        ? 'The same in all frames.'
        : n > 1
          ? `The same in ${n} of ${d.frames.length} frames.`
          : 'Only for this frame.'}{' '}
      {n > 1 && (
        home === frame
          ? 'What you change here changes in all of them.'
          : `Frame ${at(home) + 1} is where to change them all. What you change here is only for this one.`
      )}
      {n === 1 && first && (
        <button
          className="small"
          onClick={() =>
            change(
              d => linkFrames(d, id, i > 0 && l.cels[d.frames[i - 1]!.id] ? [d.frames[i - 1]!.id, frame] : [first.id, frame], frame),
              'The same heights again',
            )
          }
        >
          {`Same as frame ${(i > 0 && l.cels[d.frames[i - 1]!.id] ? i - 1 : at(first.id)) + 1} again`}
        </button>
      )}
    </div>
  );
}

/** The first look at a part that is not there yet. */
export function PartDialogs() {
  const dlg = ui.use(u => u.dlg);
  const on = ed.use(v => v.open);
  return !on ? null : dlg === 'heights' ? <Begin /> : dlg === 'painting' ? <BeginPainting /> : null;
}

const shut = () => ui.set({ dlg: '' });

function Begin() {
  const d = ed.use(v => v.doc);
  const any = painted(d, 'paint', sharedPalette);
  const stem = fileSafe(file.v.item?.name ?? 'drawing');
  const go = (under: boolean) => {
    shut();
    settle();
    const [doc, layer] = startHeights(ed.v.doc, under, sharedPalette);
    area.hold = true;
    commit({ doc }, 'Begin the heights', '', { layer, frame: doc.frames[0]!.id, picked: [] });
  };
  return (
    <Dialog title="Heights for this drawing" close={shut}>
      <div className="col">
        <p>
          They begin as flat ground in the middle, so there is room to go up and down.
          {d.frames.length > 1 && ' All frames share them until you change one.'}
        </p>
        <div className="row wrap">
          <button className={any ? 'main' : ''} disabled={!any} onClick={() => go(true)}>
            Where something is painted
          </button>
          <button className={any ? '' : 'main'} onClick={() => go(false)}>
            Everywhere
          </button>
          <button className="ghost" onClick={shut}>
            Cancel
          </button>
        </div>
        <p className="dim sm">
          When you mark it ready, the games get {stem}_height.png beside {stem}.png.
        </p>
      </div>
    </Dialog>
  );
}

/** A height map that was made alone gets a painting. */
function BeginPainting() {
  const items = lib.use(l => l.items);
  const project = file.v.item?.project ?? '';
  const options = palettesOf(project, items);
  const [pal, setPal] = useState(options.find(i => i.project === project && project)?.id ?? 'own');
  const stem = fileSafe(file.v.item?.name ?? 'drawing');
  const go = async () => {
    try {
      if (pal !== 'own') await ensure([pal]);
      shut();
      settle();
      const d = ed.v.doc;
      const own: Palette = STARTER();
      const a = newDoc(d.w, d.h, pal === 'own' ? own : pal);
      const l = a.layers[0]!;
      area.hold = true;
      commit({ doc: { ...d, layers: [l, ...d.layers], own: { ...d.own, ...a.own } } }, 'Begin a painting', '', { layer: l.id });
    } catch (e) {
      oops(e);
    }
  };
  return (
    <Dialog title="A painting for these heights" close={shut}>
      <div className="col">
        <label>
          Colours
          <select aria-label="Colours of the painting" value={pal} onChange={e => setPal(e.target.value)}>
            {options.map(i => (
              <option key={i.id} value={i.id}>
                {i.name}{i.project !== project ? ` (${i.project || 'no project'})` : ''}
              </option>
            ))}
            <option value="own">A palette only for this drawing</option>
          </select>
        </label>
        <p className="sm">
          Until now the games got the heights as {stem}.png. From now on that is the painting, and the heights are {stem}_height.png.
        </p>
        <div className="row">
          <button className="main" onClick={() => void go()}>
            Begin the painting
          </button>
          <button onClick={shut}>Cancel</button>
        </div>
      </div>
    </Dialog>
  );
}

/** Which part of the drawing is open. */
export function Parts({ go }: { go: (p: 'paint' | 'high') => void }) {
  const part = ed.use(v => v.part);
  const on = ed.use(v => !v.doc.ui || has(v.doc, 'high', sharedPalette));
  return on ? (
    <>
      <span className="seg" role="group" aria-label="Part of the drawing">
        {([['paint', 'Painting'], ['high', 'Heights']] as const).map(([id, n]) => (
          <button
            key={id}
            className={`small ${part === id ? 'on' : ''}`}
            aria-pressed={part === id}
            data-tip={id === 'high' ? 'How high every place is, for the light in the game' : undefined}
            onClick={() => go(id)}
          >
            {n}
          </button>
        ))}
      </span>
      <i className="sep" />
    </>
  ) : null;
}

function Small({ s, onClick, doc }: { s: Seen; onClick: () => void; doc: Doc }) {
  const [p, setP] = useState<Picture | null>(null);
  useEffect(() => {
    setP(
      sized(
        compose(only(doc, ed.v.part, sharedPalette), s.frame, sharedPalette, { variant: ed.v.variant }),
        1 / Math.max(1, Math.ceil(Math.max(doc.w, doc.h) / 220)),
        true,
      ),
    );
  }, [doc, s.frame]);
  return (
    <button
      type="button"
      className={s.on ? 'on' : ''}
      aria-pressed={s.on}
      aria-label={s.name}
      disabled={!s.area.size}
      onClick={onClick}
    >
      <Shown p={p} />
      <span className="sm">
        {s.name}{s.area.size ? '' : ': a line is here'}
      </span>
    </button>
  );
}

export function FillFrames() {
  const a = filling.use(f => f.ask);
  const [doc, setDoc] = useState<Doc | null>(null);
  useEffect(() => {
    if (!a) {
      setDoc(null);
      return;
    }
    let d = ed.v.doc;
    if (!layerOf(d, a.layer)) return;
    for (const s of a.list) {
      if (s.area.size) d = poured(d, a.layer, s.frame, s.area, a.ink);
    }
    setDoc(d);
  }, [a?.layer, a?.ink]);
  if (!a) return null;
  const n = a.list.filter(s => s.on).length;
  const shut = () => filling.set({ ask: null });
  return (
    <Dialog title="Fill in every frame" close={shut}>
      <p className="dim sm">This is how it will look. Click a picture to leave that frame as it is.</p>
      <div className="frames">
        {doc && a.list.map(s => (
          <Small
            key={s.frame}
            s={s}
            doc={doc}
            onClick={() =>
              filling.set({
                ask: { ...a, list: a.list.map(x => (x === s ? { ...x, on: !x.on } : x)) },
              })
            }
          />
        ))}
      </div>
      <div className="row">
        <button className="main" disabled={!n} onClick={sure}>
          {n === 1 ? 'Fill 1 frame' : `Fill ${n} frames`}
        </button>
        <button onClick={shut}>Cancel</button>
      </div>
    </Dialog>
  );
}
