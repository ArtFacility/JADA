// Finding closed areas, and the bucket that fills them.
import { Painter, polygon, type Ink } from './paint.ts';
import { EMPTY, keyX, keyY, read, T, tilesOf, type Tiles } from './tiles.ts';

/** Everything that touches a point and looks the same, as a picture of 0 and 1. */
export function flood(
  px: Uint8Array | Uint32Array,
  w: number,
  h: number,
  x: number,
  y: number,
  out = new Uint8Array(w * h),
): Uint8Array {
  const at = y * w + x;
  const c = px[at]!;
  if (x < 0 || y < 0 || x >= w || y >= h || out[at]) return out;
  const todo = [at];
  while (todo.length) {
    let i = todo.pop()!;
    if (out[i]) continue;
    const r = i - i % w;
    const e = r + w;
    let a = i;
    while (a > r && px[a - 1] === c && !out[a - 1]) a--;
    let up = false;
    let down = false;
    for (i = a; i < e && px[i] === c && !out[i]; i++) {
      out[i] = 1;
      if (r) {
        const o = px[i - w] === c && !out[i - w];
        if (o && !up) todo.push(i - w);
        up = o;
      }
      if (e < px.length) {
        const o = px[i + w] === c && !out[i + w];
        if (o && !down) todo.push(i + w);
        down = o;
      }
    }
  }
  return out;
}

// ---- The bucket ----
/** What a fill looks at. 'paint': every painted pixel of the sources is a wall (the anchor). 'same': everything that looks different from the place that was clicked is one. */
export interface FillJob {
  w: number;
  h: number;
  x: number;
  y: number;
  /** openings up to this wide count as closed */
  gap: number;
  /** how far the colour goes under the lines */
  over: number;
  wrap: boolean;
  look: 'paint' | 'same';
  sources: {
    tiles: Tiles;
    /** its colours; without them slots are compared */
    table?: Uint8Array | undefined;
  }[];
  /** pictures that lie above the painted layer. Overfill only goes where they have paint */
  cover: Tiles[];
  /** instead of a point: fill every closed area inside this loop */
  loop?: number[] | undefined;
}

const WALL = 0;
const TIGHT = 1;
const OPEN = 2;
const MINE = 3;
const OTHER = 4;

/** Marks everything of one kind that touches i with another. */
function spread(s: Uint8Array, w: number, h: number, i: number, from: number, to: number, wrap: boolean) {
  const n = w * h;
  const todo = [i];
  while (todo.length) {
    let k = todo.pop()!;
    if (s[k] !== from) continue;
    const r = k - k % w;
    const e = r + w;
    let a = k;
    while (a > r && s[a - 1] === from) a--;
    const u = r ? -w : wrap ? n - w : 0;
    const d = e < n ? w : wrap ? w - n : 0;
    let up = false;
    let down = false;
    for (k = a; k < e && s[k] === from; k++) {
      s[k] = to;
      if (u) {
        const o = s[k + u] === from;
        if (o && !up) todo.push(k + u);
        up = o;
      }
      if (d) {
        const o = s[k + d] === from;
        if (o && !down) todo.push(k + d);
        down = o;
      }
    }
    if (wrap) {
      if (a === r && s[e - 1] === from) todo.push(e - 1);
      if (k === e && s[r] === from) todo.push(r);
    }
  }
}

