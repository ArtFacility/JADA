// The agents' way into JADA: list and fetch finished art, hand pictures in, and ask for new ones. See `jada help`.
// It talks to JADA_URL, to port 8109 of this computer if this is the server, or to that port of JADA_HOST through ssh.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, join } from 'node:path';

const HELP = `jada list [--project P] [--tag T] [--kind drawing|palette|reference] [--json] [words]
jada pull <project/name or id> <folder> [--sheet | --godot] [--variant V] [--force]
jada pull <project> <folder> --ui [--variant V] [--force]
jada palette <project/name or id> [--variant V] [--json]
jada push <file.png> --project P [--name N] [--palette NAME] [--as drawing|reference]
jada push <file.png> --version-of <project/name or id> [--frame NAME] [--note "..."]
jada todo [--project P] [--json]
jada todo add --project P [--kind K] [--priority low|normal|high] [--size 48x36] [--palette NAME] [--frames front,side,back] [--refs A,B] [--note "..."] "<what>"
jada todo add --file list.json [--project P]

pull     fetches what the user marked ready: a PNG for each named frame, or for every frame if none has a name.
         A drawing that also has heights (a bump map) gives a second, grey PNG for each: moss.png and moss_height.png. A height map that was
         made alone has the plain name. In the JSON of a sheet, "height" is the name of the sheet of heights.
         --sheet makes one picture of all frames, and a JSON file with frames, times, clips and pivot.
         --godot also writes a SpriteFrames file (.tres) beside the sheet, for AnimatedSprite2D: a clip is an animation, and without clips all
         frames are "default".
         A tilemap also brings its tileset: a picture, a JSON with which tile is where, and with --godot a TileSet.
         A piece of game UI with --godot gives a Theme and the script for its wobble. --ui does that for all ready pieces of a project
         together, as <project>_ui.tres.
         It never replaces a different file without --force; then it ends with code 2.
palette  shows the slot numbers, colours and names of a palette, or of the palettes of a drawing.
push     a PNG becomes a drawing if each of its colours is in the palette (or in one of the project), and otherwise a reference
         picture. --version-of suggests it as a new version of a drawing. It waits until the user takes it or says no.
todo     shows what is on the user's list, with the status (open, doing, look, done), the reply, and what to pull.
         A list for --file: [{"name": "Beanie", "note": "...", "size": "48x36", "frames": ["front", "side"], "palette": "hero"}]
         Kinds: drawing, texture, height, animation, pixel, ui, other.
--from   says who asks; otherwise it is the name of this folder.
Agents cannot change or delete anything of the user's.`;
const die = m => { console.error('jada: ' + m); process.exit(1); };
const args = process.argv.slice(2), opt = {}, rest = [], FLAGS = ['json', 'sheet', 'force', 'godot', 'ui'], VALUES = ['project', 'tag', 'kind', 'variant', 'name', 'palette', 'as', 'version-of', 'frame', 'note', 'priority', 'size', 'frames', 'refs', 'file', 'from'];
while (args.length) { const a = args.shift(); if (!a.startsWith('--')) { rest.push(a); continue; } const [k, v] = a.slice(2).split(/=(.*)/s); if (FLAGS.includes(k)) opt[k] = true; else if (VALUES.includes(k)) { opt[k] = v ?? args.shift(); if (opt[k] === undefined) die(`--${k} needs a value`); } else die(`unknown option --${k}`); }
const near = (() => { try { return JSON.parse(readFileSync(new URL('labs/agents.json', import.meta.url), 'utf8')); } catch { return {}; } })(), host = process.env.JADA_HOST ?? near.host;
const local = process.env.JADA_URL ?? (!host ? 'http://127.0.0.1:8109' : hostname() === near.itself ? 'http://127.0.0.1:8109' : ''), cmd = rest.shift(), from = opt.from ?? basename(process.cwd());
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16)), query = o => { const q = Object.entries(o).filter(([, v]) => v).map(([k, v]) => `${k}=${enc(v)}`).join('&'); return q ? '?' + q : ''; };

