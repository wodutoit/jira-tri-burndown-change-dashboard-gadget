import React, { useState, useEffect, useRef } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import CoverDialog from './CoverDialog';
import { dayName, dowISO, n1, roleName, initials, avatarColour } from './availabilityUi';

// The people × days grid shared by the Sprint view (one sprint) and the
// Release view (every sprint of a release side by side, grouped). It owns leave
// painting, the undo toast and the cover dialog; the parent owns loading and
// the summary panel, and reloads when onReload is called.

const CELL = { height: 32, minWidth: 36, borderRadius: 4, display: 'grid', placeItems: 'center', fontSize: 11, fontWeight: 700, userSelect: 'none', touchAction: 'none' };
const COMPACT = { height: 30, minWidth: 22, fontSize: 10, borderRadius: 3 };
export const STATE_STYLE = {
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
const isWeekend = d => { const w = dowISO(d); return w === 0 || w === 6; };

export function AvailabilityLegend() {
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

/**
 * Props:
 *  dates      – every column date, in order
 *  rows       – [{ accountId, displayName, states: {date: state}, stats: {avail, max} }]
 *  coverage   – { role: { date: { have, need, gap, working } } }
 *  covers     – cover entries overlapping the dates
 *  gapDays    – { role: number } for the row totals
 *  groups     – optional [{ key, label, sub, chip, dates }] drawn as a header row (Release view)
 *  footer     – optional [{ key, label, cells: { [groupKey]: node }, total }] rows under the grid, one cell per group
 *  compact    – smaller cells and labels, for long ranges
 *  onReload   – reload the parent's data after a change
 *  onChanged  – tell the page something changed (refreshes other views)
 *  onError    – show an error in the parent
 */
export default function AvailabilityDayGrid({ projectKey, meta, dates, rows, coverage, covers = [], gapDays = {}, groups, footer = [], compact = false, onReload, onChanged, onError }) {
  const [pending, setPending] = useState(null); // { accountId, changes: { date: value } }
  const [toast, setToast] = useState(null);
  const [cover, setCover] = useState(null); // { role, date }
  const paintRef = useRef(null);
  const toastTimer = useRef(null);

  const canEditRow = accountId => meta.perms.admin || accountId === meta.me;
  const minimums = meta.team.roleMinimums || {};
  const coverageRoles = Object.keys(minimums).filter(r => minimums[r] > 0);
  const cell = compact ? { ...CELL, ...COMPACT } : CELL;
  const firstOfGroup = new Set((groups || []).slice(1).map(g => g.dates[0]));
  const sep = d => (firstOfGroup.has(d) ? { borderLeft: '2px solid var(--border)' } : null);
  const weStyle = compact ? { minWidth: 7 } : null;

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
      if (res.error) { onError?.(res.error); setPending(null); return; }
      clearTimeout(toastTimer.current);
      setToast({ accountId: p.accountId, undo: res.undo });
      toastTimer.current = setTimeout(() => setToast(null), 5000);
      await onReload?.();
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
      const row = rows.find(r => r.accountId === p.accountId);
      if (!row) return;
      const [a, b] = [p.anchor, el.dataset.date].sort();
      const changes = {};
      for (const d of dates) {
        if (d >= a && d <= b && EDITABLE.has(row.states[d]?.s)) changes[d] = p.value;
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
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const undo = async () => {
    if (!toast) return;
    const t = toast;
    setToast(null);
    const res = await invoke('restoreLeave', { projectKey, accountId: t.accountId, leave: t.undo });
    if (res.error) onError?.(res.error);
    await onReload?.(); onChanged?.();
  };

  const cellLabel = (st) => {
    if (compact) {
      return st.s === 'ph' ? 'H' : st.s === 'half' ? '½' : st.s === 'nwd' ? '–' : st.s === 'out' ? '·'
        : st.s === 'cov' ? roleName(meta.roles, st.role).slice(0, 2) : st.s === 'away-cover' ? 'C' : '';
    }
    return st.s === 'ph' ? 'Hol' : st.s === 'off' ? 'Away' : st.s === 'half' ? '½' : st.s === 'nwd' ? '–' : st.s === 'out' ? '·'
      : st.s === 'cov' ? roleName(meta.roles, st.role).slice(0, 4) : st.s === 'away-cover' ? 'Cover' : '';
  };
  const cellTitle = (st, d) => {
    const what = st.s === 'ph' ? `${st.name}${st.estimated ? ' (date estimated)' : ''}` : st.s === 'cov' ? `Covering ${roleName(meta.roles, st.role)}`
      : st.s === 'away-cover' ? `Covering ${st.projectKey}` : st.s === 'out' ? 'Not on this team' : st.s === 'off' ? 'Away' : st.s === 'half' ? 'Half day' : '';
    if (!compact) return what || undefined;
    return `${dayName(d)} ${Number(d.slice(8))}${what ? `: ${what}` : ''}`;
  };
  const th = { ...S.th, background: 'var(--surface-sunken)', textTransform: 'none', letterSpacing: 0 };

  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
        <table style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: 12, width: '100%' }}>
          <thead>
            {groups && (
              <tr>
                <th rowSpan={2} style={{ ...th, textAlign: 'left', verticalAlign: 'bottom', position: 'sticky', left: 0, zIndex: 1 }}>Person</th>
                {groups.map((g, i) => (
                  <th key={g.key} colSpan={g.dates.length} style={{ ...th, textAlign: 'left', padding: '6px 8px', whiteSpace: 'nowrap', color: 'var(--text)', ...(i ? { borderLeft: '2px solid var(--border)' } : null) }}>
                    {g.label} {g.chip}
                    {g.sub && <span style={{ display: 'block', fontWeight: 400, fontSize: 11, color: 'var(--text-subtlest)' }}>{g.sub}</span>}
                  </th>
                ))}
                <th rowSpan={2} style={{ ...th, textAlign: 'right', verticalAlign: 'bottom' }}>Days</th>
              </tr>
            )}
            <tr>
              {!groups && <th style={{ ...th, textAlign: 'left', position: 'sticky', left: 0 }}>Person</th>}
              {dates.map(d => (isWeekend(d)
                ? <th key={d} style={{ ...th, padding: compact ? 0 : 2, width: compact ? 7 : 14, ...sep(d) }} />
                : <th key={d} style={{ ...th, padding: compact ? '4px 1px' : '6px 2px', textAlign: 'center', fontSize: compact ? 10 : undefined, lineHeight: 1.2, ...sep(d) }}>{compact ? dayName(d).slice(0, 1) : dayName(d)}<br />{Number(d.slice(8))}</th>))}
              {!groups && <th style={{ ...th, textAlign: 'right' }}>Days</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map(row => {
              const member = meta.team.members.find(m => m.accountId === row.accountId) || {};
              const editable = canEditRow(row.accountId);
              return (
                <tr key={row.accountId}>
                  <td style={{ padding: '6px 10px', whiteSpace: 'nowrap', borderBottom: '1px solid var(--border-subtle)', position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1 }}>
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
                    if (!base) return <td key={d} style={{ padding: compact ? 1 : 2, borderBottom: '1px solid var(--border-subtle)', ...sep(d) }} />;
                    const st = effectiveState(row, d);
                    const canClick = editable && EDITABLE.has(base.s);
                    return (
                      <td key={d} style={{ padding: compact ? 1 : 2, borderBottom: '1px solid var(--border-subtle)', ...sep(d) }}>
                        <div
                          data-cell="1" data-account={row.accountId} data-date={d} data-base={base.s}
                          role={canClick ? 'button' : undefined} tabIndex={canClick ? 0 : undefined}
                          aria-label={`${row.displayName} ${d} ${st.s}`}
                          title={cellTitle(st, d)}
                          onPointerDown={canClick ? (e => { e.preventDefault(); startPaint(row, d, base); }) : undefined}
                          onKeyDown={canClick ? (e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); commit({ accountId: row.accountId, changes: { [d]: nextValue(valueOf(base.s)) } }); } }) : undefined}
                          style={{ ...cell, ...STATE_STYLE[st.s], ...(st.s === 'we' ? weStyle : null), cursor: canClick ? 'pointer' : STATE_STYLE[st.s]?.cursor || 'default' }}
                        >{cellLabel(st)}</div>
                      </td>
                    );
                  })}
                  <td style={{ padding: '6px 10px', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', color: 'var(--text-subtle)', borderBottom: '1px solid var(--border-subtle)' }}>{n1(row.stats.avail)} / {n1(row.stats.max)}</td>
                </tr>
              );
            })}
            {coverageRoles.map(r => (
              <tr key={`cov-${r}`} style={{ background: 'var(--surface-sunken)' }}>
                <td style={{ padding: '6px 10px', whiteSpace: 'nowrap', position: 'sticky', left: 0, background: 'var(--surface-sunken)', zIndex: 1 }}>
                  <strong>{roleName(meta.roles, r)} coverage</strong>
                  <span style={{ display: 'block', fontSize: 10, color: 'var(--text-subtlest)' }}>needs {minimums[r]} per working day</span>
                </td>
                {dates.map(d => {
                  const c = coverage?.[r]?.[d];
                  if (!c) return <td key={d} style={{ padding: compact ? 1 : 2, ...sep(d) }}><div style={{ ...cell, ...STATE_STYLE.we, ...weStyle }} /></td>;
                  const dayCovers = covers.filter(x => x.role === r && x.start <= d && x.end >= d);
                  const clickable = meta.perms.admin && (c.gap || dayCovers.length > 0);
                  const open = () => setCover({ role: r, date: d });
                  let style = { ...cell, border: '1px solid var(--border)', color: 'var(--text-subtle)' };
                  let label = compact ? '' : (c.working || c.have ? n1(c.have) : '–');
                  let title = `${compact ? `${dayName(d)} ${Number(d.slice(8))}: ` : ''}${n1(c.have)} of ${n1(c.need)} ${roleName(meta.roles, r)} available`;
                  if (c.gap) {
                    style = { ...cell, background: 'var(--over)', color: '#fff' };
                    label = c.need > 1 ? (compact ? n1(c.have) : `${n1(c.have)}/${n1(c.need)}`) : (compact ? '!' : 'Gap');
                    title += meta.perms.admin ? '. Click to plan cover.' : '';
                  } else if (dayCovers.length) {
                    style = { ...cell, background: 'var(--cov-bg)', color: 'var(--cov-text)' };
                    label = dayCovers.map(x => initials(x.displayName)).join(' ');
                    title = `Covered by ${dayCovers.map(x => x.displayName + (x.status === 'proposed' ? ' (waiting for confirmation)' : '')).join(', ')}`;
                  }
                  if (dayCovers.some(x => x.status === 'proposed')) style.outline = '2px dashed var(--filling)';
                  return (
                    <td key={d} style={{ padding: compact ? 1 : 2, ...sep(d) }}>
                      <div style={{ ...style, cursor: clickable ? 'pointer' : 'default' }} title={title}
                           role={clickable ? 'button' : undefined} tabIndex={clickable ? 0 : undefined}
                           onClick={clickable ? open : undefined}
                           onKeyDown={clickable ? (e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }) : undefined}>{label}</div>
                    </td>
                  );
                })}
                <td style={{ padding: '6px 10px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {gapDays[r]
                    ? <span style={{ ...S.chip, background: 'var(--over-bg)', color: 'var(--over-text)' }}>{gapDays[r]} gap{gapDays[r] > 1 ? 's' : ''}</span>
                    : <span style={{ ...S.chip, background: 'var(--ok-bg)', color: 'var(--ok-text)' }}>Covered</span>}
                </td>
              </tr>
            ))}
            {groups && footer.map(f => (
              <tr key={f.key} style={{ background: 'var(--surface-sunken)' }}>
                <td style={{ padding: '6px 10px', fontWeight: 700, whiteSpace: 'nowrap', position: 'sticky', left: 0, background: 'var(--surface-sunken)', zIndex: 1 }}>{f.label}</td>
                {groups.map((g, i) => (
                  <td key={g.key} colSpan={g.dates.length} style={{ padding: '6px 4px', textAlign: 'center', fontVariantNumeric: 'tabular-nums', ...(i ? { borderLeft: '2px solid var(--border)' } : null) }}>{f.cells[g.key]}</td>
                ))}
                <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>{f.total}</td>
              </tr>
            ))}
          </tbody>
        </table>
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
          coverage={coverage?.[cover.role]?.[cover.date]}
          existingCovers={covers.filter(x => x.role === cover.role && x.start <= cover.date && x.end >= cover.date)}
          onClose={() => setCover(null)} onSaved={async () => { await onReload?.(); onChanged?.(); }}
        />
      )}
    </div>
  );
}
