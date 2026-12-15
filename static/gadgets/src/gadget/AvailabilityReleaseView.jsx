import React, { useState, useEffect } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import { fmtDay, n1, pct, toneOf, TONE, roleName, initials, avatarColour } from './availabilityUi';

// People × the release's mapped sprints/iterations, with team availability,
// coverage-gap days per role and suggested vs planned capacity per period.
export default function AvailabilityReleaseView({ projectKey, meta, periods, releaseOptions, baseSp, defaultReleaseId, refreshKey, periodWord }) {
  const mappedIds = new Set(periods.map(p => p.releaseId).filter(Boolean));
  const choices = releaseOptions.filter(v => mappedIds.has(v.id));
  const [releaseId, setReleaseId] = useState(defaultReleaseId && mappedIds.has(defaultReleaseId) ? defaultReleaseId : choices[0]?.id || null);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const inRelease = periods.filter(p => p.releaseId === releaseId).sort((a, b) => (a.start < b.start ? -1 : 1));
  const key = inRelease.map(p => `${p.id}:${p.start}:${p.end}`).join('|');

  useEffect(() => {
    if (!inRelease.length) { setData(null); return undefined; }
    let live = true;
    setError(null);
    invoke('getAvailabilitySummary', { projectKey, baseSp, includePeople: true, periods: inRelease.map(p => ({ id: p.id, start: p.start, end: p.end })) })
      .then(res => { if (!live) return; if (res.error) setError(res.error); else setData(res); })
      .catch(e => live && setError(String(e.message || e)));
    return () => { live = false; };
  }, [projectKey, key, baseSp, refreshKey]);

  if (!choices.length) {
    return <div style={S.notice}>No {periodWord}s are mapped to a release yet. Map them to releases on the {periodWord === 'sprint' ? 'Sprints' : 'Iterations'} tab to see a release view.</div>;
  }
  const minimums = meta.team.roleMinimums || {};
  const coverageRoles = Object.keys(minimums).filter(r => minimums[r] > 0);
  const results = data?.results || {};
  let TA = 0, TM = 0, sug = 0, cap = 0;
  inRelease.forEach(p => {
    const r = results[p.id];
    if (!r) return;
    TA += r.available; TM += r.maximum;
    sug += r.suggestedSp ?? 0;
    cap += p.capacitySp ?? baseSp ?? 0;
  });
  const cellStyle = f => ({ height: 36, minWidth: 88, borderRadius: 4, display: 'grid', placeItems: 'center', fontWeight: 700, fontVariantNumeric: 'tabular-nums', background: TONE[toneOf(f)].bg, color: TONE[toneOf(f)].text });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <label style={{ fontSize: 12, color: 'var(--text-subtle)', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          Release
          <select value={releaseId || ''} onChange={e => setReleaseId(e.target.value)} style={{ ...S.select, width: 'auto' }}>
            {choices.map(v => <option key={v.id} value={v.id}>{v.name}{v.releaseDate ? ` · ${fmtDay(v.releaseDate)} ${v.releaseDate.slice(0, 4)}` : ''}</option>)}
          </select>
        </label>
        <span style={{ fontSize: 11, color: 'var(--text-subtle)' }}>
          <i style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: 'var(--ok-bg)', verticalAlign: -2 }} /> 90% or more
          {'  '}<i style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: 'var(--filling-bg)', verticalAlign: -2, marginLeft: 8 }} /> 75–89%
          {'  '}<i style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: 'var(--over-bg)', verticalAlign: -2, marginLeft: 8 }} /> Under 75%
        </span>
      </div>
      {error && <div style={S.error}>{error}</div>}
      {!data ? <div style={{ fontSize: 13, color: 'var(--text-subtle)' }}>Loading…</div> : (
        <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: 12, width: '100%' }}>
            <thead>
              <tr>
                <th style={{ ...S.th, background: 'var(--surface-sunken)' }}>Person</th>
                {inRelease.map(p => <th key={p.id} style={{ ...S.th, textAlign: 'center', background: 'var(--surface-sunken)', textTransform: 'none', letterSpacing: 0 }}>{p.name}<br /><span style={{ fontWeight: 400 }}>{fmtDay(p.start)}</span></th>)}
                <th style={{ ...S.th, textAlign: 'right', background: 'var(--surface-sunken)' }}>Release</th>
              </tr>
            </thead>
            <tbody>
              {(data.members || []).map(m => {
                let A = 0, M = 0;
                return (
                  <tr key={m.accountId}>
                    <td style={{ padding: '6px 10px', whiteSpace: 'nowrap', borderBottom: '1px solid var(--border-subtle)' }}>
                      <span style={{ display: 'inline-grid', placeItems: 'center', width: 22, height: 22, borderRadius: '50%', background: avatarColour(m.accountId), color: '#fff', fontSize: 10, fontWeight: 700, marginRight: 8 }}>{initials(m.displayName)}</span>
                      {m.displayName} <span style={{ color: 'var(--text-subtlest)' }}>· {roleName(meta.roles, m.role)}</span>
                    </td>
                    {inRelease.map(p => {
                      const st = results[p.id]?.people?.[m.accountId];
                      if (!st) return <td key={p.id} />;
                      A += st.avail; M += st.max;
                      const f = st.max ? st.avail / st.max : 0;
                      return <td key={p.id} style={{ padding: 2, borderBottom: '1px solid var(--border-subtle)' }}>{st.max ? <div style={cellStyle(f)}>{n1(st.avail)}/{st.max}</div> : <div style={{ textAlign: 'center', color: 'var(--text-subtlest)' }}>—</div>}</td>;
                    })}
                    <td style={{ padding: '6px 10px', textAlign: 'right', color: 'var(--text-subtle)', borderBottom: '1px solid var(--border-subtle)' }}>{M ? pct(A / M) : '—'}</td>
                  </tr>
                );
              })}
              {coverageRoles.map(r => {
                let G = 0;
                return (
                  <tr key={`gap-${r}`} style={{ background: 'var(--surface-sunken)' }}>
                    <td style={{ padding: '6px 10px', fontWeight: 700 }}>{roleName(meta.roles, r)} gap days</td>
                    {inRelease.map(p => {
                      const g = results[p.id]?.gaps?.[r] || 0;
                      G += g;
                      return <td key={p.id} style={{ textAlign: 'center' }}><span style={{ ...S.chip, background: g ? 'var(--over-bg)' : 'var(--ok-bg)', color: g ? 'var(--over-text)' : 'var(--ok-text)' }}>{g}</span></td>;
                    })}
                    <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 700 }}>{G}</td>
                  </tr>
                );
              })}
              <tr style={{ background: 'var(--surface-sunken)' }}>
                <td style={{ padding: '6px 10px', fontWeight: 700 }}>Team availability</td>
                {inRelease.map(p => { const r = results[p.id]; return <td key={p.id} style={{ padding: 2 }}>{r ? <div style={cellStyle(r.factor)}>{pct(r.factor)}</div> : null}</td>; })}
                <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 700 }}>{TM ? pct(TA / TM) : '—'}</td>
              </tr>
              <tr style={{ background: 'var(--surface-sunken)' }}>
                <td style={{ padding: '6px 10px', fontWeight: 700 }}>Suggested / capacity (SP)</td>
                {inRelease.map(p => <td key={p.id} style={{ textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>{results[p.id]?.suggestedSp ?? '—'} / {p.capacitySp ?? baseSp ?? '—'}</td>)}
                <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 700 }}>{sug} / {cap}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      {data && (
        <div style={S.hint}>
          On this release, availability suggests {sug} SP against {cap} SP of planned capacity
          {cap > sug ? ` (${cap - sug} SP short)` : ''}. Capacity shows each {periodWord}'s override, or Base Capacity.
        </div>
      )}
    </div>
  );
}
