import { useEffect, useMemo, useRef, useState } from 'react';
import type { Doc } from '../../../engine/doc.ts';
import { greyOf, normalMap } from '../../../engine/height.ts';
import { png } from '../../../engine/png.ts';
import { face, only, pieces, type Part } from '../../../engine/parts.ts';
import { compose, paletteFor, sized, type Picture } from '../../../engine/render.ts';
import { oneBook } from '../../../engine/ase.ts';
import { clipOf } from '../../../engine/anim.ts';
import { stale } from '../../../engine/piece.ts';
import { fileSafe } from '../api.ts';
import { itemOf, lib, oops, toast, ui } from '../store.ts';
import { Dialog, Num } from '../ui.tsx';
import { fetchDoc, file, holes } from './file.ts';
import { film, type Wish } from './films.ts';
import { ed, sharedPalette } from './state.ts';

const close = () => ui.set({ dlg: '' });

export const SCALES: [number, string][] = [
  [0.25, '1/4'],
  [0.5, '1/2'],
  [1, '1'],
  [2, '2'],
  [3, '3'],
  [4, '4'],
  [6, '6'],
  [8, '8'],
  [12, '12'],
  [16, '16'],
];

/** What still fits into the memory of a browser. */
const fits = (d: { w: number; h: number }, k: number) =>
  d.w * d.h * k * k <= 2 ** 26 && Math.max(d.w, d.h) * k <= 16384;

export function Scale({
  d,
  v,
  smooth,
  set,
}: {
  d: { w: number; h: number };
  v: number;
  smooth: boolean;
  set: (scale: number, smooth: boolean) => void;
}) {
  return (
    <div className="col">
      <div className="row wrap">
        <span className="dim sm">Times</span>
        <span className="seg">
          {SCALES.map(([k, n]) => (
            <button
              type="button"
              key={k}
              className={`small mono ${v === k ? 'on' : ''}`}
              aria-label={`Times ${k}`}
              aria-pressed={v === k}
              disabled={!fits(d, k)}
              onClick={() => set(k, smooth)}
            >
              {n}
            </button>
          ))}
        </span>
      </div>
      <span className="mono sm">
        {Math.max(1, Math.floor(d.w * v))} × {Math.max(1, Math.floor(d.h * v))}
      </span>
      {v < 1 && (
        <label
          className="row sm"
          data-tip="Half transparent pixels along the outline. The drawing itself stays hard"
        >
          <input
            type="checkbox"
            checked={smooth}
            onChange={e => set(v, e.target.checked)}
          />
          Smooth edges
        </label>
      )}
    </div>
  );
}

export function Shown({ p }: { p: Picture | null }) {
  const r = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = r.current;
    if (!c || !p) return;
    c.width = p.w;
    c.height = p.h;
    c.getContext('2d')!.putImageData(
      new ImageData(new Uint8ClampedArray(p.px.buffer), p.w, p.h),
      0,
      0,
    );
  }, [p]);
  const k = p ? Math.floor(Math.min(440 / p.w, 240 / p.h)) : 1;
  return (
    <canvas
      ref={r}
      className="shown"
      style={k > 1 ? { width: p!.w * k, imageRendering: 'pixelated' } : {}}
    />
  );
}

/** A drawing that need not be open. */
export function useDoc(id: string): Doc | null {
  const here = file.v.item?.id === id;
  const [d, setD] = useState<Doc | null>(here ? ed.v.doc : null);
  useEffect(() => {
    if (here) return;
    let on = true;
    fetchDoc(id).then(
      r => {
        if (on) {
          setD(r.doc);
          if (r.lost) toast(holes(r.lost), true);
        }
      },
      e => {
        close();
        oops(e);
      },
    );
    return () => {
      on = false;
    };
  }, [id]);
  return d;
}

