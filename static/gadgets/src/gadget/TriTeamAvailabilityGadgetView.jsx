import React, { useState, useEffect } from 'react';
import { invoke, view } from '@forge/bridge';
import { localTodayISO } from './gadgetUtils';
import { useDashboardReleaseFilter } from './useDashboardReleaseFilter';
import { toUtcMs, addDaysISO, fmtDay, n1, pct, toneOf, TONE, roleName, utcOffsetMinutes } from './availabilityUi';

const LABEL_W = 130;

// TRI Team Availability — one release across spaces. Each space's sprints or
// iterations sit on one shared date axis (schedules rarely line up), shaded by
// team availability, with a red badge for coverage-gap days. Kanban spaces
// follow the Scrum spaces' release timeframe; with only Kanban spaces the
// gadget shows their active and future iterations.
export default function TriTeamAvailabilityGadgetView() {
  const [config, setConfig] = useState(null);
  const [releaseName, setReleaseName] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [fetching, setFetching] = useState(false);
  const [open, setOpen] = useState(null);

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

  // Shared axis: from the earliest period start to the latest end (or the release date).
  const starts = allPeriods.map(p => p.start).sort();
  const ends = allPeriods.map(p => p.end).sort();
  const releaseDates = ok.map(r => r.releaseDate).filter(Boolean).sort();
  const axisStart = starts[0];
  const axisEnd = [ends[ends.length - 1], releaseDates[releaseDates.length - 1]].filter(Boolean).sort().pop();
  const span = axisStart && axisEnd ? toUtcMs(addDaysISO(axisEnd, 1)) - toUtcMs(axisStart) : 1;
  const x = d => Math.max(0, Math.min(100, ((toUtcMs(d) - toUtcMs(axisStart)) / span) * 100));
  const ticks = [];
  if (axisStart) {
    // A tick on each Monday, thinned to at most ~7 labels.
    let d = axisStart;
    while (new Date(toUtcMs(d)).getUTCDay() !== 1) d = addDaysISO(d, 1);
    const all = [];
    for (; d <= axisEnd; d = addDaysISO(d, 7)) all.push(d);
    const step = Math.ceil(all.length / 7);
    all.forEach((t, i) => { if (i % step === 0) ticks.push(t); });
  }

  let A = 0, M = 0, G = 0;
  allPeriods.forEach(p => { A += p.available; M += p.maximum; G += Object.values(p.gaps || {}).reduce((a, n) => a + n, 0); });
  const lowest = ok.flatMap(r => r.periods.map(p => ({ space: r.name, ...p }))).sort((a, b) => a.factor - b.factor)[0];
  const gapRoles = {};
  allPeriods.forEach(p => Object.entries(p.gaps || {}).forEach(([r, n]) => { gapRoles[r] = (gapRoles[r] || 0) + n; }));

  return (
    <div style={{ padding: '14px 16px 16px', fontFamily: 'inherit', color: 'var(--text)', fontSize: 13, opacity: fetching ? 0.7 : 1 }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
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
        <div style={{ display: 'flex', gap: 10, fontSize: 11, color: 'var(--text-subtle)', flexWrap: 'wrap' }}>
          {[['ok', '90%+'], ['warn', '75–89%'], ['bad', 'Under 75%']].map(([k, l]) => (
            <span key={k}><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: TONE[k].bg, border: `1px solid ${TONE[k].text}`, verticalAlign: -1, marginRight: 4 }} />{l}</span>
          ))}
          <span><i style={{ display: 'inline-grid', placeItems: 'center', width: 14, height: 14, borderRadius: 7, background: 'var(--over)', color: '#fff', fontSize: 9, fontStyle: 'normal', verticalAlign: -2, marginRight: 4 }}>n</i>Coverage gap days</span>
        </div>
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
        <div style={{ overflowX: 'auto' }}>
          <div style={{ minWidth: 560 }}>
            <div style={{ position: 'relative', height: 20, marginLeft: LABEL_W, fontSize: 11, color: 'var(--text-subtlest)' }}>
              {ticks.map(t => <span key={t} style={{ position: 'absolute', left: `${x(t)}%`, transform: 'translateX(-50%)', whiteSpace: 'nowrap' }}>{fmtDay(t)}</span>)}
            </div>
            {ok.map(r => (
              <React.Fragment key={r.projectKey}>
                <div style={{ display: 'grid', gridTemplateColumns: `${LABEL_W}px minmax(0,1fr)`, alignItems: 'center', minHeight: 50, borderTop: '1px solid var(--border)' }}>
                  <button onClick={() => config.showNames !== false && setOpen(o => (o === r.projectKey ? null : r.projectKey))}
                    style={{ textAlign: 'left', background: 'none', border: 'none', padding: '4px 6px 4px 0', color: 'var(--text)', fontFamily: 'inherit', cursor: config.showNames !== false ? 'pointer' : 'default' }}
                    aria-expanded={open === r.projectKey}>
                    <strong style={{ fontSize: 13 }}>{config.showNames !== false ? (open === r.projectKey ? '▾ ' : '▸ ') : ''}{r.name}</strong>
                    <span style={{ display: 'block', fontSize: 11, color: 'var(--text-subtlest)' }}>
                      {r.boardType === 'kanban' ? 'Kanban' : 'Scrum'} · {r.teamSize} {r.teamSize === 1 ? 'person' : 'people'}{timeframeNote(r)}
                      {Object.keys(r.roleMinimums || {}).length ? ` · ${Object.entries(r.roleMinimums).map(([k]) => `${r.roleCounts?.[k] || 0} ${roleName(roles, k)}`).join(', ')}` : ''}
                    </span>
                  </button>
                  <div style={{ position: 'relative', height: 38 }}>
                    {r.periods.map(p => {
                      const l = x(p.start), w = x(addDaysISO(p.end, 1)) - l;
                      const tone = TONE[toneOf(p.factor)];
                      const gaps = Object.values(p.gaps || {}).reduce((a, n) => a + n, 0);
                      const title = `${r.name} ${p.name} (${fmtDay(p.start)} – ${fmtDay(p.end)}): ${pct(p.factor)} available${p.suggestedSp != null ? `, suggests ${p.suggestedSp} SP` : ''}${gaps ? `; gaps: ${Object.entries(p.gaps).map(([k, n]) => `${roleName(roles, k)} ${n}`).join(', ')}` : ''}`;
                      return (
                        <div key={p.id} title={title} style={{ position: 'absolute', left: `${l}%`, width: `${w}%`, top: 3, bottom: 3, borderRadius: 4, background: tone.bg, color: tone.text, border: '2px solid var(--surface)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, fontSize: 11, fontWeight: 700, overflow: 'hidden', whiteSpace: 'nowrap' }}>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name} · {pct(p.factor)}</span>
                          {gaps > 0 && <span style={{ flex: 'none', minWidth: 18, height: 18, borderRadius: 9, background: 'var(--over)', color: '#fff', display: 'grid', placeItems: 'center', fontSize: 10, padding: '0 4px' }}>{gaps}</span>}
                        </div>
                      );
                    })}
                    {r.releaseDate && r.releaseDate >= axisStart && r.releaseDate <= axisEnd && (
                      <div title={`${r.releaseName} release date ${fmtDay(r.releaseDate)}`} style={{ position: 'absolute', left: `calc(${x(addDaysISO(r.releaseDate, 1))}% - 2px)`, top: 0, bottom: 0, borderLeft: '2px dashed var(--text-subtlest)' }} />
                    )}
                  </div>
                </div>
                {open === r.projectKey && config.showNames !== false && <PeopleTable r={r} roles={roles} />}
              </React.Fragment>
            ))}
          </div>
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

function Kpi({ label, value, sub, danger }) {
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '8px 10px' }}>
      <div style={{ fontSize: 11, color: 'var(--text-subtle)' }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: danger ? 'var(--over-text)' : 'var(--text)' }}>{value}</div>
      {sub ? <div style={{ fontSize: 11, color: 'var(--text-subtlest)' }}>{sub}</div> : null}
    </div>
  );
}

