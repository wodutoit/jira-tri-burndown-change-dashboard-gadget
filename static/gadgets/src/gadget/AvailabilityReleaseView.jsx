import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import AvailabilityDayGrid, { AvailabilityLegend } from './AvailabilityDayGrid';
import { fmtDay, fmtRange, n1, pct, toneOf, TONE } from './availabilityUi';

// The whole release on one day grid: the same people × days view as the Sprint
// view, with every mapped sprint/iteration of the release side by side under
// its own header, plus a release summary panel. Leave can be painted and
// cover planned here exactly as in the Sprint view.
const MAX_RELEASE_PERIODS = 12;

export default function AvailabilityReleaseView({ projectKey, meta, periods, releaseOptions, baseSp, defaultReleaseId, refreshKey, periodWord, onChanged }) {
  const mappedIds = new Set(periods.map(p => p.releaseId).filter(Boolean));
  const choices = releaseOptions.filter(v => mappedIds.has(v.id));
  const [releaseId, setReleaseId] = useState(defaultReleaseId && mappedIds.has(defaultReleaseId) ? defaultReleaseId : choices[0]?.id || null);
  const [byPeriod, setByPeriod] = useState(null); // { [periodId]: getTeamAvailability result }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const allInRelease = periods.filter(p => p.releaseId === releaseId).sort((a, b) => (a.start < b.start ? -1 : 1));
  const inRelease = allInRelease.slice(0, MAX_RELEASE_PERIODS);
  const key = inRelease.map(p => `${p.id}:${p.start}:${p.end}`).join('|');

  // One request per sprint/iteration (each is a normal Sprint-view load), in
  // parallel; only the most recent set of requests may update the screen.
  const reqId = useRef(0);
  const load = useCallback(async () => {
    if (!inRelease.length) { setByPeriod(null); return; }
    const id = ++reqId.current;
    setLoading(true); setError(null);
    try {
      const results = await Promise.all(inRelease.map(p => invoke('getTeamAvailability', { projectKey, start: p.start, end: p.end, baseSp })));
      if (id !== reqId.current) return;
      const failed = results.find(r => r?.error);
      if (failed) { setError(failed.error); return; }
      setByPeriod(Object.fromEntries(inRelease.map((p, i) => [p.id, results[i]])));
    } catch (e) {
      if (id === reqId.current) setError(String(e.message || e));
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [projectKey, key, baseSp]);
  useEffect(() => { load(); }, [load, refreshKey]);

  if (!choices.length) {
    return <div style={S.notice}>No {periodWord}s are mapped to a release yet. Map them to releases on the {periodWord === 'sprint' ? 'Sprints' : 'Iterations'} tab to see a release view.</div>;
  }
  if (!meta.team.members.length) {
    return <div style={S.notice}>Nobody is on this team yet. Add people on the <strong>People</strong> view to start recording availability.</div>;
  }

  const minimums = meta.team.roleMinimums || {};
  const coverageRoles = Object.keys(minimums).filter(r => minimums[r] > 0);
  const ready = byPeriod && inRelease.every(p => byPeriod[p.id]);

  // Merge the per-period results into one grid.
  let grid = null;
  if (ready) {
    const dates = [];
    const seen = new Set();
    const rows = new Map();
    const coverage = {};
    const covers = new Map();
    const gapDays = {};
    const totals = { A: 0, M: 0, L: 0, H: 0 };
    let sug = 0, cap = 0, anySug = false;
    const groups = [];
    for (const p of inRelease) {
      const r = byPeriod[p.id];
      const own = r.dates.filter(d => !seen.has(d)); // overlapping periods: each day shows once
      own.forEach(d => { seen.add(d); dates.push(d); });
      for (const row of r.rows) {
        const m = rows.get(row.accountId) || { accountId: row.accountId, displayName: row.displayName, states: {}, stats: { avail: 0, max: 0 } };
        own.forEach(d => { m.states[d] = row.states[d]; });
        m.stats.avail += row.stats.avail; m.stats.max += row.stats.max;
        rows.set(row.accountId, m);
      }
      for (const role of Object.keys(r.coverage || {})) {
        coverage[role] = coverage[role] || {};
        own.forEach(d => { if (r.coverage[role][d]) coverage[role][d] = r.coverage[role][d]; });
      }
      (r.covers || []).forEach(c => covers.set(c.id || `${c.role}:${c.start}:${c.coverAccountId}`, c));
      coverageRoles.forEach(role => { gapDays[role] = (gapDays[role] || 0) + (r.byRole?.[role]?.gapDays || 0); });
      totals.A += r.totals.A; totals.M += r.totals.M; totals.L += r.totals.L; totals.H += r.totals.H;
      if (r.suggestedSp !== null && r.suggestedSp !== undefined) { sug += r.suggestedSp; anySug = true; }
      cap += p.capacitySp ?? baseSp ?? 0;
      const tone = TONE[toneOf(r.totals.factor)];
      if (own.length) {
        groups.push({
          key: p.id, label: p.name, dates: own,
          chip: <span style={{ ...S.chip, background: tone.bg, color: tone.text, marginLeft: 4 }}>{pct(r.totals.factor)}</span>,
          sub: `${fmtRange(p.start, p.end)}${p.state ? ` · ${p.state.charAt(0).toUpperCase()}${p.state.slice(1).toLowerCase()}` : ''}`,
        });
      }
    }
    grid = { dates, rows: [...rows.values()], coverage, covers: [...covers.values()], gapDays, totals, sug, cap, anySug, groups };
  }

  const factor = grid && grid.totals.M ? Math.min(1, grid.totals.A / grid.totals.M) : 0;
  const tone = TONE[toneOf(factor)];
  const shortBy = grid ? grid.cap - grid.sug : 0;
  const gapsOf = p => coverageRoles.reduce((a, r) => a + (byPeriod[p.id]?.byRole?.[r]?.gapDays || 0), 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, opacity: loading ? 0.7 : 1 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <label style={{ fontSize: 12, color: 'var(--text-subtle)', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          Release
          <select value={releaseId || ''} onChange={e => setReleaseId(e.target.value)} style={{ ...S.select, width: 'auto' }}>
            {choices.map(v => <option key={v.id} value={v.id}>{v.name}{v.releaseDate ? ` · ${fmtDay(v.releaseDate)} ${v.releaseDate.slice(0, 4)}` : ''}</option>)}
          </select>
        </label>
        <span style={{ fontSize: 12, color: 'var(--text-subtle)' }}>
          {allInRelease.length} {periodWord}{allInRelease.length === 1 ? '' : 's'} mapped
          {allInRelease.length > MAX_RELEASE_PERIODS ? ` · showing the first ${MAX_RELEASE_PERIODS}` : ''}
        </span>
      </div>
      <AvailabilityLegend />
      {error && <div style={S.error}>{error}</div>}
      {!grid ? (!error && <div style={{ fontSize: 13, color: 'var(--text-subtle)', padding: 12 }}>Loading availability…</div>) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 250px', gap: 16, alignItems: 'start' }} className="avail-grid">
          <AvailabilityDayGrid
            compact
            projectKey={projectKey} meta={meta} dates={grid.dates} rows={grid.rows}
            coverage={grid.coverage} covers={grid.covers} gapDays={grid.gapDays}
            groups={grid.groups}
            footer={[{
              key: 'sp', label: 'Suggested / capacity (SP)',
              cells: Object.fromEntries(inRelease.map(p => [p.id, `${byPeriod[p.id]?.suggestedSp ?? '—'} / ${p.capacitySp ?? baseSp ?? '—'}`])),
              total: `${grid.anySug ? grid.sug : '—'} / ${grid.cap}`,
            }]}
            onReload={load} onChanged={onChanged} onError={setError}
          />

          <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 14, background: 'var(--surface-sunken)' }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-subtle)' }}>Release availability</div>
            <div style={{ fontSize: 32, fontWeight: 800, lineHeight: 1.1, fontVariantNumeric: 'tabular-nums' }}>{pct(factor)}</div>
            <div style={{ height: 8, borderRadius: 4, background: 'var(--border)', overflow: 'hidden', marginTop: 8 }}>
              <i style={{ display: 'block', height: '100%', width: `${Math.round(factor * 100)}%`, background: tone.bar }} />
            </div>
            <dl style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '4px 12px', fontSize: 12, margin: '12px 0' }}>
              <dt style={{ color: 'var(--text-subtle)' }}>Person-days available</dt><dd style={{ fontWeight: 700, textAlign: 'right' }}>{n1(grid.totals.A)}</dd>
              <dt style={{ color: 'var(--text-subtle)' }}>Full-team person-days</dt><dd style={{ fontWeight: 700, textAlign: 'right' }}>{n1(grid.totals.M)}</dd>
              <dt style={{ color: 'var(--text-subtle)' }}>Lost to leave</dt><dd style={{ fontWeight: 700, textAlign: 'right' }}>{n1(grid.totals.L)}</dd>
              <dt style={{ color: 'var(--text-subtle)' }}>Lost to holidays</dt><dd style={{ fontWeight: 700, textAlign: 'right' }}>{n1(grid.totals.H)}</dd>
            </dl>
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
              <div style={{ fontSize: 11, color: 'var(--text-subtle)', marginBottom: 4 }}>By {periodWord}</div>
              <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
                <tbody>
                  {inRelease.map(p => {
                    const r = byPeriod[p.id];
                    const t = TONE[toneOf(r.totals.factor)];
                    const g = gapsOf(p);
                    return (
                      <tr key={p.id}>
                        <td style={{ padding: '3px 0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 90 }} title={p.name}>{p.name}</td>
                        <td style={{ textAlign: 'right' }}><span style={{ ...S.chip, background: t.bg, color: t.text }}>{pct(r.totals.factor)}</span></td>
                        <td style={{ textAlign: 'right', width: 34 }} title="Coverage gap days">{coverageRoles.length ? (g ? <span style={{ ...S.chip, background: 'var(--over-bg)', color: 'var(--over-text)' }}>{g}</span> : '0') : '—'}</td>
                        <td style={{ textAlign: 'right', width: 40, fontVariantNumeric: 'tabular-nums' }} title="Suggested SP">{r.suggestedSp ?? '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {grid.anySug && (
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, marginTop: 10 }}>
                <div style={{ fontSize: 11, color: 'var(--text-subtle)' }}>Suggested for the release</div>
                <div style={{ fontSize: 22, fontWeight: 800 }}>{grid.sug} SP</div>
                <div style={{ fontSize: 11, color: 'var(--text-subtle)', marginTop: 2 }}>
                  against {grid.cap} SP planned
                  {shortBy > 0 ? <> · <strong style={{ color: 'var(--over-text)' }}>{shortBy} SP short</strong></> : ' · no shortfall'}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {grid && (
        <div style={S.hint}>
          Click or drag on a day to mark leave, as in the Sprint view{meta.perms.admin ? ', and click a red cell to plan cover' : ''}. Planned capacity is each {periodWord}'s override, or Base Capacity.
        </div>
      )}
    </div>
  );
}