/** The names of all variants that a drawing's palettes have. */
export const variantsOf = (d: Doc) => [
  ...new Map(
    d.layers
      .flatMap(l => paletteFor(d, l.pal, sharedPalette).variants)
      .map(v => [v.name.toLowerCase(), v.name]),
  ).values(),
];

export const save = (b: Blob, name: string) => {
  const a = document.createElement('a');
  const u = URL.createObjectURL(b);
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 60000);
};

function FormatTabs({
  d,
  many,
  kind,
  setKind,
}: {
  d: Doc;
  many: boolean;
  kind: Wish['kind'];
  setKind: (kind: Wish['kind']) => void;
}) {
  return (
    <span className="seg" role="group" aria-label="What to export">
      {(
        [
          ['one', many ? 'This frame' : 'Picture'],
          ...(many
            ? ([
                ['sheet', 'Sheet'],
                ['single', 'Single pictures'],
                ['gif', 'GIF'],
                ['apng', 'Animated PNG'],
              ] as const)
            : []),
          ...(Object.keys(d.sets ?? {}).length ? [['tiles', 'Tileset'] as const] : []),
          ...(d.ui ? [['theme', 'Godot theme'] as const] : []),
          ['swap', 'Colours to swap'],
          ['ase', 'Aseprite'],
        ] as [Wish['kind'], string][]
      ).map(([id, n]) => (
        <button
          type="button"
          key={id}
          className={`small ${kind === id ? 'on' : ''}`}
          aria-pressed={kind === id}
          onClick={() => setKind(id)}
        >
          {n}
        </button>
      ))}
    </span>
  );
}

