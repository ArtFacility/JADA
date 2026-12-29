// The drawing on the graphics card. Slot numbers and palettes go there apart, and a shader joins them: a changed colour sends one row of
// 256 colours, whatever the number of frames. For each tile of the canvas all layers are put together in one picture, and that picture
// is shown: averaged from its colours when it is small, with sharp pixels when it is big.
import { tilesAt, type Doc, type Layer } from '../../../engine/doc.ts';
import { rgb } from '../../../engine/palette.ts';
import { AREA, key, T, type Tile } from '../../../engine/tiles.ts';
import { matrix, type View } from '../../../engine/view.ts';

export type Ground = 'check' | 'dark' | 'light' | string; // or a colour

/** Something drawn into the tiles, from below to above. */
export type Part =
  | {
      tiles: (k: number) => Tile | undefined;
      table: Uint8Array<ArrayBuffer>;
      tint?: [number, number, number, number];
      alpha?: number;
    }
  | {
      image: TexImageSource;
      x: number;
      y: number;
      w: number;
      h: number;
      alpha: number;
    };

export interface Scene {
  w: number;
  h: number;
  parts: Part[];
  view: View;
  ground: Ground;
  grid: boolean;
  repeat: boolean;
  live?: boolean;
}

const HEAD = '#version 300 es\nprecision highp float; precision highp int; precision highp usampler2D;\n';
const QUAD = HEAD + 'out vec2 at; void main(){ at = vec2(gl_VertexID & 1, gl_VertexID >> 1); gl_Position = vec4(at * 2. - 1., 0, 1); }';
const SLOTS = HEAD + `uniform usampler2D slots; uniform sampler2D table; uniform int row; uniform vec4 tint; uniform float alpha; out vec4 o;
void main(){ uint s = texelFetch(slots, ivec2(gl_FragCoord.xy), 0).r; if (s == 0u) discard; vec3 c = texelFetch(table, ivec2(int(s), row), 0).rgb; o = vec4(mix(c, tint.rgb, tint.a), 1.) * alpha; }`;
const IMAGE = HEAD + `uniform sampler2D image; uniform vec4 box; uniform vec2 origin; uniform float alpha; out vec4 o;
void main(){ vec2 p = (origin + gl_FragCoord.xy - box.xy) / box.zw; if (p.x < 0. || p.y < 0. || p.x > 1. || p.y > 1.) discard; o = texture(image, p) * alpha; }`;
const PLACE = HEAD + `uniform vec4 m; uniform vec2 offset, size, screen; out vec2 uv; out vec2 px;
void main(){ px = vec2(gl_VertexID & 1, gl_VertexID >> 1) * size; uv = px / 256.; vec2 s = vec2(m.x * px.x + m.z * px.y, m.y * px.x + m.w * px.y) + offset; gl_Position = vec4(s / screen * vec2(2, -2) + vec2(-1, 1), 0, 1); }`;
// Four looks per pixel of the screen, each half as wide: sharper than one, and edges of turned pixels are smooth.
const SHOW = HEAD + `in vec2 uv; uniform sampler2D tile; uniform float alpha; out vec4 o;
void main(){ vec2 a = dFdx(uv), b = dFdy(uv), p = a * .25, q = b * .25, c = a * .5, d = b * .5; o = (textureGrad(tile, uv + p + q, c, d) + textureGrad(tile, uv - p + q, c, d) + textureGrad(tile, uv + p - q, c, d) + textureGrad(tile, uv - p - q, c, d)) * .25 * alpha; }`;
const GROUND = HEAD + `in vec2 px; uniform vec4 one, two; uniform float cell; out vec4 o; void main(){ vec2 c = floor(gl_FragCoord.xy / cell); o = mod(c.x + c.y, 2.) < .5 ? one : two; }`;
const GRID = HEAD + `in vec2 px; uniform float zoom; out vec4 o; void main(){ vec2 f = fract(px + .5 / zoom) * zoom; if (f.x >= 1. && f.y >= 1.) discard; o = vec4(vec3(.5), 1.) * .35; }`;

interface Slotted {
  tex: WebGLTexture;
  used: number;
}

interface Made {
  tex: WebGLTexture;
  mips: boolean;
  from: unknown[];
}

const KEEP_TILES = 3000; // of 64 KB each

