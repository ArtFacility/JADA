// A Theme for Godot 4 out of pieces of interface, and the script that makes them wobble.
// Tried in Godot 4.7.2: a script that moves region_rect is right. A shader would shift the text of a button too, because Godot draws both with one material.
import { looksLike, madeOf, STATES, type Fold, type Piece } from './piece.ts';
import type { Doc } from './doc.ts';
import { compose, sized, type Palettes, type Picture } from './render.ts';

type Box = [number, number, number, number];

/** at: the pictures of a state, one for each step of the wobble, in the image. box: what is drawn there, for parts that are shown whole. */
export interface Part {
  name: string;
  ui: Piece;
  w: number;
  h: number;
  /** how much smaller or bigger the picture is than the drawing */
  scale: number;
  image: number;
  states: Record<string, { at: [number, number][]; box: Box }>;
}

const FOLD: Record<Fold, number> = { stretch: 0, tile: 1, fit: 2 };
const q = (t: string) => JSON.stringify(t.replace(/[\n\r]/g, ' '));
const n = (v: number) => String(+v.toFixed(3));

/** Names that are classes in Godot, which refuses them as names of variations. Those that somebody could give a piece. */
const TAKEN = new Set(
  ('Icons HSlider VSlider AcceptDialog Animation Button ButtonGroup CanvasGroup CanvasItem CanvasLayer CheckBox CheckButton CodeEdit ColorPicker ColorRect Compositor ConfirmationDialog Container Control Crypto Curve Decal Engine Environment Expression FileDialog Font Gradient GraphFrame GridContainer Image Input ItemList Label LineEdit LinkButton Logger Material MenuBar MenuButton Mesh Node Noise Object OptionButton Panel PanelContainer Performance Popup PopupMenu PopupPanel ProgressBar Range Resource Script ScrollBar ScrollContainer Separator Shader Shortcut Skin Sky Slider SpinBox SplitContainer SpriteFrames StatusIndicator StyleBox TabBar TabContainer TextEdit Texture TextureButton TextureRect Theme Thread Time Timer Translation Tree Tween Viewport VirtualJoystick Window').split(
    ' ',
  ),
);

export function typeNames(l: readonly string[]): string[] {
  const had = new Set<string>();
  return l.map(s => {
    let t = s
      .normalize('NFKD')
      .replace(/[^A-Za-z0-9]+/g, ' ')
      .trim()
      .split(' ')
      .filter(Boolean)
      .map(w => w[0]!.toUpperCase() + w.slice(1))
      .join('');
    if (!t || /^\d/.test(t) || TAKEN.has(t)) t = 'Ui' + t;
    let k = t;
    for (let i = 2; had.has(k) || had.has(k + 'Bar') || (k.endsWith('Bar') && had.has(k.slice(0, -3))); i++) {
      k = t + i;
    }
    had.add(k);
    return k;
  });
}