/** One request. With a body it carries the token: over ssh it is read on the server and never comes here. */
async function call(path, body) {
  let data, bad = '', ok;
  if (local) {
    const file = process.env.JADA_TOKEN_FILE ?? join(homedir(), '.config/jada/agent.token'), headers = {}; if (body) try { headers.Authorization = 'Bearer ' + readFileSync(file, 'utf8').trim(); } catch { die(`handing something in needs the token in ${file}`); }
    try { const r = await fetch(local.replace(/\/$/, '') + '/agent/' + path, body ? { method: 'POST', body, headers } : {}); ok = r.ok; data = Buffer.from(await r.arrayBuffer()); } catch (e) { die(`${local} does not answer (${e.cause?.code ?? e.message})`); }
  } else {
    const curl = `curl -sS --fail-with-body --max-time 300 ${body ? `-K <(printf 'header = "Authorization: Bearer %s"' "$(cat ~/.config/jada/agent.token)") -H "Content-Type: application/octet-stream" --data-binary @- ` : ''}"http://127.0.0.1:8109/agent/${path}"`;
    const r = spawnSync('ssh', ['-C', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, `bash -c '${curl.replaceAll("'", `'\\''`)}'`], { input: body ?? '', maxBuffer: 1 << 30 }); if (r.error) die(r.error.message); ok = !r.status; data = r.stdout; bad = r.stderr.toString().trim();
  }
  if (!ok) { let m = ''; try { m = JSON.parse(data).error; } catch { /* not from JADA */ } die(m || bad || 'the server did not answer'); }
  return data;
}
const json = async (p, b) => JSON.parse((await call(p, b)).toString()), plain = s => String(s ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' '), full = i => plain((i.project ? i.project + '/' : '') + i.name), say = l => console.log(l.filter(Boolean).join('\t')), show = v => console.log(JSON.stringify(v, null, 1));
const at = w => w.split('/').map(enc).join('/'), sum = b => createHash('sha256').update(b).digest('hex'), one = (what, use) => { if (rest.length !== 1) die(`${what} needs ${use}\n\n` + HELP); return rest[0]; };

/** Godot's SpriteFrames, as Godot 4 writes them itself. The picture is named by its file, beside this one, so the folder may move. */
function spriteFrames(s) {
  const q = t => JSON.stringify(plain(t)), LOOP = { once: 0, loop: 1, pingpong: 2 }, clips = s.clips.length ? s.clips : [{ name: 'default', from: 0, to: s.frames.length - 1, fps: s.fps, loop: 'loop' }], used = [...new Set(clips.flatMap(c => s.frames.map((_, i) => i).slice(c.from, c.to + 1)))].sort((a, b) => a - b);
  return `[gd_resource type="SpriteFrames" format=3]\n\n[ext_resource type="Texture2D" path=${q(s.image)} id="1"]\n\n${used.map(i => `[sub_resource type="AtlasTexture" id="frame_${i}"]\natlas = ExtResource("1")\nregion = Rect2(${[s.frames[i].x, s.frames[i].y, s.frames[i].w, s.frames[i].h].join(', ')})\n\n`).join('')}[resource]\nanimations = [${clips.map(c => `{\n"frames": [${s.frames.slice(c.from, c.to + 1).map((f, i) => `{\n"duration": ${f.hold.toFixed(1)},\n"texture": SubResource("frame_${c.from + i}")\n}`).join(', ')}],\n"loop": ${LOOP[c.loop] ?? 1},\n"name": &${q(c.name)},\n"speed": ${(c.fps || s.fps || 12).toFixed(3)}\n}`).join(', ')}]\n`;
}
/** A Theme from sheets of pieces, made by the same code as in the app. */
async function themed(l, files, name) {
  const { theme, WOBBLE_SCRIPT } = await import('../engine/theme.ts'), { STATES } = await import('../engine/piece.ts'), { slug } = await import('../engine/sheet.ts'), stem = slug(plain(name)) || 'game', put = (file, t) => { const b = Buffer.from(t); files.push({ file, b, sum: sum(b) }); };
  const parts = l.map((s, image) => { const states = {}; STATES[s.ui.kind].forEach((st, k) => { const own = s.frames.filter(f => f.of === undefined), f = own.find(f => f.name.trim().toLowerCase() === st.name) ?? (k ? undefined : own[0]); if (!f?.box) return; const all = [f, ...s.frames.filter(x => x.of === s.frames.indexOf(f))], x0 = Math.min(...all.map(x => x.box?.[0] ?? 1e9)), y0 = Math.min(...all.map(x => x.box?.[1] ?? 1e9)); states[st.name] = { at: all.map(x => [x.x, x.y]), box: [x0, y0, Math.max(...all.map(x => (x.box ? x.box[0] + x.box[2] : 0))) - x0, Math.max(...all.map(x => (x.box ? x.box[1] + x.box[3] : 0))) - y0] }; }); return { name: s.name, ui: s.ui, w: s.w, h: s.h, scale: s.scale, image, states }; }).filter(p => Object.keys(p.states).length);
  put(`${stem}_ui.tres`, theme(parts, l.map(s => s.image))); put('jada_wobble.gd', WOBBLE_SCRIPT);
}
const PRIO = { low: -1, normal: 0, high: 1 }, KNOWN = ['name', 'note', 'kind', 'priority', 'size', 'w', 'h', 'palette', 'frames', 'refs', 'project'];
/** An entry as people write it, in the server's words. */
function entry(e, where) {
  if (!e || typeof e !== 'object') die(`${where} is no entry`); const x = Object.keys(e).find(k => !KNOWN.includes(k)); if (x) die(`${where} has "${x}", which means nothing here. Known: ${KNOWN.join(', ')}`); if (!e.name) die(`${where} has no name`);
  const { size, priority, ...o } = e; if (size) { const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(size); if (!m) die(`${where}: a size looks like 48x36`); o.w = +m[1]; o.h = +m[2]; }
  if (priority !== undefined) { const p = PRIO[priority] ?? priority; if (![-1, 0, 1].includes(p)) die(`${where}: the priority is low, normal or high`); o.priority = p; } for (const k of ['frames', 'refs']) if (typeof o[k] === 'string') o[k] = o[k].split(',').map(s => s.trim()).filter(Boolean); o.project ??= opt.project; return o;
}

if (cmd === 'list') {
  const l = await json('list' + query({ project: opt.project, tag: opt.tag, kind: opt.kind, q: rest.join(' ') })); if (opt.json) show(l); else if (!l.length) console.log('Nothing matches. Ask for it with: jada todo add');
  else for (const i of l) { say([full(i), i.kind, i.kind !== 'drawing' ? '' : i.finished ? 'ready' : 'not ready', i.data?.w && `${i.data.w}x${i.data.h}`, i.frames?.length > 1 && `${i.frames.length} pictures`, plain(i.tags.join(', ')), i.by && `by ${plain(i.by)}`, i.id]); for (const o of i.offers ?? []) say(['  suggestion', o.status, plain(o.note), o.reply && `reply: ${plain(o.reply)}`]); }
} else if (cmd === 'pull') {
  if (rest.length !== 2) die('pull needs a name and a folder\n\n' + HELP); const [what, dir] = rest, sheets = opt.sheet || opt.godot || opt.ui;
  const fetched = async (what, project) => { const l = (await call(`pull/${at(what)}` + query({ project, variant: opt.variant, sheet: sheets && '1' }))).toString().trim().split('\n').map(x => JSON.parse(x)), files = l.slice(1, -1); if (l.at(-1).end !== files.length) die('it did not arrive whole; try again'); for (const f of files) { if (!/^[a-z0-9][a-z0-9_]*\.(png|json|jpg|webp|gif)$/.test(f.file)) die('unsafe file name from the server'); f.b = Buffer.from(f.data, 'base64'); if (sum(f.b) !== f.sum) die(`${f.file} arrived damaged; try again`); } return files; };
  let files = [], names = [what]; if (opt.ui) { names = (await json('list' + query({ project: what, kind: 'drawing' }))).filter(i => i.finished && i.data?.ui).map(i => i.id); if (!names.length) die(`${plain(what)} has no piece of UI that is marked ready`); }
  for (const x of names) for (const f of await fetched(x, opt.ui ? '' : opt.project)) { if (files.some(o => o.file === f.file)) die(`two pieces would both be called ${f.file}; rename one of them`); files.push(f); }
  const ui = sheets && !opt.sheet ? files.filter(f => f.file.endsWith('.json')).map(f => JSON.parse(f.b)).filter(s => s.ui && s.frames) : []; if (ui.length) await themed(ui, files, opt.ui ? what : ui[0].name);
  const j = opt.godot && !ui.length && files.find(f => f.file.endsWith('.json') && JSON.parse(f.b).frames); if (opt.godot && !ui.length) { const { tileSet } = await import('../engine/godot.ts'); for (const f of [...files]) { const t = f.file.endsWith('.json') && JSON.parse(f.b); if (t?.kind === 'tileset') { const b = Buffer.from(tileSet(t.image, { w: Number(t.tile[0]), h: Number(t.tile[1]), tiles: t.tiles })); files.push({ file: f.file.replace(/json$/, 'tres'), b, sum: sum(b) }); } } } if (opt.godot && !j && !ui.length) die('only drawings can become a SpriteFrames file'); if (j) { const b = Buffer.from(spriteFrames(JSON.parse(j.b))); files.push({ file: j.file.replace(/json$/, 'tres'), b, sum: sum(b) }); }
  let kept = 0; mkdirSync(dir, { recursive: true });
  for (const f of files) { const to = join(dir, f.file); if (existsSync(to)) { if (sum(readFileSync(to)) === f.sum) { console.log(`same     ${to}`); continue; } if (!opt.force) { console.log(`differs  ${to}  (kept; --force replaces it)`); kept++; continue; } } writeFileSync(to, f.b); console.log(`wrote    ${to}`); }
  if (kept) process.exitCode = 2;
} else if (cmd === 'palette') {
  const l = await json(`palette/${at(one('palette', 'the name of a palette or drawing'))}` + query({ project: opt.project, variant: opt.variant })); if (opt.json) show(l); else for (const p of l) { say([plain(p.name), `${p.colours.length} colours`, p.variants.length && `variants: ${plain(p.variants.join(', '))}`, p.id]); for (const c of p.colours) say([`  ${c.n}`, c.c, plain(c.name), c.own && 'only in this drawing']); }
} else if (cmd === 'push') {
  const file = one('push', 'one PNG file'); if (!opt.project && !opt['version-of']) die('push needs --project or --version-of\n\n' + HELP); let b; try { b = readFileSync(file); } catch (e) { die(e.message); } if (b.readUInt32BE?.(0) !== 0x89504e47) die(`${file} is no PNG`);
  const r = await json('push' + query({ name: opt.name ?? basename(file).replace(/\.\w+$/, ''), project: opt.project, palette: opt.palette, as: opt.as, 'version-of': opt['version-of'], frame: opt.frame, note: opt.note, from }), b);
  if (opt.json) show(r); else say(r.offer ? [`${full(r.item)}`, 'the suggestion waits for the user. See: jada list ' + r.item.id] : [full(r.item), `is a ${r.item.kind} now`, plain(r.note), r.item.id]);
} else if (cmd === 'todo' && rest[0] === 'add') {
  rest.shift(); let l; if (opt.file) { try { l = JSON.parse(readFileSync(opt.file, 'utf8')); } catch (e) { die(`${opt.file}: ${e.message}`); } if (!Array.isArray(l)) die(`${opt.file} must hold a list of entries`); l = l.map((e, i) => entry(e, `entry ${i + 1}`)); }
  else { if (!rest.length) die('todo add needs a text or --file\n\n' + HELP); l = [entry(Object.fromEntries([['name', rest.join(' ')], ...['note', 'kind', 'priority', 'size', 'palette', 'frames', 'refs'].filter(k => opt[k]).map(k => [k, opt[k]])]), 'the entry')]; }
  if (l.some(e => !e.project)) die('todo add needs --project'); const r = await json('todos', JSON.stringify({ from, list: l })); for (const t of r) say([t.id, full(t), "is on the user's list"]); console.log('Check with: jada todo');
} else if (cmd === 'todo') {
  if (rest.length) die('to add an entry: jada todo add\n\n' + HELP); const l = await json('todos' + query({ project: opt.project })); if (opt.json) show(l); else if (!l.length) console.log('The list is empty.');
  else for (const t of l) { say([t.status, full(t), t.reply && `reply: ${plain(t.reply)}`, t.id]); for (const d of t.drawings) console.log(d.ready ? `  jada pull ${d.id} <folder>    (${plain(d.name)})` : `  ${plain(d.name)} is not ready yet`); }
} else { console.log(HELP); if (cmd && cmd !== 'help') process.exit(1); }
