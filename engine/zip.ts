// Puts files into a ZIP without packing them further: PNGs are packed already.
import { crc, joined } from './png.ts';

export function zip(files: readonly { name: string; data: Uint8Array }[]): Uint8Array<ArrayBuffer> {
  const out: Uint8Array[] = [];
  const list: Uint8Array[] = [];
  let at = 0;

  for (const f of files) {
    const name = new TextEncoder().encode(f.name);
    const sum = crc(f.data);
    const head = (n: number, sign: number, more: number) => {
      const b = new Uint8Array(n + name.length);
      const v = new DataView(b.buffer);
      let i = more ? 6 : 4;
      v.setUint32(0, sign, true);
      if (more) v.setUint16(4, 20, true);
      v.setUint16(i, 20, true);
      v.setUint16(i + 2, 0x800, true);
      i += 6;
      v.setUint16(i + 2, 0x21, true); /* 1 January 1980 */
      v.setUint32(i + 4, sum, true);
      v.setUint32(i + 8, f.data.length, true);
      v.setUint32(i + 12, f.data.length, true);
      v.setUint16(i + 16, name.length, true);
      if (more) v.setUint32(42, at, true);
      b.set(name, n);
      return b;
    };
    const h = head(30, 0x04034b50, 0);
    list.push(head(46, 0x02014b50, 1));
    out.push(h, f.data);
    at += h.length + f.data.length;
  }

  const dir = joined(list);
  const end = new Uint8Array(22);
  const v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, files.length, true);
  v.setUint16(10, files.length, true);
  v.setUint32(12, dir.length, true);
  v.setUint32(16, at, true);
  return joined([...out, dir, end]);
}