/** The .tres. Every piece is a type variation with its own name; the first of each kind is what the controls use by themselves. */
export function theme(parts: readonly Part[], images: readonly string[]): string {
  const subs: string[] = [];
  const out: string[] = [];
  const names = typeNames(parts.map(p => p.name));
  const first = new Set<string>();

  parts.forEach((p, i) => {
    const u = p.ui;
    const k = (v: number) => Math.round(v * p.scale);
    const kind = STATES[u.kind];
    const made = new Map<string, string>();
    const steps = (l: [number, number][], dx = 0, dy = 0) => {
      if (l.length < 2) return '';
      return `metadata/jada_steps = PackedVector2Array(${l.map(([x, y]) => `${x + dx}, ${y + dy}`).join(', ')})\nmetadata/jada_fps = ${n(u.wobble?.fps ?? 8)}\n`;
    };
    const own = (s: string): string | undefined => {
      for (let c: string | undefined = s; c; c = kind.find(x => x.name === c)?.like) {
        if (p.states[c]) return c;
      }
      return undefined;
    };
    const sub = (s: string, whole: boolean, track = false): string | undefined => {
      const o = own(s);
      if (!o) return undefined;
      const had = made.get(o);
      if (had) return had;
      const id = `${names[i]}_${o.replace(/\W/g, '_')}`;
      const { at, box } = p.states[o]!;
      const [x, y] = at[0]!;
      made.set(o, id);
      if (whole) {
        subs.push(
          `[sub_resource type="AtlasTexture" id="${id}"]\natlas = ExtResource("${p.image + 1}")\nregion = Rect2(${x + box[0]}, ${y + box[1]}, ${box[2]}, ${box[3]})\n${steps(at, box[0], box[1])}`,
        );
      } else {
        const c = u.cut.map(k);
        const r = track ? [0, Math.floor(p.h / 2), 0, Math.ceil(p.h / 2)] : u.room.map(k);
        const side = ['left', 'top', 'right', 'bottom'];
        subs.push(
          `[sub_resource type="StyleBoxTexture" id="${id}"]\n${side.map((s, j) => `content_margin_${s} = ${n(r[j]!)}\n`).join('')}texture = ExtResource("${p.image + 1}")\n${side.map((s, j) => `texture_margin_${s} = ${n(c[j]!)}\n`).join('')}axis_stretch_horizontal = ${FOLD[u.x]}\naxis_stretch_vertical = ${FOLD[u.y]}\n${u.hollow ? 'draw_center = false\n' : ''}region_rect = Rect2(${x}, ${y}, ${p.w}, ${p.h})\n${steps(at)}`,
        );
      }
      return id;
    };
    const set = (type: string, base: string, l: [string, string, string | undefined][]) => {
      const all = l.filter((x): x is [string, string, string] => !!x[2]);
      if (!all.length) return;
      if (!first.has(base)) {
        first.add(base);
        for (const [g, key, id] of all) out.push(`${base}/${g}/${key} = SubResource("${id}")`);
      }
      out.push(`${type}/base_type = &"${base}"`);
      for (const [g, key, id] of all) out.push(`${type}/${g}/${key} = SubResource("${id}")`);
    };
    const t = names[i]!;

    if (u.kind === 'window') {
      const b = sub('normal', false);
      set(t, 'PanelContainer', [['styles', 'panel', b]]);
      if (!first.has('Panel') && b) {
        first.add('Panel');
        out.push(`Panel/styles/panel = SubResource("${b}")`);
      }
    } else if (u.kind === 'button') {
      let e = sub('focused', false);
      if (!e) {
        e = t + '_no_focus';
        subs.push(`[sub_resource type="StyleBoxEmpty" id="${e}"]\n`);
      }
      set(t, 'Button', [
        ...['normal', 'hover', 'pressed', 'disabled'].map(s => ['styles', s, sub(s, false)] as [string, string, string | undefined]),
        ['styles', 'focus', e],
      ]);
    } else if (u.kind === 'bar') {
      set(t, 'ProgressBar', [
        ['styles', 'background', sub('background', false)],
        ['styles', 'fill', sub('filled', false)],
      ]);
    } else if (u.kind === 'slider') {
      const f = sub('filled', false, true);
      const g = sub('handle', true);
      set(t, 'HSlider', [
        ['styles', 'slider', sub('track', false, true)],
        ['styles', 'grabber_area', f],
        ['styles', 'grabber_area_highlight', f],
        ['icons', 'grabber', g],
        ['icons', 'grabber_highlight', sub('handle hover', true)],
        ['icons', 'grabber_disabled', g],
      ]);
    } else if (u.kind === 'tick') {
      set(t, 'CheckBox', [
        ['icons', 'unchecked', sub('off', true)],
        ['icons', 'checked', sub('on', true)],
        ['icons', 'unchecked_disabled', sub('off disabled', true)],
        ['icons', 'checked_disabled', sub('on disabled', true)],
      ]);
    } else if (u.kind === 'tab') {
      for (const [name, base] of [[t, 'TabContainer'], [t + 'Bar', 'TabBar']] as const) {
        set(name, base, [
          ['styles', 'tab_selected', sub('chosen', false)],
          ['styles', 'tab_unselected', sub('other', false)],
          ['styles', 'tab_hovered', sub('hover', false)],
          ['styles', 'tab_disabled', sub('disabled', false)],
        ]);
      }
    } else {
      const s = sub('normal', true);
      if (s) out.push(`Icons/icons/${t} = SubResource("${s}")`);
    }
  });

  return `[gd_resource type="Theme" format=3]\n\n${images.map((f, i) => `[ext_resource type="Texture2D" path=${q(f)} id="${i + 1}"]\n`).join('')}\n${subs.map(s => s + '\n').join('')}[resource]\n${out.sort().join('\n')}\n`;
}

