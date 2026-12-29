// The pieces every panel is built from. Menu, dialogs, tips and number fields come from Fragor.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Store } from './tiny.ts';

// ---- One menu for the whole app ----
export type MenuItem = { label: string; run: () => void; off?: boolean; bad?: boolean } | '-' | { text: ReactNode };

const menu = new Store<{ at: [number, number] | null; items: MenuItem[] }>({ at: null, items: [] });

export function openMenu(
  e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation?(): void },
  items: MenuItem[],
) {
  e.preventDefault();
  e.stopPropagation?.();
  menu.set({ at: [e.clientX, e.clientY], items });
}

export function MenuHost() {
  const m = menu.use(v => v);
  const r = useRef<HTMLDivElement>(null);
  const close = () => menu.set({ at: null });

  useLayoutEffect(() => {
    const d = r.current;
    if (!d || !m.at) return;
    const b = d.getBoundingClientRect();
    d.style.left = Math.max(4, Math.min(m.at[0], innerWidth - b.width - 6)) + 'px';
    d.style.top = Math.max(4, Math.min(m.at[1], innerHeight - b.height - 6)) + 'px';
    d.querySelector('button')?.focus({ preventScroll: true });
  }, [m]);

  useEffect(() => {
    if (!m.at) return;
    const f = (e: Event) => {
      if (!(e.target instanceof Node && r.current?.contains(e.target))) close();
    };
    addEventListener('pointerdown', f, true);
    addEventListener('blur', close);
    return () => {
      removeEventListener('pointerdown', f, true);
      removeEventListener('blur', close);
    };
  }, [m]);

  if (!m.at) return null;

  return (
    <div
      className="menu"
      role="menu"
      ref={r}
      onContextMenu={e => e.preventDefault()}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Escape') close();
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const l = [...r.current!.querySelectorAll('button')];
          const i = l.indexOf(document.activeElement as HTMLButtonElement);
          l[(i + (e.key === 'ArrowDown' ? 1 : -1) + l.length) % l.length]?.focus();
        }
      }}
    >
      {m.items.map((x, i) =>
        x === '-' ? (
          <hr key={i} />
        ) : 'text' in x ? (
          <p key={i}>{x.text}</p>
        ) : (
          <button
            key={i}
            role="menuitem"
            disabled={!!x.off}
            className={x.bad ? 'bad' : ''}
            onClick={() => {
              close();
              x.run();
            }}
          >
            {x.label}
          </button>
        ),
      )}
    </div>
  );
}

// ---- Asking for something: a name, a number, or a yes ----
interface Ask {
  title: string;
  text?: string;
  value?: string;
  ok: string;
  secret?: boolean;
  done: (v: string | null) => void;
}

const asking = new Store<{ a: Ask | null }>({ a: null });

export const ask = (title: string, value: string, ok = 'OK', secret = false) =>
  new Promise<string | null>(done => asking.set({ a: { title, value, ok, done, secret } }));

export const confirmed = (title: string, text: string, ok: string) =>
  new Promise<boolean>(done => asking.set({ a: { title, text, ok, done: v => done(v !== null) } }));

let asked = 0;

export function AskHost() {
  const a = asking.use(v => v.a);
  const n = useMemo(() => ++asked, [a]);
  return a && <Ask key={n} a={a} />;
}

function Ask({ a }: { a: NonNullable<typeof asking.v.a> }) {
  const [v, setV] = useState(a.value ?? '');
  const end = (r: string | null) => {
    asking.set({ a: null });
    a.done(r);
  };
  return (
    <Dialog title={a.title} close={() => end(null)}>
      <form
        className="col"
        onSubmit={e => {
          e.preventDefault();
          end(v.trim() || (a.value === undefined ? 'yes' : null));
        }}
      >
        {a.text && <p>{a.text}</p>}
        {a.value !== undefined && (
          <input
            aria-label={a.title}
            type={a.secret ? 'password' : 'text'}
            autoFocus
            value={v}
            onFocus={e => e.target.select()}
            onChange={e => setV(e.target.value)}
          />
        )}
        <div className="row">
          <button type="submit" className="main" autoFocus={a.value === undefined}>
            {a.ok}
          </button>
          <button type="button" onClick={() => end(null)}>Cancel</button>
        </div>
      </form>
    </Dialog>
  );
}

