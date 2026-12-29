// The screen where every key can be changed.
import { useEffect, useState } from 'react';
import { commands, FORBIDDEN, keysOf, nameOf, type Command } from './keys.ts';
import { lib, setPref, ui } from './store.ts';
import { confirmed, Dialog, I, IB } from './ui.tsx';

export function KeysDialog() {
  const shown = ui.use(u => u.keys);
  const prefs = lib.use(l => l.prefs);
  const [wait, setWait] = useState<{ c: Command; i: number } | null>(null);
  const [note, setNote] = useState('');
  const [q, setQ] = useState('');
  const close = () => ui.set({ keys: false });

  const own = (prefs.keys ?? {}) as Record<string, string[]>;
  const set = (c: Command, keys: string[]) => setPref('keys', { ...own, [c.id]: keys });

  useEffect(() => {
    if (!wait) return;
    const f = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape' && wait.c.id !== 'escape') {
        setWait(null);
        return;
      }
      const n = nameOf(e);
      if (!n) return;
      if (FORBIDDEN.has(n)) {
        setNote(`${n} belongs to the browser and never reaches this page. Take another one.`);
        return;
      }
      const c = wait.c;
      const other = commands.find(x => x !== c && keysOf(x).includes(n) && clash(x, c));
      const l = [...keysOf(c)];
      l[wait.i] = n;
      setWait(null);
      const mine = [...new Set(l)];
      if (!other) {
        setNote('');
        set(c, mine);
        return;
      }
      void confirmed(
        `${n} is taken`,
        `It already does this: ${other.name}. Take it away from there?`,
        'Take it',
      ).then(y => {
        if (y) {
          setPref('keys', {
            ...own,
            [other.id]: keysOf(other).filter(k => k !== n),
            [c.id]: mine,
          });
          setNote(`${other.name} has lost ${n}.`);
        }
      });
    };
    addEventListener('keydown', f, true);
    return () => removeEventListener('keydown', f, true);
  }, [wait, prefs]);

  if (!shown) return null;

  const on = {
    /** The keys of a command that do something else in quick mode. */
    quick: (c: Command) =>
      c.where === 'quick'
        ? ''
        : keysOf(c).filter(x => commands.some(q => q.where === 'quick' && keysOf(q).includes(x))).join(', '),
  };
  const groups = [...new Set(commands.map(c => c.group))];
  const preset = (prefs.keyset ?? '') as string;
  const find = (c: Command) => !q || (c.name + ' ' + keysOf(c).join(' ')).toLowerCase().includes(q.toLowerCase());

  return (
    <Dialog title="Keys" close={close}>
      <div className="col keyscreen">
        <div className="row wrap">
          <span className="dim">Where programs disagree, like</span>
          <span className="seg">
            {([['', 'Both'], ['pdn', 'Paint.NET'], ['csp', 'Clip Studio Paint']] as const).map(([id, name]) => (
              <button
                key={id}
                className={`small ${preset === id ? 'on' : ''}`}
                aria-pressed={preset === id}
                onClick={() => setPref('keyset', id)}
              >
                {name}
              </button>
            ))}
          </span>
          <input
            type="search"
            aria-label="Find a key"
            placeholder="Find"
            value={q}
            onChange={e => setQ(e.target.value)}
            className="end"
            style={{ width: 150 }}
          />
          <button
            className="small"
            disabled={!Object.keys(own).length}
            onClick={() => {
              setPref('keys', {});
              setNote('All keys are back to how they were.');
            }}
          >
            Reset all
          </button>
        </div>
        <p className="sm" role="status">
          {note && <>{note} </>}
          {wait
            ? `Press the new key for "${wait.c.name}". Escape keeps the old one.`
            : note
              ? ''
              : 'Click a key to change it.'}
        </p>
        <div className="keylist">
          {groups.map(g => {
            const l = commands.filter(c => c.group === g && find(c));
            return l.length ? (
              <section key={g}>
                <h3>{g}</h3>
                {l.map(c => {
                  const ks = keysOf(c);
                  return (
                    <div key={c.id} className="row">
                      <span className="grow cut">{c.name}</span>
                      {on.quick(c) && (
                        <span className="dim sm" data-tip="Quick mode takes its keys first">
                          not in quick mode: {on.quick(c)}
                        </span>
                      )}
                      {ks.map((x, i) => (
                        <button
                          key={x}
                          className={`small key ${wait?.c === c && wait.i === i ? 'on' : ''}`}
                          aria-label={`${c.name}: ${x}`}
                          onClick={() => {
                            setNote('');
                            setWait({ c, i });
                          }}
                        >
                          {x}
                        </button>
                      ))}
                      <IB
                        i={I.plus}
                        s={11}
                        tip={`Another key for ${c.name}`}
                        run={() => setWait({ c, i: ks.length })}
                      />
                      <IB
                        i={I.x}
                        s={10}
                        tip={`No key for ${c.name}`}
                        off={!ks.length}
                        run={() => set(c, [])}
                      />
                      {own[c.id] && (
                        <IB
                          i={I.undo}
                          s={12}
                          tip="As it was"
                          run={() => {
                            const { [c.id]: _, ...rest } = own;
                            setPref('keys', rest);
                          }}
                        />
                      )}
                    </div>
                  );
                })}
              </section>
            ) : null;
          })}
        </div>
        <div className="row">
          <button className="main end" onClick={close}>Close</button>
        </div>
      </div>
    </Dialog>
  );
}

/** Quick mode takes its keys before the others on purpose, so the same key may do one thing there and another elsewhere. */
const clash = (a: Command, b: Command) => (a.where === 'quick') === (b.where === 'quick');
