import React, { useState, useEffect } from 'react';
import { invoke, view } from '@forge/bridge';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer,
} from 'recharts';
import { useDisplayMode, bothLayoutStyle } from './useDisplayMode';
import IssueLink from './IssueLink';
import ReturnsSection from './ReturnsSection';

const RED = '#E36B5A';
const PURPLE = '#8777D9';
const RED_HDR = '#C00000';
const RED_ZEBRA = '#FCE4D633';

function fmtEventDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('en-AU', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function CustomTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 4, padding: '6px 10px', fontSize: 12 }}>
      <div style={{ fontWeight: 700, color: 'var(--text)' }}>{label}</div>
      {payload.map(p => (
        <div key={p.dataKey} style={{ color: p.dataKey === 'returns' ? PURPLE : RED }}>
          {p.value} {p.dataKey === 'returns' ? 'return move' : 'rework event'}{p.value === 1 ? '' : 's'}
        </div>
      ))}
    </div>
  );
}

function ReworkChart({ data }) {
  const showReturns = !!data.returns?.enabled;
  const chartData = data.labels.map((label, i) => ({
    label, count: data.reworkCount[i], returns: data.returnMoveCount?.[i] ?? 0,
  }));
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={chartData} margin={{ top: 4, right: 8, bottom: 0, left: -10 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
        <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--text-subtlest)' }} interval="preserveStartEnd" />
        <YAxis tick={{ fontSize: 10, fill: 'var(--text-subtlest)' }} allowDecimals={false} />
        <Tooltip content={<CustomTooltip />} />
        <Bar dataKey="count" fill={RED} />
        {showReturns && <Bar dataKey="returns" fill={PURPLE} />}
      </BarChart>
    </ResponsiveContainer>
  );
}

function EventsTable({ events }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      <div style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 4 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr>
              {['Issue ID', 'Title', 'Date', 'SP'].map(h => (
                <th key={h} style={{
                  background: RED_HDR, color: '#FFFFFF', fontWeight: 700, textAlign: (h === 'Issue ID' || h === 'Title') ? 'left' : 'center',
                  padding: '6px 10px', position: 'sticky', top: 0,
                }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {events.length === 0 && (
              <tr><td colSpan={4} style={{ padding: 10, textAlign: 'center', color: 'var(--text-subtlest)', fontStyle: 'italic' }}>No rework events.</td></tr>
            )}
            {events.map((ev, i) => (
              <tr key={i} style={{ background: i % 2 === 1 ? RED_ZEBRA : 'transparent' }}>
                <td style={{ padding: '5px 10px', borderTop: '1px solid var(--border)', whiteSpace: 'nowrap' }}>
                  <IssueLink issueKey={ev.key} />
                </td>
                <td style={{ padding: '5px 10px', borderTop: '1px solid var(--border)' }}>{ev.summary}</td>
                <td style={{ padding: '5px 10px', borderTop: '1px solid var(--border)', textAlign: 'center' }}>{fmtEventDate(ev.ts)}</td>
                <td style={{ padding: '5px 10px', borderTop: '1px solid var(--border)', textAlign: 'center', fontWeight: 600 }}>
                  {ev.sp}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function TriKanbanReworkGadgetView() {
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState(null);
  const [data, setData]           = useState(null);
  const [config, setConfig]       = useState(null);
  const [fromCache, setFromCache] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const { isBoth, isTwoCol, viewMode, toggleViewMode } = useDisplayMode(config?.displayMode);

  async function fetchData(cfg, forceRefresh = false) {
    if (forceRefresh) setRefreshing(true);
    const result = await invoke('getKanbanReworkData', {
      projectKey:    cfg.projectKey,
      iterationMode: cfg.iterationMode,
      iterationId:   cfg.iterationId,
      spFieldId:     cfg.spFieldId,
      statusMapping: cfg.statusMapping,
      returnIssueType: cfg.returnIssueType || '',
      forceRefresh,
    });
    if (result.error) throw new Error(result.error);
    setData(result.data);
    setFromCache(result.fromCache ?? false);
  }

  const hasConfig = (cfg) =>
    cfg && cfg.projectKey && cfg.spFieldId && cfg.statusMapping &&
    (cfg.iterationMode === 'active' || cfg.iterationId);

  useEffect(() => {
    view.theme.enable().catch(() => {});
    view.getContext().catch(() => ({}))
      .then(ctx => setConfig(ctx?.extension?.gadgetConfiguration ?? {}))
      .catch(e => setError(String(e)));
  }, []);

  useEffect(() => {
    if (!config) return;
    if (!hasConfig(config)) { setLoading(false); return; }
    setError(null);
    fetchData(config)
      .catch(e => setError(String(e)))
      .finally(() => setLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  const handleRefresh = async () => {
    if (!config) return;
    setError(null);
    try {
      await fetchData(config, true);
    } catch (e) {
      setError(String(e));
    } finally {
      setRefreshing(false);
    }
  };

  if (loading) {
    return <div style={{ padding: 20, fontSize: 13, fontFamily: 'inherit' }}>Loading…</div>;
  }

  if (!hasConfig(config)) {
    return <div style={{ padding: 16, color: 'var(--text-subtlest)', fontSize: 13, fontFamily: 'inherit' }}>
      Edit this gadget to configure a space and iteration.
    </div>;
  }

  if (error) {
    return <div style={{ padding: 16, color: 'var(--over-text)', fontSize: 13, fontFamily: 'inherit' }}>
      Error: {error}
      <button onClick={handleRefresh} style={{ marginLeft: 12, fontSize: 12, cursor: 'pointer' }}>Retry</button>
    </div>;
  }

  if (!data) return <div style={{ padding: 16, fontSize: 13, fontFamily: 'inherit' }}>No data.</div>;

  return (
    <div style={{ padding: '12px 14px 14px', fontFamily: 'inherit', color: 'var(--text)', fontSize: 13 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
        <div>
          <div style={{ fontSize: 14, fontWeight: 700 }}>{data.spaceName ? `${data.spaceName}: ${data.sprintName}` : data.sprintName}</div>
          <div style={{ fontSize: 11, color: 'var(--text-subtlest)' }}>
            {data.startDate} – {data.endDate}
            {fromCache && !refreshing && <span style={{ marginLeft: 8, opacity: 0.6 }}>· cached</span>}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {!isBoth && (
            <button
              onClick={toggleViewMode}
              title={`Switch to ${viewMode === 'chart' ? 'table' : 'chart'} view`}
              style={{ fontSize: 11, color: 'var(--text-subtlest)', background: 'none', border: '1px solid var(--border)', borderRadius: 3, padding: '3px 8px', cursor: 'pointer', fontFamily: 'inherit' }}
            >
              {viewMode === 'chart' ? '☰ Table' : '📊 Chart'}
            </button>
          )}
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            title="Refresh data"
            style={{ fontSize: 11, color: 'var(--text-subtlest)', background: 'none', border: '1px solid var(--border)', borderRadius: 3, padding: '3px 8px', cursor: 'pointer', fontFamily: 'inherit' }}
          >
            {refreshing ? '⟳ Refreshing…' : '⟳ Refresh'}
          </button>
        </div>
      </div>

      {isBoth ? (
        <div style={isTwoCol ? bothLayoutStyle.twoCol : bothLayoutStyle.oneCol}>
          <ReworkChart data={data} />
          <EventsTable events={data.events} />
        </div>
      ) : (
        viewMode === 'table' ? <EventsTable events={data.events} /> : <ReworkChart data={data} />
      )}

      <ReturnsSection returns={data.returns} />
    </div>
  );
}
