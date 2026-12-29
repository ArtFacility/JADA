// Versions that agents suggest: beside the drawing as it is now, to take over or to refuse.
import { useEffect, useMemo, useState } from 'react';
import type { Doc } from '../../../engine/doc.ts';
import { takeOver } from '../../../engine/offer.ts';
import { followGone } from '../../../engine/palops.ts';
import { only, partOf } from '../../../engine/parts.ts';
import { compose, paletteFor, type Picture } from '../../../engine/render.ts';
import { api, type Item } from '../api.ts';
import { itemOf, mayEdit, oops, putItem, toast, ui } from '../store.ts';
import { ask, Dialog } from '../ui.tsx';
import { fetchDoc, file, openDrawing, saveNow } from './file.ts';
import { Shown, useDoc, when } from './Files.tsx';
import { settle } from './session.ts';
import { commit, ed, sharedPalette } from './state.ts';

export const suggested = (i: Item) => (i.offers ?? []).filter(o => o.status === 'waiting');

/** Dims every pixel that is the same in both. */
function marked(a: Picture, b: Picture): Picture {
  const px = new Uint8Array(b.px);
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      const i = (y * b.w + x) * 4;
      const j = (y * a.w + x) * 4;
      const in_ = x < a.w && y < a.h;
      if (in_ && [0, 1, 2, 3].every(k => a.px[j + k] === b.px[i + k])) {
        px[i + 3] = px[i + 3]! >> 3;
      } else if (!px[i + 3]) {
        px[i] = 224;
        px[i + 1] = 138;
        px[i + 2] = 124;
        px[i + 3] = 255;
      }
    }
  }
  return { ...b, px };
}

export function Offers({ id }: { id: string }) {
  const item = itemOf(id);
  const l = item ? suggested(item) : [];
  const [which, setWhich] = useState('');
  const o = l.find(x => x.id === which) ?? l[0];
  const now = useDoc(id);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [diff, setDiff] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = () => ui.set({ dlg: '' });

  useEffect(() => {
    setDoc(null);
    if (!o) return;
    let on = true;
    fetchDoc(id, 0, undefined, o.id).then(r => {
      if (on) {
        setDoc(r.doc.layers.reduce((d, x) => followGone(d, x.pal, paletteFor(d, x.pal, sharedPalette)), r.doc));
      }
    }, oops);
    return () => {
      on = false;
    };
  }, [id, o?.id]);

  const a = useMemo(
    () => now && o && doc && compose(only(now, partOf(doc, doc.layers[0]!, sharedPalette), sharedPalette), o.frame, sharedPalette),
    [now, doc, o?.id],
  );
  const b = useMemo(
    () => doc && compose(doc, doc.frames[0]!.id, sharedPalette),
    [doc],
  );
  const shown = useMemo(() => (diff && a && b ? marked(a, b) : b), [diff, a, b]);
  if (!item || !o) return null;

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      oops(e);
    }
    setBusy(false);
  };
  const name = o.from || 'an agent';
  const frame = now?.frames.find(f => f.id === o.frame)?.name;

  const take = () => run(async () => {
    if (!(await openDrawing(id))) return;
    if (ed.v.look) {
      toast(ed.v.look, true);
      return;
    }
    settle();
    await saveNow();
    if (file.v.save !== 'saved') {
      toast('The drawing could not be saved first, so nothing was taken over.', true);
      return;
    }
    if (!ed.v.doc.frames.some(f => f.id === o.frame)) {
      toast('The frame this was meant for is gone.', true);
      return;
    }
    await api.keep(id);
    const [next, layer] = takeOver(ed.v.doc, doc!, o.frame, `From ${name}`.slice(0, 60), sharedPalette);
    commit({ doc: next, sel: null }, 'Take over a suggestion', '', { layer, frame: o.frame });
    await saveNow();
    if (file.v.save !== 'saved') return;
    putItem(await api.answer(id, o.id, true, ''));
    close();
    toast('Taken over. The drawing as it was is among the older versions.');
  });

  const refuse = () => run(async () => {
    const r = await ask('Refuse it. What should the agent know?', 'Not this one.', 'Refuse it');
    if (r === null) return;
    putItem(await api.answer(id, o.id, false, r));
    if (l.length === 1) close();
  });

  return (
    <Dialog title={`Suggested for ${item.name}`} close={close}>
      <div className="col offers">
        {l.length > 1 && (
          <span className="seg">
            {l.map((x, i) => (
              <button
                key={x.id}
                className={`small ${x === o ? 'on' : ''}`}
                aria-pressed={x === o}
                onClick={() => setWhich(x.id)}
              >
                {i + 1}
              </button>
            ))}
          </span>
        )}
        <p className="sm dim">
          From {name}, {when(o.at)}{frame ? `, for the picture "${frame}"` : ''}
        </p>
        {o.note && <p className="note">{o.note}</p>}
        <div className="pair">
          <figure>
            <div className="preview">
              {a ? <Shown p={a} /> : <span className="dim">Opening…</span>}
            </div>
            <figcaption>Now</figcaption>
          </figure>
          <figure>
            <div className="preview">
              {shown ? <Shown p={shown} /> : <span className="dim">Opening…</span>}
            </div>
            <figcaption>Suggested</figcaption>
          </figure>
        </div>
        <label className="row">
          <input type="checkbox" checked={diff} onChange={e => setDiff(e.target.checked)} />
          Show only what is different
        </label>
        {mayEdit(item.project) && (
          <div className="row">
            <button className="main" disabled={busy || !doc || !now} onClick={() => void take()}>
              Take it over
            </button>
            <button disabled={busy} onClick={() => void refuse()}>
              Refuse…
            </button>
            <button className="ghost" onClick={close}>
              Decide later
            </button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