/** All pieces in one picture. */
export function atlas(
  l: readonly { name: string; doc: Doc }[],
  shared: Palettes,
  variant = '',
): { p: Picture; parts: Part[] } {
  const cells: { p: Picture; put: (x: number, y: number) => void }[] = [];
  const parts: Part[] = [];
  for (const { name, doc: d } of l) {
    const u = d.ui;
    if (!u) continue;
    const o = d.out ?? { scale: 1, smooth: false };
    const part: Part = { name, ui: u, w: 0, h: 0, scale: o.scale, image: 0, states: {} };
    for (const s of STATES[u.kind]) {
      const f = looksLike(d, s.name);
      if (!f || (s.like && f.name?.trim().toLowerCase() !== s.name)) continue;
      const pics = [f, ...(u.wobble ? madeOf(d, f.id) : [])].map(x =>
        sized(compose(d, x.id, shared, { variant }), o.scale, o.smooth),
      );
      const at: [number, number][] = [];
      part.w = pics[0]!.w;
      part.h = pics[0]!.h;
      pics.forEach((p, i) =>
        cells.push({
          p,
          put: (x, y) => {
            at[i] = [x, y];
          },
        }),
      );
      part.states[s.name] = { at, box: boxOf(pics) };
    }
    if (Object.keys(part.states).length) parts.push(part);
  }

  if (!cells.length) throw new Error('Nothing is drawn on these pieces yet.');
  const G = 2;
  const wide = Math.max(
    ...cells.map(c => c.p.w),
    Math.min(4096, Math.ceil(Math.sqrt(cells.reduce((s, c) => s + (c.p.w + G) * (c.p.h + G), 0)) * 1.1)),
  );
  let x = 0;
  let y = 0;
  let row = 0;
  let W = 0;
  const spots: [number, number][] = [];
  for (const c of cells) {
    if (x && x + c.p.w > wide) {
      x = 0;
      y += row + G;
      row = 0;
    }
    spots.push([x, y]);
    c.put(x, y);
    W = Math.max(W, x + c.p.w);
    x += c.p.w + G;
    row = Math.max(row, c.p.h);
  }
  const H = y + row;
  if (H > 16384 || W * H > 2 ** 27) {
    throw new Error('These pieces are too big for one picture. Export fewer at once, or choose a smaller size for them.');
  }
  const out: Picture = { w: W, h: H, px: new Uint8Array(W * H * 4) };
  cells.forEach((c, i) => {
    const [sx, sy] = spots[i]!;
    for (let r = 0; r < c.p.h; r++) {
      out.px.set(c.p.px.subarray(r * c.p.w * 4, (r + 1) * c.p.w * 4), ((sy + r) * W + sx) * 4);
    }
  });
  return { p: out, parts };
}

/** What is drawn in any of some pictures of one size. */
export function boxOf(l: readonly Picture[]): Box {
  const { w, h } = l[0]!;
  let a = w;
  let b = h;
  let c = -1;
  let d = -1;
  for (const p of l) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (p.px[(y * w + x) * 4 + 3]) {
          if (x < a) a = x;
          if (x > c) c = x;
          if (y < b) b = y;
          if (y > d) d = y;
        }
      }
    }
  }
  return c < 0 ? [0, 0, w, h] : [a, b, c - a + 1, d - b + 1];
}

export const WOBBLE_SCRIPT = `class_name JadaWobble
extends Node
## Makes a theme from JADA wobble. Put one of these into the game, for example in an autoload scene, and give it the theme.
## Without one it takes the theme of the project. Everything that uses the theme moves along.

@export var theme: Theme
## Off: everything keeps its first picture.
@export var active := true:
	set(on):
		active = on
		_show(0.0)

var _parts: Array[Dictionary] = []
var _time := 0.0


func _ready() -> void:
	if theme == null:
		theme = ThemeDB.get_project_theme()
	collect()


## Call it again after the theme has changed.
func collect() -> void:
	_parts.clear()
	if theme == null:
		return
	var seen := {}
	for type in theme.get_type_list():
		for what in theme.get_stylebox_list(type):
			_add(theme.get_stylebox(what, type), &"region_rect", seen)
		for what in theme.get_icon_list(type):
			_add(theme.get_icon(what, type), &"region", seen)


func _add(part: Resource, property: StringName, seen: Dictionary) -> void:
	if part == null or seen.has(part) or not part.has_meta(&"jada_steps"):
		return
	seen[part] = true
	_parts.append({
		"part": part, "property": property, "now": 0,
		"steps": part.get_meta(&"jada_steps"), "fps": part.get_meta(&"jada_fps", 8.0),
	})


func _process(delta: float) -> void:
	if active:
		_time += delta
		_show(_time)


func _show(time: float) -> void:
	for p in _parts:
		var steps: PackedVector2Array = p.steps
		var i := int(time * p.fps) % steps.size()
		if i != p.now:
			p.now = i
			var rect: Rect2 = p.part.get(p.property)
			rect.position = steps[i]
			p.part.set(p.property, rect)
`;
