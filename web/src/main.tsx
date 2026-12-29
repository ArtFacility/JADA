import { pieceCheck, seen } from './draw/Piece.tsx';
import { fetchDoc } from './draw/file.ts';
import { history } from './draw/state.ts';
import '@fontsource-variable/inter/index.css';
import '@fontsource-variable/jetbrains-mono/index.css';
import './style.css';
import { Component, StrictMode, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { APP } from '../../engine/name.ts';
import { Sheet } from './Sheet.tsx';
import { ask, AskHost, I, IB, Icon, MenuHost, openMenu, TipHost } from './ui.tsx';
import { go, lib, mayEdit, mayOwn, oops, projects, refresh, setPref, toast, ui, type Room } from './store.ts';
import { LibraryRoom } from './Library.tsx';
import { DrawRoom } from './draw/Draw.tsx';
import { held, theScreen } from './draw/Canvas.tsx';
import { filling } from './draw/bucket.ts';
import './draw/frames.ts';
import { play, shows } from './draw/play.ts';
import { ed } from './draw/state.ts';
import { stats } from './draw/tools.ts';
import { session } from './draw/session.ts';
import { FileBar, FileDialogs } from './draw/Files.tsx';
import { file, openDrawing, reopen, tab } from './draw/file.ts';
import { NewDialog } from './New.tsx';
import { PeopleDialog } from './People.tsx';
import { api } from './api.ts';
import { PalettesRoom } from './pal/Room.tsx';
import { shared } from './draw/state.ts';
import { KeysDialog } from './Keys.tsx';
import { commands, find, nameOf, register } from './keys.ts';
import { about, AccountMenu, Gate } from './Account.tsx';

const ROOMS: [Room, string, string, string][] = [
  ['library', 'Library', I.library, '#7FB2D6'],
  ['draw', 'Draw', I.draw, '#9FE0D9'],
  ['palettes', 'Palettes', I.palettes, '#D6B07F'],
];

document.title = APP;

function Top() {
  const room = ui.use(u => u.room);
  const project = ui.use(u => u.project);
  const items = lib.use(l => l.items);
  const prefs = lib.use(l => l.prefs);
  const me = lib.use(l => l.me);
  const myRoles = lib.use(l => l.myRoles);
  void myRoles;
  const net = lib.use(l => l.net);
  const opened = file.use(f => !!f.item);

  const add = async () => {
    const n = await ask('Name of the new project', '', 'Add');
    if (n) {
      setPref('projects', [...new Set([...(lib.v.prefs.projects ?? []), n])]);
      ui.set({ project: n });
    }
  };

  const rename = async () => {
    const n = await ask('New name of the project', project, 'Rename');
    if (!n || n === project) return;
    try {
      await api.renameProject(project, n);
      setPref('projects', [...new Set((lib.v.prefs.projects ?? []).map(p => (p === project ? n : p)))]);
      await refresh();
      ui.set({ project: n });
    } catch (e) {
      oops(e);
    }
  };

  const menu = (e: React.MouseEvent) => openMenu(e, [
    { label: 'All projects', run: () => ui.set({ project: '' }) },
    '-',
    ...projects(items, prefs).map(p => ({ label: p, run: () => ui.set({ project: p }) })),
    '-',
    { label: 'New project…', run: () => void add(), off: me.role !== 'owner' && me.role !== 'editor' },
    ...(project ? [{ label: `Rename ${project}…`, run: () => void rename(), off: !mayOwn(project) }] : []),
    ...(project && mayOwn(project) ? [{ label: `People in ${project}…`, run: () => ui.set({ dlg: 'people' }) }] : []),
  ]);

  return (
    <header className="top">
      <h1>
        <img src="mark.svg" width={30} height={30} alt={APP} />
      </h1>
      <button className="project" aria-label="Project" data-tip="The game you are working on" onClick={menu}>
        <Icon p={I.folder} />
        <span className="cut">{project || 'All projects'}</span>
        <Icon p={I.down} s={10} />
      </button>
      <nav>
        {ROOMS.map(([id, name, icon, hue], i) => (
          <button
            key={id}
            className={room === id ? 'on' : ''}
            aria-current={room === id ? 'page' : undefined}
            data-tip={`${name}  ·  Alt+${i + 1}`}
            style={{ '--hue': hue } as React.CSSProperties}
            onClick={() => go(id)}
          >
            <Icon p={icon} />
            {name}
          </button>
        ))}
      </nav>
      {room === 'draw' && opened && <FileBar />}
      <div className="end row">
        {net && !(room === 'draw' && opened) && (
          <span className="bad sm cut">
            {net === 'offline' ? 'No connection to the server' : 'Your login has run out. Sign in again'}
          </span>
        )}
        {about.v.v.mode === 'accounts' ? (
          <AccountMenu lookingOnly={!!me.name && !mayEdit(project)} />
        ) : (
          me.name && (
            <span className="dim sm cut">
              {me.name}
              {!mayEdit(project) ? ', looking only' : ''}
            </span>
          )
        )}
        <IB i={I.help} tip="Shortcuts" k="?" run={() => ui.set({ sheet: true })} />
      </div>
    </header>
  );
}

function Toast() {
  const t = ui.use(u => u.toast);
  const bad = ui.use(u => u.toastBad);
  return t ? (
    <div className={`toast ${bad ? 'bad' : ''}`} role="status" onClick={() => ui.set({ toast: '' })}>
      {t}
    </div>
  ) : null;
}

const typing = (e: Event) =>
  e.target instanceof HTMLElement &&
  (/^(TEXTAREA|SELECT)$/.test(e.target.tagName) ||
    (e.target instanceof HTMLInputElement && !/^(range|checkbox|color)$/.test(e.target.type)) ||
    e.target.isContentEditable);

register(
  ...ROOMS.map(([id, name], i) => ({
    id: 'room-' + id,
    group: 'Everywhere',
    name,
    keys: [`Alt+${i + 1}`],
    run: () => go(id),
  })),
  {
    id: 'help',
    group: 'Everywhere',
    name: 'All shortcuts',
    keys: ['?'],
    run: () => ui.set({ sheet: true }),
  },
  {
    id: 'panels',
    group: 'Everywhere',
    name: 'Go to the panels with the keyboard',
    keys: ['F6'],
    run: () => {
      const l = [...document.querySelectorAll<HTMLElement>('.bar, .tools, .panel, .status, .top')];
      const i = l.findIndex(x => x.contains(document.activeElement));
      l[(i + 1) % l.length]?.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ focusVisible: true } as FocusOptions);
    },
  },
);

