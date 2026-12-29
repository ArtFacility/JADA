// Built-in accounts mode: sign-in, first-run setup, password changes, and server user management.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { APP } from '../../engine/name.ts';
import { api, type About, type AccountPerson } from './api.ts';
import { file, leave, saveNow } from './draw/file.ts';
import { ed } from './draw/state.ts';
import { lib, loadPeople, oops, toast } from './store.ts';
import { Store } from './tiny.ts';
import { ask, confirmed, Dialog, I, Pop } from './ui.tsx';

export const about = new Store<{ v: About; known: boolean }>({
  v: { mode: 'local', version: '' },
  known: false,
});

export async function learn() {
  const v = await api.about();
  about.set({ v, known: true });
}

export function Gate({ children }: { children: ReactNode }) {
  const { v, known } = about.use(a => a);
  useEffect(() => {
    void learn();
  }, []);
  useEffect(() => {
    return lib.sub(() => {
      const dirty = file.v.item && !ed.v.look && file.v.save !== 'saved';
      if (lib.v.net === 'signedout' && about.v.v.mode === 'accounts' && about.v.v.user && !dirty) {
        if (file.v.item) void leave().finally(() => void learn());
        else void learn();
      }
    });
  }, []);
  if (!known) return null;
  if (v.mode === 'accounts' && !v.user) return <SignIn setup={!!v.setup} />;
  return <>{children}</>;
}

