import React, { useState, useEffect } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import { fmtDay, n1, roleName } from './availabilityUi';

// Add or edit a block of leave for one person, with a live preview of what it
// costs (working days counted, weekends/holidays skipped, coverage gaps it
// would create). Also lists and deletes the person's existing leave.
// There is deliberately no reason, type or notes field.
export default function LeaveDialog({ projectKey, people, roles, initialAccountId, initialStart, initialBlock, onClose, onSaved }) {
  const [accountId, setAccountId] = useState(initialAccountId || people[0]?.accountId || '');
  const [form, setForm] = useState(initialBlock
    ? { id: initialBlock.id, start: initialBlock.start, end: initialBlock.end, startHalf: !!initialBlock.startHalf, endHalf: !!initialBlock.endHalf }
    : { id: null, start: initialStart || '', end: initialStart || '', startHalf: false, endHalf: false });
  const [preview, setPreview] = useState(null);
  const [existing, setExisting] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const loadExisting = () => {
    if (!accountId) return;
    invoke('getPersonLeave', { projectKey, accountId }).then(res => setExisting(res.leave || [])).catch(() => {});
  };
  useEffect(loadExisting, [accountId]);

  // Debounced preview.
  useEffect(() => {
    setPreview(null);
    if (!accountId || !form.start || !form.end) return undefined;
    if (form.end < form.start) { setPreview({ error: 'Choose an end date on or after the start date.' }); return undefined; }
    const t = setTimeout(() => {
      invoke('previewLeaveBlock', { projectKey, accountId, block: form })
        .then(res => setPreview(res))
        .catch(e => setPreview({ error: String(e.message || e) }));
    }, 300);
    return () => clearTimeout(t);
  }, [accountId, form.start, form.end, form.startHalf, form.endHalf]);

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const res = await invoke('saveLeaveBlock', { projectKey, accountId, block: form });
      if (res.error) { setError(res.error); return; }
      onSaved?.();
      onClose();
    } finally { setBusy(false); }
  };
  const remove = async (blockId) => {
    setBusy(true); setError(null);
    try {
      const res = await invoke('deleteLeaveBlock', { projectKey, accountId, blockId });
      if (res.error) { setError(res.error); return; }
      loadExisting();
      onSaved?.();
    } finally { setBusy(false); }
  };

  const singleDay = form.start && form.start === form.end;
  const person = people.find(p => p.accountId === accountId);
  const newGaps = preview?.newGaps || [];

  return (
    <div style={S.dialogOverlay} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ ...S.dialogBox, width: 480 }} role="dialog" aria-label="Add leave">
        <div style={S.dialogTitle}>{form.id ? 'Edit leave' : 'Add leave'}</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 14 }}>
          <label style={S.fieldLabel}>Person
            <select value={accountId} onChange={e => { setAccountId(e.target.value); setForm(f => ({ ...f, id: null })); }} style={{ ...S.select, marginTop: 4 }} disabled={people.length < 2}>
              {people.map(p => <option key={p.accountId} value={p.accountId}>{p.displayName} · {roleName(roles, p.role)}</option>)}
            </select>
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <label style={S.fieldLabel}>From
              <input type="date" value={form.start} onChange={e => setForm(f => ({ ...f, start: e.target.value, end: f.end && f.end >= e.target.value ? f.end : e.target.value }))} style={{ ...S.textInput, width: '100%', marginTop: 4 }} />
            </label>
            <label style={S.fieldLabel}>To
              <input type="date" value={form.end} min={form.start || undefined} onChange={e => setForm(f => ({ ...f, end: e.target.value }))} style={{ ...S.textInput, width: '100%', marginTop: 4 }} />
            </label>
            <label style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center' }}>
              <input type="checkbox" checked={form.startHalf} onChange={e => setForm(f => ({ ...f, startHalf: e.target.checked }))} />
              {singleDay ? 'Half day' : 'Starts at midday'}
            </label>
            {!singleDay && (
              <label style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={form.endHalf} onChange={e => setForm(f => ({ ...f, endHalf: e.target.checked }))} />
                Ends at midday
              </label>
            )}
          </div>

          {preview && (preview.error ? <div style={S.error}>{preview.error}</div> : (
            <div style={S.notice}>
              Counts as <strong>{n1(preview.counted)} working day{preview.counted === 1 ? '' : 's'}</strong>.
              {' '}Skips {preview.skippedNonWorking} non-working day{preview.skippedNonWorking === 1 ? '' : 's'}
              {preview.holidays?.length ? ` and ${preview.holidays.length} public holiday${preview.holidays.length > 1 ? 's' : ''} (${preview.holidays.join(', ')})` : ''}.
            </div>
          ))}
          {newGaps.length > 0 && (
            <div style={{ ...S.error, color: 'var(--over-text)', background: 'var(--over-bg)' }}>
              <strong>New coverage gap{newGaps.length > 1 ? 's' : ''}:</strong>{' '}
              {roleName(roles, person?.role)} drops below its minimum on {newGaps.map(g => fmtDay(g.date)).join(', ')}.
              You can plan cover from the red cells after saving.
            </div>
          )}
          {error && <div style={S.error}>{error}</div>}

          {existing.length > 0 && (
            <div>
              <div style={{ ...S.fieldLabel, marginBottom: 4 }}>Existing leave for {person?.displayName}</div>
              <div style={{ maxHeight: 140, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 4 }}>
                {existing.map(b => (
                  <div key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderBottom: '1px solid var(--border-subtle)', fontSize: 12 }}>
                    <span style={{ flex: 1 }}>
                      {b.start === b.end ? fmtDay(b.start) : `${fmtDay(b.start)} – ${fmtDay(b.end)}`} {b.end.slice(0, 4)}
                      {b.startHalf ? (b.start === b.end ? ' · half day' : ' · starts midday') : ''}{b.endHalf ? ' · ends midday' : ''}
                    </span>
                    <button style={S.smallBtn} disabled={busy} onClick={() => setForm({ id: b.id, start: b.start, end: b.end, startHalf: !!b.startHalf, endHalf: !!b.endHalf })}>Edit</button>
                    <button style={S.dangerBtn} disabled={busy} onClick={() => remove(b.id)}>Delete</button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button style={S.smallBtn} onClick={onClose}>Cancel</button>
            <button style={S.btn} disabled={busy || !form.start || !form.end || form.end < form.start || !accountId} onClick={save}>
              {busy ? 'Saving…' : form.id ? 'Save changes' : 'Add leave'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
