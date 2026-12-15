import React, { useState, useEffect } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import { dayName, fmtDay, n1, roleName, initials, avatarColour } from './availabilityUi';

const WHY = { off: 'Away', half: 'Half day only', ph: 'Public holiday', nwd: 'Not a working day', we: 'Weekend', out: 'Not on the team', cov: 'Already covering', 'away-cover': 'Covering another team' };

// Plan cover for one role on one day: a teammate who lists the role under
// "can cover", or someone with that role on another team the viewer can browse.
// Cover from another team is saved as a proposal until they (or their space
// admin) confirm it.
export default function CoverDialog({ projectKey, role, date, roles, coverage, existingCovers, onClose, onSaved }) {
  const [candidates, setCandidates] = useState(null);
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    invoke('getCoverCandidates', { projectKey, role, date }).then(res => {
      if (res.error) { setError(res.error); setCandidates([]); return; }
      const list = res.candidates || [];
      setCandidates(list);
      const firstFree = list.find(c => c.state === 'av');
      if (firstFree) setSelected(firstFree);
    }).catch(e => { setError(String(e.message || e)); setCandidates([]); });
  }, [projectKey, role, date]);

  const save = async () => {
    if (!selected) return;
    setBusy(true); setError(null);
    try {
      const res = await invoke('saveCover', { projectKey, role, start: date, end: date, coverAccountId: selected.accountId, fromProjectKey: selected.sameTeam ? undefined : selected.projectKey });
      if (res.error) { setError(res.error); return; }
      onSaved?.(); onClose();
    } finally { setBusy(false); }
  };
  const remove = async (coverId) => {
    setBusy(true); setError(null);
    try {
      const res = await invoke('deleteCover', { projectKey, coverId });
      if (res.error) { setError(res.error); return; }
      onSaved?.(); onClose();
    } finally { setBusy(false); }
  };

  const rn = roleName(roles, role);
  return (
    <div style={S.dialogOverlay} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ ...S.dialogBox, width: 480 }} role="dialog" aria-label={`Plan ${rn} cover`}>
        <div style={S.dialogTitle}>Plan {rn} cover</div>
        <div style={{ fontSize: 13, color: 'var(--text-subtle)', margin: '6px 0 12px' }}>
          {dayName(date)} {fmtDay(date)}
          {coverage ? ` · ${n1(coverage.have)} of the ${n1(coverage.need)} ${rn} needed` : ''}
        </div>

        {existingCovers.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            {existingCovers.map(c => (
              <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, padding: '6px 0' }}>
                <span style={{ flex: 1 }}>
                  Covered by <strong>{c.displayName}</strong>{c.fromProjectKey ? ` (${c.fromProjectKey})` : ''}
                  {c.status === 'proposed' && <span style={{ ...S.chip, marginLeft: 6, background: 'var(--filling-bg)', color: 'var(--filling-text)' }}>Waiting for confirmation</span>}
                </span>
                <button style={S.dangerBtn} disabled={busy} onClick={() => remove(c.id)}>Remove</button>
              </div>
            ))}
          </div>
        )}

        {candidates === null ? (
          <div style={{ fontSize: 13, color: 'var(--text-subtle)' }}>Finding people who can cover…</div>
        ) : candidates.length === 0 ? (
          <div style={S.notice}>
            Nobody found. Teammates appear here when {rn} is in their “can cover” list on the People view; people on
            other teams appear when they have the {rn} role on a space you can see.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 280, overflowY: 'auto' }}>
            {candidates.map(c => {
              const free = c.state === 'av';
              const isSel = selected && selected.accountId === c.accountId && selected.projectKey === c.projectKey;
              return (
                <label key={`${c.projectKey}:${c.accountId}`} style={{ display: 'flex', alignItems: 'center', gap: 8, border: `1px solid ${isSel ? 'var(--brand)' : 'var(--border)'}`, borderRadius: 6, padding: '8px 10px', cursor: free ? 'pointer' : 'not-allowed', opacity: free ? 1 : 0.6 }}>
                  <input type="radio" name="cover" disabled={!free} checked={!!isSel} onChange={() => setSelected(c)} />
                  <span style={{ width: 26, height: 26, borderRadius: '50%', background: avatarColour(c.accountId), color: '#fff', fontSize: 11, fontWeight: 700, display: 'grid', placeItems: 'center' }}>{initials(c.displayName)}</span>
                  <span style={{ flex: 1, lineHeight: 1.3 }}>
                    <span style={{ fontWeight: 600 }}>{c.displayName}</span>
                    <span style={{ display: 'block', fontSize: 11, color: 'var(--text-subtlest)' }}>
                      {c.sameTeam ? `This team · ${roleName(roles, c.role)}, can cover ${rn}` : `${c.spaceName} · ${roleName(roles, c.role)}`}
                    </span>
                  </span>
                  <span style={{ ...S.chip, background: free ? 'var(--ok-bg)' : 'var(--filling-bg)', color: free ? 'var(--ok-text)' : 'var(--filling-text)' }}>{free ? 'Available' : (WHY[c.state] || c.state)}</span>
                </label>
              );
            })}
          </div>
        )}
        <div style={{ ...S.hint, marginTop: 10 }}>
          Cover from another team is sent as a proposal until that person or a project admin of their space confirms it.
          Once confirmed, the day counts for this team and is taken off theirs.
        </div>
        {error && <div style={{ ...S.error, marginTop: 8 }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
          <button style={S.smallBtn} onClick={onClose}>Cancel</button>
          <button style={S.btn} disabled={busy || !selected} onClick={save}>{busy ? 'Saving…' : selected && !selected.sameTeam ? 'Send cover request' : 'Save cover'}</button>
        </div>
      </div>
    </div>
  );
}