function SignIn({ setup }: { setup: boolean }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setWhy('');
    try {
      if (setup) await api.setup(code, name, pass);
      else await api.login(name, pass);
      await learn();
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      setWhy(m ? m[0]!.toUpperCase() + m.slice(1) : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="gate">
      <div className="col">
        <h1 className="row">
          <img src="mark.svg" width={28} height={28} alt="" />
          {APP}
        </h1>
        <p className="dim">
          {setup
            ? 'This server is new. Make the first account, which looks after the others.'
            : 'Sign in to your account on this server.'}
        </p>
        <form className="col" style={{ gap: 12 }} onSubmit={e => void submit(e)}>
          {setup && (
            <label>
              Setup code
              <input
                aria-label="Setup code"
                autoFocus
                value={code}
                onChange={e => setCode(e.target.value)}
                placeholder="From the server's log"
                autoComplete="off"
              />
            </label>
          )}
          <label>
            Name
            <input
              aria-label="Name"
              autoFocus={!setup}
              maxLength={24}
              value={name}
              onChange={e => setName(e.target.value)}
              autoComplete="username"
            />
          </label>
          <label>
            Password
            <input
              aria-label="Password"
              type="password"
              value={pass}
              onChange={e => setPass(e.target.value)}
              autoComplete={setup ? 'new-password' : 'current-password'}
              minLength={setup ? 8 : undefined}
            />
          </label>
          {setup && <p className="dim sm">At least eight characters.</p>}
          {why && <p role="alert" className="bad">{why}</p>}
          <button
            type="submit"
            className="main"
            disabled={busy || !name.trim() || !pass || (setup && !code.trim())}
          >
            {setup ? 'Make the account' : 'Sign in'}
          </button>
        </form>
      </div>
    </main>
  );
}

export function AccountMenu({ lookingOnly }: { lookingOnly?: boolean }) {
  const user = about.use(a => a.v.user);
  const [open, setOpen] = useState(false);
  if (!user) return null;

  const changePass = async () => {
    const oldPass = await ask('Current password', '', 'Next', true);
    if (!oldPass) return;
    const newPass = await ask('New password (at least eight characters)', '', 'Change', true);
    if (!newPass) return;
    await api.changePassword(oldPass, newPass);
    toast('Your password is changed. Other computers have to sign in again.');
  };

  return (
    <>
      <Pop
        i={I.person}
        tip="Account"
        label={
          <>
            {user.name}
            {lookingOnly ? ', looking only' : ''}
          </>
        }
      >
        {close => (
          <div className="col" style={{ width: 220, gap: 4 }}>
            <button
              onClick={() => {
                close();
                void changePass().catch(oops);
              }}
            >
              Change password…
            </button>
            {user.admin && (
              <button
                onClick={() => {
                  close();
                  setOpen(true);
                }}
              >
                People on this server…
              </button>
            )}
            <button
              onClick={() => {
                close();
                void saveNow()
                  .then(() => api.logout())
                  .then(() => {
                    about.set({ v: { ...about.v.v, user: undefined } });
                    location.reload();
                  })
                  .catch(oops);
              }}
            >
              Sign out
            </button>
          </div>
        )}
      </Pop>
      {open && <AccountsDialog myId={user.id} close={() => setOpen(false)} />}
    </>
  );
}

function AccountsDialog({ myId, close }: { myId: string; close: () => void }) {
  const [list, setList] = useState<AccountPerson[]>([]);
  const [name, setName] = useState('');
  const [pass, setPass] = useState('');
  const [admin, setAdmin] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api
      .accounts()
      .then(r => {
        setList(r.people);
        void loadPeople();
      })
      .catch(oops);

  useEffect(() => {
    void load();
  }, []);

  const update = (p: AccountPerson, patch: Parameters<typeof api.setAccount>[1]) => {
    setBusy(true);
    void api
      .setAccount(p.id, patch)
      .then(() => load(), oops)
      .finally(() => setBusy(false));
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || pass.length < 8 || busy) return;
    setBusy(true);
    void api
      .addAccount(name.trim(), pass, admin)
      .then(() => {
        toast(`${name.trim()} can sign in now.`);
        setName('');
        setPass('');
        setAdmin(false);
        return load();
      }, oops)
      .finally(() => setBusy(false));
  };

  return (
    <Dialog title="People on this server" close={close}>
      <div className="col" style={{ gap: 12 }}>
        <ul className="acct-list">
          {list.map(p => (
            <li key={p.id} className="row">
              <span className="grow cut">
                {p.name}
                {p.admin && <span className="dim"> (administrator)</span>}
                {p.off && <span className="dim"> (closed)</span>}
              </span>
              {p.id !== myId && (
                <>
                  <button
                    className="small"
                    disabled={busy}
                    onClick={() =>
                      void ask(`A new password for ${p.name}`, '', 'Set', true).then(n => {
                        if (n) {
                          update(p, { password: n });
                        }
                      })
                    }
                  >
                    New password
                  </button>
                  <button
                    className="small"
                    disabled={busy}
                    onClick={() => update(p, { admin: !p.admin })}
                  >
                    {p.admin ? 'No administrator' : 'Make administrator'}
                  </button>
                  <button
                    className="small"
                    disabled={busy}
                    onClick={() =>
                      void (p.off
                        ? Promise.resolve(true)
                        : confirmed(
                            `Close the account of ${p.name}?`,
                            'They are signed out at once. Existing projects stay, and the account can be opened again.',
                            'Close it',
                          )
                      ).then(y => {
                        if (y) update(p, { off: !p.off });
                      })
                    }
                  >
                    {p.off ? 'Open again' : 'Close'}
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
        <form className="col" onSubmit={add}>
          <h3>New account</h3>
          <div className="row">
            <input
              className="grow"
              aria-label="New account name"
              placeholder="Name"
              maxLength={24}
              value={name}
              onChange={e => setName(e.target.value)}
            />
            <input
              className="grow"
              aria-label="First password"
              type="password"
              placeholder="First password (8+ chars)"
              value={pass}
              onChange={e => setPass(e.target.value)}
              autoComplete="new-password"
            />
          </div>
          <div className="row">
            <label className="row grow sm">
              <input type="checkbox" checked={admin} onChange={e => setAdmin(e.target.checked)} />
              Administrator (manages accounts and sees all projects)
            </label>
            <button type="submit" className="main small" disabled={busy || !name.trim() || pass.length < 8}>
              Add account
            </button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}
