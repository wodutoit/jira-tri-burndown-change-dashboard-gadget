import React, { useState, useEffect } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import { periodFromRow, pct, toneOf, TONE } from './availabilityUi';

// Per-row availability summary for the Sprints/Iterations table. Returns
// { enabled: false } when the space has nobody on its team yet, so the table
// can hide the column.
export function useAvailabilitySummary({ projectKey, rows, baseSp, refreshKey }) {
  const [state, setState] = useState({ enabled: false, results: {} });
  const periods = rows.map(periodFromRow).filter(Boolean).map(p => ({ id: p.id, start: p.start, end: p.end }));
  const key = periods.map(p => `${p.id}:${p.start}:${p.end}`).join('|');
  useEffect(() => {
    if (!projectKey || !periods.length) return undefined;
    let live = true;
    invoke('getAvailabilitySummary', { projectKey, periods: periods.slice(0, 60), baseSp })
      .then(res => { if (live && !res.error) setState({ enabled: !!res.enabled, results: res.results || {} }); })
      .catch(() => {});
    return () => { live = false; };
  }, [projectKey, key, baseSp, refreshKey]);
  return state;
}

const SHORT = { qa: 'QA', dev: 'Dev', ba: 'BA', design: 'Design', lead: 'Lead' };

export function AvailabilityCell({ summary, capacity, onUse }) {
  if (!summary) return <span style={{ fontSize: 12, color: 'var(--text-subtlest)' }}>—</span>;
  const tone = TONE[toneOf(summary.factor)];
  const gaps = Object.entries(summary.gaps || {});
  const differs = summary.suggestedSp !== null && summary.suggestedSp !== capacity;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 130 }}>
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ ...S.chip, background: tone.bg, color: tone.text }} title="Team availability">{pct(summary.factor)}</span>
        {gaps.map(([role, n]) => (
          <span key={role} style={{ ...S.chip, background: 'var(--over-bg)', color: 'var(--over-text)' }} title={`Working days with ${role} below its minimum`}>{SHORT[role] || role} {n}</span>
        ))}
      </div>
      {summary.suggestedSp !== null && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11, color: 'var(--text-subtle)' }}>
          Suggests {summary.suggestedSp} SP
          {differs && onUse && <button style={{ ...S.smallBtn, padding: '2px 8px' }} onClick={() => onUse(summary.suggestedSp)}>Use</button>}
        </div>
      )}
    </div>
  );
}
