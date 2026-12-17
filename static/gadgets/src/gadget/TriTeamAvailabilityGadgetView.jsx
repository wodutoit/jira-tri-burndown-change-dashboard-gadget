import React, { useState, useEffect } from 'react';
import { invoke, view } from '@forge/bridge';
import { localTodayISO } from './gadgetUtils';
import { useDashboardReleaseFilter } from './useDashboardReleaseFilter';
import { addDaysISO, dowISO, dayName, fmtDay, n1, pct, toneOf, TONE, roleName, initials, avatarColour, utcOffsetMinutes } from './availabilityUi';
import { STATE_STYLE } from './AvailabilityDayGrid';

const LABEL_W = 200;
const CELL = { height: 26, minWidth: 20, borderRadius: 3, display: 'grid', placeItems: 'center', fontSize: 9, fontWeight: 700 };
const WE = { ...STATE_STYLE.we, minWidth: 7, height: 26, borderRadius: 3 };
const isWeekend = d => { const w = dowISO(d); return w === 0 || w === 6; };

// TRI Team Availability — one release across spaces, as a day grid like the
// Capacity page: every space shares one date axis; each space has a strip of its
// sprints or iterations, the team's availability per day and its coverage-gap
// days, and (for spaces the viewer can browse, names on) a row per person. Kanban spaces
// follow the Scrum spaces' release timeframe; with only Kanban spaces the
// gadget shows their active and future iterations. Spaces (By team) and roles
// (By role) start collapsed; the viewer expands what they need.
export default function TriTeamAvailabilityGadgetView() {
  const [config, setConfig] = useState(null);
  const [releaseName, setReleaseName] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [fetching, setFetching] = useState(false);
  // Both views start collapsed: a space shows its summary rows, a role its one
  // across-spaces row. The viewer expands what they want to see.
  const [open, setOpen] = useState(() => new Set()); // expanded projectKeys (By team)
  const [openRoles, setOpenRoles] = useState(() => new Set()); // expanded role ids (By role)
  const [mode, setMode] = useState('team'); // 'team' | 'role'

  const useFilter = !!config?.useDashboardFilter;
  const { filter, filterLoading } = useDashboardReleaseFilter(useFilter);
  const filterEngaged = useFilter && !!filter;
  const effectiveRelease = filterEngaged ? (filter.releaseName ?? '') : releaseName;
  const spaces = Array.isArray(config?.spaces) ? config.spaces.filter(s => s.projectKey) : [];

  useEffect(() => {
    view.theme.enable().catch(() => {});
    view.getContext().catch(() => ({})).then(ctx => {
      const cfg = ctx?.extension?.gadgetConfiguration ?? {};
      setConfig(cfg);
      setReleaseName(cfg.releaseName ?? '');
    });
  }, []);

  useEffect(() => {
    if (!config || !spaces.length || filterLoading) return undefined;
    let ignore = false;
    setFetching(true); setError(null);
    invoke('getTeamAvailabilityRollup', { spaces, showNames: config.showNames !== false, releaseName: effectiveRelease || null, todayISO: localTodayISO(), utcOffsetMinutes: utcOffsetMinutes() })
      .then(res => { if (ignore) return; if (res.error) setError(res.error); setData(res); })
      .catch(e => { if (!ignore) setError(String(e)); })
      .finally(() => { if (!ignore) setFetching(false); });
    return () => { ignore = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, filterLoading, effectiveRelease]);

  if (!config) return <div style={{ padding: 24, fontSize: 13 }}>Loading…</div>;
  if (!spaces.length) return <div style={{ padding: 16, color: 'var(--text-subtlest)', fontSize: 13 }}>Edit this gadget to choose at least one space.</div>;
  if (!data) return <div style={{ padding: 24, fontSize: 13 }}>{error ? <span style={{ color: 'var(--over-text)' }}>Failed to load: {error}</span> : 'Loading…'}</div>;

  const ok = (data.results || []).filter(r => !r.error && r.periods);
  const failed = (data.results || []).filter(r => r.error);
  const allPeriods = ok.flatMap(r => r.periods);
  const roles = data.roles || [];
  const kanbanOnly = data.timeframe ? !data.timeframe.hasScrum : false;
  const autoLabel = kanbanOnly ? 'Active and future iterations' : 'Auto — next release per space';
  const timeframeNote = r => (r.timeframe === 'overlap' ? ' · iterations in this timeframe' : r.timeframe === 'active-future' ? ' · active and future iterations' : '');

  // Shared axis: every day from the earliest period start to the latest end.
  const starts = allPeriods.map(p => p.start).sort();
  const ends = allPeriods.map(p => p.end).sort();
  const axisStart = starts[0];
  const axisEnd = ends[ends.length - 1];
  const dates = [];
  if (axisStart) for (let d = axisStart; d <= axisEnd && dates.length < 400; d = addDaysISO(d, 1)) dates.push(d);
  const sep = d => (dowISO(d) === 1 && d !== axisStart ? { borderLeft: '2px solid var(--border)' } : null);
  const namesOn = config.showNames !== false;
  const flip = set => k => set(prev => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const toggle = flip(setOpen);
  const toggleRole = flip(setOpenRoles);
  // Expand all / Collapse all acts on the current view only.
  const expandable = mode === 'role' ? roleOrder(ok, roles) : ok.filter(r => namesOn && r.people).map(r => r.projectKey);
  const curOpen = mode === 'role' ? openRoles : open;
  const allOpen = expandable.length > 0 && expandable.every(k => curOpen.has(k));
  const setAll = () => (mode === 'role' ? setOpenRoles : setOpen)(new Set(allOpen ? [] : expandable));

  let A = 0, M = 0, G = 0;
  allPeriods.forEach(p => { A += p.available; M += p.maximum; G += Object.values(p.gaps || {}).reduce((a, n) => a + n, 0); });
  const lowest = ok.flatMap(r => r.periods.map(p => ({ space: r.name, ...p }))).sort((a, b) => a.factor - b.factor)[0];
  const gapRoles = {};
  allPeriods.forEach(p => Object.entries(p.gaps || {}).forEach(([r, n]) => { gapRoles[r] = (gapRoles[r] || 0) + n; }));
  const short = r => roleName(roles, r).slice(0, 1).toUpperCase();
  const th = { position: 'sticky', top: 0, background: 'var(--surface-sunken)', color: 'var(--text-subtle)', fontWeight: 600, fontSize: 10, padding: '4px 1px', textAlign: 'center', borderBottom: '1px solid var(--border)', lineHeight: 1.2, whiteSpace: 'nowrap' };
  // The role view lists people with their teams in brackets, so it needs a wider name column.
  const labelW = mode === 'role' ? 300 : LABEL_W;
  const first = { position: 'sticky', left: 0, zIndex: 2, background: 'var(--surface)', padding: '4px 8px', whiteSpace: 'nowrap', textAlign: 'left', minWidth: labelW, maxWidth: labelW, overflow: 'hidden', textOverflow: 'ellipsis' };
  const td = { padding: 1 };

  return (
    <div style={{ padding: '14px 16px 16px', fontFamily: 'inherit', color: 'var(--text)', fontSize: 13, opacity: fetching ? 0.7 : 1 }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        {!filterEngaged && kanbanOnly && !(data.releaseNames || []).length ? (
          <div style={{ fontWeight: 700 }}>Active and future iterations</div>
        ) : !filterEngaged ? (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.4px', textTransform: 'uppercase', color: 'var(--text-subtlest)' }}>Release</span>
            <select value={releaseName} onChange={e => setReleaseName(e.target.value)}
              style={{ border: '1px solid var(--border)', borderRadius: 4, padding: '5px 8px', fontSize: 13, color: 'var(--text)', background: 'var(--surface)', fontFamily: 'inherit', width: 240 }}>
              <option value="">{autoLabel}</option>
              {(data.releaseNames || []).map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        ) : <div style={{ fontWeight: 700 }}>Release: {filter.releaseName || (kanbanOnly ? 'Active and future iterations' : 'Auto')}</div>}
          <div role="group" aria-label="Gadget view" style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 4, overflow: 'hidden' }}>
            {[['team', 'By team'], ['role', 'By role']].map(([k, l]) => (
              <button key={k} aria-pressed={mode === k} onClick={() => setMode(k)}
                style={{ border: 'none', borderLeft: k === 'team' ? 'none' : '1px solid var(--border)', padding: '5px 12px', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer', background: mode === k ? 'var(--info-bg)' : 'var(--surface)', color: mode === k ? 'var(--info-text)' : 'var(--text)', fontWeight: mode === k ? 700 : 500 }}>{l}</button>
            ))}
          </div>
          {expandable.length > 0 && (
            <button onClick={setAll} aria-label={allOpen ? 'Collapse all' : 'Expand all'}
              style={{ border: '1px solid var(--border)', borderRadius: 4, padding: '5px 10px', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer', background: 'var(--surface)', color: 'var(--text-subtle)' }}>{allOpen ? 'Collapse all' : 'Expand all'}</button>
          )}
        </div>
        {mode === 'role' ? (
          <div style={{ display: 'flex', gap: 10, fontSize: 11, color: 'var(--text-subtle)', flexWrap: 'wrap' }}>
            {[['ok', 'Above minimum'], ['tight', 'At minimum (no slack)'], ['bad', 'Below minimum'], ['none', 'No minimum set']].map(([k, l]) => (
              <span key={k}><i style={{ ...ROLE_TONE[k], display: 'inline-block', width: 10, height: 10, borderRadius: 2, verticalAlign: -1, marginRight: 4 }} />{l}</span>
            ))}
          </div>
        ) : (
        <div style={{ display: 'flex', gap: 10, fontSize: 11, color: 'var(--text-subtle)', flexWrap: 'wrap' }}>
          {[['ok', 'Team 90%+'], ['warn', '75–89%'], ['bad', 'Under 75%']].map(([k, l]) => (
            <span key={k}><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: TONE[k].bg, border: `1px solid ${TONE[k].text}`, verticalAlign: -1, marginRight: 4 }} />{l}</span>
          ))}
          {namesOn && [['off', 'Away'], ['half', 'Half day'], ['ph', 'Public holiday']].map(([k, l]) => (
            <span key={k}><i style={{ ...STATE_STYLE[k], display: 'inline-block', width: 10, height: 10, borderRadius: 2, verticalAlign: -1, marginRight: 4 }} />{l}</span>
          ))}
          <span><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: 'var(--over)', verticalAlign: -1, marginRight: 4 }} />Coverage gap</span>
        </div>
        )}
      </div>

      {allPeriods.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(9em, 1fr))', gap: 10, marginBottom: 14 }}>
          <Kpi label={kanbanOnly && !effectiveRelease ? 'Availability' : 'Release availability'} value={M ? pct(A / M) : '—'} />
          <Kpi label="Person-days lost" value={n1(M - A)} />
          <Kpi label="Coverage gap days" value={String(G)} sub={Object.entries(gapRoles).map(([r, n]) => `${roleName(roles, r)} ${n}`).join(' · ')} danger={G > 0} />
          {lowest && <Kpi label="Lowest point" value={`${pct(lowest.factor)}`} sub={`${lowest.space} · ${lowest.name}`} />}
        </div>
      )}

      {allPeriods.length === 0 ? (
        <div style={{ padding: '12px 0', color: 'var(--text-subtlest)', fontSize: 12 }}>{kanbanOnly && !effectiveRelease ? 'No active or future iterations yet. Add them on each space\'s Iterations tab.' : 'No sprints or iterations are mapped to this release yet.'}</div>
      ) : (
        <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: 12, width: '100%' }}>
            <thead>
              <tr>
                <th style={{ ...th, ...first, background: 'var(--surface-sunken)', zIndex: 3, fontSize: 11 }}>{mode === 'role' ? 'Role / person / space' : 'Space'}</th>
                {dates.map(d => (isWeekend(d)
                  ? <th key={d} style={{ ...th, width: 7, padding: 0, ...sep(d) }} />
                  : <th key={d} style={{ ...th, ...sep(d) }}>
                    {dowISO(d) === 1 || d === axisStart ? <span style={{ display: 'block', color: 'var(--text)', fontWeight: 700 }}>{fmtDay(d)}</span> : null}
                    {dayName(d).slice(0, 1)}<br />{Number(d.slice(8))}
                  </th>))}
                <th style={{ ...th, textAlign: 'right', padding: '4px 8px', fontSize: 11 }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {mode === 'role'
                ? <RoleRows spaces={ok} dates={dates} roles={roles} sep={sep} first={first} td={td} namesOn={namesOn} openRoles={openRoles} onToggleRole={toggleRole} />
                : ok.map(r => <SpaceRows key={r.projectKey} r={r} dates={dates} roles={roles} sep={sep} first={first} td={td} short={short}
                  canOpen={namesOn && !!r.people} open={open.has(r.projectKey)} onToggle={() => toggle(r.projectKey)} timeframeNote={timeframeNote} />)}
            </tbody>
          </table>
        </div>
      )}

      {mode === 'role' && allPeriods.length > 0 && (
        <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text-subtlest)' }}>
          Each role starts collapsed to one row across all spaces: red counts the spaces short of the role that day; amber means at least one space is exactly at its minimum, with no slack. Expand a role (▸) to see its people and each space's coverage, where each cell is how many of that role are available that day, counting allocation and half days. People split across teams are marked shared: one absence hits every team they're on.
        </div>
      )}

      {failed.length > 0 && (
        <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text-subtlest)' }}>
          {failed.map(r => <div key={r.projectKey}>{r.name ?? r.projectKey}: {r.error}</div>)}
        </div>
      )}
    </div>
  );
}

