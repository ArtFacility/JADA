// Pieces of game UI: states, guides, the preview at any size, rough shapes, the wobble, and a theme that works in Godot.
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { godot, inGodot } from './godot.mjs';
const script = resolve(import.meta.dirname, '../jada.mjs');
export default async t => {
  const st = t.st, ui = () => st(() => jada.ed.v.doc.ui), seen = () => st(() => ({ ...jada.seen })), names = () => st(() => jada.ed.v.doc.frames.map(f => f.name ?? (f.of ? '~' : '')).join()), P = '.showing .thing';
  const make = async (kind, name, project = 'Tale') => { await t.room('Library'); await t.click('New drawing…'); await t.click('Game UI'); await t.click('Drawn'); await t.page.select('[aria-label="What it is for"]', kind); await t.fill('Name', name); await t.fill('Project of the drawing', project); await t.page.select('[aria-label="Colours of the drawing"]', 'own'); await t.click('Start drawing'); await t.until(() => st(n => jada.ed.v.open && jada.file.v.item?.name === n, name), 6000); await t.page.waitForSelector(P); };
  const shape = async (o = {}) => { await t.key('S', 'Shift'); await t.page.waitForSelector('.dialog .preview canvas'); if (o.shape) await t.click(o.shape); if (o.shot) await t.shot(o.shot); await t.click('Draw it'); };
  const mid = async (dx = 0, dy = 0) => { const b = await t.box(P + ' canvas'); return [b.x + b.width / 2 + dx, b.y + b.height / 2 + dy]; };
  // A window
  await make('window', 'Main window'); t.ok(await names() === 'normal' && (await ui()).kind === 'window' && await st(() => jada.ed.v.doc.w === 480 && jada.ed.v.doc.h === 360), 'a piece of UI starts with its size, state and guides', await ui()); await shape({ shot: 'ui-shape' }); const cut = (await ui()).cut; t.ok(cut.every(n => n > 10 && n < 150) && Object.keys(await t.count1()).length === 2, 'a rough rectangle to start with, and guides that fit', cut);
  await t.key('U', 'Shift'); await t.stroke([[cut[0], 200], [cut[0] + 25, 200]]); t.ok((await ui()).cut[0] === cut[0] + 25 && (await ui()).room[0] === cut[0], 'guides are dragged on the canvas', await ui()); await t.click('Where the text goes'); await t.stroke([[200, 360 - cut[3]], [200, 360 - cut[3] - 12]]); t.ok((await ui()).room[3] === cut[3] + 12 && (await ui()).cut[3] === cut[3], 'those for the text on their own'); await t.shot('ui-guides'); await t.key('z', 'Control'); await t.key('z', 'Control'); t.ok((await ui()).cut[0] === cut[0], 'one step of undo each');
  await t.until(async () => (await seen()).w === 480); const h0 = await t.box('.pull'); await t.drag(h0.x + 8, h0.y + 8, h0.x + 48, h0.y - 42); await t.until(async () => (await seen()).w !== 480); let s = await seen(); t.ok(s.w === 560 && s.h === 260, 'the preview is dragged to any size', s); await t.fill('Text to try', 'Hello there'); await t.key('Enter'); t.ok((await t.text('.words')) === 'Hello there', 'with a text of my own');
  // Both parts at the side get as wide as one likes
  const wide = s => st(s => document.querySelector(s).offsetWidth, s), pullEdge = async (name, by) => { const b = await t.box(`[aria-label="${name}"]`); await t.drag(b.x + b.width / 2, b.y + 300, b.x + b.width / 2 + by, b.y + 300); }, [p0, r0, c0] = [await wide('.piece'), await wide('.right'), await wide('.stage')];
  await pullEdge('Width of the preview', -250); t.ok(await wide('.piece') === p0 + 250 && await wide('.right') === r0 && await wide('.stage') === c0 - 250, 'the preview is dragged wider, and the canvas gives way', [await wide('.piece'), await wide('.right'), await wide('.stage')]); await pullEdge('Width of the side', -120); t.ok(await wide('.right') === r0 + 120 && await wide('.piece') === p0 + 250, 'and so is the side', [await wide('.right'), await wide('.piece')]); await t.shot('ui-wide');
  await pullEdge('Width of the preview', -1500); t.ok(await wide('.stage') === 200, 'the canvas keeps some room', await wide('.stage')); await t.shot('ui-widest'); await t.page.setViewport({ width: 1190, height: 800 }); await t.sleep(150); t.ok(await st(() => document.querySelector('.right').getBoundingClientRect().right <= innerWidth && document.querySelector('.stage').offsetWidth >= 200), 'also in a smaller window', [await wide('.stage'), await wide('.piece'), await wide('.right')]); await t.page.setViewport({ width: 1600, height: 950 }); await t.sleep(150);
  await t.page.focus('[aria-label="Width of the side"]'); await t.key('ArrowRight'); t.ok(await wide('.right') === r0 + 100, 'with the arrow keys too', await wide('.right')); await t.page.reload({ waitUntil: 'networkidle0' }); await t.until(() => st(() => jada.ed.v.open && !!document.querySelector('.right'))); t.ok(await wide('.right') === r0 + 100, 'they stay that way', await wide('.right'));
  for (const n of ['Width of the side', 'Width of the preview']) { const b = await t.box(`[aria-label="${n}"]`); await t.page.mouse.click(b.x + b.width / 2, b.y + 300, { count: 2 }); await t.sleep(60); } t.ok(await wide('.right') === r0 && await wide('.piece') === p0, 'a double click gives the first width back', [await wide('.right'), await wide('.piece')]);
  // It follows a stroke that is not finished
  await t.key('b'); await t.options({ size: 20, smooth: 0 }); await st(() => jada.ed.set({ slot: 7 })); const red = () => st(() => { const c = document.querySelector('.showing canvas'), p = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < p.length; i += 4) if (p[i] === 0xa8 && p[i + 1] === 0x43) n++; return n; }), [ax, ay] = await t.on(150, 180), [bx, by] = await t.on(320, 180); await t.page.mouse.move(ax, ay); await t.page.mouse.down(); await t.page.mouse.move(bx, by, { steps: 6 }); await t.until(async () => (await red()) > 500, 2000); const live = await red(); t.ok(live > 500 && await st(() => jada.history.now.doc === jada.ed.v.doc && !jada.ed.v.doc.cels.values().next().value.get(0).includes(7)), 'the preview follows a stroke while it is drawn', live); await t.page.mouse.up(); await t.key('z', 'Control'); await t.until(async () => (await red()) === 0, 2000); t.ok(await red() === 0, 'and undo');
  // Wobble
  await t.click('3', '[aria-label="Pictures of the wobble"] button'); t.ok(await names() === 'normal' && await t.until(async () => (await seen()).step === 2, 2000), 'the preview wobbles before any frame is made'); await t.click('Make the frames'); t.ok(await names() === 'normal,~,~', 'the wobble becomes frames', await names()); const slots = await st(() => jada.ed.v.doc.frames.map(f => [...new Set([...jada.ed.v.doc.cels.get(jada.ed.v.doc.layers[0].cels[f.id]).values()].flatMap(t => [...new Set(t)]))].sort().join())); t.ok(slots.every(x => x === '0,1,5'), 'with the same slots only', slots); await t.shot('ui-wobble'); t.ok(await st(() => { const p = document.querySelector('.right').getBoundingClientRect(); return [...document.querySelectorAll('.right .mono, .right input, .right select, .right button')].every(e => e.getBoundingClientRect().right <= p.right + 0.5); }), 'nothing at the side is cut off');
  const frame = i => st(i => jada.ed.set({ frame: jada.ed.v.doc.frames[i].id }), i), has = (i, n) => st((i, n) => [...jada.ed.v.doc.cels.get(jada.ed.v.doc.layers[0].cels[jada.ed.v.doc.frames[i].id]).values()].some(t => t.includes(n)), i, n); await frame(1); await t.stroke([[200, 100], [260, 100]]); await frame(0); await st(() => jada.ed.set({ slot: 9 })); await t.stroke([[200, 200], [260, 200]]); await t.click('Make the frames'); t.ok(await has(1, 7) && !await has(1, 9) && await has(2, 9), 'made again, the frame corrected by hand stays'); await t.click('All new'); t.ok(!await has(1, 7) && await has(1, 9), 'unless asked'); await t.state('Saved');
  // A button
  await make('button', 'Start button'); t.ok(await names() === 'normal,hover,pressed,disabled,focused', 'a button has five states', await names()); await shape(); await t.click('Hover', '.pstates button'); await t.click('Start from "normal"'); await st(() => jada.ed.set({ slot: 7 })); await t.key('f'); await t.options({ look: 'layer', gap: 0, over: 0 }); await t.tap(180, 70); await t.until(async () => ((await t.count1())[7] ?? 0) > 1000, 3000);
  await t.click('Pressed', '.pstates button'); await t.click('Start from "normal"'); await st(() => jada.ed.set({ slot: 9 })); await t.tap(180, 70); await t.until(async () => ((await t.count1())[9] ?? 0) > 1000, 3000); await t.shot('ui-states');
  const state = async (x, what) => t.ok(await t.until(async () => (await seen()).state === x, 1500), what, (await seen()).state); await t.page.mouse.move(700, 500); await state('normal', 'the preview shows the button'); await t.page.mouse.move(...await mid()); await state('hover', 'hovered under the mouse'); await t.page.mouse.down(); await state('pressed focused', 'pressed'); await t.page.mouse.up(); await state('hover focused', 'and focused after that'); await t.click('Disabled', '.piece label'); await state('disabled', 'or disabled'); await t.click('Disabled', '.piece label');
  await t.click('2', '[aria-label="Pictures of the wobble"] button'); await t.click('Make the frames'); t.ok(await names() === 'normal,~,hover,~,pressed,~,disabled,focused', 'every drawn state wobbles', await names()); await t.state('Saved'); const sid = await st(() => jada.file.v.item.id);
  // The other kinds
  await make('tick', 'Tick'); await shape(); await t.click('On', '.pstates button'); await t.click('Start from "off"'); await t.key('b'); await st(() => jada.ed.set({ slot: 7 })); await t.stroke([[30, 50], [45, 65], [70, 25]]); await state('off', 'a tick box'); await t.page.mouse.click(...await mid()); await state('on', 'is ticked by a click'); await t.state('Saved');
  await make('slider', 'Volume'); await shape({ shape: 'Underline' }); await t.click('Filled', '.pstates button'); await shape({ shape: 'Scribbled filling' }); await t.click('Handle', '.pstates button'); await t.key('o'); await t.options({ shape: 'ellipse', body: 'fill' }); await t.stroke([[200, 10], [260, 70]]); await t.page.mouse.move(...await mid()); await state('handle hover', 'a slider'); { const [x, y] = await mid(); await t.drag(x, y, x - 60, y); } await t.shot('ui-slider'); await t.state('Saved');
  await make('bar', 'Health'); await shape(); await t.click('Filled', '.pstates button'); await shape({ shape: 'Scribbled filling' }); await state('filled', 'a bar'); await t.state('Saved'); await make('tab', 'Page'); await shape(); await t.page.mouse.click(...await mid()); await state('other chosen other', 'tabs'); await t.state('Saved');
  // Pixel art, too
  await t.room('Library'); await t.click('New drawing…'); await t.click('Game UI'); await t.click('In pixels'); await t.page.select('[aria-label="What it is for"]', 'window'); await t.fill('Name', 'Pixel box'); await t.fill('Project of the drawing', 'Tiny'); await t.click('Start drawing'); await t.until(() => st(() => jada.file.v.item?.name === 'Pixel box')); await shape(); await t.page.select('[aria-label="Across"]', 'fit'); await t.click('3', '[aria-label="Pictures of the wobble"] button'); await t.click('Make the frames'); t.ok((await ui()).wobble.strength === 1 && await names() === 'normal,~,~', 'it works for pixel art'); await t.sleep(200); await t.shot('ui-pixel'); await t.state('Saved');
  for (const w of [1190, 1920]) { await t.page.setViewport({ width: w, height: 800 }); await t.sleep(250); await t.shot('ui-' + w); } await t.page.setViewport({ width: 1600, height: 950 });
  // Export: all pieces of the project in one theme
  await t.room('Library'); await t.click('Start button', '.face'); await t.until(() => st(() => jada.file.v.item?.name === 'Start button' && jada.ed.v.open), 6000); await st(() => { window.got = null; const c = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { const n = this.download, u = this.href; HTMLAnchorElement.prototype.click = c; void fetch(u).then(r => r.arrayBuffer()).then(b => { window.got = [n, [...new Uint8Array(b)]]; }); }; });
  await t.key('S', 'Control', 'Shift'); await t.page.waitForSelector('.preview canvas'); await t.shot('ui-export'); t.ok(await st(() => [...document.querySelectorAll('.dialog button')].every(b => { const d = b.closest('.dialog').getBoundingClientRect(), r = b.getBoundingClientRect(); return r.right <= d.right && r.left >= d.left; })), 'every button of the export fits into the dialog'); await t.click('Save as ZIP'); await t.until(() => st(() => !!window.got), 15000); const [zip, b] = await st(() => window.got), v = Buffer.from(b), out = {}; for (let i = 0; v.readUInt32LE(i) === 0x04034b50;) { const k = v.readUInt16LE(i + 26), s = v.readUInt32LE(i + 18); out[v.subarray(i + 30, i + 30 + k).toString()] = v.subarray(i + 30 + k, i + 30 + k + s); i += 30 + k + s; }
  t.ok(zip === 'tale_ui.zip' && Object.keys(out).join() === 'tale_ui.png,tale_ui.tres,jada_wobble.gd', 'one picture, one theme, one script', [zip, Object.keys(out)]); const dir = join(t.dir, 'game'); mkdirSync(join(dir, 'app'), { recursive: true }); for (const [n, b] of Object.entries(out)) writeFileSync(join(dir, 'app', n), b);
  // The same through the agents' tool, from the finished copies
  for (const i of (await t.api('api/library')).items.filter(i => i.project === 'Tale')) await t.api(`api/items/${i.id}/ready`, { method: 'PUT', body: '{"on":true}' }); const run = (...a) => new Promise(done => execFile(process.execPath, [script, ...a], { cwd: t.dir, env: { ...process.env, JADA_URL: t.base } }, (e, out, err) => done({ code: e?.code ?? 0, out: out + err }))), r = await run('pull', 'Tale', 'game/pull', '--ui'), one = await run('pull', sid, 'game/one', '--godot'); t.ok(r.code === 0 && r.out.includes('tale_ui.tres') && r.out.includes('jada_wobble.gd') && one.code === 0 && one.out.includes('start_button_ui.tres'), 'jada pull --ui brings a theme, too', [r, one]);
  const sizes = [[200, 160], [480, 360], [777, 301]], main = (await t.api('api/library')).items.find(i => i.name === 'Main window').id;
  if (!godot) t.log('Godot was not found, so the theme was not tried'); else { const o = await inGodot(dir, `func stage(w: int, h: int) -> SubViewport:
\tvar v := SubViewport.new()
\tv.size = Vector2i(w, h)
\tv.transparent_bg = true
\tv.render_target_update_mode = SubViewport.UPDATE_ALWAYS
\tv.canvas_item_default_texture_filter = Viewport.DEFAULT_CANVAS_ITEM_TEXTURE_FILTER_NEAREST
\troot.add_child(v)
\treturn v
func load_theme(path: String) -> Theme:
\tfor f in DirAccess.get_files_at(path.get_base_dir()):
\t\tif f.ends_with(".png"):
\t\t\tvar t := ImageTexture.create_from_image(Image.load_from_file(path.get_base_dir() + "/" + f))
\t\t\tt.take_over_path(path.get_base_dir() + "/" + f)
\t\t\tkeep.append(t)
\treturn load(path)
var keep := []
func run() -> void:
\tfor at in ["app/tale_ui", "pull/tale_ui"]:
\t\tvar theme := load_theme("res://" + at + ".tres")
\t\tvar wob: Node = load("res://" + at.get_base_dir() + "/jada_wobble.gd").new()
\t\twob.theme = theme
\t\twob.active = false
\t\troot.add_child(wob)
\t\tfor step in 3:
\t\t\twob._show(step / 8.0 + 0.01)
\t\t\tfor s in [${sizes.map(([w, h]) => `Vector2i(${w}, ${h})`).join(', ')}]:
\t\t\t\tvar v := stage(s.x, s.y)
\t\t\t\tvar p := PanelContainer.new()
\t\t\t\tp.theme = theme
\t\t\t\tp.size = s
\t\t\t\tv.add_child(p)
\t\t\t\tfor i in 3: await process_frame
\t\t\t\tv.get_texture().get_image().save_png("res://%s_%d_%d.png" % [at.get_base_dir(), step, s.x])
\t\t\t\tv.queue_free()
\t\twob._show(0.0)
\t\tvar v := stage(300, 140)
\t\tvar b := Button.new()
\t\tb.theme = theme
\t\tb.text = "Start"
\t\tb.size = Vector2(300, 140)
\t\tb.focus_mode = Control.FOCUS_NONE
\t\tvar hits := [0]
\t\tb.pressed.connect(func(): hits[0] += 1)
\t\tv.add_child(b)
\t\tvar seen := []
\t\tfor what in ["none", "move", "down", "up"]:
\t\t\tvar e: InputEventMouse
\t\t\tif what == "down" or what == "up":
\t\t\t\te = InputEventMouseButton.new()
\t\t\t\te.button_index = MOUSE_BUTTON_LEFT
\t\t\t\te.pressed = what == "down"
\t\t\telse: e = InputEventMouseMotion.new()
\t\t\te.position = Vector2(150, 110)
\t\t\tif what != "none": v.push_input(e)
\t\t\tfor i in 3: await process_frame
\t\t\tseen.append(v.get_texture().get_image().get_pixel(150, 110).to_html(false))
\t\tprint("= button ", ",".join(seen), " pressed ", hits[0])
\t\tprint("= theme ", theme.get_type_variation_base("MainWindow"), " ", theme.get_type_variation_base("StartButton"), " ", theme.get_icon("checked", "CheckBox").get_size().x > 20, " ", theme.get_stylebox("fill", "ProgressBar") is StyleBoxTexture, " ", theme.get_icon("grabber", "HSlider").get_size(), " ", theme.get_stylebox("tab_selected", "TabContainer") is StyleBoxTexture, " ", wob._parts.size())
\t\twob.active = true
\t\tvar rects := {}
\t\tfor i in 60:
\t\t\tawait process_frame
\t\t\trects[theme.get_stylebox("panel", "PanelContainer").region_rect.position] = true
\t\t\tOS.delay_msec(12)
\t\tprint("= moves through ", rects.size())
`, [], { window: true }), k = Object.groupBy(o.lines, l => l.split(' ')[0]); t.log('Godot says: ' + o.lines.join(' | '));
    for (const [i, at] of ['from the app', 'from jada pull'].entries()) { const all = []; for (const step of [0, 1, 2]) for (const [w] of sizes) all.push(await st(async (id, step, png) => { const { doc } = await jada.fetchDoc(id); return jada.pieceCheck(doc, doc.frames[step].id, png); }, main, step, readFileSync(join(dir, `${i ? 'pull' : 'app'}_${step}_${w}.png`), 'base64'))); t.log(`${all.reduce((n, a) => n + a.pixels, 0)} pixels compared, ${all.reduce((n, a) => n + a.edge, 0)} differ on a border between two pixels`); t.ok(all.every(a => !a.wrong && a.edge < a.pixels / 1000), `a window at three sizes, three steps each, looks in Godot like in the preview (${at})`, all); t.ok(k.button?.[i] === 'button f2ede6,a8433e,f4c152,a8433e pressed 1' || /^button (\w{6}),(\w{6}),(\w{6}),\2 pressed 1$/.test(k.button?.[i] ?? '') && new Set(k.button[i].slice(7, 27).split(',')).size === 3, `the button shows its states and can be pressed (${at})`, k.button?.[i]); t.ok(/^theme PanelContainer Button true true \(\d+\.0, \d+\.0\) true 4$/.test(k.theme?.[i] ?? ''), `all other pieces are in the theme (${at})`, k.theme?.[i]); t.ok(k.moves?.[i] === 'moves through 3', `the script wobbles (${at})`, k.moves?.[i]); } t.ok(!o.errors.length, 'Godot has nothing to complain about', o.errors.slice(0, 5)); try { writeFileSync(join(t.shots, 'ui-godot.png'), readFileSync(join(dir, 'app_1_777.png'))); } catch { /* the checks above say why */ } }
};
