// Which colour of a palette comes closest, measured the way eyes see it (Oklab, Björn Ottosson, public domain).
const LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

export function oklab(r: number, g: number, b: number): [number, number, number] {
  const R = LINEAR[r]!;
  const G = LINEAR[g]!;
  const B = LINEAR[b]!;
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Finds the nearest of some slots for any colour. table: 256 times red, green, blue, alpha. */
export function nearest(table: Uint8Array, slots: readonly number[]): (r: number, g: number, b: number) => number {
  const lab = slots.map(n => oklab(table[n * 4]!, table[n * 4 + 1]!, table[n * 4 + 2]!));
  const seen = new Map<number, number>();
  return (r, g, b) => {
    const k = r << 16 | g << 8 | b;
    let n = seen.get(k);
    if (n !== undefined) return n;
    const c = oklab(r, g, b);
    let best = Infinity;
    n = slots[0] ?? 0;
    lab.forEach((l, i) => {
      const d = (l[0] - c[0]) ** 2 + (l[1] - c[1]) ** 2 + (l[2] - c[2]) ** 2;
      if (d < best) {
        best = d;
        n = slots[i]!;
      }
    });
    seen.set(k, n);
    return n;
  };
}

/** A picture in full colour as slots. Less than half visible counts as transparent. */
export function indexed(
  px: Uint8Array | Uint8ClampedArray,
  near: (r: number, g: number, b: number) => number,
): Uint8Array {
  const o = new Uint8Array(px.length >> 2);
  for (let i = 0, p = 0; i < o.length; i++, p += 4) {
    if (px[p + 3]! > 127) o[i] = near(px[p]!, px[p + 1]!, px[p + 2]!);
  }
  return o;
}

/** From the slots of one palette to those of another. Equal colours stay equal. */
export function convert(from: Uint8Array, to: Uint8Array, slots: readonly number[]): Uint8Array {
  const near = nearest(to, slots);
  const m = new Uint8Array(256);
  for (let i = 1; i < 256; i++) {
    m[i] = near(from[i * 4]!, from[i * 4 + 1]!, from[i * 4 + 2]!);
  }
  return m;
}
