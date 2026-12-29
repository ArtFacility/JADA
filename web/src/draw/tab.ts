// This browser tab's identity for drawing locks, and whether it survived a reload.
import { hexOf } from '../../../engine/file.ts';
import { kept } from '../api.ts';

const id16 = () => hexOf(crypto.getRandomValues(new Uint8Array(8)));

/** New with every load of the page: a duplicated tab must not pass for the first one. */
export const tab = id16();
const TAB = kept('jada-tab');
const wire = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(kept('jada-tabs'));

/** What this tab was called before a reload, unless another tab still has that name. */
export const before = (async () => {
  const was = sessionStorage.getItem(TAB) ?? '';
  sessionStorage.setItem(TAB, tab);
  if (!was || !wire) return was;
  let alive = false;
  const hear = (e: MessageEvent) => {
    if (e.data === 'here ' + was) alive = true;
  };
  wire.addEventListener('message', hear);
  wire.postMessage('who ' + was);
  await new Promise(r => setTimeout(r, 120));
  wire.removeEventListener('message', hear);
  return alive ? '' : was;
})();

wire?.addEventListener('message', e => {
  if (e.data === 'who ' + tab) wire.postMessage('here ' + tab);
});
