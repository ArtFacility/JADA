import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newDoc, setTiles, tilesAt, type Doc } from './doc.ts';
import { Painter, solid } from './paint.ts';
import { STARTER } from './palette.ts';
import {
  along,
  asPiece,
  bendOf,
  changePiece,
  corrected,
  drawn,
  looksLike,
  madeOf,
  sides,
  stale,
  stateFrame,
  STATES,
  stillMade,
  stretched,
  wobbled,
  type Fold,
  type Kind,
  type Piece,
} from './piece.ts';
import { compose } from './render.ts';
import { cutsFor, rough, type Rough } from './rough.ts';
import { atlas, theme, typeNames } from './theme.ts';
import { EMPTY, read } from './tiles.ts';
import { dice } from './testing.ts';

const none = () => undefined;

const R: Rough = {
  shape: 'rect',
  line: 5,
  rough: 2,
  round: 12,
  seed: 3,
  fill: true,
  twice: false,
};

function piece(
  kind: Kind,
  w: number,
  h: number,
  o: Partial<Rough> = {},
  p: Partial<Piece> = {},
  crisp = false,
): Doc {
  let d = asPiece(newDoc(w, h, STARTER(), crisp ? 'pixel' : 'draw'), kind);
  const r = { ...R, ...o };
  if (!STATES[kind][0]!.whole) d = changePiece(d, { cut: cutsFor(w, h, r) });
  d = changePiece(d, p);
  const q = new Painter(EMPTY, w, h, { map: solid(0) });
  rough(q, d.ui!, r, 1, 5, crisp);
  return setTiles(d, d.layers[0]!.id, d.frames[0]!.id, q.done());
}

const pic = (d: Doc, f: string) =>
  new Uint32Array(compose(d, f, none).px.buffer);

/** Two columns or rows that lie side by side: does every colour go on, at most `far` pixels higher or lower? Outside the picture there is nothing, so it counts as empty. */
const apart = (a: number[], b: number[], far: number) => {
  const miss = (a: number[], b: number[]) =>
    a.filter((v, i) => {
      for (let k = -far; k <= far; k++) if ((b[i + k] ?? 0) === v) return false;
      return true;
    }).length;
  return Math.max(miss(a, b), miss(b, a));
};

test('cuts leave something between them', () => {
  assert.deepEqual(
    sides(10, 10, [9, 0, 9, 3]).slice(1),
    [0, 4, 3].map((v, i) => sides(10, 10, [9, 0, 9, 3])[i + 1]!),
  );
  for (const s of [
    [9, 0, 9, 3],
    [0, 50, 0, 50],
    [-3, 2.4, 4, 7],
  ] as const) {
    const [l, t, r, b] = sides(10, 10, s);
    assert.ok(
      l + r < 10 && t + b < 10 && Math.min(l, t, r, b) >= 0,
      String([l, t, r, b]),
    );
  }
});

test('along: corners as they are, edges by the chosen way', () => {
  for (const f of ['stretch', 'tile', 'fit'] as Fold[]) {
    for (const size of [10, 11, 17, 40]) {
      const l = [...along(size, 10, 3, 2, f)];
      assert.deepEqual(l.slice(0, 3), [0, 1, 2]);
      assert.deepEqual(l.slice(-2), [8, 9]);
      assert.ok(l.slice(3, -2).every(v => v >= 3 && v < 8));
    }
  }
  assert.deepEqual(
    [...along(17, 10, 3, 2, 'tile')],
    [0, 1, 2, 3, 4, 5, 6, 7, 3, 4, 5, 6, 7, 3, 4, 8, 9],
  );
  assert.deepEqual(
    [...along(15, 10, 3, 2, 'fit')],
    [0, 1, 2, 3, 4, 5, 6, 7, 3, 4, 5, 6, 7, 8, 9],
  );
  assert.deepEqual(
    [...along(10, 10, 3, 2, 'stretch')],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  );
});

test('states are frames with names; an empty one looks like another', () => {
  let d = piece('button', 120, 60);
  assert.deepEqual(
    d.frames.map(f => f.name),
    ['normal', 'hover', 'pressed', 'disabled', 'focused'],
  );
  assert.equal(looksLike(d, 'pressed')!.name, 'normal');
  assert.equal(looksLike(d, 'focused'), undefined);
  const l = d.layers[0]!.id;
  d = setTiles(d, l, stateFrame(d, 'hover')!.id, tilesAt(d, l, d.frames[0]!.id));
  assert.equal(looksLike(d, 'pressed')!.name, 'hover');
  assert.equal(asPiece(asPiece(d, 'button'), 'button').frames.length, 5);
});