/** Free places that are further from every wall than half a gap are open. The edge of the canvas is a wall here, so a line may end shortly before it. */
function openings(s: Uint8Array, w: number, h: number, gap: number, wrap: boolean) {
  const r2 = (gap + 1) ** 2 / 4;
  const cap = Math.floor((gap + 1) / 2) + 1;
  const reach = Int32Array.from(
    { length: cap + 1 },
    (_, g) => (g * g <= r2 ? Math.floor(Math.sqrt(r2 - g * g)) : -1e6),
  );
  const n = w * h;
  const g = new Uint8Array(n);
  const far = reach[0]!;
  const down = (y: number, y0: number) => {
    for (let i = y * w, p = y0 * w, e = i + w; i < e; i++, p++) {
      g[i] = s[i] === WALL ? 0 : Math.min(cap, (y0 < 0 ? 0 : g[p]!) + 1);
    }
  };
  const up = (y: number, y1: number) => {
    for (let i = y * w, p = y1 * w, e = i + w; i < e; i++, p++) {
      const v = (y1 < 0 ? 0 : g[p]!) + 1;
      if (v < g[i]!) g[i] = v;
    }
  };
  if (wrap) {
    g.fill(cap);
    for (let y = Math.max(0, h - cap); y < h; y++) down(y, (y + h - 1) % h);
  }
  for (let y = 0; y < h; y++) down(y, y ? y - 1 : wrap ? h - 1 : -1);
  if (wrap) {
    for (let y = Math.min(h, cap) - 1; y >= 0; y--) up(y, (y + 1) % h);
  }
  for (let y = h - 1; y >= 0; y--) up(y, y < h - 1 ? y + 1 : wrap ? 0 : -1);
  const near = new Uint8Array(w);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    near.fill(0);
    let to = wrap ? -1e6 : -1 + far;
    if (wrap) {
      for (let x = Math.max(0, w - cap); x < w; x++) {
        to = Math.max(to, x - w + reach[g[o + x]!]!);
      }
    }
    for (let x = 0; x < w; x++) {
      const v = x + reach[g[o + x]!]!;
      if (v > to) to = v;
      if (x <= to) near[x] = 1;
    }
    to = wrap ? 1e6 : w - far;
    if (wrap) {
      for (let x = Math.min(w, cap) - 1; x >= 0; x--) {
        to = Math.min(to, x + w - reach[g[o + x]!]!);
      }
    }
    for (let x = w - 1; x >= 0; x--) {
      const v = x - reach[g[o + x]!]!;
      if (v < to) to = v;
      if (x >= to) near[x] = 1;
    }
    for (let x = 0; x < w; x++) {
      if (s[o + x] !== WALL && !near[x]) s[o + x] = OPEN;
    }
  }
}

/** The same for odd sizes. A disc that is an even number of pixels wide has its middle on a corner between four pixels, so the corners are tested here. */
function openingsOdd(s: Uint8Array, w: number, h: number, gap: number, wrap: boolean) {
  const R = (gap + 1) / 2;
  const n = w * h;
  const high = (k: number) => {
    const a = R * R - (k + 0.5) ** 2;
    return a < 0 ? 0 : Math.floor(Math.sqrt(a) + 0.5);
  };
  const reach = Int32Array.from({ length: R + 1 }, (_, v) => {
    let k = -1;
    while (high(k + 1) > v) k++;
    return k;
  });
  const far = reach[0]!;
  const up = new Uint8Array(n);
  const down = new Uint8Array(n);
  const run = (g: Uint8Array, y: number, y0: number) => {
    for (let i = y * w, p = y0 * w, e = i + w; i < e; i++, p++) {
      g[i] = s[i] === WALL ? 0 : Math.min(R, (y0 < 0 ? 0 : g[p]!) + 1);
    }
  }; // free pixels in a row, upwards and downwards
  if (wrap) {
    for (let y = Math.max(0, h - R); y < h; y++) run(up, y, (y + h - 1) % h);
    for (let y = Math.min(h, R) - 1; y >= 0; y--) run(down, y, (y + 1) % h);
  }
  for (let y = 0; y < h; y++) run(up, y, y ? y - 1 : wrap ? h - 1 : -1);
  for (let y = h - 1; y >= 0; y--) run(down, y, y < h - 1 ? y + 1 : wrap ? 0 : -1);
  const shut = new Uint8Array(w);
  const free = new Int32Array(w); // the corner x lies between the pixels x - 1 and x
  for (let y = wrap ? 0 : 1; y < h; y++) {
    const o = y * w;
    const a = (y ? y - 1 : h - 1) * w;
    for (let c = 0; c < w; c++) free[c] = reach[Math.min(up[a + c]!, down[o + c]!)]!;
    shut.fill(0);
    if (!wrap) shut[0] = 1;
    let to = wrap ? -1e6 : far;
    if (wrap) {
      for (let c = Math.max(0, w - R - 1); c < w; c++) {
        to = Math.max(to, c - w + 1 + free[c]!);
      }
    }
    for (let x = 0; x < w; x++) {
      if (x && free[x - 1]! >= 0) to = Math.max(to, x + free[x - 1]!);
      if (x <= to) shut[x] = 1;
    }
    to = wrap ? 1e6 : w - far;
    if (wrap) {
      for (let c = Math.min(w, R + 1) - 1; c >= 0; c--) {
        if (free[c]! >= 0) to = Math.min(to, c + w - free[c]!);
      }
    }
    for (let x = w - 1; x >= 0; x--) {
      if (free[x]! >= 0) to = Math.min(to, x - free[x]!);
      if (x >= to) shut[x] = 1;
    }
    for (let x = 0; x < w; x++) {
      if (!shut[x]) {
        const l = x ? x - 1 : w - 1;
        s[o + x] = s[o + l] = s[a + x] = s[a + l] = OPEN;
      }
    }
  }
}