function parseLink(hash: string): { kind: 'todo' | 'open'; id: string } | null {
  const m = /^#(todo|open)=([^&]+)$/.exec(hash);
  if (!m) return null;
  let id = '';
  try {
    id = decodeURIComponent(m[2]!);
  } catch {
    return null;
  }
  return id ? { kind: m[1] as 'todo' | 'open', id } : null;
}

async function followHash(fresh: boolean): Promise<boolean> {
  const link = parseLink(location.hash);
  if (!link) return false;
  window.history.replaceState(null, '', location.pathname + location.search);
  if (!fresh) await refresh().catch(() => {});
  if (link.kind === 'open') {
    const it = lib.v.items.find(i => i.id === link.id && i.kind === 'drawing' && !i.deleted);
    if (!it || !(await openDrawing(it.id))) {
      ui.set({ room: 'library', dlg: '' });
      toast('That drawing is not here or you do not have access to it.', true);
    }
    return true;
  }
  const t = lib.v.todos.find(x => x.id === link.id);
  if (!t) {
    ui.set({ room: 'library', dlg: '', focusTodo: '' });
    toast('That to-do entry is not here or you do not have access to it.', true);
    return true;
  }
  ui.set({
    room: 'library',
    dlg: '',
    focusTodo: t.id,
    ...(ui.v.project && t.project !== ui.v.project ? { project: t.project } : {}),
  });
  return true;
}

function App() {
  const room = ui.use(u => u.room);

  useEffect(() => {
    refresh().then(async () => {
      if (!(await followHash(true)) && ui.v.room === 'draw') void reopen();
    }).catch(oops);
    const onHash = () => {
      void followHash(false);
    };
    addEventListener('hashchange', onHash);
    const where = () => (ui.v.room === 'draw' && ed.v.open ? (ed.v.quick ? ['draw', 'quick'] : ['draw']) : []);
    let flip: { code: string; t: number } | null = null;
    const rest = () => {
      if (flip) clearTimeout(flip.t);
      flip = null;
    };

    const down = (e: KeyboardEvent) => {
      if (typing(e) || document.querySelector('.veil')) return;
      const b = e.target instanceof HTMLElement && e.target.matches('button:focus-visible, input');
      if (b && [' ', 'Enter', 'Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      if (e.key === ' ' && ui.v.room === 'draw') {
        held.space = true;
        document.body.classList.add('hand');
        e.preventDefault();
        return;
      }
      if (e.key === 'Alt' && ui.v.room === 'draw') e.preventDefault();
      const c = find(nameOf(e), where());
      if (!c) return;
      e.preventDefault();
      if (!e.repeat || c.repeat) c.run();
      if (c.pace && !e.repeat) {
        rest();
        const again = () => {
          c.run();
          flip!.t = window.setTimeout(again, c.pace!());
        };
        flip = { code: e.code, t: window.setTimeout(again, Math.max(220, c.pace())) };
      }
    };

    const up = (e: Event) => {
      if (e.type === 'blur' || (e as KeyboardEvent).code === flip?.code) rest();
      if (e.type === 'blur' || (e as KeyboardEvent).key === ' ') {
        held.space = false;
        document.body.classList.remove('hand');
      }
    };

    addEventListener('keydown', down);
    addEventListener('keyup', up);
    addEventListener('blur', up);
    return () => {
      removeEventListener('hashchange', onHash);
      removeEventListener('keydown', down);
      removeEventListener('keyup', up);
      removeEventListener('blur', up);
    };
  }, []);

  return (
    <div className="app">
      <Top />
      {room === 'library' ? <LibraryRoom /> : room === 'draw' ? <DrawRoom /> : <PalettesRoom />}
      <Sheet />
      <KeysDialog />
      <NewDialog />
      <PeopleDialog />
      <FileDialogs />
    </div>
  );
}

/** For the browser tests: what is open, and the numbers they measure. */
Object.assign(globalThis, { jada: { ed, shared, file, tab, ui, stats, session, filling, play, shows, lib, commands, screen: theScreen, seen, history, fetchDoc, pieceCheck } });

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="empty" role="alert">
        <h1>Something went wrong displaying this screen.</h1>
        <p>Your unsaved drawing is kept in this browser — reload the page to continue.</p>
        <button className="main" onClick={() => location.reload()}>Reload</button>
      </main>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <Gate>
        <App />
      </Gate>
      <Toast />
      <MenuHost />
      <AskHost />
      <TipHost />
    </ErrorBoundary>
  </StrictMode>,
);
