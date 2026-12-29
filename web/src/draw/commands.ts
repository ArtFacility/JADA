import { addLayer, copyLayer, dropLayer, layerOf, mergeDown, moveLayer, setAnchor } from '../../../engine/doc.ts';
import { convert } from '../../../engine/match.ts';
import { usable } from '../../../engine/palette.ts';
import { paletteFor } from '../../../engine/render.ts';
import { box, inverted } from '../../../engine/select.ts';
import { around, zoomStep, type View } from '../../../engine/view.ts';
import { keyFor, register } from '../keys.ts';
import { toast, ui } from '../store.ts';
import { clear, copy, cut } from './clip.ts';
import { file, saveNow } from './file.ts';
import { adjust, change, choose, dropSession, floatCel, live, session, settle } from './session.ts';
import { area, change as setOption, commit, ed, fitView, here, lastIn, layerPart, redo, set, setView, sharedPalette, table, undo, type SelKind, type Shape, type Tool } from './state.ts';
import { turnTile } from './Pixel.tsx';
import { backPoint, stats } from './tools.ts';

const turned = (p: Partial<View>) =>
  setView(around(ed.v.view, area.w, area.h, area.w / 2, area.h / 2, p));

export const zoomBy = (d: 1 | -1) => turned({ zoom: zoomStep(ed.v.view.zoom, d) });
export const actual = () => turned({ zoom: 1 });
export const mirrorView = () => turned({ flip: !ed.v.view.flip });
export const turnBy = (deg: number) => turned({ turn: ed.v.view.turn + deg * Math.PI / 180 });
export const straighten = () => turned({ turn: 0, flip: false });

export const goBack = () => {
  if (dropSession() || live.painter) return;
  const t = performance.now();
  if (undo() !== undefined) {
    requestAnimationFrame(() => setTimeout(() => stats.undo.push(performance.now() - t)));
  }
};

export const goOn = () => {
  if (!live.painter) redo();
};

export const tool = (t: Tool) => choose({ tool: t });

export const SIZES = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 130, 160, 200, 250, 300, 400, 500];

export const resizeBrush = (d: 1 | -1) => {
  const n = set().size;
  setOption({
    size: (d > 0 ? SIZES.find(x => x > n) : [...SIZES].reverse().find(x => x < n)) ?? n,
  });
};

/** The first press chooses the tool, the next ones go through its kinds. */
const KINDS: SelKind[] = ['rect', 'lasso', 'wand', 'colour'];
const SHAPES: Shape[] = ['line', 'rect', 'ellipse', 'polygon'];

const cycle = (t: 'select' | 'shape') => {
  if (ed.v.tool !== t) return tool(t);
  settle();
  const s = set();
  if (t === 'select') {
    setOption({ sel: KINDS[(KINDS.indexOf(s.sel) + 1) % 4]! });
  } else {
    setOption({ shape: SHAPES[(SHAPES.indexOf(s.shape) + 1) % 4]! });
  }
};

/** A piece of UI has no heights, unless it came with some. */
export const hasParts = () => !ed.v.doc.ui || ed.v.part === 'high' || !!lastIn('high');

/** The other part of the drawing: the painting, or its heights. A part that is not there yet asks how to begin. */
export const goPart = (p: 'paint' | 'high') => {
  if (!ed.v.open || (ed.v.part === p && layerPart(ed.v.doc, L()) === p)) return;
  const layer = lastIn(p);
  if (layer) {
    area.hold = true;
    choose({ layer });
    setTimeout(() => {
      area.hold = false;
    }, 300);
  } else if (ed.v.look) {
    toast(p === 'high' ? 'This drawing has no heights.' : 'This is only a height map. Nothing is painted.');
  } else {
    ui.set({ dlg: p === 'high' ? 'heights' : 'painting' });
  }
};

// ---- Layers ----
const L = () => ed.v.layer;

export const newLayer = () => {
  settle();
  const [doc, layer] = addLayer(ed.v.doc, L());
  commit({ doc }, 'New layer', '', { layer });
};

/** The place right above a layer, for one that comes from elsewhere in the list. */
const below = (id: string) => {
  const l = ed.v.doc.layers;
  const a = l.findIndex(x => x.id === id);
  const b = l.findIndex(x => x.id === L());
  return b < a ? a : a + 1;
};

export const twinLayer = () => {
  settle();
  const [doc, layer] = copyLayer(ed.v.doc, L());
  commit({ doc }, 'Duplicate layer', '', { layer });
};

