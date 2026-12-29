// Several frames as one file: a sheet, single pictures, a GIF, an animated PNG.
import { order } from '../../../engine/anim.ts';
import { frameAt, type Doc } from '../../../engine/doc.ts';
import { gif } from '../../../engine/gif.ts';
import { apng, png } from '../../../engine/png.ts';
import { pictureNames, sheet } from '../../../engine/sheet.ts';
import { zip } from '../../../engine/zip.ts';
import type { Picture } from '../../../engine/render.ts';
import { fileSafe } from '../api.ts';
import { writeAse } from '../../../engine/ase.ts';
import { atlas, theme, WOBBLE_SCRIPT } from '../../../engine/theme.ts';
import { indexPicture, palettePicture, swapShader, tileFiles, tileSet } from '../../../engine/godot.ts';
import { sharedPalette } from './state.ts';

export type Film = 'one' | 'sheet' | 'single' | 'gif' | 'apng' | 'tiles' | 'swap' | 'ase' | 'theme';

export interface Wish {
  kind: Film;
  /** a clip, or all frames */
  clip: string;
  pack: boolean;
  border: number;
  name: string;
  variant?: string;
  /** Aseprite: colours instead of slot numbers */
  full?: boolean;
  /** for a theme */
  pieces?: { name: string; doc: Doc }[];
}

const text = (t: string) => new TextEncoder().encode(t);
const json = (x: object) => text(JSON.stringify(x, null, '\t') + '\n');
const rgba = (p: Picture) => png(p.px, p.w, p.h, 'rgba');

/** What goes to games and other programs at its real size. */
async function whole(d: Doc, o: Wish): Promise<{ data: Uint8Array<ArrayBuffer>; name: string; type: string }> {
  if (o.kind === 'ase') {
    return {
      data: await writeAse(d, sharedPalette, { full: !!o.full, variant: o.variant ?? '' }),
      name: `${o.name}.aseprite`,
      type: 'application/octet-stream',
    };
  }
  if (o.kind === 'theme') {
    const { p, parts } = atlas(o.pieces ?? [{ name: o.name, doc: d }], sharedPalette, o.variant);
    const file = `${o.name}_ui`;
    return {
      data: zip([
        { name: `${file}.png`, data: await rgba(p) },
        { name: `${file}.tres`, data: text(theme(parts, [`${file}.png`])) },
        { name: 'jada_wobble.gd', data: text(WOBBLE_SCRIPT) },
      ]),
      name: `${file}.zip`,
      type: 'application/zip',
    };
  }
  if (o.kind === 'tiles') {
    const files: { name: string; data: Uint8Array }[] = [];
    for (const s of Object.values(d.sets ?? {})) {
      let stem = `${o.name}_${fileSafe(s.name)}`;
      for (let i = 2; files.some(f => f.name === stem + '.png'); i++) {
        stem = `${o.name}_${fileSafe(s.name)}_${i}`;
      }
      const { p, info } = tileFiles(d, s, stem + '.png', sharedPalette, o.variant);
      files.push(
        { name: stem + '.png', data: await rgba(p) },
        { name: stem + '.json', data: json(info) },
        { name: stem + '.tres', data: text(tileSet(stem + '.png', s)) },
      );
    }
    return {
      data: zip(files),
      name: `${o.name}_tiles.zip`,
      type: 'application/zip',
    };
  }
  const pics = d.frames.map(f => {
    const x = indexPicture(d, f.id);
    if (!x) {
      throw new Error('The layers that show have different palettes, so a number would not say which colour it is.');
    }
    return {
      w: d.w,
      h: d.h,
      px: Uint8Array.from({ length: x.length * 4 }, (_, i) => (i % 4 < 3 ? x[i >> 2]! : x[i >> 2] ? 255 : 0)),
    };
  });
  const { p, info } = d.frames.length > 1
    ? sheet(d, pics, { name: `${o.name}_index`, pack: false, border: 1 })
    : { p: pics[0]!, info: null };
  const l = d.layers.find(l => l.kind === 'paint' && !l.hidden) ?? d.layers[0]!;
  const { p: q, rows } = palettePicture(d, l, sharedPalette);
  return {
    data: zip([
      {
        name: `${o.name}_index.png`,
        data: await png(
          Uint8Array.from({ length: p.w * p.h }, (_, i) => p.px[i * 4]!),
          p.w,
          p.h,
          'grey',
        ),
      },
      ...(info ? [{ name: `${o.name}_index.json`, data: json(info) }] : []),
      { name: `${o.name}_palette.png`, data: await rgba(q) },
      { name: `${o.name}.gdshader`, data: text(swapShader(o.name, rows)) },
    ]),
    name: `${o.name}_colours.zip`,
    type: 'application/zip',
  };
}

const rest = () => new Promise(r => setTimeout(r));

/** draw makes one frame as a picture; write turns one into a PNG. */
export async function film(
  d: Doc,
  o: Wish,
  draw: (frame: string) => Picture,
  write: (p: Picture) => Promise<Uint8Array<ArrayBuffer>>,
  step: (part: number) => void,
): Promise<{ data: Uint8Array<ArrayBuffer>; name: string; type: string }> {
  if (['ase', 'tiles', 'swap', 'theme'].includes(o.kind)) return whole(d, o);
  const c = d.clips.find(x => x.id === o.clip);
  const run = c ? d.frames.slice(frameAt(d, c.from), frameAt(d, c.to) + 1) : d.frames;
  const first = draw(run[0]!.id);
  const done = new Map<string, Picture>([[run[0]!.id, first]]);
  if (first.w * first.h * run.length > 2 ** 27) {
    throw new Error(`${run.length} frames of ${first.w} × ${first.h} are too much for one file here. Choose a smaller size.`);
  }
  const get = async (f: string) => {
    let p = done.get(f);
    if (!p) {
      p = draw(f);
      done.set(f, p);
      step(done.size / run.length);
      await rest();
    }
    return p;
  };
  if (o.kind === 'single') {
    const names = pictureNames(d, o.name).filter(n => run.some(f => f.id === n.frame));
    const files = [];
    for (const n of names) {
      files.push({ name: n.name + '.png', data: await write(await get(n.frame)) });
    }
    return { data: zip(files), name: `${o.name}_pictures.zip`, type: 'application/zip' };
  }
  if (o.kind === 'sheet') {
    const pics: Picture[] = [];
    for (const f of run) {
      pics.push(await get(f.id));
    }
    const cut = c ? { ...d, frames: run, clips: [c] } : d;
    const { p, info } = sheet(cut, pics, { name: o.name, pack: o.pack, border: o.border });
    return {
      data: zip([
        { name: `${o.name}.png`, data: await write(p) },
        { name: `${o.name}.json`, data: new TextEncoder().encode(JSON.stringify(info, null, '\t') + '\n') },
      ]),
      name: `${o.name}_sheet.zip`,
      type: 'application/zip',
    };
  }
  const loop = c?.loop ?? 'loop';
  const shots: { p: Picture; ms: number }[] = [];
  for (const s of order(d, run, c?.fps ?? d.fps, loop)) {
    shots.push({ p: await get(s.frame), ms: s.ms });
  }
  if (o.kind === 'gif') {
    return { data: gif(shots, loop !== 'once'), name: `${o.name}.gif`, type: 'image/gif' };
  }
  return {
    data: await apng(
      shots.map(s => ({ px: s.p.px, ms: s.ms })),
      first.w,
      first.h,
      loop === 'once' ? 1 : 0,
    ),
    name: `${o.name}.png`,
    type: 'image/apng',
  };
}
