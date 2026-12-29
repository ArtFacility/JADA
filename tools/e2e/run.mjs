// Drives the built app in a windowless Chrome. Each suite has its own throw-away browser profile, server and library.
//   npm run build && npm run e2e [-- suite...]     screenshots: SHOTS=<folder>, keep the libraries: KEEP=1
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const root = resolve(import.meta.dirname, '../..'), tmp = mkdtempSync(join(tmpdir(), 'jada-e2e-')), shots = process.env.SHOTS ?? join(tmp, 'shots'), win = process.platform === 'win32';
mkdirSync(shots, { recursive: true });
const exe = join(tmp, win ? 'jada.exe' : 'jada'); execFileSync('go', ['build', '-o', exe, '.'], { cwd: join(root, 'server'), stdio: 'inherit' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 8000) => { const t = Date.now(); for (;;) { const v = await Promise.resolve().then(f).catch(() => false); if (v) return v; if (Date.now() - t > ms) return false; await sleep(40); } };
/** A port that nobody uses, so that two runs at once don't meet. */
const free = () => new Promise((ok, no) => { const s = createServer().once('error', no).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
let failed = 0, passed = 0;

async function suite(name, port) {
  const dir = join(tmp, name), out = [], base = `http://127.0.0.1:${port}/`, errors = []; mkdirSync(dir, { recursive: true }); let server, bad = 0;
  const mod = await import(`./${name}.mjs`); for (const f of mod.files ?? []) writeFileSync(join(dir, [f].flat()[0]), [f].flat()[1] ?? '');
  const modArgs = mod.args ?? [], idArgs = modArgs.includes('-identity') ? modArgs : ['-identity', 'local', ...modArgs];
  let serverOut = '';
  const start = () => { serverOut = ''; server = spawn(exe, ['-addr', `127.0.0.1:${port}`, '-data', join(dir, 'data'), '-web', join(root, 'build/web'), ...idArgs], { stdio: ['ignore', 'pipe', 'pipe'], cwd: dir }); server.stdout?.on('data', b => { serverOut += b; }); server.stderr?.on('data', b => { serverOut += b; }); return until(async () => (await fetch(base + 'agent/list')).ok); };
  const ok = (c, what, extra = '') => { out.push(`${c ? 'ok  ' : 'FAIL'} ${what}${c || extra === '' ? '' : '  -> ' + (typeof extra === 'string' ? extra : JSON.stringify(extra))}`); if (c) passed++; else { failed++; bad++; } return !!c; };
  await start();
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? (win ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome'), headless: true, userDataDir: join(dir, 'profile'), args: ['--mute-audio', '--enable-gpu', '--ignore-gpu-blocklist', ...(mod.flags ?? [])], defaultViewport: { width: 1600, height: 950 } });
  const watch = async page => { page.on('dialog', d => { errors.push(`dialog: ${d.type()} ${d.message()}`); void d.accept(); }); page.on('pageerror', e => errors.push('page: ' + e.message)); page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); }); return page; };
  /** What a person can do with a page. */
  const hands = page => { const t = {
    sleep, until,
    page,
    open: async (at = base) => { await page.goto(at, { waitUntil: 'networkidle0' }); await page.waitForSelector(mod.waitFor ?? 'nav'); },
    text: (sel = 'body') => page.$eval(sel, e => e.innerText),
    /** Clicks the visible button (or sel) with this label or text. */
    click: async (label, sel = 'button', opt = {}) => { const h = await until(async () => (await page.evaluateHandle((n, s) => [...document.querySelectorAll(s)].filter(b => (b.getAttribute('aria-label') === n || b.innerText.trim() === n || b.innerText.trim().split('\n')[0] === n) && b.offsetParent !== null).at(-1) ?? null, label, sel)).asElement(), 4000); if (!h) throw new Error(`no ${sel} called "${label}"`); await h.click(opt); await h.dispose(); await sleep(30); },
    key: async (k, ...mods) => { for (const m of mods) await page.keyboard.down(m); await page.keyboard.press(k); for (const m of [...mods].reverse()) await page.keyboard.up(m); await sleep(40); },
    drag: async (x, y, x2, y2, opt = {}) => { await page.mouse.move(x, y); await page.mouse.down(opt); await page.mouse.move((x + x2) / 2, (y + y2) / 2, { steps: opt.steps ?? 3 }); await page.mouse.move(x2, y2, { steps: opt.steps ?? 3 }); await page.mouse.up(opt); await sleep(40); },
    box: async s => { const h = await page.waitForSelector(s, { timeout: 4000 }), b = await h.boundingBox(); await h.dispose(); return b; },
    count: s => page.evaluate(s => document.querySelectorAll(s).length, s),
    /** Puts a text in a field, as if typed over what was there. */
    fill: async (label, text) => { const h = await page.waitForSelector(`[aria-label="${label}"]`, { visible: true, timeout: 4000 }); await h.click({ count: 3 }); await page.keyboard.type(text); await h.dispose(); },
    room: async n => { await t.click(n, 'nav button'); await sleep(80); },
    /** Runs in the page, where jada holds the state. */
    st: (f, ...a) => page.evaluate(f, ...a),
    /** The slot of a pixel on the chosen layer (or another) in the chosen frame. */
    px: (x, y, layer) => page.evaluate((x, y, layer) => { const v = jada.ed.v, d = v.doc, l = d.layers.find(l => (layer ? l.name === layer : l.id === v.layer)), s = d.cels.get(l?.cels[v.frame])?.get((y >> 8) << 8 | x >> 8); return s ? s[(y & 255) << 8 | x & 255] : 0; }, x, y, layer),
    /** How many pixels of each slot the chosen layer has. */
    count1: () => page.evaluate(() => { const v = jada.ed.v, d = v.doc, n = {}; for (const t of d.cels.get(d.layers.find(l => l.id === v.layer).cels[v.frame])?.values() ?? []) for (const p of t) if (p) n[p] = (n[p] ?? 0) + 1; return n; }),
    /** Where a point of the drawing is on the screen. */
    on: async (x, y) => { const b = await t.box('.stage'), v = await page.evaluate(() => jada.ed.v.view); return [b.x + b.width / 2 + (x - v.x) * v.zoom, b.y + b.height / 2 + (y - v.y) * v.zoom]; },
    /** Draws through points of the drawing. */
    stroke: async (pts, opt = {}) => { const l = []; for (const p of pts) l.push(await t.on(...p)); await page.mouse.move(...l[0]); await page.mouse.down(opt); for (const p of l.slice(1)) await page.mouse.move(...p, { steps: opt.steps ?? 2 }); await page.mouse.up(opt); await sleep(30); },
    tap: async (x, y, opt = {}) => { await page.mouse.click(...await t.on(x, y), opt); await sleep(30); },
    options: o => page.evaluate(o => jada.ed.set(v => ({ sets: { ...v.sets, [v.tool]: { ...v.sets[v.tool], ...o } } })), o),
    /** The colour on the screen at a point of the drawing. */
    colour: async (x, y) => { const [sx, sy] = await t.on(x, y), b64 = await page.screenshot({ encoding: 'base64', clip: { x: Math.round(sx), y: Math.round(sy), width: 1, height: 1 } }); return page.evaluate(async b => { const i = await createImageBitmap(await (await fetch('data:image/png;base64,' + b)).blob()), c = new OffscreenCanvas(1, 1).getContext('2d'); c.drawImage(i, 0, 0); return '#' + [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)].map(v => v.toString(16).padStart(2, '0')).join(''); }, b64); },
    /** Waits until the top bar says this about the drawing. */
    state: (s, ms = 9000) => until(async () => (await page.evaluate(() => document.querySelector('.state')?.innerText ?? '')).includes(s), ms),
    shot: n => page.screenshot({ path: join(shots, n + '.png') }),
  }; return t; };
  const page = await watch(await browser.newPage()), t = Object.assign(hands(page), {
    browser, base, dir, root, shots, sleep, until, ok, start, exe, kill: () => server.kill(), serverLog: () => serverOut, log: x => out.push('     ' + x),
    api: async (p, o) => (await fetch(base + p, { headers: mod.headers ?? {}, ...o })).json(),
    /** Somebody else, or the same person in another browser. headers: what the site in front would add. */
    another: async (headers = {}) => { const c = await browser.createBrowserContext(), p = await watch(await c.newPage()); await p.setExtraHTTPHeaders(headers); const h = hands(p); h.leave = () => c.close(); await h.open(); return h; },
    /** A second tab of the same browser. */
    tab: async () => { const p = await watch(await browser.newPage()), h = hands(p); if (mod.headers) await p.setExtraHTTPHeaders(mod.headers); await h.open(); return h; },
  });
  if (mod.headers) await page.setExtraHTTPHeaders(mod.headers);
  try { await t.open(); await mod.default(t); }
  catch (e) { failed++; bad++; out.push('FAIL ' + e.stack.split('\n').slice(0, 4).join('\n       ')); await t.shot('error-' + name).catch(() => {}); out.push('     on screen: ' + (await t.text().catch(() => '')).slice(0, 300).replace(/\n/g, ' | ')); }
  const real = errors.filter(e => !(t.expect ?? /^$/).test(e)); ok(!real.length, 'no errors in the console', real.slice(0, 5).join('\n     '));
  await browser.close().catch(() => {}); server.kill(); console.log(`\n${name}${bad ? `: ${bad} failed` : ''}\n  ` + (process.env.QUIET ? out.filter(l => !l.startsWith('ok')) : out).join('\n  '));
}
const all = readdirSync(import.meta.dirname).filter(f => f.endsWith('.mjs') && !['run.mjs', 'godot.mjs'].includes(f)).map(f => f.slice(0, -4)), names = process.argv.slice(2).length ? process.argv.slice(2) : all, ALONE = ['speed'], queue = names.filter(n => !ALONE.includes(n));
const lane = async () => { for (let n; (n = queue.shift());) await suite(n, await free()); }; await Promise.all(Array.from({ length: +(process.env.LANES ?? Math.max(2, Math.min(4, availableParallelism() >> 2))) }, lane));
for (const n of ALONE) if (names.includes(n)) await suite(n, await free()); // alone, because it measures time
await sleep(300); try { if (!failed && !process.env.KEEP) rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); else console.log('kept: ' + tmp); } catch { console.log('left behind: ' + tmp); }
console.log(failed ? `\n${failed} failed, ${passed} passed` : `\nall ${passed} browser checks passed`); process.exit(failed ? 1 : 0);
