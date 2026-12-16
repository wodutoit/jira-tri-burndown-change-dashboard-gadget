'use strict';
// Team Availability — storage, authorization and resolvers. Pure maths lives in
// availability.js; this file does the I/O. Design: docs/TEAM-AVAILABILITY-PLAN.md.
//
// Authorization is enforced HERE for every call (never only in the UI):
//  - read a space's roster/leave: Browse Projects on that space
//  - change roster, roles, minimums, custom days, covers: project admin of that space
//  - change a person's leave/profile: the person themselves (identity from the
//    resolver context, never from the payload) or a project admin of a space they're on
//  - site-wide holiday overrides and the role list: Jira admins
// Personal data: only Atlassian account IDs are stored (no names, emails or
// avatars — those are looked up at read time), leave has no reason/type/notes,
// and the weekly personal-data report erases closed accounts.

const { route, asUser, privacy } = require('@forge/api');
const { kvs, WhereConditions } = require('@forge/kvs');
const crypto = require('crypto');
const A = require('./availability');
const HOLIDAYS = require('./holidays/holidays.json');

const K = {
  person: id => `avail-person:${id}`,
  team: key => `avail-team:${key}`,
  cover: key => `avail-cover:${key}`,
  overrides: region => `avail-holiday-overrides:${region}`,
  custom: key => `avail-custom-days:${key}`,
  roles: 'avail-roles',
  pdr: 'avail-pdr-state',
};
const REGION_CODES = new Set(HOLIDAYS.regions.map(r => r.code));
const PROJECT_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,99}$/;
const ROLE_ID_RE = /^[a-z][a-z0-9-]{0,23}$/;
const MAX_TEAM = 60;
const MAX_PERIODS = 60;
const MAX_VIEW_DAYS = 120;
const MAX_COVER_DAYS = 31;
const MAX_CUSTOM_DAYS = 100;
const MAX_NAME = 100;
const newId = () => crypto.randomUUID();
const nowISO = () => new Date().toISOString();
const cleanText = (s, max = MAX_NAME) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

class AccessError extends Error {}
class InputError extends Error {}

function validKey(projectKey) {
  if (typeof projectKey !== 'string' || !PROJECT_KEY_RE.test(projectKey)) throw new InputError('Invalid project key.');
  return projectKey;
}
function validAccount(id) {
  if (!A.isValidAccountId(id)) throw new InputError('Invalid account.');
  return id;
}

// ── Permissions ───────────────────────────────────────────────────────────────
async function permsFor(projectKey) {
  const q = projectKey
    ? route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS,ADMINISTER`
    : route`/rest/api/3/mypermissions?permissions=ADMINISTER`;
  const res = await asUser().requestJira(q, { headers: { Accept: 'application/json' } });
  if (!res.ok) return { browse: false, admin: false, jiraAdmin: false };
  const p = (await res.json()).permissions || {};
  const jiraAdmin = !!p.ADMINISTER?.havePermission;
  return {
    browse: !!p.BROWSE_PROJECTS?.havePermission,
    admin: !!p.ADMINISTER_PROJECTS?.havePermission || (jiraAdmin && !!p.BROWSE_PROJECTS?.havePermission),
    jiraAdmin,
  };
}
async function requireBrowse(projectKey) {
  const p = await permsFor(projectKey);
  if (!p.browse) throw new AccessError("You don't have access to this space.");
  return p;
}
async function requireAdmin(projectKey) {
  const p = await permsFor(projectKey);
  if (!p.admin) throw new AccessError('Only project admins of this space can do that.');
  return p;
}
async function requireJiraAdmin() {
  const p = await permsFor(null);
  if (!p.jiraAdmin) throw new AccessError('Only Jira admins can do that.');
  return p;
}

// ── Storage helpers ───────────────────────────────────────────────────────────
async function loadTeam(projectKey) {
  const t = (await kvs.get(K.team(projectKey))) || {};
  return { members: Array.isArray(t.members) ? t.members : [], roleMinimums: t.roleMinimums || {}, baselineFte: t.baselineFte ?? null, baselineSetAt: t.baselineSetAt ?? null };
}
async function saveTeam(projectKey, team) {
  await kvs.set(K.team(projectKey), { ...team, updatedAt: nowISO() });
}
function emptyPerson(accountId) {
  return { accountId, region: null, workDays: [...A.DEFAULT_WORK_DAYS], canCover: [], leave: [], covers: [], teams: [], updatedAt: nowISO() };
}
async function loadPerson(accountId) {
  const p = await kvs.get(K.person(accountId));
  return p ? { ...emptyPerson(accountId), ...p } : null;
}
async function savePerson(person) {
  person.updatedAt = nowISO();
  person.leave = A.pruneOldLeave(person.leave, person.updatedAt.slice(0, 10));
  await kvs.set(K.person(person.accountId), person);
}
async function loadPersons(ids) {
  const vals = await Promise.all(ids.map(id => kvs.get(K.person(id))));
  return Object.fromEntries(ids.map((id, i) => [id, vals[i] ? { ...emptyPerson(id), ...vals[i] } : emptyPerson(id)]));
}
async function loadCovers(projectKey) { return (await kvs.get(K.cover(projectKey))) || []; }
async function loadCustomDays(projectKey) { return (await kvs.get(K.custom(projectKey))) || []; }
async function loadRoles() {
  const r = await kvs.get(K.roles);
  return Array.isArray(r) && r.length ? r : A.DEFAULT_ROLES;
}
async function holidayIndexFor(regions) {
  const list = [...new Set(regions.filter(r => REGION_CODES.has(r)))];
  const vals = await Promise.all(list.map(r => kvs.get(K.overrides(r))));
  const overrides = Object.fromEntries(list.map((r, i) => [r, vals[i] || {}]));
  return A.buildHolidayIndex(HOLIDAYS, overrides);
}
async function displayNames(ids) {
  const unique = [...new Set(ids)].filter(A.isValidAccountId).slice(0, 200);
  if (!unique.length) return {};
  const params = new URLSearchParams();
  unique.forEach(id => params.append('accountId', id));
  params.set('maxResults', '200');
  try {
    const res = await asUser().requestJira(route`/rest/api/3/user/bulk?${params}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return {};
    const body = await res.json();
    return Object.fromEntries((body.values || []).map(u => [u.accountId, { displayName: u.displayName || 'Unknown user', active: u.active !== false }]));
  } catch (_) {
    return {};
  }
}

