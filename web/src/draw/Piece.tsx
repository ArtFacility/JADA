// A piece of a game's interface: its states, guides and wobble at the side, and beside the canvas how it looks in a game.
import { useEffect, useMemo, useRef, useState } from 'react';
import { changePiece, corrected, drawn, FOLDS, isMade, KINDS, looksLike, madeOf, asPiece, bendOf, sameAs, smallest, stale, stateFrame, STATES, stretched, wobbled, type Bend, type Fold, type Kind, type Sides } from '../../../engine/piece.ts';
import { cutsFor, rough, SHAPES, type Rough } from '../../../engine/rough.ts';
import { boxOf } from '../../../engine/theme.ts';
import { only } from '../../../engine/parts.ts';
import { compose, type Picture } from '../../../engine/render.ts';
import { Painter, solid } from '../../../engine/paint.ts';
import { layerOf, setTiles, type Doc } from '../../../engine/doc.ts';

import { keyFor, register } from '../keys.ts';
import { toast, ui } from '../store.ts';
import { Dialog, I, IB, Icon, Num, Slide } from '../ui.tsx';
import { change, choose, live, mayPaint, onLive, settle } from './session.ts';
import { cel, commit, ed, sharedPalette, shared } from './state.ts';
import { Shown } from './Files.tsx';

const close = () => ui.set({ dlg: '' });
const edit = (p: Parameters<typeof changePiece>[1], key = '') => change(d => changePiece(d, p), 'Piece of UI', key);
const say = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const dice = () => Math.floor(Math.random() * 9999);

// ---- What the preview shows ----
/** Pictures of the open drawing as colours, kept until it changes. A wobble that is not made yet is worked out from the drawing. */
class Pics {
  private doc: Doc | null = null;
  private look = '';
  private pals: unknown = null;
  private at = new Map<string, Uint32Array>();
  private bends = new Map<string, Bend>();
  private boxes = new Map<string, [number, number, number, number]>();
  private old = false;

  begin(d: Doc, key: string, pals: unknown) {
    if (this.doc === d && this.look === key && this.pals === pals) return;
    this.doc = d;
    this.look = key;
    this.pals = pals;
    this.at.clear();
    this.boxes.clear();
    this.bends.clear();
    this.old = stale(d);
  }

  get(d: Doc, frame: string, step: number, variant: string): Uint32Array {
    const k = `${frame}/${step}`;
    let p = this.at.get(k);
    if (p) return p;
    const flat = (f: string) => new Uint32Array(compose(only(d, 'paint', sharedPalette), f, sharedPalette, { variant }).px.buffer);
    if (!step) {
      p = flat(frame);
    } else {
      const f = madeOf(d, frame)[step - 1];
      if (f && (!this.old || corrected(d, f))) {
        p = flat(f.id);
      } else {
        let b = this.bends.get(k);
        if (!b) this.bends.set(k, b = bendOf(d, frame, step));
        p = b.apply(this.get(d, frame, 0, variant));
      }
    }
    this.at.set(k, p);
    return p;
  }

  box(d: Doc, frame: string, n: number, variant: string) {
    let b = this.boxes.get(frame);
    if (!b) {
      this.boxes.set(
        frame,
        b = boxOf(
          Array.from({ length: n }, (_, i) => ({
            w: d.w,
            h: d.h,
            px: new Uint8Array(this.get(d, frame, i, variant).buffer as ArrayBuffer),
          })),
        ),
      );
    }
    return b;
  }
}

const pics = new Pics();

/** For tests: how the preview looks right now. */
export const seen = { state: '', step: 0, w: 0, h: 0, at: 0, n: 0 };

const ZOOMS: [number, string][] = [
  [0.25, '¼'],
  [0.5, '½'],
  [1, '1×'],
  [2, '2×'],
  [3, '3×'],
  [4, '4×'],
];

