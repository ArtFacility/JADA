// One evening with JADA, only with the mouse and the keyboard: a project, its colours, a frog that walks, moss with heights, a window for the text,
// all marked ready, pulled by an agent's tool and loaded by Godot.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { godot, inGodot } from './godot.mjs';
const script = resolve(import.meta.dirname, '../jada.mjs');
export default async t => {
  const st = t.st, run = (...a) => new Promise(done => execFile(process.execPath, [script, ...a], { cwd: t.dir, env: { ...process.env, JADA_URL: t.base } }, (e, out, err) => done({ code: e?.code ?? 0, out: out + err }))), colour = n => t.click(n, '.right .swatches button'), size = async n => { await t.fill('Size in pixels', String(n)); await t.key('Enter'); }, opened = n => t.until(() => st(n => jada.file.v.item?.name === n && jada.ed.v.open && !!document.querySelector('.stage canvas'), n)), ring = (cx, cy, rx, ry, to = Math.PI * 2) => Array.from({ length: 33 }, (_, i) => [cx + rx * Math.cos(i * to / 32), cy + ry * Math.sin(i * to / 32)]);
  const start = async (name, w, h, more = async () => {}) => { await t.room('Library'); await t.click('New drawing…'); await t.fill('Name', name); await more(); if (w) { await t.fill('Width', String(w)); await t.fill('Height', String(h)); } await t.click('Start drawing'); t.ok(await opened(name), `${name}: started`); await t.sleep(200); }, ready = async name => { await t.state('Saved'); await t.click('Mark ready for the games'); await t.click('Mark ready'); t.ok(await t.until(() => t.count('[aria-label="Ready for the games"]')), `${name}: ready for the game`); };
  // A project and its colours
  await t.click('Project'); await t.click('New project…'); await t.page.keyboard.type('Fen'); await t.key('Enter'); await t.room('Palettes'); await t.click('New palette…'); await t.sleep(80); await t.fill('Name of the palette', 'Fen colours'); await t.click('Make it'); await t.until(async () => (await t.text('.library')).includes('skin shadow')); await t.click('green', '.swatches button'); await t.fill('Name of the colour', 'frog'); await t.key('Enter'); await t.fill('Colour as hex', '#3f9f4f'); await t.key('Enter'); const pal = await t.until(() => st(() => Object.entries(jada.shared.v.pals).find(([, p]) => p.slots.some(s => s.name === 'frog' && s.c === '#3f9f4f'))?.[0])); t.ok(pal, 'a palette for the project');
  // The frog: outlines on an anchor layer, colours under them
  await start('Frog', 400, 300); t.ok(await st(p => jada.ed.v.doc.layers[0].pal === p && jada.file.v.item.project === 'Fen', pal), 'it uses the colours of the project by itself'); await t.key('n'); await t.click('Anchor: fills respect the outlines on this layer'); await t.key('b'); await size(7); await colour('ink'); await t.stroke(ring(200, 150, 90, 60)); await t.stroke(ring(165, 85, 18, 18)); await t.stroke(ring(235, 85, 18, 18)); await t.stroke([[160, 165], [180, 178], [220, 178], [240, 165]]);
  await t.click('Layer 1', '.layers button'); await colour('frog'); await t.key('f'); for (const p of [[200, 130], [165, 85], [235, 85]]) await t.tap(...p); await t.until(() => st(() => !jada.filling.v.busy)); const [frog, eye, out] = [await t.px(200, 130), await t.px(165, 85), await t.px(20, 20)]; t.ok(frog > 0 && eye === frog && out === 0, 'filled under the outlines, and nothing runs out', [frog, eye, out]); await t.shot('person-frog');
  // It walks: legs on a layer of their own, four pictures in quick mode
  await t.click('Layer 2', '.layers button'); await t.key('n'); await t.key('b'); await size(14); await t.key('q'); for (const [i, d] of [0, 25, 0, -25].entries()) { if (i) await t.key('w'); await t.stroke([[160, 200], [160 + d, 265]]); await t.stroke([[240, 200], [240 - d, 265]]); } await t.key('2'); await t.key('s'); await t.sleep(700); t.ok(await st(() => jada.play.v.on), 'it plays'); await t.shot('person-walk'); await t.key('s'); await t.key('q'); const walk = await st(() => { const d = jada.ed.v.doc; return [d.frames.length, d.frames.at(-1).hold, ...d.layers.map(l => new Set(d.frames.map(f => l.cels[f.id])).size)]; }); t.ok(walk.join() === '4,2,1,1,4', 'four frames: one body, four pairs of legs, the last one longer', walk);
  await t.click('Frame 1', '.fr'); await t.page.keyboard.down('Shift'); await t.click('Frame 4', '.fr'); await t.page.keyboard.up('Shift'); await t.click('Clip…'); await t.sleep(120); await t.key('a', 'Control'); await t.page.keyboard.type('walk'); await t.key('Enter'); await t.sleep(100); t.ok(await st(() => jada.ed.v.doc.clips.map(c => c.name).join()) === 'walk', 'the clip has a name'); await ready('Frog');
  // Moss that repeats, and its heights
  await start('Moss', 128, 128, () => t.click('A texture that repeats', 'label')); await t.key('b'); await size(40); await colour('frog'); await t.stroke([[-10, 40], [138, 40]], { steps: 6 }); await t.stroke([[-10, 100], [138, 100]], { steps: 6 }); await t.click('Heights'); await t.click('Where something is painted'); await t.sleep(300); await size(40); await t.click('Higher'); await t.stroke([[30, 40], [90, 40]]); const high = await t.px(60, 40); t.ok(high > 112, 'raised with the brush', high); await t.shot('person-heights'); await ready('Moss');
  // A window
  await start('Story box', 0, 0, async () => { await t.click('Game UI'); await t.page.select('[aria-label="What it is for"]', 'window'); }); await t.key('S', 'Shift'); await t.page.waitForSelector('.dialog .preview canvas'); await t.click('Draw it'); await t.click('3', '[aria-label="Pictures of the wobble"] button'); await t.click('Make the frames'); const grip = await t.box('.pull'); await t.drag(grip.x + 8, grip.y + 8, grip.x + 60, grip.y + 30); await t.sleep(150); await t.shot('person-box'); await ready('Story box');
  await t.room('Library'); await t.until(() => st(() => [...document.querySelectorAll('.card img')].filter(i => i.complete && i.naturalWidth).length === 3)); await t.shot('person-library');
  // Into the game
  const pulls = [await run('pull', 'Fen/Frog', 'game/art', '--godot'), await run('pull', 'fen/moss', 'game/art'), await run('pull', 'fen', 'game/ui', '--ui')]; t.ok(pulls.every(r => r.code === 0), 'everything is pulled', pulls); t.ok(pulls[1].out.includes('moss.png') && pulls[1].out.includes('moss_height.png'), 'the texture comes with its heights', pulls[1]);
  const look = `func tex(path: String) -> ImageTexture:
\tvar t := ImageTexture.create_from_image(Image.load_from_file(path))
\tt.take_over_path(path)
\treturn t
func run() -> void:
\tvar keep := [tex("res://art/frog.png"), tex("res://ui/story_box.png")]
\tvar s: SpriteFrames = load("res://art/frog.tres")
\tvar body := []
\tfor i in s.get_frame_count("walk"):
\t\tbody.append(s.get_frame_texture("walk", i).get_image().get_pixel(200, 130).to_html(false))
\tprint("= walk ", s.get_frame_count("walk"), " ", s.get_frame_duration("walk", 3), " ", ",".join(body))
\tvar a := AnimatedSprite2D.new()
\ta.sprite_frames = s
\troot.add_child(a)
\ta.play("walk")
\tvar seen := {}
\tfor i in 90:
\t\tawait process_frame
\t\tseen[a.frame] = true
\t\tOS.delay_msec(12)
\tprint("= frames ", seen.size())
\tvar moss := Image.load_from_file("res://art/moss.png")
\tvar high := Image.load_from_file("res://art/moss_height.png")
\tprint("= moss ", moss.get_size(), " ", moss.get_pixel(0, 40).to_html(false), " ", moss.get_pixel(127, 40).to_html(false), " ", high.get_size(), " ", high.get_pixel(60, 40).r > high.get_pixel(60, 100).r)
\tvar theme: Theme = load("res://ui/fen_ui.tres")
\tvar w: Node = load("res://ui/jada_wobble.gd").new()
\tw.theme = theme
\troot.add_child(w)
\tprint("= box ", theme.get_type_variation_base("StoryBox"), " ", theme.get_stylebox("panel", "StoryBox") is StyleBoxTexture, " ", w._parts.size())
`;
  if (!godot) t.log('Godot was not found, so the game was not tried'); else { const o = await inGodot(join(t.dir, 'game'), look); t.log('Godot says: ' + o.lines.join(' | ')); t.ok(o.lines[0] === 'walk 4 2.0 3f9f4f,3f9f4f,3f9f4f,3f9f4f' && o.lines[1] === 'frames 4', 'the frog walks in Godot, in the colours of the project', o); t.ok(o.lines[2] === 'moss (128, 128) 3f9f4f 3f9f4f (128, 128) true', 'moss that repeats, and its heights', o.lines[2]); t.ok(o.lines[3] === 'box PanelContainer true 1' && !o.errors.length, 'the window is in the theme and wobbles', [o.lines[3], o.errors]); }
  // The frog gets another green, once, in the palette
  await t.room('Palettes'); await t.click('frog', '.swatches button'); await t.fill('Colour as hex', '#2f8fbf'); await t.key('Enter'); await t.until(() => st(p => jada.shared.v.pals[p].slots.some(s => s.c === '#2f8fbf'), pal)); await t.sleep(500); const again = await run('pull', 'Fen/Frog', 'game/art', '--godot', '--force'), moss = await run('pull', 'Fen/Moss', 'game/art', '--force'); if (godot) { const o = await inGodot(join(t.dir, 'game'), look); t.ok(again.code === 0 && moss.code === 0 && o.lines[0] === 'walk 4 2.0 2f8fbf,2f8fbf,2f8fbf,2f8fbf' && o.lines[2].includes('2f8fbf 2f8fbf'), 'one colour changed in the palette changes it in every frame and drawing', [o.lines, again, moss]); }
  t.ok(readFileSync(join(t.dir, 'game/art/frog.json'), 'utf8').includes('"walk"'), 'and the sheet knows the walk');
};