// Days each person is away (leave + holidays) per period — only returned by
// the resolver for spaces the viewer can browse.
function PeopleTable({ r, roles }) {
  return (
    <div style={{ marginLeft: LABEL_W, marginBottom: 8, overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', fontSize: 12, width: '100%' }}>
        <thead>
          <tr>
            <th style={{ textAlign: 'left', padding: '4px 6px', color: 'var(--text-subtlest)', fontWeight: 600 }}>Days away</th>
            {r.periods.map(p => <th key={p.id} style={{ textAlign: 'center', padding: '4px 6px', color: 'var(--text-subtlest)', fontWeight: 600 }}>{p.name}</th>)}
          </tr>
        </thead>
        <tbody>
          {(r.people || []).map(m => (
            <tr key={m.accountId} style={{ borderTop: '1px solid var(--border-subtle)' }}>
              <td style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>{m.displayName} <span style={{ color: 'var(--text-subtlest)' }}>· {roleName(roles, m.role)}</span></td>
              {r.periods.map(p => {
                const s = p.people?.[m.accountId];
                return <td key={p.id} style={{ textAlign: 'center', padding: '4px 6px', fontVariantNumeric: 'tabular-nums', color: s?.lost ? 'var(--filling-text)' : 'var(--text-subtlest)', fontWeight: s?.lost ? 700 : 400 }}>{s ? (s.lost ? n1(s.lost) : '–') : ''}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
