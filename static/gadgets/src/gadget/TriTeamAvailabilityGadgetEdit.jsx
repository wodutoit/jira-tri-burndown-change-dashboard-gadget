import React, { useState, useEffect } from 'react';
import { invoke, view } from '@forge/bridge';
import { editStyles as S, Section } from './sprintConfigShared';
import { localTodayISO } from './gadgetUtils';
import { utcOffsetMinutes } from './availabilityUi';
import VelocitySpaceRow from './VelocitySpaceRow';

// TRI Team Availability — configuration: spaces (Kanban spaces, or spaces with
// Release Mapping enabled), default release (matched by name across spaces),
// and whether to follow a TRI Release Filter gadget on the same dashboard.
export default function TriTeamAvailabilityGadgetEdit() {
  const [projects, setProjects] = useState([]);
  const [spaces, setSpaces] = useState([{ projectKey: '' }]);
  const [releaseName, setReleaseName] = useState('');
  const [releaseNames, setReleaseNames] = useState([]);
  const [useDashboardFilter, setUseDashboardFilter] = useState(false);
  const [showNames, setShowNames] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    view.theme.enable().catch(() => {});
    Promise.all([
      invoke('getCapacityEnabledProjects', { teamAvailabilityFilter: true }),
      view.getContext().catch(() => ({})),
    ]).then(([proj, ctx]) => {
      if (proj.error) setError(proj.error);
      setProjects(proj.projects ?? []);
      const cfg = ctx?.extension?.gadgetConfiguration ?? {};
      setReleaseName(cfg.releaseName ?? '');
      setUseDashboardFilter(!!cfg.useDashboardFilter);
      setShowNames(cfg.showNames !== false);
      const saved = Array.isArray(cfg.spaces) && cfg.spaces.length ? cfg.spaces : [{ projectKey: '' }];
      setSpaces(saved.map(s => ({ projectKey: s.projectKey ?? '' })));
    }).catch(e => setError(String(e))).finally(() => setLoading(false));
  }, []);

  const keys = spaces.map(s => s.projectKey).filter(Boolean);
  useEffect(() => {
    if (!keys.length) { setReleaseNames([]); return; }
    invoke('getTeamAvailabilityRollup', { spaces: keys.map(projectKey => ({ projectKey })), releaseName: null, todayISO: localTodayISO(), utcOffsetMinutes: utcOffsetMinutes() })
      .then(res => setReleaseNames(res.releaseNames ?? []))
      .catch(() => setReleaseNames([]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys.join(',')]);

  const takenKeys = new Set(keys);
  const canSave = spaces.length > 0 && spaces.every(s => s.projectKey);
  const save = async () => {
    setSaving(true);
    try {
      await view.submit({ spaces: spaces.map(({ projectKey }) => ({ projectKey })), releaseName: releaseName || null, useDashboardFilter, showNames });
    } finally { setSaving(false); }
  };

  if (loading) return <div style={{ padding: 20, fontSize: 13 }}>Loading…</div>;

  return (
    <div style={S.wrap}>
      {error && <div style={S.error}>{error}</div>}
      <Section title="Spaces">
        {projects.length === 0 && (
          <div style={S.hint}>No spaces are available yet. Kanban spaces with Capacity Planning on can be added straight away; Scrum spaces need Release Mapping turned on in Settings → Capacity Planning.</div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {spaces.map((space, i) => (
            <VelocitySpaceRow key={i} index={i} space={space} projects={projects} takenKeys={takenKeys}
              onProjectChange={key => setSpaces(cur => cur.map((s, j) => (j === i ? { projectKey: key } : s)))}
              onRemove={() => setSpaces(cur => cur.filter((_, j) => j !== i))} canRemove={spaces.length > 1} />
          ))}
        </div>
        <button onClick={() => setSpaces(cur => [...cur, { projectKey: '' }])} disabled={projects.length === 0}
          style={{ alignSelf: 'flex-start', marginTop: 4, background: 'none', border: '1px dashed var(--border)', borderRadius: 4, padding: '6px 12px', fontSize: 12, color: 'var(--text-subtle)', cursor: 'pointer', fontFamily: 'inherit' }}>
          + Add another space
        </button>
      </Section>
      <div style={S.divider} />
      <Section title="Default release">
        <select value={releaseName} onChange={e => setReleaseName(e.target.value)} style={S.select}>
          <option value="">Auto — next release per space</option>
          {releaseNames.map(n => <option key={n} value={n}>{n}</option>)}
        </select>
        <div style={S.hint}>Viewers can change this on the gadget. A release name is matched against each space's own releases, the same way TRI Release Capacity does it. Kanban spaces show every iteration that overlaps the Scrum spaces' sprints for that release; with only Kanban spaces, the gadget shows their active and future iterations unless you pick a release they map to.</div>
      </Section>
      <div style={S.divider} />
      <Section title="Dashboard filter">
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
          <input type="checkbox" checked={useDashboardFilter} onChange={e => setUseDashboardFilter(e.target.checked)} />
          Use dashboard release filter
        </label>
        <div style={S.hint}>Follow the release chosen in a TRI Release Filter gadget on this dashboard.</div>
      </Section>
      <div style={S.divider} />
      <Section title="People">
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
          <input type="checkbox" checked={showNames} onChange={e => setShowNames(e.target.checked)} />
          Let viewers expand a space to see who is away
        </label>
        <div style={S.hint}>Names are only ever shown for spaces the viewer can browse in Jira. Turn this off to show totals only, for everyone.</div>
      </Section>
      <button onClick={save} disabled={saving || !canSave} style={{ ...S.btn, opacity: saving || !canSave ? 0.5 : 1 }}>{saving ? 'Saving…' : 'Save'}</button>
    </div>
  );
}
