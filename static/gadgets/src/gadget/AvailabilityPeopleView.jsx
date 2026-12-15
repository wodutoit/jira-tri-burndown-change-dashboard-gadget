import React, { useState, useEffect } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import { localTodayISO } from './gadgetUtils';
import { fmtDay, n1, roleName, initials, avatarColour, WORKDAY_LABELS } from './availabilityUi';

// Roster: role, "can cover" roles, home region, working days, allocation and
// on-team dates per person, plus role minimums, the FTE baseline, custom
// non-working days and cover requests. Project admins edit everything; a
// person can edit their own region, working days and "can cover" roles.
export default function AvailabilityPeopleView({ projectKey, meta, onChanged, onOpenLeave }) {
  const isAdmin = meta.perms.admin;
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(null);

  const run = async (fn) => {
    setBusy(true); setError(null);
    try {
      const res = await fn();
      if (res?.error) { setError(res.error); return false; }
      onChanged?.();
      return true;
    } catch (e) { setError(String(e.message || e)); return false; } finally { setBusy(false); }
  };

  const saveMember = (m, patch) => {
    const next = { ...m, ...patch };
    if (isAdmin) {
      return run(() => invoke('saveTeamMember', {
        projectKey, accountId: m.accountId, role: next.role, allocationPct: next.allocationPct,
        from: next.from || null, to: next.to || null, region: next.region || null, workDays: next.workDays, canCover: next.canCover,
      }));
    }
    return run(() => invoke('updatePersonProfile', { projectKey, accountId: m.accountId, region: next.region || null, workDays: next.workDays, canCover: next.canCover }));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && <div style={S.error}>{error}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 300px', gap: 16, alignItems: 'start' }} className="avail-two">
        <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
          <table style={{ ...S.table, minWidth: 820 }}>
            <thead>
              <tr>
                <th style={S.th}>Person</th><th style={S.th}>Role on this team</th><th style={S.th}>Can cover</th>
                <th style={S.th}>Home region</th><th style={S.th}>Works</th><th style={S.th}>On this team</th>
                <th style={S.th}>Dates on team</th><th style={S.th} />
              </tr>
            </thead>
            <tbody>
              {meta.team.members.length === 0 && (
                <tr><td style={S.td} colSpan={8}>Nobody yet.{isAdmin ? ' Add people with the panel on the right.' : ' A project admin can add people.'}</td></tr>
              )}
              {meta.team.members.map(m => {
                const self = m.accountId === meta.me;
                const canProfile = isAdmin || self;
                return (
                  <tr key={m.accountId} style={S.row}>
                    <td style={{ ...S.td, whiteSpace: 'nowrap' }}>
                      <span style={{ display: 'inline-grid', placeItems: 'center', width: 24, height: 24, borderRadius: '50%', background: avatarColour(m.accountId), color: '#fff', fontSize: 10, fontWeight: 700, marginRight: 8, verticalAlign: 'middle' }}>{initials(m.displayName)}</span>
                      {m.displayName}{self ? ' (you)' : ''}{m.inactive ? <span style={{ ...S.chip, marginLeft: 6, background: 'var(--filling-bg)', color: 'var(--filling-text)' }}>Inactive</span> : null}
                    </td>
                    <td style={S.td}>
                      <select value={m.role} disabled={!isAdmin || busy} onChange={e => saveMember(m, { role: e.target.value })} style={{ ...S.select, width: 'auto' }} aria-label={`Role for ${m.displayName}`}>
                        {meta.roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                      </select>
                    </td>
                    <td style={S.td}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', maxWidth: 230 }}>
                        {(m.canCover || []).map(id => (
                          <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, padding: '2px 6px', borderRadius: 10, background: 'var(--cov-bg)', color: 'var(--cov-text)', whiteSpace: 'nowrap' }}>
                            {roleName(meta.roles, id)}
                            {canProfile && <button aria-label={`Remove ${roleName(meta.roles, id)}`} disabled={busy} onClick={() => saveMember(m, { canCover: m.canCover.filter(x => x !== id) })} style={{ border: 'none', background: 'none', color: 'inherit', cursor: 'pointer', padding: 0, fontFamily: 'inherit' }}>✕</button>}
                          </span>
                        ))}
                        {canProfile && meta.roles.some(r => r.id !== m.role && !(m.canCover || []).includes(r.id)) && (
                          <select value="" disabled={busy} onChange={e => e.target.value && saveMember(m, { canCover: [...(m.canCover || []), e.target.value] })}
                            style={{ ...S.phaseSelect, flex: 'none', width: 'auto', fontSize: 11, padding: '2px 4px' }} aria-label={`Add a role ${m.displayName} can cover`}>
                            <option value="">Add…</option>
                            {meta.roles.filter(r => r.id !== m.role && !(m.canCover || []).includes(r.id)).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                          </select>
                        )}
                        {!canProfile && !(m.canCover || []).length && <span style={{ color: 'var(--text-subtlest)' }}>—</span>}
                      </div>
                    </td>
                    <td style={S.td}>
                      <select value={m.region || ''} disabled={!canProfile || busy} onChange={e => saveMember(m, { region: e.target.value })} style={{ ...S.select, width: 'auto', maxWidth: 210 }} aria-label={`Home region for ${m.displayName}`}>
                        <option value="">Choose a region…</option>
                        {meta.regions.map(r => <option key={r.code} value={r.code}>{r.label}</option>)}
                      </select>
                    </td>
                    <td style={S.td}>
                      <div style={{ display: 'inline-flex', gap: 2 }}>
                        {WORKDAY_LABELS.map(([d, l]) => {
                          const on = (m.workDays || [1, 2, 3, 4, 5]).includes(d);
                          return (
                            <button key={d} disabled={!canProfile || busy} aria-pressed={on} aria-label={`Works day ${d}`}
                              onClick={() => saveMember(m, { workDays: on ? m.workDays.filter(x => x !== d) : [...m.workDays, d] })}
                              style={{ width: 22, height: 22, borderRadius: 3, border: 'none', fontSize: 11, fontWeight: 700, cursor: canProfile ? 'pointer' : 'default', background: on ? 'var(--info-bg)' : 'var(--surface-sunken)', color: on ? 'var(--info-text)' : 'var(--text-subtlest)', fontFamily: 'inherit' }}>{l}</button>
                          );
                        })}
                      </div>
                    </td>
                    <td style={{ ...S.td, whiteSpace: 'nowrap' }}>
                      <AllocationInput value={m.allocationPct} disabled={!isAdmin || busy} onCommit={v => saveMember(m, { allocationPct: v })} /> %
                    </td>
                    <td style={{ ...S.td, whiteSpace: 'nowrap', fontSize: 12 }}>
                      {isAdmin ? (
                        <>
                          <input type="date" value={m.from || ''} disabled={busy} onChange={e => saveMember(m, { from: e.target.value || null })} style={{ ...S.numInput, width: 128 }} aria-label="On team from" />
                          {' – '}
                          <input type="date" value={m.to || ''} disabled={busy} onChange={e => saveMember(m, { to: e.target.value || null })} style={{ ...S.numInput, width: 128 }} aria-label="On team to" />
                        </>
                      ) : (m.from || m.to ? `${m.from ? fmtDay(m.from) : '…'} – ${m.to ? fmtDay(m.to) : '…'}` : '—')}
                    </td>
                    <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {canProfile && <button style={S.smallBtn} onClick={() => onOpenLeave(m.accountId)}>Leave…</button>}
                      {isAdmin && (confirmRemove === m.accountId ? (
                        <>
                          <button style={{ ...S.dangerBtn, marginLeft: 6 }} disabled={busy} title="Their leave is deleted if they aren't on any other team."
                            onClick={async () => { await run(() => invoke('removeTeamMember', { projectKey, accountId: m.accountId })); setConfirmRemove(null); }}>Confirm remove</button>
                          <button style={{ ...S.smallBtn, marginLeft: 6 }} onClick={() => setConfirmRemove(null)}>Keep</button>
                        </>
                      ) : <button style={{ ...S.dangerBtn, marginLeft: 6 }} disabled={busy} onClick={() => setConfirmRemove(m.accountId)}>Remove</button>)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {isAdmin && <AddPersonPanel projectKey={projectKey} meta={meta} run={run} busy={busy} />}
          <RoleMinimumsPanel projectKey={projectKey} meta={meta} run={run} busy={busy} />
          <BaselinePanel projectKey={projectKey} meta={meta} run={run} busy={busy} />
        </div>
      </div>
      <CustomDaysPanel projectKey={projectKey} meta={meta} run={run} busy={busy} />
      <CoverRequestsPanel projectKey={projectKey} meta={meta} run={run} />
      <div style={S.hint}>
        Only each person's Atlassian account ID is stored; names are looked up from Jira when this page loads. Leave
        records dates only, with no reason or notes, and is deleted automatically after 18 months.
      </div>
    </div>
  );
}

function AllocationInput({ value, disabled, onCommit }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input type="number" min={0} max={100} value={v} disabled={disabled} style={S.numInput}
      onChange={e => setV(e.target.value)}
      onBlur={() => { const n = Math.max(0, Math.min(100, Math.round(Number(v)))); if (Number.isFinite(n) && n !== value) onCommit(n); else setV(value); }} />
  );
}

const panel = { border: '1px solid var(--border)', borderRadius: 6, padding: 12, background: 'var(--surface-sunken)', display: 'flex', flexDirection: 'column', gap: 8 };

function AddPersonPanel({ projectKey, meta, run, busy }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [picked, setPicked] = useState(null);
  const [role, setRole] = useState(meta.roles[0]?.id || 'dev');
  const [region, setRegion] = useState('');
  const [searchError, setSearchError] = useState(null);

  useEffect(() => {
    setSearchError(null);
    if (picked || query.trim().length < 2) { setResults([]); return undefined; }
    const t = setTimeout(() => {
      invoke('searchAvailabilityUsers', { projectKey, query }).then(res => {
        if (res.error) setSearchError(res.error);
        const onTeam = new Set(meta.team.members.map(m => m.accountId));
        setResults((res.users || []).filter(u => !onTeam.has(u.accountId)));
      }).catch(e => setSearchError(String(e.message || e)));
    }, 300);
    return () => clearTimeout(t);
  }, [query, picked]);

  const add = async () => {
    const ok = await run(() => invoke('saveTeamMember', { projectKey, accountId: picked.accountId, role, region: region || null, allocationPct: 100 }));
    if (ok) { setPicked(null); setQuery(''); setRegion(''); }
  };

  return (
    <div style={panel}>
      <strong style={{ fontSize: 13 }}>Add a person</strong>
      {picked ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <span style={{ flex: 1 }}>{picked.displayName}</span>
          <button style={S.iconBtn} onClick={() => setPicked(null)} aria-label="Choose someone else">✕</button>
        </div>
      ) : (
        <div>
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search Jira users…" style={{ ...S.textInput, width: '100%' }} aria-label="Search Jira users" />
          {results.length > 0 && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 4, background: 'var(--surface)', marginTop: 4, maxHeight: 180, overflowY: 'auto' }}>
              {results.map(u => (
                <button key={u.accountId} onClick={() => { setPicked(u); setResults([]); }}
                  style={{ display: 'flex', width: '100%', alignItems: 'center', gap: 8, padding: '6px 8px', border: 'none', background: 'transparent', color: 'var(--text)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, textAlign: 'left' }}>
                  <span style={{ display: 'inline-grid', placeItems: 'center', width: 22, height: 22, borderRadius: '50%', background: avatarColour(u.accountId), color: '#fff', fontSize: 10, fontWeight: 700 }}>{initials(u.displayName)}</span>
                  {u.displayName}
                </button>
              ))}
            </div>
          )}
          {searchError && <div style={{ ...S.hint, color: 'var(--over-text)' }}>{searchError}</div>}
        </div>
      )}
      <label style={S.fieldLabel}>Role on this team
        <select value={role} onChange={e => setRole(e.target.value)} style={{ ...S.select, marginTop: 4 }}>
          {meta.roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </label>
      <label style={S.fieldLabel}>Home region
        <select value={region} onChange={e => setRegion(e.target.value)} style={{ ...S.select, marginTop: 4 }}>
          <option value="">Choose a region…</option>
          {meta.regions.map(r => <option key={r.code} value={r.code}>{r.label}</option>)}
        </select>
      </label>
      <div style={S.hint}>Region and working days belong to the person and apply on every team they're on. Role and allocation are per team.</div>
      <button style={S.btn} disabled={!picked || busy} onClick={add}>Add to team</button>
    </div>
  );
}

function RoleMinimumsPanel({ projectKey, meta, run, busy }) {
  const [draft, setDraft] = useState(meta.team.roleMinimums || {});
  useEffect(() => setDraft(meta.team.roleMinimums || {}), [JSON.stringify(meta.team.roleMinimums)]);
  const isAdmin = meta.perms.admin;
  const changed = JSON.stringify(draft) !== JSON.stringify(meta.team.roleMinimums || {});
  return (
    <div style={panel}>
      <strong style={{ fontSize: 13 }}>Coverage rules</strong>
      <div style={S.hint}>The fewest people each role needs on a working day. Leave blank for no minimum. Allocation and half days count.</div>
      {meta.roles.map(r => (
        <label key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <span style={{ flex: 1 }}>{r.name}</span>
          <input type="number" min={0} max={20} step={0.5} disabled={!isAdmin || busy} value={draft[r.id] ?? ''}
            onChange={e => setDraft(d => { const n = { ...d }; if (e.target.value === '' || Number(e.target.value) <= 0) delete n[r.id]; else n[r.id] = Number(e.target.value); return n; })}
            style={S.numInput} aria-label={`Minimum ${r.name} per day`} />
        </label>
      ))}
      {isAdmin && <button style={S.smallBtn} disabled={!changed || busy} onClick={() => run(() => invoke('setRoleMinimums', { projectKey, minimums: draft }))}>Save coverage rules</button>}
    </div>
  );
}

function BaselinePanel({ projectKey, meta, run, busy }) {
  const { baselineFte, baselineSetAt, fteNow } = meta.team;
  return (
    <div style={panel}>
      <strong style={{ fontSize: 13 }}>Team size baseline</strong>
      <div style={{ fontSize: 13 }}>
        Team today: <strong>{n1(fteNow)} FTE</strong><br />
        Baseline: <strong>{baselineFte ? `${n1(baselineFte)} FTE` : 'not recorded'}</strong>{baselineSetAt ? ` (since ${fmtDay(baselineSetAt)})` : ''}
      </div>
      <div style={S.hint}>
        Record the team's size when you set Base Capacity. Suggested capacity then drops when someone leaves and rises
        when someone joins. Without a baseline, today's team size is used, so a smaller team still gets the full Base Capacity.
      </div>
      {meta.perms.admin && (
        <div style={{ display: 'flex', gap: 6 }}>
          <button style={S.smallBtn} disabled={busy} onClick={() => run(() => invoke('setBaselineFte', { projectKey, todayISO: localTodayISO() }))}>Record today's team as baseline</button>
          {baselineFte ? <button style={S.smallBtn} disabled={busy} onClick={() => run(() => invoke('setBaselineFte', { projectKey, clear: true }))}>Clear</button> : null}
        </div>
      )}
    </div>
  );
}

function CustomDaysPanel({ projectKey, meta, run, busy }) {
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const days = meta.customDays || [];
  const isAdmin = meta.perms.admin;
  const save = (next) => run(() => invoke('setCustomDays', { projectKey, days: next }));
  return (
    <div style={panel}>
      <strong style={{ fontSize: 13 }}>Custom days for this space</strong>
      <div style={S.hint}>Non-working days for everyone on this team, such as a shutdown or an offsite. Public holidays come from each person's region.</div>
      {days.length === 0 ? <div style={{ fontSize: 12, color: 'var(--text-subtlest)' }}>None.</div> : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {days.map(d => (
            <span key={d.date} style={{ ...S.chip, textTransform: 'none', letterSpacing: 0, fontSize: 12, background: 'var(--info-bg)', color: 'var(--info-text)', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
              {fmtDay(d.date)} {d.date.slice(0, 4)} · {d.name}
              {isAdmin && <button aria-label={`Remove ${d.name}`} disabled={busy} onClick={() => save(days.filter(x => x.date !== d.date))} style={{ border: 'none', background: 'none', color: 'inherit', cursor: 'pointer', fontFamily: 'inherit' }}>✕</button>}
            </span>
          ))}
        </div>
      )}
      {isAdmin && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <input type="date" value={date} onChange={e => setDate(e.target.value)} style={S.textInput} aria-label="Custom day date" />
          <input value={name} maxLength={100} onChange={e => setName(e.target.value)} placeholder="Name, e.g. Team offsite" style={{ ...S.textInput, flex: 1, minWidth: 160 }} aria-label="Custom day name" />
          <button style={S.smallBtn} disabled={!date || busy} onClick={async () => { if (await save([...days, { date, name: name || 'Non-working day' }])) { setDate(''); setName(''); } }}>Add day</button>
        </div>
      )}
    </div>
  );
}

function CoverRequestsPanel({ projectKey, meta, run }) {
  const [data, setData] = useState(null);
  const load = () => invoke('getCoverRequests', { projectKey }).then(res => setData(res)).catch(() => {});
  useEffect(() => { load(); }, [projectKey]);
  if (!data || !(data.requests || []).length) return null;
  const respond = async (r, accept) => {
    if (await run(() => invoke('respondCover', { projectKey, coveredProjectKey: r.projectKey, accountId: r.accountId, coverId: r.id, accept }))) load();
  };
  return (
    <div style={panel}>
      <strong style={{ fontSize: 13 }}>Cover for other teams</strong>
      {data.requests.map(r => {
        const canRespond = data.canRespondAll || r.accountId === meta.me;
        return (
          <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, flexWrap: 'wrap' }}>
            <span style={{ flex: 1, minWidth: 220 }}>
              <strong>{r.displayName}</strong> covering {roleName(meta.roles, r.role)} for <strong>{r.spaceName}</strong>, {r.start === r.end ? fmtDay(r.start) : `${fmtDay(r.start)} – ${fmtDay(r.end)}`}
            </span>
            {r.status === 'proposed' ? (
              canRespond ? (
                <>
                  <button style={S.smallBtn} onClick={() => respond(r, true)}>Accept</button>
                  <button style={S.dangerBtn} onClick={() => respond(r, false)}>Decline</button>
                </>
              ) : <span style={{ ...S.chip, background: 'var(--filling-bg)', color: 'var(--filling-text)' }}>Waiting for confirmation</span>
            ) : <span style={{ ...S.chip, background: 'var(--cov-bg)', color: 'var(--cov-text)' }}>Confirmed</span>}
          </div>
        );
      })}
      <div style={S.hint}>Confirmed cover takes that day off this team's availability.</div>
    </div>
  );
}