export function PiecePreview() {
  const on = ed.use(v => !!v.doc.ui);
  const kind = ed.use(v => v.doc.ui?.kind);
  const id = ed.use(v => v.doc.w * 5000 + v.doc.h);
  const pixel = ed.use(v => v.doc.mode === 'pixel');
  const wide = ed.use(v => v.wide.piece);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(0);
  const z = zoom || (pixel ? 3 : 0.5);
  const [words, setWords] = useState('');
  const [off, setOff] = useState(false);
  const [size, setSize] = useState<[number, number] | null>(null);
  const mouse = useRef({ over: -1, down: false, focus: false, value: 0.6, tick: false, tab: 0 });
  const kick = useRef(() => {});

  useEffect(() => setSize(null), [id, kind]);

  const u = ed.use(v => v.doc.ui);
  const d = ed.v.doc;
  const whole = !!kind && !!STATES[kind][0]!.whole;
  const min = u ? smallest(u) : [1, 1];
  const W = Math.max(min[0]! + 1, size?.[0] ?? d.w);
  const H = kind === 'slider' ? d.h : Math.max(min[1]! + 1, size?.[1] ?? d.h);

  useEffect(() => {
    if (!on) return;
    let raf = 0;
    let wobT = 0;
    let was: unknown[] | null = null;
    const t0 = performance.now();

    const draw = () => {
      raf = 0;
      clearTimeout(wobT);
      const c = canvas.current;
      const v = ed.v;
      let d = v.doc;
      const u = d.ui;
      if (!c || !u) return;
      const p = live.painter;
      const key = `${v.variant}/${p ? live.n : ''}`;
      if (p && layerOf(d, live.layer)) d = liveDoc(d, p);
      else d = v.doc;
      pics.begin(d, key, shared.v.pals);
      const n = u.wobble?.n ?? 1;
      const fps = u.wobble?.fps ?? 8;
      const now = performance.now();
      const step = n > 1 ? Math.floor((now - t0) / 1000 * fps) % n : 0;
      const m = mouse.current;
      const cur = [
        step,
        m.over,
        m.down,
        m.focus,
        m.value,
        m.tick,
        m.tab,
        off,
        W,
        H,
        v.variant,
        u,
        d,
        shared.v.pals,
        p ? live.n : -1,
      ];
      if (!was || cur.length !== was.length || cur.some((x, i) => x !== was![i])) {
        was = cur;
        const t = performance.now();
        const out = scene(d, u.kind, step, n, v.variant, W, H, m, off);
        c.width = out.w;
        c.height = out.h;
        c.style.width = out.w * z + 'px';
        c.style.height = out.h * z + 'px';
        c.style.imageRendering = z < 1 ? 'auto' : '';
        c.getContext('2d')!.putImageData(
          new ImageData(new Uint8ClampedArray(out.px.buffer as ArrayBuffer), out.w, out.h),
          0,
          0,
        );
        Object.assign(seen, {
          state: out.state,
          step,
          w: out.w,
          h: out.h,
          at: performance.now() - t,
          n: seen.n + 1,
        });
      }
      if (n > 1) {
        const ms = 1000 / Math.max(1, fps);
        const wait = Math.max(16, ms - ((performance.now() - t0) % ms));
        wobT = window.setTimeout(schedule, wait);
      }
    };

    const schedule = () => {
      raf ||= requestAnimationFrame(draw);
    };

    kick.current = schedule;
    const unsubs = [ed.sub(schedule), shared.sub(schedule), onLive(schedule)];
    schedule();
    return () => {
      kick.current = () => {};
      for (const f of unsubs) f();
      cancelAnimationFrame(raf);
      clearTimeout(wobT);
    };
  }, [on, W, H, z, off]);

  if (!on || !u || !kind) return null;

  const m = mouse.current;
  const spot = (e: React.PointerEvent): [number, number] => {
    const q = canvas.current!.getBoundingClientRect();
    return [(e.clientX - q.left) / z, (e.clientY - q.top) / z];
  };
  const move = (e: React.PointerEvent) => {
    const [x] = spot(e);
    const over = kind === 'tab' ? Math.max(0, Math.min(2, Math.floor(x / W))) : 0;
    const nextVal = m.down && (kind === 'bar' || kind === 'slider') ? Math.max(0, Math.min(1, x / W)) : m.value;
    if (over !== m.over || nextVal !== m.value) {
      m.over = over;
      m.value = nextVal;
      kick.current();
    }
  };
  const pull = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const from = [e.clientX, e.clientY, W, H] as const;
    const go = (e: PointerEvent) =>
      setSize([
        Math.round(Math.max(min[0]! + 1, from[2] + (e.clientX - from[0]) / z)),
        Math.round(Math.max(min[1]! + 1, from[3] + (e.clientY - from[1]) / z)),
      ]);
    const end = () => {
      removeEventListener('pointermove', go);
      for (const n of ['pointerup', 'pointercancel', 'blur']) removeEventListener(n, end);
    };
    addEventListener('pointermove', go);
    for (const n of ['pointerup', 'pointercancel', 'blur']) addEventListener(n, end);
  };
  const [l, t, r, b] = u.room.map(n => n * z);
  const text =
    words ||
    (kind === 'window'
      ? 'Once upon a time there was a window that could have any size.'
      : kind === 'button'
        ? 'Start'
        : kind === 'tab'
          ? 'Items'
          : '');

  return (
    <section className="piece" aria-label="How it looks in a game" style={wide ? { width: wide } : undefined}>
      <header>
        <b className="grow cut">In a game</b>
        <span className="seg" role="group" aria-label="Size of the preview">
          {ZOOMS.map(([k, n]) => (
            <button
              key={k}
              className={`small mono ${z === k ? 'on' : ''}`}
              aria-pressed={z === k}
              style={{ padding: '0 5px' }}
              onClick={() => setZoom(k)}
            >
              {n}
            </button>
          ))}
        </span>
      </header>
      <div className="showing">
        <div
          className="thing"
          tabIndex={0}
          aria-label="The piece"
          onFocus={() => {
            m.focus = true;
            kick.current();
          }}
          onBlur={() => {
            m.focus = false;
            kick.current();
          }}
          onPointerMove={move}
          onPointerLeave={() => {
            m.over = -1;
            kick.current();
          }}
          onPointerDown={e => {
            if (off) return;
            m.down = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            move(e);
            kick.current();
          }}
          onPointerCancel={() => {
            m.down = false;
            kick.current();
          }}
          onPointerUp={e => {
            if (m.down) {
              const q = e.currentTarget.getBoundingClientRect();
              if (e.clientX >= q.left && e.clientX < q.right && e.clientY >= q.top && e.clientY < q.bottom) {
                m.tick = !m.tick;
                m.tab = Math.max(0, m.over);
              }
            }
            m.down = false;
            kick.current();
          }}
        >
          <canvas ref={canvas} />
          {!!text && !whole && (
            <div
              className={`words ${kind === 'window' ? '' : 'mid'}`}
              style={{
                left: l,
                top: t,
                width: Math.max(0, W * z - l! - r!),
                height: Math.max(0, H * z - t! - b!),
                fontSize: Math.max(8, Math.min(32, 15 * Math.max(1, z / 2))),
              }}
            >
              {text}
            </div>
          )}
          {!whole && (
            <div className="pull" role="slider" aria-label="Drag to any size" aria-valuenow={W} onPointerDown={pull} />
          )}
        </div>
      </div>
      <div className="row wrap">
        {['window', 'button', 'tab'].includes(kind) && (
          <input
            aria-label="Text to try"
            placeholder="Text to try"
            className="grow"
            style={{ minWidth: 90 }}
            value={words}
            onChange={e => setWords(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
              e.stopPropagation();
            }}
          />
        )}
        {!whole && (
          <span className="row" style={{ gap: 3 }}>
            <Num label="Width of the preview" v={W} min={1} max={2000} set={n => setSize([Math.round(n), H])} width={56} />
            ×
            <Num label="Height of the preview" v={H} min={1} max={2000} set={n => setSize([W, Math.round(n)])} width={56} />
          </span>
        )}
        {kind !== 'window' && kind !== 'icon' && kind !== 'bar' && (
          <label className="row sm">
            <input type="checkbox" checked={off} onChange={e => setOff(e.target.checked)} />
            Disabled
          </label>
        )}
      </div>
    </section>
  );
}

