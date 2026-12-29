// Where the drawing is on the screen. at: the point of the drawing in the middle of the view.
export interface View {
  x: number;
  y: number;
  zoom: number;
  /** in radians */
  turn: number;
  flip: boolean;
}

export const MIN_ZOOM = 1 / 64;
export const MAX_ZOOM = 64;
export const START: View = { x: 0, y: 0, zoom: 1, turn: 0, flip: false };

/** From a vector of the drawing to one on the screen, as [a, b, c, d]: x' = a x + c y, y' = b x + d y. */
export function matrix(v: View): [number, number, number, number] {
  const c = Math.cos(v.turn) * v.zoom;
  const s = Math.sin(v.turn) * v.zoom;
  const f = v.flip ? -1 : 1;
  return [c * f, s * f, -s, c];
}

export function toScreen(v: View, w: number, h: number, x: number, y: number): [number, number] {
  const [a, b, c, d] = matrix(v);
  const u = x - v.x;
  const t = y - v.y;
  return [w / 2 + a * u + c * t, h / 2 + b * u + d * t];
}

export function toDoc(v: View, w: number, h: number, sx: number, sy: number): [number, number] {
  const [a, b, c, d] = matrix(v);
  const q = a * d - b * c;
  const u = sx - w / 2;
  const t = sy - h / 2;
  return [v.x + (d * u - c * t) / q, v.y + (a * t - b * u) / q];
}

/** Another zoom, turn or mirroring, while one point of the screen stays on its place in the drawing. */
export function around(v: View, w: number, h: number, sx: number, sy: number, change: Partial<View>): View {
  const [x, y] = toDoc(v, w, h, sx, sy);
  const n = { ...v, ...change };
  n.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, n.zoom));
  const [x2, y2] = toDoc(n, w, h, sx, sy);
  return { ...n, x: n.x + x - x2, y: n.y + y - y2 };
}

export function moved(v: View, dx: number, dy: number): View {
  const [x, y] = toDoc(v, 0, 0, -dx, -dy);
  return { ...v, x, y };
}

export function fit(v: View, w: number, h: number, dw: number, dh: number, margin = 24): View {
  const c = Math.abs(Math.cos(v.turn));
  const s = Math.abs(Math.sin(v.turn));
  const z = Math.min((w - 2 * margin) / (dw * c + dh * s), (h - 2 * margin) / (dw * s + dh * c));
  return {
    ...v,
    x: dw / 2,
    y: dh / 2,
    zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z >= 1 ? Math.floor(z) : z)),
  };
}

/** The next step of zoom: 1, 2, 3, 4, 6, 8 … and halves below. */
const STEPS = [
  1 / 64, 1 / 32, 1 / 16, 1 / 12, 1 / 8, 1 / 6, 1 / 4, 1 / 3, 1 / 2, 2 / 3,
  1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64,
];

export const zoomStep = (z: number, by: 1 | -1) =>
  (by > 0 ? STEPS.find(s => s > z * 1.001) : [...STEPS].reverse().find(s => s < z * 0.999)) ?? z;