export const removeLayer = () => {
  settle();
  const l = here();
  const i = l.findIndex(l => l.id === L());
  const rest = l.filter(x => x.id !== L());
  const last = !rest.some(x => x.kind === 'paint');
  const high = ed.v.part === 'high';
  const doc = last && !high ? ed.v.doc : dropLayer(ed.v.doc, L());
  if (doc === ed.v.doc) return toast('A drawing needs at least one layer to draw on.');
  commit(
    { doc },
    'Delete layer',
    '',
    {
      layer:
        rest.length && !last
          ? rest[Math.max(0, i - 1)]!.id
          : doc.layers.findLast(l => l.kind === 'paint')!.id,
    },
  );
  if (last && high) toast(`The heights are gone. ${keyFor('undo')} brings them back.`);
};

export const mergeLayer = () => {
  settle();
  const l = here();
  const low = l[l.findIndex(l => l.id === L()) - 1];
  if (!low) return toast('There is no layer to paint on below this one.');
  const d = moveLayer(ed.v.doc, L(), below(low.id));
  const doc = mergeDown(d, L(), (a, b) =>
    a.pal === b.pal
      ? Uint8Array.from({ length: 256 }, (_, n) => n)
      : convert(
          table(d, a.pal, ''),
          table(d, b.pal, ''),
          usable(paletteFor(d, b.pal, sharedPalette), d.local[b.pal]).map(s => s.n),
        ),
  );
  if (!doc) return toast('There is no layer to paint on below this one.');
  commit({ doc }, 'Merge down', '', { layer: low.id });
};

export const raise = (by: number) => {
  const l = here();
  const to = l[l.findIndex(l => l.id === L()) + by];
  if (to) {
    change(d => moveLayer(d, L(), d.layers.findIndex(l => l.id === to.id)), 'Move layer');
  }
};

const stepLayer = (by: number) => {
  const l = here();
  const i = l.findIndex(x => x.id === L()) + by;
  if (l[i]) choose({ layer: l[i]!.id });
};

export const anchor = () => {
  const on = layerOf(ed.v.doc, L())?.anchor;
  change(d => setAnchor(d, on ? null : L()), on ? 'No anchor' : 'Anchor');
};

/** On a texture that repeats, everything goes over the edge. */
export const wrap = () =>
  change(
    d => {
      const { wrap, ...rest } = d;
      return wrap ? rest : { ...d, wrap: true };
    },
    ed.v.doc.wrap ? 'No longer repeats' : 'Repeats',
  );

// ---- Selection and pieces ----
export const selectAll = () => {
  settle();
  const { w, h } = ed.v.doc;
  commit({ sel: box({ x: 0, y: 0, w, h }, w, h) }, 'Select everything');
};

export const selectNone = () => {
  settle();
  commit({ sel: null }, 'Select nothing');
};

export const selectRest = () => {
  settle();
  const { w, h } = ed.v.doc;
  if (!ed.v.sel) return selectAll();
  commit({ sel: inverted(ed.v.sel, w, h) }, 'Invert the selection');
};

/** Flips or turns the lifted piece, the selection, or the whole layer. Settles at once if nothing was lifted before. */
export function turnPiece(f: { sx?: -1; sy?: -1; turn?: number }) {
  if (ed.v.tool === 'tile') {
    return turnTile(f.sx ? 'x' : f.sy ? 'y' : 'quarter');
  }
  const had = session.v.s?.kind === 'float';
  if (!floatCel()) return;
  const s = session.v.s;
  if (s?.kind !== 'float') return;
  const p = s.place;
  const odd = Math.abs(Math.sin(p.turn)) > 0.7;
  adjust({
    sx: p.sx * ((odd ? f.sy : f.sx) ?? 1),
    sy: p.sy * ((odd ? f.sx : f.sy) ?? 1),
    turn: p.turn + (f.turn ?? 0),
  });
  if (!had) {
    const n = session.v.s;
    if (n?.kind === 'float') {
      session.set({ s: { ...n, label: f.turn ? 'Turn' : 'Flip' } });
    }
    settle();
  }
}

const nudge = (x: number, y: number, far: boolean) => () => {
  const s = session.v.s;
  const k = far ? 10 : 1;
  if (s && s.kind !== 'float') return;
  if (!s && ed.v.tool !== 'move' && !ed.v.sel) return;
  if (!s && !floatCel()) return;
  const n = session.v.s;
  if (n?.kind === 'float') {
    adjust({ x: n.place.x + x * k, y: n.place.y + y * k });
  }
};

const enter = () => {
  if (session.v.s) settle();
  else if (ed.v.sel) selectNone();
};

const escape = () => {
  if (!dropSession() && ed.v.sel) selectNone();
};

export const bare = () => ed.set(v => ({ bare: !v.bare }));

const D = 'draw' as const;

