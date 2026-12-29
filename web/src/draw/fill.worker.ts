// Fills are worked out here, so the page stays quick while a big one runs.
import { fill, type FillJob } from '../../../engine/fill.ts';

onmessage = (e: MessageEvent<{ n: number; job: FillJob }>) => {
  const { n, job } = e.data;
  try {
    const area = fill(job);
    (postMessage as (m: unknown, t: Transferable[]) => void)(
      { n, area },
      [...area.values()].map(t => t.buffer),
    );
  } catch (x) {
    postMessage({ n, error: String(x) });
  }
};
