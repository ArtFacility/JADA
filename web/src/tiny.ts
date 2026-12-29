import { useRef, useSyncExternalStore } from 'react';

export function sameShallow<R extends Record<string, unknown>>(a: R, b: R): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

/** A tiny store: components re-render when the part they pick changes. */
export class Store<T> {
  v: T;
  private subs = new Set<() => void>();

  constructor(v: T) {
    this.v = v;
  }

  set(p: Partial<T> | ((v: T) => Partial<T>)) {
    this.v = {
      ...this.v,
      ...(typeof p === 'function' ? p(this.v) : p),
    };
    for (const f of this.subs) f();
  }

  sub = (f: () => void) => {
    this.subs.add(f);
    return () => {
      this.subs.delete(f);
    };
  };

  use<R>(pick: (v: T) => R): R {
    return useSyncExternalStore(this.sub, () => pick(this.v));
  }

  usePick<R extends Record<string, unknown>>(pick: (v: T) => R): R {
    const prev = useRef<R | null>(null);
    return useSyncExternalStore(this.sub, () => {
      const next = pick(this.v);
      if (prev.current && sameShallow(prev.current, next)) return prev.current;
      prev.current = next;
      return next;
    });
  }
}