let lived: { d: Doc; n: number; out: Doc } | null = null;

/** The drawing with the stroke that is being drawn. */
function liveDoc(d: Doc, p: Painter): Doc {
  if (lived?.d === d && lived.n === live.n) return lived.out;
  const out = setTiles(d, live.layer, live.frame, new Map([...p.base, ...p.work]));
  lived = { d, n: live.n, out };
  return out;
}

function scene(
  d: Doc,
  kind: Kind,
  step: number,
  n: number,
  variant: string,
  W: number,
  H: number,
  m: { over: number; down: boolean; focus: boolean; value: number; tick: boolean; tab: number },
  off: boolean,
): { w: number; h: number; px: Uint32Array; state: string } {
  const u = d.ui!;
  const box = (name: string, w: number, h: number): Uint32Array | null => {
    const f = looksLike(d, name);
    return f ? stretched(pics.get(d, f.id, drawnSteps(d, f.id, n) ? step : 0, variant), d.w, d.h, u, w, h) : null;
  };
  const whole = (name: string) => {
    const f = looksLike(d, name);
    if (!f) return null;
    const p = pics.get(d, f.id, step, variant);
    const [x, y, w, h] = pics.box(d, f.id, n, variant);
    const px = new Uint32Array(w * h);
    for (let r = 0; r < h; r++) {
      px.set(p.subarray((y + r) * d.w + x, (y + r) * d.w + x + w), r * w);
    }
    return { w, h, px };
  };
  const all = (w: number, h: number) => ({ w, h, px: new Uint32Array(w * h) });
  const over = (to: { w: number; h: number; px: Uint32Array }, x: number, y: number, p: Uint32Array | null, w: number, h: number) => {
    if (p) {
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
          const v = p[r * w + c]!;
          if (v && x + c >= 0 && x + c < to.w && y + r >= 0 && y + r < to.h) {
            to.px[(y + r) * to.w + x + c] = v;
          }
        }
      }
    }
  };
  if (kind === 'button') {
    const state = off ? 'disabled' : m.down ? 'pressed' : m.over >= 0 ? 'hover' : 'normal';
    const o = all(W, H);
    over(o, 0, 0, box(state, W, H), W, H);
    if (m.focus && !off) over(o, 0, 0, box('focused', W, H), W, H);
    return { ...o, state: state + (m.focus && !off ? ' focused' : '') };
  }
  if (kind === 'bar') {
    const o = all(W, H);
    const w = Math.max(smallest(u)[0], Math.round(W * m.value));
    over(o, 0, 0, box('background', W, H), W, H);
    if (m.value > 0) over(o, 0, 0, box('filled', w, H), w, H);
    return { ...o, state: 'filled' };
  }
  if (kind === 'slider') {
    const name = m.over >= 0 && !off ? 'handle hover' : 'handle';
    const g = whole(name);
    const h = Math.max(H, g?.h ?? 0);
    const o = all(W, h);
    const y = (h - H) >> 1;
    const x = Math.round((W - (g?.w ?? 0)) * m.value);
    const w = Math.max(smallest(u)[0], x + ((g?.w ?? 0) >> 1));
    over(o, 0, y, box('track', W, H), W, H);
    over(o, 0, y, box('filled', w, H), w, H);
    if (g) over(o, x, (h - g.h) >> 1, g.px, g.w, g.h);
    return { ...o, state: name };
  }
  if (kind === 'tab') {
    const o = all(W * 3, H);
    const l = [0, 1, 2].map(i => (i === m.tab ? 'chosen' : off ? 'disabled' : i === m.over ? 'hover' : 'other'));
    l.forEach((s, i) => over(o, i * W, 0, box(s, W, H), W, H));
    return { ...o, state: l.join(' ') };
  }
  if (kind === 'tick') {
    const state = (m.tick ? 'on' : 'off') + (off ? ' disabled' : '');
    const g = whole(state);
    return { ...(g ?? all(d.w, d.h)), state };
  }
  if (kind === 'icon') return { ...(whole('normal') ?? all(d.w, d.h)), state: 'normal' };
  const o = all(W, H);
  over(o, 0, 0, box('normal', W, H), W, H);
  return { ...o, state: 'normal' };
}

