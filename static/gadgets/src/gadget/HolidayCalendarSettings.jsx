import React, { useState, useEffect } from 'react';
import { invoke } from '@forge/bridge';
import { editStyles as S } from './sprintConfigShared';
import { dayName, fmtDay } from './availabilityUi';

// Settings → Holiday calendars. Everyone can browse the bundled public
// holidays per region and year; Jira admins can add, hide or restore dates
// (site-wide, for everyone in that region).
export default function HolidayCalendarSettings() {
  const [region, setRegion] = useState('AU-NSW');
  const [year, setYear] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ date: '', name: '' });

  const load = (r = region, y = year) => {
    const yy = y ?? new Date().getFullYear();
    invoke('getHolidayCalendar', { region: r, year: yy }).then(res => {
      if (res.error) {
        // Before 2027 the current year isn't covered: fall back to the first covered year.
        if (y === null && /Year not covered/.test(res.error)) { setYear(2027); load(r, 2027); return; }
        setError(res.error); return;
      }
      // First open in a year the bundled data doesn't cover (e.g. late 2026): start on the first bundled year.
      if (y === null && res.dataYears && !res.dataYears.includes(yy)) { setYear(res.dataYears[0]); load(r, res.dataYears[0]); return; }
      setError(null);
      setData(res);
      if (y === null) setYear(yy);
    }).catch(e => setError(String(e.message || e)));
  };
  useEffect(() => { load(region, year); }, [region, year]);

  const act = async (payload) => {
    setBusy(true); setError(null);
    try {
      const res = await invoke('setHolidayOverride', { region, ...payload });
      if (res.error) setError(res.error); else load();
    } finally { setBusy(false); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <select value={region} onChange={e => setRegion(e.target.value)} style={{ ...S.select, width: 'auto' }} aria-label="Region">
          {(data?.regions || [{ code: region, label: region }]).map(r => <option key={r.code} value={r.code}>{r.label}</option>)}
        </select>
        <select value={year ?? ''} onChange={e => setYear(Number(e.target.value))} style={{ ...S.select, width: 'auto' }} aria-label="Year">
          {(data?.years || [2026, 2027, 2028, 2029]).map(y => <option key={y} value={y}>{y}</option>)}
        </select>
      </div>
      {error && <div style={S.error}>{error}</div>}
      {data && (
        <table style={S.table}>
          <thead><tr><th style={S.th}>Date</th><th style={S.th}>Holiday</th><th style={S.th}>Source</th><th style={S.th} /></tr></thead>
          <tbody>
            {data.holidays.length === 0 && <tr><td style={S.td} colSpan={4}>{(data.dataYears || data.years).includes(year)
              ? 'No weekday holidays for this region and year.'
              : 'The bundled holiday data doesn\'t cover this year yet. Add the holidays your region observes below.'}</td></tr>}
            {data.holidays.map(h => {
              const hidden = h.source === 'hidden';
              return (
                <tr key={h.date + h.source}>
                  <td style={{ ...S.td, whiteSpace: 'nowrap', textDecoration: hidden ? 'line-through' : 'none' }}>{dayName(h.date)} {fmtDay(h.date)}</td>
                  <td style={{ ...S.td, textDecoration: hidden ? 'line-through' : 'none' }}>
                    {h.name}
                    {h.substitute && <span style={{ ...S.chip, marginLeft: 6, background: 'var(--surface-hover)', color: 'var(--text-subtle)' }}>Observed</span>}
                    {h.estimated && <span style={{ ...S.chip, marginLeft: 6, background: 'var(--filling-bg)', color: 'var(--filling-text)' }} title="Date set by annual proclamation — confirm and correct if needed">Estimated</span>}
                  </td>
                  <td style={S.td}>
                    <span style={{ ...S.chip, background: h.source === 'admin' ? 'var(--ok-bg)' : hidden ? 'var(--surface-hover)' : 'var(--info-bg)', color: h.source === 'admin' ? 'var(--ok-text)' : hidden ? 'var(--text-subtle)' : 'var(--info-text)' }}>
                      {h.source === 'admin' ? 'Added by admin' : hidden ? 'Hidden' : 'Bundled'}
                    </span>
                  </td>
                  <td style={{ ...S.td, textAlign: 'right' }}>
                    {data.canEdit && (h.source === 'bundled'
                      ? <button style={S.smallBtn} disabled={busy} title="Not observed: treat this date as a normal working day" onClick={() => act({ action: 'hide', date: h.date })}>Hide</button>
                      : <button style={S.smallBtn} disabled={busy} onClick={() => act({ action: 'reset', date: h.date })}>{hidden ? 'Restore' : 'Remove'}</button>)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {data?.canEdit && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="date" value={draft.date} onChange={e => setDraft(d => ({ ...d, date: e.target.value }))} style={S.textInput} aria-label="Holiday date" />
          <input value={draft.name} maxLength={100} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} placeholder="Holiday name" style={{ ...S.textInput, minWidth: 200 }} aria-label="Holiday name" />
          <button style={S.smallBtn} disabled={busy || !draft.date || !draft.name.trim()} onClick={async () => { await act({ action: 'add', date: draft.date, name: draft.name }); setDraft({ date: '', name: '' }); }}>Add holiday</button>
        </div>
      )}
      <div style={S.hint}>
        {data ? `Data version ${data.version}, covering ${(data.dataYears || data.years)[0]}–${(data.dataYears || data.years).slice(-1)[0]}. Source: ${data.source}. ` : ''}
        Weekend dates aren't listed because they never change availability. {data?.canEdit
          ? 'Use Hide for a holiday your organisation doesn\'t observe, and Add holiday for one that is missing. Changes apply site-wide to everyone with this home region and are kept when the bundled data is updated.'
          : 'Only Jira admins can add or hide holidays. Team-only days (shutdowns, offsites) are set per space on the Capacity page, under Team & availability → People.'}
      </div>
    </div>
  );
}