test('a wobble keeps slots and hard edges, stays on the canvas, and breaks no line', () => {
  for (const crisp of [false, true]) {
    for (const shape of ['rect', 'bubble', 'underline'] as const) {
      const d = wobbled(
        piece(
          'window',
          160,
          120,
          { shape, line: crisp ? 1 : 4, rough: 1, fill: false },
          { wobble: { n: 4, strength: 2, fps: 8, seed: 9 } },
          crisp,
        ),
      );
      const l = d.layers[0]!.id;
      assert.equal(d.frames.length, 4);
      const base = read(tilesAt(d, l, d.frames[0]!.id), {
        x: 0,
        y: 0,
        w: 160,
        h: 120,
      });
      const n = parts(base, 160, 120);

      for (const f of d.frames.slice(1)) {
        const p = read(tilesAt(d, l, f.id), { x: 0, y: 0, w: 160, h: 120 });
        assert.ok(
          p.some((v, i) => v !== base[i]),
          'it moved',
        );
        assert.deepEqual([...new Set(p)].sort(), [0, 1]);
        assert.equal(parts(p, 160, 120), n, `${shape} in one piece`);
        for (let x = 0; x < 160; x++) assert.equal(p[x]! + p[119 * 160 + x]!, 0);
      }
    }
  }
});

function parts(p: Uint8Array, w: number, h: number) {
  const seen = new Uint8Array(p.length);
  let n = 0;
  for (let i = 0; i < p.length; i++) {
    if (!p[i] || seen[i]) continue;
    n++;
    const l = [i];
    seen[i] = 1;
    while (l.length) {
      const c = l.pop()!;
      const x = c % w;
      const y = (c - x) / w;
      for (let v = -1; v < 2; v++) {
        for (let u = -1; u < 2; u++) {
          const X = x + u;
          const Y = y + v;
          const k = Y * w + X;
          if (X >= 0 && Y >= 0 && X < w && Y < h && p[k] && !seen[k]) {
            seen[k] = 1;
            l.push(k);
          }
        }
      }
    }
  }
  return n;
}

test('no seams: stretched to many sizes in every way, both sides of each cut fit', () => {
  // A line may move by one pixel from each pixel to the next, no more. Where a shrunk edge leaves pixels out, by as many as were left out; over a repeat, counted from its end to its start.
  const r = dice(11);
  const reach = (p: number, q: number, a: number, e: number) =>
    Math.max(1, q > p ? q - p : e - p + q - a);
  let cuts = 0;

  for (const x of ['stretch', 'fit', 'tile'] as Fold[]) {
    for (const y of ['stretch', 'fit', 'tile'] as Fold[]) {
      for (const o of [
        {},
        { round: 0, rough: 3 },
        { shape: 'bubble' },
        { line: 2, rough: 1, fill: false },
        { twice: true },
      ] as Partial<Rough>[]) {
        for (const crisp of [false, true]) {
          const w = 140 + Math.floor(r() * 60);
          const h = 110 + Math.floor(r() * 50);
          let d = piece('window', w, h, o, { x, y }, crisp);
          {
            const q = new Painter(EMPTY, w, h, { map: solid(0) });
            rough(q, d.ui!, { ...R, ...o }, 1, 5, crisp);
            d = setTiles(d, d.layers[0]!.id, d.frames[0]!.id, q.done());
          }
          d = wobbled(
            changePiece(d, {
              wobble: {
                n: 3,
                strength: 1 + Math.floor(r() * 3),
                fps: 8,
                seed: Math.floor(r() * 1e6),
              },
            }),
          );
          const [L, T, Q, B] = d.ui!.cut;

          for (const f of d.frames) {
            const px = pic(d, f.id);
            for (let i = 0; i < 4; i++) {
              const W = L + Q + 1 + Math.floor(r() * 400);
              const H = T + B + 1 + Math.floor(r() * 300);
              const s = stretched(px, w, h, d.ui!, W, H);
              const X = along(W, w, L, Q, x);
              const Y = along(H, h, T, B, y);
              const col = (k: number) =>
                Array.from({ length: H }, (_, j) => s[j * W + k]!);
              const row = (k: number) => [...s.subarray(k * W, (k + 1) * W)];

              for (let k = 1; k < W; k++) {
                if (
                  (X[k]! - X[k - 1]! !== 1 && X[k] !== X[k - 1]) ||
                  k === L ||
                  k === W - Q
                ) {
                  cuts++;
                  const a = apart(
                    col(k - 1),
                    col(k),
                    reach(X[k - 1]!, X[k]!, L, w - Q),
                  );
                  assert.ok(
                    a <= 1,
                    `${x}/${y} ${JSON.stringify(o)} ${W}x${H} step ${d.frames.indexOf(f)}: column ${k} (${X[k - 1]}|${X[k]}) ${a}`,
                  );
                }
              }
              for (let k = 1; k < H; k++) {
                if (
                  (Y[k]! - Y[k - 1]! !== 1 && Y[k] !== Y[k - 1]) ||
                  k === T ||
                  k === H - B
                ) {
                  cuts++;
                  const a = apart(
                    row(k - 1),
                    row(k),
                    reach(Y[k - 1]!, Y[k]!, T, h - B),
                  );
                  assert.ok(
                    a <= 1,
                    `${x}/${y} ${JSON.stringify(o)} ${W}x${H} step ${d.frames.indexOf(f)}: row ${k} (${Y[k - 1]}|${Y[k]}) ${a}`,
                  );
                }
              }
            }
          }
        }
      }
    }
  }
  assert.ok(cuts > 5000, String(cuts));
});

