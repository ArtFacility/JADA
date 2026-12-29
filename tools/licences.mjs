// Writes THIRD_PARTY.md: what is built into JADA, with the full licences. The same text goes into the app as
// licences.txt.   node tools/licences.mjs   (again after changing a dependency)
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const go = v => execFileSync('go', ['env', v], { encoding: 'utf8' }).trim();
const text = f => readFileSync(f, 'utf8').replace(/\r/g, '').trim();
const npm = n => {
  const d = join(root, 'node_modules', n);
  const p = JSON.parse(readFileSync(join(d, 'package.json'), 'utf8'));
  return { name: n, version: p.version, spdx: p.license, body: text(join(d, 'LICENSE')) };
};

const openColor = `MIT License

Copyright (c) 2016 heeyeun

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const parts = [
  ...['react', 'react-dom', 'scheduler'].map(n => ({
    ...npm(n),
    what: n === 'scheduler' ? 'part of React' : 'the interface',
  })),
  ...['@fontsource-variable/inter', '@fontsource-variable/jetbrains-mono'].map(n => ({
    ...npm(n),
    what: 'a typeface',
  })),
  {
    name: 'Open Color',
    version: '1.9.1',
    spdx: 'MIT',
    what: '`engine/starters.ts`, every second colour of each row as a starter palette',
    body: openColor,
  },
  {
    name: 'Go',
    version: 'the version it is built with',
    spdx: 'BSD-3-Clause',
    what: 'the runtime and standard library in the server',
    body: text(join(go('GOROOT'), 'LICENSE')),
  },
];

export const render = () => `# Work of others in JADA

JADA itself is under the Apache License 2.0 (\`LICENSE\`). Everything below is built into the app, and may be used, changed and passed on, also
commercially, as long as these notices stay with it.

| What | Version | Licence | For |
|---|---|---|---|
${parts.map(p => `| ${p.name} | ${p.version} | ${p.spdx} | ${p.what} |`).join('\n')}

**Only for building and testing**, not shipped: TypeScript and puppeteer-core (Apache-2.0), Vite and its React plug-in (MIT), and the type definitions (MIT). All icons are our own.

${parts.map(p => `## ${p.name}\n\n\`\`\`text\n${p.body}\n\`\`\``).join('\n\n')}
`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const t = render();
  writeFileSync(join(root, 'THIRD_PARTY.md'), t);
  mkdirSync(join(root, 'web/public'), { recursive: true });
  writeFileSync(join(root, 'web/public/licences.txt'), t);
  console.log(`THIRD_PARTY.md: ${parts.length} parts`);
}
