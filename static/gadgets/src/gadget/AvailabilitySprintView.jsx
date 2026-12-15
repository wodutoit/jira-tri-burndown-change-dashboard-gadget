import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import AvailabilityDayGrid, { AvailabilityLegend } from './AvailabilityDayGrid';
import { n1, pct, toneOf, TONE, roleName } from './availabilityUi';

export default function AvailabilitySprintView({ projectKey, meta, period, baseSp, isKanban, refreshKey, onChanged }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [applying, setApplying] = useState(false);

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

  const minimums = meta.team.roleMinimums || {};
  const coverageRoles = Object.keys(minimums).filter(r => minimums[r] > 0);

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
      <AvailabilityLegend />
      {error && <div style={S.error}>{error}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 250px', gap: 16, alignItems: 'start' }} className="avail-grid">
        <AvailabilityDayGrid
          projectKey={projectKey} meta={meta} dates={dates} rows={data.rows}
          coverage={data.coverage} covers={data.covers || []}
          gapDays={Object.fromEntries(coverageRoles.map(r => [r, data.byRole[r]?.gapDays || 0]))}
          onReload={load} onChanged={onChanged} onError={setError}
        />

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

    </div>
  );
}
