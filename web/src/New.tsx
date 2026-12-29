// A new drawing: where it belongs, its name, size and colours.
import { useState } from 'react';
import { freeName, MAX_STILL, newDoc } from '../../engine/doc.ts';
import { asPiece, type Kind } from '../../engine/piece.ts';
import { STARTER, type Palette } from '../../engine/palette.ts';
import { createPalette, ensure, palettesOf } from './pal/pals.ts';
import { createDrawing } from './draw/file.ts';
import { Types } from './draw/Files.tsx';
import { Dialog, Num } from './ui.tsx';
import { lib, mayEdit, oops, projects, ui } from './store.ts';

const SIZES: [string, number, number][] = [
  ['128', 128, 128],
  ['512', 512, 512],
  ['1024', 1024, 1024],
  ['2048', 2048, 2048],
  ['4096', 4096, 4096],
  ['1920 × 1080', 1920, 1080],
];

const SMALL: typeof SIZES = [
  ['16', 16, 16],
  ['32', 32, 32],
  ['48', 48, 48],
  ['64', 64, 64],
  ['128', 128, 128],
  ['256', 256, 256],
  ['320 × 180', 320, 180],
];

/** Drawn, and as pixel art. */
export const PIECE_SIZES: Record<Kind, [[number, number], [number, number]]> = {
  window: [[480, 360], [48, 48]],
  button: [[360, 140], [48, 20]],
  bar: [[480, 80], [64, 12]],
  slider: [[480, 80], [64, 12]],
  tick: [[96, 96], [16, 16]],
  tab: [[280, 110], [40, 18]],
  icon: [[128, 128], [16, 16]],
};

export function NewForm({ done }: { done?: () => void }) {
  const items = lib.use(l => l.items);
  const prefs = lib.use(l => l.prefs);
  const ready = lib.use(l => l.ready);
  const mode = ui.use(u => u.mode);
  const piece = ui.use(u => u.piece);
  const [kind, setKind] = useState<Kind>('window');
  const [own, setOwn] = useState<[number, number] | null>(null);
  const usual = ui.use(u => (u.mode === 'pixel' ? u.small : u.size));
  const [w, h] = piece ? own ?? PIECE_SIZES[kind][mode === 'pixel' ? 1 : 0] : usual;
  const chosen = ui.use(u => u.project);
  const [project, setProject] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [pal, setPal] = useState<string | null>(null);
  const [wrap, setWrap] = useState(false);

  const p = project ?? chosen;
  const free = freeName(items.filter(i => i.kind === 'drawing' && i.project === p).map(i => i.name), 'Drawing');
  const options = palettesOf(p.trim(), items);
  const colours = pal ?? options.find(i => i.project === p.trim() && p.trim())?.id ?? (p.trim() ? 'share' : 'own');

  const size = (w: number, h: number) => {
    const s: [number, number] = [Math.round(w), Math.round(h)];
    if (piece) setOwn(s);
    else ui.set({ [mode === 'pixel' ? 'small' : 'size']: s });
  };

  const go = async () => {
    setBusy(true);
    try {
      let use: string | Palette = STARTER();
      if (colours === 'share') {
        use = (await createPalette(p.trim() || 'Shared colours', p.trim(), use)).id;
      } else if (colours !== 'own') {
        await ensure([colours]);
        use = colours;
      }
      const d = newDoc(w, h, use, mode);
      if (await createDrawing({
        name: name.trim() || free,
        project: p.trim(),
        w,
        h,
        pal: use,
        mode,
        doc: piece ? asPiece(d, kind) : wrap ? { ...d, wrap: true } : d,
      })) {
        done?.();
      }
    } catch (e) {
      oops(e);
    }
    setBusy(false);
  };

  if (ready && !mayEdit()) {
    return <p className="dim">You may look at drawings here. Open one from the library.</p>;
  }

  return (
    <form
      className="col form"
      onSubmit={e => {
        e.preventDefault();
        void go();
      }}
    >
      <Types
        mode={mode}
        piece={piece}
        kind={kind}
        set={(mode, piece) => {
          ui.set({ mode, piece });
          setOwn(null);
        }}
        setKind={k => {
          setKind(k);
          setOwn(null);
        }}
      />
      <label>
        Name
        <input
          aria-label="Name"
          value={name}
          placeholder={free}
          maxLength={120}
          onChange={e => setName(e.target.value)}
        />
      </label>
      <label>
        Project
        <input
          aria-label="Project of the drawing"
          value={p}
          placeholder="None"
          list="projects"
          maxLength={80}
          onChange={e => setProject(e.target.value)}
        />
        <datalist id="projects">
          {projects(items, prefs).map(x => (
            <option key={x} value={x} />
          ))}
        </datalist>
      </label>
      <label>
        Colours
        <select aria-label="Colours of the drawing" value={colours} onChange={e => setPal(e.target.value)}>
          {options.map(i => (
            <option key={i.id} value={i.id}>
              {i.name}
              {i.project !== p.trim() ? ` (${i.project || 'no project'})` : ''}
            </option>
          ))}
          <option value="share">A new palette, shared with other drawings</option>
          <option value="own">A palette only for this drawing</option>
        </select>
      </label>
      <div>
        <span className="dim sm">Size in pixels</span>
        <div className="row wrap">
          <Num label="Width" v={w} min={1} max={MAX_STILL} set={v => size(v, h)} width={74} />
          <span className="dim">×</span>
          <Num label="Height" v={h} min={1} max={MAX_STILL} set={v => size(w, v)} width={74} />
          {!piece && (mode === 'pixel' ? SMALL : SIZES).map(([n, a, b]) => (
            <button
              type="button"
              key={n}
              className={`small ${a === w && b === h ? 'on' : ''}`}
              onClick={() => size(a, b)}
            >
              {n}
            </button>
          ))}
        </div>
      </div>
      {!piece && (
        <label className="row tick">
          <input type="checkbox" checked={wrap} onChange={e => setWrap(e.target.checked)} />
          A texture that repeats
        </label>
      )}
      <div className="row">
        <button type="submit" className="main" disabled={busy || !ready}>Start drawing</button>
      </div>
    </form>
  );
}

export function NewDialog() {
  const on = ui.use(u => u.dlg === 'new');
  const close = () => ui.set({ dlg: '' });
  return on ? (
    <Dialog title="A new drawing" close={close}>
      <NewForm done={close} />
    </Dialog>
  ) : null;
}
