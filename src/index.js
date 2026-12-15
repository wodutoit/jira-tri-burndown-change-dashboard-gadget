const Resolver = require('@forge/resolver').default;
const { route, asUser } = require('@forge/api');
const { kvs } = require('@forge/kvs');
const crypto = require('crypto');
const { validateSnapshot, parseParentRef, baseTitle, timestampedTitle, isLogTitle, renderStorage } = require('./confluenceExport');
const { computeReturnsData, isReturnIssue } = require('./returns');
const availability = require('./availabilityResolvers');
const { rollupForVersion, validateAllocation, aggregateActuals, buildCommittedSplit, aggregateCommittedSplits, summarizeNoEstimate, countNoEstimate, mergeSpaceDistributions, resolveEffectiveAllocation } = require('./portfolio');

const resolver = new Resolver();

// Cache TTL for active sprints (ms). Closed sprints are cached forever.
const ACTIVE_CACHE_TTL_MS = 5 * 60 * 1000;

// Board-search's own `type` field ("scrum"/"kanban") is only meaningful for
// classic (company-managed) boards. Team-managed ("next-gen") project boards
// always report `type: "simple"` regardless of whether the project actually
// uses sprints — confirmed against a real team-managed Kanban board that
// Capacity was misreading as Scrum because of this. Probing sprint support
// directly disambiguates it: Jira returns 400 ("The board does not support
// sprints") for a board where sprints are switched off, and 200 otherwise —
// this works for classic boards too, so it's a safe universal fallback, only
// actually hit (one extra request) when `type` itself is inconclusive.
async function resolveBoardType(board) {
  if (board.type === 'scrum' || board.type === 'kanban') return board.type;
  const res = await asUser().requestJira(
    route`/rest/agile/1.0/board/${board.id}/sprint?maxResults=1`,
    { headers: { Accept: 'application/json' } }
  );
  return res.ok ? 'scrum' : 'kanban';
}

// ── Shared: board lookup (first board for a project, same convention used
// everywhere in this file) — also the only place that reads `board.type`
// ("scrum"/"kanban"), needed by TRI-Space-Capacity to pick which UI a project gets.
async function getBoardForProject(projectKey) {
  const res = await asUser().requestJira(
    route`/rest/agile/1.0/board?projectKeyOrId=${projectKey}&maxResults=1`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) return { error: `Board search failed: ${res.status}` };
  const body = await res.json();
  const board = body.values?.[0];
  if (!board) return { error: 'No board found for this project.' };
  return { board: { id: board.id, type: await resolveBoardType(board) } };
}

// ── Shared: Epic story-point rollup ──────────────────────────────────────────
// Teams usually point child stories/tasks, not the Epic itself, so an Epic's own
// SP field is often blank or stale. Wherever this app reads an issue's SP value,
// an Epic with children uses the sum of its children's SP instead of its own
// field value; an Epic with no children (or whose children query comes back
// empty) falls back to its own value, unchanged from today's behavior.
// `parent = <epicKey>` is Jira Cloud's current unified hierarchy field for
// finding an Epic's children, working the same way in both team-managed and
// company-managed projects since Atlassian's hierarchy migration — if a site
// somehow doesn't support it, the query just comes back empty and the fallback
// (the Epic's own value) applies, so this never throws or breaks the pipeline.
//
// Known simplification: if a child issue is ALSO independently present in the
// same fetched issue batch as its Epic (e.g. both happen to land in the same
// sprint, or both match a Kanban status/date scan), that child's SP is counted
// once via its own row AND once via the Epic's rollup — the same class of
// documented tradeoff as the Kanban committed/velocity JQL split above, not
// silently ignored, but not solved with cross-issue dedup either, since Epics
// are not normally sprint/board items in the first place.
async function fetchEpicChildrenSp(epicKey, spFieldId) {
  let total = 0;
  let found = false;
  let nextPageToken;
  while (true) {
    const reqBody = { jql: `parent = ${epicKey}`, fields: [spFieldId], maxResults: 100 };
    if (nextPageToken) reqBody.nextPageToken = nextPageToken;
    const res = await asUser().requestJira(
      route`/rest/api/3/search/jql`,
      { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(reqBody) }
    );
    if (!res.ok) break;
    const body = await res.json();
    const children = body.issues || [];
    for (const c of children) {
      found = true;
      const sp = c.fields?.[spFieldId];
      total += typeof sp === 'number' ? sp : 0;
    }
    nextPageToken = body.nextPageToken;
    if (!children.length || !nextPageToken) break;
  }
  return found ? total : null;
}

function isEpicIssue(issue) {
  return issue.fields?.issuetype?.name === 'Epic';
}

// Resolves the SP value to use for each issue in one batch — Epics get their
// children queried in parallel, everything else passes through untouched.
async function resolveIssueSpValues(issues, spFieldId) {
  const epics = issues.filter(isEpicIssue);
  const rollups = await Promise.all(epics.map(async e => [e.key, await fetchEpicChildrenSp(e.key, spFieldId)]));
  const rollupByKey = new Map(rollups);
  return new Map(issues.map(issue => {
    const rollup = isEpicIssue(issue) ? rollupByKey.get(issue.key) : null;
    const own = issue.fields?.[spFieldId];
    const sp = rollup != null ? rollup : (typeof own === 'number' ? own : 0);
    return [issue.key, sp];
  }));
}

// ── Edit-mode: projects list ──────────────────────────────────────────────────

