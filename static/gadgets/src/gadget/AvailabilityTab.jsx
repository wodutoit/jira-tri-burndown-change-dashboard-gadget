import React, { useState, useEffect, useCallback } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import { localTodayISO } from './gadgetUtils';
import { periodFromRow, defaultPeriodIndex, fmtRange } from './availabilityUi';
import AvailabilitySprintView from './AvailabilitySprintView';
import AvailabilityReleaseView from './AvailabilityReleaseView';
import AvailabilityPeopleView from './AvailabilityPeopleView';
import LeaveDialog from './LeaveDialog';

const VIEWS = [['sprint', 'Sprint'], ['release', 'Release'], ['people', 'People']];

// "Team & availability" sub-tab of the Capacity page.
export default function AvailabilityTab({ projectKey, boardType, baseCapacitySp, releaseMappingEnabled, releaseOptions }) {
  const isKanban = boardType === 'kanban';
  const periodWord = isKanban ? 'iteration' : 'sprint';
  const [meta, setMeta] = useState(null);
  const [periods, setPeriods] = useState([]);
  const [index, setIndex] = useState(0);
  const [view, setView] = useState('sprint');
  const [error, setError] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [leaveFor, setLeaveFor] = useState(null); // { accountId, start, block? } | null

  const loadMeta = useCallback(() => invoke('getAvailabilityMeta', { projectKey }).then(res => {
    if (res.error) setError(res.error); else setMeta(res);
  }).catch(e => setError(String(e.message || e))), [projectKey]);

  const loadPeriods = useCallback(async (keepId) => {
    const res = isKanban
      ? await invoke('getKanbanIterations', { projectKey })
      : await invoke('getScrumSprintsForCapacity', { projectKey, closedLimit: 5 });
    if (res.error) setError(res.error);
    const list = ((isKanban ? res.iterations : res.sprints) || []).map(periodFromRow).filter(Boolean)
      .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    setPeriods(list);
    setIndex(prev => {
      if (keepId) { const i = list.findIndex(p => p.id === keepId); if (i >= 0) return i; }
      return defaultPeriodIndex(list, localTodayISO());
    });
  }, [projectKey, isKanban]);

  useEffect(() => { loadMeta(); loadPeriods(); }, [loadMeta, loadPeriods]);

  const onChanged = (info) => {
    setRefreshKey(k => k + 1);
    loadMeta();
    if (info?.capacityFor) loadPeriods(info.capacityFor);
  };

  if (error && !meta) return <div style={S.error}>{error}</div>;
  if (!meta) return <div style={{ padding: 20, fontSize: 13, color: 'var(--text-subtle)' }}>Loading team…</div>;

  const period = periods[index] || null;
  const editablePeople = meta.team.members.filter(m => meta.perms.admin || m.accountId === meta.me);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {error && <div style={S.error}>{error}</div>}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <div role="group" aria-label="View" style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 4, overflow: 'hidden' }}>
          {VIEWS.map(([v, label]) => (
            <button key={v} aria-pressed={view === v} onClick={() => setView(v)}
              style={{ border: 'none', borderLeft: v === 'sprint' ? 'none' : '1px solid var(--border)', padding: '6px 12px', fontSize: 13, fontFamily: 'inherit', cursor: 'pointer', background: view === v ? 'var(--info-bg)' : 'var(--surface)', color: view === v ? 'var(--info-text)' : 'var(--text)', fontWeight: view === v ? 700 : 500 }}>
              {v === 'sprint' ? (isKanban ? 'Iteration' : 'Sprint') : label}
            </button>
          ))}
        </div>
        {view === 'sprint' && period && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button style={S.smallBtn} disabled={index <= 0} onClick={() => setIndex(i => i - 1)} aria-label={`Previous ${periodWord}`}>◀</button>
            <strong style={{ whiteSpace: 'nowrap' }}>{period.name}</strong>
            <span style={{ fontSize: 12, color: 'var(--text-subtlest)', whiteSpace: 'nowrap' }}>{fmtRange(period.start, period.end)}</span>
            <button style={S.smallBtn} disabled={index >= periods.length - 1} onClick={() => setIndex(i => i + 1)} aria-label={`Next ${periodWord}`}>▶</button>
          </div>
        )}
        <div style={{ flex: 1 }} />
        {editablePeople.length > 0 && (
          <button style={S.btn} onClick={() => setLeaveFor({ accountId: editablePeople.find(p => p.accountId === meta.me)?.accountId || editablePeople[0].accountId, start: period?.start })}>+ Add leave</button>
        )}
      </div>

      {meta.holidayData.monthsLeft < 12 && (
        <div style={S.notice}>Public holiday data runs out at the end of {Math.max(...meta.holidayData.years)}. An app update will extend it; admins can add dates as overrides until then.</div>
      )}

      {view === 'sprint' && (period ? (
        <AvailabilitySprintView projectKey={projectKey} meta={meta} period={period} baseSp={baseCapacitySp} isKanban={isKanban} refreshKey={refreshKey} onChanged={onChanged} />
      ) : <div style={S.notice}>No {periodWord}s yet. {isKanban ? 'Add an iteration on the Iterations tab.' : 'Create a sprint in the Backlog.'}</div>)}

      {view === 'release' && (releaseMappingEnabled ? (
        <AvailabilityReleaseView projectKey={projectKey} meta={meta} periods={periods} releaseOptions={releaseOptions} baseSp={baseCapacitySp}
          defaultReleaseId={period?.releaseId} refreshKey={refreshKey} periodWord={periodWord} onChanged={onChanged} />
      ) : <div style={S.notice}>The release view needs Release Mapping, which you can turn on in this space's Capacity Planning settings.</div>)}

      {view === 'people' && (
        <AvailabilityPeopleView projectKey={projectKey} meta={meta} periods={periods} periodWord={periodWord} refreshKey={refreshKey} onChanged={onChanged}
          onOpenLeave={(accountId, block) => setLeaveFor({ accountId, start: period?.start, block })} />
      )}

      {leaveFor && (
        <LeaveDialog projectKey={projectKey} people={editablePeople} roles={meta.roles} initialAccountId={leaveFor.accountId} initialStart={leaveFor.start} initialBlock={leaveFor.block}
          onClose={() => setLeaveFor(null)} onSaved={() => onChanged()} />
      )}
    </div>
  );
}