function FormatDetails({
  d,
  w,
  ask,
  many,
  real,
  othersCount,
  project,
  every,
  setEvery,
}: {
  d: Doc;
  w: Omit<Wish, 'name'>;
  ask: (p: Partial<Wish>) => void;
  many: boolean;
  real: boolean;
  othersCount: number;
  project?: string;
  every: boolean;
  setEvery: (b: boolean) => void;
}) {
  return (
    <>
      {w.kind === 'theme' && (
        <>
          <p className="dim sm">
            One picture, a Theme with every state, and a script that makes it wobble. Controls use
            the first piece of each kind by themselves. The others go by their name: set it as
            "Theme Type Variation".
          </p>
          {!!othersCount && (
            <label className="row">
              <input
                type="checkbox"
                checked={every}
                onChange={e => setEvery(e.target.checked)}
              />
              All {othersCount + 1} pieces of {project ? `"${project}"` : 'no project'}
            </label>
          )}
          {stale(d) && (
            <p className="sm">The wobble is older than the drawing. Make it again first.</p>
          )}
        </>
      )}
      {w.kind === 'tiles' && (
        <p className="dim sm">
          A picture of the tiles, a TileSet for Godot, and a JSON that says which tile is where.
        </p>
      )}
      {w.kind === 'swap' && (
        <p className="dim sm">
          A picture of slot numbers, a picture of the palette with a row for each variant, and a
          shader for Godot that puts them together. The game can change colours by changing the row.
        </p>
      )}
      {w.kind === 'ase' && (
        <label className="row">
          <input
            type="checkbox"
            checked={!!w.full || !oneBook(d)}
            disabled={!oneBook(d)}
            onChange={e => ask({ full: e.target.checked })}
          />
          Full colour instead of slot numbers
        </label>
      )}
      {many && !real && w.kind !== 'one' && (
        <div className="row wrap">
          {!!d.clips.length && (
            <label className="row">
              Frames{' '}
              <select
                aria-label="Frames to export"
                value={w.clip}
                onChange={e => ask({ clip: e.target.value })}
              >
                <option value="">All {d.frames.length}</option>
                {d.clips.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {w.kind === 'sheet' && (
            <>
              <label
                className="row"
                data-tip="Cuts empty edges off and stores equal pictures once. The JSON says where each part belongs"
              >
                <input
                  type="checkbox"
                  checked={w.pack}
                  onChange={e => ask({ pack: e.target.checked })}
                />
                Packed
              </label>
              <label className="row">
                Pixels between{' '}
                <Num
                  label="Pixels between the pictures"
                  v={w.border}
                  min={0}
                  max={64}
                  set={n => ask({ border: Math.round(n) })}
                />
              </label>
            </>
          )}
        </div>
      )}
    </>
  );
}

function HeightExportOptions({
  normal,
  setNormal,
  depth,
  setDepth,
}: {
  normal: boolean;
  setNormal: (b: boolean) => void;
  depth: number;
  setDepth: (n: number) => void;
}) {
  return (
    <div className="row wrap">
      <span className="seg">
        <button
          type="button"
          className={`small ${normal ? '' : 'on'}`}
          aria-pressed={!normal}
          onClick={() => setNormal(false)}
        >
          Heights, 8-bit grey
        </button>
        <button
          type="button"
          className={`small ${normal ? 'on' : ''}`}
          aria-pressed={normal}
          onClick={() => setNormal(true)}
        >
          Normal map
        </button>
      </span>
      {normal && (
        <label className="row" data-tip="The same number as bump_scale in Godot">
          Depth{' '}
          <Num label="Depth of the normal map" v={depth} min={0.1} max={50} set={setDepth} />
        </label>
      )}
    </div>
  );
}

export function Export({ id }: { id: string }) {
  const whole = useDoc(id);
  const both = useMemo(() => whole && pieces(whole, sharedPalette), [whole]);
  const choice = !!both?.beside;
  const [chosen, setChosen] = useState<Part | ''>((file.v.item?.id === id && ed.v.part) || '');
  const of: Part = !both
    ? 'paint'
    : choice
      ? chosen || (both.paint ? 'paint' : 'high')
      : both.high
        ? 'high'
        : 'paint';
  const d = useMemo(() => whole && only(whole, of, sharedPalette), [whole, of]);
  const item = itemOf(id);
  const [o, setO] = useState<{ scale: number; smooth: boolean } | null>(null);
  const frame = (file.v.item?.id === id && ed.v.frame) || d?.frames[0]!.id || '';
  const v = o ?? d?.out ?? { scale: 1, smooth: false };
  const [p, setP] = useState<Picture | null>(null);
  const [busy, setBusy] = useState(false);
  const [variant, setVariant] = useState(ed.v.variant);
  const variants = d ? variantsOf(d) : [];
  const high = !!d && of === 'high';
  const [normal, setNormal] = useState(false);
  const [depth, setDepth] = useState(2.5);
  const [wish, setWish] = useState<Omit<Wish, 'name'> | null>(null);
  const [part, setPart] = useState(0);
  const many = (d?.frames.length ?? 1) > 1;
  const others = lib
    .use(l => l.items)
    .filter(
      i =>
        i.kind === 'drawing' &&
        !i.deleted &&
        i.docRev &&
        i.id !== id &&
        i.project === item?.project &&
        !!(i.data as { ui?: string } | undefined)?.ui,
    );
  const [every, setEvery] = useState(true);
  const w = wish ?? {
    kind: d?.ui ? 'theme' : 'one',
    clip: (d && clipOf(d, frame)?.id) || '',
    pack: false,
    border: 1,
  };
  const real = ['tiles', 'swap', 'ase', 'theme'].includes(w.kind);
  const ask = (p: Partial<Wish>) => setWish({ ...w, ...p });

  const made = (max = Infinity, of = frame): Picture => {
    const x = sized(compose(d!, of, sharedPalette, { variant }), Math.min(max, v.scale), v.smooth);
    return high && normal
      ? {
          ...x,
          px: normalMap(greyOf(x.px), x.w, x.h, depth) as Uint8Array<ArrayBuffer>,
        }
      : x;
  };

  useEffect(() => {
    if (d) setP(made(1));
  }, [d, variant, frame, v.scale, v.smooth, normal, depth]);

  const go = async () => {
    if (!d) return;
    setBusy(true);
    await new Promise(r => setTimeout(r, 30));
    try {
      const grey = high && !normal;
      const write = (x: Picture) =>
        grey ? png(greyOf(x.px), x.w, x.h, 'grey') : png(x.px, x.w, x.h, 'rgba');
      const name =
        fileSafe(item?.name ?? 'drawing') +
        (variant && !high ? '_' + fileSafe(variant) : '') +
        (high && normal ? '_normal' : high && choice ? '_height' : '');
      if (w.kind === 'one') {
        save(new Blob([await write(made())], { type: 'image/png' }), name + '.png');
      } else {
        let all: { name: string; doc: Doc }[] = [{ name: item?.name ?? 'Piece', doc: d }];
        if (w.kind === 'theme' && every && item) {
          for (const [i, x] of others.entries()) {
            setPart((i + 1) / (others.length + 1));
            const r = await fetchDoc(x.id);
            if (r.lost) {
              throw new Error(`${holes(r.lost, `"${x.name}"`)} Open it and mend it first.`);
            }
            all.push({ name: x.name, doc: face(r.doc, sharedPalette) });
          }
        }
        all = all.sort((a, b) => (a.name < b.name ? -1 : 1));
        const f = await film(
          d,
          {
            ...w,
            name:
              w.kind === 'theme' && every && item?.project
                ? fileSafe(item.project)
                : name,
            variant,
            pieces: all,
          },
          id => made(Infinity, id),
          write,
          setPart,
        );
        save(new Blob([f.data], { type: f.type }), f.name);
      }
      close();
    } catch (e) {
      oops(e);
    }
    setBusy(false);
  };

  return (
    <Dialog title={many ? 'Export' : 'Export a picture'} close={close}>
      <div className="col">
        {choice && (
          <span className="seg" role="group" aria-label="Which part">
            {(
              [
                ['paint', 'Painting'],
                ['high', 'Heights'],
              ] as const
            ).map(([p, n]) => (
              <button
                type="button"
                key={p}
                className={`small ${of === p ? 'on' : ''}`}
                aria-pressed={of === p}
                onClick={() => setChosen(p)}
              >
                {n}
              </button>
            ))}
          </span>
        )}
        {d && (
          <>
            <FormatTabs d={d} many={many} kind={w.kind} setKind={kind => ask({ kind })} />
            <FormatDetails
              d={d}
              w={w}
              ask={ask}
              many={many}
              real={real}
              othersCount={others.length}
              project={item?.project}
              every={every}
              setEvery={setEvery}
            />
          </>
        )}
        <div className="preview">{p ? <Shown p={p} /> : <span className="dim">Opening…</span>}</div>
        {high && (
          <HeightExportOptions
            normal={normal}
            setNormal={setNormal}
            depth={depth}
            setDepth={setDepth}
          />
        )}
        {!!variants.length && (
          <label className="row">
            Colours{' '}
            <select
              aria-label="Colours"
              style={{ width: 200 }}
              value={variant}
              onChange={e => setVariant(e.target.value)}
            >
              <option value="">Normal</option>
              {variants.map(n => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        )}
        {d && !real && (
          <Scale
            d={d}
            v={v.scale}
            smooth={v.smooth}
            set={(scale, smooth) => setO({ scale, smooth })}
          />
        )}
        <div className="row">
          <button className="main" disabled={!d || busy} onClick={() => void go()}>
            {busy && w.kind !== 'one'
              ? `Working… ${Math.round(part * 100)}%`
              : w.kind === 'one'
                ? 'Save as PNG'
                : w.kind === 'gif'
                  ? 'Save the GIF'
                  : w.kind === 'apng'
                    ? 'Save the animated PNG'
                    : w.kind === 'ase'
                      ? 'Save for Aseprite'
                      : 'Save as ZIP'}
          </button>
          <button onClick={close}>Cancel</button>
        </div>
      </div>
    </Dialog>
  );
}
