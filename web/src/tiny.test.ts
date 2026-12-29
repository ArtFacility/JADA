import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sameShallow, Store } from './tiny.ts';

test('Store: updates state, merges patches, and notifies subscribers until unsubscribed', () => {
  const s = new Store({ a: 1, b: 'x' });
  let calls = 0;
  let last = s.v;
  const off = s.sub(() => {
    calls++;
    last = s.v;
  });

  s.set({ a: 2 });
  assert.equal(calls, 1);
  assert.deepEqual(last, { a: 2, b: 'x' });

  s.set(v => ({ b: v.b + 'y' }));
  assert.equal(calls, 2);
  assert.deepEqual(s.v, { a: 2, b: 'xy' });

  off();
  s.set({ a: 3 });
  assert.equal(calls, 2);
  assert.deepEqual(s.v, { a: 3, b: 'xy' });
});

test('sameShallow: compares flat records by Object.is without false positives', () => {
  const ref = { n: 1 };
  assert.equal(sameShallow({ a: 1, b: ref, c: NaN }, { a: 1, b: ref, c: NaN }), true);
  assert.equal(sameShallow({ a: 1, b: ref }, { a: 2, b: ref }), false);
  assert.equal(sameShallow({ a: 1, b: ref }, { a: 1, b: { n: 1 } }), false);
  assert.equal(sameShallow({ a: 1 }, { a: 1, b: 2 } as Record<string, unknown>), false);
});