export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  const [was] = useState(() => document.activeElement as HTMLElement | null);

  useEffect(() => {
    const d = el.current!;
    if (!d.contains(document.activeElement)) {
      d.querySelector<HTMLElement>('input,select,button')?.focus();
    }
    return () => {
      if (was?.isConnected && !d.contains(was)) was.focus({ preventScroll: true });
    };
  }, []);

  // A button that vanishes takes the focus with it, and a dialog that is still empty gets none: keys then reach the page behind. The topmost dialog takes them back.
  const shut = useRef(close);
  shut.current = close;

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if ((e.target as Element).closest?.('.veil, .menu, .pop') || [...document.querySelectorAll('.veil')].at(-1) !== el.current) {
        return;
      }
      e.stopImmediatePropagation();
      if (e.key === 'Escape') shut.current();
      else el.current!.querySelector<HTMLElement>('input,select,button:not(:disabled)')?.focus();
    };
    addEventListener('keydown', f, true);
    return () => removeEventListener('keydown', f, true);
  }, []);

  /** Tab stays inside. */
  const round = (e: React.KeyboardEvent) => {
    const l = [...el.current!.querySelectorAll<HTMLElement>('input,select,button,textarea,[tabindex="0"]')].filter(
      x => !(x as HTMLButtonElement).disabled && x.offsetParent,
    );
    const a = document.activeElement;
    const end = e.shiftKey ? l[0] : l.at(-1);
    if (a === end || !el.current!.contains(a)) {
      e.preventDefault();
      (e.shiftKey ? l.at(-1) : l[0])?.focus();
    }
  };

  return (
    <div
      ref={el}
      className="veil"
      onPointerDown={e => {
        if (e.target === e.currentTarget) close();
      }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Escape') close();
        else if (e.key === 'Tab') round(e);
      }}
    >
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title}>
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

export function Num({
  v,
  min,
  max,
  set,
  width = 58,
  label,
  tip,
}: {
  tip?: string;
  v: number;
  min: number;
  max: number;
  set: (v: number) => void;
  width?: number;
  label: string;
}) {
  const [t, setT] = useState<string | null>(null);
  const done = () => {
    if (t !== null && t !== '' && isFinite(+t)) {
      set(Math.min(max, Math.max(min, +t)));
    }
    setT(null);
  };
  return (
    <input
      type="number"
      className="mono"
      aria-label={label}
      data-tip={tip}
      style={{ width }}
      min={min}
      max={max}
      value={t ?? +v.toFixed(2)}
      onChange={e => {
        const n = e.target.value;
        const by = (e.nativeEvent as InputEvent).inputType;
        if (!by) {
          setT(null);
          if (isFinite(+n)) set(Math.min(max, Math.max(min, +n)));
        } else {
          setT(n);
        }
      }}
      onBlur={done}
      onKeyDown={e => {
        if (e.key === 'Escape' && e.currentTarget.closest('.veil')) return; /* closes the dialog */
        if (e.key === 'Enter') {
          done();
          e.currentTarget.blur();
        }
        e.stopPropagation();
      }}
    />
  );
}

/** An icon is a 14 by 14 drawing in lines; a path that starts with ! is filled. */
export const Icon = ({ p, s = 14 }: { p: string; s?: number }) => (
  <svg viewBox="0 0 14 14" width={s} height={s} aria-hidden="true">
    {p[0] === '!' ? (
      <path d={p.slice(1)} fill="currentColor" />
    ) : (
      <path d={p} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    )}
  </svg>
);

