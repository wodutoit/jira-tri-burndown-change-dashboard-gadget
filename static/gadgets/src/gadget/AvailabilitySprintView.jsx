import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import CoverDialog from './CoverDialog';
import { dayName, dowISO, fmtDay, n1, pct, toneOf, TONE, roleName, initials, avatarColour } from './availabilityUi';

const CELL = { height: 32, minWidth: 36, borderRadius: 4, display: 'grid', placeItems: 'center', fontSize: 11, fontWeight: 700, userSelect: 'none', touchAction: 'none' };
const STATE_STYLE = {
  av: { background: 'var(--ok-bg)' },
  off: { background: 'var(--filling)', color: '#3b2500' },
  half: { background: 'linear-gradient(135deg, var(--filling) 0 50%, var(--ok-bg) 50% 100%)', color: '#3b2500' },
  ph: { background: 'var(--info-bg)', color: 'var(--info-text)', border: '1px dashed var(--info-border)', cursor: 'help' },
  we: { background: 'repeating-linear-gradient(45deg, var(--surface-sunken) 0 4px, var(--surface-hover) 4px 8px)', minWidth: 14 },
  nwd: { background: 'var(--surface-sunken)', color: 'var(--text-subtlest)' },
  out: { background: 'transparent', color: 'var(--text-subtlest)' },
  cov: { background: 'var(--cov-bg)', color: 'var(--cov-text)' },
  'away-cover': { background: 'var(--cov-bg)', color: 'var(--cov-text)' },
};
const EDITABLE = new Set(['av', 'off', 'half']);
const nextValue = v => (v === 0 ? 1 : v === 1 ? 0.5 : 0);
const valueOf = s => (s === 'off' ? 1 : s === 'half' ? 0.5 : 0);
const stateOf = v => (v === 1 ? 'off' : v === 0.5 ? 'half' : 'av');

function Legend() {
  const items = [['av', 'Available'], ['off', 'Away'], ['half', 'Half day'], ['ph', 'Public holiday (by region)'], ['nwd', 'Not a working day'], ['cov', 'Covering another role or team']];
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 11, color: 'var(--text-subtle)' }}>
      {items.map(([k, l]) => (
        <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <i style={{ ...STATE_STYLE[k], width: 14, height: 14, minWidth: 14, borderRadius: 3, display: 'inline-block', border: '1px solid var(--border)' }} />{l}
        </span>
      ))}
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
        <i style={{ width: 14, height: 14, borderRadius: 3, display: 'inline-block', background: 'var(--over)' }} />Coverage gap
      </span>
    </div>
  );
}

