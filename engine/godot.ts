// Files for Godot 4, as Godot writes them itself.
import { frameName } from './anim.ts';
import { layerOf, type Doc, type Layer } from './doc.ts';
import { paletteFor, tableFor, type Palettes, type Picture } from './render.ts';
import { sheetSize, stripOf, type Tileset } from './tilemap.ts';
import { EMPTY, read, type Tiles } from './tiles.ts';

const q = (t: string) => JSON.stringify(t.replace(/[\n\r]/g, ' '));

/** A TileSet with one picture. A tile lies at column n % 16, row n / 16, so its place never changes. */
export const tileSet = (image: string, s: { w: number; h: number; tiles: readonly number[] }) =>
  `[gd_resource type="TileSet" format=3]\n\n[ext_resource type="Texture2D" path=${q(image)} id="1"]\n\n[sub_resource type="TileSetAtlasSource" id="tiles"]\ntexture = ExtResource("1")\ntexture_region_size = Vector2i(${s.w}, ${s.h})\n${s.tiles.map(n => `${n % 16}:${n >> 4}/0 = 0\n`).join('')}\n[resource]\ntile_size = Vector2i(${s.w}, ${s.h})\nsources/0 = SubResource("tiles")\n`;

/** The picture of a tileset, and what is where. at: 0, or the tile + 65536 mirrored left and right + 131072 up and down + 262144 axes swapped first. */
export function tileFiles(
  d: Doc,
  s: Tileset,
  image: string,
  shared: Palettes,
  variant = '',
): { p: Picture; info: object } {
  const l = d.layers.find(l => l.set === s.id)!;
  const { w, h } = sheetSize(s);
  const px = read(d.cels.get(stripOf(s.id)) ?? EMPTY, { x: 0, y: 0, w, h });
  const t = new Uint32Array(tableFor(d, l, shared, variant).buffer);
  const out = new Uint32Array(w * h);
  for (let i = 0; i < px.length; i++) {
    if (px[i]) out[i] = t[px[i]!]!;
  }
  const maps = d.layers
    .filter(l => l.set === s.id)
    .flatMap(l =>
      d.frames.flatMap((f, i) => {
        const m = d.maps?.[l.cels[f.id] ?? ''];
        return m ? [{ layer: l.name, frame: frameName(d, i), w: m.w, h: m.h, at: m.at }] : [];
      }),
    );
  return {
    p: { w, h, px: new Uint8Array(out.buffer) },
    info: { version: 1, kind: 'tileset', name: s.name, image, tile: [s.w, s.h], columns: 16, tiles: s.tiles, maps },
  };
}

/** One frame as slot numbers. Null if its layers have different palettes: then a number would not say which colour it is. */
export function indexPicture(d: Doc, frame: string): Uint8Array | null {
  const l = d.layers.filter(l => l.kind === 'paint' && !l.hidden);
  if (new Set(l.map(x => x.pal)).size > 1) return null;
  const out = new Uint8Array(d.w * d.h);
  for (const x of l) {
    const t: Tiles = d.cels.get(layerOf(d, x.id)!.cels[frame] ?? '') ?? EMPTY;
    const p = read(t, { x: 0, y: 0, w: d.w, h: d.h });
    for (let i = 0; i < p.length; i++) {
      if (p[i]) out[i] = p[i]!;
    }
  }
  return out;
}

/** 256 colours across, a row for the normal ones and one for each variant. */
export function palettePicture(d: Doc, l: Layer, shared: Palettes): { p: Picture; rows: string[] } {
  const rows = ['', ...paletteFor(d, l.pal, shared).variants.map(v => v.name)];
  const px = new Uint8Array(256 * 4 * rows.length);
  rows.forEach((v, i) => px.set(tableFor(d, l, shared, v), i * 1024));
  for (let i = 0; i < rows.length; i++) px.fill(0, i * 1024, i * 1024 + 4);
  return { p: { w: 256, h: rows.length, px }, rows: rows.map(r => r || 'Normal') };
}

export const swapShader = (name: string, rows: readonly string[]) => `shader_type canvas_item;
// Shows ${name}_index.png in the colours of one row of ${name}_palette.png.
// Import both pictures with Compress > Mode "Lossless" (Godot does so for 2D by itself).
// Rows: ${rows.map((r, i) => `${i} ${r.replace(/[\n\r]/g, ' ')}`).join(', ')}
uniform sampler2D palette : source_color, filter_nearest, repeat_disable;
uniform int row = 0;

void fragment() {
	int slot = int(texelFetch(TEXTURE, ivec2(UV / TEXTURE_PIXEL_SIZE), 0).r * 255.0 + 0.5);
	COLOR = texelFetch(palette, ivec2(slot, row), 0);
}
`;