/** A button that is only an icon. tip explains it on hover and to screen readers; key is its shortcut. */
export function IB({
  i,
  tip,
  k,
  on,
  cls = '',
  s = 15,
  run,
  off,
  bad,
}: {
  i: string;
  tip: string;
  k?: string;
  on?: boolean;
  cls?: string;
  s?: number;
  run: (e: React.MouseEvent) => void;
  off?: boolean;
  bad?: boolean;
}) {
  return (
    <button
      className={`ib ${on ? 'on' : ''} ${bad ? 'bad' : ''} ${cls}`}
      aria-label={tip}
      {...(on === undefined ? {} : { 'aria-pressed': on })}
      data-tip={k ? `${tip}  ·  ${k}` : tip}
      disabled={!!off}
      onClick={run}
    >
      <Icon p={i} s={s} />
    </button>
  );
}

/** A slider with its name and value. done: when it is let go. */
export function Slide({
  n,
  v,
  min,
  max,
  st = 1,
  u = '',
  tip,
  short,
  set,
  done,
}: {
  n: string;
  v: number;
  min: number;
  max: number;
  st?: number;
  u?: string;
  tip?: string | undefined;
  short?: boolean;
  set: (v: number) => void;
  done?: () => void;
}) {
  return (
    <label data-tip={tip}>
      {short ? n : <span>{n}</span>}
      <input
        type="range"
        className={short ? 'short' : undefined}
        aria-label={short ? n : undefined}
        min={min}
        max={max}
        step={st}
        value={v}
        onChange={e => set(+e.target.value)}
        onPointerUp={done}
        onKeyUp={done}
      />
      <span className={short ? 'mono num' : 'mono'} style={short ? undefined : { width: 62, textAlign: 'right' }}>
        {+v.toFixed(3)}{u}
      </span>
    </label>
  );
}

/** An icon button, or one with a label, that opens a small panel under it. */
export function Pop({
  i,
  tip,
  on,
  label,
  children,
}: {
  i: string;
  tip: string;
  on?: boolean;
  label?: ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const [at, setAt] = useState<[number, number] | null>(null);
  const r = useRef<HTMLDivElement>(null);
  const b = useRef<HTMLSpanElement>(null);
  const close = () => {
    setAt(null);
    b.current?.querySelector('button')?.focus({ preventScroll: true });
  };
  const flip = (e: React.MouseEvent) => {
    const q = e.currentTarget.getBoundingClientRect();
    setAt(at ? null : [q.left, q.bottom + 5]);
  };

  useLayoutEffect(() => {
    const d = r.current;
    if (!d || !at) return;
    const q = d.getBoundingClientRect();
    d.style.left = Math.max(4, Math.min(at[0], innerWidth - q.width - 6)) + 'px';
    d.style.top = (at[1] + q.height > innerHeight - 4 ? Math.max(4, at[1] - q.height - 38) : at[1]) + 'px';
    d.querySelector<HTMLElement>('input,button:not(:disabled)')?.focus({ preventScroll: true });
  }, [at]);

  useEffect(() => {
    if (!at) return;
    const f = (e: Event) => {
      const n = e.target as Node;
      if (!r.current?.contains(n) && !b.current?.contains(n)) setAt(null);
    };
    addEventListener('pointerdown', f, true);
    return () => removeEventListener('pointerdown', f, true);
  }, [at]);

  return (
    <span ref={b} style={{ display: 'inline-flex' }}>
      {label ? (
        <button aria-label={tip} data-tip={tip} aria-expanded={!!at} onClick={flip}>
          {label}
        </button>
      ) : (
        <IB i={i} tip={tip} on={!!on} run={flip} />
      )}
      {at &&
        createPortal(
          <div
            ref={r}
            className="pop"
            role="dialog"
            aria-label={tip}
            onKeyDown={e => {
              e.stopPropagation();
              if (e.key === 'Escape') close();
            }}
          >
            {children(close)}
          </div>,
          document.body,
        )}
    </span>
  );
}

/** Shows data-tip texts next to the pointer after a moment, sooner than the browser's own. */
export function TipHost() {
  const r = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let t = 0;
    let warm = 0;
    const hide = () => {
      clearTimeout(t);
      if (r.current?.style.display === 'block') warm = Date.now();
      if (r.current) r.current.style.display = 'none';
    };
    const over = (e: Event) => {
      const el = (e.target as Element | null)?.closest?.('[data-tip]') as HTMLElement | null;
      hide();
      if (!el || (e.type === 'focusin' && !el.matches(':focus-visible'))) return;
      t = window.setTimeout(() => {
        const d = r.current;
        if (!d || !el.isConnected) return;
        d.textContent = el.dataset.tip!;
        d.style.display = 'block';
        const a = el.getBoundingClientRect();
        const b = d.getBoundingClientRect();
        d.style.left = Math.max(4, Math.min(innerWidth - b.width - 4, a.left + a.width / 2 - b.width / 2)) + 'px';
        d.style.top = (a.bottom + 6 + b.height > innerHeight ? a.top - b.height - 6 : a.bottom + 6) + 'px';
      }, Date.now() - warm < 400 ? 40 : 380);
    };
    addEventListener('pointerover', over);
    addEventListener('focusin', over);
    addEventListener('pointerdown', hide, true);
    addEventListener('keydown', hide, true);
    addEventListener('blur', hide);
    return () => {
      removeEventListener('pointerover', over);
      removeEventListener('focusin', over);
      removeEventListener('pointerdown', hide, true);
      removeEventListener('keydown', hide, true);
      removeEventListener('blur', hide);
    };
  }, []);

  return <div ref={r} className="tip" aria-hidden="true" style={{ display: 'none' }} />;
}

