// A version of a drawing that an agent suggests is a small drawing with one layer and one frame. This puts it into the real one.
import { newId, resize, tidy, type Doc, type Layer } from './doc.ts';
import type { Tiles } from './tiles.ts';
import { isHigh } from './parts.ts';
import type { Palettes } from './render.ts';

/** The frame looks exactly like the suggestion afterwards: it comes as a new layer on top, and what showed there before is taken out
 *  of this one frame. Other frames, hidden layers and reference pictures stay, and so do the heights of a painting, or the painting of heights. */
export function takeOver(
  d: Doc,
  o: Doc,
  frame: string,
  name: string,
  shared: Palettes = () => undefined,
): [Doc, string] {
  const from = o.layers[0]!;
  const at = from.cels[o.frames[0]!.id];
  const px: Tiles | undefined = at ? o.cels.get(at) : undefined;
  const own = from.pal.startsWith('own:') ? from.pal.slice(4) : '';
  const q = d.w === o.w && d.h === o.h ? d : resize(d, o.w, o.h, 0, 0);
  const id = newId();
  const cel = newId();
  const high = isHigh(o, from, shared);
  const top: Layer = { ...from, id, name, cels: px ? { [frame]: cel } : {} };
  const layers = q.layers.map(l => {
    if (l.kind !== 'paint' || l.hidden || !l.cels[frame] || isHigh(q, l, shared) !== high) return l;
    const cels = { ...l.cels };
    delete cels[frame];
    return { ...l, cels };
  });
  return [
    tidy({
      ...q,
      layers: [...layers, top],
      cels: px ? new Map(q.cels).set(cel, px) : q.cels,
      ...(own && !q.own[own] ? { own: { ...q.own, [own]: o.own[own]! } } : {}),
    }),
    id,
  ];
}