resolver.define('getGadgetProjects', async () => {
  try {
    const res = await asUser().requestJira(
      route`/rest/api/3/project/search?maxResults=100&orderBy=name`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return { projects: [], error: `Jira ${res.status}` };
    const body = await res.json();
    const projects = (body.values || []).map(p => ({ id: p.id, key: p.key, name: p.name }));
    return { projects };
  } catch (e) {
    return { projects: [], error: e.message };
  }
});

// ── Edit-mode: numeric custom fields (story points candidates) ────────────────

resolver.define('getNumericFields', async () => {
  try {
    const res = await asUser().requestJira(
      route`/rest/api/3/field`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return { fields: [], error: `Jira ${res.status}` };
    const fields = await res.json();
    const numeric = fields
      .filter(f => f.schema && (f.schema.type === 'number' || f.schema.system === 'story_points'))
      .map(f => ({ id: f.id, name: f.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { fields: numeric };
  } catch (e) {
    return { fields: [], error: e.message };
  }
});

// ── Portfolio Planning: category field + its options ─────────────────────────

// Single-select style custom fields only (select list, radio buttons) — a
// multi-select/cascading/label field can't be a one-category-per-ticket bucket.
resolver.define('getPortfolioFieldCandidates', async () => {
  try {
    const res = await asUser().requestJira(
      route`/rest/api/3/field`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return { fields: [], error: `Jira ${res.status}` };
    const all = await res.json();
    const fields = all
      .filter(f => f.custom && f.schema?.type === 'option'
        && /:(select|radiobuttons)$/.test(f.schema.custom || ''))
      .map(f => ({ id: f.id, name: f.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { fields };
  } catch (e) {
    return { fields: [], error: e.message };
  }
});

// Options of the chosen field as this space sees them, read from the issue
// create-metadata (allowedValues) rather than the field-context options API,
// which needs Jira admin. That means the viewer needs Create Issue permission
// in the space; without it we say so instead of guessing. Options are unioned
// across the space's issue types (a field can have different contexts per type)
// and keyed by option id, which is what stays stable across renames.
resolver.define('getPortfolioFieldOptions', async ({ payload }) => {
  const { projectKey, fieldId } = payload ?? {};
  if (!projectKey || !fieldId) return { options: [], error: 'Missing project key or field.' };
  try {
    const typesRes = await asUser().requestJira(
      route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=100`,
      { headers: { Accept: 'application/json' } }
    );
    if (!typesRes.ok) {
      return { options: [], error: `Couldn't read issue types (Jira ${typesRes.status}). Listing options needs Create Issue permission in this space.` };
    }
    const typesBody = await typesRes.json();
    const issueTypes = typesBody.issueTypes || typesBody.values || [];

    const byId = new Map();
    let fieldSeen = false;
    for (const t of issueTypes) {
      const metaRes = await asUser().requestJira(
        route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes/${t.id}?maxResults=200`,
        { headers: { Accept: 'application/json' } }
      );
      if (!metaRes.ok) continue;
      const metaBody = await metaRes.json();
      const field = (metaBody.fields || metaBody.values || []).find(f => f.fieldId === fieldId || f.key === fieldId);
      if (!field) continue;
      fieldSeen = true;
      for (const o of (field.allowedValues || [])) {
        if (o.id == null || byId.has(String(o.id))) continue;
        byId.set(String(o.id), { id: String(o.id), name: o.value ?? o.name ?? String(o.id), disabled: !!o.disabled });
      }
    }
    if (!fieldSeen) {
      return { options: [], error: 'This field isn\'t on any of this space\'s create screens, so its options can\'t be listed.' };
    }
    return { options: [...byId.values()] };
  } catch (e) {
    return { options: [], error: e.message };
  }
});

// ── Edit-mode: statuses for a project ────────────────────────────────────────

async function fetchProjectStatuses(projectKey) {
  const res = await asUser().requestJira(
    route`/rest/api/3/project/${projectKey}/statuses`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) return { statuses: [], error: `Jira ${res.status}` };
  const data = await res.json();
  const seen = new Set();
  const statuses = [];
  for (const issueType of data) {
    for (const s of issueType.statuses || []) {
      if (!seen.has(s.name)) {
        seen.add(s.name);
        statuses.push({ id: s.id, name: s.name, categoryKey: s.statusCategory?.key });
      }
    }
  }
  statuses.sort((a, b) => a.name.localeCompare(b.name));
  return { statuses };
}

// Jira's own status category (new/indeterminate/done) — used by
// TRI-Space-Capacity instead of the custom 7-value status→phase mapping the
// other gadgets use, since Capacity only needs "not started / in progress /
// done", not Review/Test/Blocked distinctions.
function toCategoryMap(statuses) {
  return Object.fromEntries(statuses.map(s => [s.name, s.categoryKey]));
}

resolver.define('getProjectStatuses', async ({ payload }) => {
  const { projectKey } = payload ?? {};
  if (!projectKey) return { statuses: [], error: 'No project key.' };
  try {
    const { statuses, error } = await fetchProjectStatuses(projectKey);
    if (error) return { statuses: [], error };
    return { statuses };
  } catch (e) {
    return { statuses: [], error: e.message };
  }
});

// ── Edit-mode: subtask issue types for a project ─────────────────────────────
// Feeds the optional "Return issue type" picker on TRI Rework / TRI Kanban
// Rework. Returns only subtask types (a Return is a subtask) as plain names —
// the compute side matches on name, same as it does for 'Epic'.

resolver.define('getProjectSubtaskTypes', async ({ payload }) => {
  const { projectKey } = payload ?? {};
  if (!projectKey) return { types: [], error: 'No project key.' };
  try {
    const res = await asUser().requestJira(
      route`/rest/api/3/project/${projectKey}?expand=issueTypes`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return { types: [], error: `Jira ${res.status}` };
    const body = await res.json();
    const types = (body.issueTypes || [])
      .filter(t => t.subtask)
      .map(t => ({ id: t.id, name: t.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { types };
  } catch (e) {
    return { types: [], error: e.message };
  }
});

// ── Edit-mode: sprints for a project ─────────────────────────────────────────

resolver.define('getSprintsForProject', async ({ payload }) => {
  const { projectKey } = payload ?? {};
  if (!projectKey) return { sprints: [], error: 'No project key.' };
  try {
    const { board, error: boardError } = await getBoardForProject(projectKey);
    if (boardError) return { sprints: [], error: boardError };
    const boardId = board.id;

    // The Agile API always returns sprints oldest-first with no server-side
    // sort option. To get the 10 MOST RECENTLY closed sprints (not the 10
    // oldest), first ask for the total closed count, then fetch just the
    // final page.
    const closedCountRes = await asUser().requestJira(
      route`/rest/agile/1.0/board/${boardId}/sprint?state=closed&maxResults=1`,
      { headers: { Accept: 'application/json' } }
    );
    const closedTotal = closedCountRes.ok ? (await closedCountRes.json()).total ?? 0 : 0;
    const closedStartAt = Math.max(0, closedTotal - 10);

    const [activeRes, closedRes] = await Promise.all([
      asUser().requestJira(
        route`/rest/agile/1.0/board/${boardId}/sprint?state=active&maxResults=10`,
        { headers: { Accept: 'application/json' } }
      ),
      asUser().requestJira(
        route`/rest/agile/1.0/board/${boardId}/sprint?state=closed&startAt=${closedStartAt}&maxResults=10`,
        { headers: { Accept: 'application/json' } }
      ),
    ]);

    const activeBody = activeRes.ok ? await activeRes.json() : { values: [] };
    const closedBody = closedRes.ok ? await closedRes.json() : { values: [] };

    const closedSprints = (closedBody.values || [])
      .map(s => ({ id: s.id, name: s.name, state: 'closed', startDate: s.startDate, endDate: s.endDate }))
      // Most recently closed first, by end date (not API/creation order — a
      // sprint's dates can be edited independently of when it was created).
      .sort((a, b) => Date.parse(b.endDate || b.startDate || 0) - Date.parse(a.endDate || a.startDate || 0));

    const sprints = [
      ...(activeBody.values || []).map(s => ({ id: s.id, name: s.name, state: 'active', startDate: s.startDate, endDate: s.endDate })),
      ...closedSprints,
    ];

    return { sprints, boardId };
  } catch (e) {
    return { sprints: [], error: e.message };
  }
});

// ── TRI-Sprint-Filter: shared dashboard-level Space+Sprint selection ─────────
// Lets one "TRI Sprint Filter" gadget drive the Space/Sprint used by every
// other TRI-* gadget on the same dashboard that opts in via its
// "Use dashboard sprint filter" edit-mode toggle. Scoped per dashboard
// (context.extension.dashboard.id) so separate dashboards never share a
// selection. Live updates while the dashboard stays open are pushed via the
// Custom UI events bridge (see useDashboardFilter.js) — this storage value is
// only the durable fallback so gadgets that mount before/after the filter
// gadget, or after a page refresh, still pick up the current selection.

resolver.define('getDashboardSprintFilter', async ({ context }) => {
  const dashboardId = context?.extension?.dashboard?.id;
  if (!dashboardId) return { filter: null };
  try {
    const filter = await kvs.get(`dashboard-filter:${dashboardId}`);
    return { filter: filter ?? null };
  } catch (e) {
    return { filter: null, error: e.message };
  }
});

resolver.define('setDashboardSprintFilter', async ({ payload, context }) => {
  const dashboardId = context?.extension?.dashboard?.id;
  if (!dashboardId) return { error: 'No dashboard context.' };
  const { projectKey, sprintMode, sprintId, sprintName } = payload ?? {};
  if (!projectKey || !sprintMode) return { error: 'Missing projectKey/sprintMode.' };
  const filter = {
    projectKey,
    sprintMode,
    sprintId: sprintId ?? null,
    sprintName: sprintName ?? '',
    updatedAt: Date.now(),
  };
  try {
    await kvs.set(`dashboard-filter:${dashboardId}`, filter);
    return { ok: true, filter };
  } catch (e) {
    return { error: e.message };
  }
});

// ── TRI-Release-Filter: shared dashboard-level Release selection ─────────────
// Same pattern as the sprint filter above, kept under its own storage key so
// the two filters are independent. Releases are matched by name against each
// space's own versions, so the filter only carries a name (null = "Auto —
// next release per space").

const MAX_RELEASE_NAME_LENGTH = 255;

resolver.define('getDashboardReleaseFilter', async ({ context }) => {
  const dashboardId = context?.extension?.dashboard?.id;
  if (!dashboardId) return { filter: null };
  try {
    const filter = await kvs.get(`dashboard-release-filter:${dashboardId}`);
    return { filter: filter ?? null };
  } catch (e) {
    return { filter: null, error: e.message };
  }
});

resolver.define('setDashboardReleaseFilter', async ({ payload, context }) => {
  const dashboardId = context?.extension?.dashboard?.id;
  if (!dashboardId) return { error: 'No dashboard context.' };
  const releaseName = payload?.releaseName ?? null;
  if (releaseName !== null && (typeof releaseName !== 'string' || releaseName.length > MAX_RELEASE_NAME_LENGTH)) {
    return { error: 'Invalid releaseName.' };
  }
  const filter = { releaseName: releaseName || null, updatedAt: Date.now() };
  try {
    await kvs.set(`dashboard-release-filter:${dashboardId}`, filter);
    return { ok: true, filter };
  } catch (e) {
    return { error: e.message };
  }
});

// ── Shared: resolve which sprint a widget instance is rendering ───────────────
// 'active' mode does a fresh lookup every call so widgets never go stale when a
// sprint closes; 'fixed' mode pins to a specific (often closed) sprint id.

async function resolveActiveSprint(projectKey) {
  const { board, error } = await getBoardForProject(projectKey);
  if (error) return { error };

  const sprintRes = await asUser().requestJira(
    route`/rest/agile/1.0/board/${board.id}/sprint?state=active&maxResults=1`,
    { headers: { Accept: 'application/json' } }
  );
  if (!sprintRes.ok) return { error: `Sprint search failed: ${sprintRes.status}` };
  const sprintBody = await sprintRes.json();
  const sprint = sprintBody.values?.[0];
  if (!sprint) return { error: 'No active sprint currently running for this space.' };
  return { sprint };
}

async function resolveSprint({ projectKey, sprintMode, sprintId }) {
  if (sprintMode === 'active') return resolveActiveSprint(projectKey);
  const sprintRes = await asUser().requestJira(
    route`/rest/agile/1.0/sprint/${sprintId}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!sprintRes.ok) return { error: `Failed to fetch sprint: ${sprintRes.status}` };
  return { sprint: await sprintRes.json() };
}

// Space (project) display name never appears in the sprint payload, so fetch
// it separately for the widget header. Cached indefinitely — project names
// rarely change and this is a single cheap GET.
async function getSpaceName(projectKey) {
  const cacheKey = `space-name:${projectKey}`;
  try {
    const cached = await kvs.get(cacheKey);
    if (cached) return cached;
  } catch (_) {}

  const res = await asUser().requestJira(
    route`/rest/api/3/project/${projectKey}`,
    { headers: { Accept: 'application/json' } }
  );
  const name = res.ok ? (await res.json()).name : projectKey;

  try { await kvs.set(cacheKey, name); } catch (_) {}
  return name;
}

resolver.define('getSpaceName', async ({ payload }) => {
  const { projectKey } = payload ?? {};
  if (!projectKey) return { spaceName: '' };
  return { spaceName: await getSpaceName(projectKey) };
});

// ── Shared: fetch + cache raw per-sprint issue/changelog data ─────────────────
// This is the expensive part (pagination + full changelog per issue) and is
// identical for every widget looking at the same sprint + SP field, regardless
// of how each widget classifies statuses — so it's cached independently of any
// widget's status mapping and can be reused across TRI-Burndown, TRI-Scope-Change,
// and future widgets on the same dashboard.

async function fetchSprintIssues(projectKey, sprintId, spFieldId) {
  const fields = ['summary', 'status', 'issuetype', 'parent', 'created', spFieldId];
  const allIssues = [];
  let nextPageToken;

  while (true) {
    const reqBody = {
      jql: `project = "${projectKey}" AND sprint = ${sprintId} AND issuetype != Epic`,
      fields,
      expand: 'changelog',
      maxResults: 50,
    };
    if (nextPageToken) reqBody.nextPageToken = nextPageToken;

    const searchRes = await asUser().requestJira(
      route`/rest/api/3/search/jql`,
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
      }
    );
    if (!searchRes.ok) {
      const txt = await searchRes.text();
      throw new Error(`Issue search failed (${searchRes.status}): ${txt}`);
    }
    const body = await searchRes.json();
    const issues = body.issues || [];
    allIssues.push(...issues);
    nextPageToken = body.nextPageToken;
    if (!issues.length || !nextPageToken) break;
  }
  return allIssues;
}

// Issue-type name plus the parent's key/summary, shared by the Scrum and Kanban
// extractors. Needed to group "Return" subtasks under the ticket they were
// raised against (TRI Rework / TRI Kanban Rework). `parent` is null for
// top-level issues. Which type counts as a Return is NOT decided here — that's
// a per-gadget setting applied at compute time, so the cached raw data stays
// independent of any one gadget's config.
function issueTypeAndParent(issue) {
  const parent = issue.fields?.parent;
  return {
    issueType: issue.fields?.issuetype?.name ?? null,
    parentKey: parent?.key ?? null,
    parentSummary: parent?.fields?.summary ?? '',
  };
}

// Trim raw Jira issues+changelog down to just what every widget's math needs:
// SP value, creation date, status transitions, and ALL sprint add/remove events
// (not just the first — a ticket can be added/removed multiple times).
async function extractRawSprintData(sprintId, issues, spFieldId) {
  const sprintIdStr = String(sprintId);
  const issueData = {};

  for (const issue of issues) {
    // Own SP only — no Epic child rollup here. Jira's backlog/sprint totals use
    // each issue's own estimate, and an Epic that sits in the sprint would
    // otherwise be replaced by the sum of ALL its children (any sprint), while
    // those children in this sprint are also counted on their own rows —
    // inflating commitment (ZEN Sprint 13: 135 SP vs Jira's 84).
    const own = issue.fields?.[spFieldId];
    const sp = typeof own === 'number' ? own : 0;
    const hasEstimate = typeof own === 'number';
    // Sub-tasks rarely carry their own estimate (the parent does), so "no
    // estimate" is not meaningful for them and they're left out of that count.
    const isSubtask = !!issue.fields?.issuetype?.subtask;
    const transitions = [];
    const sprintEvents = [];

    for (const h of (issue.changelog?.histories || [])) {
      for (const item of (h.items || [])) {
        if (item.field === 'status') {
          transitions.push({ ts: h.created, from: item.fromString, to: item.toString });
        } else if (item.field === 'Sprint') {
          const toIds   = (item.to   || '').split(',').map(s => s.trim());
          const fromIds = (item.from || '').split(',').map(s => s.trim());
          if (toIds.includes(sprintIdStr) && !fromIds.includes(sprintIdStr)) {
            sprintEvents.push({ ts: h.created, type: 'added' });
          }
          if (fromIds.includes(sprintIdStr) && !toIds.includes(sprintIdStr)) {
            sprintEvents.push({ ts: h.created, type: 'removed' });
          }
        }
      }
    }
    transitions.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
    sprintEvents.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));

    issueData[issue.key] = {
      sp,
      hasEstimate,
      isSubtask,
      ...issueTypeAndParent(issue),
      summary: issue.fields?.summary ?? '',
      created: issue.fields?.created ?? null,
      currentStatus: issue.fields?.status?.name ?? null,
      transitions,
      sprintEvents,
    };
  }
  return issueData;
}

async function getSprintRawData({ projectKey, sprint, spFieldId, forceRefresh }) {
  const cacheKey = `raw-v5:${sprint.id}:${spFieldId}`; // v5: + issueType/parentKey/parentSummary (Return subtasks). v4: Epics excluded + per-issue hasEstimate/isSubtask

  if (!forceRefresh) {
    try {
      const cached = await kvs.get(cacheKey);
      if (cached) {
        const stale = sprint.state === 'active' && (Date.now() - cached.cachedAt) > ACTIVE_CACHE_TTL_MS;
        if (!stale) return { issueData: cached.issueData, fromCache: true };
      }
    } catch (_) {}
  }

  const issues = await fetchSprintIssues(projectKey, sprint.id, spFieldId);
  const issueData = await extractRawSprintData(sprint.id, issues, spFieldId);

  try {
    await kvs.set(cacheKey, { issueData, cachedAt: Date.now() });
  } catch (_) {}

  return { issueData, fromCache: false };
}

// ── Shared: business days + committed scope + daily scope-delta bucketing ────
// Both the burndown lines and the scope-change chart/table need the same
// "committed scope" and "per-day net scope delta" numbers, so they're computed
// once here and consumed by both.

function getBusinessDays(startDateStr, endDateStr) {
  const days = [];
  const end = new Date(endDateStr + 'T00:00:00Z');
  const cur = new Date(startDateStr + 'T00:00:00Z');
  while (cur <= end) {
    const dow = cur.getUTCDay();
    if (dow !== 0 && dow !== 6) days.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return days;
}

// A closed sprint's `endDate` is the originally *scheduled* end date — Jira
// never updates it if the sprint actually runs past that date. The real
// close time lives in `completeDate`, only present once a sprint is closed,
// recording the actual moment "Complete Sprint" was clicked. If a sprint ran
// late, using `endDate` alone truncates every chart/table's date range
// before the sprint's real last day of activity. Mirrors the existing
// Commitment Grace Window escape hatch for backdated start dates, but for
// the end of the sprint instead.
function actualSprintEnd(sprint) {
  if (sprint.completeDate && (!sprint.endDate || Date.parse(sprint.completeDate) > Date.parse(sprint.endDate))) {
    return sprint.completeDate;
  }
  return sprint.endDate;
}

// Match the reference script's snap_to_biz_day: only roll Saturday/Sunday
// forward to Monday. Weekday dates that fall BEFORE the sprint start are
// returned as-is (outside bizDays), so they're never applied to running scope.
// This prevents pre-sprint "added" events from being mapped to day 1 and
// double-counting SP that's already in initialScope.
function snapToBizDay(isoStr) {
  const d = new Date(isoStr.slice(0, 10) + 'T12:00:00Z');
  const dow = d.getUTCDay();
  if (dow === 6) d.setUTCDate(d.getUTCDate() + 2); // Saturday → Monday
  if (dow === 0) d.setUTCDate(d.getUTCDate() + 1); // Sunday   → Monday
  return d.toISOString().slice(0, 10);
}

function dayLabel(dayStr) {
  return new Date(dayStr + 'T12:00:00Z').toLocaleDateString('en-AU', { day: '2-digit', month: 'short' });
}

// Reconstructs an issue's status as of a given instant from its transition
// history. Shared by TRI-Burndown (statusMapping-based phase lookup) and
// TRI-Space-Capacity's Kanban committed calc (status whitelist lookup).
// `currentStatus` is the fallback for an issue with ZERO recorded status
// transitions — Jira's changelog only records CHANGES, so a ticket created
// directly into a status and never moved has no transition to infer its
// original status from. Since it's never changed, its current status IS what
// it was at any point in its history, including `atMs`. Without this
// fallback, such a ticket resolved to the literal string 'unknown', which
// can't match any real status name or category — a real bug found 2026-07-29
// where Kanban tickets created straight into a custom "committed" status
// (never transitioned since) were silently never counted as committed.
function statusAt(transitions, atMs, currentStatus) {
  if (!transitions.length) return currentStatus ?? 'unknown';
  let st = transitions[0].from || 'unknown';
  for (const t of transitions) {
    if (Date.parse(t.ts) <= atMs) st = t.to;
    else break;
  }
  return st;
}

// Computes: committed (grace-window) scope, per-day net delta, and the first
// "excluded"/removed timestamp per issue (used to gate later calcs).
//
// graceWindowHours defines "committed": anything added to the sprint within
// that many hours of sprint.startDate counts as committed scope rather than
// mid-sprint scope creep. Default 12h matches the reference tool, but this
// only works if startDate reflects when the sprint was actually started. If
// a sprint's start date was backdated (started late, with an earlier date
// entered in the Start Sprint dialog), widen this to cover the gap between
// the entered start date and the real planning/activation date.
function graceCutoffMs(startDateISO, graceWindowHours) {
  return new Date(startDateISO).getTime() + graceWindowHours * 3600 * 1000;
}

// Board-state scope model, shared by TRI Burndown, TRI Scope Change and
// Capacity's Scrum "Get SP Count" so they can never disagree. An issue is in
// scope at instant `ms` iff it was in the sprint then (Sprint-field add/remove
// events replayed in order, so remove + re-add is handled) AND its status then
// doesn't map to 'excluded' (e.g. Not Required). This mirrors what Jira's board
// shows at that moment, rather than accumulating add/remove/excluded deltas.
function inSprintAt(issue, ms) {
  const evs = issue.sprintEvents;
  if (!evs.length) return !issue.created || Date.parse(issue.created) <= ms;
  let inSprint = evs[0].type === 'removed'; // first event is a removal => in from the start
  for (const ev of evs) {
    if (Date.parse(ev.ts) <= ms) inSprint = ev.type === 'added';
    else break;
  }
  return inSprint;
}

function inScopeAt(issue, statusMapping, ms) {
  if (!inSprintAt(issue, ms)) return false;
  return statusMapping[statusAt(issue.transitions, ms, issue.currentStatus)] !== 'excluded';
}

function computeScopeFoundation(sprint, issueData, statusMapping, bizDays, graceWindowHours = 12) {
  const cutoffMs = graceCutoffMs(sprint.startDate, graceWindowHours);

  // Committed scope = board state at the end of the grace window (anything
  // added within it is commitment, not creep — including carry-overs logged
  // at the instant the sprint starts, and tickets already Not Required then).
  const initialCommitted = {};
  for (const [key, issue] of Object.entries(issueData)) {
    if (inScopeAt(issue, statusMapping, cutoffMs)) initialCommitted[key] = issue.sp || 0;
  }
  const initialScope = Object.values(initialCommitted).reduce((s, v) => s + v, 0);

  // Per-day net delta = change in board-state scope across each business day,
  // so initialScope + running sum of deltas always equals the burndown's scope.
  // Scope is never measured before the cutoff (a grace window longer than a day
  // must not turn into a spurious negative delta on day 1).
  const scopeDeltaByDay = {};
  let prev = initialScope;
  for (const day of bizDays) {
    const scopeMs = Math.max(Date.parse(day + 'T23:59:59.999Z'), cutoffMs);
    let scope = 0;
    for (const issue of Object.values(issueData)) {
      if (inScopeAt(issue, statusMapping, scopeMs)) scope += issue.sp || 0;
    }
    if (scope !== prev) scopeDeltaByDay[day] = scope - prev;
    prev = scope;
  }

  return { initialScope, initialCommitted, scopeDeltaByDay, graceCutoffMs: cutoffMs };
}

// The commitment grace window comes from the space's Capacity settings, not
// from each gadget's own config, so TRI Burndown / Scope Change and Capacity's
// "Get SP Count" always define "committed" identically. Falls back to the
// gadget's own value only if the settings can't be read.
async function resolveGraceWindowHours(projectKey, fallback) {
  try {
    const settings = await getCapacitySettingsFor(projectKey);
    return Number(settings.graceWindowHours) || 12;
  } catch (_) {
    return Number(fallback) || 12;
  }
}

// A sprint's capacity exactly as the Capacity tab shows it: the sprint's own
// override, else the space's Base Capacity. null when the space has never been
// set up for Capacity (no saved settings and no override), so the burndown
// doesn't show a made-up default.
async function resolveSprintCapacity(projectKey, sprintId) {
  try {
    const [saved, rows] = await Promise.all([kvs.get(`capacity-settings:${projectKey}`), getCapacityRows(projectKey)]);
    const override = rows[sprintId]?.capacitySp;
    if (override != null && Number.isFinite(Number(override))) return Number(override);
    if (!saved) return null;
    const base = Number(saved.baseCapacitySp ?? CAPACITY_SETTINGS_DEFAULTS.baseCapacitySp);
    return Number.isFinite(base) ? base : null;
  } catch (_) {
    return null;
  }
}

// ── TRI-Burndown: ideal / dev remaining / review remaining / remaining ───────

function computeBurndown(sprint, issueData, statusMapping, graceWindowHours, clientTodayISO) {
  const startDate = sprint.startDate?.slice(0, 10);
  const endDate   = actualSprintEnd(sprint)?.slice(0, 10);
  if (!startDate || !endDate) return null;

  // Resolver functions run server-side in UTC, so "today" per new Date() can
  // lag a calendar day behind for sites east of UTC (e.g. still "yesterday"
  // in UTC during the morning in Sydney/AEST), silently chopping today off
  // the chart. The browser knows the viewer's actual local calendar date, so
  // prefer that when the frontend supplies it.
  const todayISO      = clientTodayISO || new Date().toISOString().slice(0, 10);
  const effectiveEnd  = todayISO < endDate ? todayISO : endDate;
  const bizDays       = getBusinessDays(startDate, endDate);
  if (!bizDays.length) return null;

  const { initialScope, graceCutoffMs: cutoffMs } =
    computeScopeFoundation(sprint, issueData, statusMapping, bizDays, graceWindowHours);

  const allKeys = Object.keys(issueData);
  const n = bizDays.length;

  // Board-state model (shared with Scope Change / Capacity via inScopeAt): for
  // each day, scope and remaining are derived from what was actually on the
  // board at that day's end — an issue counts only if it was in the sprint then
  // and isn't in an excluded status; its done/dev/review phase is its status AT
  // THAT TIME, not "ever transitioned to done". Matches Jira's own board.

  const labels          = [];
  const idealSeries     = [];
  const devRemSeries    = [];
  const reviewRemSeries = [];
  const remainSeries    = [];

  let runningScope = initialScope;

  for (let i = 0; i < n; i++) {
    const day = bizDays[i];

    idealSeries.push(n > 1 ? Math.round(initialScope * (n - 1 - i) / (n - 1) * 10) / 10 : 0);
    labels.push(dayLabel(day));

    if (day > effectiveEnd) {
      devRemSeries.push(null);
      reviewRemSeries.push(null);
      remainSeries.push(null);
      continue;
    }

    const eodMs = Date.parse(day + 'T23:59:59.999Z');
    let scopeSp = 0, doneSp = 0, devSp = 0, reviewSp = 0;

    for (const key of allKeys) {
      const issue = issueData[key];
      const sp = issue.sp || 0;
      if (!sp) continue;
      // Same scope test (and same cutoff floor) as computeScopeFoundation, so
      // burndown scope == committed + Scope Change deltas by construction.
      if (!inScopeAt(issue, statusMapping, Math.max(eodMs, cutoffMs))) continue;
      const phase = statusMapping[statusAt(issue.transitions, eodMs, issue.currentStatus)] || 'backlog';
      if (phase === 'excluded') continue;

      scopeSp += sp;
      if (phase === 'done') doneSp += sp;
      if (phase === 'review' || phase === 'test' || phase === 'done') devSp    += sp;
      if (phase === 'test'   || phase === 'done')                     reviewSp += sp;
    }

    runningScope = scopeSp;
    devRemSeries.push(Math.round((scopeSp - devSp)    * 10) / 10);
    reviewRemSeries.push(Math.round((scopeSp - reviewSp) * 10) / 10);
    remainSeries.push(Math.round((scopeSp - doneSp)   * 10) / 10);
  }

  return {
    labels,
    ideal:          idealSeries,
    devRem:         devRemSeries,
    reviewRem:      reviewRemSeries,
    remaining:      remainSeries,
    committedScope: initialScope,
    finalScope:     runningScope,
    sprintName:     sprint.name,
    sprintState:    sprint.state,
    startDate,
    endDate,
  };
}

resolver.define('getBurndownData', async ({ payload }) => {
  const { sprintMode, sprintId, spFieldId, statusMapping, projectKey, forceRefresh, graceWindowHours, todayISO } = payload ?? {};
  if (!spFieldId || !statusMapping || !projectKey || (sprintMode !== 'active' && !sprintId)) {
    return { error: 'Missing required config.' };
  }

  const resolved = await resolveSprint({ projectKey, sprintMode, sprintId });
  if (resolved.error) return { error: resolved.error };
  const sprint = resolved.sprint;

  let issueData, fromCache;
  try {
    ({ issueData, fromCache } = await getSprintRawData({ projectKey, sprint, spFieldId, forceRefresh }));
  } catch (e) {
    return { error: e.message };
  }

  const data = computeBurndown(sprint, issueData, statusMapping, await resolveGraceWindowHours(projectKey, graceWindowHours), todayISO);
  if (!data) return { error: 'Could not compute burndown — check sprint dates.' };
  data.spaceName = await getSpaceName(projectKey);
  data.capacitySp = await resolveSprintCapacity(projectKey, sprint.id);

  return { data, fromCache };
});

// ── TRI-Scope-Change: daily scope-delta chart + Sprint Change Events table ────

function computeScopeChangeData(sprint, issueData, statusMapping, graceWindowHours) {
  const startDate = sprint.startDate?.slice(0, 10);
  const endDate   = actualSprintEnd(sprint)?.slice(0, 10);
  if (!startDate || !endDate) return null;

  const bizDays = getBusinessDays(startDate, endDate);
  if (!bizDays.length) return null;

  const { initialScope, scopeDeltaByDay, graceCutoffMs: cutoffMs } =
    computeScopeFoundation(sprint, issueData, statusMapping, bizDays, graceWindowHours);

  const labels = bizDays.map(dayLabel);
  const scopeDelta = bizDays.map(day => scopeDeltaByDay[day] || 0);

  // Event-level rows for the table — only events that actually land a delta on
  // the chart above (same snapToBizDay + startDate/endDate range check as
  // addDelta in computeScopeFoundation, plus the same grace-window skip: an
  // add/remove already folded into initialScope — e.g. a ticket carried over
  // at the moment the new sprint starts — isn't a "change", so it shouldn't
  // get its own table row either). Events outside that range don't move any
  // bar, so they're excluded here too rather than showing an entry the chart
  // can't explain.
  const events = [];
  for (const [key, issue] of Object.entries(issueData)) {
    const sp = issue.sp || 0;
    for (const ev of issue.sprintEvents) {
      if (Date.parse(ev.ts) <= cutoffMs) continue;
      if (statusMapping[statusAt(issue.transitions, Date.parse(ev.ts), issue.currentStatus)] === 'excluded') continue;
      const day = snapToBizDay(ev.ts);
      if (day < startDate || day > endDate) continue;
      events.push({ key, summary: issue.summary, ts: ev.ts, sp: ev.type === 'added' ? sp : -sp });
    }
    // Moving into / out of an excluded status (e.g. Not Required) takes the
    // ticket's SP out of / back into scope — but only while it's in the sprint.
    for (const t of issue.transitions) {
      if (Date.parse(t.ts) <= cutoffMs) continue;
      const toEx = statusMapping[t.to] === 'excluded';
      const fromEx = statusMapping[t.from] === 'excluded';
      if (toEx === fromEx) continue;
      if (!inSprintAt(issue, Date.parse(t.ts))) continue;
      const day = snapToBizDay(t.ts);
      if (day < startDate || day > endDate) continue;
      events.push({ key, summary: issue.summary, ts: t.ts, sp: toEx ? -sp : sp });
    }
  }
  events.sort((a, b) => a.key.localeCompare(b.key));

  return {
    labels,
    scopeDelta,
    events,
    committedScope: initialScope,
    sprintName:  sprint.name,
    sprintState: sprint.state,
    startDate,
    endDate,
  };
}

resolver.define('getScopeChangeData', async ({ payload }) => {
  const { sprintMode, sprintId, spFieldId, statusMapping, projectKey, forceRefresh, graceWindowHours } = payload ?? {};
  if (!spFieldId || !statusMapping || !projectKey || (sprintMode !== 'active' && !sprintId)) {
    return { error: 'Missing required config.' };
  }

  const resolved = await resolveSprint({ projectKey, sprintMode, sprintId });
  if (resolved.error) return { error: resolved.error };
  const sprint = resolved.sprint;

  let issueData, fromCache;
  try {
    ({ issueData, fromCache } = await getSprintRawData({ projectKey, sprint, spFieldId, forceRefresh }));
  } catch (e) {
    return { error: e.message };
  }

  const data = computeScopeChangeData(sprint, issueData, statusMapping, await resolveGraceWindowHours(projectKey, graceWindowHours));
  if (!data) return { error: 'Could not compute scope changes — check sprint dates.' };
  data.spaceName = await getSpaceName(projectKey);

  return { data, fromCache };
});

// ── TRI-Rework: daily rework-event chart + Sprint Rework Events table ────────
// Rework = a ticket leaving a 'test'-phase status to anywhere other than
// 'done' or 'excluded' (e.g. Testing kicked back to In Progress) — a test
// failure sending work back, not a cancellation.

// `returnType` (optional): the issue-type name of "Return" subtasks. When set,
// Returns are excluded from the classic test→dev rework events (their own
// bounces are reported under `returns` instead, so nothing is counted twice)
// and summarised per parent ticket. Blank = unchanged behaviour.
function computeReworkData(sprint, issueData, statusMapping, returnType) {
  const startDate = sprint.startDate?.slice(0, 10);
  const endDate   = actualSprintEnd(sprint)?.slice(0, 10);
  if (!startDate || !endDate) return null;

  const bizDays = getBusinessDays(startDate, endDate);
  if (!bizDays.length) return null;

  const reworkCountByDay = {};
  const addCount = (day) => {
    if (day >= startDate && day <= endDate) reworkCountByDay[day] = (reworkCountByDay[day] || 0) + 1;
  };

  const events = [];
  for (const [key, issue] of Object.entries(issueData)) {
    if (isReturnIssue(issue, returnType)) continue; // reported via computeReturnsData
    const sp = issue.sp || 0;
    for (const t of issue.transitions) {
      const fromPhase = statusMapping[t.from];
      const toPhase   = statusMapping[t.to];
      if (fromPhase === 'test' && toPhase !== 'done' && toPhase !== 'excluded') {
        const day = snapToBizDay(t.ts);
        if (day < startDate || day > endDate) continue;
        events.push({ key, summary: issue.summary, ts: t.ts, sp });
        addCount(day);
      }
    }
  }
  events.sort((a, b) => a.key.localeCompare(b.key));

  const labels = bizDays.map(dayLabel);
  const reworkCount = bizDays.map(day => reworkCountByDay[day] || 0);

  // Returns belong to the sprint/iteration via their parent (the issue set is
  // already scoped that way), so the totals/table cover every fetched Return
  // regardless of dates. Only the per-day series is windowed, since a bar
  // needs a day on the chart.
  const returns = computeReturnsData(issueData, statusMapping, returnType);
  const returnMoveCountByDay = {};
  for (const g of returns.byParent) {
    for (const r of g.returns) {
      for (const m of r.moves) {
        const day = snapToBizDay(m.ts);
        if (day >= startDate && day <= endDate) returnMoveCountByDay[day] = (returnMoveCountByDay[day] || 0) + 1;
      }
    }
  }
  const returnMoveCount = bizDays.map(day => returnMoveCountByDay[day] || 0);

  return {
    labels,
    reworkCount,
    returnMoveCount,
    returns,
    events,
    sprintName:  sprint.name,
    sprintState: sprint.state,
    startDate,
    endDate,
  };
}

resolver.define('getReworkData', async ({ payload }) => {
  const { sprintMode, sprintId, spFieldId, statusMapping, projectKey, forceRefresh, returnIssueType } = payload ?? {};
  if (!spFieldId || !statusMapping || !projectKey || (sprintMode !== 'active' && !sprintId)) {
    return { error: 'Missing required config.' };
  }

  const resolved = await resolveSprint({ projectKey, sprintMode, sprintId });
  if (resolved.error) return { error: resolved.error };
  const sprint = resolved.sprint;

  let issueData, fromCache;
  try {
    ({ issueData, fromCache } = await getSprintRawData({ projectKey, sprint, spFieldId, forceRefresh }));
  } catch (e) {
    return { error: e.message };
  }

  const data = computeReworkData(sprint, issueData, statusMapping, returnIssueType);
  if (!data) return { error: 'Could not compute rework events — check sprint dates.' };
  data.spaceName = await getSpaceName(projectKey);

  return { data, fromCache };
});

// ── TRI-Cycle-Time: "Cycle Time Per Item" table ───────────────────────────────
// Tracks business hours (configurable working-hours window + UTC offset) spent
// in each of 4 buckets — In Progress, Blocked, Code Review, Test — per issue,
// converted to a story-point-equivalent for estimate-vs-actual comparison.

// Business hours between two instants within a fixed daily working window.
// The offset is a constant (no DST), so shifting both instants by it and
// treating the result as UTC gives correct local weekday/hour-of-day math —
// the same trick used by snapToBizDay elsewhere in this file.
function businessHoursBetween(startTs, endTs, workStartHour, workEndHour, utcOffsetHours) {
  const start = Date.parse(startTs);
  const end   = Date.parse(endTs);
  if (!start || !end || end <= start) return 0;

  const offsetMs = utcOffsetHours * 3600 * 1000;
  const startLocal = start + offsetMs;
  const endLocal   = end + offsetMs;
  const DAY_MS = 86400000;

  let total = 0;
  let dayStartLocal = Math.floor(startLocal / DAY_MS) * DAY_MS;
  const lastDayLocal = Math.floor(endLocal / DAY_MS) * DAY_MS;

  while (dayStartLocal <= lastDayLocal) {
    const dow = new Date(dayStartLocal).getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const windowStart = dayStartLocal + workStartHour * 3600 * 1000;
      const windowEnd   = dayStartLocal + workEndHour * 3600 * 1000;
      const segStart = Math.max(startLocal, windowStart);
      const segEnd   = Math.min(endLocal, windowEnd);
      if (segEnd > segStart) total += (segEnd - segStart) / 3600000;
    }
    dayStartLocal += DAY_MS;
  }
  return total;
}

function nearestFibonacci(value) {
  if (value <= 0) return 0;
  const fibs = [1, 2, 3, 5, 8, 13, 21, 34, 55, 89];
  while (fibs[fibs.length - 1] < value) fibs.push(fibs[fibs.length - 1] + fibs[fibs.length - 2]);
  return fibs.reduce((best, f) => (Math.abs(f - value) < Math.abs(best - value) ? f : best), fibs[0]);
}

const CYCLE_TIME_BUCKETS = { dev: 'inProgress', blocked: 'blocked', review: 'codeReview', test: 'test' };

function computeCycleTimeData(sprint, issueData, statusMapping, opts) {
  const { hoursPerSp, workStartHour, workEndHour, utcOffsetHours } = opts;
  const sprintEndMs = Date.parse(actualSprintEnd(sprint));
  const nowMs = Date.now();
  const effectiveNowMs = (sprintEndMs && sprintEndMs < nowMs) ? sprintEndMs : nowMs;

  const rows = [];
  for (const [key, issue] of Object.entries(issueData).sort((a, b) => a[0].localeCompare(b[0]))) {
    const totalsHours = { inProgress: 0, blocked: 0, codeReview: 0, test: 0 };
    const trans = issue.transitions;

    if (trans.length) {
      const segments = [];

      // Pre-first-transition segment (creation -> first transition), only when
      // the initial status is untracked — otherwise a truncated changelog could
      // silently dump pre-sprint backlog time into a tracked bucket.
      const first = trans[0];
      if (issue.created && first.ts && Date.parse(first.ts) > Date.parse(issue.created) &&
          !CYCLE_TIME_BUCKETS[statusMapping[first.from]]) {
        segments.push({ status: first.from, start: issue.created, end: first.ts });
      }

      for (let i = 0; i < trans.length - 1; i++) {
        segments.push({ status: trans[i].to, start: trans[i].ts, end: trans[i + 1].ts });
      }

      const last = trans[trans.length - 1];
      if (statusMapping[last.to] !== 'done') {
        segments.push({ status: last.to, start: last.ts, end: new Date(effectiveNowMs).toISOString() });
      }

      for (const seg of segments) {
        const bucket = CYCLE_TIME_BUCKETS[statusMapping[seg.status]];
        if (bucket) totalsHours[bucket] += businessHoursBetween(seg.start, seg.end, workStartHour, workEndHour, utcOffsetHours);
      }
    }

    const bucketData = {};
    for (const bucket of Object.values(CYCLE_TIME_BUCKETS)) {
      const hours = totalsHours[bucket];
      bucketData[bucket] = { hours, sp: hours ? nearestFibonacci(hours / hoursPerSp) : 0 };
    }

    // Total Cycle Time SP deliberately excludes Blocked — waiting isn't work.
    const totalCycleTimeSp = bucketData.inProgress.sp + bucketData.codeReview.sp + bucketData.test.sp;

    rows.push({
      key,
      summary: issue.summary,
      spEstimate: issue.sp || null,
      totalCycleTimeSp: totalCycleTimeSp || null,
      ...bucketData,
    });
  }

  return {
    rows,
    sprintName:  sprint.name,
    sprintState: sprint.state,
    startDate: sprint.startDate?.slice(0, 10),
    endDate:   actualSprintEnd(sprint)?.slice(0, 10),
  };
}

resolver.define('getCycleTimeData', async ({ payload }) => {
  const {
    sprintMode, sprintId, spFieldId, statusMapping, projectKey, forceRefresh,
    hoursPerSp, workStartHour, workEndHour, utcOffsetHours,
  } = payload ?? {};
  if (!spFieldId || !statusMapping || !projectKey || (sprintMode !== 'active' && !sprintId)) {
    return { error: 'Missing required config.' };
  }

  const resolved = await resolveSprint({ projectKey, sprintMode, sprintId });
  if (resolved.error) return { error: resolved.error };
  const sprint = resolved.sprint;

  let issueData, fromCache;
  try {
    ({ issueData, fromCache } = await getSprintRawData({ projectKey, sprint, spFieldId, forceRefresh }));
  } catch (e) {
    return { error: e.message };
  }

  const numOr = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  const data = computeCycleTimeData(sprint, issueData, statusMapping, {
    hoursPerSp:     numOr(hoursPerSp, 4) || 4,
    workStartHour:  numOr(workStartHour, 9),
    workEndHour:    numOr(workEndHour, 17),
    utcOffsetHours: numOr(utcOffsetHours, 10),
  });
  data.spaceName = await getSpaceName(projectKey);

  return { data, fromCache };
});

// ── TRI-Velocity: Capacity/Committed/Velocity per closed sprint or completed
// iteration, per space ───────────────────────────────────────────────────────
// This gadget no longer computes anything itself — it reads the same numbers
// already saved by that space's Capacity tab (capacity-rows for Scrum,
// kanban-iterations for Kanban), so a space's velocity trend here always
// matches what its Capacity page shows, and there's only one place (Capacity)
// that actually runs the grace-window/status-category math. This is also why
// TRI Velocity's Edit screen only offers spaces with Capacity Planning turned
// on (getCapacityEnabledProjects above) — a space with Capacity off has never
// had these numbers computed at all. A row whose Committed/Velocity was never
// calculated on the Capacity tab (no "Get SP Count"/"Get Velocity" click yet)
// simply shows 0 here — this gadget never triggers that calculation itself.

async function fetchClosedSprintsForBoard(projectKey, limit) {
  const { board, error } = await getBoardForProject(projectKey);
  if (error) return { error };

  const countRes = await asUser().requestJira(
    route`/rest/agile/1.0/board/${board.id}/sprint?state=closed&maxResults=1`,
    { headers: { Accept: 'application/json' } }
  );
  const total = countRes.ok ? (await countRes.json()).total ?? 0 : 0;
  const startAt = Math.max(0, total - limit);

  const res = await asUser().requestJira(
    route`/rest/agile/1.0/board/${board.id}/sprint?state=closed&startAt=${startAt}&maxResults=${limit}`,
    { headers: { Accept: 'application/json' } }
  );
  const body = res.ok ? await res.json() : { values: [] };

  // Oldest → newest, so the chart reads left-to-right chronologically.
  const sprints = (body.values || [])
    .sort((a, b) => Date.parse(a.endDate || a.startDate || 0) - Date.parse(b.endDate || b.startDate || 0));

  return { sprints };
}

// Velocity = SP of every issue currently in a "done"-mapped status — no time
// range, no grace window, no removed/excluded tracking. Just "what's Done
// right now", matching a plain `sprint = X AND status in (Done)` JQL query.
// Deliberately NOT the same "did it reach Done by end of sprint" history walk
// computeBurndown/computeScopeFoundation use — velocity is a point-in-time
// snapshot read whenever "Get Velocity" is clicked, not a chart that needs to
// reconstruct a specific past instant. `excludedStatuses` (a Set of status
// names) exists because Jira's status category conflates "genuinely finished"
// and "cancelled/not needed" into the same 'Done' bucket — a status like
// "Not Required" reports categoryKey 'done' with no other reliable signal
// (resolution can be null) to tell it apart, so this has to be an explicit
// per-project opt-out, same reasoning as Kanban's Committed-status whitelist.
function computeVelocity(issueData, statusMapping, excludedStatuses) {
  let completed = 0;
  for (const issue of Object.values(issueData)) {
    const sp = issue.sp || 0;
    if (!sp) continue;
    if (excludedStatuses?.has(issue.currentStatus)) continue;
    if (statusMapping[issue.currentStatus] === 'done') completed += sp;
  }
  return Math.round(completed * 10) / 10;
}

// Matches the closed-sprint cap used elsewhere (getSprintsForProject) — the
// viewer's 1-10 sprint-count selector slices this client-side rather than
// triggering a refetch per change.
const VELOCITY_SPRINT_CAP = 10;

resolver.define('getVelocityData', async ({ payload }) => {
  const { spaces, utcOffsetMinutes } = payload ?? {};
  if (!Array.isArray(spaces) || spaces.length === 0) return { spaces: [], error: 'No spaces configured.' };

  // null/''/undefined mean "not set" (a cleared capacity override is stored as
  // null) — Number(null) is 0, so they must be excluded before the finite check.
  const numOr = (v, fallback) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback);

  const results = [];
  for (const space of spaces) {
    const { projectKey } = space ?? {};
    if (!projectKey) {
      results.push({ projectKey, name: projectKey, sprints: [], error: 'Incomplete configuration.' });
      continue;
    }
    try {
      const name = await getSpaceName(projectKey);
      const { board, error: boardErr } = await getBoardForProject(projectKey);
      if (boardErr) { results.push({ projectKey, name, sprints: [], error: boardErr }); continue; }
      const settings = await getCapacitySettingsFor(projectKey);

      let periods;
      if (board.type === 'kanban') {
        const iterations = (await getIterations(projectKey))
          .filter(it => it.status === 'completed')
          .sort((a, b) => Date.parse(a.endDate || a.startDate || 0) - Date.parse(b.endDate || b.startDate || 0))
          .slice(-VELOCITY_SPRINT_CAP);
        periods = iterations.map(it => ({
          id: it.id, name: it.name, startDate: it.startDate, endDate: it.endDate,
          capacity: numOr(it.capacitySp, settings.baseCapacitySp),
          committed: numOr(it.committedSp, 0),
          velocity: numOr(it.velocitySp, 0),
        }));
      } else {
        const { sprints, error: sprintErr } = await fetchClosedSprintsForBoard(projectKey, VELOCITY_SPRINT_CAP);
        if (sprintErr) { results.push({ projectKey, name, sprints: [], error: sprintErr }); continue; }
        const overrides = await getCapacityRows(projectKey);
        // Team Availability's "capacity source" can fill sprints with no override.
        const filled = await availability.fillAvailabilityCapacity(projectKey, sprints.map(s => ({
          id: s.id, startDate: s.startDate, endDate: s.endDate, capacitySp: overrides[s.id]?.capacitySp ?? null,
        })), settings, utcOffsetMinutes);
        const capById = new Map(filled.map(r => [r.id, r.capacitySp]));
        periods = sprints.map(s => {
          const row = overrides[s.id] || {};
          return {
            id: s.id, name: s.name, startDate: s.startDate, endDate: actualSprintEnd(s) || s.endDate,
            capacity: numOr(capById.get(s.id), settings.baseCapacitySp),
            committed: numOr(row.committedSp, 0),
            velocity: numOr(row.velocitySp, 0),
          };
        });
      }
      results.push({ projectKey, name, sprints: periods });
    } catch (e) {
      results.push({ projectKey, name: projectKey, sprints: [], error: e.message });
    }
  }
  return { spaces: results };
});

// ── TRI-Space-Capacity: per-project "enable Capacity tab" toggle ────────────
// Stored as a Jira project entity property (not @forge/kvs) because Forge's
// jira:projectPage displayConditions.entityPropertyEqualTo can only read
// entity properties — it has no visibility into the app's own storage. See
// PROJECT-CONTEXT.md for why this is a project property and not kvs.
const CAPACITY_PROPERTY_KEY = 'tri-capacity-planning';

resolver.define('getCapacityPlanningEnabled', async ({ payload }) => {
  const { projectKey } = payload ?? {};
  if (!projectKey) return { enabled: false, error: 'No project key.' };
  try {
    const res = await asUser().requestJira(
      route`/rest/api/3/project/${projectKey}/properties/${CAPACITY_PROPERTY_KEY}`,
      { headers: { Accept: 'application/json' } }
    );
    if (res.status === 404) return { enabled: false };
    if (!res.ok) return { enabled: false, error: `Jira ${res.status}` };
    const body = await res.json();
    return { enabled: !!body.value?.enabled };
  } catch (e) {
    return { enabled: false, error: e.message };
  }
});

resolver.define('setCapacityPlanningEnabled', async ({ payload }) => {
  const { projectKey, enabled } = payload ?? {};
  if (!projectKey) return { error: 'No project key.' };
  try {
    const res = await asUser().requestJira(
      route`/rest/api/3/project/${projectKey}/properties/${CAPACITY_PROPERTY_KEY}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !!enabled }),
      }
    );
    if (!res.ok) return { error: `Jira ${res.status}` };
    return { ok: true, enabled: !!enabled };
  } catch (e) {
    return { error: e.message };
  }
});

// TRI Velocity's Edit screen only offers spaces with Capacity Planning turned
// on, since it now reads Capacity's saved numbers instead of computing its
// own (see getVelocityData below). There's no bulk "projects with property X"
// search endpoint, so this checks each project's entity property individually
// — the same "up to 100 projects, one page" cap as getGadgetProjects, plus one
// extra property-check request per project. Bounded and one-off (Edit mode
// only), not a hot path.
resolver.define('getCapacityEnabledProjects', async ({ payload }) => {
  const { boardTypeFilter, releaseMappingFilter, portfolioFilter, teamAvailabilityFilter } = payload ?? {};
  try {
    const res = await asUser().requestJira(
      route`/rest/api/3/project/search?maxResults=100&orderBy=name`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return { projects: [], error: `Jira ${res.status}` };
    const body = await res.json();
    const all = (body.values || []).map(p => ({ id: p.id, key: p.key, name: p.name }));

    const flags = await Promise.all(all.map(async p => {
      try {
        const propRes = await asUser().requestJira(
          route`/rest/api/3/project/${p.key}/properties/${CAPACITY_PROPERTY_KEY}`,
          { headers: { Accept: 'application/json' } }
        );
        if (!propRes.ok) return false;
        const propBody = await propRes.json();
        return !!propBody.value?.enabled;
      } catch (_) {
        return false;
      }
    }));

    let enabled = all.filter((_, i) => flags[i]);

    // Only fetched when a caller actually needs it (e.g. the Kanban-only
    // gadgets' space pickers) — one extra board lookup per Capacity-enabled
    // project, same bounded/Edit-mode-only cost class as the property check above.
    if (boardTypeFilter) {
      const boardTypes = await Promise.all(enabled.map(async p => {
        try {
          const { board, error } = await getBoardForProject(p.key);
          if (error) return null;
          return await resolveBoardType(board);
        } catch (_) {
          return null;
        }
      }));
      enabled = enabled.filter((_, i) => boardTypes[i] === boardTypeFilter);
    }

    // Same cost class as boardTypeFilter above — one extra kvs read per
    // already-Capacity-enabled project, only paid when a caller (TRI Release
    // Capacity's space picker) actually needs it, so a space can't even be
    // added if it has no release data to show.
    if (releaseMappingFilter) {
      const settingsList = await Promise.all(enabled.map(p => kvs.get(`capacity-settings:${p.key}`)));
      enabled = enabled.filter((_, i) => settingsList[i]?.releaseMappingEnabled === true);
    }

    // TRI Team Availability's space picker: Kanban spaces (they follow the
    // Scrum spaces' timeframe, or show active and future iterations) plus
    // spaces with Release Mapping on. One board lookup per remaining space.
    if (teamAvailabilityFilter) {
      const settingsList = await Promise.all(enabled.map(p => kvs.get(`capacity-settings:${p.key}`)));
      const keep = await Promise.all(enabled.map(async (p, i) => {
        if (settingsList[i]?.releaseMappingEnabled === true) return true;
        try {
          const { board, error } = await getBoardForProject(p.key);
          return !error && (await resolveBoardType(board)) === 'kanban';
        } catch (_) {
          return false;
        }
      }));
      enabled = enabled.filter((_, i) => keep[i]);
    }

    // TRI Portfolio Distribution's space picker: Portfolio Planning on AND a
    // category field chosen (callers also pass boardTypeFilter: 'scrum').
    if (portfolioFilter) {
      const settingsList = await Promise.all(enabled.map(p => kvs.get(`capacity-settings:${p.key}`)));
      enabled = enabled.filter((_, i) => settingsList[i]?.portfolioPlanningEnabled === true && !!settingsList[i]?.portfolioFieldId);
    }

    return { projects: enabled };
  } catch (e) {
    return { projects: [], error: e.message };
  }
});

// ── TRI-Space-Capacity: settings (Base Capacity, Iteration Length, SP Field,
// Grace Window, Kanban's "allow multiple active", Kanban's Committed-status
// whitelist) ─────────────────────────────────────────────────────────────────
// All stored in @forge/kvs (unlike the enable toggle above, these never need
// to be visible to a displayCondition, so there's no reason to use a Jira
// project property for them). Capacity deliberately does NOT use the other
// gadgets' custom 7-value status→phase mapping — see PROJECT-CONTEXT.md —
// Scrum still just uses Jira's built-in status category. Kanban's Committed
// calculation is the one exception: `kanbanCommittedStatuses` lets a project
// whitelist exactly which statuses count as committed, since category alone
// can't represent a custom status like "Team Estimated" that Jira categorizes
// as "To Do" but a team treats as already-committed (see
// defaultCommittedStatusNames() above).

const CAPACITY_SETTINGS_DEFAULTS = {
  baseCapacitySp: 20,
  defaultIterationLengthWeeks: 2,
  spFieldId: '',
  graceWindowHours: 12,
  kanbanAllowMultipleActive: false,
  boardTypeOverride: 'auto',
  kanbanCommittedStatuses: [],
  kanbanCommittedUsesLabelFilter: false,
  excludedDoneStatuses: [],
  releaseMappingEnabled: false,
  releaseThresholdPct: 70,
  // Team Availability (Scrum): 'availability' makes sprints with no capacity
  // override use the suggested capacity instead of Base Capacity, everywhere.
  availabilityCapacitySource: 'manual',
  // Portfolio Planning (Scrum only, requires Release Mapping). Warn/critical
  // are relative to a category's own target (a 20% target with warn=10 is
  // green at 18-22%); minTolerancePp is a floor in percentage points so small
  // targets don't get impossibly tight bands (0 turns the floor off).
  portfolioPlanningEnabled: false,
  portfolioFieldId: '',
  portfolioWarnPct: 10,
  portfolioCriticalPct: 20,
  portfolioMinTolerancePp: 1,
  // Save to Confluence (opt-in per space). Written ONLY by
  // setConfluenceExportSettings, which validates the target against Confluence;
  // setCapacitySettings preserves whatever is stored and ignores client values.
  confluenceExportEnabled: false,
  confluenceSpaceKey: '',
  confluenceSpaceId: '',
  confluenceSpaceName: '',
  confluenceParentId: '',
  confluenceParentType: '',
  confluenceParentTitle: '',
};
const CONFLUENCE_SETTING_KEYS = [
  'confluenceExportEnabled', 'confluenceSpaceKey', 'confluenceSpaceId', 'confluenceSpaceName',
  'confluenceParentId', 'confluenceParentType', 'confluenceParentTitle',
];
const CAPACITY_BOARD_TYPE_OVERRIDE_OPTIONS = ['auto', 'scrum', 'kanban'];

// Same finite-number-or-default coercion for settings where 0 is a valid
// value (the `|| default` idiom used above would silently turn 0 into the default).
function finiteOr(v, fallback) {
  if (v === '' || v == null) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// Effective board type for a space: the Capacity "Board Type" override when
// set, otherwise the auto-detected type (same precedence getCapacityBoardInfo uses).
async function getEffectiveBoardType(projectKey, settings) {
  const override = settings?.boardTypeOverride;
  if (override === 'scrum' || override === 'kanban') return { boardType: override };
  const { board, error } = await getBoardForProject(projectKey);
  if (error) return { error };
  return { boardType: board.type === 'kanban' ? 'kanban' : 'scrum' };
}

// Extracted so TRI Velocity's getVelocityData (below) can look up a space's
// Base Capacity without duplicating the kvs-merge-with-defaults logic.
async function getCapacitySettingsFor(projectKey) {
  const saved = await kvs.get(`capacity-settings:${projectKey}`);
  return { ...CAPACITY_SETTINGS_DEFAULTS, ...(saved || {}) };
}

resolver.define('getCapacitySettings', async ({ payload }) => {
  const { projectKey } = payload ?? {};
  if (!projectKey) return { settings: CAPACITY_SETTINGS_DEFAULTS, error: 'No project key.' };
  try {
    return { settings: await getCapacitySettingsFor(projectKey) };
  } catch (e) {
    return { settings: CAPACITY_SETTINGS_DEFAULTS, error: e.message };
  }
});

resolver.define('setCapacitySettings', async ({ payload }) => {
  const { projectKey, settings } = payload ?? {};
  if (!projectKey || !settings) return { error: 'Missing project key or settings.' };
  const merged = {
    baseCapacitySp: Number(settings.baseCapacitySp) || 0,
    defaultIterationLengthWeeks: Number(settings.defaultIterationLengthWeeks) || 2,
    spFieldId: settings.spFieldId || '',
    graceWindowHours: Number(settings.graceWindowHours) || 12,
    kanbanAllowMultipleActive: !!settings.kanbanAllowMultipleActive,
    boardTypeOverride: CAPACITY_BOARD_TYPE_OVERRIDE_OPTIONS.includes(settings.boardTypeOverride)
      ? settings.boardTypeOverride : 'auto',
    kanbanCommittedStatuses: Array.isArray(settings.kanbanCommittedStatuses)
      ? settings.kanbanCommittedStatuses.filter(s => typeof s === 'string' && s)
      : [],
    kanbanCommittedUsesLabelFilter: !!settings.kanbanCommittedUsesLabelFilter,
    excludedDoneStatuses: Array.isArray(settings.excludedDoneStatuses)
      ? settings.excludedDoneStatuses.filter(s => typeof s === 'string' && s)
      : [],
    releaseMappingEnabled: !!settings.releaseMappingEnabled,
    releaseThresholdPct: Math.min(100, Math.max(0, Number(settings.releaseThresholdPct) || 70)),
    availabilityCapacitySource: settings.availabilityCapacitySource === 'availability' ? 'availability' : 'manual',
    portfolioPlanningEnabled: !!settings.portfolioPlanningEnabled,
    portfolioFieldId: typeof settings.portfolioFieldId === 'string' ? settings.portfolioFieldId.trim() : '',
    portfolioWarnPct: Math.min(100, Math.max(0, finiteOr(settings.portfolioWarnPct, CAPACITY_SETTINGS_DEFAULTS.portfolioWarnPct))),
    portfolioCriticalPct: Math.min(100, Math.max(0, finiteOr(settings.portfolioCriticalPct, CAPACITY_SETTINGS_DEFAULTS.portfolioCriticalPct))),
    portfolioMinTolerancePp: Math.min(20, Math.max(0, finiteOr(settings.portfolioMinTolerancePp, CAPACITY_SETTINGS_DEFAULTS.portfolioMinTolerancePp))),
  };

  if (merged.portfolioWarnPct >= merged.portfolioCriticalPct) {
    return { error: 'Portfolio warn threshold must be lower than the critical threshold.' };
  }
  // Portfolio Planning is per-release, so it can't outlive Release Mapping.
  // The stored allocations/field choice are kept (just inactive) so turning
  // either back on restores them.
  if (!merged.releaseMappingEnabled) merged.portfolioPlanningEnabled = false;
  // Scrum only — checked server-side too, since the UI can be stale or bypassed.
  // Only enforced when the flag is being newly turned on, so an already-enabled
  // space isn't blocked from saving unrelated settings by a transient board lookup failure.
  if (merged.portfolioPlanningEnabled) {
    let wasEnabled = false;
    try { wasEnabled = (await kvs.get(`capacity-settings:${projectKey}`))?.portfolioPlanningEnabled === true; } catch (_) {}
    if (!wasEnabled) {
      const { boardType, error: btErr } = await getEffectiveBoardType(projectKey, merged);
      if (btErr) return { error: `Couldn't confirm this is a Scrum space: ${btErr}` };
      if (boardType !== 'scrum') return { error: 'Portfolio Planning is only available for Scrum spaces.' };
    }
  }
  try {
    // Confluence target fields are server-owned: carry over the stored values.
    const stored = (await kvs.get(`capacity-settings:${projectKey}`)) || {};
    for (const k of CONFLUENCE_SETTING_KEYS) merged[k] = stored[k] ?? CAPACITY_SETTINGS_DEFAULTS[k];
    await kvs.set(`capacity-settings:${projectKey}`, merged);
    return { ok: true, settings: merged };
  } catch (e) {
    return { error: e.message };
  }
});

// ── Save Capacity to Confluence ──────────────────────────────────────────────
// Writes a snapshot page via the Confluence v2 REST API as the viewing user
// (asUser), so Confluence's own permissions decide who can write where. The
// target (space + optional parent page/folder) is configured per Jira space on
// the Capacity Planning settings page and validated there. See
// confluenceExport.js for validation/rendering. NOTE: this is a cross-product
// call from a Jira module — the app must also be installed on Confluence.

function confluenceHttpError(status, what) {
  if (status === 401 || status === 403) {
    return `Confluence refused ${what} (HTTP ${status}). Check that the app is installed on Confluence on this site, that you've approved its Confluence access, and that you have permission in the target space.`;
  }
  if (status === 404) return `${what}: not found in Confluence (HTTP 404).`;
  return `${what} failed (HTTP ${status}).`;
}

async function confluenceGet(r, what) {
  const res = await asUser().requestConfluence(r, { headers: { Accept: 'application/json' } });
  if (!res.ok) return { error: confluenceHttpError(res.status, what), status: res.status };
  return { json: await res.json() };
}

function confluencePageUrl(json) {
  const base = json?._links?.base;
  const webui = json?._links?.webui;
  return base && webui ? `${base}${webui}` : null;
}

// Looks a parent up as a page, then as a folder. Returns { parent } or
// { error, notFound?, gone? } — `gone` covers a parent that still resolves but
// is trashed/archived/draft, which can't be used as a parent.
async function lookupConfluenceParent(id) {
  let found = await confluenceGet(route`/wiki/api/v2/pages/${id}`, 'Looking up the parent page');
  let type = 'page';
  if (found.error && found.status === 404) {
    found = await confluenceGet(route`/wiki/api/v2/folders/${id}`, 'Looking up the parent folder');
    type = 'folder';
  }
  if (found.error) return { error: found.error, notFound: found.status === 404 };
  const status = found.json?.status;
  if (status && status !== 'current') return { error: `The parent ${type} is ${status}.`, gone: true };
  return { parent: { id: String(found.json.id), type, title: String(found.json.title || ''), spaceId: String(found.json.spaceId) } };
}

resolver.define('setConfluenceExportSettings', async ({ payload }) => {
  const { projectKey, enabled, spaceKey, parentRef } = payload ?? {};
  if (!projectKey) return { error: 'Missing project key.' };
  try {
    const current = await getCapacitySettingsFor(projectKey);
    const next = { ...current };
    if (!enabled) {
      next.confluenceExportEnabled = false;
    } else {
      const key = typeof spaceKey === 'string' ? spaceKey.trim() : '';
      if (!/^[~A-Za-z0-9_-]{1,255}$/.test(key)) return { error: 'Enter a valid Confluence space key (e.g. ENG).' };
      const sp = await confluenceGet(route`/wiki/api/v2/spaces?keys=${key}&limit=1`, 'Looking up the Confluence space');
      if (sp.error) return { error: sp.error };
      const space = sp.json?.results?.[0];
      if (!space) return { error: `No Confluence space with key "${key}" was found, or you can't see it.` };

      let parent = { id: '', type: '', title: '' };
      if (typeof parentRef === 'string' && parentRef.trim()) {
        const id = parseParentRef(parentRef);
        if (!id) return { error: 'Parent must be a Confluence page/folder URL or numeric ID (leave blank for the space root).' };
        const found = await lookupConfluenceParent(id);
        if (found.error) return { error: found.error };
        if (found.parent.spaceId !== String(space.id)) {
          return { error: `That ${found.parent.type} isn't in the "${key}" space.` };
        }
        parent = { id: found.parent.id, type: found.parent.type, title: found.parent.title };
      }
      Object.assign(next, {
        confluenceExportEnabled: true,
        confluenceSpaceKey: space.key,
        confluenceSpaceId: String(space.id),
        confluenceSpaceName: String(space.name || space.key),
        confluenceParentId: parent.id,
        confluenceParentType: parent.type,
        confluenceParentTitle: parent.title,
      });
    }
    await kvs.set(`capacity-settings:${projectKey}`, next);
    return { ok: true, settings: next };
  } catch (e) {
    return { error: e.message };
  }
});

// The page "Save to Confluence" should offer to overwrite: the most recent log
// page for this space — either "<name>-Capacity Log" or a timestamped copy.
//  1. the page this app last wrote (remembered in kvs), if it still exists as a
//     current page in the configured space;
//  2. otherwise the newest page in the space whose title is a log title (covers
//     pages created before the app remembered anything);
//  3. otherwise the exact base-title page.
// Returns { page: { id, title, url } | null } or { error }.
async function findLatestLogPage({ projectKey, spaceId, projectName }) {
  const lastKey = `confluence-last-page:${projectKey}`;
  let stored = null;
  try { stored = await kvs.get(lastKey); } catch (_) {}
  if (stored?.id) {
    const cur = await confluenceGet(route`/wiki/api/v2/pages/${stored.id}`, 'Reading the last saved page');
    if (!cur.error && cur.json?.status === 'current' && String(cur.json.spaceId) === String(spaceId)) {
      return { page: { id: String(cur.json.id), title: cur.json.title, url: confluencePageUrl(cur.json) } };
    }
  }

  const recent = await confluenceGet(
    route`/wiki/api/v2/pages?space-id=${spaceId}&status=current&sort=-created-date&limit=100`,
    'Checking for an existing Capacity Log page'
  );
  if (recent.error) return { error: recent.error };
  const hit = (recent.json?.results ?? []).find(p => isLogTitle(p.title, projectName));
  if (hit) {
    const base = recent.json?._links?.base;
    return { page: { id: String(hit.id), title: hit.title, url: base && hit._links?.webui ? `${base}${hit._links.webui}` : null } };
  }

  const title = baseTitle(projectName);
  const exact = await confluenceGet(
    route`/wiki/api/v2/pages?space-id=${spaceId}&title=${title}&status=current&limit=1`,
    'Checking for an existing Capacity Log page'
  );
  if (exact.error) return { error: exact.error };
  const e = exact.json?.results?.[0];
  if (!e) return { page: null };
  const base = exact.json?._links?.base;
  return { page: { id: String(e.id), title: e.title, url: base && e._links?.webui ? `${base}${e._links.webui}` : null } };
}

resolver.define('saveCapacityToConfluence', async ({ payload }) => {
  const { projectKey, snapshot: rawSnapshot, mode } = payload ?? {};
  if (!projectKey || typeof projectKey !== 'string') return { error: 'Missing project key.' };
  try {
    const settings = await getCapacitySettingsFor(projectKey);
    if (!settings.confluenceExportEnabled || !settings.confluenceSpaceId) {
      return { error: 'Save to Confluence is not configured for this space.' };
    }
    const { snapshot, error: vErr } = validateSnapshot(rawSnapshot);
    if (vErr) return { error: vErr };

    const projectName = await getSpaceName(projectKey);
    const generatedAt = new Date().toISOString();
    const body = renderStorage({
      projectKey, projectName,
      boardType: snapshot.periodType === 'iteration' ? 'kanban' : 'scrum',
      baseCapacitySp: settings.baseCapacitySp,
      releaseMappingEnabled: !!settings.releaseMappingEnabled,
      releaseThresholdPct: settings.releaseThresholdPct,
      // Only when Portfolio Planning is actually on for this space (Scrum + Release Mapping).
      portfolio: (settings.portfolioPlanningEnabled && settings.releaseMappingEnabled && snapshot.periodType === 'sprint')
        ? { warnPct: settings.portfolioWarnPct, criticalPct: settings.portfolioCriticalPct, minTolerancePp: settings.portfolioMinTolerancePp }
        : null,
      generatedAt,
    }, snapshot);

    const spaceId = settings.confluenceSpaceId;
    const title = baseTitle(projectName);
    const latest = await findLatestLogPage({ projectKey, spaceId, projectName });
    if (latest.error) return { error: latest.error };
    const existing = latest.page;
    const remember = async (page) => {
      try { await kvs.set(`confluence-last-page:${projectKey}`, { id: page.id, title: page.title, spaceId: String(spaceId) }); } catch (_) {}
    };
    const writeMode = mode === 'overwrite' || mode === 'new' ? mode : 'check';

    if (existing && writeMode === 'check') {
      return { status: 'exists', page: existing };
    }

    if (existing && writeMode === 'overwrite') {
      const cur = await confluenceGet(route`/wiki/api/v2/pages/${existing.id}`, 'Reading the existing page');
      if (cur.error) return { error: cur.error };
      const res = await asUser().requestConfluence(route`/wiki/api/v2/pages/${existing.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          id: String(existing.id), status: 'current', title: existing.title,
          body: { representation: 'storage', value: body },
          version: { number: (cur.json?.version?.number ?? 1) + 1, message: 'Capacity snapshot (TRI Sprint Dashboard Gadgets)' },
        }),
      });
      if (!res.ok) {
        return { error: res.status === 409
          ? 'The page was changed in Confluence while saving. Try again.'
          : confluenceHttpError(res.status, 'Updating the page') };
      }
      const out = await res.json();
      const page = { id: String(out.id), title: existing.title, url: confluencePageUrl(out) || existing.url };
      await remember(page);
      return { status: 'updated', page };
    }

    // Create: no page yet, or the user asked for a new (timestamped) page.
    // The parent was validated when the settings were saved, but it can have been
    // deleted, archived or moved to another space since — check again and say so
    // plainly instead of surfacing Confluence's generic error.
    if (settings.confluenceParentId) {
      const label = `${settings.confluenceParentType || 'page'} "${settings.confluenceParentTitle || settings.confluenceParentId}"`;
      const fix = 'Choose a new parent (or clear it to save at the top of the space) under Project settings → Capacity Planning → Save to Confluence.';
      const chk = await lookupConfluenceParent(settings.confluenceParentId);
      if (chk.notFound || chk.gone) {
        return { error: `The parent ${label} configured for this space no longer exists in Confluence (it was deleted or archived). ${fix}` };
      }
      if (chk.error) return { error: chk.error };
      if (chk.parent.spaceId !== String(spaceId)) {
        return { error: `The parent ${label} configured for this space has moved to a different Confluence space. ${fix}` };
      }
    }
    const newTitle = existing ? timestampedTitle(projectName) : title;
    const createBody = {
      spaceId, status: 'current', title: newTitle,
      body: { representation: 'storage', value: body },
    };
    if (settings.confluenceParentId) createBody.parentId = settings.confluenceParentId;
    const res = await asUser().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(createBody),
    });
    if (!res.ok) {
      return { error: res.status === 400 && existing
        ? `A page titled "${newTitle}" already exists — wait a minute and try again.`
        : confluenceHttpError(res.status, 'Creating the page') };
    }
    const out = await res.json();
    const page = { id: String(out.id), title: newTitle, url: confluencePageUrl(out) };
    await remember(page);
    return { status: 'created', page };
  } catch (e) {
    return { error: e.message };
  }
});

// ── Portfolio Planning: allocations (per release, plus a per-space default) ──
// Stored per space in kvs as
//   portfolio-alloc:<project> = { fields: { [fieldId]: {
//       default:  { alloc, names, updatedAt },                      // optional
//       releases: { [versionId]: { alloc, names, updatedAt } },     // per-release overrides
//   } } }
// Bucketed BY FIELD so changing a space's portfolio field never destroys the
// old field's allocations — they just stop being read, and come back if the
// field is switched back. alloc is { [optionId]: percent }; names is a
// snapshot of every option known at save time so a since-deleted option can
// still be labelled and a newly added one flagged.
//
// A release uses its own override when it has one, otherwise the space default
// (resolveEffectiveAllocation in portfolio.js). "Reset to default" is simply
// deleting the release's override, so the release keeps tracking the default.

async function readPortfolioDoc(projectKey) {
  const doc = await kvs.get(`portfolio-alloc:${projectKey}`);
  return doc && typeof doc === 'object' && doc.fields && typeof doc.fields === 'object' ? doc : { fields: {} };
}

// Shared gate for every allocation read/write: the space must have Portfolio
// Planning on and a field chosen. (Scrum-only is enforced when enabling in
// setCapacitySettings, and re-checked on writes via getPortfolioWriteContext.)
async function getPortfolioSettings(projectKey) {
  const settings = await getCapacitySettingsFor(projectKey);
  if (!settings.portfolioPlanningEnabled) return { error: 'Portfolio Planning is not enabled for this space.' };
  if (!settings.portfolioFieldId) return { error: 'No portfolio category field is selected for this space.' };
  return { settings };
}

// The write-side gate: the read gate plus a Scrum check, returning the current
// field's bucket so callers can modify just their part of it.
async function getPortfolioWriteContext(projectKey) {
  const { settings, error } = await getPortfolioSettings(projectKey);
  if (error) return { error };
  const { boardType, error: btErr } = await getEffectiveBoardType(projectKey, settings);
  if (btErr) return { error: `Couldn't confirm this is a Scrum space: ${btErr}` };
  if (boardType !== 'scrum') return { error: 'Portfolio Planning is only available for Scrum spaces.' };
  const fieldId = settings.portfolioFieldId;
  const doc = await readPortfolioDoc(projectKey);
  return { settings, fieldId, doc, bucket: doc.fields[fieldId] ?? {} };
}

// All of a space's allocations for its CURRENT portfolio field — the per-release
// overrides keyed by version id plus the space default — in one call, which
// feeds every row's allocation bar in the summary table.
resolver.define('getPortfolioAllocations', async ({ payload }) => {
  const { projectKey } = payload ?? {};
  if (!projectKey) return { releases: {}, default: null, error: 'No project key.' };
  try {
    const { settings, error } = await getPortfolioSettings(projectKey);
    if (error) return { releases: {}, default: null, error };
    const doc = await readPortfolioDoc(projectKey);
    const bucket = doc.fields[settings.portfolioFieldId] ?? {};
    return {
      fieldId: settings.portfolioFieldId,
      releases: bucket.releases ?? {},
      default: bucket.default ?? null,
    };
  } catch (e) {
    return { releases: {}, default: null, error: e.message };
  }
});

// Saves one release's own allocation, or with `reset: true` deletes it so the
// release falls back to the space default. `expectedUpdatedAt` is the updatedAt
// the editor loaded (null if the release had no override): if someone else
// saved that release in between, this is refused instead of overwriting them.
// An empty allocation clears the override when there is no default to fall back
// to; when there IS a default it is kept as an explicit "no targets" override
// (otherwise clearing every field would silently snap back to the default).
resolver.define('setPortfolioAllocation', async ({ payload }) => {
  const { projectKey, releaseId, alloc, names, expectedUpdatedAt, reset } = payload ?? {};
  if (!projectKey || !releaseId) return { error: 'Missing project key or release.' };
  try {
    const ctx = await getPortfolioWriteContext(projectKey);
    if (ctx.error) return { error: ctx.error };
    const { fieldId, doc, bucket } = ctx;

    // Only real versions of this space can carry an allocation — keeps stray
    // ids out of storage and catches a release deleted since the page loaded.
    const versions = await fetchProjectVersions(projectKey);
    if (!versions.some(v => v.id === String(releaseId))) return { error: 'That release no longer exists in this space.' };

    const releases = { ...(bucket.releases ?? {}) };
    const current = releases[releaseId] ?? null;
    if (expectedUpdatedAt !== undefined && (current?.updatedAt ?? null) !== (expectedUpdatedAt ?? null)) {
      return { conflict: true, current, error: 'This release\'s allocation was changed by someone else. Reload to see their changes.' };
    }

    let saved = null;
    let total = 0;
    if (reset) {
      delete releases[releaseId];
    } else {
      const checked = validateAllocation(alloc, names);
      if (checked.error) return { error: checked.error };
      total = checked.total;
      if (Object.keys(checked.alloc).length === 0 && !bucket.default) {
        delete releases[releaseId];
      } else {
        saved = { alloc: checked.alloc, names: checked.names, updatedAt: new Date().toISOString() };
        releases[releaseId] = saved;
      }
    }
    doc.fields[fieldId] = { ...bucket, releases };
    await kvs.set(`portfolio-alloc:${projectKey}`, doc);
    return { ok: true, allocation: saved, total };
  } catch (e) {
    return { error: e.message };
  }
});

// Saves (or, with an empty allocation, removes) the space default that every
// release without its own override uses. Same validation and conflict check as
// a per-release save, against the default's own updatedAt.
resolver.define('setPortfolioDefault', async ({ payload }) => {
  const { projectKey, alloc, names, expectedUpdatedAt } = payload ?? {};
  if (!projectKey) return { error: 'No project key.' };
  try {
    const ctx = await getPortfolioWriteContext(projectKey);
    if (ctx.error) return { error: ctx.error };
    const { fieldId, doc, bucket } = ctx;

    const checked = validateAllocation(alloc, names);
    if (checked.error) return { error: checked.error };

    const current = bucket.default ?? null;
    if (expectedUpdatedAt !== undefined && (current?.updatedAt ?? null) !== (expectedUpdatedAt ?? null)) {
      return { conflict: true, current, error: 'The default distribution was changed by someone else. Reload to see their changes.' };
    }

    const next = { ...bucket };
    let saved = null;
    if (Object.keys(checked.alloc).length === 0) {
      delete next.default;
    } else {
      saved = { alloc: checked.alloc, names: checked.names, updatedAt: new Date().toISOString() };
      next.default = saved;
    }
    doc.fields[fieldId] = next;
    await kvs.set(`portfolio-alloc:${projectKey}`, doc);
    return { ok: true, default: saved, total: checked.total };
  } catch (e) {
    return { error: e.message };
  }
});

// ── Portfolio Planning: actuals (story points per category in a release) ─────
// Counts every ticket currently in the release's mapped sprints, deduped by
// issue key, current story points (aggregateActuals in portfolio.js has the
// full counting rules, including the 1-SP default for unestimated tickets).

// A release with only closed sprints is effectively frozen, so it can be cached
// far longer than one with an active/future sprint whose tickets still move.
const PORTFOLIO_CLOSED_CACHE_TTL_MS = 60 * 60 * 1000;

// Every sprint on the space's board (same fetch caps as the Capacity table)
// tagged with its state and the release it's mapped to.
async function fetchMappedScrumSprints(board, projectKey) {
  const [active, future, closed] = await Promise.all([
    fetchSprintsByState(board.id, 'active', 10),
    fetchSprintsByState(board.id, 'future', 20),
    fetchSprintsByState(board.id, 'closed', 'all'),
  ]);
  const overrides = await getCapacityRows(projectKey);
  const tag = (list, state) => list.map(s => ({
    id: s.id, state, startDate: s.startDate, endDate: s.endDate,
    releaseId: overrides[s.id]?.releaseId ?? null, capacitySp: overrides[s.id]?.capacitySp ?? null,
    committedSp: overrides[s.id]?.committedSp ?? null, committedSplit: overrides[s.id]?.committedSplit ?? null,
    // The no-estimate list the portfolio's count is read from (see countNoEstimate).
    committedNoEstimate: overrides[s.id]?.committedNoEstimate ?? null,
  }));
  const all = [...tag(active, 'active'), ...tag(future, 'future'), ...tag(closed, 'closed')];
  // Team Availability's "capacity source" can fill rows with no override.
  return availability.fillAvailabilityCapacity(projectKey, all, await getCapacitySettingsFor(projectKey));
}

// Gate + fetch shared by every Portfolio read (Capacity page and gadget): the
// space must have Portfolio Planning on with a field and a Story Points field,
// and be a Scrum space. Returns the settings and the tagged sprint list.
async function getScrumPortfolioContext(projectKey) {
  const { settings, error } = await getPortfolioSettings(projectKey);
  if (error) return { error };
  if (!settings.spFieldId) return { error: 'No Story Points field is configured for this space.' };

  const { board, error: boardErr } = await getBoardForProject(projectKey);
  if (boardErr) return { error: boardErr };
  const override = settings.boardTypeOverride;
  const boardType = override === 'scrum' || override === 'kanban' ? override : board.type;
  if (boardType !== 'scrum') return { error: 'Portfolio Planning is only available for Scrum spaces.' };

  return { settings, sprints: await fetchMappedScrumSprints(board, projectKey) };
}

function groupSprintsByRelease(sprints) {
  const byRelease = new Map();
  for (const s of sprints) {
    if (!s.releaseId) continue;
    if (!byRelease.has(s.releaseId)) byRelease.set(s.releaseId, []);
    byRelease.get(s.releaseId).push(s);
  }
  return byRelease;
}

// Actuals for one release from the sprints mapped to it (cached; see TTL notes
// above). A release with no mapped sprints is all zeros.
async function computeReleaseActuals(projectKey, settings, releaseId, group, forceRefresh) {
  const { spFieldId, portfolioFieldId: fieldId } = settings;
  if (group.length === 0) {
    return { ...aggregateActuals([], { spFieldId, fieldId }), sprintCount: 0, computedAt: null };
  }
  const sprintKey = group.map(s => s.id).sort((a, b) => a - b).join(',');
  // v2: unestimated tickets now count 0 SP (were 1) — old entries are wrong.
  const cacheKey = `portfolio-actuals-v2:${projectKey}:${fieldId}:${spFieldId}:${releaseId}`;
  const ttl = group.every(s => s.state === 'closed') ? PORTFOLIO_CLOSED_CACHE_TTL_MS : ACTIVE_CACHE_TTL_MS;

  if (!forceRefresh) {
    try {
      const cached = await kvs.get(cacheKey);
      // The sprint set is part of validity: remapping a sprint to/from this
      // release must show up immediately, not after the TTL.
      if (cached && cached.sprintKey === sprintKey && (Date.now() - cached.cachedAt) < ttl) return cached.data;
    } catch (_) {}
  }

  const issues = await fetchPortfolioIssues(projectKey, group.map(s => s.id), spFieldId, fieldId);
  const skipKeys = await findEpicsWithChildren(issues);
  const data = {
    ...aggregateActuals(issues, { spFieldId, fieldId, skipKeys }),
    sprintCount: group.length,
    computedAt: new Date().toISOString(),
  };
  try { await kvs.set(cacheKey, { sprintKey, cachedAt: Date.now(), data }); } catch (_) {}
  return data;
}

async function fetchPortfolioIssues(projectKey, sprintIds, spFieldId, fieldId) {
  // These go into JQL / field lists, so they're validated rather than escaped.
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(projectKey)) throw new Error('Invalid project key.');
  const ids = sprintIds.map(Number);
  if (!ids.length || !ids.every(Number.isInteger)) throw new Error('Invalid sprint ids.');

  const issues = [];
  let nextPageToken;
  while (true) {
    const reqBody = {
      jql: `project = "${projectKey}" AND sprint in (${ids.join(',')})`,
      fields: [spFieldId, fieldId, 'issuetype'],
      maxResults: 100,
    };
    if (nextPageToken) reqBody.nextPageToken = nextPageToken;
    const res = await asUser().requestJira(
      route`/rest/api/3/search/jql`,
      { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(reqBody) }
    );
    if (!res.ok) throw new Error(`Issue search failed (${res.status}).`);
    const body = await res.json();
    const page = body.issues || [];
    issues.push(...page);
    nextPageToken = body.nextPageToken;
    if (!page.length || !nextPageToken) break;
  }
  return issues;
}

// The portfolio-field value of every issue in a sprint, keyed by issue key. Used
// when a sprint's Committed SP is counted, so the committed tickets can be
// bucketed by category without adding the field to the shared burndown
// fetch/cache. Queried by sprint membership (the same `sprint = X` query the
// committed tickets came from) rather than `key in (...)`, which Jira rejects
// outright if any listed issue has since been deleted.
async function fetchSprintCategories(projectKey, sprintId, fieldId) {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(projectKey) || !Number.isInteger(Number(sprintId))) throw new Error('Invalid project or sprint.');
  const byKey = new Map();
  let nextPageToken;
  while (true) {
    const reqBody = { jql: `project = "${projectKey}" AND sprint = ${Number(sprintId)}`, fields: [fieldId], maxResults: 100 };
    if (nextPageToken) reqBody.nextPageToken = nextPageToken;
    const res = await asUser().requestJira(
      route`/rest/api/3/search/jql`,
      { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(reqBody) }
    );
    if (!res.ok) throw new Error(`Category lookup failed (${res.status}).`);
    const body = await res.json();
    const page = body.issues || [];
    for (const issue of page) byKey.set(issue.key, issue.fields?.[fieldId] ?? null);
    nextPageToken = body.nextPageToken;
    if (!page.length || !nextPageToken) break;
  }
  return byKey;
}

// The category split saved alongside a sprint's Committed SP, or null when
// Portfolio Planning isn't set up for the space. `committedKeys` are exactly the
// tickets whose SP went into that committed figure.
async function buildSprintCommittedSplit(projectKey, sprintId, issueData, committedKeys) {
  const settings = await getCapacitySettingsFor(projectKey);
  if (!settings.portfolioPlanningEnabled || !settings.portfolioFieldId) return null;
  const options = await fetchSprintCategories(projectKey, sprintId, settings.portfolioFieldId);
  return buildCommittedSplit(
    committedKeys.map(key => ({
      key,
      sp: issueData[key]?.sp || 0,
      option: options.get(key) ?? null,
    })),
    settings.portfolioFieldId
  );
}

// Which of the fetched Epics have at least one child issue. Those Epics are
// excluded from the totals (their children are counted directly); a childless
// Epic keeps counting with its own estimate. If the child lookup fails the Epic
// is treated as childless, i.e. counted — the safer error for a distribution.
async function findEpicsWithChildren(issues) {
  const epics = issues.filter(isEpicIssue);
  const flags = await Promise.all(epics.map(async (e) => {
    try {
      const res = await asUser().requestJira(
        route`/rest/api/3/search/jql`,
        {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ jql: `parent = ${e.key}`, fields: ['summary'], maxResults: 1 }),
        }
      );
      if (!res.ok) return false;
      return ((await res.json()).issues || []).length > 0;
    } catch (_) {
      return false;
    }
  }));
  return new Set(epics.filter((_, i) => flags[i]).map(e => e.key));
}

// Two ways to measure a release's actuals:
//  'committed' (default) — Capacity's Total Committed, split by category from the
//     breakdown saved with each sprint's "Get SP Count". Reads only stored rows,
//     so it's instant and always agrees with the Capacity table.
//  'current' — the live contents of the mapped sprints right now (one search per
//     release; see computeReleaseActuals).
const normBasis = (b) => (b === 'current' ? 'current' : 'committed');

async function actualsForBasis(basis, projectKey, settings, releaseId, group, forceRefresh) {
  if (basis === 'current') {
    return { ...(await computeReleaseActuals(projectKey, settings, releaseId, group, forceRefresh)), basis };
  }
  return { ...aggregateCommittedSplits(group, settings.portfolioFieldId), computedAt: null, basis };
}

// Actuals for the given releases (or every release that has a mapped sprint
// when `releaseIds` is omitted), one search per release. Releases with no
// mapped sprints come back as zeros so callers don't have to special-case them.
resolver.define('getPortfolioActuals', async ({ payload }) => {
  const { projectKey, releaseIds, forceRefresh } = payload ?? {};
  const basis = normBasis(payload?.basis);
  if (!projectKey) return { releases: {}, error: 'No project key.' };
  try {
    const { settings, sprints, error } = await getScrumPortfolioContext(projectKey);
    if (error) return { releases: {}, error };
    const byRelease = groupSprintsByRelease(sprints);
    // Jira version ids are numeric; anything else is dropped rather than
    // reaching a cache key. Capped so one call can't fan out unboundedly.
    const wanted = Array.isArray(releaseIds) && releaseIds.length
      ? [...new Set(releaseIds.map(String).filter(id => /^\d{1,20}$/.test(id)))].slice(0, 50)
      : [...byRelease.keys()].slice(0, 50);

    const entries = await Promise.all(wanted.map(async (releaseId) => {
      const group = byRelease.get(releaseId) ?? [];
      return [releaseId, {
        ...(await actualsForBasis(basis, projectKey, settings, releaseId, group, forceRefresh)),
        ...(() => {
          const r = rollupForVersion(group.map(s => ({ ...s, releaseId })), { id: releaseId }, settings);
          return { totalCapacity: r.totalCapacity, thresholdCapacity: r.thresholdSp };
        })(),
      }];
    }));

    return { fieldId: settings.portfolioFieldId, releases: Object.fromEntries(entries) };
  } catch (e) {
    return { releases: {}, error: e.message };
  }
});

// ── TRI Portfolio Distribution gadget: data sources ──────────────────────────
// One space's distribution for one release — everything a chart needs (actuals,
// saved allocation, capacity for the cross-space weighting, thresholds) in one
// shape, which is also the shape mergeSpaceDistributions() takes and returns.
async function buildSpaceDistribution({ projectKey, name, settings, sprints, version, allocDoc, basis = 'committed' }) {
  const group = sprints.filter(s => s.releaseId === version.id);
  const actuals = await actualsForBasis(basis, projectKey, settings, version.id, group, false);
  const { allocation: stored, source } = resolveEffectiveAllocation(allocDoc.fields[settings.portfolioFieldId], version.id);
  return {
    projectKey, name,
    releaseId: version.id, releaseName: version.name, releaseDate: version.releaseDate, released: version.released,
    ...(() => {
      const r = rollupForVersion(sprints, version, settings);
      return { totalCapacity: r.totalCapacity, thresholdCapacity: r.thresholdSp };
    })(),
    hasAllocation: !!stored, usesDefault: source === 'default',
    alloc: stored?.alloc ?? {}, names: stored?.names ?? {},
    totalSp: actuals.totalSp, categories: actuals.categories, unassigned: actuals.unassigned,
    unestimatedCount: actuals.unestimatedCount, sprintCount: actuals.sprintCount,
    sprintsMissingSplit: actuals.sprintsMissingSplit || 0, sprintsNotCounted: actuals.sprintsNotCounted || 0, basis,
    thresholds: {
      warnPct: settings.portfolioWarnPct,
      criticalPct: settings.portfolioCriticalPct,
      minTolerancePp: settings.portfolioMinTolerancePp,
    },
  };
}

// "By release": one release (matched by NAME across spaces, like TRI Release
// Capacity, or each space's own soonest-upcoming one when no name is given) for
// every configured space, plus the merged Total. A space that can't be shown
// comes back as an { error } entry rather than failing the whole call.
resolver.define('getPortfolioReleaseDistribution', async ({ payload }) => {
  const { spaces, releaseName, todayISO, previousReleaseCount } = payload ?? {};
  const basis = normBasis(payload?.basis);
  if (!Array.isArray(spaces) || spaces.length === 0) return { results: [], total: null, error: 'No spaces configured.' };

  const results = [];
  for (const space of spaces.slice(0, 20)) {
    const projectKey = space?.projectKey;
    if (!projectKey) { results.push({ projectKey, error: 'Incomplete configuration.' }); continue; }
    try {
      const name = await getSpaceName(projectKey);
      const ctx = await getScrumPortfolioContext(projectKey);
      if (ctx.error) { results.push({ projectKey, name, error: ctx.error }); continue; }

      const versions = await fetchProjectVersions(projectKey);
      const releaseNames = selectReleaseNames(versions, previousReleaseCount, releaseName);
      const version = releaseName ? versions.find(v => v.name === releaseName) : pickAutoVersion(versions, todayISO);
      if (!version) { results.push({ projectKey, name, releaseNames, error: 'No matching release.' }); continue; }

      const allocDoc = await readPortfolioDoc(projectKey);
      const dist = await buildSpaceDistribution({ projectKey, name, settings: ctx.settings, sprints: ctx.sprints, version, allocDoc, basis });
      results.push({ ...dist, releaseNames });
    } catch (e) {
      results.push({ projectKey, error: e.message });
    }
  }

  const ok = results.filter(r => !r.error);
  return { results, total: ok.length ? mergeSpaceDistributions(ok) : null };
});

// "By space": one space's roadmap — an anchor release plus the next upcoming
// ones up to `releaseCount` — one distribution per release (same selection rule
// as TRI Release Capacity's By-release mode).
resolver.define('getPortfolioRoadmapDistribution', async ({ payload }) => {
  const { projectKey, releaseName, releaseCount, todayISO, previousReleaseCount } = payload ?? {};
  const basis = normBasis(payload?.basis);
  if (!projectKey) return { results: [], error: 'No project key.' };
  try {
    const name = await getSpaceName(projectKey);
    const ctx = await getScrumPortfolioContext(projectKey);
    if (ctx.error) return { name, results: [], error: ctx.error };

    const versions = await fetchProjectVersions(projectKey);
    const releaseNames = selectReleaseNames(versions, previousReleaseCount, releaseName);
    const anchor = releaseName ? versions.find(v => v.name === releaseName) : pickAutoVersion(versions, todayISO);
    if (!anchor) return { name, results: [], releaseNames, error: 'No matching release.' };

    const count = Math.min(6, Math.max(1, Number(releaseCount) || 4));
    const roadmap = buildReleaseRoadmap(versions, anchor, count);
    const allocDoc = await readPortfolioDoc(projectKey);
    const results = await Promise.all(roadmap.map(version =>
      buildSpaceDistribution({ projectKey, name, settings: ctx.settings, sprints: ctx.sprints, version, allocDoc, basis })
    ));
    return { name, results, releaseNames };
  } catch (e) {
    return { results: [], error: e.message };
  }
});

// Full, unfiltered version list (released + archived included) — the
// editable Release <select> filters this down to unreleased/unarchived
// client-side, but read-only cells and the Releases summary table need to
// resolve a name for ANY previously-assigned version id, including ones
// that have since shipped or been archived. Shared by getReleaseOptions and
// getReleaseCapacityRollup, which both need this identical list — one just
// returns it, the other resolves a release name/auto-pick to a version id.
async function fetchProjectVersions(projectKey) {
  const res = await asUser().requestJira(
    route`/rest/api/3/project/${projectKey}/versions`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) throw new Error(`Failed to fetch versions: ${res.status}`);
  const data = await res.json();
  return data.map(v => ({
    id: v.id, name: v.name, released: !!v.released, archived: !!v.archived,
    releaseDate: v.releaseDate || null,
  }));
}

resolver.define('getReleaseOptions', async ({ payload }) => {
  const { projectKey } = payload ?? {};
  if (!projectKey) return { versions: [], error: 'No project key.' };
  try {
    return { versions: await fetchProjectVersions(projectKey) };
  } catch (e) {
    return { versions: [], error: e.message };
  }
});

// Soonest-upcoming unreleased version by releaseDate; falls back to the most
// recent past unreleased version if none are upcoming, then to any undated
// unreleased version, else null. `todayISO` is passed in from the browser
// rather than computed here — same reason localTodayISO() exists elsewhere
// in this app: a Forge function's own clock runs in UTC and can lag a full
// calendar day behind the viewer's local "today".
function pickAutoVersion(versions, todayISO) {
  const candidates = versions.filter(v => !v.archived && !v.released);
  const dated = candidates.filter(v => v.releaseDate).sort((a, b) => (a.releaseDate < b.releaseDate ? -1 : 1));
  const upcoming = dated.filter(v => v.releaseDate >= todayISO);
  if (upcoming.length) return upcoming[0];
  if (dated.length) return dated[dated.length - 1];
  const undated = candidates.filter(v => !v.releaseDate);
  return undated[0] || null;
}

// Fetches the one set of rows (sprints for Scrum, iterations for Kanban) a
// project's release rollups are computed from — factored out so a caller
// that needs MANY releases for the SAME project (getReleaseRoadmapRollup)
// fetches this once, not once per release.
async function fetchReleaseMappedRows(projectKey, { utcOffsetMinutes } = {}) {
  const { board, error: boardErr } = await getBoardForProject(projectKey);
  if (boardErr) return { error: boardErr };
  const boardType = await resolveBoardType(board);

  if (boardType === 'kanban') {
    return { rows: await getIterations(projectKey), boardType };
  }
  const [active, future, closed] = await Promise.all([
    fetchSprintsByState(board.id, 'active', 10),
    fetchSprintsByState(board.id, 'future', 20),
    fetchSprintsByState(board.id, 'closed', 'all'),
  ]);
  const overrides = await getCapacityRows(projectKey);
  const stateOf = new Map([...active.map(s => [s.id, 'active']), ...future.map(s => [s.id, 'future']), ...closed.map(s => [s.id, 'closed'])]);
  const rows = [...active, ...future, ...closed].map(s => ({
    id: s.id, name: s.name, startDate: s.startDate, endDate: s.endDate, state: stateOf.get(s.id),
    capacitySp: null, ...(overrides[s.id] || {}),
  }));
  // Team Availability's "capacity source" can fill rows with no override.
  const filled = await availability.fillAvailabilityCapacity(projectKey, rows, await getCapacitySettingsFor(projectKey), utcOffsetMinutes);
  return { rows: filled, boardType };
}

// Names for the Release dropdown: every unreleased release, always, plus only
// the `previousCount` most recently released ones (by releaseDate, newest
// first; undated released ones sort last). `previousCount` null/'all' keeps
// the full history. `keepName` (the currently selected release) is never
// dropped, so a live selection can't vanish from its own dropdown.
function selectReleaseNames(versions, previousCount, keepName) {
  const live = versions.filter(v => !v.archived);
  if (previousCount == null || previousCount === 'all') return live.map(v => v.name);
  const limit = Math.max(0, Number(previousCount) || 0);
  const recentReleased = new Set(
    live.filter(v => v.released)
      .sort((a, b) => (a.releaseDate && b.releaseDate ? (a.releaseDate < b.releaseDate ? 1 : -1) : a.releaseDate ? -1 : b.releaseDate ? 1 : 0))
      .slice(0, limit)
      .map(v => v.name)
  );
  return live.filter(v => !v.released || recentReleased.has(v.name) || v.name === keepName).map(v => v.name);
}

// TRI Release Capacity gadget's "By space" data source — one bar per
// configured space for a single release, matched across spaces by NAME
// (Jira versions are per-project; there's no shared cross-project release
// object). When `releaseName` is omitted, each space independently
// auto-picks its own soonest-upcoming release via pickAutoVersion — a
// per-space rule, so different bars can legitimately show different
// release names in that mode.
resolver.define('getReleaseCapacityRollup', async ({ payload }) => {
  const { spaces, releaseName, todayISO, previousReleaseCount, utcOffsetMinutes } = payload ?? {};
  if (!Array.isArray(spaces) || spaces.length === 0) return { results: [], error: 'No spaces configured.' };

  const results = [];

  for (const space of spaces) {
    const { projectKey } = space ?? {};
    if (!projectKey) { results.push({ projectKey, error: 'Incomplete configuration.' }); continue; }
    try {
      // The View has no other source for a project's display name (unlike
      // Edit, which already has it from getCapacityEnabledProjects) — same
      // getSpaceName() getVelocityData already uses for the same reason,
      // kvs-cached so this is cheap on repeat calls.
      const name = await getSpaceName(projectKey);
      const settings = await getCapacitySettingsFor(projectKey);
      if (!settings.releaseMappingEnabled) {
        results.push({ projectKey, name, error: 'Release Mapping is not enabled for this space.' });
        continue;
      }

      const versions = await fetchProjectVersions(projectKey);
      const releaseNames = selectReleaseNames(versions, previousReleaseCount, releaseName);
      const targetVersion = releaseName
        ? versions.find(v => v.name === releaseName)
        : pickAutoVersion(versions, todayISO);

      if (!targetVersion) {
        results.push({ projectKey, name, releaseId: null, releaseName: null, releaseNames, error: 'No matching release.' });
        continue;
      }

      const { rows, error: rowsErr } = await fetchReleaseMappedRows(projectKey, { utcOffsetMinutes });
      if (rowsErr) { results.push({ projectKey, name, error: rowsErr }); continue; }

      results.push({
        projectKey, name, releaseId: targetVersion.id, releaseName: targetVersion.name,
        releaseNames, ...rollupForVersion(rows, targetVersion, settings),
      });
    } catch (e) {
      results.push({ projectKey, error: e.message });
    }
  }

  return { results };
});

// Ordered roadmap for ONE space: the anchor release first, then enough
// unreleased/unarchived versions after it (by releaseDate, undated ones
// last) to reach `releaseCount` releases TOTAL — the single-space analog of
// getReleaseCapacityRollup's multi-space bar set. `releaseCount` is the
// total number of bars shown, so `releaseCount: 1` means the anchor alone,
// not "the anchor plus 1 more" (an earlier version of this treated the
// count as "future releases in addition to current", which meant setting
// it to 1 always showed 2 bars — fixed). The anchor itself is always
// included regardless of its own released/archived state (a manually-picked
// "current release" could be anything), unlike the candidates that follow it.
function buildReleaseRoadmap(versions, anchorVersion, releaseCount) {
  const dated = versions
    .filter(v => !v.archived && !v.released && v.releaseDate && v.id !== anchorVersion.id)
    .sort((a, b) => (a.releaseDate < b.releaseDate ? -1 : 1));
  const undated = versions.filter(v => !v.archived && !v.released && !v.releaseDate && v.id !== anchorVersion.id);
  const upcoming = [...dated, ...undated].slice(0, Math.max(0, releaseCount - 1));
  return [anchorVersion, ...upcoming];
}

// TRI Release Capacity gadget's "By release" data source — one space's
// roadmap across several releases, reusing the same row fetch for all of
// them (same project, so board/rows only need fetching once).
resolver.define('getReleaseRoadmapRollup', async ({ payload }) => {
  const { projectKey, releaseName, releaseCount, todayISO, utcOffsetMinutes } = payload ?? {};
  if (!projectKey) return { results: [], error: 'No project key.' };
  try {
    const settings = await getCapacitySettingsFor(projectKey);
    if (!settings.releaseMappingEnabled) {
      return { results: [], error: 'Release Mapping is not enabled for this space.' };
    }

    const versions = await fetchProjectVersions(projectKey);
    const releaseNames = versions.filter(v => !v.archived).map(v => v.name);
    // Same anchor-selection rule as getReleaseCapacityRollup, keyed by name
    // (not id) so the same "Current version"/"Default Release" config field
    // and the same live dropdown work unchanged across both modes.
    const anchorVersion = releaseName
      ? versions.find(v => v.name === releaseName)
      : pickAutoVersion(versions, todayISO);

    if (!anchorVersion) return { results: [], releaseNames, error: 'No matching release.' };

    const roadmap = buildReleaseRoadmap(versions, anchorVersion, Math.max(1, Number(releaseCount) || 4));
    const { rows, error: rowsErr } = await fetchReleaseMappedRows(projectKey, { utcOffsetMinutes });
    if (rowsErr) return { results: [], releaseNames, error: rowsErr };

    const results = roadmap.map(v => ({
      releaseId: v.id, releaseName: v.name, releaseDate: v.releaseDate,
      ...rollupForVersion(rows, v, settings),
    }));

    // The View has no other source for this space's display name (it only
    // ever configures a projectKey) — same getSpaceName() reasoning as
    // getReleaseCapacityRollup, so the header can show which space this
    // roadmap belongs to.
    const name = await getSpaceName(projectKey);
    return { name, results, releaseNames };
  } catch (e) {
    return { results: [], error: e.message };
  }
});

resolver.define('getCapacityBoardInfo', async ({ payload }) => {
  const { projectKey } = payload ?? {};
  if (!projectKey) return { error: 'No project key.' };
  const { board, error } = await getBoardForProject(projectKey);
  if (error) return { error };
  const detectedType = board.type === 'kanban' ? 'kanban' : 'scrum';

  let override = 'auto';
  try {
    const settings = await kvs.get(`capacity-settings:${projectKey}`);
    if (CAPACITY_BOARD_TYPE_OVERRIDE_OPTIONS.includes(settings?.boardTypeOverride)) override = settings.boardTypeOverride;
  } catch (_) {}

  const boardType = override === 'auto' ? detectedType : override;
  return { boardId: board.id, boardType, detectedType };
});

// Every status mapped to 'done' or 'other' by Jira's own status category —
// lets Capacity reuse computeScopeFoundation/computeVelocity unchanged (they
// take a statusMapping) without pulling in the other gadgets' custom
// Backlog/Dev/Blocked/Review/Test/Done/Excluded mapping. 'excluded' never
// appears — Capacity has no equivalent concept.
function categoryBasedStatusMapping(categoryMap) {
  const mapping = {};
  for (const [name, cat] of Object.entries(categoryMap)) {
    mapping[name] = cat === 'done' ? 'done' : 'other';
  }
  return mapping;
}

async function getCapacityStatusMapping(projectKey) {
  const { statuses, error } = await fetchProjectStatuses(projectKey);
  if (error) return { error };
  return { statusMapping: categoryBasedStatusMapping(toCategoryMap(statuses)) };
}

// Kanban's Committed calculation used to rely solely on Jira's status
// category — but a status category is fixed by Jira and can't reflect a
// team's actual workflow. A team can have a custom status like "Team
// Estimated" that Jira categorizes as "To Do" but that the team treats as
// already-committed work. `kanbanCommittedStatuses` (a Capacity setting,
// Kanban-only) is an explicit whitelist of status names that overrides the
// category guess entirely once configured. This is the default used until a
// project customizes it — Committed's original spec is "in progress statuses
// at the start of the iteration", so the default is In Progress-category
// (`indeterminate`) only, not Done — a ticket that's been sitting in a
// terminal Done status since long before this iteration has nothing to do
// with it, even though it was presumably "committed" to whatever iteration
// actually finished it. Someone whose workflow genuinely needs a
// Done-categorized status counted (e.g. a "Deployed, pending sign-off" status
// Jira happens to categorize as Done) can still check it explicitly in
// TriCapacitySettingsPage.jsx's checklist.
function defaultCommittedStatusNames(categoryMap) {
  return Object.entries(categoryMap)
    .filter(([, cat]) => cat === 'indeterminate')
    .map(([name]) => name);
}

function jqlQuoteList(values) {
  return values.map(v => `"${String(v).replace(/"/g, '\\"')}"`).join(', ');
}

// ── TRI-Space-Capacity (Scrum): sprint list + Capacity/Committed/Velocity ────
// Sprints are real Jira objects — Committed/Velocity reuse computeScopeFoundation/
// computeVelocity exactly as TRI Burndown/Velocity do, just fed a status-category
// mapping (above) instead of a custom one. Per-row overrides (Capacity/Committed/
// Velocity) are stored in one KVS blob per project, not one key per row, so the
// sprint list only ever needs a single kvs.get to merge them in.

const CAPACITY_CLOSED_SPRINT_CAP = 10;
// "All" is intentionally bounded, not literally unlimited — same known-simplification
// class as this app's other pagination caps (see PROJECT-CONTEXT.md). A project with
// more closed sprints than this just sees its most recent CAPACITY_CLOSED_SPRINT_ALL_CAP.
const CAPACITY_CLOSED_SPRINT_ALL_CAP = 100;
const CAPACITY_CLOSED_LIMIT_OPTIONS = [3, 5, 10, 15];

function resolveClosedLimit(closedLimit) {
  if (closedLimit === 'all') return 'all';
  const n = Number(closedLimit);
  return CAPACITY_CLOSED_LIMIT_OPTIONS.includes(n) ? n : CAPACITY_CLOSED_SPRINT_CAP;
}

async function fetchSprintsByState(boardId, state, limit) {
  if (state === 'closed') {
    const countRes = await asUser().requestJira(
      route`/rest/agile/1.0/board/${boardId}/sprint?state=closed&maxResults=1`,
      { headers: { Accept: 'application/json' } }
    );
    const total = countRes.ok ? (await countRes.json()).total ?? 0 : 0;
    const effectiveLimit = limit === 'all' ? Math.min(total, CAPACITY_CLOSED_SPRINT_ALL_CAP) : limit;
    const startAt = Math.max(0, total - effectiveLimit);
    const res = await asUser().requestJira(
      route`/rest/agile/1.0/board/${boardId}/sprint?state=closed&startAt=${startAt}&maxResults=${effectiveLimit}`,
      { headers: { Accept: 'application/json' } }
    );
    const body = res.ok ? await res.json() : { values: [] };
    return body.values || [];
  }
  const res = await asUser().requestJira(
    route`/rest/agile/1.0/board/${boardId}/sprint?state=${state}&maxResults=${limit}`,
    { headers: { Accept: 'application/json' } }
  );
  const body = res.ok ? await res.json() : { values: [] };
  return body.values || [];
}

async function getCapacityRows(projectKey) {
  try {
    return (await kvs.get(`capacity-rows:${projectKey}`)) || {};
  } catch (_) {
    return {};
  }
}

async function updateCapacityRow(projectKey, sprintId, patch) {
  const rows = await getCapacityRows(projectKey);
  rows[sprintId] = { ...(rows[sprintId] || {}), ...patch };
  await kvs.set(`capacity-rows:${projectKey}`, rows);
  return rows[sprintId];
}

resolver.define('getScrumSprintsForCapacity', async ({ payload }) => {
  const { projectKey, closedLimit } = payload ?? {};
  if (!projectKey) return { sprints: [], error: 'No project key.' };
  try {
    const { board, error } = await getBoardForProject(projectKey);
    if (error) return { sprints: [], error };

    const [active, future, closed] = await Promise.all([
      fetchSprintsByState(board.id, 'active', 10),
      fetchSprintsByState(board.id, 'future', 20),
      fetchSprintsByState(board.id, 'closed', resolveClosedLimit(closedLimit)),
    ]);

    const overrides = await getCapacityRows(projectKey);
    const shape = (s, state) => ({
      id: s.id, name: s.name, state, startDate: s.startDate, endDate: s.endDate,
      completeDate: s.completeDate, goal: s.goal || '',
      capacitySp: null, committedSp: null, committedAt: null, velocitySp: null, velocityAt: null,
      releaseId: null,
      ...(overrides[s.id] || {}),
    });

    const sprints = [
      ...active.map(s => shape(s, 'active')),
      ...future.map(s => shape(s, 'future')),
      ...closed
        .sort((a, b) => Date.parse(b.endDate || b.startDate || 0) - Date.parse(a.endDate || a.startDate || 0))
        .map(s => shape(s, 'closed')),
    ];

    return { sprints, boardId: board.id };
  } catch (e) {
    return { sprints: [], error: e.message };
  }
});

resolver.define('getSprintCommittedSp', async ({ payload }) => {
  const { projectKey, sprintId, spFieldId, forceRefresh } = payload ?? {};
  if (!projectKey || !sprintId || !spFieldId) return { error: 'Missing config.' };
  try {
    // Same two inputs TRI Burndown / Scope Change now use, so the numbers agree:
    // the space's own grace window, and the statuses it has marked as excluded
    // ("Excluded Done Statuses" — e.g. Not Required) which never count as scope.
    const settings = await getCapacitySettingsFor(projectKey);
    const graceHours = Number(settings.graceWindowHours) || 12;
    const excluded = new Set(settings.excludedDoneStatuses || []);

    const sprintRes = await asUser().requestJira(
      route`/rest/agile/1.0/sprint/${sprintId}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!sprintRes.ok) return { error: `Failed to fetch sprint: ${sprintRes.status}` };
    const sprint = await sprintRes.json();

    let committedSp, issueDataForSplit, committedKeys;
    if (sprint.state === 'future') {
      // No grace-window concept yet for a sprint that hasn't started — just
      // sum the SP of whatever's currently assigned to it (minus excluded).
      const { issueData } = await getSprintRawData({ projectKey, sprint, spFieldId, forceRefresh: true });
      committedKeys = Object.keys(issueData).filter(k => !excluded.has(issueData[k].currentStatus));
      committedSp = Math.round(committedKeys.reduce((a, k) => a + (issueData[k].sp || 0), 0) * 10) / 10;
      issueDataForSplit = issueData;
    } else {
      // `forceRefresh` (the Capacity "refresh status" button / Save to Confluence)
      // bypasses the raw-sprint cache, which is otherwise 5 min for active
      // sprints and permanent for closed ones.
      const { issueData } = await getSprintRawData({ projectKey, sprint, spFieldId, forceRefresh: !!forceRefresh });
      const startDate = sprint.startDate?.slice(0, 10);
      if (!startDate) return { error: 'Sprint has no start date yet.' };
      const endDate = actualSprintEnd(sprint)?.slice(0, 10) || startDate;
      const bizDays = getBusinessDays(startDate, endDate);
      if (!bizDays.length) return { error: 'Sprint has no start date yet.' };
      const { statusMapping: categoryMapping, error: mapErr } = await getCapacityStatusMapping(projectKey);
      if (mapErr) return { error: mapErr };
      // Capacity's category mapping has no 'excluded' concept; overlay the
      // space's excluded statuses so computeScopeFoundation treats them exactly
      // as the burndown's own "Excluded (Not Required)" mapping does.
      const statusMapping = { ...categoryMapping };
      for (const name of excluded) statusMapping[name] = 'excluded';
      const { initialScope, initialCommitted } = computeScopeFoundation(sprint, issueData, statusMapping, bizDays, graceHours);
      committedSp = Math.round(initialScope * 10) / 10;
      issueDataForSplit = issueData;
      committedKeys = Object.keys(initialCommitted);
    }

    // Which committed tickets have no estimate — saved with the number (for any
    // space, not only Portfolio ones) so the Release Capacity gadget can flag it.
    const committedNoEstimate = summarizeNoEstimate(
      committedKeys.filter(k => issueDataForSplit[k]?.hasEstimate === false && !issueDataForSplit[k]?.isSubtask)
    );

    // Save the category split with the number, so Portfolio can break Total
    // Committed down by category. A failed lookup must not block the count
    // itself — the row just has no split (shown as Unassigned until recounted).
    let committedSplit = null;
    let splitError;
    try {
      committedSplit = await buildSprintCommittedSplit(projectKey, sprintId, issueDataForSplit, committedKeys);
    } catch (e) {
      splitError = e.message;
    }
    await updateCapacityRow(projectKey, sprintId, { committedSp, committedAt: new Date().toISOString(), committedSplit, committedNoEstimate, committedManual: false });
    return { committedSp, ...(splitError ? { splitError } : {}) };
  } catch (e) {
    return { error: e.message };
  }
});

resolver.define('setSprintCommittedSp', async ({ payload }) => {
  const { projectKey, sprintId, committedSp } = payload ?? {};
  if (!projectKey || !sprintId) return { error: 'Missing config.' };
  try {
    // A hand-typed Committed has no ticket list behind it, so any saved
    // category split would now describe a different number — drop it.
    await updateCapacityRow(projectKey, sprintId, {
      committedSp: committedSp == null ? null : Number(committedSp),
      committedAt: new Date().toISOString(),
      committedSplit: null,
      committedNoEstimate: null,
      // Marks the number as typed, not counted, so a bulk status refresh leaves it alone.
      // Clearing the cell (null) removes the override. "Get SP Count" resets it.
      committedManual: committedSp != null,
    });
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
});

resolver.define('getSprintVelocitySp', async ({ payload }) => {
  const { projectKey, sprintId, spFieldId } = payload ?? {};
  if (!projectKey || !sprintId || !spFieldId) return { error: 'Missing config.' };
  try {
    const sprintRes = await asUser().requestJira(
      route`/rest/agile/1.0/sprint/${sprintId}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!sprintRes.ok) return { error: `Failed to fetch sprint: ${sprintRes.status}` };
    const sprint = await sprintRes.json();
    if (sprint.state === 'future') return { velocitySp: 0 };

    // Always a fresh fetch — this is an explicit "Get Velocity" click, not a
    // page load, and velocity is a point-in-time snapshot: serving a stale
    // cached issue set (e.g. from before a batch of tickets moved to Done
    // just before the sprint closed) would silently under-report it.
    const { issueData } = await getSprintRawData({ projectKey, sprint, spFieldId, forceRefresh: true });
    const { statusMapping, error: mapErr } = await getCapacityStatusMapping(projectKey);
    if (mapErr) return { error: mapErr };
    const settings = await getCapacitySettingsFor(projectKey);
    const velocitySp = computeVelocity(issueData, statusMapping, new Set(settings.excludedDoneStatuses));
    // A manual "Get Velocity" click is an explicit recount: it clears the hand-typed flag.
    await updateCapacityRow(projectKey, sprintId, { velocitySp, velocityAt: new Date().toISOString(), velocityManual: false });
    return { velocitySp };
  } catch (e) {
    return { error: e.message };
  }
});

resolver.define('setSprintVelocitySp', async ({ payload }) => {
  const { projectKey, sprintId, velocitySp } = payload ?? {};
  if (!projectKey || !sprintId) return { error: 'Missing config.' };
  try {
    const sprintRes = await asUser().requestJira(
      route`/rest/agile/1.0/sprint/${sprintId}`,
      { headers: { Accept: 'application/json' } }
    );
    // Server-side re-check rather than trusting the client's idea of sprint
    // state — a manual Velocity edit is only meaningful once a sprint is closed.
    if (sprintRes.ok) {
      const sprint = await sprintRes.json();
      if (sprint.state !== 'closed') return { error: 'Velocity can only be hand-edited once the sprint is closed.' };
    }
    await updateCapacityRow(projectKey, sprintId, {
      velocitySp: velocitySp == null ? null : Number(velocitySp),
      velocityAt: new Date().toISOString(),
      velocityManual: velocitySp != null,
    });
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
});

resolver.define('setSprintCapacityOverride', async ({ payload }) => {
  const { projectKey, sprintId, capacitySp } = payload ?? {};
  if (!projectKey || !sprintId) return { error: 'Missing config.' };
  try {
    await updateCapacityRow(projectKey, sprintId, { capacitySp: capacitySp == null ? null : Number(capacitySp) });
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
});

resolver.define('setSprintReleaseId', async ({ payload }) => {
  const { projectKey, sprintId, releaseId } = payload ?? {};
  if (!projectKey || !sprintId) return { error: 'Missing config.' };
  try {
    await updateCapacityRow(projectKey, sprintId, { releaseId: releaseId || null });
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
});

// Deliberately excludes `name` — requirements limit editing to the sprint's
// Goal ("description" in the requirements' wording; Jira's actual field is
// `goal`) and dates. Uses POST (Jira's *partial* sprint update) rather than
// PUT (full update) specifically so omitting `name` never risks clearing it.
resolver.define('updateSprintGoalAndDates', async ({ payload }) => {
  const { sprintId, goal, startDate, endDate } = payload ?? {};
  if (!sprintId) return { error: 'No sprint id.' };
  const body = { goal: goal ?? '' };
  if (startDate) body.startDate = startDate;
  if (endDate) body.endDate = endDate;
  try {
    const res = await asUser().requestJira(
      route`/rest/agile/1.0/sprint/${sprintId}`,
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    );
    if (!res.ok) {
      const txt = await res.text();
      return { error: `Jira ${res.status}: ${txt}` };
    }
    return { ok: true, sprint: await res.json() };
  } catch (e) {
    return { error: e.message };
  }
});

// ── TRI-Space-Capacity (Kanban): iterations are 100% app-invented date ranges
// with no Jira representation at all — full CRUD lives in @forge/kvs, keyed
// per project. See PROJECT-CONTEXT.md for why (no native Kanban grouping to
// hang a "sprint"-like object off).

async function getIterations(projectKey) {
  try {
    return (await kvs.get(`kanban-iterations:${projectKey}`)) || [];
  } catch (_) {
    return [];
  }
}

async function saveIterations(projectKey, iterations) {
  await kvs.set(`kanban-iterations:${projectKey}`, iterations);
  return iterations;
}

// Shared by saveKanbanIteration and setKanbanIterationStatus — decision:
// BLOCK rather than auto-flip the previously-Active iteration when
// kanbanAllowMultipleActive is off, so the app never silently changes a row
// the user didn't touch.
async function checkSingleActiveIteration(projectKey, iterations, changedId, newStatus) {
  if (newStatus !== 'active') return null;
  let settings = {};
  try { settings = (await kvs.get(`capacity-settings:${projectKey}`)) || {}; } catch (_) {}
  if (settings.kanbanAllowMultipleActive) return null;
  const otherActive = iterations.find(it => it.id !== changedId && it.status === 'active');
  if (!otherActive) return null;
  return `Iteration "${otherActive.name}" is already Active — set it to Future or Completed first.`;
}

resolver.define('getKanbanIterations', async ({ payload }) => {
  const { projectKey } = payload ?? {};
  if (!projectKey) return { iterations: [] };
  return { iterations: await getIterations(projectKey) };
});

resolver.define('saveKanbanIteration', async ({ payload }) => {
  const { projectKey, iteration } = payload ?? {};
  if (!projectKey || !iteration || !iteration.name || !iteration.startDate || !iteration.endDate) {
    return { error: 'Missing project key, iteration name, or dates.' };
  }
  try {
    const iterations = await getIterations(projectKey);
    const isNew = !iteration.id;
    const id = iteration.id || `it-${crypto.randomUUID()}`;

    const blockErr = await checkSingleActiveIteration(projectKey, iterations, id, iteration.status || 'future');
    if (blockErr) return { error: blockErr };

    const existing = iterations.find(it => it.id === id);
    const now = new Date().toISOString();
    const record = {
      id,
      name: iteration.name,
      description: iteration.description || '',
      capacitySp: Number(iteration.capacitySp) || 0,
      startDate: iteration.startDate,
      endDate: iteration.endDate,
      status: iteration.status || 'future',
      labelFilter: iteration.labelFilter || '',
      committedSp: existing?.committedSp ?? null,
      committedAt: existing?.committedAt ?? null,
      committedManual: existing?.committedManual ?? false,
      velocitySp: existing?.velocitySp ?? null,
      velocityAt: existing?.velocityAt ?? null,
      velocityManual: existing?.velocityManual ?? false,
      releaseId: existing?.releaseId ?? null,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    const next = isNew ? [...iterations, record] : iterations.map(it => it.id === id ? record : it);
    await saveIterations(projectKey, next);
    return { iterations: next };
  } catch (e) {
    return { error: e.message };
  }
});

resolver.define('deleteKanbanIteration', async ({ payload }) => {
  const { projectKey, iterationId } = payload ?? {};
  if (!projectKey || !iterationId) return { error: 'Missing config.' };
  try {
    const iterations = await getIterations(projectKey);
    const next = iterations.filter(it => it.id !== iterationId);
    await saveIterations(projectKey, next);
    return { iterations: next };
  } catch (e) {
    return { error: e.message };
  }
});

resolver.define('setKanbanIterationStatus', async ({ payload }) => {
  const { projectKey, iterationId, status } = payload ?? {};
  if (!projectKey || !iterationId || !status) return { error: 'Missing config.' };
  try {
    const iterations = await getIterations(projectKey);
    if (!iterations.some(it => it.id === iterationId)) return { error: 'Iteration not found.' };

    const blockErr = await checkSingleActiveIteration(projectKey, iterations, iterationId, status);
    if (blockErr) return { error: blockErr };

    const next = iterations.map(it => it.id === iterationId ? { ...it, status, updatedAt: new Date().toISOString() } : it);
    await saveIterations(projectKey, next);
    return { iterations: next };
  } catch (e) {
    return { error: e.message };
  }
});

// Mirrors fetchSprintIssues, but bounded by JQL instead of sprint membership
// (Kanban issues have no Sprint field). Fetches `labels` too, for the
// optional per-iteration label filter (applies to both Committed and Velocity).
async function fetchIterationIssues(jql, spFieldId) {
  const fields = ['summary', 'status', 'issuetype', 'parent', 'created', 'labels', spFieldId];
  const allIssues = [];
  let nextPageToken;

  while (true) {
    const reqBody = { jql, fields, expand: 'changelog', maxResults: 100 };
    if (nextPageToken) reqBody.nextPageToken = nextPageToken;

    const searchRes = await asUser().requestJira(
      route`/rest/api/3/search/jql`,
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
      }
    );
    if (!searchRes.ok) {
      const txt = await searchRes.text();
      throw new Error(`Issue search failed (${searchRes.status}): ${txt}`);
    }
    const body = await searchRes.json();
    const issues = body.issues || [];
    allIssues.push(...issues);
    nextPageToken = body.nextPageToken;
    if (!issues.length || !nextPageToken) break;
  }
  return allIssues;
}

// Same trimming as extractRawSprintData, minus the Sprint-changelog parsing —
// no sprintEvents concept for Kanban issues, just status transitions + labels.
async function extractIterationIssueData(issues, spFieldId) {
  const spByKey = await resolveIssueSpValues(issues, spFieldId);
  const issueData = {};
  for (const issue of issues) {
    const transitions = [];
    for (const h of (issue.changelog?.histories || [])) {
      for (const item of (h.items || [])) {
        if (item.field === 'status') {
          transitions.push({ ts: h.created, from: item.fromString, to: item.toString });
        }
      }
    }
    transitions.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
    issueData[issue.key] = {
      sp: spByKey.get(issue.key),
      ...issueTypeAndParent(issue),
      summary: issue.fields?.summary ?? '',
      created: issue.fields?.created ?? null,
      currentStatus: issue.fields?.status?.name ?? null,
      labels: issue.fields?.labels ?? [],
      transitions,
    };
  }
  return issueData;
}

function jqlDateOnly(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

// Committed scan is bounded to issues that were in one of the committed-
// eligible statuses within a window around the cutoff (`status WAS IN (...)
// DURING (...)`, a JQL historical-value operator), not literally the whole
// project and not purely time-windowed — a strictly `updated >=` bound could
// miss an issue that's been sitting untouched in an in-progress status since
// before the window, and a *current* `status IN (...)` bound would miss one
// that was committed at the cutoff but has since moved on (e.g. to Done, or
// back to a real To Do status). `WAS IN` catches both, evaluating the field's
// historical value rather than just its current one.
//
// The `DURING` bound is a required performance fix, not an optional nicety —
// Jira's own guidance is that `WAS`/`CHANGED`-family clauses without a date
// bound force a full changelog scan of every matching issue's entire
// lifetime, which timed out (Forge's 25s function limit) on a real,
// long-running Kanban project. `DURING` narrows that scan to a small window
// instead. The ±2-day pad around the exact cutoff instant isn't about the
// grace window (already baked into `cutoffMs`) — it's slack for the fact that
// Jira evaluates JQL date literals in the site's own configured timezone,
// which can land on a different calendar day than our UTC-computed cutoff.
// This can only ever widen the fetched set (more issues re-checked by the
// precise, hour-accurate `statusAt()` call afterward), never narrow it below
// what's actually needed, so it can't silently drop an eligible issue.
async function getIterationCommittedRawData(projectKey, spFieldId, forceRefresh, committedStatuses, cutoffMs) {
  if (!committedStatuses?.length) return { issueData: {} };
  const cacheKey = `raw-kanban:${projectKey}:${spFieldId}:${cutoffMs}`;
  if (!forceRefresh) {
    try {
      const cached = await kvs.get(cacheKey);
      if (cached && (Date.now() - cached.cachedAt) <= ACTIVE_CACHE_TTL_MS) {
        return { issueData: cached.issueData };
      }
    } catch (_) {}
  }
  const windowStart = jqlDateOnly(cutoffMs - 2 * 86400000);
  const windowEnd = jqlDateOnly(cutoffMs + 2 * 86400000);
  // An issue created after the cutoff didn't exist yet, so it can't have been
  // committed to this iteration — excluding it narrows the candidate set
  // further (fewer irrelevant issues to fetch/expand) on top of the DURING
  // bound above. Bounded by the same padded `windowEnd`, not the exact
  // cutoff, for the same site-timezone-vs-UTC reason as the DURING window;
  // computeIterationCommitted() re-checks the exact `created` timestamp
  // against the precise cutoff afterward, so this can only over-fetch, never
  // wrongly exclude a genuinely-eligible issue.
  const jql = `project = "${projectKey}" AND status WAS IN (${jqlQuoteList(committedStatuses)}) DURING ("${windowStart}", "${windowEnd}") AND created <= "${windowEnd}"`;
  const issues = await fetchIterationIssues(jql, spFieldId);
  const issueData = await extractIterationIssueData(issues, spFieldId);
  try { await kvs.set(cacheKey, { issueData, cachedAt: Date.now() }); } catch (_) {}
  return { issueData };
}

// `committedStatusNames` is the explicit whitelist (custom, or the
// category-based default) — a ticket counts as committed if it was in one of
// these statuses at the grace-window cutoff, regardless of what Jira's status
// category says that status is. An issue created after the cutoff is skipped
// outright — it didn't exist yet, so whatever status `statusAt` reports for
// it (its actual initial status, since its very first transition necessarily
// happened after the cutoff too) reflects mid-iteration scope creep, not
// something that was genuinely committed at the start. `labelFilter` is only
// passed in when the `kanbanCommittedUsesLabelFilter` setting is on (off by
// default) — the caller is responsible for zeroing it out otherwise, since
// unlike Velocity, whether a release-train label should scope "what counts as
// committed" at all is a per-project judgment call, not an obvious yes.
function computeIterationCommitted(issueData, committedStatusNames, cutoffMs, labelFilter) {
  const committedSet = new Set(committedStatusNames);
  let committed = 0;
  for (const issue of Object.values(issueData)) {
    const sp = issue.sp || 0;
    if (!sp) continue;
    if (labelFilter && !(issue.labels || []).includes(labelFilter)) continue;
    if (issue.created && Date.parse(issue.created) > cutoffMs) continue;
    if (committedSet.has(statusAt(issue.transitions, cutoffMs, issue.currentStatus))) committed += sp;
  }
  return Math.round(committed * 10) / 10;
}

// excludedStatuses: same per-project "exclude these Done-category statuses"
// list Scrum's computeVelocity uses (e.g. "Not Required") — a status Jira
// categorizes Done but that isn't genuinely completed work. Skipped when
// looking for the first real Done transition, not just at the current
// status, since velocity here is keyed off when an issue *became* Done.
function computeIterationVelocity(issueData, categoryMap, startMs, endMs, labelFilter, excludedStatuses) {
  let velocity = 0;
  for (const issue of Object.values(issueData)) {
    const sp = issue.sp || 0;
    if (!sp) continue;
    if (labelFilter && !(issue.labels || []).includes(labelFilter)) continue;
    const doneTrans = issue.transitions.find(t => categoryMap[t.to] === 'done' && !excludedStatuses?.has(t.to));
    if (!doneTrans) continue;
    const ts = Date.parse(doneTrans.ts);
    if (ts >= startMs && ts <= endMs) velocity += sp;
  }
  return Math.round(velocity * 10) / 10;
}

resolver.define('getIterationCommittedSp', async ({ payload }) => {
  const { projectKey, iterationId, spFieldId, graceWindowHours } = payload ?? {};
  if (!projectKey || !iterationId || !spFieldId) return { error: 'Missing config.' };
  try {
    const iterations = await getIterations(projectKey);
    const iteration = iterations.find(it => it.id === iterationId);
    if (!iteration) return { error: 'Iteration not found.' };

    const { statuses, error } = await fetchProjectStatuses(projectKey);
    if (error) return { error };
    const categoryMap = toCategoryMap(statuses);

    const settings = await getCapacitySettingsFor(projectKey);
    const committedStatuses = settings.kanbanCommittedStatuses.length
      ? settings.kanbanCommittedStatuses
      : defaultCommittedStatusNames(categoryMap);

    const cutoffMs = graceCutoffMs(iteration.startDate, Number(graceWindowHours) || 12);
    const { issueData } = await getIterationCommittedRawData(projectKey, spFieldId, true, committedStatuses, cutoffMs);
    const labelFilter = settings.kanbanCommittedUsesLabelFilter ? iteration.labelFilter : '';
    const committedSp = computeIterationCommitted(issueData, committedStatuses, cutoffMs, labelFilter);

    const next = iterations.map(it => it.id === iterationId
      ? { ...it, committedSp, committedAt: new Date().toISOString(), committedManual: false } : it);
    await saveIterations(projectKey, next);
    return { committedSp };
  } catch (e) {
    return { error: e.message };
  }
});

resolver.define('setIterationCommittedSp', async ({ payload }) => {
  const { projectKey, iterationId, committedSp } = payload ?? {};
  if (!projectKey || !iterationId) return { error: 'Missing config.' };
  try {
    const iterations = await getIterations(projectKey);
    if (!iterations.some(it => it.id === iterationId)) return { error: 'Iteration not found.' };
    const next = iterations.map(it => it.id === iterationId
      ? { ...it, committedSp: committedSp == null ? null : Number(committedSp), committedAt: new Date().toISOString(), committedManual: committedSp != null }
      : it);
    await saveIterations(projectKey, next);
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
});

resolver.define('getIterationVelocitySp', async ({ payload }) => {
  const { projectKey, iterationId, spFieldId } = payload ?? {};
  if (!projectKey || !iterationId || !spFieldId) return { error: 'Missing config.' };
  try {
    const iterations = await getIterations(projectKey);
    const iteration = iterations.find(it => it.id === iterationId);
    if (!iteration) return { error: 'Iteration not found.' };

    const { statuses, error } = await fetchProjectStatuses(projectKey);
    if (error) return { error };
    const categoryMap = toCategoryMap(statuses);

    // `resolved` (Jira's resolutiondate) is a much closer proxy for "when this
    // issue was actually finished" than `updated` — cross-checked against the
    // real transition timestamp in computeIterationVelocity below, so this JQL
    // bound only needs to be a reasonable pre-filter, not perfectly precise.
    const jql = `project = "${projectKey}" AND statusCategory = Done AND resolved >= "${iteration.startDate}" AND resolved <= "${iteration.endDate}"`;
    const issues = await fetchIterationIssues(jql, spFieldId);
    const issueData = await extractIterationIssueData(issues, spFieldId);

    const startMs = Date.parse(iteration.startDate + 'T00:00:00.000Z');
    const endMs = Date.parse(iteration.endDate + 'T23:59:59.999Z');
    const settings = await getCapacitySettingsFor(projectKey);
    const velocitySp = computeIterationVelocity(
      issueData, categoryMap, startMs, endMs, iteration.labelFilter, new Set(settings.excludedDoneStatuses)
    );

    const next = iterations.map(it => it.id === iterationId
      ? { ...it, velocitySp, velocityAt: new Date().toISOString(), velocityManual: false } : it);
    await saveIterations(projectKey, next);
    return { velocitySp };
  } catch (e) {
    return { error: e.message };
  }
});

resolver.define('setIterationVelocitySp', async ({ payload }) => {
  const { projectKey, iterationId, velocitySp } = payload ?? {};
  if (!projectKey || !iterationId) return { error: 'Missing config.' };
  try {
    const iterations = await getIterations(projectKey);
    const iteration = iterations.find(it => it.id === iterationId);
    if (!iteration) return { error: 'Iteration not found.' };
    if (iteration.status !== 'completed') return { error: 'Velocity can only be hand-edited once the iteration is Completed.' };
    const next = iterations.map(it => it.id === iterationId
      ? { ...it, velocitySp: velocitySp == null ? null : Number(velocitySp), velocityAt: new Date().toISOString(), velocityManual: velocitySp != null }
      : it);
    await saveIterations(projectKey, next);
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
});

resolver.define('setIterationCapacity', async ({ payload }) => {
  const { projectKey, iterationId, capacitySp } = payload ?? {};
  if (!projectKey || !iterationId) return { error: 'Missing config.' };
  try {
    const iterations = await getIterations(projectKey);
    if (!iterations.some(it => it.id === iterationId)) return { error: 'Iteration not found.' };
    const next = iterations.map(it => it.id === iterationId ? { ...it, capacitySp: Number(capacitySp) || 0 } : it);
    await saveIterations(projectKey, next);
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
});

resolver.define('setIterationReleaseId', async ({ payload }) => {
  const { projectKey, iterationId, releaseId } = payload ?? {};
  if (!projectKey || !iterationId) return { error: 'Missing config.' };
  try {
    const iterations = await getIterations(projectKey);
    if (!iterations.some(it => it.id === iterationId)) return { error: 'Iteration not found.' };
    const next = iterations.map(it => it.id === iterationId ? { ...it, releaseId: releaseId || null } : it);
    await saveIterations(projectKey, next);
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
});

// ── TRI-Kanban-Burnup / TRI-Kanban-Rework / TRI-Kanban-Cycle-Time ─────────────
// Three sibling gadgets to TRI Burndown/Rework/Cycle Time, scoped to a Kanban
// iteration instead of a Scrum sprint. They reuse the exact same per-project
// status→phase mapping (DEFAULT_PHASE_MAP/PHASE_OPTIONS on the frontend) as
// the Scrum gadgets — Capacity's own Kanban math deliberately does NOT use
// this mapping (see the comment above CAPACITY_SETTINGS_DEFAULTS), but these
// three gadgets are direct siblings of the Scrum reporting gadgets, not of
// Capacity, so they inherit that mapping instead.

// Mirrors resolveSprint — 'active' mode does a fresh lookup every call (errors
// if zero or more than one iteration is Active, since "Active" only means
// something unambiguous when there's exactly one — same invariant
// checkSingleActiveIteration already enforces on write); 'fixed' pins to a
// specific iteration id.
async function resolveIteration({ projectKey, iterationMode, iterationId }) {
  const iterations = await getIterations(projectKey);
  if (iterationMode === 'active') {
    const actives = iterations.filter(it => it.status === 'active');
    if (!actives.length) return { error: 'No active iteration currently running for this space.' };
    if (actives.length > 1) return { error: 'Multiple active iterations found — pick a specific iteration instead of "Active".' };
    return { iteration: actives[0] };
  }
  const iteration = iterations.find(it => it.id === iterationId);
  if (!iteration) return { error: 'Iteration not found.' };
  return { iteration };
}

// computeReworkData/computeCycleTimeData only ever read .startDate, .name,
// .state, and actualSprintEnd()'s .completeDate/.endDate — a Kanban iteration
// satisfies that shape directly, so this shim lets both run completely unchanged.
function iterationAsSprintShim(iteration) {
  return {
    name: iteration.name,
    state: iteration.status,
    startDate: iteration.startDate,
    endDate: iteration.endDate,
    completeDate: iteration.status === 'completed' ? iteration.endDate : null,
  };
}

function isTrackedPhase(phase) {
  return !!phase && phase !== 'backlog' && phase !== 'excluded';
}

// Genuinely mid-flight phases — unlike isTrackedPhase, this excludes 'done'.
// Used wherever "was this issue actually in progress" matters, as opposed to
// "did this issue reach a meaningful (non-backlog) phase at all".
function isWipPhase(phase) {
  return phase === 'dev' || phase === 'blocked' || phase === 'review' || phase === 'test';
}

// True if the issue was already mid-flight at windowStart, or transitioned
// into a tracked-or-done phase at any point during (windowStart, windowEnd].
// Phase-based port of the reference script's _is_active_during_period
// (jira_kanban_burnup_extract.py) — the per-team hardcoded status sets there
// become statusMapping lookups here. The windowStart check deliberately uses
// isWipPhase, not isTrackedPhase: an issue already Done before the window
// even began isn't "active during the window" just because it got touched
// (a comment, a label) sometime inside it — only a real in-flight phase at
// windowStart, or an actual transition during the window (checked below,
// where reaching 'done' during the window is still correctly counted), makes
// it active.
function isActiveDuringWindow(issue, statusMapping, windowStartMs, windowEndMs) {
  const phaseAtStart = statusMapping[statusAt(issue.transitions, windowStartMs, issue.currentStatus)];
  if (isWipPhase(phaseAtStart)) return true;
  for (const t of issue.transitions) {
    const ts = Date.parse(t.ts);
    if (ts > windowStartMs && ts <= windowEndMs) {
      const phase = statusMapping[t.to];
      if (isTrackedPhase(phase) || phase === 'done') return true;
    }
  }
  return false;
}

// Raw fetch only, shared by all three Kanban reporting gadgets so an
// iteration's issue set is fetched/cached once regardless of how many of them
// are on a dashboard. Merges three JQL queries and caches the UNFILTERED
// union. Classification (isActiveDuringWindow) deliberately isn't baked into
// the cache — it depends on the caller's own statusMapping, which can differ
// between gadget instances pointed at the same iteration, so it's applied
// fresh on every call instead (see filterActiveDuringWindow). All three
// discovery queries are built from the caller's statusMapping purely to widen
// the candidate set, so two differently-configured gadgets sharing this cache
// within the 5-minute TTL could in theory see a slightly different candidate
// superset — same accepted, bounded tradeoff as getIterationCommittedRawData's
// WAS/DURING window.
//
// Query A — touched during the window, excluding backlog statuses (an issue
// merely groomed/commented-on while still To Do/BA Reviewed isn't iteration
// work; if a caller's mapping has no backlog statuses this degrades to the
// original unfiltered clause).
// Query B — currently mid-flight (dev/blocked/review/test, NOT done) for
// long-running issues with no recent field update, bounded by `created` so a
// brand-new in-progress ticket can't leak into a much older iteration's
// report. Excluding `done` here is the actual fix for a real timeout: this
// used to also match every status mapped to 'done', with no time bound at
// all, which on any project with real history fetched (with full changelog
// expand) literally every issue ever closed.
// Query C — reached a done-phase status DURING the window specifically. This
// is what still lets an issue that finished mid-iteration into the result set
// without Query B's unbounded scan — same WAS-IN/DURING performance pattern
// already used by getIterationCommittedRawData (src/index.js above), just
// with CHANGED TO since here it's a single from-anywhere transition rather
// than "was in one of these statuses at some point."
async function getIterationActiveRawData(projectKey, iterationId, spFieldId, startDate, endDate, statusMapping, forceRefresh) {
  // v2: + issueType/parentKey/parentSummary on each issue (Return subtasks).
  const cacheKey = `raw-kanban-active-v2:${projectKey}:${iterationId}:${spFieldId}`;
  if (!forceRefresh) {
    try {
      const cached = await kvs.get(cacheKey);
      if (cached && (Date.now() - cached.cachedAt) <= ACTIVE_CACHE_TTL_MS) {
        return { issueData: cached.issueData, fromCache: true };
      }
    } catch (_) {}
  }

  const windowStartMs = Date.parse(startDate + 'T00:00:00.000Z');
  const windowEndMs = Date.parse(endDate + 'T23:59:59.999Z');
  const paddedStart = jqlDateOnly(windowStartMs - 2 * 86400000);
  const paddedEnd = jqlDateOnly(windowEndMs + 2 * 86400000);

  const statusesForPhase = (pred) => Object.entries(statusMapping)
    .filter(([, phase]) => pred(phase))
    .map(([name]) => name);

  const backlogStatuses = statusesForPhase(phase => phase === 'backlog');
  const wipStatuses = statusesForPhase(isWipPhase);
  const doneStatuses = statusesForPhase(phase => phase === 'done');

  const queries = [
    `project = "${projectKey}" AND updated >= "${paddedStart}" AND updated <= "${paddedEnd}"`
      + (backlogStatuses.length ? ` AND status NOT IN (${jqlQuoteList(backlogStatuses)})` : ''),
  ];
  if (wipStatuses.length) {
    queries.push(`project = "${projectKey}" AND status IN (${jqlQuoteList(wipStatuses)}) AND created <= "${paddedEnd}"`);
  }
  if (doneStatuses.length) {
    queries.push(`project = "${projectKey}" AND status CHANGED TO (${jqlQuoteList(doneStatuses)}) DURING ("${paddedStart}", "${paddedEnd}")`);
  }

  const byKey = new Map();
  const results = await Promise.all(queries.map(jql => fetchIterationIssues(jql, spFieldId)));
  for (const issues of results) {
    for (const issue of issues) byKey.set(issue.key, issue);
  }

  const issueData = await extractIterationIssueData([...byKey.values()], spFieldId);
  try { await kvs.set(cacheKey, { issueData, cachedAt: Date.now() }); } catch (_) {}
  return { issueData, fromCache: false };
}

function filterActiveDuringWindow(issueData, statusMapping, startDate, endDate) {
  const windowStartMs = Date.parse(startDate + 'T00:00:00.000Z');
  const windowEndMs = Date.parse(endDate + 'T23:59:59.999Z');
  const filtered = {};
  for (const [key, issue] of Object.entries(issueData)) {
    if (isActiveDuringWindow(issue, statusMapping, windowStartMs, windowEndMs)) filtered[key] = issue;
  }
  return filtered;
}

resolver.define('getKanbanReworkData', async ({ payload }) => {
  const { projectKey, iterationMode, iterationId, spFieldId, statusMapping, forceRefresh, returnIssueType } = payload ?? {};
  if (!projectKey || !spFieldId || !statusMapping || (iterationMode !== 'active' && !iterationId)) {
    return { error: 'Missing required config.' };
  }

  const resolved = await resolveIteration({ projectKey, iterationMode, iterationId });
  if (resolved.error) return { error: resolved.error };
  const iteration = resolved.iteration;

  let issueData, fromCache;
  try {
    ({ issueData, fromCache } = await getIterationActiveRawData(
      projectKey, iteration.id, spFieldId, iteration.startDate, iteration.endDate, statusMapping, forceRefresh
    ));
  } catch (e) {
    return { error: e.message };
  }
  // Kanban has no sprint membership, so "in the iteration" means "active
  // during its dates". A Return belongs to the iteration via its PARENT (same
  // rule as Scrum): it's included when its parent is in the active set, or —
  // when the parent wasn't fetched at all — when the Return itself was active.
  // Returns that were fetched but aren't active themselves are only pulled in
  // through an active parent; a Return that wasn't fetched in the first place
  // (not touched, not in flight, not finished in the window) is still missed.
  const rawIssueData = issueData;
  issueData = filterActiveDuringWindow(rawIssueData, statusMapping, iteration.startDate, iteration.endDate);
  if (returnIssueType) {
    for (const [key, issue] of Object.entries(rawIssueData)) {
      if (!issueData[key] && isReturnIssue(issue, returnIssueType) && issue.parentKey && issueData[issue.parentKey]) {
        issueData[key] = issue;
      }
    }
  }

  const data = computeReworkData(iterationAsSprintShim(iteration), issueData, statusMapping, returnIssueType);
  if (!data) return { error: 'Could not compute rework events — check iteration dates.' };
  data.spaceName = await getSpaceName(projectKey);

  return { data, fromCache };
});

resolver.define('getKanbanCycleTimeData', async ({ payload }) => {
  const {
    projectKey, iterationMode, iterationId, spFieldId, statusMapping, forceRefresh,
    hoursPerSp, workStartHour, workEndHour, utcOffsetHours,
  } = payload ?? {};
  if (!projectKey || !spFieldId || !statusMapping || (iterationMode !== 'active' && !iterationId)) {
    return { error: 'Missing required config.' };
  }

  const resolved = await resolveIteration({ projectKey, iterationMode, iterationId });
  if (resolved.error) return { error: resolved.error };
  const iteration = resolved.iteration;

  let issueData, fromCache;
  try {
    ({ issueData, fromCache } = await getIterationActiveRawData(
      projectKey, iteration.id, spFieldId, iteration.startDate, iteration.endDate, statusMapping, forceRefresh
    ));
  } catch (e) {
    return { error: e.message };
  }
  issueData = filterActiveDuringWindow(issueData, statusMapping, iteration.startDate, iteration.endDate);

  const numOr = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  const data = computeCycleTimeData(iterationAsSprintShim(iteration), issueData, statusMapping, {
    hoursPerSp:     numOr(hoursPerSp, 4) || 4,
    workStartHour:  numOr(workStartHour, 9),
    workEndHour:    numOr(workEndHour, 17),
    utcOffsetHours: numOr(utcOffsetHours, 10),
  });
  data.spaceName = await getSpaceName(projectKey);

  return { data, fromCache };
});

// Cumulative burn-up for a Kanban iteration — restates the reference script's
// compute_burnup_series() (jira_kanban_burnup_extract.py) against this app's
// own phase vocabulary instead of a hardcoded per-team status set. Every line
// is CUMULATIVE: an item counts toward a line from the day it first reaches
// that phase OR ANY LATER phase and stays counted thereafter, delta'd against
// day 0 so every line starts at 0 ("SP added since period start"), same
// convention as the reference script. The script's "All Work" funnel line is
// computed there but never actually charted (its own dashboard only plots
// Target/Development/Review/Testing), so it's dropped here rather than
// carried as dead data. Target's endpoint is the iteration's own Committed SP
// (already computed by the Capacity tab's "Get SP Count"), not a
// separately-entered "planned SP" — one source of truth, same principle as
// TRI Velocity reading Capacity's saved numbers instead of computing its own.
function computeIterationBurnup(iteration, issueData, statusMapping, committedSp, clientTodayISO) {
  const startDate = iteration.startDate;
  // Resolvers run server-side in UTC, so new Date() here can lag a calendar
  // day behind for sites east of UTC — same fix as computeBurndown's
  // clientTodayISO param: prefer the browser's own local date when supplied.
  const todayISO = clientTodayISO || new Date().toISOString().slice(0, 10);
  const effectiveEnd = todayISO < iteration.endDate ? todayISO : iteration.endDate;
  const bizDays = getBusinessDays(startDate, iteration.endDate);
  if (!bizDays.length) return null;

  const n = bizDays.length;
  const labels = bizDays.map(dayLabel);
  const target = bizDays.map((_, i) => (n > 1 ? Math.round(committedSp * i / (n - 1) * 10) / 10 : committedSp));

  const devPlus    = new Set(['dev', 'review', 'test', 'done']);
  const reviewPlus = new Set(['review', 'test', 'done']);
  const testPlus   = new Set(['test', 'done']);

  const development = [];
  const review = [];
  const testing = [];

  for (const day of bizDays) {
    if (day > effectiveEnd) {
      development.push(null);
      review.push(null);
      testing.push(null);
      continue;
    }
    const eodMs = Date.parse(day + 'T23:59:59.999Z');
    let devSp = 0, reviewSp = 0, testSp = 0;
    for (const issue of Object.values(issueData)) {
      const sp = issue.sp || 0;
      if (!sp) continue;
      const phase = statusMapping[statusAt(issue.transitions, eodMs, issue.currentStatus)];
      if (devPlus.has(phase))    devSp    += sp;
      if (reviewPlus.has(phase)) reviewSp += sp;
      if (testPlus.has(phase))   testSp   += sp;
    }
    development.push(devSp);
    review.push(reviewSp);
    testing.push(testSp);
  }

  // Delta from day-0 baseline so every line starts at 0.
  const baseline = arr => (arr.length && arr[0] != null ? arr[0] : 0);
  const toDelta = (arr, b) => arr.map(v => (v == null ? null : Math.round((v - b) * 10) / 10));
  const developmentDelta = toDelta(development, baseline(development));
  const reviewDelta      = toDelta(review, baseline(review));
  const testingDelta     = toDelta(testing, baseline(testing));

  const lastNonNull = arr => {
    for (let i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return arr[i];
    return 0;
  };

  return {
    labels,
    target,
    development: developmentDelta,
    review: reviewDelta,
    testing: testingDelta,
    committedSp,
    lastDevelopment: lastNonNull(developmentDelta),
    lastReview: lastNonNull(reviewDelta),
    lastTesting: lastNonNull(testingDelta),
    iterationName: iteration.name,
    iterationStatus: iteration.status,
    startDate,
    endDate: iteration.endDate,
  };
}

resolver.define('getKanbanBurnupData', async ({ payload }) => {
  const { projectKey, iterationMode, iterationId, spFieldId, statusMapping, forceRefresh, todayISO } = payload ?? {};
  if (!projectKey || !spFieldId || !statusMapping || (iterationMode !== 'active' && !iterationId)) {
    return { error: 'Missing required config.' };
  }

  const resolved = await resolveIteration({ projectKey, iterationMode, iterationId });
  if (resolved.error) return { error: resolved.error };
  const iteration = resolved.iteration;

  let issueData, fromCache;
  try {
    ({ issueData, fromCache } = await getIterationActiveRawData(
      projectKey, iteration.id, spFieldId, iteration.startDate, iteration.endDate, statusMapping, forceRefresh
    ));
  } catch (e) {
    return { error: e.message };
  }
  issueData = filterActiveDuringWindow(issueData, statusMapping, iteration.startDate, iteration.endDate);

  const data = computeIterationBurnup(iteration, issueData, statusMapping, iteration.committedSp || 0, todayISO);
  if (!data) return { error: 'Could not compute burn-up — check iteration dates.' };
  data.spaceName = await getSpaceName(projectKey);

  return { data, fromCache };
});

// Team Availability resolvers (availabilityResolvers.js). The helpers passed in
// are function declarations above, so they're hoisted and safe to hand over here.
availability.register(resolver, {
  getCapacitySettingsFor, getSpaceName, fetchProjectVersions, pickAutoVersion, fetchReleaseMappedRows,
});

exports.handler = resolver.getDefinitions();
// Weekly scheduled trigger: leave retention + Atlassian personal data reporting.
exports.personalDataReport = availability.personalDataReport;
