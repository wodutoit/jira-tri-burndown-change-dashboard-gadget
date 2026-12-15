import React, { useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';

// Optional "Return issue type" picker shared by TRI Rework and TRI Kanban
// Rework. Blank = feature off (the gadget behaves exactly as before). The saved
// value is the issue-type *name*; if a previously-saved name is no longer a
// subtask type in the chosen space it's kept in the list so it never silently
// disappears from the dropdown.
export default function ReturnTypeSection({ title, projectKey, value, onChange }) {
  const [types, setTypes] = useState([]);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!projectKey) { setTypes([]); return undefined; }
    let ignore = false;
    invoke('getProjectSubtaskTypes', { projectKey })
      .then(r => {
        if (ignore) return;
        setTypes(r.types || []);
        setError(r.error || null);
      })
      .catch(e => { if (!ignore) setError(String(e)); });
    return () => { ignore = true; };
  }, [projectKey]);

  const names = types.map(t => t.name);
  const options = value && !names.includes(value) ? [value, ...names] : names;

  return (
    <div style={S.section}>
      <div style={S.label}>{title}</div>
      <select
        style={S.select}
        value={value || ''}
        onChange={e => onChange(e.target.value)}
        disabled={!projectKey}
      >
        <option value="">None — don’t track Returns</option>
        {options.map(n => <option key={n} value={n}>{n}</option>)}
      </select>
      {error && <div style={S.error}>Couldn’t load issue types: {error}</div>}
      <div style={S.hint}>
        Optional. Pick the subtask type your team uses for test/review failures (e.g. “Return”). Those subtasks are
        then counted per parent ticket, along with how many times each one moved backwards between statuses, and are
        no longer counted as ordinary rework events.
      </div>
    </div>
  );
}
