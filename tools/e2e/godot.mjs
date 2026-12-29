// Runs a script in a throw-away Godot project, without a window and without the editor. Used by suites that hand art to a game.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const known = resolve(import.meta.dirname, '../labs/godot.txt');
export const godot = process.env.GODOT ?? (existsSync(known) ? readFileSync(known, 'utf8').trim() : '');
/** dir: the project, made if it is not there. code: the body of a function that gets `root`. Lines it prints with "= " in front come back. */
/** args: { window: true } in the last place opens a small window far outside the screen, for what has to be drawn. */
export async function inGodot(dir, code, args = [], { window = false } = {}) {
  if (!godot || !existsSync(godot)) throw new Error('Godot was not found. Set GODOT to its console program.');
  mkdirSync(dir, { recursive: true }); if (!existsSync(join(dir, 'project.godot'))) writeFileSync(join(dir, 'project.godot'), 'config_version=5\n\n[application]\nconfig/name="throw-away"\n');
  writeFileSync(join(dir, 'check.gd'), `extends SceneTree\n\nfunc _initialize() -> void:\n\tawait run()\n\tquit()\n\n${code}\n`);
  const all = await new Promise((ok, no) => execFile(godot, [...(window ? ['--rendering-method', 'gl_compatibility', '--resolution', '128x64', '--position', '-4000,-4000'] : ['--headless']), '--path', dir, '--script', 'res://check.gd', ...args], { timeout: 60000 }, (e, o, x) => (e && !o ? no(e) : ok(o + x)))); return { lines: all.split(/\r?\n/).filter(l => l.startsWith('= ')).map(l => l.slice(2)), errors: all.split(/\r?\n/).filter(l => /ERROR|SCRIPT ERROR|Parse Error/.test(l)), all };
}
