import { around, moved, toDoc, zoomStep, type View } from '../../../engine/view.ts';
import { take } from './clip.ts';
import { notePointer } from './liveWatch.ts';
import { pen } from './play.ts';
import { area, change as setOption, ed, set, setView } from './state.ts';
import { down, frameBox, grab, guideAt, type Act, type Hold, type Pt } from './tools.ts';

export interface CanvasInputOptions {
  el: HTMLElement;
  draw: () => void;
  drawOverlay: () => void;
  at: (e: { clientX: number; clientY: number }) => [number, number];
  held: { space: boolean; shift: boolean };
}

export interface CanvasInputHandle {
  cleanup: () => void;
  flushEnd: () => void;
  pointer: () => [number, number] | null;
}

/** Binds pointer, wheel, keyboard, and drop handlers for the drawing stage. */
export function bindCanvasInput({ el, draw, drawOverlay, at, held }: CanvasInputOptions): CanvasInputHandle {
  let act: Act | null = null;
  let mouse: [number, number] | null = null;
  let pan: { x: number; y: number; view: View; turn: boolean } | null = null;
  let id = -1;
  let erasing = false;

  const pt = (e: PointerEvent): Pt => {
    const q = at(e);
    const [x, y] = toDoc(ed.v.view, area.w, area.h, ...q);
    return {
      x,
      y,
      p: e.pointerType === 'pen' ? Math.min(0.999, e.pressure) : 1,
      sx: q[0],
      sy: q[1],
    };
  };

  const hold = (e: PointerEvent, erase: boolean): Hold => ({
    shift: e.shiftKey,
    ctrl: e.ctrlKey || e.metaKey,
    alt: e.altKey,
    erase,
  });

  const end = () => {
    id = -1;
    pen.down = false;
    pan = null;
    el.style.cursor = '';
    const a = act;
    act = null;
    a?.up({ shift: false, ctrl: false, alt: false, erase: erasing });
    draw();
  };

  const flushEnd = () => {
    if (act) end();
  };

  const cursor = (p: Pt) => {
    const g = frameBox() && grab(p);
    const t = ed.v.tool;
    el.style.cursor = g
      ? g.kind === 'move'
        ? 'move'
        : g.kind === 'turn'
          ? 'grab'
          : g.x && g.y
            ? g.x * g.y > 0
              ? 'nwse-resize'
              : 'nesw-resize'
            : g.x
              ? 'ew-resize'
              : 'ns-resize'
      : t === 'guide'
        ? ['default', 'ew-resize', 'ns-resize'][guideAt(p) < 0 ? 0 : 1 + (guideAt(p) % 2)]!
        : t === 'hand'
          ? 'grab'
          : t === 'move'
            ? 'move'
            : '';
  };

  const press = (e: PointerEvent) => {
    if (!ed.v.open || ((act || pan) && e.pointerId !== id)) return;
    if (act || pan) end(); /* the button was let go where the page could not see it */
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    el.setPointerCapture(e.pointerId);
    id = e.pointerId;
    if (e.button === 1 || (e.button === 0 && held.space)) {
      const [x, y] = at(e);
      pan = { x, y, view: ed.v.view, turn: held.space && e.shiftKey };
      el.style.cursor = 'grabbing';
      return draw();
    }
    if (e.button !== 0 && e.button !== 2 && e.button !== 5) return;
    erasing = e.button !== 0;
    pen.down = true;
    act = down(pt(e), hold(e, erasing));
  };

  const move = (e: PointerEvent) => {
    mouse = at(e);
    held.shift = e.shiftKey;
    if (e.pointerId !== id && (act || pan)) return;
    if (pan) {
      const [x, y] = mouse;
      if (pan.turn) {
        const a =
          Math.atan2(y - area.h / 2, x - area.w / 2) -
          Math.atan2(pan.y - area.h / 2, pan.x - area.w / 2);
        let t = pan.view.turn + a;
        if (e.ctrlKey) t = (Math.round(t / (Math.PI / 12)) * Math.PI) / 12;
        setView(around(pan.view, area.w, area.h, area.w / 2, area.h / 2, { turn: t }));
      } else {
        setView(moved(pan.view, x - pan.x, y - pan.y));
      }
      return;
    }
    if (act) {
      const l = e.getCoalescedEvents?.() ?? [];
      const pts = (l.length ? l : [e]).map(pt);
      act.move(pts, hold(e, erasing));
      const last = pts.at(-1);
      if (last) notePointer(last.x, last.y, true);
      draw();
    } else {
      if (!ed.v.look) {
        const q = toDoc(ed.v.view, area.w, area.h, ...mouse);
        notePointer(q[0], q[1], false);
      }
      drawOverlay();
    }
  };

  const lift = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    id = -1;
    pen.down = false;
    if (pan) {
      pan = null;
      el.style.cursor = '';
    }
    if (act) {
      const a = act;
      act = null;
      const p = pt(e);
      a.up(hold(e, erasing));
      notePointer(p.x, p.y, false);
    } else {
      cursor(pt(e));
    }
    draw();
  };

  const stop = () => {
    id = -1;
    pen.down = false;
    if (act) {
      const a = act;
      act = null;
      a.drop();
    }
    pan = null;
    draw();
  };

  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    if (act) return;
    const [x, y] = at(e);
    const v = ed.v.view;
    if (e.altKey) {
      return setOption({
        size: Math.max(
          1,
          Math.min(
            500,
            Math.round(
              set().size * (e.deltaY < 0 ? 1.12 : 1 / 1.12) + (e.deltaY < 0 ? 0.5 : -0.5),
            ),
          ),
        ),
      });
    }
    if (e.shiftKey) return setView(moved(v, -(e.deltaX || e.deltaY), 0));
    setView(
      around(v, area.w, area.h, x, y, {
        zoom:
          Math.abs(e.deltaY) < 30 && e.deltaMode === 0
            ? v.zoom * Math.exp(-e.deltaY * 0.01)
            : zoomStep(v.zoom, e.deltaY < 0 ? 1 : -1),
      }),
    );
  };

  const leave = () => {
    if (!act) {
      mouse = null;
      drawOverlay();
    }
  };
  const no = (e: Event) => e.preventDefault();
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && act) {
      e.stopImmediatePropagation();
      stop();
    } else if (e.key === 'Shift') {
      held.shift = true;
      drawOverlay();
    }
  };
  const off = (e: KeyboardEvent) => {
    if (e.key === 'Shift') {
      held.shift = false;
      drawOverlay();
    }
  };

  const on: [string, EventListener, AddEventListenerOptions?][] = [
    ['pointerdown', press as EventListener],
    ['pointermove', move as EventListener],
    ['pointerup', lift as EventListener],
    [
      'pointercancel',
      ((e: PointerEvent) => {
        if (e.pointerId === id) end();
      }) as EventListener,
    ],
    ['pointerleave', leave],
    ['wheel', wheel as EventListener, { passive: false }],
    ['contextmenu', no],
    ['auxclick', no],
    ['mousedown', no],
    ['dragover', no],
    [
      'drop',
      ((e: DragEvent) => {
        e.preventDefault();
        const f = [...(e.dataTransfer?.files ?? [])].find(x => x.type.startsWith('image/'));
        if (f) void take(f);
      }) as EventListener,
    ],
  ];
  for (const [n, f, p] of on) el.addEventListener(n, f, p);
  addEventListener('keydown', key, true);
  addEventListener('keyup', off);

  return {
    flushEnd,
    pointer: () => (pan ? null : mouse),
    cleanup: () => {
      pen.down = false;
      for (const [n, f] of on) el.removeEventListener(n, f);
      removeEventListener('keydown', key, true);
      removeEventListener('keyup', off);
    },
  };
}