// One space: its sprint/iteration strip, team availability per day, coverage
// gaps, and (when expanded) a row per person with the Sprint grid's cells.
// Day lookups for one space: per-day totals, which period a day is in, and
// each person's state that day (first period wins where periods overlap).
function spaceMaps(r) {
  const dayInfo = {}, periodOf = {}, personDay = {};
  r.periods.forEach(p => {
    Object.entries(p.days || {}).forEach(([d, v]) => { if (!dayInfo[d]) dayInfo[d] = v; });
    for (let d = p.start; d <= p.end; d = addDaysISO(d, 1)) if (!periodOf[d]) periodOf[d] = p;
    Object.entries(p.people || {}).forEach(([id, s]) => {
      personDay[id] = personDay[id] || {};
      Object.entries(s.states || {}).forEach(([d, st]) => { if (!personDay[id][d]) personDay[id][d] = st; });
    });
  });
  return { dayInfo, periodOf, personDay };
}

const ROLE_TONE = {
  ok: { background: 'var(--ok-bg)', color: 'var(--ok-text)' },
  tight: { background: 'var(--filling-bg)', color: 'var(--filling-text)' },
  bad: { background: 'var(--over)', color: '#fff' },
  none: { background: 'var(--surface-hover)', color: 'var(--text-subtle)' },
};