/** Which pixels a fill covers, before overfill, as 0 and 1. walls: 1 where the colour can't go. Null if it starts on a wall. */
export function region(
  walls: Uint8Array,
  j: Pick<FillJob, 'w' | 'h' | 'x' | 'y' | 'gap' | 'wrap'>,
  loop?: Uint8Array,
): Uint8Array | null {
  const { w, h, wrap } = j;
  const n = w * h;
  const s = new Uint8Array(n);
  const gap = Math.min(j.gap, 200);
  for (let i = 0; i < n; i++) s[i] = walls[i] ? WALL : gap ? TIGHT : OPEN;
  if (gap) (gap & 1 ? openingsOdd : openings)(s, w, h, gap, wrap);
  const near = (i: number, f: (k: number) => void) => {
    const x = i % w;
    if (x) f(i - 1);
    else if (wrap) f(i + w - 1);
    if (x < w - 1) f(i + 1);
    else if (wrap) f(i - w + 1);
    if (i >= w) f(i - w);
    else if (wrap) f(i + n - w);
    if (i < n - w) f(i + w);
    else if (wrap) f(i + w - n);
  };
  if (loop) {
    for (let i = 0; i < n; i++) {
      if (s[i] === OPEN && !loop[i]) spread(s, w, h, i, OPEN, OTHER, wrap);
    }
    for (let i = 0; i < n; i++) {
      if (s[i] === OPEN) s[i] = MINE;
    }
  } else {
    const at = j.y * w + j.x;
    if (s[at] === WALL) return null;
    if (s[at] === TIGHT) { // the nearest open place belongs to it. If there is none, all of it is as narrow as a gap: fill it plainly
      const seen = new Uint8Array(n);
      const q = [at];
      seen[at] = 1;
      let hit = -1;
      for (let k = 0; k < q.length && hit < 0; k++) {
        near(q[k]!, m => {
          if (hit >= 0 || seen[m]) return;
          if (s[m] === OPEN) hit = m;
          else if (s[m] === TIGHT) {
            seen[m] = 1;
            q.push(m);
          }
        });
      }
      if (hit < 0) return seen;
      spread(s, w, h, hit, OPEN, MINE, wrap);
    } else {
      spread(s, w, h, at, OPEN, MINE, wrap);
    }
  }
  if (gap) {
    let many = 0;
    for (let i = 0; i < n; i++) {
      if (s[i] === TIGHT) many++;
    }
    const q = new Int32Array(many);
    const first: number[] = [];
    let end = 0;
    for (let i = 0; i < n; i++) {
      if (s[i] !== TIGHT) continue;
      const x = i % w;
      let a = false;
      let b = false;
      const look = (v: number) => {
        if (v === MINE) a = true;
        else if (v === OPEN || v === OTHER) b = true;
      };
      if (x) look(s[i - 1]!);
      else if (wrap) look(s[i + w - 1]!);
      if (x < w - 1) look(s[i + 1]!);
      else if (wrap) look(s[i - w + 1]!);
      if (i >= w) look(s[i - w]!);
      else if (wrap) look(s[i + n - w]!);
      if (i < n - w) look(s[i + w]!);
      else if (wrap) look(s[i + w - n]!);
      if (a || b) {
        q[end++] = i;
        first.push(a ? MINE : OTHER);
      }
    }
    for (let i = 0; i < end; i++) s[q[i]!] = first[i]!;
    let v = 0;
    const go = (k: number) => {
      if (s[k] === TIGHT) {
        s[k] = v;
        q[end++] = k;
      }
    };
    for (let i = 0; i < end; i++) {
      const k = q[i]!;
      const x = k % w;
      v = s[k]!;
      if (x) go(k - 1);
      else if (wrap) go(k + w - 1);
      if (x < w - 1) go(k + 1);
      else if (wrap) go(k - w + 1);
      if (k >= w) go(k - w);
      else if (wrap) go(k + n - w);
      if (k < n - w) go(k + w);
      else if (wrap) go(k + w - n);
    }
    if (loop) {
      for (let i = 0; i < n; i++) {
        if (s[i] === TIGHT) {
          const q = [i];
          let inside = true;
          s[i] = OTHER;
          for (let k = 0; k < q.length; k++) {
            if (!loop[q[k]!]) inside = false;
            near(q[k]!, m => {
              if (s[m] === TIGHT) {
                s[m] = OTHER;
                q.push(m);
              }
            });
          }
          if (inside) {
            for (const k of q) s[k] = MINE;
          }
        }
      }
    }
  }
  for (let i = 0; i < n; i++) s[i] = s[i] === MINE ? 1 : 0;
  return s;
}

