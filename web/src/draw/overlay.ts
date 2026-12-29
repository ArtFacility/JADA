// Everything drawn over the picture that is no part of it: the brush, the edge of the selection, handles, axes.
import { outline } from '../../../engine/select.ts';
import type { Tiles } from '../../../engine/tiles.ts';
import { setOf } from '../../../engine/tilemap.ts';
import { matrix, toDoc, toScreen } from '../../../engine/view.ts';
import { area, ed, hint } from './state.ts';
import { frameBox, handles } from './tools.ts';
import { remoteCursor } from './liveWatch.ts';
import { session } from './session.ts';

let edge: { sel: Tiles; path: Path2D | null } | null = null;

function edgeOf(sel: Tiles): Path2D | null {
  if (edge?.sel === sel) return edge.path;
  const l = outline(sel);
  let path: Path2D | null = null;
  if (l) {
    path = new Path2D();
    for (let i = 0; i < l.length; i += 4) {
      path.moveTo(l[i]!, l[i + 1]!);
      path.lineTo(l[i + 2]!, l[i + 3]!);
    }
  }
  edge = { sel, path };
  return path;
}

export function overlay(pen: CanvasRenderingContext2D, mouse: [number, number] | null, held: { shift: boolean }): void {
  const v = ed.v;
  const { w, h } = area;
  const z = v.view.zoom;
  const at = (x: number, y: number) => toScreen(v.view, w, h, x, y);
  const s = session.v.s;
  pen.setTransform(1, 0, 0, 1, 0, 0);
  pen.clearRect(0, 0, w, h);
  if (!v.open) return;

  const both = (draw: () => void, width = 1) => {
    pen.lineWidth = width + 2;
    pen.strokeStyle = '#000a';
    pen.setLineDash([]);
    draw();
    pen.lineWidth = width;
    pen.strokeStyle = '#fff';
    draw();
  };
  const lines = (p: readonly (readonly [number, number])[], shut: boolean) => {
    pen.beginPath();
    p.forEach((q, i) => (i ? pen.lineTo(q[0], q[1]) : pen.moveTo(q[0], q[1])));
    if (shut) pen.closePath();
  };

  const tl = setOf(v.doc, v.layer);
  if (tl) {
    if (v.grid && z * Math.min(tl.w, tl.h) >= 8) {
      pen.lineWidth = 1;
      pen.setLineDash([]);
      pen.strokeStyle = '#3FB5AC88';
      pen.beginPath();
      for (let x = 0; x <= v.doc.w; x += tl.w) {
        pen.moveTo(...at(x, 0));
        pen.lineTo(...at(x, v.doc.h));
      }
      for (let y = 0; y <= v.doc.h; y += tl.h) {
        pen.moveTo(...at(0, y));
        pen.lineTo(...at(v.doc.w, y));
      }
      pen.stroke();
    }
    if (mouse && v.tool === 'tile') {
      const [x, y] = toDoc(v.view, w, h, ...mouse);
      const c = Math.floor(x / tl.w) * tl.w;
      const r = Math.floor(y / tl.h) * tl.h;
      if (x >= 0 && y >= 0 && x < v.doc.w && y < v.doc.h) {
        both(() => {
          lines([at(c, r), at(c + tl.w, r), at(c + tl.w, r + tl.h), at(c, r + tl.h)], true);
          pen.stroke();
        });
      }
    }
  }

  const u = v.doc.ui;
  if (u && (v.tool === 'guide' || v.grid)) {
    for (const g of ['room', 'cut'] as const) {
      const s = u[g];
      const on = v.tool === 'guide' && v.guide === g;
      if (!on && s.every(n => !n)) continue;
      const X = [s[0], v.doc.w - s[2]];
      const Y = [s[1], v.doc.h - s[3]];
      const ends = [
        ...X.flatMap(x => [[at(x, 0), at(x, v.doc.h)]]),
        ...Y.flatMap(y => [[at(0, y), at(v.doc.w, y)]]),
      ] as [number, number][][];
      pen.setLineDash(g === 'room' ? [3, 4] : []);
      for (const width of on ? [3, 1] : [1]) {
        pen.lineWidth = width;
        pen.strokeStyle = width > 1 ? '#000a' : (g === 'cut' ? '#3FB5AC' : '#f0b54a') + (on ? '' : 'aa');
        for (const e of ends) {
          lines(e, false);
          pen.stroke();
        }
      }
      pen.setLineDash([]);
      if (on) {
        for (const e of ends) {
          for (const [x, y] of e) {
            pen.fillStyle = g === 'cut' ? '#3FB5AC' : '#f0b54a';
            pen.fillRect(x - 4, y - 4, 8, 8);
          }
        }
      }
    }
  }

  if (v.mirror.x || v.mirror.y) {
    pen.lineWidth = 1;
    pen.setLineDash([6, 5]);
    pen.strokeStyle = '#3FB5AC';
    for (const [a, b] of [
      ...(v.mirror.x ? [[[v.doc.w / 2, 0], [v.doc.w / 2, v.doc.h]]] : []),
      ...(v.mirror.y ? [[[0, v.doc.h / 2], [v.doc.w, v.doc.h / 2]]] : []),
    ] as [number, number][][]) {
      lines([at(...a!), at(...b!)], false);
      pen.stroke();
    }
  }

  if (v.sel && s?.kind !== 'float') {
    const p = edgeOf(v.sel);
    if (p) {
      const m = matrix(v.view);
      const [ox, oy] = at(0, 0);
      const dash = Math.floor(performance.now() / 120) % 8;
      pen.setTransform(m[0], m[1], m[2], m[3], ox, oy);
      pen.lineWidth = 1 / z;
      pen.setLineDash([]);
      pen.strokeStyle = '#000';
      pen.stroke(p);
      pen.setLineDash([4 / z, 4 / z]);
      pen.lineDashOffset = dash / z;
      pen.strokeStyle = '#fff';
      pen.stroke(p);
      pen.setTransform(1, 0, 0, 1, 0, 0);
      pen.lineDashOffset = 0;
    }
  }

  if (hint.path) {
    const p: [number, number][] = [];
    for (let i = 0; i < hint.path.length; i += 2) {
      p.push(at(hint.path[i]!, hint.path[i + 1]!));
    }
    both(() => {
      lines(p, true);
      pen.stroke();
    });
  }

  const f = frameBox();
  if (f) {
    const c = f.c.map(q => at(...q));
    both(() => {
      lines(c, true);
      pen.stroke();
    });
    pen.setLineDash([]);
    for (const q of handles(f.c)) {
      const [x, y] = at(...q);
      pen.fillStyle = '#121318';
      pen.fillRect(x - 5, y - 5, 10, 10);
      pen.strokeStyle = '#9FE0D9';
      pen.lineWidth = 1;
      pen.strokeRect(x - 4.5, y - 4.5, 9, 9);
    }
  }

  if (s && s.kind !== 'float') {
    pen.setLineDash([]);
    s.pts.forEach((q, i) => {
      const [x, y] = at(...q);
      pen.beginPath();
      pen.arc(x, y, 5, 0, 7);
      pen.fillStyle = i === s.hold ? '#3FB5AC' : '#121318';
      pen.fill();
      pen.strokeStyle = '#9FE0D9';
      pen.lineWidth = 1.5;
      pen.stroke();
    });
  }

  const rc = v.look ? remoteCursor() : null;
  if (rc) {
    const [rx, ry] = at(rc.x, rc.y);
    const rr = Math.max(4, (rc.size * z) / 2);
    pen.save();
    pen.lineWidth = rc.down ? 2.5 : 1.5;
    pen.setLineDash(rc.down ? [] : [4, 3]);
    pen.strokeStyle = '#3FB5AC';
    pen.beginPath();
    pen.arc(rx, ry, rr, 0, 7);
    pen.stroke();
    if (rc.name) {
      pen.font = '11px Inter Variable, system-ui, sans-serif';
      const tw = pen.measureText(rc.name).width;
      const lx = Math.round(rx + rr + 6);
      const ly = Math.round(ry - 18);
      pen.fillStyle = 'rgba(18, 19, 24, 0.9)';
      pen.fillRect(lx, ly, tw + 10, 18);
      pen.strokeStyle = '#3FB5AC';
      pen.lineWidth = 1;
      pen.setLineDash([]);
      pen.strokeRect(lx + 0.5, ly + 0.5, tw + 9, 17);
      pen.fillStyle = '#9FE0D9';
      pen.fillText(rc.name, lx + 5, ly + 13);
    }
    pen.restore();
  }

  if (!mouse || s?.kind === 'float') return;
  const t = v.tool;
  if (held.shift && hint.last && ['brush', 'eraser', 'shade'].includes(t)) {
    pen.setLineDash([5, 4]);
    both(() => {
      lines([at(...hint.last!), mouse], false);
      pen.stroke();
    });
    pen.setLineDash([]);
  }
  if (!['brush', 'eraser', 'shade', 'curve', 'shape'].includes(t)) return;
  const r = v.sets[t].size * z / 2;
  if (r < 2.5) return;
  both(() => {
    pen.beginPath();
    if (v.sets[t].square) {
      const a = v.view.turn;
      const c = Math.cos(a) * r;
      const q = Math.sin(a) * r;
      for (const [i, [x, y]] of [[-1, -1], [1, -1], [1, 1], [-1, 1]].entries()) {
        (i ? pen.lineTo : pen.moveTo).call(pen, mouse[0] + x! * c - y! * q, mouse[1] + x! * q + y! * c);
      }
      pen.closePath();
    } else {
      pen.arc(mouse[0], mouse[1], r, 0, 7);
    }
    pen.stroke();
  });
}
