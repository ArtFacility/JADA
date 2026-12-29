import { useState } from 'react';
import { api, type ProjectRole, type RoleGrant } from './api.ts';
import { lib, mayOwn, oops, refresh, ui } from './store.ts';
import { Dialog } from './ui.tsx';

const NONE: Record<string, RoleGrant> = {};

export function PeopleDialog() {
  const dlg = ui.use(u => u.dlg);
  const project = ui.use(u => u.project);
  const grants = lib.use(l => l.projectRoles[project]) ?? NONE;
  const people = lib.use(l => l.people);
  const me = lib.use(l => l.me);
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<ProjectRole>('editor');
  const [busy, setBusy] = useState(false);

  if (dlg !== 'people' || !project || !mayOwn(project)) return null;
  const close = () => ui.set({ dlg: '' });

  const save = async (uid: string, uname: string, nextRole: ProjectRole | '') => {
    setBusy(true);
    try {
      await api.setProjectRole(project, uid, uname, nextRole);
      await refresh();
    } catch (e) {
      oops(e);
    } finally {
      setBusy(false);
    }
  };

  const rows = new Map<string, { id: string; name: string; role: ProjectRole | '' }>();
  for (const p of people) {
    if (p.role === 'owner' || p.id === me.id) continue;
    rows.set(p.id, { id: p.id, name: p.name || p.id, role: grants[p.id]?.role ?? '' });
  }
  for (const [uid, g] of Object.entries(grants)) {
    const cur = rows.get(uid);
    rows.set(uid, { id: uid, name: cur?.name || g.name || uid, role: g.role });
  }

  return (
    <Dialog title={`People in ${project}`} close={close}>
      <div className="col">
        <p className="sm dim">
          The app owner has every project. Everybody else gets only the projects listed here, by their fixed id.
        </p>
        {rows.size > 0 ? (
          <div className="col">
            {[...rows.values()].map(p => (
              <label key={p.id} className="row">
                <span className="grow cut" data-tip={p.id}>{p.name}</span>
                <select
                  aria-label={`Role for ${p.name}`}
                  disabled={busy}
                  value={p.role}
                  onChange={e => void save(p.id, p.name, e.target.value as ProjectRole | '')}
                >
                  <option value="">No access</option>
                  <option value="viewer">Viewer (looks only)</option>
                  <option value="editor">Editor (draws and ticks off)</option>
                  <option value="owner">Owner (changes people too)</option>
                </select>
              </label>
            ))}
          </div>
        ) : (
          <p className="sm dim">No people added to {project} yet.</p>
        )}
        <form
          className="row"
          onSubmit={e => {
            e.preventDefault();
            if (!id.trim() || busy) return;
            void save(id.trim(), name.trim() || id.trim(), role).then(() => {
              setId('');
              setName('');
            });
          }}
        >
          <input
            aria-label="User id"
            placeholder="User id"
            value={id}
            onChange={e => setId(e.target.value)}
            style={{ width: 110 }}
          />
          <input
            aria-label="Name"
            placeholder="Name"
            value={name}
            onChange={e => setName(e.target.value)}
            style={{ width: 110 }}
          />
          <select
            aria-label="Role to give"
            value={role}
            onChange={e => setRole(e.target.value as ProjectRole)}
          >
            <option value="viewer">Viewer</option>
            <option value="editor">Editor</option>
            <option value="owner">Owner</option>
          </select>
          <button className="main small" disabled={busy || !id.trim()}>Give</button>
        </form>
      </div>
    </Dialog>
  );
}
