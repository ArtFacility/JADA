// Every command that has a key, in one list. The sheet of shortcuts, the tooltips and the screen that changes keys all read it.
import { lib } from './store.ts';

/** where: 'draw' only while a drawing is open, 'quick' only in quick mode, where it goes before the others. keys: ours; pdn, csp: where the preset of Paint.NET or Clip Studio Paint differs. */
export interface Command {
  id: string;
  group: string;
  name: string;
  keys: string[];
  pdn?: string[];
  csp?: string[];
  where?: 'draw' | 'quick';
  run: () => void;
  /** runs again while the key is held */
  repeat?: boolean;
  /** the same, but every so many milliseconds */
  pace?: () => number;
}

export const commands: Command[] = [];

export function register(...l: Command[]) {
  for (const c of l) {
    const i = commands.findIndex(x => x.id === c.id);
    if (i < 0) commands.push(c);
    else commands[i] = c;
  }
}

/** The keys of a command, as the user has set them. */
export const keysOf = (c: Command): string[] => {
  const own = lib.v.prefs.keys as Record<string, string[]> | undefined;
  const preset = lib.v.prefs.keyset as 'pdn' | 'csp' | undefined;
  return own?.[c.id] ?? (preset ? c[preset] : undefined) ?? c.keys;
};

/** The key of a command by its name, for a tooltip. */
export const keyFor = (id: string): string | undefined => {
  const c = commands.find(x => x.id === id);
  return c && keysOf(c)[0];
};

/** How a key press is written: Ctrl+Shift+Z. Digits and letters go by what is printed on them; AltGr counts as part of the character. */
export function nameOf(e: {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  getModifierState?: (k: string) => boolean;
}): string {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'Dead', 'Unidentified'].includes(e.key)) {
    return '';
  }
  const gr = e.getModifierState?.('AltGraph') ?? false;
  let k = e.key === ' '
    ? 'Space'
    : e.key.length === 1
      ? e.key.toUpperCase()
      : e.key.replace('Arrow', '');
  const digit = /^(Digit|Numpad)\d$/.test(e.code);
  if (digit) k = e.code.slice(-1);
  const sign = k.length === 1 && !digit && !/[A-Z]/.test(k) && k.toLowerCase() === k.toUpperCase(); // a sign already says whether Shift was needed
  return [
    (e.ctrlKey || e.metaKey) && !gr && 'Ctrl',
    e.altKey && !gr && 'Alt',
    e.shiftKey && !sign && 'Shift',
    k,
  ].filter(Boolean).join('+');
}

export function find(name: string, where: readonly string[]): Command | undefined {
  const l = commands.filter(c => (!c.where || where.includes(c.where)) && keysOf(c).includes(name));
  return l.find(c => c.where === 'quick') ?? l[0];
}

/** Chrome keeps these for itself; a page never hears of them. */
export const FORBIDDEN = new Set([
  'Ctrl+N',
  'Ctrl+T',
  'Ctrl+W',
  'Ctrl+Shift+N',
  'Ctrl+Shift+T',
  'Ctrl+Shift+W',
  'Ctrl+Tab',
  'Ctrl+Shift+Tab',
  'Ctrl+PageUp',
  'Ctrl+PageDown',
  'Alt+F4',
  'Ctrl+F4',
  'F11',
  'F12',
  'Alt+Tab',
  'Alt+Space',
]);