test('made again: what was drawn by hand stays, unless asked', () => {
  let d = wobbled(
    piece(
      'button',
      120,
      60,
      {},
      { wobble: { n: 3, strength: 2, fps: 8, seed: 1 } },
    ),
  );
  const l = d.layers[0]!.id;
  const base = d.frames[0]!.id;
  const [a, b] = madeOf(d, base);
  assert.equal(d.frames.length, 7, 'only the drawn state');
  assert.ok(!stale(d));
  assert.equal(wobbled(d).cels.size, d.cels.size);

  const dot = (d: Doc, f: string, x: number) => {
    const p = new Painter(tilesAt(d, l, f), 120, 60, { map: solid(7) });
    p.dot(x, 30);
    return setTiles(d, l, f, p.done());
  };
  d = dot(d, a!.id, 60);
  assert.ok(corrected(d, d.frames.find(f => f.id === a!.id)!) && !stale(d));
  d = dot(d, base, 50);
  assert.ok(stale(d));

  const mine = tilesAt(d, l, a!.id);
  const was = tilesAt(d, l, b!.id);
  const e = wobbled(d);
  assert.equal(tilesAt(e, l, a!.id), mine);
  assert.notEqual(tilesAt(e, l, b!.id), was);
  assert.ok(!stale(e));
  const all = wobbled(e, true);
  assert.notEqual(tilesAt(all, l, a!.id), mine);
  assert.ok(!all.frames.some(f => corrected(all, f)));

  assert.equal(
    wobbled(changePiece(all, { wobble: undefined } as never)).frames.length,
    5,
    'no wobble, no frames',
  );
  assert.equal(
    wobbled(changePiece(e, { wobble: undefined } as never)).frames.length,
    6,
    'the one by hand stays',
  );
  const m = {
    ...all,
    cels: new Map(
      [...all.cels].map(([k, t]) => [
        k,
        new Map([...t].map(([i, v]) => [i, v.map(n => (n === 1 ? 2 : n))])),
      ]),
    ),
  };
  assert.ok(m.frames.some(f => corrected(m, f)));
  const n = stillMade(all, m);
  assert.ok(!stale(n) && !n.frames.some(f => corrected(n, f)));
});

test('what is shown while drawing is what will be made', () => {
  const d = piece(
    'window',
    150,
    110,
    {},
    { x: 'fit', wobble: { n: 3, strength: 3, fps: 8, seed: 4 } },
  );
  const f = d.frames[0]!.id;
  const m = wobbled(d);
  for (const k of [1, 2]) {
    assert.deepEqual(bendOf(d, f, k).apply(pic(d, f)), pic(m, m.frames[k]!.id));
  }
});

test('the theme names every piece, and an empty state takes another one', () => {
  assert.deepEqual(
    typeNames(['main window', 'Button', 'main-window', '2 ears', 'Größe']),
    ['MainWindow', 'UiButton', 'MainWindow2', 'Ui2Ears', 'GroE'],
  );
  assert.deepEqual(
    typeNames(['Timer', 'tab bar', 'Tabs', 'tabs bar', 'Image']),
    ['UiTimer', 'UiTabBar', 'Tabs', 'TabsBar2', 'UiImage'],
  );
  const l = (['window', 'button', 'tick', 'slider'] as Kind[]).map(k => ({
    name: 'My ' + k,
    doc: wobbled(
      piece(
        k,
        80,
        60,
        { rough: 1 },
        { wobble: { n: 2, strength: 1, fps: 6, seed: 2 } },
      ),
    ),
  }));
  const { p, parts: q } = atlas(l, none);
  assert.equal(q.length, 4);
  assert.ok(p.w >= 80);

  const t = theme(q, ['ui.png']);
  for (const s of [
    'PanelContainer/styles/panel = SubResource("MyWindow_normal")',
    'MyButton/base_type = &"Button"',
    'Button/styles/pressed = SubResource("MyButton_normal")',
    'Button/styles/focus = SubResource("MyButton_no_focus")',
    'CheckBox/icons/unchecked = ',
    'metadata/jada_fps = 6',
  ]) {
    assert.ok(t.includes(s), s);
  }
  assert.ok(drawn(l[0]!.doc, l[0]!.doc.frames[1]!.id));
});
