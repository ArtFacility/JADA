// Palettes to start with. Ours are free for anything. Open Color is by heeyeun and others, MIT licence; its notice is in THIRD_PARTY.md.
import { hex, paletteOf, STARTER, type Hex, type Palette } from './palette.ts';

const OPEN: Record<string, string> = {
  gray: 'f8f9fa f1f3f5 e9ecef dee2e6 ced4da adb5bd 868e96 495057 343a40 212529',
  red: 'fff5f5 ffe3e3 ffc9c9 ffa8a8 ff8787 ff6b6b fa5252 f03e3e e03131 c92a2a',
  pink: 'fff0f6 ffdeeb fcc2d7 faa2c1 f783ac f06595 e64980 d6336c c2255c a61e4d',
  grape: 'f8f0fc f3d9fa eebefa e599f7 da77f2 cc5de8 be4bdb ae3ec9 9c36b5 862e9c',
  violet: 'f3f0ff e5dbff d0bfff b197fc 9775fa 845ef7 7950f2 7048e8 6741d9 5f3dc4',
  indigo: 'edf2ff dbe4ff bac8ff 91a7ff 748ffc 5c7cfa 4c6ef5 4263eb 3b5bdb 364fc7',
  blue: 'e7f5ff d0ebff a5d8ff 74c0fc 4dabf7 339af0 228be6 1c7ed6 1971c2 1864ab',
  cyan: 'e3fafc c5f6fa 99e9f2 66d9e8 3bc9db 22b8cf 15aabf 1098ad 0c8599 0b7285',
  teal: 'e6fcf5 c3fae8 96f2d7 63e6be 38d9a9 20c997 12b886 0ca678 099268 087f5b',
  green: 'ebfbee d3f9d8 b2f2bb 8ce99a 69db7c 51cf66 40c057 37b24d 2f9e44 2b8a3e',
  lime: 'f4fce3 e9fac8 d8f5a2 c0eb75 a9e34b 94d82d 82c91e 74b816 66a80f 5c940d',
  yellow: 'fff9db fff3bf ffec99 ffe066 ffd43b fcc419 fab005 f59f00 f08c00 e67700',
  orange: 'fff4e6 ffe8cc ffd8a8 ffc078 ffa94d ff922b fd7e14 f76707 e8590c d9480f',
};

/** Rows of colours from dark to light; every row is a ramp. */
function rows(l: [string, string][]): Palette {
  const c: [Hex, string][] = [];
  const ramps: Palette['ramps'] = [];
  for (const [name, s] of l) {
    const h = s.split(' ');
    ramps.push({ id: name, name, slots: h.map((_, i) => c.length + i + 1) });
    h.forEach((x, i) => c.push(['#' + x, h.length > 1 ? `${name} ${i + 1}` : name]));
  }
  return { ...paletteOf(c), ramps: ramps.filter(r => r.slots.length > 1) };
}

const openColor = () =>
  rows(
    Object.entries(OPEN).map(([n, s]) =>
      [n, s.split(' ').filter((_, i) => i % 2 === 1).reverse().join(' ')] as [string, string],
    ),
  );

/** Grey by height: slot 1 is the lowest, slot 223 the highest. Used by height maps. */
export const HEIGHTS = (): Palette => ({
  ...paletteOf(
    Array.from({ length: 223 }, (_, i) => {
      const v = Math.round(i * 255 / 222);
      return hex(v, v, v);
    }),
  ),
  ramps: [{ id: 'height', name: 'height', slots: Array.from({ length: 223 }, (_, i) => i + 1) }],
  height: true,
});

export const STARTERS: { id: string; name: string; about: string; make: () => Palette }[] = [
  { id: 'starter', name: 'All-round', about: '21 colours with names and ramps', make: STARTER },
  {
    id: 'marsh',
    name: 'Marsh',
    about: '16 muted colours for fog, wood and water',
    make: () =>
      rows([
        ['ground', '1b1a1f 3a3230 66523f 9a7f58 cbb68a'],
        ['reed', '24322b 435c40 748850 a9b673'],
        ['water', '1d2b38 35566a 6a95a0 b4d0cb'],
        ['rust', '5c2a26 a34e35 dc9a5a'],
      ]),
  },
  {
    id: 'candy',
    name: 'Candy',
    about: '16 bright colours for a cheerful game',
    make: () =>
      rows([
        ['night', '241b3a 4a2f73 8b4fc0 cf95ee'],
        ['berry', '7a1f4b cc3366 ff7a8a ffd0c2'],
        ['leaf', '0f4a4a 1f9a78 86dd6a f2f7a1'],
        ['sun', '8a3b12 ec7a1c ffc53d fff6dc'],
      ]),
  },
  {
    id: 'ink',
    name: 'Ink and paper',
    about: '5 greys with a red accent',
    make: () =>
      rows([
        ['grey', '141416 45454c 84848c c4c3c4 f6f4ef'],
        ['red', '8c1f28 d6423e'],
      ]),
  },
  { id: 'open', name: 'Open Color', about: '65 even colours, by heeyeun and others (MIT)', make: openColor },
  { id: 'heights', name: 'Heights', about: '223 greys for height maps', make: HEIGHTS },
];
