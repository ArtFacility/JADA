// Choosing a colour: a ring for the hue with a square inside, or three sliders; a hex field and the last colours used.
import { useEffect, useRef, useState } from 'react';
import { rgb, hex, type Hex } from '../../../engine/palette.ts';
import { kept } from '../api.ts';
import { Store } from '../tiny.ts';

type HSV = [number, number, number];

export function toHsv(c: Hex): HSV {
  const [r, g, b] = rgb(c).map(v => v / 255) as [number, number, number];
  const x = Math.max(r, g, b);
  const n = Math.min(r, g, b);
  const d = x - n;
  return [
    d === 0 ? 0 : (x === r ? ((g - b) / d + 6) % 6 : x === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60,
    x ? d / x : 0,
    x,
  ];
}

export function fromHsv([h, s, v]: HSV): Hex {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255;
  };
  return hex(f(5), f(3), f(1));
}

const KEY = kept('jada-picker');
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return {};
  }
})();

const memo = new Store({
  sliders: !!saved.sliders,
  recent: (saved.recent ?? []) as Hex[],
});

memo.sub(() => localStorage.setItem(KEY, JSON.stringify(memo.v)));

const recall = (c: Hex) => {
  if (memo.v.recent[0] !== c) {
    memo.set(v => ({ recent: [c, ...v.recent.filter(x => x !== c)].slice(0, 16) }));
  }
};

/** Counts the times somebody took hold of the chooser. Each is a step of undo of its own. */
export const grip = { n: 0 };

const S = 172;
const R = S / 2;
const IN = R - 15;
const Q = Math.floor(IN * Math.SQRT1_2) - 3;