// By role: for each role, a row counting spaces short that day, a row per
// person in that role (once, with all their teams), and a coverage row per
// space comparing the role's available headcount with the space's minimum.
// Roles that appear in any space (headcount or a minimum), in the site's role order.
function roleOrder(spaces, roles) {
  const present = new Set();
  spaces.forEach(r => {
    Object.keys(r.roleCounts || {}).forEach(k => r.roleCounts[k] > 0 && present.add(k));
    Object.keys(r.roleMinimums || {}).forEach(k => r.roleMinimums[k] > 0 && present.add(k));
  });
  return [...roles.map(x => x.id).filter(id => present.has(id)), ...[...present].filter(id => !roles.some(x => x.id === id))];
}

const EPS = 1e-9;

function RoleRows({ spaces, dates, roles, sep, first, td, namesOn, openRoles, onToggleRole }) {
  const maps = new Map(spaces.map(r => [r.projectKey, spaceMaps(r)]));
  const order = roleOrder(spaces, roles);
  const sub = { display: 'block', fontSize: 10, color: 'var(--text-subtlest)', fontWeight: 400 };
  const tot = { padding: '4px 8px', textAlign: 'right', whiteSpace: 'nowrap', color: 'var(--text-subtle)', fontVariantNumeric: 'tabular-nums' };
  const weCell = d => <td key={d} style={{ ...td, ...sep(d) }}><div style={WE} /></td>;
  const rows = [];

  order.forEach(role => {
    const rName = roleName(roles, role);
    const inRole = spaces.filter(r => (r.roleCounts?.[role] || 0) > 0 || (r.roleMinimums?.[role] || 0) > 0);
    // People in the role: unique by account where names are available (a shared
    // person counts once), otherwise the spaces' headcounts added up.
    const ids = new Set();
    let unnamed = 0;
    inRole.forEach(x => {
      if (x.people) x.people.filter(m => m.role === role).forEach(m => ids.add(m.accountId));
      else unnamed += x.roleCounts?.[role] || 0;
    });
    const people = ids.size + unnamed;
    const anyMin = inRole.some(r => (r.roleMinimums?.[role] || 0) > 0);
    const isOpen = openRoles.has(role);
    // Per day: spaces short of this role (red, with the count) and spaces exactly
    // at their minimum (amber: no slack), so the collapsed row still shows where
    // it's thin.
    let short = 0;
    rows.push(
      <tr key={`h-${role}`}>
        <td style={{ ...first, borderTop: '2px solid var(--border)', background: 'var(--surface-sunken)' }}>
          <button onClick={() => onToggleRole(role)} aria-expanded={isOpen} aria-label={`${isOpen ? 'Hide' : 'Show'} ${rName} detail`} style={{ border: 'none', background: 'none', color: 'var(--text-subtle)', cursor: 'pointer', padding: '0 6px 0 0', fontFamily: 'inherit' }}>{isOpen ? '▾' : '▸'}</button>
          <strong style={{ fontSize: 13 }}>{rName}</strong>
          <span style={{ ...sub, marginLeft: 16 }}>{inRole.length} space{inRole.length === 1 ? '' : 's'} · {people} {people === 1 ? 'person' : 'people'}{anyMin ? '' : ' · no minimums set'}</span>
        </td>
        {dates.map(d => {
          if (isWeekend(d)) return weCell(d);
          let n = 0, tight = 0;
          inRole.forEach(r => {
            const v = maps.get(r.projectKey).dayInfo[d];
            if (!v) return;
            if ((v.gaps || []).includes(role)) { n++; return; }
            const need = r.roleMinimums?.[role] || 0;
            if (need && v.working && Math.abs((v.have?.[role] ?? 0) - need) <= EPS) tight++;
          });
          short += n;
          const when = `${dayName(d)} ${fmtDay(d)}`;
          return <td key={d} style={{ ...td, ...sep(d), borderTop: '2px solid var(--border)' }}>{n
            ? <div title={`${when}: ${n} space${n > 1 ? 's' : ''} short of ${rName}${tight ? `, ${tight} more at minimum` : ''}`} style={{ ...CELL, background: 'var(--over)', color: '#fff' }}>{n}</div>
            : tight
              ? <div title={`${when}: ${tight} space${tight > 1 ? 's' : ''} at the ${rName} minimum, no slack`} style={{ ...CELL, ...ROLE_TONE.tight }} />
              : <div style={{ ...CELL, border: '1px solid var(--border-subtle)' }} />}</td>;
        })}
        <td style={{ ...tot, borderTop: '2px solid var(--border)' }}>
          {anyMin ? <span style={{ ...CHIP, ...(short ? { background: 'var(--over-bg)', color: 'var(--over-text)' } : { background: 'var(--ok-bg)', color: 'var(--ok-text)' }) }}>{short ? `${short} gap day${short > 1 ? 's' : ''}` : 'Covered'}</span> : '—'}
        </td>
      </tr>
    );
    if (!isOpen) return;

    // People in this role, once each, with every configured team they're on.
    if (namesOn) {
      const byId = new Map();
      inRole.forEach(r => (r.people || []).filter(m => m.role === role).forEach(m => {
        if (!byId.has(m.accountId)) byId.set(m.accountId, { m, teams: [] });
        byId.get(m.accountId).teams.push({ r, alloc: m.allocationPct ?? 100 });
      }));
      [...byId.values()].sort((a, b) => (a.m.displayName < b.m.displayName ? -1 : 1)).forEach(({ m, teams }) => {
        const shared = teams.length > 1;
        const label = teams.map(t => `${t.r.name}${shared || t.alloc < 100 ? ` ${t.alloc}%` : ''}`).join(', ');
        let avail = 0, max = 0;
        rows.push(
          <tr key={`p-${role}-${m.accountId}`}>
            <td style={{ ...first, paddingLeft: 22, boxShadow: shared ? 'inset 3px 0 0 var(--filling)' : 'none' }} title={`${m.displayName} (${label})`}>
              <span style={{ display: 'inline-grid', placeItems: 'center', width: 20, height: 20, borderRadius: '50%', background: avatarColour(m.accountId), color: '#fff', fontSize: 9, fontWeight: 700, marginRight: 6, verticalAlign: 'middle' }}>{initials(m.displayName)}</span>
              <span style={{ verticalAlign: 'middle' }}>{m.displayName}</span>
              <span style={{ color: 'var(--text-subtle)', fontSize: 11 }}> ({label})</span>
              {shared && <span style={{ ...CHIP, marginLeft: 4, fontSize: 10, background: 'var(--filling-bg)', color: 'var(--filling-text)' }} title="On more than one team: an absence hits every one of them">shared</span>}
            </td>
            {dates.map(d => {
              const st = teams.map(t => maps.get(t.r.projectKey).personDay[m.accountId]?.[d]).find(Boolean);
              if (!st) return isWeekend(d) ? weCell(d) : <td key={d} style={{ ...td, ...sep(d) }} />;
              if (st.s === 'we') return weCell(d);
              if (st.s !== 'nwd' && st.s !== 'out') { max++; avail += st.s === 'half' ? 0.5 : (st.s === 'av' || st.s === 'cov') ? 1 : 0; }
              const lbl = st.s === 'ph' ? 'H' : st.s === 'half' ? '½' : st.s === 'nwd' ? '–' : st.s === 'out' ? '·' : '';
              const what = st.s === 'ph' ? st.name : st.s === 'off' ? 'Away' : st.s === 'half' ? 'Half day' : st.s === 'nwd' ? 'Not a working day' : st.s === 'out' ? 'Not on the team' : st.s === 'cov' ? 'Covering another role' : st.s === 'away-cover' ? 'Covering another team' : 'Available';
              return <td key={d} style={{ ...td, ...sep(d) }}><div title={`${m.displayName} (${label}) · ${dayName(d)} ${fmtDay(d)}: ${what}`} style={{ ...CELL, ...STATE_STYLE[st.s], minWidth: 20, height: 26 }}>{lbl}</div></td>;
            })}
            <td style={tot}>{n1(avail)} / {n1(max)}</td>
          </tr>
        );
      });
    }

    // Coverage per space: available headcount for the role vs the minimum.
    inRole.forEach(r => {
      const { dayInfo } = maps.get(r.projectKey);
      const need = r.roleMinimums?.[role] || 0;
      let gaps = 0, sum = 0, n = 0;
      rows.push(
        <tr key={`c-${role}-${r.projectKey}`} style={{ background: 'var(--surface-sunken)' }}>
          <td style={{ ...first, paddingLeft: 22, background: 'var(--surface-sunken)' }}>
            {r.name} coverage
            <span style={sub}>{r.roleCounts?.[role] || 0} {rName} · {need ? `needs ${need} a day` : 'no minimum'}{r.people ? '' : ' · totals only'}</span>
          </td>
          {dates.map(d => {
            if (isWeekend(d)) return weCell(d);
            const v = dayInfo[d];
            if (!v) return <td key={d} style={{ ...td, ...sep(d) }} />;
            if (!v.working) return <td key={d} style={{ ...td, ...sep(d) }}><div title={`${r.name} ${dayName(d)} ${fmtDay(d)}: nobody is working`} style={{ ...CELL, ...STATE_STYLE.nwd }}>–</div></td>;
            const have = v.have?.[role] ?? 0;
            sum += have; n++;
            const k = !need ? 'none' : have < need - EPS ? 'bad' : have <= need + EPS ? 'tight' : 'ok';
            if (k === 'bad') gaps++;
            const txt = !need ? `${n1(have)} ${rName} available` : k === 'bad' ? `${n1(have)} of ${n1(need)} ${rName}: below minimum` : k === 'tight' ? `${n1(have)} of ${n1(need)} ${rName}: at minimum, no slack` : `${n1(have)} ${rName} available, minimum ${n1(need)}`;
            return <td key={d} style={{ ...td, ...sep(d) }}><div title={`${r.name} ${dayName(d)} ${fmtDay(d)}: ${txt}`} style={{ ...CELL, ...ROLE_TONE[k] }}>{n1(have)}</div></td>;
          })}
          <td style={tot}>{need
            ? <span style={{ ...CHIP, ...(gaps ? { background: 'var(--over-bg)', color: 'var(--over-text)' } : { background: 'var(--ok-bg)', color: 'var(--ok-text)' }) }}>{gaps ? `${gaps} day${gaps > 1 ? 's' : ''}` : '0'}</span>
            : `avg ${n1(n ? sum / n : 0)}`}</td>
        </tr>
      );
    });
  });
  return <>{rows}</>;
}

