import React, { useState, useEffect } from 'react';
import { invoke, view } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import CapacityScrumTab from './CapacityScrumTab';
import CapacityKanbanTab from './CapacityKanbanTab';
import AvailabilityTab from './AvailabilityTab';

// jira:projectPage — the actual "Capacity" tab, gated by manifest.yml's
// displayConditions.entityPropertyEqualTo so Jira only shows this tab for
// projects with the setting turned on (see TriCapacitySettingsPage.jsx).
// Branches on the project's board type (Scrum sprints vs Kanban iterations —
// see PROJECT-CONTEXT.md) once loaded.
export default function TriCapacityPage() {
  const [project, setProject] = useState(null);
  const [boardType, setBoardType] = useState(null);
  const [boardId, setBoardId] = useState(null);
  const [settings, setSettings] = useState(null);
  const [releaseOptions, setReleaseOptions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('periods');

  useEffect(() => {
    view.theme.enable().catch(() => {});
    view.getContext().then(async ctx => {
      const proj = ctx?.extension?.project ?? null;
      setProject(proj);
      if (!proj?.key) { setError('No project context.'); return; }

      const [boardRes, settingsRes] = await Promise.all([
        invoke('getCapacityBoardInfo', { projectKey: proj.key }),
        invoke('getCapacitySettings', { projectKey: proj.key }),
      ]);
      if (boardRes.error) { setError(boardRes.error); return; }
      setBoardType(boardRes.boardType);
      setBoardId(boardRes.boardId);
      setSettings(settingsRes.settings);

      if (settingsRes.settings?.releaseMappingEnabled) {
        const relRes = await invoke('getReleaseOptions', { projectKey: proj.key });
        setReleaseOptions(relRes.versions ?? []);
      }
    }).catch(e => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <div style={{ padding: 20, fontSize: 13, fontFamily: 'inherit', color: 'var(--text-subtle)' }}>Loading…</div>;
  }

  const confluenceReady = !!(settings?.confluenceExportEnabled && settings?.confluenceSpaceId);

  return (
    // The Sprints/Iterations table reads best at a fixed width; the availability
    // grids use the whole page so more days fit without scrolling.
    <div style={{ ...S.wrap, maxWidth: tab === 'availability' ? 'none' : 1100 }}>
      <h2 style={{ margin: 0, fontSize: 16, color: 'var(--text)' }}>Capacity</h2>

      {error && <div style={S.error}>{error}</div>}

      {!error && !settings?.spFieldId && (
        <div style={S.notice}>
          No Story Points field configured yet — set one on this project's <strong>Capacity Planning</strong> settings
          page before using Committed/Velocity here.
        </div>
      )}

      {!error && project && settings && (
        <div role="tablist" aria-label="Capacity views" style={{ display: 'flex', gap: 4, borderBottom: '1px solid var(--border)' }}>
          {[['periods', boardType === 'kanban' ? 'Iterations' : 'Sprints'], ['availability', 'Team & availability']].map(([key, label]) => (
            <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
              style={{ background: 'none', border: 'none', borderBottom: `2px solid ${tab === key ? 'var(--brand)' : 'transparent'}`, marginBottom: -1, padding: '6px 12px', fontSize: 13, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer', color: tab === key ? 'var(--brand)' : 'var(--text-subtle)' }}>
              {label}
            </button>
          ))}
        </div>
      )}

      {!error && project && settings && tab === 'availability' && (
        <AvailabilityTab
          projectKey={project.key}
          boardType={boardType}
          baseCapacitySp={settings.baseCapacitySp}
          releaseMappingEnabled={settings.releaseMappingEnabled}
          releaseOptions={releaseOptions}
        />
      )}

      {!error && project && settings && tab === 'periods' && (
        boardType === 'kanban' ? (
          <CapacityKanbanTab
            projectKey={project.key}
            spFieldId={settings.spFieldId}
            graceWindowHours={settings.graceWindowHours}
            baseCapacitySp={settings.baseCapacitySp}
            defaultIterationLengthWeeks={settings.defaultIterationLengthWeeks}
            releaseMappingEnabled={settings.releaseMappingEnabled}
            releaseThresholdPct={settings.releaseThresholdPct}
            releaseOptions={releaseOptions}
            confluenceEnabled={confluenceReady}
          />
        ) : (
          <CapacityScrumTab
            projectKey={project.key}
            boardId={boardId}
            spFieldId={settings.spFieldId}
            graceWindowHours={settings.graceWindowHours}
            baseCapacitySp={settings.baseCapacitySp}
            releaseMappingEnabled={settings.releaseMappingEnabled}
            releaseThresholdPct={settings.releaseThresholdPct}
            releaseOptions={releaseOptions}
            confluenceEnabled={confluenceReady}
            capacitySource={settings.availabilityCapacitySource || 'manual'}
            portfolioEnabled={!!settings.portfolioPlanningEnabled && !!settings.portfolioFieldId}
            portfolioThresholds={{
              warnPct: settings.portfolioWarnPct,
              criticalPct: settings.portfolioCriticalPct,
              minTolerancePp: settings.portfolioMinTolerancePp,
            }}
          />
        )
      )}
    </div>
  );
}