export class Screen {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private progs!: Record<
    'slots' | 'image' | 'show' | 'ground' | 'grid',
    { p: WebGLProgram; u: (n: string) => WebGLUniformLocation | null }
  >;
  private tiles = new Map<Tile, Slotted>();
  private made = new Map<number, Made>();
  private touched = new Set<Tile>();
  private images = new Map<TexImageSource, WebGLTexture>();
  private tables!: WebGLTexture;
  private rows: Uint8Array[] = [];
  private buffer!: WebGLFramebuffer;
  private clock = 0;
  private scratch: unknown[] = [];
  private seenTables = new Set<Uint8Array<ArrayBuffer>>();
  lost = false;
  onBack = () => {};
  onLost = () => {};

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error(
        'The canvas needs WebGL2, which this browser does not offer now. Switch on "graphics acceleration" in its settings, or use a current Chrome, Edge or Firefox.',
      );
    }
    this.gl = gl;
    this.build();
    canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      this.lost = true;
      this.onLost();
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      this.build();
      this.onBack();
    });
  }

  private build() {
    const gl = this.gl;
    const sh = (t: number, s: string) => {
      const o = gl.createShader(t)!;
      gl.shaderSource(o, s);
      gl.compileShader(o);
      return o;
    };
    const prog = (v: string, f: string) => {
      const p = gl.createProgram()!;
      gl.attachShader(p, sh(gl.VERTEX_SHADER, v));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, f));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
        throw new Error(
          'shader: ' +
            gl.getProgramInfoLog(p) +
            gl.getShaderInfoLog(gl.getAttachedShaders(p)![1]!),
        );
      }
      const seen = new Map<string, WebGLUniformLocation | null>();
      return {
        p,
        u: (n: string) => {
          if (!seen.has(n)) seen.set(n, gl.getUniformLocation(p, n));
          return seen.get(n)!;
        },
      };
    };
    this.progs = {
      slots: prog(QUAD, SLOTS),
      image: prog(QUAD, IMAGE),
      show: prog(PLACE, SHOW),
      ground: prog(PLACE, GROUND),
      grid: prog(PLACE, GRID),
    };
    this.tiles.clear();
    this.made.clear();
    this.images.clear();
    this.rows = [];
    this.buffer = gl.createFramebuffer()!;
    this.tables = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tables);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 256, 256);
    this.near();
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindVertexArray(gl.createVertexArray());
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private near() {
    const gl = this.gl;
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
      [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const) {
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    }
  }

  /** This tile was painted on since it was last sent. */
  touch(t: Tile) {
    this.touched.add(t);
  }

  /** Forgets a picture that is no longer shown. */
  forget(i: TexImageSource) {
    const t = this.images.get(i);
    if (t) {
      this.gl.deleteTexture(t);
      this.images.delete(i);
    }
  }

  get counts() {
    return {
      tiles: this.tiles.size,
      made: this.made.size,
      touched: this.touched.size,
    };
  }

  private slots(t: Tile) {
    const gl = this.gl;
    let s = this.tiles.get(t);
    if (!s) {
      s = { tex: gl.createTexture()!, used: this.clock };
      this.tiles.set(t, s);
      gl.bindTexture(gl.TEXTURE_2D, s.tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8UI, T, T);
      this.near();
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, T, T, gl.RED_INTEGER, gl.UNSIGNED_BYTE, t);
      this.touched.delete(t);
    } else {
      if (s.used !== this.clock) {
        s.used = this.clock;
        this.tiles.delete(t);
        this.tiles.set(t, s);
      }
      gl.bindTexture(gl.TEXTURE_2D, s.tex);
      if (this.touched.delete(t)) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, T, T, gl.RED_INTEGER, gl.UNSIGNED_BYTE, t);
      }
    }
  }

  private image(i: TexImageSource) {
    const gl = this.gl;
    let t = this.images.get(i);
    if (t) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      return;
    }
    t = gl.createTexture()!;
    this.images.set(i, t);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, i);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** Puts all layers of one tile together, if anything in it is new. */
  private make(k: number, slot: number, s: Scene, small: boolean): WebGLTexture | null {
    const gl = this.gl;
    const tx = k & 255;
    const ty = k >> 8;
    const from = this.scratch;
    from.length = 0;
    let fresh = false;
    let any = false;
    for (const p of s.parts) {
      if ('image' in p) {
        if (p.x < (tx + 1) * T && p.y < (ty + 1) * T && p.x + p.w > tx * T && p.y + p.h > ty * T) {
          any = true;
          from.push(p.image, p.x, p.y, p.w, p.h, p.alpha);
        }
      } else {
        const t = p.tiles(k);
        if (!t) continue;
        any = true;
        from.push(t, p.table, p.alpha ?? 1);
        if (p.tint) from.push(p.tint[0], p.tint[1], p.tint[2], p.tint[3]);
        if (this.touched.has(t)) fresh = true;
      }
    }
    const at = slot | k;
    let m = this.made.get(at);
    if (!any) {
      if (m) {
        gl.deleteTexture(m.tex);
        this.made.delete(at);
      }
      return null;
    }
    if (!m) {
      m = { tex: gl.createTexture()!, mips: false, from: [] };
      this.made.set(at, m);
      gl.bindTexture(gl.TEXTURE_2D, m.tex);
      gl.texStorage2D(gl.TEXTURE_2D, 9, gl.RGBA8, T, T);
      this.near();
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 0);
      fresh = true;
    }
    if (fresh || m.from.length !== from.length || m.from.some((x, i) => x !== from[i])) {
      m.from = from.slice();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.buffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, m.tex, 0);
      gl.viewport(0, 0, T, T);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      let bound: 'slots' | 'image' | '' = '';
      for (const p of s.parts) {
        if ('image' in p) {
          const q = this.progs.image;
          if (bound !== 'image') {
            gl.useProgram(q.p);
            bound = 'image';
          }
          this.image(p.image);
          gl.uniform4f(q.u('box'), p.x, p.y, p.w, p.h);
          gl.uniform2f(q.u('origin'), tx * T, ty * T);
          gl.uniform1f(q.u('alpha'), p.alpha);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          continue;
        }
        const t = p.tiles(k);
        if (!t) continue;
        const q = this.progs.slots;
        if (bound !== 'slots') {
          gl.useProgram(q.p);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, this.tables);
          gl.uniform1i(q.u('slots'), 0);
          gl.uniform1i(q.u('table'), 1);
          gl.activeTexture(gl.TEXTURE0);
          bound = 'slots';
        }
        this.slots(t);
        gl.uniform1i(q.u('row'), this.row(p.table));
        const c = p.tint ?? [0, 0, 0, 0];
        gl.uniform4f(q.u('tint'), ...c);
        gl.uniform1f(q.u('alpha'), p.alpha ?? 1);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      m.mips = false;
    }
    gl.bindTexture(gl.TEXTURE_2D, m.tex);
    if (small && !m.mips) {
      if (s.live && fresh) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 0);
      } else {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 8);
        gl.generateMipmap(gl.TEXTURE_2D);
        m.mips = true;
      }
    } else if (!small) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, m.mips ? 8 : 0);
    }
    return m.tex;
  }

  private row(t: Uint8Array): number {
    return Math.max(0, this.rows.indexOf(t));
  }

  private colours(s: Scene) {
    const gl = this.gl;
    const want = this.seenTables;
    want.clear();
    for (const p of s.parts) {
      if ('table' in p) want.add(p.table);
    }
    const now = this.rows.filter(r => want.has(r as Uint8Array<ArrayBuffer>));
    let i = 0;
    for (const t of want) {
      if (!this.rows.includes(t)) {
        while (this.rows[i] && now.includes(this.rows[i]!)) i++;
        this.rows[i] = t;
        now.push(t);
        gl.bindTexture(gl.TEXTURE_2D, this.tables);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, i, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, t);
      }
    }
  }

  /** in: a part of the canvas, for a second picture on top of the first. */
  draw(s: Scene, box?: { x: number; y: number; w: number; h: number }): void {
    const gl = this.gl;
    if (this.lost || gl.isContextLost()) return;
    this.clock++;
    const { w: W, h: H } = box ?? { w: this.canvas.width, h: this.canvas.height };
    const slot = box ? 1 << 16 : 0;
    const m = matrix(s.view);
    const v = s.view;
    const straight = Math.abs(v.turn) < 1e-6;
    this.colours(s);
    let ox = W / 2 - m[0] * v.x - m[2] * v.y;
    let oy = H / 2 - m[1] * v.x - m[3] * v.y;
    if (straight) {
      ox = Math.round(ox);
      oy = Math.round(oy);
    }
    const small = v.zoom < 1;
    const tw = Math.ceil(s.w / T);
    const th = Math.ceil(s.h / T);
    const off = (x: number, y: number): [number, number] => [
      ox + m[0] * x + m[2] * y,
      oy + m[1] * x + m[3] * y,
    ];
    const seen = (x: number, y: number, w: number, h: number) => {
      const c = [off(x, y), off(x + w, y), off(x, y + h), off(x + w, y + h)];
      return (
        Math.min(...c.map(p => p[0])) < W &&
        Math.max(...c.map(p => p[0])) > 0 &&
        Math.min(...c.map(p => p[1])) < H &&
        Math.max(...c.map(p => p[1])) > 0
      );
    };
    const around = s.repeat ? [-1, 0, 1] : [0];
    const show: [number, number, number, WebGLTexture][] = [];
    for (let ty = 0; ty < th; ty++) {
      for (let tx = 0; tx < tw; tx++) {
        const at: [number, number][] = [];
        for (const ry of around) {
          for (const rx of around) {
            const x = tx * T + rx * s.w;
            const y = ty * T + ry * s.h;
            if (seen(x, y, T, T)) at.push([x, y]);
          }
        }
        if (!at.length) continue;
        const k = key(tx, ty);
        const t = this.make(k, slot, s, small);
        if (t) {
          for (const [x, y] of at) show.push([x, y, k, t]);
        }
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (box) {
      gl.enable(gl.SCISSOR_TEST);
      const low = this.canvas.height - box.y - H;
      gl.scissor(box.x - 1, low - 1, W + 2, H + 2);
      gl.clearColor(0.416, 0.424, 0.471, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.scissor(box.x, low, W, H);
      gl.viewport(box.x, low, W, H);
    } else {
      gl.viewport(0, 0, W, H);
    }
    gl.clearColor(0.047, 0.051, 0.063, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const place = (
      q: { u: (n: string) => WebGLUniformLocation | null },
      x: number,
      y: number,
      w: number,
      h: number,
    ) => {
      gl.uniform4f(q.u('m'), ...m);
      gl.uniform2f(q.u('offset'), ...off(x, y));
      gl.uniform2f(q.u('size'), w, h);
      gl.uniform2f(q.u('screen'), W, H);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    const g = this.progs.ground;
    const [one, two] =
      s.ground === 'check'
        ? [
            [0.42, 0.42, 0.44],
            [0.36, 0.36, 0.38],
          ]
        : s.ground === 'dark'
          ? [
              [0.09, 0.09, 0.11],
              [0.09, 0.09, 0.11],
            ]
          : s.ground === 'light'
            ? [
                [0.93, 0.93, 0.93],
                [0.93, 0.93, 0.93],
              ]
            : ((() => {
                const c = rgb(s.ground).map(v => v / 255);
                return [c, c];
              })() as [number[], number[]]);
    gl.useProgram(g.p);
    gl.uniform4f(g.u('one'), one![0]!, one![1]!, one![2]!, 1);
    gl.uniform4f(g.u('two'), two![0]!, two![1]!, two![2]!, 1);
    gl.uniform1f(g.u('cell'), 12);
    if (s.repeat) place(g, -s.w, -s.h, 3 * s.w, 3 * s.h);
    else place(g, 0, 0, s.w, s.h);
    const q = this.progs.show;
    gl.useProgram(q.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(q.u('tile'), 0);
    for (const [x, y, k, t] of show) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      const inside = x >= 0 && y >= 0 && x < s.w && y < s.h;
      gl.uniform1f(q.u('alpha'), inside ? 1 : 0.55);
      place(q, x, y, Math.min(T, s.w - (k & 255) * T), Math.min(T, s.h - (k >> 8) * T));
    }
    if (s.grid && v.zoom >= 6) {
      const d = this.progs.grid;
      gl.useProgram(d.p);
      gl.uniform1f(d.u('zoom'), v.zoom);
      place(d, 0, 0, s.w, s.h);
    }
    if (box) {
      gl.disable(gl.SCISSOR_TEST);
      return;
    }
    this.evict(48);
    // Tiles that were painted on outside the view would wait here for ever. Better to send what comes into view again.
    if (this.touched.size > 600) {
      for (const t of this.touched) {
        const x = this.tiles.get(t);
        if (x) {
          gl.deleteTexture(x.tex);
          this.tiles.delete(t);
        }
      }
      this.touched.clear();
      for (const x of this.made.values()) {
        gl.deleteTexture(x.tex);
      }
      this.made.clear();
    }
    for (const [k, x] of this.made) {
      if (k < 1 << 16 && ((k & 255) >= tw || (k >> 8) >= th)) {
        gl.deleteTexture(x.tex);
        this.made.delete(k);
      }
    }
  }

  private evict(most: number) {
    if (this.tiles.size <= KEEP_TILES) return;
    let drop = Math.min(most, this.tiles.size - KEEP_TILES);
    for (const [t, x] of this.tiles) {
      if (drop <= 0 || x.used === this.clock) break;
      this.gl.deleteTexture(x.tex);
      this.tiles.delete(t);
      drop--;
    }
  }

  /** Sends tiles ahead of time, for frames that will be shown soon. */
  warm(d: Doc, l: Layer, frame: string, most: number): number {
    let n = 0;
    for (const t of tilesAt(d, l.id, frame).values()) {
      if (!this.tiles.has(t)) {
        if (n >= most) break;
        this.slots(t);
        n++;
      }
    }
    if (n > 0) this.evict(n);
    return n;
  }

  /** What is on the screen at a point, for tests. */
  peek(x: number, y: number): number[] {
    const p = new Uint8Array(4);
    this.gl.readPixels(x, this.canvas.height - 1 - y, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, p);
    return [...p];
  }

  static bytes = AREA;
}