// Everything computeTeamPeriod needs for one space, loaded once.
async function loadTeamContext(projectKey) {
  const team = await loadTeam(projectKey);
  const persons = await loadPersons(team.members.map(m => m.accountId));
  const [coversIn, customDays] = await Promise.all([loadCovers(projectKey), loadCustomDays(projectKey)]);
  const holidays = await holidayIndexFor(Object.values(persons).map(p => p.region));
  return { team, persons, coversIn, customDays, holidays };
}
function computeWith(ctx, projectKey, start, end, baseSp) {
  return A.computeTeamPeriod({
    projectKey, start, end, members: ctx.team.members, persons: ctx.persons, holidays: ctx.holidays,
    customDays: ctx.customDays, coversIn: ctx.coversIn, roleMinimums: ctx.team.roleMinimums,
    baseSp, baselineFte: ctx.team.baselineFte,
  });
}
function gapCounts(result) {
  const out = {};
  for (const g of result.gaps) out[g.role] = (out[g.role] || 0) + 1;
  return out;
}
function periodSummary(result) {
  return {
    factor: result.totals.factor, available: result.totals.A, maximum: result.totals.M,
    lostLeave: result.totals.L, lostHolidays: result.totals.H,
    suggestedSp: result.suggestedSp, gaps: gapCounts(result),
  };
}
function validPeriod(p) {
  return p && A.isISODate(p.start) && A.isISODate(p.end) && p.end >= p.start && A.daysBetween(p.start, p.end) < MAX_VIEW_DAYS;
}

// Applies "capacity source = availability" for Scrum rows with no capacity
// override, so every server-side reader (TRI Velocity, Release Capacity,
// Portfolio) sees the same effective capacity as the Capacity table. Rows need
// startDate/endDate. Returns rows unchanged when the setting is off or the
// space has no team.
async function fillAvailabilityCapacity(projectKey, rows, settings, utcOffsetMinutes) {
  if (settings?.availabilityCapacitySource !== 'availability') return rows;
  const needs = rows.filter(r => (r.capacitySp === null || r.capacitySp === undefined || r.capacitySp === '') && r.startDate && r.endDate);
  if (!needs.length) return rows;
  const ctx = await loadTeamContext(projectKey);
  if (!ctx.team.members.length) return rows;
  const toDate = ts => (utcOffsetMinutes === undefined || utcOffsetMinutes === null ? String(ts).slice(0, 10) : A.localDateOf(ts, utcOffsetMinutes));
  const filled = new Map();
  for (const r of needs) {
    const start = toDate(r.startDate), end = toDate(r.endDate);
    if (!validPeriod({ start, end })) continue;
    const sug = computeWith(ctx, projectKey, start, end, settings.baseCapacitySp).suggestedSp;
    if (sug !== null) filled.set(r.id, sug);
  }
  return rows.map(r => (filled.has(r.id) ? { ...r, capacitySp: filled.get(r.id), capacityFromAvailability: true } : r));
}

// Removes a person from one team, their covers involving that team, and the
// whole record when they're on no team any more.
async function detachFromTeam(projectKey, accountId) {
  const team = await loadTeam(projectKey);
  team.members = team.members.filter(m => m.accountId !== accountId);
  await saveTeam(projectKey, team);
  const covers = await loadCovers(projectKey);
  const keep = covers.filter(c => c.coverAccountId !== accountId);
  if (keep.length !== covers.length) await kvs.set(K.cover(projectKey), keep);
  const person = await loadPerson(accountId);
  if (!person) return;
  person.teams = (person.teams || []).filter(k => k !== projectKey);
  person.covers = (person.covers || []).filter(c => c.projectKey !== projectKey);
  if (!person.teams.length) await erasePerson(accountId, person);
  else await savePerson(person);
}

async function erasePerson(accountId, known) {
  const person = known || (await loadPerson(accountId));
  if (person) {
    for (const key of person.teams || []) {
      const team = await loadTeam(key);
      if (team.members.some(m => m.accountId === accountId)) {
        team.members = team.members.filter(m => m.accountId !== accountId);
        await saveTeam(key, team);
      }
    }
    const coverKeys = new Set([...(person.teams || []), ...(person.covers || []).map(c => c.projectKey)]);
    for (const key of coverKeys) {
      const covers = await loadCovers(key);
      const keep = covers.filter(c => c.coverAccountId !== accountId);
      if (keep.length !== covers.length) await kvs.set(K.cover(key), keep);
    }
  }
  await kvs.delete(K.person(accountId));
}

async function memberOf(projectKey, accountId) {
  const team = await loadTeam(projectKey);
  return team.members.find(m => m.accountId === accountId) || null;
}

// Leave/profile edits: the person themselves, or an admin of this space when
// the person is on its team.
async function requireCanEditPerson(projectKey, accountId, context) {
  const member = await memberOf(projectKey, accountId);
  if (!member) throw new InputError('That person is not on this team.');
  if (context?.accountId && context.accountId === accountId) {
    await requireBrowse(projectKey);
    return member;
  }
  await requireAdmin(projectKey);
  return member;
}