export default function AvailabilitySprintView({ projectKey, meta, period, baseSp, isKanban, refreshKey, onChanged }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(null); // { accountId, changes: { date: value } }
  const [toast, setToast] = useState(null);
  const [cover, setCover] = useState(null); // { role, date }
  const [applying, setApplying] = useState(false);
  const paintRef = useRef(null);
  const toastTimer = useRef(null);

  // Only the most recently started request may update the screen.
  const reqId = useRef(0);
  const load = useCallback(async () => {
    if (!period) return;
    const id = ++reqId.current;
    setLoading(true); setError(null);
    try {
      const res = await invoke('getTeamAvailability', { projectKey, start: period.start, end: period.end, baseSp });
      if (id !== reqId.current) return;
      if (res.error) setError(res.error); else setData(res);
    } catch (e) {
      if (id === reqId.current) setError(String(e.message || e));
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [projectKey, period?.start, period?.end, baseSp]);
  useEffect(() => { load(); }, [load, refreshKey]);

  const canEditRow = accountId => meta.perms.admin || accountId === meta.me;
  const minimums = meta.team.roleMinimums || {};
  const coverageRoles = Object.keys(minimums).filter(r => minimums[r] > 0);

  const effectiveState = (row, date) => {
    const st = row.states[date];
    if (pending && pending.accountId === row.accountId && date in pending.changes && EDITABLE.has(st.s)) return { s: stateOf(pending.changes[date]) };
    return st;
  };

  const commit = async (p) => {
    const changes = Object.entries(p.changes).map(([date, value]) => ({ date, value }));
    if (!changes.length) { setPending(null); return; }
    try {
      const res = await invoke('setLeaveDays', { projectKey, accountId: p.accountId, changes });
      if (res.error) { setError(res.error); setPending(null); return; }
      clearTimeout(toastTimer.current);
      setToast({ accountId: p.accountId, undo: res.undo });
      toastTimer.current = setTimeout(() => setToast(null), 5000);
      await load();
      onChanged?.();
    } finally {
      setPending(null);
    }
  };

  // Painting: pointer down on an editable cell picks the new value, moving
  // across the same row applies it, pointer up saves the whole run at once.
  const startPaint = (row, date, st) => {
    if (!canEditRow(row.accountId) || !EDITABLE.has(st.s)) return;
    const value = nextValue(valueOf(st.s));
    paintRef.current = { accountId: row.accountId, anchor: date, value, changes: { [date]: value } };
    setPending({ accountId: row.accountId, changes: { [date]: value } });
  };
  useEffect(() => {
    const move = e => {
      const p = paintRef.current;
      if (!p) return;
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-cell]');
      if (!el || el.dataset.account !== p.accountId) return;
      // A drag covers every editable day from where it started to where the
      // pointer is now, so fast moves that skip cells still mark the whole run.
      const row = data?.rows.find(r => r.accountId === p.accountId);
      if (!row) return;
      const [a, b] = [p.anchor, el.dataset.date].sort();
      const changes = {};
      for (const d of data.dates) {
        if (d >= a && d <= b && EDITABLE.has(row.states[d].s)) changes[d] = p.value;
      }
      if (JSON.stringify(changes) === JSON.stringify(p.changes)) return;
      p.changes = changes;
      setPending({ accountId: p.accountId, changes });
    };
    const up = () => {
      const p = paintRef.current;
      if (!p) return;
      paintRef.current = null;
      commit(p);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    return () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); };
  });

  const undo = async () => {
    if (!toast) return;
    const t = toast;
    setToast(null);
    const res = await invoke('restoreLeave', { projectKey, accountId: t.accountId, leave: t.undo });
    if (res.error) setError(res.error);
    load(); onChanged?.();
  };

  const applyCapacity = async (value) => {
    setApplying(true);
    try {
      const res = isKanban
        ? await invoke('setIterationCapacity', { projectKey, iterationId: period.id, capacitySp: value })
        : await invoke('setSprintCapacityOverride', { projectKey, sprintId: Number(period.id), capacitySp: value });
      if (res?.error) setError(res.error);
      else onChanged?.({ capacityFor: period.id, capacitySp: value });
    } finally { setApplying(false); }
  };

  if (!meta.team.members.length) {
    return <div style={S.notice}>Nobody is on this team yet. Add people on the <strong>People</strong> view to start recording availability.</div>;
  }
  if (!data) return <div style={{ fontSize: 13, color: 'var(--text-subtle)', padding: 12 }}>{error ? <span style={S.error}>{error}</span> : 'Loading availability…'}</div>;

  const dates = data.dates;
  const t = data.totals;
  const tone = TONE[toneOf(t.factor)];
  const currentCap = period.capacitySp ?? baseSp;
  const bottlenecks = coverageRoles.filter(r => data.byRole[r]?.gapDays > 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, opacity: loading ? 0.7 : 1 }}>
      <Legend />
      {error && <div style={S.error}>{error}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 250px', gap: 16, alignItems: 'start' }} className="avail-grid">
        <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: 12, width: '100%' }}>
            <thead>
              <tr>
                <th style={{ ...S.th, textAlign: 'left', position: 'sticky', left: 0, background: 'var(--surface-sunken)' }}>Person</th>
                {dates.map(d => {
                  const w = dowISO(d);
                  return w === 0 || w === 6
                    ? <th key={d} style={{ ...S.th, padding: 2, background: 'var(--surface-sunken)', width: 14 }} />
                    : <th key={d} style={{ ...S.th, padding: '6px 2px', textAlign: 'center', background: 'var(--surface-sunken)', textTransform: 'none', letterSpacing: 0 }}>{dayName(d)}<br />{Number(d.slice(8))}</th>;
                })}
                <th style={{ ...S.th, textAlign: 'right', background: 'var(--surface-sunken)' }}>Days</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map(row => {
                const member = meta.team.members.find(m => m.accountId === row.accountId) || {};
                const editable = canEditRow(row.accountId);
                return (
                  <tr key={row.accountId}>
                    <td style={{ padding: '6px 10px', whiteSpace: 'nowrap', borderBottom: '1px solid var(--border-subtle)', position: 'sticky', left: 0, background: 'var(--surface)' }}>
                      <span style={{ display: 'inline-grid', placeItems: 'center', width: 24, height: 24, borderRadius: '50%', background: avatarColour(row.accountId), color: '#fff', fontSize: 10, fontWeight: 700, marginRight: 8, verticalAlign: 'middle' }}>{initials(row.displayName)}</span>
                      <span style={{ display: 'inline-block', verticalAlign: 'middle', lineHeight: 1.25 }}>
                        {row.displayName} <span style={{ ...S.chip, fontSize: 9, padding: '1px 5px', background: 'var(--surface-hover)', color: 'var(--text-subtle)' }}>{roleName(meta.roles, member.role)}</span>
                        <span style={{ display: 'block', fontSize: 10, color: 'var(--text-subtlest)' }}>
                          {meta.regions.find(r => r.code === member.region)?.label || 'No region set'}
                          {member.allocationPct < 100 ? ` · ${member.allocationPct}%` : ''}
                          {member.canCover?.length ? ` · can cover ${member.canCover.map(r => roleName(meta.roles, r)).join(', ')}` : ''}
                        </span>
                      </span>
                    </td>
                    {dates.map(d => {
                      const base = row.states[d];
                      const st = effectiveState(row, d);
                      const canClick = editable && EDITABLE.has(base.s);
                      const label = st.s === 'ph' ? 'Hol' : st.s === 'off' ? 'Away' : st.s === 'half' ? '½' : st.s === 'nwd' ? '–' : st.s === 'out' ? '·'
                        : st.s === 'cov' ? roleName(meta.roles, st.role).slice(0, 4) : st.s === 'away-cover' ? 'Cover' : '';
                      const title = st.s === 'ph' ? `${st.name}${st.estimated ? ' (date estimated)' : ''}` : st.s === 'cov' ? `Covering ${roleName(meta.roles, st.role)}` : st.s === 'away-cover' ? `Covering ${st.projectKey}` : st.s === 'out' ? 'Not on this team' : undefined;
                      return (
                        <td key={d} style={{ padding: 2, borderBottom: '1px solid var(--border-subtle)' }}>
                          <div
                            data-cell="1" data-account={row.accountId} data-date={d} data-base={base.s}
                            role={canClick ? 'button' : undefined} tabIndex={canClick ? 0 : undefined}
                            aria-label={`${row.displayName} ${d} ${st.s}`}
                            title={title}
                            onPointerDown={canClick ? (e => { e.preventDefault(); startPaint(row, d, base); }) : undefined}
                            onKeyDown={canClick ? (e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); commit({ accountId: row.accountId, changes: { [d]: nextValue(valueOf(base.s)) } }); } }) : undefined}
                            style={{ ...CELL, ...STATE_STYLE[st.s], cursor: canClick ? 'pointer' : STATE_STYLE[st.s]?.cursor || 'default' }}
                          >{label}</div>
                        </td>
                      );
                    })}
                    <td style={{ padding: '6px 10px', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', color: 'var(--text-subtle)', borderBottom: '1px solid var(--border-subtle)' }}>{n1(row.stats.avail)} / {row.stats.max}</td>
                  </tr>
                );
              })}
              {coverageRoles.map(r => (
                <tr key={`cov-${r}`} style={{ background: 'var(--surface-sunken)' }}>
                  <td style={{ padding: '6px 10px', whiteSpace: 'nowrap', position: 'sticky', left: 0, background: 'var(--surface-sunken)' }}>
                    <strong>{roleName(meta.roles, r)} coverage</strong>
                    <span style={{ display: 'block', fontSize: 10, color: 'var(--text-subtlest)' }}>needs {minimums[r]} per working day</span>
                  </td>
                  {dates.map(d => {
                    const c = data.coverage?.[r]?.[d];
                    if (!c) return <td key={d} style={{ padding: 2 }}><div style={{ ...CELL, ...STATE_STYLE.we }} /></td>;
                    const covers = (data.covers || []).filter(x => x.role === r && x.start <= d && x.end >= d);
                    const clickable = meta.perms.admin && (c.gap || covers.length > 0);
                    const open = () => setCover({ role: r, date: d });
                    let style = { ...CELL, border: '1px solid var(--border)', color: 'var(--text-subtle)' };
                    let label = c.working || c.have ? n1(c.have) : '–';
                    let title = `${n1(c.have)} of ${n1(c.need)} ${roleName(meta.roles, r)} available`;
                    if (c.gap) { style = { ...CELL, background: 'var(--over)', color: '#fff' }; label = c.need > 1 ? `${n1(c.have)}/${n1(c.need)}` : 'Gap'; title += meta.perms.admin ? '. Click to plan cover.' : ''; }
                    else if (covers.length) { style = { ...CELL, background: 'var(--cov-bg)', color: 'var(--cov-text)' }; label = covers.map(x => initials(x.displayName)).join(' '); title = `Covered by ${covers.map(x => x.displayName + (x.status === 'proposed' ? ' (waiting for confirmation)' : '')).join(', ')}`; }
                    if (covers.some(x => x.status === 'proposed')) style.outline = '2px dashed var(--filling)';
                    return (
                      <td key={d} style={{ padding: 2 }}>
                        <div style={{ ...style, cursor: clickable ? 'pointer' : 'default' }} title={title}
                             role={clickable ? 'button' : undefined} tabIndex={clickable ? 0 : undefined}
                             onClick={clickable ? open : undefined}
                             onKeyDown={clickable ? (e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }) : undefined}>{label}</div>
                      </td>
                    );
                  })}
                  <td style={{ padding: '6px 10px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {data.byRole[r]?.gapDays
                      ? <span style={{ ...S.chip, background: 'var(--over-bg)', color: 'var(--over-text)' }}>{data.byRole[r].gapDays} gap{data.byRole[r].gapDays > 1 ? 's' : ''}</span>
                      : <span style={{ ...S.chip, background: 'var(--ok-bg)', color: 'var(--ok-text)' }}>Covered</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 14, background: 'var(--surface-sunken)' }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-subtle)' }}>Team availability</div>
          <div style={{ fontSize: 32, fontWeight: 800, lineHeight: 1.1, fontVariantNumeric: 'tabular-nums' }}>{pct(t.factor)}</div>
          <div style={{ height: 8, borderRadius: 4, background: 'var(--border)', overflow: 'hidden', marginTop: 8 }}>
            <i style={{ display: 'block', height: '100%', width: `${Math.round(t.factor * 100)}%`, background: tone.bar }} />
          </div>
          <dl style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '4px 12px', fontSize: 12, margin: '12px 0' }}>
            <dt style={{ color: 'var(--text-subtle)' }}>Person-days available</dt><dd style={{ fontWeight: 700, textAlign: 'right' }}>{n1(t.A)}</dd>
            <dt style={{ color: 'var(--text-subtle)' }}>Full-team person-days</dt><dd style={{ fontWeight: 700, textAlign: 'right' }}>{n1(t.M)}</dd>
            <dt style={{ color: 'var(--text-subtle)' }}>Lost to leave</dt><dd style={{ fontWeight: 700, textAlign: 'right' }}>{n1(t.L)}</dd>
            <dt style={{ color: 'var(--text-subtle)' }}>Lost to holidays</dt><dd style={{ fontWeight: 700, textAlign: 'right' }}>{n1(t.H)}</dd>
          </dl>
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <div style={{ fontSize: 11, color: 'var(--text-subtle)', marginBottom: 4 }}>By role</div>
            <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
              <tbody>
                {Object.entries(data.byRole).filter(([, o]) => o.people > 0 || o.minimum > 0).map(([r, o]) => {
                  const f = o.M > 0 ? Math.min(1, o.A / o.M) : 0;
                  return (
                    <tr key={r}>
                      <td style={{ padding: '3px 0' }}>{roleName(meta.roles, r)} <span style={{ color: 'var(--text-subtlest)' }}>×{o.people}</span></td>
                      <td style={{ textAlign: 'right' }}><span style={{ ...S.chip, background: TONE[toneOf(f)].bg, color: TONE[toneOf(f)].text }}>{pct(f)}</span></td>
                      <td style={{ textAlign: 'right', width: 40 }}>{o.minimum > 0 ? (o.gapDays ? <span style={{ ...S.chip, background: 'var(--over-bg)', color: 'var(--over-text)' }}>{o.gapDays}</span> : '0') : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {bottlenecks.length > 0 && (
              <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 4, background: 'var(--over-bg)', color: 'var(--over-text)', fontSize: 12 }}>
                <strong>Bottleneck{bottlenecks.length > 1 ? 's' : ''}:</strong>{' '}
                {bottlenecks.map(r => `${roleName(meta.roles, r)} below ${minimums[r]} on ${data.byRole[r].gapDays} day${data.byRole[r].gapDays > 1 ? 's' : ''}`).join('; ')}.
                {meta.perms.admin ? ' Click a red cell to plan cover.' : ''}
              </div>
            )}
          </div>
          {data.suggestedSp !== null && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, marginTop: 10 }}>
              <div style={{ fontSize: 11, color: 'var(--text-subtle)' }}>Suggested capacity</div>
              <div style={{ fontSize: 22, fontWeight: 800 }}>{data.suggestedSp} SP</div>
              <div style={{ fontSize: 11, color: 'var(--text-subtle)', margin: '2px 0 8px' }}>
                {baseSp} SP base × {n1(t.A)} available ÷ {n1(data.baselineFte ?? data.fteNow)} FTE × {data.bizDays.length} days
                {data.baselineFte ? ' (recorded baseline)' : ''} · current capacity {currentCap} SP{period.capacitySp != null ? ' (override)' : ' (base)'}
              </div>
              <button style={S.smallBtn} disabled={applying || data.suggestedSp === currentCap} onClick={() => applyCapacity(data.suggestedSp)}>
                {applying ? 'Saving…' : `Use ${data.suggestedSp} SP as capacity`}
              </button>
            </div>
          )}
        </div>
      </div>

      {toast && (
        <div role="status" style={{ position: 'fixed', bottom: 16, left: '50%', transform: 'translateX(-50%)', background: 'var(--text)', color: 'var(--surface)', borderRadius: 6, padding: '8px 14px', fontSize: 13, display: 'flex', gap: 12, alignItems: 'center', zIndex: 120, boxShadow: 'var(--shadow-sm)' }}>
          Leave updated.
          <button onClick={undo} style={{ background: 'none', border: 'none', color: 'inherit', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', fontFamily: 'inherit' }}>Undo</button>
        </div>
      )}

      {cover && (
        <CoverDialog
          projectKey={projectKey} role={cover.role} date={cover.date} roles={meta.roles}
          coverage={data.coverage?.[cover.role]?.[cover.date]}
          existingCovers={(data.covers || []).filter(x => x.role === cover.role && x.start <= cover.date && x.end >= cover.date)}
          onClose={() => setCover(null)} onSaved={() => { load(); onChanged?.(); }}
        />
      )}
    </div>
  );
}