const drawnSteps = (d: Doc, f: string, n: number) => n > 1 && drawn(d, f);

// ---- At the side ----
const Four = ({ v, set, name }: { v: Sides; set: (s: Sides) => void; name: string }) => (
  <div className="four">
    {['left', 'top', 'right', 'bottom'].map((s, i) => (
      <Num
        key={s}
        label={`${name}, ${s}`}
        tip={say(s)}
        v={v[i]!}
        min={0}
        max={4096}
        set={n => {
          const o = [...v] as [number, number, number, number];
          o[i] = Math.round(n);
          set(o);
        }}
      />
    ))}
  </div>
);

const Folds = ({ v, set, label }: { v: Fold; set: (f: Fold) => void; label: string }) => (
  <label className="row">
    {label}{' '}
    <select className="grow" aria-label={label} value={v} onChange={e => set(e.target.value as Fold)}>
      {FOLDS.map(([id, n]) => (
        <option key={id} value={id}>
          {n}
        </option>
      ))}
    </select>
  </label>
);

export function makeWobble(all = false) {
  const d = ed.v.doc;
  const w = d.ui?.wobble;
  if (!w) return;
  const hand = d.frames.filter(f => isMade(d, f) && corrected(d, f)).length;
  change(d => wobbled(d, all), 'Make the wobble');
  const n = ed.v.doc.frames.filter(f => isMade(ed.v.doc, f)).length;
  toast(
    !n
      ? 'Nothing is drawn yet that could wobble.'
      : hand && !all
        ? `Made again. ${hand === 1 ? 'The frame' : `The ${hand} frames`} you corrected by hand stayed.`
        : `${n} frames for the wobble.`,
  );
}

