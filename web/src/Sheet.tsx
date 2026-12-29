// The sheet of shortcuts: made from the list of commands, so it is never out of date.
import { commands, keysOf } from './keys.ts';
import { ui } from './store.ts';
import { Dialog } from './ui.tsx';

const MOUSE: [string, string][] = [
  ['Left', 'Draw'],
  ['Right', 'Erase'],
  ['Alt+click', 'Take the colour under the pointer'],
  ['Shift+click', 'A straight line from where the last one ended'],
  ['Wheel', 'Zoom at the pointer'],
  ['Alt+wheel', 'Size of the brush'],
  ['Middle, or Space+drag', 'Move the canvas'],
  ['Shift+Space+drag', 'Turn it'],
  ['Escape', 'Drop what you are drawing'],
];

export function Sheet() {
  const on = ui.use(u => u.sheet);
  const close = () => ui.set({ sheet: false });
  if (!on) return null;
  const groups = [...new Set(commands.map(c => c.group))];
  return (
    <Dialog title="Shortcuts" close={close}>
      <div className="sheet">
        <section>
          <h3>Mouse and pen on the canvas</h3>
          <dl>
            {MOUSE.map(([k, t]) => (
              <div key={k}>
                <dt><kbd>{k}</kbd></dt>
                <dd>{t}</dd>
              </div>
            ))}
          </dl>
        </section>
        {groups.map(g => (
          <section key={g}>
            <h3>{g}</h3>
            <dl>
              {commands
                .filter(c => c.group === g && keysOf(c).length && !/^(shove|nudge(Right|Up|Down))/.test(c.id))
                .map(c => (
                  <div key={c.id}>
                    <dt>
                      {keysOf(c).slice(0, 2).map(k => (
                        <kbd key={k}>{k}</kbd>
                      ))}
                    </dt>
                    <dd>
                      {c.id === 'nudgeLeft'
                        ? 'and the other arrows: move what is selected, with Shift by 10'
                        : c.name}
                    </dd>
                  </div>
                ))}
            </dl>
          </section>
        ))}
      </div>
      <div className="row">
        <button onClick={() => ui.set({ sheet: false, keys: true })}>Change keys…</button>
        <button className="main end" autoFocus onClick={close}>Close</button>
      </div>
    </Dialog>
  );
}