/** The icons: 14 by 14, in lines. */
export const I = {
  bucket: 'M2.500 6.500L7 2l4.500 4.500L7 11zM2.500 6.500h9M12.500 9v2.500M5 1l2 2',
  repeat: 'M4.700 1v12M9.300 1v12M1 4.700h12M1 9.300h12',
  lamp: 'M4.500 9.500a4 4 0 115 0V11h-5zM5.500 13h3',
  library: 'M2 2h4v4H2zM8 2h4v4H8zM2 8h4v4H2zM8 8h4v4H8z',
  draw: 'M2 12l1-3.500L10 1.500l2.500 2.500-7 7zM8.500 3l2.500 2.500',
  palettes: 'M2 2h10v10H2zM2 7h10M7 2v10',
  help: 'M4.500 5a2.500 2.500 0 114 2c-1 .7-1.500 1-1.500 2M7 12v.010',
  x: 'M3 3l8 8M11 3l-8 8',
  plus: 'M7 2v10M2 7h10',
  more: '!M2 6h2v2H2zM6 6h2v2H6zM10 6h2v2h-2z',
  down: 'M3 5l4 4 4-4',
  right: 'M5 3l4 4-4 4',
  left: 'M9 3L5 7l4 4',
  up: 'M3 9l4-4 4 4',
  minus: 'M2 7h10',
  eraser: 'M5 11.500L2 8.500 8.500 2 12 5.500 6 11.500zM5 5.500L8.500 9M5 11.500h7',
  round: 'M7 2.500a4.500 4.500 0 100 9 4.500 4.500 0 000-9z',
  square: 'M3 3h8v8H3z',
  mirror: 'M7 1.500v11M5 4L2 10h3zM9 4l3 6H9z',
  turnl: 'M3 7a4.500 4.500 0 109-1M3 7L1.500 4.500M3 7l2.500-1.500',
  turnr: 'M11 7a4.500 4.500 0 11-9-1M11 7l1.500-2.500M11 7L8.500 5.500',
  fit: 'M2 5V2h3M9 2h3v3M12 9v3H9M5 12H2V9',
  curve: 'M2 11C3 4 6 3 7 7s4 3 5-4',
  shapes: 'M2 2h6v6H2zM9 6.200a3.300 3.300 0 11-3.800 4',
  shade: '!M7 1.500a5.500 5.500 0 010 11zM7 1.500a5.500 5.500 0 000 11v-1.200a4.300 4.300 0 010-8.600z',
  select: 'M2 4.500V2h2.500M6 2h2M9.500 2H12v2.500M12 6v2M12 9.500V12H9.500M8 12H6M4.500 12H2V9.500M2 8V6',
  move: 'M7 1.500v11M1.500 7h11M5.500 3L7 1.500 8.500 3M5.500 11L7 12.500 8.500 11M3 5.500L1.500 7 3 8.500M11 5.500L12.500 7 11 8.500',
  pick: 'M8.500 3l2.500 2.500M9.500 2a1.500 1.500 0 012.500 2.500l-1.500 1.500-2.500-2.500zM8.500 5L3 10.500V12h1.500L10 6.500',
  hand: 'M4 8V4a.9.9 0 011.800 0V2.800a.9.9 0 011.800 0V3.500a.9.9 0 011.800 0v1a.9.9 0 011.600.500V9c0 2-1.300 3.500-3.500 3.500S5 11.500 4 10L2.300 7.800a.9.9 0 011.400-1L4 7.200',
  mirrorv: 'M1.500 7h11M4 5l6-3v3zM4 9l6 3V9z',
  only: 'M2 2h5v5H2zM7 7h5v5H7zM9 2l3 3M12 2L9 5',
  taper: '!M1 7c4-3 8-3 12 0-4 3-8 3-12 0z',
  pen: 'M2 12c2-4 6-9 9.500-10C12 5 8 9.500 4 11M2 12l3-3',
  moon: '!M8 1.500A5.500 5.500 0 1012.500 9 4.500 4.500 0 018 1.500z',
  sun: 'M7 4.500a2.500 2.500 0 100 5 2.500 2.500 0 000-5zM7 1v1M7 12v1M1 7h1M12 7h1M2.800 2.800l.7.7M10.500 10.500l.7.7M11.200 2.800l-.7.7M3.500 10.500l-.7.7',
  line: 'M2.500 11.500l9-9',
  polygon: 'M7 1.800l5.200 3.900-2 6.300H3.800l-2-6.300z',
  outline: 'M3 3h8v8H3z',
  filled: '!M2.500 2.500h9v9h-9z',
  bothfill: '!M1.500 1.500h11v11h-11zM3 3v8h8V3zM4.500 4.500h5v5h-5z',
  lasso: 'M7 2.500c3 0 5 1.300 5 3.200S10 9 7 9 2 7.600 2 5.700 4 2.500 7 2.500zM4 8.500c-1 1 0 2 1 2s1 1.500 0 2',
  wand: 'M2 12l6-6M10 1.500v2M10 6.500v2M7 4.500h1.500M11.500 4.500H13M8 2.500l.7.7M12 2.500l-.7.7M12 6.500l-.7-.7',
  drop: 'M7 1.500c2.500 3 4 4.700 4 6.800a4 4 0 01-8 0c0-2.100 1.500-3.800 4-6.800z',
  cut: 'M4 9a1.700 1.700 0 100 3.400A1.700 1.700 0 004 9zM10 9a1.700 1.700 0 100 3.400A1.700 1.700 0 0010 9zM5 9.300L9.500 2M9 9.300L4.500 2',
  copy: 'M5 5h7v7H5zM9 5V2H2v7h3',
  paste: 'M4 3H2.500v9.500h9V3H10M4.500 1.500h5v3h-5z',
  merge: 'M7 2v7M4 6.500L7 9.500l3-3M2 12h10',
  eye: 'M1.500 7C3 4.500 4.800 3.300 7 3.300S11 4.500 12.500 7C11 9.500 9.200 10.700 7 10.700S3 9.500 1.500 7zM7 5.500a1.500 1.500 0 100 3 1.500 1.500 0 000-3z',
  eyeoff: 'M2 7.500c1.500 2 3.200 2.700 5 2.700s3.500-.7 5-2.700M4 10l-1 1.500M7 10.300V12M10 10l1 1.500',
  lock: 'M3 6.500h8V12H3zM4.700 6.500V4.300a2.300 2.300 0 014.600 0v2.200',
  unlock: 'M3 6.500h8V12H3zM4.700 6.500V4.300a2.300 2.300 0 014.500-.6',
  picture: 'M2 2.500h10v9H2zM2 9.500L5 6.500l2.500 2.500L9 7.500l3 3M9 5h.010',
  anchor: 'M7 4v8.500M7 4a1.300 1.300 0 100-2.600A1.300 1.300 0 007 4zM4.500 6h5M2 8.500c0 2.500 2 4 5 4s5-1.500 5-4',
  keep: 'M2 2h10v10H2zM2 7h5v5M7 2v5h5',
  ready: 'M2 7.500l3.500 3.500L12 3.500',
  clock: 'M7 2a5 5 0 100 10A5 5 0 007 2zM7 4v3l2 1.500',
  send: 'M7 9V2M4 4.500L7 2l3 2.500M2 9v3h10V9',
  guide: 'M4.5 1v12M9.5 1v12M1 4.5h12M1 9.5h12',
  dice: 'M2 2h10v10H2zM4.6 4.6h.01M9.4 4.6h.01M7 7h.01M4.6 9.4h.01M9.4 9.4h.01',
  tile: 'M2 2h4v4H2zM8 2h4v4H8zM2 8h4v4H2zM8 8h4v4H8z',
  dither: '!M2 2h2v2H2zM6 2h2v2H6zM10 2h2v2h-2zM4 4h2v2H4zM8 4h2v2H8zM2 6h2v2H2zM6 6h2v2H6zM10 6h2v2h-2zM4 8h2v2H4zM8 8h2v2H8zM2 10h2v2H2zM6 10h2v2H6zM10 10h2v2h-2z',
  film: 'M1.500 3h11v8h-11zM4.500 3v8M9.500 3v8M1.500 5.700h3M1.500 8.300h3M9.500 5.700h3M9.500 8.300h3',
  play: '!M3.500 2v10l8-5z',
  stop: '!M3 3h8v8H3z',
  small: 'M1.500 2.500h11v9h-11zM7 7h4v3H7z',
  onion: 'M5.500 2.500a4.500 4.500 0 100 9 4.500 4.500 0 000-9zM8.500 2.500a4.500 4.500 0 010 9',
  link: 'M6 8L8 6M5.500 5L7 3.500a2.500 2.500 0 013.500 3.500L9 8.500M8.500 9L7 10.500a2.500 2.500 0 01-3.500-3.500L5 5.500',
  unlink: 'M5.500 5L7 3.500a2.500 2.500 0 013.500 3.500L9 8.500M8.500 9L7 10.500a2.500 2.500 0 01-3.500-3.500L5 5.500M2 2l10 10',
  note: 'M3 1.5h8v11H3zM5 4.5h4M5 7h4M5 9.500h2',
  edit: 'M2.500 11.500V9L9 2.500 11.500 5 5 11.500zM7.500 4L10 6.500M8 12h4',
  undo: 'M4.500 2L2 4.500 4.500 7M2 4.500h6.500a3.500 3.500 0 010 7H5',
  redo: 'M9.500 2L12 4.500 9.500 7M12 4.500H5.500a3.500 3.500 0 000 7H9',
  bin: 'M2 4h10M5 4V2h4v2M3.500 4l.5 8h6l.5-8',
  search: 'M6 2a4 4 0 100 8 4 4 0 000-8zM9 9l3 3',
  folder: 'M1.500 3h4l1 1.500h6V11.500h-11z',
  person: 'M7 2.5a2.3 2.3 0 100 4.6 2.3 2.3 0 000-4.6zM2.5 12c0-2.3 2-3.7 4.5-3.7s4.5 1.4 4.5 3.7',
};