function SpaceRows({ r, dates, roles, sep, first, td, short, canOpen, open, onToggle, timeframeNote }) {
  const { dayInfo, periodOf, personDay } = spaceMaps(r);
  const tot = r.periods.reduce((a, p) => ({ A: a.A + p.available, M: a.M + p.maximum, G: a.G + Object.values(p.gaps || {}).reduce((x, n) => x + n, 0) }), { A: 0, M: 0, G: 0 });
  const factor = tot.M ? tot.A / tot.M : 0;
  const hasMinimums = Object.keys(r.roleMinimums || {}).some(k => r.roleMinimums[k] > 0);
  const sub = { display: 'block', fontSize: 10, color: 'var(--text-subtlest)', fontWeight: 400 };

  // Strip: one cell per run of days in the same period.
  const strip = [];
  for (let i = 0; i < dates.length;) {
    const p = periodOf[dates[i]];
    if (!p) { strip.push(<td key={dates[i]} style={{ ...td, ...sep(dates[i]) }} />); i++; continue; }
    let n = 0;
    while (i + n < dates.length && periodOf[dates[i + n]] === p) n++;
    const tone = TONE[toneOf(p.factor)];
    const gaps = Object.values(p.gaps || {}).reduce((a, x) => a + x, 0);
    strip.push(
      <td key={dates[i]} colSpan={n} style={{ padding: 2, ...sep(dates[i]) }}>
        <div title={`${r.name} ${p.name} (${fmtDay(p.start)} – ${fmtDay(p.end)}): ${pct(p.factor)} available${p.suggestedSp != null ? `, suggests ${p.suggestedSp} SP` : ''}${gaps ? `; ${gaps} coverage gap day${gaps > 1 ? 's' : ''}` : ''}`}
          style={{ height: 24, borderRadius: 4, background: tone.bg, color: tone.text, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', padding: '0 6px' }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name} · {pct(p.factor)}</span>
          {gaps > 0 && <span style={{ flex: 'none', minWidth: 16, height: 16, borderRadius: 8, background: 'var(--over)', color: '#fff', display: 'grid', placeItems: 'center', fontSize: 10, padding: '0 4px' }}>{gaps}</span>}
        </div>
      </td>
    );
    i += n;
  }

  return (
    <>
      <tr>
        <td style={{ ...first, borderTop: '2px solid var(--border)', background: 'var(--surface-sunken)' }}>
          {canOpen
            ? <button onClick={onToggle} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} people in ${r.name}`} style={{ border: 'none', background: 'none', color: 'var(--text-subtle)', cursor: 'pointer', padding: '0 6px 0 0', fontFamily: 'inherit' }}>{open ? '▾' : '▸'}</button>
            : <span style={{ display: 'inline-block', width: 16 }} />}
          <strong style={{ fontSize: 13 }}>{r.name}</strong>
          <span style={{ ...sub, marginLeft: 16 }}>
            {r.boardType === 'kanban' ? 'Kanban' : 'Scrum'} · {r.teamSize} {r.teamSize === 1 ? 'person' : 'people'}{canOpen ? '' : ' · totals only'}{timeframeNote(r)}
          </span>
        </td>
        {strip}
        <td style={{ padding: '4px 8px', textAlign: 'right', borderTop: '2px solid var(--border)' }}>
          <span style={{ ...TONE_CHIP(factor) }}>{pct(factor)}</span>
        </td>
      </tr>
      <tr>
        <td style={{ ...first, paddingLeft: 30, color: 'var(--text-subtle)' }}>Team available</td>
        {dates.map(d => {
          const v = dayInfo[d];
          if (isWeekend(d) || !v || !v.M) return <td key={d} style={{ ...td, ...sep(d) }}>{isWeekend(d) ? <div style={WE} /> : null}</td>;
          const f = Math.min(1, v.A / v.M), tone = TONE[toneOf(f)];
          return <td key={d} style={{ ...td, ...sep(d) }}><div title={`${r.name} ${dayName(d)} ${fmtDay(d)}: ${pct(f)} of the team available (${n1(v.A)} of ${n1(v.M)})`} style={{ ...CELL, background: tone.bg, color: tone.text }}>{Math.round(f * 100)}</div></td>;
        })}
        <td style={{ padding: '4px 8px', textAlign: 'right', whiteSpace: 'nowrap', color: 'var(--text-subtle)', fontVariantNumeric: 'tabular-nums' }}>{n1(tot.A)} / {n1(tot.M)}</td>
      </tr>
      {hasMinimums && (
        <tr>
          <td style={{ ...first, paddingLeft: 30, color: 'var(--text-subtle)' }}>
            Coverage gaps
            <span style={sub}>{Object.entries(r.roleMinimums).filter(([, n]) => n > 0).map(([k, n]) => `${roleName(roles, k)} ≥ ${n}`).join(', ')}</span>
          </td>
          {dates.map(d => {
            const v = dayInfo[d];
            if (isWeekend(d)) return <td key={d} style={{ ...td, ...sep(d) }}><div style={WE} /></td>;
            if (!v) return <td key={d} style={{ ...td, ...sep(d) }} />;
            const g = v.gaps || [];
            return <td key={d} style={{ ...td, ...sep(d) }}>{g.length
              ? <div title={`${dayName(d)} ${fmtDay(d)}: ${g.map(k => roleName(roles, k)).join(', ')} below minimum`} style={{ ...CELL, background: 'var(--over)', color: '#fff' }}>{g.map(short).join('')}</div>
              : <div style={{ ...CELL, border: '1px solid var(--border-subtle)' }} />}</td>;
          })}
          <td style={{ padding: '4px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
            <span style={tot.G ? { ...CHIP, background: 'var(--over-bg)', color: 'var(--over-text)' } : { ...CHIP, background: 'var(--ok-bg)', color: 'var(--ok-text)' }}>{tot.G ? `${tot.G} day${tot.G > 1 ? 's' : ''}` : 'Covered'}</span>
          </td>
        </tr>
      )}
      {open && (r.people || []).map(m => {
        let avail = 0, max = 0;
        r.periods.forEach(p => { const s = p.people?.[m.accountId]; if (s) { avail += s.avail ?? (s.max - s.lost); max += s.max; } });
        return (
          <tr key={m.accountId}>
            <td style={{ ...first, paddingLeft: 30 }}>
              <span style={{ display: 'inline-grid', placeItems: 'center', width: 20, height: 20, borderRadius: '50%', background: avatarColour(m.accountId), color: '#fff', fontSize: 9, fontWeight: 700, marginRight: 6, verticalAlign: 'middle' }}>{initials(m.displayName)}</span>
              <span style={{ verticalAlign: 'middle' }}>{m.displayName}</span>
              <span style={{ color: 'var(--text-subtlest)', fontSize: 11 }}> · {roleName(roles, m.role)}</span>
            </td>
            {dates.map(d => {
              const st = personDay[m.accountId]?.[d];
              if (!st) return <td key={d} style={{ ...td, ...sep(d) }}>{isWeekend(d) ? <div style={WE} /> : null}</td>;
              if (st.s === 'we') return <td key={d} style={{ ...td, ...sep(d) }}><div style={WE} /></td>;
              const label = st.s === 'ph' ? 'H' : st.s === 'half' ? '½' : st.s === 'nwd' ? '–' : st.s === 'out' ? '·' : st.s === 'cov' ? short(st.role) : st.s === 'away-cover' ? 'C' : '';
              const what = st.s === 'ph' ? st.name : st.s === 'off' ? 'Away' : st.s === 'half' ? 'Half day' : st.s === 'cov' ? `Covering ${roleName(roles, st.role)}` : st.s === 'away-cover' ? 'Covering another team' : st.s === 'nwd' ? 'Not a working day' : st.s === 'out' ? 'Not on the team' : 'Available';
              return <td key={d} style={{ ...td, ...sep(d) }}><div title={`${m.displayName} · ${dayName(d)} ${fmtDay(d)}: ${what}`} style={{ ...CELL, ...STATE_STYLE[st.s], minWidth: 20, height: 26 }}>{label}</div></td>;
            })}
            <td style={{ padding: '4px 8px', textAlign: 'right', whiteSpace: 'nowrap', color: 'var(--text-subtle)', fontVariantNumeric: 'tabular-nums' }}>{n1(avail)} / {n1(max)}</td>
          </tr>
        );
      })}
    </>
  );
}

const CHIP = { display: 'inline-block', fontSize: 11, fontWeight: 700, borderRadius: 3, padding: '1px 6px', whiteSpace: 'nowrap' };
const TONE_CHIP = f => ({ ...CHIP, background: TONE[toneOf(f)].bg, color: TONE[toneOf(f)].text });

function Kpi({ label, value, sub, danger }) {
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '8px 10px' }}>
      <div style={{ fontSize: 11, color: 'var(--text-subtle)' }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: danger ? 'var(--over-text)' : 'var(--text)' }}>{value}</div>
      {sub ? <div style={{ fontSize: 11, color: 'var(--text-subtlest)' }}>{sub}</div> : null}
    </div>
  );
}
