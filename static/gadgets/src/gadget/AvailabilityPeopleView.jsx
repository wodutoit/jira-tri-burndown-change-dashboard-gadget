import React, { useState, useEffect } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import { localTodayISO } from './gadgetUtils';
import { fmtDay, dayName, n1, roleName, initials, avatarColour, WORKDAY_LABELS } from './availabilityUi';

// Roster: role, "can cover" roles, home region, working days, allocation and
// on-team dates per person, plus role minimums, the FTE baseline, custom
// non-working days and cover requests. Project admins edit everything; a
// person can edit their own region, working days and "can cover" roles.
// Each person's leave shows as a summary that expands into a list of blocks.
export default function AvailabilityPeopleView({ projectKey, meta, periods = [], periodWord = 'sprint', refreshKey, onChanged, onOpenLeave }) {
  const isAdmin = meta.perms.admin;
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [leave, setLeave] = useState(null); // { [accountId]: blocks }
  const [openLeave, setOpenLeave] = useState(() => new Set());
  const today = localTodayISO();

  const loadLeave = () => invoke('getTeamLeave', { projectKey, todayISO: localTodayISO() })
    .then(res => { if (res.error) setError(res.error); else setLeave(res.byPerson || {}); })
    .catch(e => setError(String(e.message || e)));
  useEffect(() => { loadLeave(); }, [projectKey, refreshKey]);
  const toggle = id => setOpenLeave(cur => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOpen = meta.team.members.length > 0 && meta.team.members.every(m => openLeave.has(m.accountId));
  const deleteBlock = async (accountId, blockId) => { if (await run(() => invoke('deleteLeaveBlock', { projectKey, accountId, blockId }))) loadLeave(); };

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
                <th style={{ ...S.th, width: 28, padding: '6px 4px' }}>
                  <button style={TOGGLE} onClick={() => setOpenLeave(allOpen ? new Set() : new Set(meta.team.members.map(m => m.accountId)))}
                    aria-label={allOpen ? 'Hide everyone\'s leave' : 'Show everyone\'s leave'} title={allOpen ? 'Hide all leave' : 'Show all leave'}>{allOpen ? '▾' : '▸'}</button>
                </th>
                <th style={S.th}>Person</th><th style={S.th}>Leave</th><th style={S.th}>Role on this team</th><th style={S.th}>Can cover</th>
                <th style={S.th}>Home region</th><th style={S.th}>Works</th><th style={S.th}>On this team</th>
                <th style={S.th}>Dates on team</th><th style={S.th} />
              </tr>
            </thead>
            <tbody>
              {meta.team.members.length === 0 && (
                <tr><td style={S.td} colSpan={10}>Nobody yet.{isAdmin ? ' Add people with the panel on the right.' : ' A project admin can add people.'}</td></tr>
              )}
              {meta.team.members.map(m => {
                const self = m.accountId === meta.me;
                const canProfile = isAdmin || self;
                const open = openLeave.has(m.accountId);
                const blocks = leave?.[m.accountId];
                return (
                  <React.Fragment key={m.accountId}>
                  <tr style={{ ...S.row, ...(open ? { background: 'var(--surface-sunken)' } : null) }}>
                    <td style={{ ...S.td, padding: '6px 4px' }}>
                      <button style={TOGGLE} onClick={() => toggle(m.accountId)} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} leave for ${m.displayName}`}>{open ? '▾' : '▸'}</button>
                    </td>
                    <td style={{ ...S.td, whiteSpace: 'nowrap' }}>
                      <span style={{ display: 'inline-grid', placeItems: 'center', width: 24, height: 24, borderRadius: '50%', background: avatarColour(m.accountId), color: '#fff', fontSize: 10, fontWeight: 700, marginRight: 8, verticalAlign: 'middle' }}>{initials(m.displayName)}</span>
                      {m.displayName}{self ? ' (you)' : ''}{m.inactive ? <span style={{ ...S.chip, marginLeft: 6, background: 'var(--filling-bg)', color: 'var(--filling-text)' }}>Inactive</span> : null}
                    </td>
                    <td style={{ ...S.td, padding: '4px 6px' }}>
                      <button onClick={() => toggle(m.accountId)} aria-expanded={open} style={SUMMARY}>
                        <LeaveSummary blocks={blocks} today={today} />
                      </button>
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
                      {isAdmin && (confirmRemove === m.accountId ? (
                        <>
                          <button style={{ ...S.dangerBtn, marginLeft: 6 }} disabled={busy} title="Their leave is deleted if they aren't on any other team."
                            onClick={async () => { await run(() => invoke('removeTeamMember', { projectKey, accountId: m.accountId })); setConfirmRemove(null); }}>Confirm remove</button>
                          <button style={{ ...S.smallBtn, marginLeft: 6 }} onClick={() => setConfirmRemove(null)}>Keep</button>
                        </>
                      ) : <button style={{ ...S.dangerBtn, marginLeft: 6 }} disabled={busy} onClick={() => setConfirmRemove(m.accountId)}>Remove</button>)}
                    </td>
                  </tr>
                  {open && (
                    <tr style={{ background: 'var(--surface-sunken)' }}>
                      <td style={{ ...S.td, borderTop: 'none' }} />
                      <td colSpan={9} style={{ ...S.td, borderTop: 'none', paddingTop: 0 }}>
                        <LeaveRows member={m} blocks={blocks} today={today} periods={periods} periodWord={periodWord} canEdit={canProfile} busy={busy}
                          onAdd={() => onOpenLeave(m.accountId)} onEdit={b => onOpenLeave(m.accountId, b)} onDelete={b => deleteBlock(m.accountId, b.id)} />
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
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

const TOGGLE = { border: 'none', background: 'none', color: 'var(--text-subtle)', cursor: 'pointer', fontSize: 12, padding: '2px 6px', borderRadius: 3, fontFamily: 'inherit' };
const SUMMARY = { border: 'none', background: 'none', color: 'var(--text)', cursor: 'pointer', textAlign: 'left', padding: '4px 6px', borderRadius: 4, fontFamily: 'inherit', fontSize: 12, lineHeight: 1.35, minWidth: 160 };

const blockStatus = (b, today) => (b.end < today ? 'past' : b.start <= today ? 'now' : 'next');
function blockLabel(b) {
  const day = d => `${dayName(d)} ${fmtDay(d)}`;
  if (b.start === b.end) return `${day(b.start)} ${b.start.slice(0, 4)}${b.startHalf ? ' (half day)' : ''}`;
  return `${day(b.start)}${b.startHalf ? ' (from midday)' : ''} – ${day(b.end)} ${b.end.slice(0, 4)}${b.endHalf ? ' (to midday)' : ''}`;
}

// One line per person: upcoming working days off and the next block.
function LeaveSummary({ blocks, today }) {
  if (!blocks) return <span style={{ color: 'var(--text-subtlest)' }}>…</span>;
  if (!blocks.length) return <span style={{ color: 'var(--text-subtlest)' }}>No leave</span>;
  const upcoming = blocks.filter(b => blockStatus(b, today) !== 'past');
  if (!upcoming.length) {
    return <span style={{ color: 'var(--text-subtle)' }}>No upcoming leave<span style={{ display: 'block', fontSize: 11, color: 'var(--text-subtlest)' }}>{blocks.length} taken in the last 18 months</span></span>;
  }
  const days = upcoming.reduce((a, b) => a + b.counted, 0);
  const next = upcoming[0];
  return (
    <span>
      <strong>{n1(days)} day{days === 1 ? '' : 's'} upcoming</strong>
      <span style={{ color: 'var(--text-subtlest)' }}> · {upcoming.length} block{upcoming.length > 1 ? 's' : ''}</span>
      <span style={{ display: 'block', fontSize: 11, color: 'var(--text-subtlest)', whiteSpace: 'nowrap' }}>{blockStatus(next, today) === 'now' ? 'Away now' : 'Next'}: {blockLabel(next)}</span>
    </span>
  );
}

// The expanded list: every leave block, its cost, the sprints it touches.
function LeaveRows({ member, blocks, today, periods, periodWord, canEdit, busy, onAdd, onEdit, onDelete }) {
  const first = (member.displayName || '').split(' ')[0];
  const th = { textAlign: 'left', fontWeight: 600, color: 'var(--text-subtlest)', padding: '4px 8px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', fontSize: 11 };
  const td = { padding: '5px 8px', borderBottom: '1px solid var(--border-subtle)', verticalAlign: 'middle' };
  const chip = (bg, fg) => ({ ...S.chip, background: bg, color: fg, textTransform: 'none', letterSpacing: 0 });
  return (
    <div style={{ borderLeft: '3px solid var(--brand)', padding: '6px 0 6px 12px', margin: '2px 0 6px', maxWidth: 860 }}>
      {!blocks ? <div style={{ fontSize: 12, color: 'var(--text-subtle)' }}>Loading leave…</div> : (
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
          <thead>
            <tr><th style={th}>Dates</th><th style={{ ...th, textAlign: 'right' }}>Working days</th><th style={th}>{periodWord === 'iteration' ? 'Iterations' : 'Sprints'}</th><th style={th}>Status</th><th style={th} /></tr>
          </thead>
          <tbody>
            {blocks.length === 0 && <tr><td style={{ ...td, color: 'var(--text-subtlest)' }} colSpan={5}>No leave recorded.</td></tr>}
            {blocks.map(b => {
              const st = blockStatus(b, today);
              const touched = periods.filter(p => p.start <= b.end && p.end >= b.start);
              return (
                <tr key={b.id} style={{ color: st === 'past' ? 'var(--text-subtlest)' : 'var(--text)' }}>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>{blockLabel(b)}</td>
                  <td style={{ ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{n1(b.counted)}</td>
                  <td style={td}>
                    {touched.length ? touched.map(p => <span key={p.id} style={{ ...chip('var(--info-bg)', 'var(--info-text)'), marginRight: 4 }}>{p.name}</span>) : '—'}
                  </td>
                  <td style={td}>
                    {st === 'now' && <span style={chip('var(--filling-bg)', 'var(--filling-text)')}>Away now</span>}
                    {st === 'next' && <span style={chip('var(--ok-bg)', 'var(--ok-text)')}>Upcoming</span>}
                    {st === 'past' && <span style={chip('var(--surface-hover)', 'var(--text-subtle)')}>Taken</span>}
                  </td>
                  <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {canEdit && (
                      <>
                        <button style={S.smallBtn} disabled={busy} onClick={() => onEdit(b)}>Edit</button>
                        <button style={{ ...S.dangerBtn, marginLeft: 6 }} disabled={busy} onClick={() => onDelete(b)} aria-label={`Delete leave ${blockLabel(b)}`}>Delete</button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
        {canEdit && <button style={S.smallBtn} onClick={onAdd}>+ Add leave for {first}</button>}
        <span style={{ fontSize: 11, color: 'var(--text-subtlest)' }}>
          Working days skip weekends, days {first} doesn't work and their region's public holidays. Leave older than 18 months is removed automatically.
        </span>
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