// ── Resolver registration ─────────────────────────────────────────────────────
function register(resolver, deps) {
  const define = (name, fn) => resolver.define(name, async ({ payload, context }) => {
    try {
      return await fn(payload ?? {}, context ?? {});
    } catch (e) {
      if (e instanceof AccessError || e instanceof InputError) return { error: e.message };
      const ref = newId().slice(0, 8);
      console.error(`[availability] ${name} failed (ref ${ref}): ${e?.message}`);
      return { error: `Something went wrong (ref ${ref}). Try again.` };
    }
  });

  // Roster, regions, roles, permissions and the caller's identity in one call.
  define('getAvailabilityMeta', async ({ projectKey }, context) => {
    validKey(projectKey);
    const perms = await requireBrowse(projectKey);
    const [team, roles, customDays, settings] = await Promise.all([
      loadTeam(projectKey), loadRoles(), loadCustomDays(projectKey), deps.getCapacitySettingsFor(projectKey),
    ]);
    const persons = await loadPersons(team.members.map(m => m.accountId));
    const names = await displayNames(team.members.map(m => m.accountId));
    const today = nowISO().slice(0, 10);
    const lastYear = Math.max(...HOLIDAYS.years);
    const monthsLeft = (lastYear - Number(today.slice(0, 4))) * 12 + (12 - Number(today.slice(5, 7)));
    return {
      perms,
      // The caller's own account (from the Forge context), so the UI knows which row they can edit.
      me: context.accountId || null,
      regions: HOLIDAYS.regions.map(r => ({ code: r.code, label: r.label })),
      roles,
      holidayData: { version: HOLIDAYS.version, years: HOLIDAYS.years, monthsLeft },
      team: {
        members: team.members.map(m => ({
          ...m,
          displayName: names[m.accountId]?.displayName || 'Unknown user',
          inactive: names[m.accountId] ? !names[m.accountId].active : false,
          region: persons[m.accountId].region,
          workDays: persons[m.accountId].workDays,
          canCover: persons[m.accountId].canCover || [],
        })),
        roleMinimums: team.roleMinimums,
        baselineFte: team.baselineFte,
        baselineSetAt: team.baselineSetAt,
        fteNow: A.teamFte(team.members, persons, today),
      },
      customDays,
      capacitySource: settings.availabilityCapacitySource || 'manual',
    };
  });

  // Sprint/iteration grid: per-person day states, totals, roles, coverage.
  define('getTeamAvailability', async ({ projectKey, start, end, baseSp }) => {
    validKey(projectKey);
    if (!validPeriod({ start, end })) throw new InputError(`Choose a date range of up to ${MAX_VIEW_DAYS} days.`);
    const perms = await requireBrowse(projectKey);
    const ctx = await loadTeamContext(projectKey);
    const r = computeWith(ctx, projectKey, start, end, Number.isFinite(Number(baseSp)) ? Number(baseSp) : null);
    const externalIds = ctx.coversIn.filter(c => !ctx.persons[c.coverAccountId]).map(c => c.coverAccountId);
    const names = await displayNames([...ctx.team.members.map(m => m.accountId), ...externalIds]);
    return {
      perms,
      dates: r.dates, bizDays: r.bizDays,
      rows: r.rows.map(row => ({ ...row, displayName: names[row.accountId]?.displayName || 'Unknown user' })),
      totals: r.totals, fteNow: r.fteNow, baselineFte: r.baselineFte, suggestedSp: r.suggestedSp,
      byRole: r.byRole, coverage: r.coverage, gaps: r.gaps,
      covers: ctx.coversIn
        .filter(c => c.start <= end && c.end >= start)
        .map(c => ({ ...c, displayName: names[c.coverAccountId]?.displayName || 'Unknown user' })),
    };
  });

  // Per-period summary for the Sprints/Iterations table and the release view.
  define('getAvailabilitySummary', async ({ projectKey, periods, baseSp, includePeople }) => {
    validKey(projectKey);
    if (!Array.isArray(periods)) throw new InputError('No periods.');
    await requireBrowse(projectKey);
    const ctx = await loadTeamContext(projectKey);
    if (!ctx.team.members.length) return { enabled: false, results: {} };
    const base = Number.isFinite(Number(baseSp)) ? Number(baseSp) : null;
    const results = {};
    for (const p of periods.slice(0, MAX_PERIODS)) {
      if (!validPeriod(p) || p.id === undefined || p.id === null) continue;
      const r = computeWith(ctx, projectKey, p.start, p.end, base);
      results[p.id] = periodSummary(r);
      if (includePeople) {
        results[p.id].people = Object.fromEntries(r.rows.map(row => [row.accountId, row.stats]));
        results[p.id].byRole = r.byRole;
      }
    }
    let names = {};
    if (includePeople) names = await displayNames(ctx.team.members.map(m => m.accountId));
    return {
      enabled: true, results,
      members: includePeople ? ctx.team.members.map(m => ({ accountId: m.accountId, role: m.role, allocationPct: m.allocationPct, displayName: names[m.accountId]?.displayName || 'Unknown user' })) : undefined,
    };
  });

  define('searchAvailabilityUsers', async ({ projectKey, query }) => {
    validKey(projectKey);
    await requireAdmin(projectKey);
    const q = cleanText(query, 60);
    if (q.length < 2) return { users: [] };
    const params = new URLSearchParams({ query: q, maxResults: '20' });
    let res = await asUser().requestJira(route`/rest/api/3/user/search?${params}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      const p2 = new URLSearchParams({ query: q, project: projectKey, maxResults: '20' });
      res = await asUser().requestJira(route`/rest/api/3/user/assignable/search?${p2}`, { headers: { Accept: 'application/json' } });
    }
    if (!res.ok) return { users: [], error: `Couldn't search users (Jira ${res.status}).` };
    const list = await res.json();
    return {
      users: (Array.isArray(list) ? list : [])
        .filter(u => u.accountType === 'atlassian' && u.active !== false && A.isValidAccountId(u.accountId))
        .map(u => ({ accountId: u.accountId, displayName: u.displayName || 'Unknown user' })),
    };
  });

  define('saveTeamMember', async (p, context) => {
    const projectKey = validKey(p.projectKey);
    const accountId = validAccount(p.accountId);
    await requireAdmin(projectKey);
    const roles = await loadRoles();
    if (!roles.some(r => r.id === p.role)) throw new InputError('Choose a role.');
    if (p.region && !REGION_CODES.has(p.region)) throw new InputError('Choose a home region from the list.');
    if (p.from && !A.isISODate(p.from)) throw new InputError('On-team "from" must be a date.');
    if (p.to && !A.isISODate(p.to)) throw new InputError('On-team "to" must be a date.');
    if (p.from && p.to && p.to < p.from) throw new InputError('On-team "to" must be after "from".');
    const team = await loadTeam(projectKey);
    const existing = team.members.find(m => m.accountId === accountId);
    if (!existing && team.members.length >= MAX_TEAM) throw new InputError(`A team can have at most ${MAX_TEAM} people.`);
    const member = {
      accountId, role: p.role, allocationPct: A.clampAllocation(p.allocationPct ?? 100),
      from: p.from || null, to: p.to || null,
    };
    team.members = existing ? team.members.map(m => (m.accountId === accountId ? member : m)) : [...team.members, member];
    await saveTeam(projectKey, team);
    const person = (await loadPerson(accountId)) || emptyPerson(accountId);
    if (p.region !== undefined) person.region = p.region || null;
    if (p.workDays !== undefined) person.workDays = A.normalizeWorkDays(p.workDays);
    if (p.canCover !== undefined) person.canCover = (Array.isArray(p.canCover) ? p.canCover : []).filter(r => roles.some(x => x.id === r));
    person.teams = [...new Set([...(person.teams || []), projectKey])];
    await savePerson(person);
    return { ok: true, member };
  });

  define('updatePersonProfile', async (p, context) => {
    const projectKey = validKey(p.projectKey);
    const accountId = validAccount(p.accountId);
    await requireCanEditPerson(projectKey, accountId, context);
    const roles = await loadRoles();
    if (p.region && !REGION_CODES.has(p.region)) throw new InputError('Choose a home region from the list.');
    const person = (await loadPerson(accountId)) || emptyPerson(accountId);
    if (p.region !== undefined) person.region = p.region || null;
    if (p.workDays !== undefined) person.workDays = A.normalizeWorkDays(p.workDays);
    if (p.canCover !== undefined) person.canCover = (Array.isArray(p.canCover) ? p.canCover : []).filter(r => roles.some(x => x.id === r));
    person.teams = [...new Set([...(person.teams || []), projectKey])];
    await savePerson(person);
    return { ok: true };
  });

  define('removeTeamMember', async (p) => {
    const projectKey = validKey(p.projectKey);
    const accountId = validAccount(p.accountId);
    await requireAdmin(projectKey);
    await detachFromTeam(projectKey, accountId);
    return { ok: true };
  });

  define('setRoleMinimums', async (p) => {
    const projectKey = validKey(p.projectKey);
    await requireAdmin(projectKey);
    const roles = await loadRoles();
    const minimums = {};
    for (const [role, v] of Object.entries(p.minimums || {})) {
      const n = Number(v);
      if (!roles.some(r => r.id === role)) continue;
      if (Number.isFinite(n) && n > 0) minimums[role] = Math.min(20, Math.round(n * 2) / 2);
    }
    const team = await loadTeam(projectKey);
    team.roleMinimums = minimums;
    await saveTeam(projectKey, team);
    return { ok: true, roleMinimums: minimums };
  });

  // Records today's team FTE as the baseline Base Capacity was set against.
  define('setBaselineFte', async (p) => {
    const projectKey = validKey(p.projectKey);
    await requireAdmin(projectKey);
    const today = A.isISODate(p.todayISO) ? p.todayISO : nowISO().slice(0, 10);
    const team = await loadTeam(projectKey);
    const persons = await loadPersons(team.members.map(m => m.accountId));
    const clear = p.clear === true;
    team.baselineFte = clear ? null : Math.round(A.teamFte(team.members, persons, today) * 100) / 100;
    team.baselineSetAt = clear ? null : today;
    await saveTeam(projectKey, team);
    return { ok: true, baselineFte: team.baselineFte, baselineSetAt: team.baselineSetAt };
  });

  // ── Leave ──
  define('getPersonLeave', async (p) => {
    const projectKey = validKey(p.projectKey);
    const accountId = validAccount(p.accountId);
    await requireBrowse(projectKey);
    if (!(await memberOf(projectKey, accountId))) throw new InputError('That person is not on this team.');
    const person = await loadPerson(accountId);
    return { leave: (person?.leave || []).slice().sort((a, b) => (a.start < b.start ? -1 : 1)) };
  });

  // Every team member's leave blocks with their working-day cost, for the
  // People view's leave list. Same visibility as the Sprint grid (Browse
  // Projects): the grid already shows these days to anyone who can browse.
  define('getTeamLeave', async (p) => {
    const projectKey = validKey(p.projectKey);
    await requireBrowse(projectKey);
    const ctx = await loadTeamContext(projectKey);
    const today = A.isISODate(p.todayISO) ? p.todayISO : nowISO().slice(0, 10);
    const byPerson = {};
    for (const m of ctx.team.members) {
      const person = ctx.persons[m.accountId];
      if (!person) { byPerson[m.accountId] = []; continue; }
      byPerson[m.accountId] = A.pruneOldLeave(person.leave || [], today)
        .slice().sort((a, b) => (a.start < b.start ? -1 : 1))
        .map(b => ({
          id: b.id, start: b.start, end: b.end, startHalf: !!b.startHalf, endHalf: !!b.endHalf,
          counted: A.previewLeave({ person, block: b, holidays: ctx.holidays, customDays: ctx.customDays }).counted,
        }));
    }
    return { byPerson };
  });

  define('previewLeaveBlock', async (p, context) => {
    const projectKey = validKey(p.projectKey);
    const accountId = validAccount(p.accountId);
    await requireCanEditPerson(projectKey, accountId, context);
    const { block, error } = A.normalizeLeaveBlock(p.block);
    if (error) throw new InputError(error);
    const ctx = await loadTeamContext(projectKey);
    const person = ctx.persons[accountId];
    const preview = A.previewLeave({ person, block, holidays: ctx.holidays, customDays: ctx.customDays });
    // New coverage gaps this leave would create (only within a 120-day window).
    let newGaps = [];
    if (A.daysBetween(block.start, block.end) < MAX_VIEW_DAYS) {
      const before = computeWith(ctx, projectKey, block.start, block.end, null);
      const withLeave = { ...ctx, persons: { ...ctx.persons, [accountId]: { ...person, leave: [...(person.leave || []).filter(b => b.id !== p.block.id), { id: 'preview', ...block }] } } };
      const after = computeWith(withLeave, projectKey, block.start, block.end, null);
      const had = new Set(before.gaps.map(g => `${g.role}|${g.date}`));
      newGaps = after.gaps.filter(g => !had.has(`${g.role}|${g.date}`));
    }
    return { ...preview, newGaps };
  });

  define('saveLeaveBlock', async (p, context) => {
    const projectKey = validKey(p.projectKey);
    const accountId = validAccount(p.accountId);
    await requireCanEditPerson(projectKey, accountId, context);
    const { block, error } = A.normalizeLeaveBlock(p.block);
    if (error) throw new InputError(error);
    const person = (await loadPerson(accountId)) || emptyPerson(accountId);
    const id = typeof p.block?.id === 'string' && person.leave.some(b => b.id === p.block.id) ? p.block.id : newId();
    person.leave = A.mergeBlocks([...person.leave.filter(b => b.id !== id), { id, ...block }]);
    if (person.leave.length > 500) throw new InputError('Too many leave entries for one person.');
    await savePerson(person);
    return { ok: true };
  });

  define('deleteLeaveBlock', async (p, context) => {
    const projectKey = validKey(p.projectKey);
    const accountId = validAccount(p.accountId);
    await requireCanEditPerson(projectKey, accountId, context);
    const person = await loadPerson(accountId);
    if (!person) return { ok: true };
    person.leave = person.leave.filter(b => b.id !== p.blockId);
    await savePerson(person);
    return { ok: true };
  });

  // Grid clicks/drags: set individual days to 0 / 0.5 / 1.
  define('setLeaveDays', async (p, context) => {
    const projectKey = validKey(p.projectKey);
    const accountId = validAccount(p.accountId);
    await requireCanEditPerson(projectKey, accountId, context);
    const changes = (Array.isArray(p.changes) ? p.changes : [])
      .filter(c => A.isISODate(c?.date) && [0, 0.5, 1].includes(c?.value))
      .slice(0, 62);
    if (!changes.length) return { ok: true };
    const person = (await loadPerson(accountId)) || emptyPerson(accountId);
    const previous = person.leave;
    person.leave = A.applyDayChanges(person.leave, changes, newId);
    await savePerson(person);
    return { ok: true, undo: previous };
  });

  // Undo for a grid change: restores the exact previous blocks.
  define('restoreLeave', async (p, context) => {
    const projectKey = validKey(p.projectKey);
    const accountId = validAccount(p.accountId);
    await requireCanEditPerson(projectKey, accountId, context);
    const blocks = (Array.isArray(p.leave) ? p.leave : []).slice(0, 500).map(b => {
      const { block } = A.normalizeLeaveBlock(b);
      return block ? { id: typeof b.id === 'string' ? b.id.slice(0, 64) : newId(), ...block } : null;
    }).filter(Boolean);
    const person = (await loadPerson(accountId)) || emptyPerson(accountId);
    person.leave = blocks;
    await savePerson(person);
    return { ok: true };
  });

  // ── Cover ──
  define('getCoverCandidates', async (p) => {
    const projectKey = validKey(p.projectKey);
    await requireAdmin(projectKey);
    if (!A.isISODate(p.date)) throw new InputError('Invalid date.');
    const role = String(p.role || '');
    const date = p.date;
    const ctx = await loadTeamContext(projectKey);
    const here = computeWith(ctx, projectKey, date, date, null);
    const names = {};
    const candidates = [];
    for (const row of here.rows) {
      const m = ctx.team.members.find(x => x.accountId === row.accountId);
      if (m.role === role || !(ctx.persons[row.accountId].canCover || []).includes(role)) continue;
      candidates.push({ accountId: row.accountId, projectKey, sameTeam: true, role: m.role, state: row.states[date].s });
    }
    // People with this role on other teams the viewer can browse.
    let cursor; const otherKeys = [];
    do {
      let q = kvs.query().where('key', WhereConditions.beginsWith('avail-team:')).limit(100);
      if (cursor) q = q.cursor(cursor);
      const page = await q.getMany();
      for (const r of page.results) {
        const key = r.key.slice('avail-team:'.length);
        if (key !== projectKey && (r.value?.members || []).some(m => m.role === role)) otherKeys.push(key);
      }
      cursor = page.nextCursor;
    } while (cursor && otherKeys.length < 50);
    for (const key of otherKeys.slice(0, 25)) {
      const perms = await permsFor(key);
      if (!perms.browse) continue;
      const octx = await loadTeamContext(key);
      const res = computeWith(octx, key, date, date, null);
      for (const row of res.rows) {
        const m = octx.team.members.find(x => x.accountId === row.accountId);
        if (m.role !== role || ctx.persons[row.accountId]) continue;
        candidates.push({ accountId: row.accountId, projectKey: key, sameTeam: false, role: m.role, state: row.states[date].s });
      }
    }
    Object.assign(names, await displayNames(candidates.map(c => c.accountId)));
    const spaceNames = {};
    for (const key of new Set(candidates.map(c => c.projectKey))) spaceNames[key] = await deps.getSpaceName(key).catch(() => key);
    return {
      candidates: candidates.map(c => ({ ...c, displayName: names[c.accountId]?.displayName || 'Unknown user', spaceName: spaceNames[c.projectKey] || c.projectKey })),
    };
  });

  define('saveCover', async (p) => {
    const projectKey = validKey(p.projectKey);
    const coverAccountId = validAccount(p.coverAccountId);
    await requireAdmin(projectKey);
    const roles = await loadRoles();
    if (!roles.some(r => r.id === p.role)) throw new InputError('Unknown role.');
    const start = p.start, end = p.end || p.start;
    if (!A.isISODate(start) || !A.isISODate(end) || end < start || A.daysBetween(start, end) >= MAX_COVER_DAYS) {
      throw new InputError(`Cover must be a date range of up to ${MAX_COVER_DAYS} days.`);
    }
    const sameTeam = !!(await memberOf(projectKey, coverAccountId));
    let fromProjectKey = null;
    if (!sameTeam) {
      fromProjectKey = validKey(p.fromProjectKey);
      if (!(await memberOf(fromProjectKey, coverAccountId))) throw new InputError('That person is not on the team you picked them from.');
      const perms = await permsFor(fromProjectKey);
      if (!perms.browse) throw new AccessError("You don't have access to that person's space.");
    }
    const cover = { id: newId(), role: p.role, start, end, coverAccountId, fromProjectKey, status: sameTeam ? 'confirmed' : 'proposed', updatedAt: nowISO() };
    const covers = await loadCovers(projectKey);
    // One cover per role per day: replace any overlapping cover for the same role.
    const keep = covers.filter(c => !(c.role === cover.role && c.start <= end && c.end >= start));
    const removed = covers.filter(c => !keep.includes(c));
    await kvs.set(K.cover(projectKey), [...keep, cover]);
    for (const old of removed) await removeCoverMirror(old.coverAccountId, old.id);
    const person = (await loadPerson(coverAccountId)) || emptyPerson(coverAccountId);
    person.covers = [...(person.covers || []), { id: cover.id, projectKey, fromProjectKey, role: cover.role, start, end, status: cover.status }];
    await savePerson(person);
    return { ok: true, cover };
  });

  async function removeCoverMirror(accountId, coverId) {
    const person = await loadPerson(accountId);
    if (!person) return;
    const before = (person.covers || []).length;
    person.covers = (person.covers || []).filter(c => c.id !== coverId);
    if (person.covers.length !== before) await savePerson(person);
  }

  define('deleteCover', async (p) => {
    const projectKey = validKey(p.projectKey);
    await requireAdmin(projectKey);
    const covers = await loadCovers(projectKey);
    const target = covers.find(c => c.id === p.coverId);
    if (!target) return { ok: true };
    await kvs.set(K.cover(projectKey), covers.filter(c => c.id !== p.coverId));
    await removeCoverMirror(target.coverAccountId, target.id);
    return { ok: true };
  });

  // Cover requests involving people on this team (incoming proposals to answer,
  // and confirmed cover they're giving other teams).
  define('getCoverRequests', async (p) => {
    const projectKey = validKey(p.projectKey);
    const perms = await requireBrowse(projectKey);
    const team = await loadTeam(projectKey);
    const persons = await loadPersons(team.members.map(m => m.accountId));
    const out = [];
    for (const m of team.members) {
      for (const c of persons[m.accountId].covers || []) {
        if (c.projectKey === projectKey || c.fromProjectKey !== projectKey) continue;
        out.push({ ...c, accountId: m.accountId });
      }
    }
    const names = await displayNames(out.map(o => o.accountId));
    const spaceNames = {};
    for (const key of new Set(out.map(o => o.projectKey))) spaceNames[key] = await deps.getSpaceName(key).catch(() => key);
    return {
      canRespondAll: perms.admin,
      requests: out.map(o => ({ ...o, displayName: names[o.accountId]?.displayName || 'Unknown user', spaceName: spaceNames[o.projectKey] || o.projectKey })),
    };
  });

  // The coverer, or an admin of the coverer's space, accepts or declines.
  define('respondCover', async (p, context) => {
    const projectKey = validKey(p.projectKey); // the coverer's own space
    const coveredKey = validKey(p.coveredProjectKey);
    const accountId = validAccount(p.accountId);
    await requireCanEditPerson(projectKey, accountId, context);
    const covers = await loadCovers(coveredKey);
    const target = covers.find(c => c.id === p.coverId && c.coverAccountId === accountId);
    if (!target) throw new InputError('That cover request no longer exists.');
    // Only the team the person is borrowed FROM can answer — otherwise an admin
    // could add the person to their own roster and approve their own request.
    if (!target.fromProjectKey || target.fromProjectKey !== projectKey) {
      throw new AccessError("Only the person, or a project admin of the team they'd be borrowed from, can answer this request.");
    }
    if (p.accept) {
      target.status = 'confirmed';
      target.updatedAt = nowISO();
      await kvs.set(K.cover(coveredKey), covers);
      const person = await loadPerson(accountId);
      if (person) {
        person.covers = (person.covers || []).map(c => (c.id === target.id ? { ...c, status: 'confirmed' } : c));
        await savePerson(person);
      }
    } else {
      await kvs.set(K.cover(coveredKey), covers.filter(c => c.id !== target.id));
      await removeCoverMirror(accountId, target.id);
    }
    return { ok: true };
  });

  // ── Holidays ──
  // Years an admin can view and correct: the bundled years, plus the current
  // year if it comes earlier and the year after the bundled data ends, so a
  // missed holiday can be added before the next data update.
  const calendarYears = () => {
    const first = Math.min(Number(nowISO().slice(0, 4)), HOLIDAYS.years[0]);
    const last = Math.max(...HOLIDAYS.years) + 1;
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
  };

  define('getHolidayCalendar', async (p) => {
    if (!REGION_CODES.has(p.region)) throw new InputError('Unknown region.');
    const year = Number(p.year);
    if (!calendarYears().includes(year)) throw new InputError('Year not covered by the holiday data.');
    const overrides = (await kvs.get(K.overrides(p.region))) || {};
    const idx = A.buildHolidayIndex(HOLIDAYS, { [p.region]: overrides });
    const perms = await permsFor(null);
    return {
      holidays: [...idx.list(p.region, year), ...A.hiddenBundled(HOLIDAYS, p.region, { [p.region]: overrides }, year)]
        .sort((a, b) => (a.date < b.date ? -1 : 1)),
      canEdit: perms.jiraAdmin,
      regions: HOLIDAYS.regions.map(r => ({ code: r.code, label: r.label })),
      years: calendarYears(), dataYears: HOLIDAYS.years, version: HOLIDAYS.version, source: HOLIDAYS.source,
    };
  });

  define('setHolidayOverride', async (p) => {
    await requireJiraAdmin();
    if (!REGION_CODES.has(p.region)) throw new InputError('Unknown region.');
    if (!A.isISODate(p.date)) throw new InputError('Invalid date.');
    if (!calendarYears().includes(Number(p.date.slice(0, 4)))) throw new InputError('Year not covered by the holiday data.');
    if (p.action === 'add' && !A.isWeekday(p.date)) throw new InputError('Weekend dates never affect availability, so there is no need to add them.');
    const o = (await kvs.get(K.overrides(p.region))) || { added: [], hidden: [] };
    o.added = (o.added || []).filter(a => a.date !== p.date);
    o.hidden = (o.hidden || []).filter(d => d !== p.date);
    if (p.action === 'add') {
      const name = cleanText(p.name);
      if (!name) throw new InputError('Give the holiday a name.');
      o.added.push({ date: p.date, name });
    } else if (p.action === 'hide') {
      o.hidden.push(p.date);
    } else if (p.action !== 'reset') {
      throw new InputError('Unknown action.');
    }
    if (o.added.length > 200 || o.hidden.length > 200) throw new InputError('Too many overrides for one region.');
    await kvs.set(K.overrides(p.region), o);
    return { ok: true };
  });

  define('setCustomDays', async (p) => {
    const projectKey = validKey(p.projectKey);
    await requireAdmin(projectKey);
    const days = (Array.isArray(p.days) ? p.days : [])
      .filter(d => A.isISODate(d?.date))
      .map(d => ({ date: d.date, name: cleanText(d.name) || 'Non-working day' }));
    if (days.length > MAX_CUSTOM_DAYS) throw new InputError(`At most ${MAX_CUSTOM_DAYS} custom days.`);
    const unique = [...new Map(days.map(d => [d.date, d])).values()].sort((a, b) => (a.date < b.date ? -1 : 1));
    await kvs.set(K.custom(projectKey), unique);
    return { ok: true, days: unique };
  });

  define('setAvailabilityRoles', async (p) => {
    await requireJiraAdmin();
    const roles = (Array.isArray(p.roles) ? p.roles : [])
      .map(r => ({ id: String(r?.id || '').toLowerCase(), name: cleanText(r?.name, 40) }))
      .filter(r => ROLE_ID_RE.test(r.id) && r.name);
    if (!roles.length || roles.length > 20) throw new InputError('Provide 1–20 roles.');
    await kvs.set(K.roles, [...new Map(roles.map(r => [r.id, r])).values()]);
    return { ok: true };
  });

  // ── Dashboard gadget (TRI Team Availability) ──
  // Timeframe rules:
  //  - Scrum (and any non-Kanban) spaces show the sprints mapped to the chosen
  //    release (or each space's auto-picked next release) — Release Mapping required.
  //  - Kanban spaces follow the Scrum spaces' timeframe when there are any: every
  //    iteration overlapping the earliest-to-latest mapped sprint dates.
  //  - With only Kanban spaces, they show their active and future iterations, or
  //    the iterations mapped to the chosen release if the space maps releases.
  define('getTeamAvailabilityRollup', async (p) => {
    const spaces = (Array.isArray(p.spaces) ? p.spaces : []).slice(0, 20);
    if (!spaces.length) return { results: [], error: 'No spaces configured.' };
    const todayISO = A.isISODate(p.todayISO) ? p.todayISO : nowISO().slice(0, 10);
    const off = Number.isFinite(Number(p.utcOffsetMinutes)) ? Number(p.utcOffsetMinutes) : 0;
    const withPeople = p.showNames !== false;
    const releaseNames = new Set();
    const results = new Array(spaces.length);
    const fail = (i, projectKey, e, name) => {
      if (e instanceof InputError || e instanceof AccessError) results[i] = { projectKey, name, error: e.message };
      else { console.error(`[availability] rollup ${projectKey}: ${e?.message}`); results[i] = { projectKey, name, error: "Couldn't load this space." }; }
    };

    // Pass 1: access, settings and rows for every space.
    const loaded = [];
    for (let i = 0; i < spaces.length; i++) {
      const projectKey = spaces[i]?.projectKey;
      try {
        validKey(projectKey);
        const perms = await permsFor(projectKey);
        if (!perms.browse) { results[i] = { projectKey, error: "You don't have access to this space." }; continue; }
        const name = await deps.getSpaceName(projectKey);
        const settings = await deps.getCapacitySettingsFor(projectKey);
        const { rows, boardType, error } = await deps.fetchReleaseMappedRows(projectKey);
        if (error) { results[i] = { projectKey, name, error }; continue; }
        const kanban = boardType === 'kanban';
        if (!kanban && !settings.releaseMappingEnabled) { results[i] = { projectKey, name, error: 'Release Mapping is not enabled for this space.' }; continue; }
        let versions = [];
        if (settings.releaseMappingEnabled) {
          versions = await deps.fetchProjectVersions(projectKey);
          versions.filter(v => !v.archived).forEach(v => releaseNames.add(v.name));
        }
        loaded.push({ i, projectKey, name, settings, rows: rows || [], boardType: kanban ? 'kanban' : (boardType || 'scrum'), kanban, versions });
      } catch (e) { fail(i, projectKey, e); }
    }

    const periodOf = (r) => {
      const start = A.localDateOf(r.startDate, off), end = A.localDateOf(r.endDate, off);
      if (!validPeriod({ start, end })) return null;
      return { r, start, end };
    };
    const build = async (sp, picked, extra) => {
      const ctx = await loadTeamContext(sp.projectKey);
      const periods = picked.map(({ r, start, end }) => {
        const res = computeWith(ctx, sp.projectKey, start, end, sp.settings.baseCapacitySp);
        const gapRoles = {};
        res.gaps.forEach(g => { (gapRoles[g.date] = gapRoles[g.date] || []).push(g.role); });
        return {
          id: String(r.id), name: r.name || String(r.id), start, end, state: r.state || r.status || null,
          ...periodSummary(res),
          // For each working day: team availability, roles below their minimum,
          // how many of each role are available, and whether anyone is working.
          // Counts only — no personal data.
          days: Object.fromEntries(Object.entries(res.daily).map(([d, v]) => {
            const have = {};
            let working = false;
            Object.entries(res.coverage).forEach(([role, byDay]) => { if (byDay[d]) { have[role] = byDay[d].have; if (byDay[d].working) working = true; } });
            return [d, { ...v, gaps: gapRoles[d] || [], have, working }];
          })),
          people: withPeople ? Object.fromEntries(res.rows.map(row => [row.accountId, {
            lost: row.stats.lv + row.stats.hol, max: row.stats.max, avail: row.stats.avail,
            // Day states only (same detail as the Sprint grid); no other team's key.
            states: Object.fromEntries(Object.entries(row.states).map(([d, st]) => [d,
              st.s === 'ph' ? { s: 'ph', name: st.name } : st.s === 'cov' ? { s: 'cov', role: st.role } : { s: st.s }])),
          }])) : undefined,
        };
      }).sort((a, b) => (a.start < b.start ? -1 : 1));
      const names = withPeople ? await displayNames(ctx.team.members.map(m => m.accountId)) : {};
      const roleCounts = {};
      ctx.team.members.forEach(m => { roleCounts[m.role] = (roleCounts[m.role] || 0) + 1; });
      results[sp.i] = {
        projectKey: sp.projectKey, name: sp.name, boardType: sp.boardType, ...extra,
        teamSize: ctx.team.members.length, roleCounts, roleMinimums: ctx.team.roleMinimums, periods,
        // Names are only returned for spaces the viewer can browse (checked
        // above), and not at all when the gadget is set to totals only.
        people: withPeople ? ctx.team.members.map(m => ({ accountId: m.accountId, role: m.role, allocationPct: A.clampAllocation(m.allocationPct), displayName: names[m.accountId]?.displayName || 'Unknown user' })) : undefined,
      };
    };

    // Pass 2: release-based spaces set the timeframe.
    let windowStart = null, windowEnd = null;
    for (const sp of loaded.filter(x => !x.kanban)) {
      try {
        const target = p.releaseName ? sp.versions.find(v => v.name === p.releaseName) : deps.pickAutoVersion(sp.versions, todayISO);
        if (!target) { results[sp.i] = { projectKey: sp.projectKey, name: sp.name, error: 'No matching release.' }; continue; }
        const picked = sp.rows.filter(r => r.releaseId === target.id && r.startDate && r.endDate).map(periodOf).filter(Boolean);
        picked.forEach(x => {
          if (!windowStart || x.start < windowStart) windowStart = x.start;
          if (!windowEnd || x.end > windowEnd) windowEnd = x.end;
        });
        await build(sp, picked, { releaseName: target.name, releaseDate: target.releaseDate, timeframe: 'release' });
      } catch (e) { fail(sp.i, sp.projectKey, e, sp.name); }
    }

    // Pass 3: Kanban spaces follow that timeframe, or show active + future iterations.
    const mode = windowStart ? 'release' : 'iterations';
    for (const sp of loaded.filter(x => x.kanban)) {
      try {
        const all = sp.rows.filter(r => r.startDate && r.endDate).map(periodOf).filter(Boolean);
        let picked, extra;
        if (mode === 'release') {
          picked = all.filter(x => x.start <= windowEnd && x.end >= windowStart);
          extra = { timeframe: 'overlap' };
        } else {
          const target = p.releaseName && sp.settings.releaseMappingEnabled ? sp.versions.find(v => v.name === p.releaseName) : null;
          if (target) {
            picked = all.filter(x => x.r.releaseId === target.id);
            extra = { timeframe: 'release', releaseName: target.name, releaseDate: target.releaseDate };
          } else {
            picked = all.filter(x => x.r.status === 'active' || x.r.status === 'future');
            extra = { timeframe: 'active-future' };
          }
        }
        await build(sp, picked, extra);
      } catch (e) { fail(sp.i, sp.projectKey, e, sp.name); }
    }

    return {
      results: results.filter(Boolean),
      releaseNames: [...releaseNames].sort(),
      timeframe: { mode, start: windowStart, end: windowEnd, hasScrum: loaded.some(x => !x.kanban) },
      roles: await loadRoles(),
    };
  });
}

// ── Weekly scheduled trigger: retention + Atlassian personal data reporting ──
async function personalDataReport() {
  const people = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith('avail-person:')).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const r of page.results) people.push(r.value ? { ...emptyPerson(r.key.slice('avail-person:'.length)), ...r.value } : null);
    cursor = page.nextCursor;
  } while (cursor);

  const today = nowISO().slice(0, 10);
  const cutoff = A.addMonths(today, -A.RETENTION_MONTHS);
  let pruned = 0;
  for (const person of people.filter(Boolean)) {
    const leave = A.pruneOldLeave(person.leave, today);
    const covers = (person.covers || []).filter(c => c.end >= cutoff);
    if (leave.length !== person.leave.length || covers.length !== (person.covers || []).length) {
      person.leave = leave;
      person.covers = covers;
      await kvs.set(K.person(person.accountId), person); // keep updatedAt: no new personal data
      pruned++;
    }
  }

  const accounts = people.filter(p => p && A.isValidAccountId(p.accountId))
    .map(p => ({ accountId: p.accountId, updatedAt: p.updatedAt || nowISO() }));
  let updates = [];
  try {
    updates = await privacy.reportPersonalData(accounts);
  } catch (e) {
    // 429/5xx: try again next week (the trigger is weekly, matching Atlassian's default cycle).
    console.error(`[availability] personal data report failed: ${e?.status || e?.message}`);
    await kvs.set(K.pdr, { lastRunAt: nowISO(), reported: 0, erased: 0, pruned, error: String(e?.status || 'failed') });
    return;
  }
  let erased = 0;
  for (const u of updates || []) {
    if (u.status === 'closed' && A.isValidAccountId(u.accountId)) {
      await erasePerson(u.accountId);
      erased++;
    }
    // 'updated': nothing to refresh — no profile data is stored.
  }
  await kvs.set(K.pdr, { lastRunAt: nowISO(), reported: accounts.length, erased, pruned });
}

module.exports = { register, personalDataReport, fillAvailabilityCapacity, erasePerson };
