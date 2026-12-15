import React, { useState, useRef, useEffect } from 'react';
import { invoke, router } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import { useCapacityRows } from './useCapacityRows';
import { CapacityTableRow, StatusChip, HideClosedToggle, fmtDate, ReleaseSelectCell, ReleasesSummaryTable } from './CapacityTableShared';
import ScrumSprintEditDialog from './ScrumSprintEditDialog';
import PortfolioDialog from './PortfolioDialog';
import { usePortfolio } from './usePortfolio';
import { buildPortfolioRows } from './portfolioModel';
import SaveToConfluenceButton from './SaveToConfluenceButton';
import { buildCapacitySnapshot } from './capacitySnapshot';
import { useAvailabilitySummary, AvailabilityCell } from './AvailabilityColumn';

const CLOSED_LIMIT_OPTIONS = [3, 5, 10, 15, 'all'];

export default function CapacityScrumTab({
  projectKey, boardId, spFieldId, graceWindowHours, baseCapacitySp,
  releaseMappingEnabled, releaseThresholdPct, releaseOptions,
  portfolioEnabled = false, portfolioThresholds = null, confluenceEnabled = false, capacitySource = 'manual',
}) {
  const [closedLimit, setClosedLimit] = useState(10);

  const {
    rows, loading, error, reload,
    committedLoadingIds, velocityLoadingIds,
    handleCapacityChange, handleCommittedChange, handleGetCommitted,
    handleVelocityChange, handleGetVelocity, handleReleaseChange,
  } = useCapacityRows({
    projectKey, spFieldId, graceWindowHours, idField: 'sprintId',
    listResolver: 'getScrumSprintsForCapacity', listKey: 'sprints', listParams: { closedLimit },
    getCommittedResolver: 'getSprintCommittedSp', setCommittedResolver: 'setSprintCommittedSp',
    getVelocityResolver: 'getSprintVelocitySp', setVelocityResolver: 'setSprintVelocitySp',
    setCapacityResolver: 'setSprintCapacityOverride', setReleaseResolver: 'setSprintReleaseId',
  });

  const [hideClosed, setHideClosed] = useState(true);
  const [editingSprint, setEditingSprint] = useState(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState(null);

  // Team Availability: per-sprint availability, gaps and suggested capacity.
  // With capacity source = availability, sprints with no override use the
  // suggestion instead of Base Capacity (the same rule the server applies for
  // TRI Velocity, Release Capacity and Portfolio).
  const [availRefresh, setAvailRefresh] = useState(0);
  const avail = useAvailabilitySummary({ projectKey, rows: rows.filter(s => s.state !== 'closed' || !hideClosed), baseSp: baseCapacitySp, refreshKey: availRefresh });
  const useSuggestion = capacitySource === 'availability' && avail.enabled;
  const fallbackFor = s => (useSuggestion && avail.results[String(s.id)]?.suggestedSp != null ? avail.results[String(s.id)].suggestedSp : baseCapacitySp);
  const effRows = rows.map(s => (s.capacitySp == null && useSuggestion && avail.results[String(s.id)]?.suggestedSp != null
    ? { ...s, capacitySp: avail.results[String(s.id)].suggestedSp } : s));
  const visibleRows = effRows.filter(s => s.state !== 'closed' || !hideClosed);

  // Portfolio Planning (opt-in per space; needs Release Mapping): actuals are
  // only fetched for releases that have a visible sprint, matching which
  // releases the summary table lists.
  const portfolioOn = portfolioEnabled && releaseMappingEnabled && !!portfolioThresholds;
  const visibleReleaseIds = visibleRows.map(s => s.releaseId).filter(Boolean);
  const portfolio = usePortfolio({ projectKey, enabled: portfolioOn, releaseIds: visibleReleaseIds });
  // The portfolio's actuals are Total Committed split by category, and its
  // targets are a share of Total Capacity — so counting/editing either one must
  // refetch them or the bar would lag behind the table.
  const refreshing = (fn) => async (...args) => {
    const res = await fn(...args);
    if (portfolioOn) portfolio.refreshActuals();
    return res;
  };
  const onGetCommitted = refreshing(handleGetCommitted);

  // Refresh the Status column: recount Committed (and the no-estimate list saved
  // with it) for every sprint mapped to a release, bypassing the raw-sprint cache,
  // then reload the Portfolio actuals. Hand-typed Committed values are skipped —
  // a recount would overwrite them.
  const [statusRefreshing, setStatusRefreshing] = useState(false);
  const refreshWaiters = useRef([]);
  const refreshStatus = async () => {
    if (statusRefreshing) return;
    setStatusRefreshing(true);
    try {
      const queue = rows.filter(r => r.releaseId && r.committedSp != null && !r.committedManual).map(r => r.id);
      const worker = async () => {
        while (queue.length) await handleGetCommitted(queue.shift(), { forceRefresh: true });
      };
      await Promise.all([worker(), worker(), worker()]);
      if (portfolioOn) await portfolio.refreshActuals();
    } finally {
      setStatusRefreshing(false);
    }
    // Resolves once the refreshed rows/actuals are committed to the screen, so a
    // caller reading them (Save to Confluence) sees the new numbers.
    await new Promise(resolve => refreshWaiters.current.push(resolve));
  };
  useEffect(() => {
    if (statusRefreshing) return;
    refreshWaiters.current.splice(0).forEach(resolve => resolve());
  }, [statusRefreshing]);
  const onCommittedChange = refreshing(handleCommittedChange);
  const onCapacityChange = refreshing(async (...args) => { const r = await handleCapacityChange(...args); setAvailRefresh(k => k + 1); return r; });
  const [portfolioReleaseId, setPortfolioReleaseId] = useState(null);
  const [portfolioSaving, setPortfolioSaving] = useState(false);
  const [portfolioError, setPortfolioError] = useState(null);

  const handleSavePortfolio = async ({ alloc, names, expectedUpdatedAt }) => {
    setPortfolioSaving(true);
    setPortfolioError(null);
    try {
      const res = await portfolio.save(portfolioReleaseId, alloc, names, expectedUpdatedAt);
      if (res.ok) { setPortfolioReleaseId(null); return; }
      // On a conflict the stored allocation was reloaded, which remounts the
      // dialog on their version; the message tells the editor to re-apply.
      setPortfolioError(res.error || 'Save failed.');
    } finally {
      setPortfolioSaving(false);
    }
  };

  // Reset to default: delete this release's own allocation so it follows the
  // space default again. Same conflict handling as a save.
  const handleResetPortfolio = async ({ expectedUpdatedAt }) => {
    setPortfolioSaving(true);
    setPortfolioError(null);
    try {
      const res = await portfolio.reset(portfolioReleaseId, expectedUpdatedAt);
      if (res.ok) { setPortfolioReleaseId(null); return; }
      setPortfolioError(res.error || 'Reset failed.');
    } finally {
      setPortfolioSaving(false);
    }
  };

  // The release's OWN allocation (null while it follows the space default).
  const portfolioDialogAllocation = portfolioReleaseId ? (portfolio.allocations[portfolioReleaseId] ?? null) : null;
  const portfolioDialogRelease = portfolioReleaseId ? releaseOptions.find(v => v.id === portfolioReleaseId) : null;

  const handleSaveEdit = async ({ goal, startDate, endDate }) => {
    setEditSaving(true);
    setEditError(null);
    try {
      const res = await invoke('updateSprintGoalAndDates', { sprintId: editingSprint.id, goal, startDate, endDate });
      if (res.error) { setEditError(res.error); return; }
      setEditingSprint(null);
      reload();
    } finally {
      setEditSaving(false);
    }
  };

  // Always builds from the latest render, so a snapshot taken after an async
  // refresh (Save to Confluence) isn't read from a stale closure.
  const snapshotBuilder = useRef(null);
  snapshotBuilder.current = () => buildCapacitySnapshot({
    periodType: 'sprint', hideClosed, visibleRows, allRows: effRows, releaseOptions,
    baseCapacitySp, releaseMappingEnabled, thresholdPct: releaseThresholdPct,
    portfolio: portfolioOn ? {
      thresholds: portfolioThresholds,
      allocations: portfolio.allocations,
      defaultAllocation: portfolio.defaultAllocation,
      actuals: portfolio.actuals,
      options: portfolio.options,
      optionsLoaded: portfolio.optionsLoaded,
      actualsLoading: portfolio.actualsLoading,
    } : null,
  });

  if (loading) {
    return <div style={{ padding: 20, fontSize: 13, color: 'var(--text-subtle)' }}>Loading sprints…</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {error && <div style={S.error}>{error}</div>}

      <div style={S.notice}>
        Use the <strong>Backlog</strong> tab to add, remove, start, or complete sprints — this table can only edit an
        existing sprint's goal, dates, and capacity numbers.{' '}
        {boardId && (
          <button
            onClick={() => router.open(`/jira/software/projects/${projectKey}/boards/${boardId}/backlog`)}
            style={{ background: 'none', border: 'none', padding: 0, color: 'var(--brand)', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12 }}
          >
            Open Backlog →
          </button>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
        <HideClosedToggle checked={hideClosed} onChange={setHideClosed} label="Hide closed sprints" />
        {!hideClosed && (
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-subtle)' }}>
            Show:
            <select value={closedLimit} onChange={e => setClosedLimit(e.target.value === 'all' ? 'all' : Number(e.target.value))} style={{ ...S.select, width: 'auto' }}>
              {CLOSED_LIMIT_OPTIONS.map(opt => (
                <option key={opt} value={opt}>{opt === 'all' ? 'All' : opt}</option>
              ))}
            </select>
          </label>
        )}
        {confluenceEnabled && (
          <div style={{ marginLeft: 'auto' }}>
            <SaveToConfluenceButton
              projectKey={projectKey}
              // Recount first so the page doesn't carry stale Status numbers.
              beforeSave={releaseMappingEnabled ? refreshStatus : undefined}
              getSnapshot={() => snapshotBuilder.current()}
            />
          </div>
        )}
      </div>

      {releaseMappingEnabled && (
        <ReleasesSummaryTable
          rows={visibleRows}
          allRows={effRows}
          releaseOptions={releaseOptions}
          baseCapacitySp={baseCapacitySp}
          thresholdPct={releaseThresholdPct}
          onRefresh={refreshStatus}
          refreshing={statusRefreshing}
          portfolio={portfolioOn ? {
            thresholds: portfolioThresholds,
            allocations: portfolio.allocations,
            defaultAllocation: portfolio.defaultAllocation,
            actuals: portfolio.actuals,
            options: portfolio.options,
            optionsLoaded: portfolio.optionsLoaded,
            actualsLoading: portfolio.actualsLoading,
            error: portfolio.error,
            onOpen: (releaseId) => { setPortfolioError(null); setPortfolioReleaseId(releaseId); },
          } : null}
        />
      )}

      <table style={S.table}>
        <thead>
          <tr>
            <th style={S.th}>Sprint</th>
            <th style={S.th}>Capacity</th>
            {avail.enabled && <th style={S.th}>Availability</th>}
            <th style={S.th}>Committed</th>
            <th style={S.th}>Velocity</th>
            <th style={S.th}>Status</th>
            {releaseMappingEnabled && <th style={S.th}>Release</th>}
            <th style={{ ...S.th, textAlign: 'right' }}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {visibleRows.length === 0 ? (
            <tr><td style={S.td} colSpan={(releaseMappingEnabled ? 7 : 6) + (avail.enabled ? 1 : 0)}>No sprints to show.</td></tr>
          ) : visibleRows.map(sprint => (
            <CapacityTableRow
              key={sprint.id}
              name={sprint.name}
              dateRangeText={sprint.startDate && sprint.endDate ? `${fmtDate(sprint.startDate)} – ${fmtDate(sprint.endDate)}` : ''}
              baseCapacitySp={baseCapacitySp}
              capacityFallback={fallbackFor(sprint)}
              capacitySp={rows.find(r => r.id === sprint.id)?.capacitySp ?? null}
              availabilitySlot={avail.enabled ? (
                <AvailabilityCell
                  summary={avail.results[String(sprint.id)]}
                  capacity={sprint.capacitySp ?? baseCapacitySp}
                  onUse={v => onCapacityChange(sprint.id, v)}
                />
              ) : undefined}
              committedSp={sprint.committedSp}
              velocitySp={sprint.velocitySp}
              committedManual={!!sprint.committedManual}
              velocityManual={!!sprint.velocityManual}
              velocityEditable={sprint.state === 'closed'}
              committedLoading={committedLoadingIds.has(sprint.id)}
              velocityLoading={velocityLoadingIds.has(sprint.id)}
              onCapacityChange={v => onCapacityChange(sprint.id, v)}
              onCommittedChange={v => onCommittedChange(sprint.id, v)}
              onGetCommitted={() => onGetCommitted(sprint.id, { forceRefresh: true })}
              onVelocityChange={v => handleVelocityChange(sprint.id, v)}
              onGetVelocity={() => handleGetVelocity(sprint.id)}
              statusSlot={<StatusChip state={sprint.state} />}
              releaseSlot={releaseMappingEnabled ? (
                <ReleaseSelectCell
                  releaseId={sprint.releaseId}
                  releaseOptions={releaseOptions}
                  onChange={v => handleReleaseChange(sprint.id, v)}
                />
              ) : undefined}
              actionsSlot={
                <button onClick={() => { setEditingSprint(sprint); setEditError(null); }} style={S.smallBtn}>Edit</button>
              }
            />
          ))}
        </tbody>
      </table>

      {editingSprint && (
        <ScrumSprintEditDialog
          sprint={editingSprint}
          saving={editSaving}
          error={editError}
          onSave={handleSaveEdit}
          onCancel={() => setEditingSprint(null)}
        />
      )}

      {portfolioOn && portfolioReleaseId && (
        <PortfolioDialog
          // Remounts on a different release or when the stored version changes
          // (e.g. after a conflict reload) so inputs and loadedUpdatedAt stay in step.
          key={`${portfolioReleaseId}:${portfolioDialogAllocation?.updatedAt ?? 'none'}:${portfolio.defaultAllocation?.updatedAt ?? 'none'}`}
          releaseName={portfolioDialogRelease?.name ?? '(deleted release)'}
          model={buildPortfolioRows({
            options: portfolio.options,
            optionsLoaded: portfolio.optionsLoaded,
            allocation: portfolioDialogAllocation ?? portfolio.defaultAllocation ?? null,
            isDefault: !portfolioDialogAllocation,
            actuals: portfolio.actuals[portfolioReleaseId] ?? null,
            historical: !!portfolioDialogRelease?.released,
            thresholds: portfolioThresholds,
          })}
          loadedUpdatedAt={portfolioDialogAllocation?.updatedAt ?? null}
          hasDefault={!!portfolio.defaultAllocation}
          saving={portfolioSaving}
          error={portfolioError}
          optionsError={portfolio.optionsError}
          onSave={handleSavePortfolio}
          onReset={handleResetPortfolio}
          onCancel={() => setPortfolioReleaseId(null)}
        />
      )}
    </div>
  );
}
