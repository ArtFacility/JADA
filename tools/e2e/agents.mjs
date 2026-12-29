// Agents and the to-do list: tools/jada against a real server, and what the user sees of it.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { png } from '../../engine/png.ts';
const TOKEN = 'only for this test', FS_TOKEN = 'fleshscript token', script = resolve(import.meta.dirname, '../jada.mjs');
const sha = s => createHash('sha256').update(s).digest('hex');
export const files = [['agent.sha256', `${sha(TOKEN)}\nfleshscript:${sha(FS_TOKEN)}\n`], ['agent.token', TOKEN], ['wrong.token', 'guessed']];
export default async t => {
  const base = t.page.url().replace(/#.*/, ''), at = (...p) => join(t.dir, ...p), jada = (args, env = {}) => new Promise(done => execFile(process.execPath, [script, ...args], { cwd: t.dir, env: { ...process.env, JADA_URL: base, JADA_TOKEN_FILE: at('agent.token'), ...env } }, (e, out, err) => done({ code: e?.code ?? 0, out: out + err })));
  const fsApi = (method, p, body) => fetch(base + p, { method, headers: { Authorization: 'Bearer ' + FS_TOKEN, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async r => ({ status: r.status, body: await r.json() }));
  const COLOURS = { r: [255, 0, 0, 255], g: [0, 255, 0, 255], x: [1, 2, 3, 255], '.': [0, 0, 0, 0] }, draw = async (name, ...rows) => { writeFileSync(at(name), await png(new Uint8Array(rows.flatMap(r => [...r].flatMap(c => COLOURS[c]))), rows[0].length, rows.length)); return at(name); };
  const colour = file => t.st(async b => { const i = await createImageBitmap(await (await fetch('data:image/png;base64,' + b)).blob()), c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); return [i.width, i.height, ...c.getImageData(i.width >> 1, i.height >> 1, 1, 1).data].join(); }, readFileSync(file).toString('base64'));
  await t.click('Project'); await t.click('New project…'); await t.page.keyboard.type('Marsh'); await t.key('Enter');
  const pal = await t.api('api/items', { method: 'POST', body: JSON.stringify({ kind: 'palette', name: 'Marsh colours', project: 'Marsh', doc: { version: 1, slots: [{ n: 1, c: '#ff0000', name: 'berry' }, { n: 2, c: '#00ff00' }], ramps: [], variants: [], gone: {} } }) });

  // An agent asks
  writeFileSync(at('list.json'), JSON.stringify([{ name: 'Beanie', note: 'Three views\nof one hat', size: '300x200', frames: ['front', 'side'], palette: 'marsh colours', priority: 'high' }, { name: 'Moss', kind: 'texture' }]));
  let r = await jada(['todo', 'add', '--file', 'list.json', '--project', 'Marsh', '--from', 'hatbot'], { JADA_TOKEN_FILE: at('wrong.token') }); t.ok(r.code === 1 && r.out.includes('needs the token'), 'a wrong token adds nothing', r); r = await jada(['todo', 'add', '--file', 'list.json', '--project', 'Marsh'], { JADA_TOKEN_FILE: at('none.token') }); t.ok(r.code === 1 && r.out.includes('needs the token'), 'nor does none', r);
  r = await jada(['todo', 'add', '--file', 'list.json', '--project', 'Marsh', '--from', 'hatbot']); t.ok(r.code === 0 && r.out.split('\n').filter(l => l.includes("user's list")).length === 2, 'an agent sends two entries from a file', r); t.ok(await t.until(() => t.count('.todo').then(n => n === 2), 5000), 'they show up by themselves');
  t.ok(await t.st(() => [...document.querySelectorAll('.todo h3')].map(e => e.textContent).join()) === 'Beanie,Moss' && (await t.text('.todo')).includes('from hatbot') && (await t.text('.todo')).includes('300 × 200'), 'the important one first, with who asked and the size'); await t.shot('agents-todo');
  // The user starts on it
  await t.click('Start', '[aria-label="Beanie"] button'); await t.page.waitForSelector('.stage canvas'); await t.until(() => t.st(() => jada.lib.v.todos.some(t => t.items.length)));
  t.ok(await t.st(p => { const d = jada.ed.v.doc, i = jada.file.v.item; return i.name === 'Beanie' && i.project === 'Marsh' && d.w === 300 && d.h === 200 && d.layers.at(-1).pal === p && d.frames.map(f => f.name).join() === 'front,side'; }, pal.id), 'Start makes the right drawing: project, name, size, colours, pictures'); const id = await t.st(() => jada.file.v.item.id); t.ok((await t.api('agent/todos'))[0].status === 'doing', 'the entry is in progress');
  await t.click('What it is for'); t.ok((await t.text('.pop')).includes('Three views'), 'the note is there while drawing'); await t.shot('agents-note'); await t.click('What it is for'); r = await jada(['pull', 'Marsh/Beanie', 'art']); t.ok(r.code === 1 && r.out.includes('not marked ready'), 'what is not ready is not pulled', r);
  await t.options({ size: 60, smooth: 0 }); await t.click('berry', '.swatches button'); await t.stroke([[60, 100], [240, 100]]); await t.state('Saved'); await t.click('Mark ready for the games'); await t.click('Mark ready'); t.ok(await t.until(async () => (await t.api('agent/todos'))[0].status === 'look'), 'marking it ready moves the entry on');
  // The agent pulls
  r = await jada(['todo']); t.ok(r.out.includes('look\tMarsh/Beanie') && r.out.includes(`jada pull ${id}`), 'the agent sees what to pull', r); r = await jada(['pull', id, 'art']); t.ok(r.code === 0 && await colour(at('art/beanie_front.png')) === '300,200,255,0,0,255' && existsSync(at('art/beanie_side.png')), 'and pulls a PNG for each picture', r);
  r = await jada(['pull', 'Marsh/Beanie', 'art']); t.ok(r.code === 0 && r.out.match(/^same/gm)?.length === 2, 'a second pull changes nothing', r);
  const stamp1 = (await t.api('agent/list?q=' + id))[0].stamp;
  t.ok(typeof stamp1 === 'string' && stamp1.length === 16, 'finished item has a stamp in agent/list', stamp1);
  // The user changes a colour
  await t.api(`api/items/${pal.id}/palette`, { method: 'POST', body: JSON.stringify({ ops: [{ op: 'set', n: 1, c: '#0000ff' }] }) }); r = await jada(['pull', id, 'art']); t.ok(r.code === 2 && r.out.includes('kept') && await colour(at('art/beanie_front.png')) === '300,200,255,0,0,255', 'after a colour changed, the old file is kept without --force', r);
  const beanieAfterPal = (await t.api('agent/list?q=' + id))[0];
  t.ok(beanieAfterPal.stamp && beanieAfterPal.stamp !== stamp1, 'changing a shared palette colour changes the stamp', [stamp1, beanieAfterPal.stamp]);
  await t.api(`api/items/${id}`, { method: 'PUT', body: JSON.stringify({ rev: beanieAfterPal.rev, tags: ['hat'] }) });
  t.ok((await t.api('agent/list?q=' + id))[0].stamp === beanieAfterPal.stamp, 'tagging does not change the stamp');
  r = await jada(['pull', id, 'art', '--force']); t.ok(r.code === 0 && await colour(at('art/beanie_front.png')) === '300,200,0,0,255,255', 'and with it the new colour arrives', r); r = await jada(['palette', 'Marsh/Beanie']); t.ok(r.out.includes('1\t#0000ff\tberry'), 'the palette with numbers and names', r);
  r = await jada(['pull', id, 'sheet', '--sheet']); const j = existsSync(at('sheet/beanie.json')) && JSON.parse(readFileSync(at('sheet/beanie.json'), 'utf8')); t.ok(r.code === 0 && j?.frames.length === 2 && j.frames[1].x === 301 && j.image === 'beanie.png' && (await colour(at('sheet/beanie.png'))).startsWith('601,200'), 'a sheet with its JSON', j || r); await t.api(`api/items/${pal.id}/palette`, { method: 'POST', body: JSON.stringify({ ops: [{ op: 'set', n: 1, c: '#ff0000' }] }) });

  // Pushing
  await t.room('Library'); r = await jada(['push', await draw('leaf.png', 'rrrr', 'r..r', 'rrrr'), '--project', 'Marsh', '--from', 'hatbot']); t.ok(r.out.includes('is a drawing now'), 'a picture in the colours of the project becomes a drawing', r); r = await jada(['push', await draw('photo.png', 'xg', 'gx'), '--project', 'Marsh', '--from', 'hatbot']); t.ok(r.out.includes('is a reference now') && r.out.includes('#010203'), 'one with other colours becomes a reference, and it says why', r);
  t.ok(await t.until(async () => (await t.text('.shelf')).includes('agent hatbot'), 5000), 'the card says that an agent made it'); r = await jada(['push', at('list.json'), '--project', 'Marsh']); t.ok(r.code === 1 && r.out.includes('no PNG'), 'only pictures are taken', r);
  // Suggesting
  const v2 = ['gggggg', 'g....g', 'gggggg']; await jada(['push', await draw('leaf2.png', ...v2), '--version-of', 'Marsh/leaf', '--note', 'Greener and wider', '--from', 'hatbot']); await jada(['push', await draw('leaf3.png', 'gg', 'gg'), '--version-of', 'Marsh/leaf', '--from', 'hatbot']); t.ok(await t.until(() => t.count('.sug'), 5000), 'suggestions show on the card'); const leaf = (await t.api('agent/list?q=leaf'))[0]; t.ok(leaf.docRev === 1, 'the drawing itself is as it was');
  await t.click('2 suggested versions'); await t.page.waitForSelector('.pair canvas'); await t.until(() => t.count('.pair canvas').then(n => n === 2)); t.ok((await t.text('.offers')).includes('Greener and wider'), 'the note of the agent'); await t.shot('agents-offer'); await t.click('Show only what is different', 'label'); await t.shot('agents-offer-diff'); await t.click('Take it over');
  t.ok(await t.until(async () => (await t.api('agent/list?q=leaf'))[0].offers[0].status === 'taken') && await t.st(() => jada.ed.v.doc.w === 6 && jada.ed.v.doc.layers.at(-1).name === 'From hatbot') && await t.px(0, 0) === 2 && await t.px(1, 1) === 0, 'taken over: the drawing looks like it'); const vs = await t.api(`api/items/${leaf.id}/versions`); t.ok(vs.length >= 1 && (await t.api(`api/items/${leaf.id}/versions/${vs.at(-1)}`)).w === 4, 'the old one is among the versions'); await t.key('z', 'Control'); t.ok(await t.st(() => jada.ed.v.doc.w === 4), 'and undo brings it back too'); await t.key('y', 'Control'); await t.state('Saved');
  await t.click('Suggested version'); await t.click('Refuse…'); await t.sleep(150); await t.page.keyboard.down('Control'); await t.page.keyboard.press('a'); await t.page.keyboard.up('Control'); await t.page.keyboard.type('Too small'); await t.click('Refuse it'); await t.until(async () => (await t.api('agent/list?q=leaf'))[0].offers[1].status === 'refused'); r = await jada(['list', 'leaf']); t.ok(r.out.includes('refused') && r.out.includes('reply: Too small'), 'the agent can read why it was refused', r);

  // The list by hand
  await t.room('Library'); await t.click('Add', '.todos button'); await t.fill('What is needed', 'Frog'); await t.fill('Note', 'Green'); await t.fill('Who does it', 'Ola'); await t.shot('agents-form'); await t.click('Add', '.todo-form button'); t.ok(await t.until(async () => (await t.count('.todo')) === 3 && (await t.text('[aria-label="Frog"]')).includes('for Ola')), 'an entry of one\'s own');
  const card = await t.box('.card [aria-label="leaf"]'), frog = await t.box('.todo[aria-label="Frog"]'); await t.page.mouse.move(card.x + 40, card.y + 40); await t.page.mouse.down(); await t.page.mouse.move(card.x + 60, card.y + 50, { steps: 4 }); await t.page.mouse.move(frog.x + 60, frog.y + 20, { steps: 8 }); await t.page.mouse.move(frog.x + 70, frog.y + 24, { steps: 3 }); t.ok(await t.count('.todo.over') === 1, 'the entry shows that it takes the drawing'); await t.page.mouse.up(); t.ok(await t.until(async () => (await t.api('agent/todos')).find(x => x.name === 'Frog').items[0] === leaf.id), 'dragging a drawing onto it links them');
  await t.click('More for leaf'); await t.click('Link to an entry…'); await t.click('Moss', '.menu button'); t.ok(await t.until(async () => (await t.api('agent/todos')).find(x => x.name === 'Moss').items[0] === leaf.id), 'so does the menu, and a drawing may belong to several'); await t.click('References'); await t.click('More for photo'); await t.click('Link to an entry…'); await t.click('Frog', '.menu button'); t.ok(await t.until(() => t.count('[aria-label="Frog"] .ref')), 'a reference becomes a picture to go by'); await t.click('Drawings');
  await t.click('More for "Frog"'); await t.click('Reply…'); await t.sleep(150); await t.page.keyboard.type('Use the first one'); await t.click('Save the reply'); await t.until(async () => (await t.text('.todos')).includes('Use the first one')); await t.shot('agents-list'); await t.click('Done: Frog', 'input'); t.ok(await t.until(async () => (await t.text('.past')).includes('Done (1)')), 'ticked off'); r = await jada(['todo']); t.ok(/done\tMarsh\/Frog\treply: Use the first one/.test(r.out), 'the agent reads the status and the reply', r);
  await t.click('More for "Moss"'); await t.click('Start another drawing'); await t.page.waitForSelector('.stage canvas'); t.ok(await t.until(() => t.st(() => jada.ed.v.doc.wrap && jada.file.v.item.name === 'Moss 2')), 'a texture starts as one that repeats');
  mkdirSync(at('x'), { recursive: true }); r = await jada(['pull', '../../etc', 'x']); t.ok(r.code === 1, 'a name that is not there', r);
  // App-owned todos with ref, update, reopen, accept and withdraw
  await t.room('Library');
  const fs1 = await fsApi('POST', 'agent/todos', { list: [{ ref: 'fleshscript:marsh/req_1', project: 'Marsh', name: 'Lantern Warden', kind: 'drawing', note: 'Initial pose' }] });
  const fsDup = await fsApi('POST', 'agent/todos', { list: [{ ref: 'fleshscript:marsh/req_1', project: 'Marsh', name: 'Lantern Warden' }] });
  t.ok(fs1.status === 201 && fsDup.status === 201 && fs1.body[0].id === fsDup.body[0].id, 'app todo ref deduplicates repeated add', [fs1.body[0]?.id, fsDup.body[0]?.id]);
  const lanternId = fs1.body[0].id;
  t.ok(await t.until(async () => (await t.text('[aria-label="Lantern Warden"]')).includes('from fleshscript')), 'app todo shows caller source in UI');
  await fsApi('PUT', `agent/todos/${lanternId}`, { note: 'Updated glow' });
  t.ok(await t.until(async () => (await t.text('[aria-label="Lantern Warden"]')).includes('Updated glow')), 'app todo note update shows in UI');
  await t.api(`api/todos/${lanternId}`, { method: 'PUT', body: JSON.stringify({ items: [id] }) });
  await fsApi('PUT', `agent/todos/${lanternId}`, { action: 'reopen', reason: 'Needs brighter green' });
  t.ok(await t.until(async () => (await t.text('[aria-label="Lantern Warden"]')).includes('Look again: Needs brighter green')), 'reopen reason shows on entry');
  await t.api(`api/todos/${lanternId}`, { method: 'PUT', body: JSON.stringify({ status: 'look' }) });
  const acc = await fsApi('PUT', `agent/todos/${lanternId}`, { action: 'accept' });
  t.ok(acc.status === 200 && acc.body.status === 'done', 'app accepts look entry to done', acc.body);
  const fs2 = await fsApi('POST', 'agent/todos', { list: [{ ref: 'fleshscript:marsh/req_2', project: 'Marsh', name: 'Gate icon' }] });
  const gateId = fs2.body[0].id;
  await t.api(`api/todos/${gateId}`, { method: 'PUT', body: JSON.stringify({ items: [id] }) });
  const wd = await fsApi('PUT', 'agent/todos', { ref: 'fleshscript:marsh/req_2', action: 'withdraw', reason: 'Scene cut' });
  t.ok(wd.status === 200 && wd.body.status === 'withdrawn' && wd.body.items[0] === id, 'withdrawing keeps linked drawing intact', wd.body);
  t.ok(await t.until(async () => !(await t.count('[aria-label="Gate icon"]')) && await t.st(() => { const p = document.querySelector('.past')?.textContent ?? ''; return p.includes('Gate icon') && p.includes('not needed'); })), 'withdrawn entry moves out of active todos');
  t.ok((await t.api('agent/list?q=' + id)).length === 1, 'linked drawing still in library after withdraw');

  // Deep links while open and on fresh load
  const mossTodo = (await t.api('agent/todos')).find(x => x.name === 'Moss');
  await t.room('Library');
  await t.st(target => { location.hash = '#open=' + target; }, id);
  t.ok(await t.until(() => t.st(target => jada.ui.v.room === 'draw' && jada.file.v.item?.id === target, id)), '#open link opens drawing while open');
  await t.st(tid => { location.hash = '#todo=' + tid; }, mossTodo.id);
  t.ok(await t.until(() => t.st(tid => jada.ui.v.room === 'library' && !!document.querySelector('[data-todo-id="' + tid + '"].focused'), mossTodo.id)), '#todo link focuses entry while open');
  await t.st(() => { location.hash = '#open=0000000000000000'; });
  t.ok(await t.until(() => t.st(() => jada.ui.v.room === 'library' && jada.ui.v.toastBad && jada.ui.v.toast.includes('drawing'))), 'missing #open link shows error in library');
  await t.st(() => { location.hash = '#todo=0000000000000000'; });
  t.ok(await t.until(() => t.st(() => jada.ui.v.room === 'library' && jada.ui.v.toastBad && jada.ui.v.toast.includes('to-do entry'))), 'missing #todo link shows error in library');
  await t.open(base + '#open=' + id);
  t.ok(await t.until(() => t.st(target => jada.ui.v.room === 'draw' && jada.file.v.item?.id === target, id)), '#open link opens drawing on fresh load');
  await t.open(base + '#todo=' + mossTodo.id);
  t.ok(await t.until(() => t.st(tid => jada.ui.v.room === 'library' && !!document.querySelector('[data-todo-id="' + tid + '"].focused'), mossTodo.id)), '#todo link focuses entry on fresh load');
  await t.open(base + '#open=0000000000000000');
  t.ok(await t.until(() => t.st(() => jada.ui.v.room === 'library' && jada.ui.v.toastBad && jada.ui.v.toast.includes('drawing'))), 'missing #open link on fresh load shows error in library');
  await t.open(base + '#todo=0000000000000000');
  t.ok(await t.until(() => t.st(() => jada.ui.v.room === 'library' && jada.ui.v.toastBad && jada.ui.v.toast.includes('to-do entry'))), 'missing #todo link on fresh load shows error in library');
  // Narrow and wide
  await t.room('Library'); for (const w of [1190, 1920]) { await t.page.setViewport({ width: w, height: 800 }); await t.sleep(150); t.ok(await t.st(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.todos').scrollWidth <= document.querySelector('.todos').clientWidth), `nothing sticks out at ${w}`); await t.shot('agents-' + w); }
};