/** Lets a filled area grow under what covers it. It can't come out on the other side, because nothing covers it there. */
export function grow(m: Uint8Array, cover: Uint8Array, w: number, h: number, by: number, wrap: boolean) {
  const n = w * h;
  let q: number[] = [];
  const from = (k: number) => {
    if (m[k]) q.push(k);
  }; // begins at the lines, which are few, not at the area
  for (let i = 0; i < n; i++) {
    if (cover[i] && !m[i]) {
      const x = i % w;
      if (x) from(i - 1);
      else if (wrap) from(i + w - 1);
      if (x < w - 1) from(i + 1);
      else if (wrap) from(i - w + 1);
      if (i >= w) from(i - w);
      else if (wrap) from(i + n - w);
      if (i < n - w) from(i + w);
      else if (wrap) from(i + w - n);
    }
  }
  for (let step = 0; step < by && q.length; step++) {
    const next: number[] = [];
    const wide = step & 1;
    for (const i of q) {
      const x = i % w;
      const y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy || !wide && dx && dy) continue;
          let X = x + dx;
          let Y = y + dy;
          if (wrap) {
            X = (X + w) % w;
            Y = (Y + h) % h;
          } else if (X < 0 || Y < 0 || X >= w || Y >= h) {
            continue;
          }
          const k = Y * w + X;
          if (!m[k] && cover[k] && !(dx && dy && !cover[y * w + X] && !cover[Y * w + x])) {
            m[k] = 1;
            next.push(k);
          }
        }
      }
    }
    q = next;
  }
}

/** Does a whole fill. Returns the area as a picture of 0 and 1. Empty if it began on a line. */
export function fill(j: FillJob): Tiles {
  const { w, h } = j;
  const all = { x: 0, y: 0, w, h };
  const walls = new Uint8Array(w * h);
  if (!j.loop && (j.x < 0 || j.y < 0 || j.x >= w || j.y >= h)) return EMPTY;
  const paint = (tiles: Tiles, into: Uint8Array) => {
    for (const [k, t] of tiles) {
      const ox = keyX(k) << 8;
      const oy = keyY(k) << 8;
      const W = Math.min(T, w - ox);
      const H = Math.min(T, h - oy);
      for (let y = 0; y < H; y++) {
        for (let x = 0, s = y << 8, d = (oy + y) * w + ox; x < W; x++, s++, d++) {
          if (t[s]) into[d] = 1;
        }
      }
    }
  };
  if (j.look === 'paint' || j.loop) {
    for (const s of j.sources) paint(s.tiles, walls);
  } else if (j.sources.length === 1 && !j.sources[0]!.table) {
    read(j.sources[0]!.tiles, all, walls);
    const c = walls[j.y * w + j.x]!;
    for (let i = 0; i < walls.length; i++) walls[i] = walls[i] === c ? 0 : 1;
  } else {
    const px = new Uint32Array(w * h);
    const one = new Uint8Array(w * h);
    for (const s of j.sources) {
      one.fill(0);
      read(s.tiles, all, one);
      const t = new Uint32Array(s.table!.slice().buffer);
      for (let i = 0; i < px.length; i++) {
        if (one[i]) px[i] = t[one[i]!]!;
      }
    }
    const c = px[j.y * w + j.x]!;
    for (let i = 0; i < px.length; i++) {
      if (px[i] !== c) walls[i] = 1;
    }
  }
  let loop: Uint8Array | undefined;
  if (j.loop) {
    loop = new Uint8Array(w * h);
    polygon(j.loop, (y, a, b) => {
      if (j.wrap) {
        y = ((y % h) + h) % h;
        for (let x = a; x < b; x++) loop![y * w + ((x % w) + w) % w] = 1;
      } else if (y >= 0 && y < h) {
        loop!.fill(1, y * w + Math.max(0, Math.min(w, a)), y * w + Math.max(0, Math.min(w, b)));
      }
    });
  }
  const m = region(walls, j, loop);
  if (!m) return EMPTY;
  if (j.over && j.cover.length) {
    const cover = new Uint8Array(w * h);
    for (const t of j.cover) paint(t, cover);
    grow(m, cover, w, h, j.over, j.wrap);
  }
  return tilesOf(m, all, w, h);
}

/** Puts ink on an area. */
export function pour(base: Tiles, area: Tiles, w: number, h: number, ink: Ink): Tiles {
  const p = new Painter(base, w, h, { ...ink, mirror: null });
  for (const [k, m] of area) {
    const ox = keyX(k) << 8;
    const oy = keyY(k) << 8;
    for (let y = 0; y < T && oy + y < h; y++) {
      const r = y << 8;
      for (let x = 0; x < T;) {
        if (!m[r + x]) {
          x++;
          continue;
        }
        const a = x;
        while (x < T && m[r + x]) x++;
        p.span(oy + y, ox + a, ox + x);
      }
    }
  }
  return p.done();
}