register(
  { id: 'brush', group: 'Tools', name: 'Brush', keys: ['B', 'P'], where: D, run: () => tool('brush') },
  { id: 'eraser', group: 'Tools', name: 'Eraser', keys: ['E'], where: D, run: () => tool('eraser') },
  { id: 'curve', group: 'Tools', name: 'Curve', keys: ['L'], where: D, run: () => tool('curve') },
  { id: 'shape', group: 'Tools', name: 'Lines and shapes; again for the next kind', keys: ['O', 'U'], where: D, run: () => cycle('shape') },
  {
    id: 'fill',
    group: 'Tools',
    name: 'Fill; again to fill everything inside a loop',
    keys: ['F', 'G'],
    pdn: ['F'],
    csp: ['G'],
    where: D,
    run: () => {
      if (ed.v.tool !== 'fill') tool('fill');
      else setOption({ fill: set().fill === 'spot' ? 'loop' : 'spot' });
    },
  },
  { id: 'wrap', group: 'View', name: 'A texture that repeats, on and off', keys: ['Alt+R'], where: D, run: () => wrap() },
  { id: 'shade', group: 'Tools', name: 'Darker and lighter, or higher and lower', keys: ['J'], where: D, run: () => tool('shade') },
  { id: 'select', group: 'Tools', name: 'Select; again for the next kind', keys: ['S', 'M'], pdn: ['S'], csp: ['M', 'S'], where: D, run: () => cycle('select') },
  {
    id: 'wand',
    group: 'Tools',
    name: 'Select what touches',
    keys: ['W'],
    where: D,
    run: () => {
      tool('select');
      setOption({ sel: 'wand' });
    },
  },
  {
    id: 'move',
    group: 'Tools',
    name: 'Move, scale and turn',
    keys: ['V', 'T'],
    pdn: ['M', 'V', 'T'],
    csp: ['K', 'V', 'T'],
    where: D,
    run: () => {
      tool('move');
      if (!layerOf(ed.v.doc, L())?.ref) floatCel();
    },
  },
  { id: 'pick', group: 'Tools', name: 'Take a colour', keys: ['K', 'I'], pdn: ['K'], csp: ['I'], where: D, run: () => tool('pick') },
  { id: 'hand', group: 'Tools', name: 'Move the canvas', keys: ['H'], where: D, run: () => tool('hand') },
  { id: 'swap', group: 'Tools', name: 'Swap the two colours', keys: ['X'], where: D, run: () => ed.set(v => ({ slot: v.slot2, slot2: v.slot })) },
  { id: 'smaller', group: 'Tools', name: 'Smaller', keys: ['['], where: D, repeat: true, run: () => resizeBrush(-1) },
  { id: 'bigger', group: 'Tools', name: 'Bigger', keys: [']'], where: D, repeat: true, run: () => resizeBrush(1) },
  { id: 'mirrorx', group: 'Tools', name: 'Mirror drawing, left and right', keys: ['Y'], where: D, run: () => ed.set(v => ({ mirror: { ...v.mirror, x: !v.mirror.x } })) },
  { id: 'mirrory', group: 'Tools', name: 'Mirror drawing, up and down', keys: ['Shift+Y'], where: D, run: () => ed.set(v => ({ mirror: { ...v.mirror, y: !v.mirror.y } })) },
  { id: 'undo', group: 'Edit', name: 'Undo', keys: ['Ctrl+Z'], where: D, repeat: true, run: goBack },
  { id: 'redo', group: 'Edit', name: 'Redo', keys: ['Ctrl+Y', 'Ctrl+Shift+Z'], pdn: ['Ctrl+Y'], where: D, repeat: true, run: goOn },
  { id: 'cut', group: 'Edit', name: 'Cut', keys: ['Ctrl+X'], where: D, run: cut },
  { id: 'copy', group: 'Edit', name: 'Copy', keys: ['Ctrl+C'], where: D, run: () => void copy() },
  {
    id: 'clear',
    group: 'Edit',
    name: 'Clear the selection, or the layer',
    keys: ['Delete', 'Backspace'],
    where: D,
    run: () => {
      if (!backPoint()) {
        if (session.v.s) dropSession();
        clear();
      }
    },
  },
  { id: 'enter', group: 'Edit', name: 'Settle what is being moved or curved', keys: ['Enter'], where: D, run: enter },
  { id: 'escape', group: 'Edit', name: 'Drop it', keys: ['Escape'], where: D, run: escape },
  { id: 'all', group: 'Edit', name: 'Select everything', keys: ['Ctrl+A'], where: D, run: selectAll },
  { id: 'none', group: 'Edit', name: 'Select nothing', keys: ['Ctrl+D'], where: D, run: selectNone },
  { id: 'invert', group: 'Edit', name: 'Invert the selection', keys: ['Ctrl+I', 'Ctrl+Shift+I'], csp: ['Ctrl+Shift+I'], where: D, run: selectRest },
  { id: 'flipx', group: 'Edit', name: 'Flip left and right', keys: ['Shift+H'], where: D, run: () => turnPiece({ sx: -1 }) },
  { id: 'flipy', group: 'Edit', name: 'Flip up and down', keys: ['Shift+V'], where: D, run: () => turnPiece({ sy: -1 }) },
  { id: 'quarter', group: 'Edit', name: 'Turn by a quarter', keys: ['Shift+R'], where: D, run: () => turnPiece({ turn: Math.PI / 2 }) },
  ...([
    ['Left', -1, 0],
    ['Right', 1, 0],
    ['Up', 0, -1],
    ['Down', 0, 1],
  ] as const).flatMap(([k, x, y]) => [
    { id: 'nudge' + k, group: 'Edit', name: `Move what is selected ${k.toLowerCase()}`, keys: [k], where: D, repeat: true, run: nudge(x, y, false) },
    { id: 'shove' + k, group: 'Edit', name: `The same by 10 pixels`, keys: ['Shift+' + k], where: D, repeat: true, run: nudge(x, y, true) },
  ]),
  { id: 'newlayer', group: 'Layers', name: 'New layer', keys: ['N'], where: D, run: newLayer },
  { id: 'twin', group: 'Layers', name: 'Duplicate the layer', keys: ['Ctrl+Shift+D'], csp: ['Ctrl+J'], where: D, run: twinLayer },
  { id: 'merge', group: 'Layers', name: 'Merge onto the layer below', keys: ['Ctrl+M', 'Ctrl+E'], pdn: ['Ctrl+M'], csp: ['Ctrl+E'], where: D, run: mergeLayer },
  { id: 'layerup', group: 'Layers', name: 'Layer above', keys: ['Alt+PageUp', 'Alt+]'], pdn: ['Alt+PageUp'], csp: ['Alt+]'], where: D, run: () => stepLayer(1) },
  { id: 'layerdown', group: 'Layers', name: 'Layer below', keys: ['Alt+PageDown', 'Alt+['], pdn: ['Alt+PageDown'], csp: ['Alt+['], where: D, run: () => stepLayer(-1) },
  { id: 'raise', group: 'Layers', name: 'Move the layer up', keys: ['Alt+Shift+PageUp'], where: D, run: () => raise(1) },
  { id: 'lower', group: 'Layers', name: 'Move the layer down', keys: ['Alt+Shift+PageDown'], where: D, run: () => raise(-1) },
  { id: 'zoomin', group: 'View', name: 'Zoom in', keys: ['Ctrl++', '+', 'Ctrl+='], where: D, repeat: true, run: () => zoomBy(1) },
  { id: 'zoomout', group: 'View', name: 'Zoom out', keys: ['Ctrl+-', '-'], where: D, repeat: true, run: () => zoomBy(-1) },
  { id: 'fit', group: 'View', name: 'Whole drawing', keys: ['Ctrl+0', 'Ctrl+B'], pdn: ['Ctrl+B'], csp: ['Ctrl+0'], where: D, run: fitView },
  { id: 'actual', group: 'View', name: 'Real size (100%)', keys: ['Ctrl+Alt+0'], pdn: ['Ctrl+0'], where: D, run: actual },
  { id: 'mirrorview', group: 'View', name: 'Mirror the view', keys: ['Shift+M'], where: D, run: mirrorView },
  { id: 'turnleft', group: 'View', name: 'Turn the view left', keys: ['Ctrl+Alt+Left'], where: D, repeat: true, run: () => turnBy(-15) },
  { id: 'turnright', group: 'View', name: 'Turn the view right', keys: ['Ctrl+Alt+Right'], where: D, repeat: true, run: () => turnBy(15) },
  { id: 'straight', group: 'View', name: 'Straighten the view', keys: ['Ctrl+Alt+Up'], where: D, run: straighten },
  {
    id: 'part',
    group: 'View',
    name: 'The painting or its heights',
    keys: ['Alt+H'],
    where: D,
    run: () => {
      if (hasParts()) goPart(ed.v.part === 'high' ? 'paint' : 'high');
    },
  },
  { id: 'bare', group: 'View', name: 'Hide and show all panels', keys: ['Tab'], where: D, run: bare },
  {
    id: 'savenow',
    group: 'Edit',
    name: 'Save now (it also saves by itself)',
    keys: ['Ctrl+S'],
    where: D,
    run: () => {
      settle();
      void saveNow().then(() => {
        if (file.v.save === 'saved') toast('Saved.');
      });
    },
  },
  {
    id: 'export',
    group: 'Edit',
    name: 'Export a picture',
    keys: ['Ctrl+Shift+S'],
    where: D,
    run: () => {
      settle();
      ui.set({ dlg: 'export', of: file.v.item?.id ?? '' });
    },
  },
  {
    id: 'canvas',
    group: 'Edit',
    name: 'Size of the canvas',
    keys: ['Ctrl+Shift+R'],
    csp: ['Ctrl+Alt+C'],
    where: D,
    run: () => {
      settle();
      ui.set({ dlg: 'size' });
    },
  },
);