export function PiecePanel({ frame: F }: { frame: React.ComponentType<{ id: string; title: string; tools?: React.ReactNode; children: React.ReactNode }> }) {
  const v = ed.usePick(v => ({ doc: v.doc, frame: v.frame, tool: v.tool }));
  const d = v.doc;
  const u = d.ui;
  const old = useMemo(() => !!u?.wobble && stale(d), [d]);
  if (!u) return null;
  const states = STATES[u.kind];
  const whole = !!states[0]!.whole;
  const first = stateFrame(d, states[0]!.name);
  const here = d.frames.find(f => f.id === v.frame);
  const base = here && isMade(d, here) ? d.frames.find(f => f.id === here.of) : here;
  const w = u.wobble;
  const hand = d.frames.filter(f => isMade(d, f) && corrected(d, f)).length;
  const wob = (p: Partial<NonNullable<typeof w>>, key = '') => edit({ wobble: { ...w!, ...p } }, key);
  const now = states.find(s => stateFrame(d, s.name)?.id === base?.id);
  const empty = !!base && !drawn(d, base.id);

  return (
    <F
      id="piece"
      title="Piece of UI"
      tools={
        <span className="end row" style={{ gap: 0 }}>
          <IB
            i={I.guide}
            tip="Move the guides"
            k={keyFor('guide') ?? ''}
            on={v.tool === 'guide'}
            off={whole}
            run={() => choose({ tool: 'guide' })}
          />
        </span>
      }
    >
      <div className="piece-form">
        <label className="row">
          Kind{' '}
          <select
            className="grow"
            aria-label="Kind of piece"
            value={u.kind}
            onChange={e => {
              const k = e.target.value as Kind;
              change(d => asPiece(d, k), 'Kind of piece');
            }}
          >
            {KINDS.map(([id, n]) => (
              <option key={id} value={id}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <div className="pstates" role="group" aria-label="States">
          {states.map(s => {
            const f = stateFrame(d, s.name);
            const full = !!f && drawn(d, f.id);
            return (
              <button
                key={s.name}
                className={`small ${f && f.id === base?.id ? 'on' : ''} ${full ? '' : 'none'}`}
                aria-pressed={!!f && f.id === base?.id}
                data-tip={full ? '' : s.like ? `Empty: looks like "${s.like}"` : 'Empty'}
                onClick={() => {
                  if (f) {
                    choose({ frame: f.id });
                  } else {
                    change(d => asPiece(d, u.kind), 'Add the states');
                    const g = stateFrame(ed.v.doc, s.name);
                    if (g) choose({ frame: g.id });
                  }
                }}
              >
                {say(s.name)}
              </button>
            );
          })}
        </div>
        {empty && (
          <div className="row">
            {now && first && first.id !== base!.id && drawn(d, first.id) && (
              <button className="small" onClick={() => change(d => sameAs(d, first.id, base!.id), `Start from ${states[0]!.name}`)}>
                Start from "{states[0]!.name}"
              </button>
            )}
            <button className="small" onClick={() => ui.set({ dlg: 'rough' })}>
              Start with a shape…
            </button>
          </div>
        )}
        {!whole && (
          <>
            <span className="dim sm">Cut at (left, top, right, bottom)</span>
            <Four name="Cut" v={u.cut} set={cut => edit({ cut })} />
            <span className="dim sm">Text begins at</span>
            <Four name="Text" v={u.room} set={room => edit({ room })} />
            <Folds label="Across" v={u.x} set={x => edit({ x })} />
            <Folds label="Down" v={u.y} set={y => edit({ y })} />
            <label className="row">
              <input type="checkbox" checked={!u.hollow} onChange={e => edit({ hollow: !e.target.checked })} />
              With the middle
            </label>
          </>
        )}
        <div className="row">
          <span className="grow">Wobble</span>
          <span className="seg" role="group" aria-label="Pictures of the wobble">
            {[0, 2, 3, 4].map(n => (
              <button
                key={n}
                className={`small ${(w?.n ?? 0) === n ? 'on' : ''}`}
                aria-pressed={(w?.n ?? 0) === n}
                onClick={() =>
                  change(d => {
                    const x = changePiece(d, {
                      wobble: (n ? { strength: d.mode === 'pixel' ? 1 : 2, fps: 8, seed: 1, ...w, n } : undefined) as never,
                    });
                    return n ? x : wobbled(x);
                  }, 'Wobble')
                }
              >
                {n || 'Off'}
              </button>
            ))}
          </span>
        </div>
        {w && (
          <>
            <div className="sliders">
              <Slide n="Strength" v={w.strength} min={1} max={12} u=" px" set={strength => wob({ strength }, 'wobble')} done={() => {}} />
              <Slide n="Speed" v={w.fps} min={1} max={16} u=" /s" set={fps => wob({ fps }, 'speed')} done={() => {}} />
            </div>
            <div className="row">
              <IB i={I.dice} tip="Another chance: moves differently" run={() => wob({ seed: dice() })} />
              <button className={`small grow ${old ? 'main' : ''}`} onClick={() => makeWobble()}>
                {old ? 'Make the frames' : 'Frames are made'}
              </button>
              {hand > 0 && (
                <button className="small" data-tip={`${hand} corrected by hand. This makes them new, too`} onClick={() => makeWobble(true)}>
                  All new
                </button>
              )}
            </div>
            {old && <span className="dim sm">The preview shows it already. The game needs the frames.</span>}
          </>
        )}
      </div>
    </F>
  );
}

function Start() {
  const v = ed.usePick(v => ({ doc: v.doc, layer: v.layer, frame: v.frame, part: v.part, variant: v.variant, sel: v.sel, slot: v.slot, slot2: v.slot2 }));
  const d = v.doc;
  const px = d.mode === 'pixel';
  const least = Math.min(d.w, d.h);
  const [o, setO] = useState<Rough>({
    shape: 'rect',
    line: px ? 1 : Math.max(2, Math.round(least / 45)),
    rough: px ? 0 : 2,
    round: px ? 3 : Math.round(least / 12),
    seed: dice(),
    fill: true,
    twice: false,
  });
  const [guides, setG] = useState(true);
  const set = (p: Partial<Rough>) => setO({ ...o, ...p });
  const whole = !!d.ui && !!STATES[d.ui.kind][0]!.whole;
  const made = (d: Doc): Doc => {
    const cut = cutsFor(d.w, d.h, o);
    const n = d.ui && guides && !whole ? changePiece(d, { cut, room: cut }) : d;
    const p = new Painter(cel(), d.w, d.h, { map: solid(0), mask: v.sel });
    rough(p, n.ui && !whole ? n.ui : { cut: [0, 0, 0, 0], x: 'stretch', y: 'stretch' }, o, v.slot, v.slot2, px);
    return setTiles(n, v.layer, v.frame, p.done());
  };
  const p = useMemo<Picture>(
    () => compose(only(made(d), v.part, sharedPalette), v.frame, sharedPalette, { variant: v.variant }),
    [o, guides, d, v.slot, v.slot2],
  );
  const go = () => {
    close();
    settle();
    if (mayPaint()) commit({ doc: made(ed.v.doc) }, 'Start with a shape');
  };

  return (
    <Dialog title="Start with a shape" close={close}>
      <div className="col">
        <span className="seg" role="group" aria-label="Shape">
          {SHAPES.map(([id, n]) => (
            <button key={id} className={`small ${o.shape === id ? 'on' : ''}`} aria-pressed={o.shape === id} onClick={() => set({ shape: id })}>
              {n}
            </button>
          ))}
        </span>
        <div className="preview">
          <Shown p={p} />
        </div>
        <div className="sliders col">
          <Slide n="Line" v={o.line} min={1} max={px ? 6 : 40} u=" px" set={line => set({ line })} done={() => {}} />
          <Slide n="Rough" v={o.rough} min={0} max={px ? 3 : 14} u=" px" set={r => set({ rough: r })} done={() => {}} />
          <Slide n="Round" v={o.round} min={0} max={Math.round(least / 2)} u=" px" set={round => set({ round })} done={() => {}} />
        </div>
        <div className="row wrap">
          <button className="small" onClick={() => set({ seed: dice() })}>
            <Icon p={I.dice} /> Another one
          </button>
          {['rect', 'bubble'].includes(o.shape) && (
            <label className="row">
              <input type="checkbox" checked={o.fill} onChange={e => set({ fill: e.target.checked })} />
              Filled with the second colour
            </label>
          )}
          {o.shape !== 'scribble' && (
            <label className="row">
              <input type="checkbox" checked={o.twice} onChange={e => set({ twice: e.target.checked })} />
              Drawn over twice
            </label>
          )}
          {d.ui && !whole && (
            <label className="row">
              <input type="checkbox" checked={guides} onChange={e => setG(e.target.checked)} />
              Set the guides to fit
            </label>
          )}
        </div>
        <div className="row">
          <button className="main" onClick={go}>
            Draw it
          </button>
          <button onClick={close}>Cancel</button>
        </div>
      </div>
    </Dialog>
  );
}

export function PieceDialogs() {
  const d = ui.use(u => u.dlg);
  const on = ed.use(v => v.open);
  return on && d === 'rough' ? <Start /> : null;
}

register(
  {
    id: 'guide',
    group: 'Tools',
    name: 'Move the guides of a piece of UI',
    keys: ['Shift+U'],
    where: 'draw',
    run: () => {
      if (ed.v.doc.ui) choose({ tool: 'guide' });
    },
  },
  {
    id: 'rough',
    group: 'Edit',
    name: 'Start with a rough shape',
    keys: ['Shift+S'],
    where: 'draw',
    run: () => {
      if (layerOf(ed.v.doc, ed.v.layer)?.kind === 'paint') ui.set({ dlg: 'rough' });
    },
  },
);

/** For tests: compares a picture from a game with the preview. edge: pixels whose place lies exactly between two of the drawing, where a graphics card may round either way. */
export async function pieceCheck(d: Doc, frame: string, png: string): Promise<{ pixels: number; wrong: number; edge: number }> {
  const i = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const W = i.width;
  const H = i.height;
  const c = new OffscreenCanvas(W, H).getContext('2d')!;
  c.drawImage(i, 0, 0);
  const got = c.getImageData(0, 0, W, H).data;
  const u = d.ui!;
  const want = new Uint8Array(stretched(new Uint32Array(compose(d, frame, sharedPalette).px.buffer), d.w, d.h, u, W, H).buffer);
  const [l, t, r, b] = u.cut;
  const tie = (p: number, size: number, n: number, a: number, e: number) => {
    if (p < a || p >= size - e) return false;
    const v = (p + 0.5 - a) / (size - a - e) * (n - a - e);
    return Math.abs(v - Math.round(v)) < 1e-4;
  };
  let wrong = 0;
  let edge = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const k = (y * W + x) * 4;
      if (got[k + 3] === want[k + 3] && (!want[k + 3] || (got[k] === want[k] && got[k + 1] === want[k + 1] && got[k + 2] === want[k + 2]))) {
        continue;
      }
      if (tie(x, W, d.w, l, r) || tie(y, H, d.h, t, b)) edge++;
      else wrong++;
    }
  }
  return { pixels: W * H, wrong, edge };
}