/** set runs with every movement. */
export function Picker({ c, set, off }: { c: Hex; set: (c: Hex) => void; off?: boolean }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const [hsv, setHsv] = useState<HSV>(() => toHsv(c));
  const [text, setText] = useState<string | null>(null);
  const { sliders, recent } = memo.use(m => m);
  const held = useRef<'' | 'ring' | 'box'>('');
  const first = useRef(c);

  if (fromHsv(hsv) !== c && !held.current) {
    setHsv(h => {
      const n = toHsv(c);
      return [n[1] === 0 || n[2] === 0 ? h[0] : n[0], n[2] === 0 ? h[1] : n[1], n[2]];
    });
  }

  useEffect(() => () => {
    recall(last.current);
  }, []);
  const last = useRef(c);
  last.current = c;

  const put = (n: HSV) => {
    setHsv(n);
    if (!off) set(fromHsv(n));
  };

  useEffect(() => {
    if (sliders) return;
    const x = cv.current!.getContext('2d')!;
    const d = devicePixelRatio || 1;
    cv.current!.width = cv.current!.height = S * d;
    x.scale(d, d);
    const g = x.createConicGradient(0, R, R);
    for (let i = 0; i <= 12; i++) g.addColorStop(i / 12, `hsl(${i * 30} 100% 50%)`);
    x.fillStyle = g;
    x.beginPath();
    x.arc(R, R, R - 1, 0, 2 * Math.PI);
    x.moveTo(R + IN, R);
    x.arc(R, R, IN, 0, 2 * Math.PI);
    x.fill('evenodd');

    x.fillStyle = `hsl(${hsv[0]} 100% 50%)`;
    x.fillRect(R - Q, R - Q, 2 * Q, 2 * Q);
    const w = x.createLinearGradient(R - Q, 0, R + Q, 0);
    w.addColorStop(0, '#fff');
    w.addColorStop(1, '#fff0');
    x.fillStyle = w;
    x.fillRect(R - Q, R - Q, 2 * Q, 2 * Q);
    const b = x.createLinearGradient(0, R - Q, 0, R + Q);
    b.addColorStop(0, '#0000');
    b.addColorStop(1, '#000');
    x.fillStyle = b;
    x.fillRect(R - Q, R - Q, 2 * Q, 2 * Q);

    const dot = (px: number, py: number, r: number) => {
      for (const [col, lw] of [['#000', 3.5], ['#fff', 1.6]] as const) {
        x.strokeStyle = col;
        x.lineWidth = lw;
        x.beginPath();
        x.arc(px, py, r, 0, 7);
        x.stroke();
      }
    };
    const a = hsv[0] * Math.PI / 180;
    const m = (R + IN) / 2;
    dot(R + Math.cos(a) * m, R + Math.sin(a) * m, 6);
    dot(R - Q + hsv[1] * 2 * Q, R + Q - hsv[2] * 2 * Q, 5);
  }, [hsv, sliders]);

  const at = (e: React.PointerEvent) => {
    const b = cv.current!.getBoundingClientRect();
    const x = e.clientX - b.left - R;
    const y = e.clientY - b.top - R;
    if (!held.current) held.current = Math.hypot(x, y) > IN - 1 ? 'ring' : 'box';
    const lim = (v: number) => Math.max(0, Math.min(1, v));
    put(
      held.current === 'ring'
        ? [(Math.atan2(y, x) * 180 / Math.PI + 360) % 360, hsv[1], hsv[2]]
        : [hsv[0], lim((x + Q) / 2 / Q), lim((Q - y) / 2 / Q)],
    );
  };

  const type = (t: string) => {
    setText(t);
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(t.trim());
    if (m && !off) {
      const h = m[1]!.toLowerCase();
      const v = '#' + (h.length === 3 ? [...h].map(x => x + x).join('') : h);
      setHsv(toHsv(v));
      set(v);
    }
  };

  const bar = (n: string, i: 0 | 1 | 2, max: number, u: string, bg: string) => (
    <label className="hsv">
      <span>{n}</span>
      <input
        type="range"
        aria-label={n}
        min={0}
        max={max}
        value={hsv[i] * (i ? 100 : 1)}
        disabled={!!off}
        style={{ background: bg }}
        onChange={e => {
          const v = [...hsv] as HSV;
          v[i] = +e.target.value / (i ? 100 : 1);
          put(v);
        }}
      />
      <span className="mono">{Math.round(hsv[i] * (i ? 100 : 1))}{u}</span>
    </label>
  );

  return (
    <div
      className="picker"
      onPointerDownCapture={() => {
        grip.n++;
      }}
      onFocusCapture={() => {
        grip.n++;
      }}
    >
      {sliders ? (
        <div className="col">
          {bar(
            'Hue',
            0,
            359,
            '°',
            'linear-gradient(90deg,' + Array.from({ length: 7 }, (_, i) => `hsl(${i * 60} 100% 50%)`).join() + ')',
          )}
          {bar(
            'Saturation',
            1,
            100,
            '%',
            `linear-gradient(90deg,${fromHsv([hsv[0], 0, hsv[2]])},${fromHsv([hsv[0], 1, hsv[2]])})`,
          )}
          {bar(
            'Brightness',
            2,
            100,
            '%',
            `linear-gradient(90deg,#000,${fromHsv([hsv[0], hsv[1], 1])})`,
          )}
        </div>
      ) : (
        <canvas
          ref={cv}
          style={{ width: S, height: S }}
          aria-label="Colour ring"
          onPointerDown={e => {
            if (off || e.button) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            first.current = c;
            held.current = '';
            at(e);
          }}
          onPointerMove={e => {
            if (held.current) at(e);
          }}
          onPointerUp={() => {
            held.current = '';
            recall(last.current);
          }}
          onPointerCancel={() => {
            held.current = '';
          }}
        />
      )}
      <div className="row">
        <i className="now" style={{ background: c }} />
        <input
          className="mono grow"
          aria-label="Colour as hex"
          value={text ?? c}
          disabled={!!off}
          onChange={e => type(e.target.value)}
          onFocus={e => e.target.select()}
          onBlur={() => {
            setText(null);
            recall(last.current);
          }}
          onKeyDown={e => {
            e.stopPropagation();
            if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
          }}
        />
        <button className="small" aria-pressed={sliders} onClick={() => memo.set({ sliders: !sliders })}>
          {sliders ? 'Ring' : 'Sliders'}
        </button>
      </div>
      {!!recent.length && (
        <div className="recent" aria-label="Colours used last">
          {recent.map(x => (
            <button
              key={x}
              aria-label={`Take ${x}`}
              data-tip={x}
              style={{ background: x }}
              disabled={!!off}
              onClick={() => {
                setHsv(toHsv(x));
                set(x);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
