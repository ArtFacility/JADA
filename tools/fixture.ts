// Makes a drawing with its expected pictures for engine/fixtures/render/<name>. It refuses to touch one that exists: files of
// earlier stages are there to show that they still open and still look the same.
//   node tools/fixture.ts <name> [folder of a stored drawing]     without a folder: a made-up drawing
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decodeDoc, encodeDoc, pack, tileNames, unpack } from '../engine/file.ts';
import type { Doc } from '../engine/doc.ts';
import type { Palette } from '../engine/palette.ts';
import { png } from '../engine/png.ts';
import { compose, sized } from '../engine/render.ts';
import { sample } from '../engine/testing.ts';

const name = process.argv[2], dir = resolve(import.meta.dirname, '../engine/fixtures/render', name ?? '');
if (!name || existsSync(dir)) { console.error(name ? `${name} exists and stays as it is` : 'which name?'); process.exit(1); }
async function stored(at: string): Promise<{ doc: Doc; palettes: Record<string, Palette> }> { const f = JSON.parse(readFileSync(join(at, 'doc.json'), 'utf8')), t = new Map<string, Uint8Array>(); for (const s of tileNames(f)) t.set(s, await unpack(readFileSync(join(at, 'tiles', s)))); const palettes: Record<string, Palette> = {}; for (const l of f.layers) { const p = join(at, '..', l.pal || '-', 'doc.json'); if (!l.pal.startsWith('own:') && existsSync(p)) palettes[l.pal] = JSON.parse(readFileSync(p, 'utf8')); } return { doc: decodeDoc(f, s => t.get(s)!), palettes }; }
const { doc, palettes } = process.argv[3] ? await stored(process.argv[3]) : sample(7), { file, tiles } = await encodeDoc(doc), cases = []; mkdirSync(join(dir, 'tiles'), { recursive: true });
for (const [s, t] of tiles) writeFileSync(join(dir, 'tiles', s), await pack(t));
for (const [i, c] of [[0, '', 1, false], [1, '', 1, false], [0, 'night', 1, false], [0, '', 2, false], [0, '', 0.5, false], [1, '', 0.5, true], [1, 'night', 0.25, true], [0, '', 0.25, false]].entries()) {
  if (c[0] as number >= doc.frames.length) continue; const [f, variant, scale, smooth] = c as [number, string, number, boolean], frame = doc.frames[f]!.id, p = sized(compose(doc, frame, id => palettes[id], { variant }), scale, smooth); writeFileSync(join(dir, `${i}.png`), await png(p.px, p.w, p.h)); cases.push({ file: `${i}.png`, frame, variant, scale, smooth });
}
writeFileSync(join(dir, 'doc.json'), JSON.stringify(file)); writeFileSync(join(dir, 'cases.json'), JSON.stringify({ palettes, cases }));
