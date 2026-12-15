'use strict';
// Team Availability — pure calculation module (no I/O). Every date here is a
// date-only 'YYYY-MM-DD' string and all date maths is done on UTC midnights
// built from the string's own components, so no local time zone can shift a
// day (see bugs #3 and #8 in .claude/PROJECT-CONTEXT.md). Unit-tested in
// availability.test.js.

const DAY_MS = 864e5;
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 400;
const LEAVE_RANGE_MAX_DAYS = 366;
const DEFAULT_WORK_DAYS = [1, 2, 3, 4, 5];
const RETENTION_MONTHS = 18;
// States that mean "working for this team today" (cov = working, but covering another role).
const WORKING = new Set(['av', 'half', 'cov']);

const DEFAULT_ROLES = [
  { id: 'dev', name: 'Developer' },
  { id: 'qa', name: 'QA' },
  { id: 'ba', name: 'Business analyst' },
  { id: 'design', name: 'Designer' },
  { id: 'lead', name: 'Tech lead' },
];

function isISODate(s) {
  if (typeof s !== 'string' || !ISO_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
function toMs(iso) { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); }
function fromMs(ms) { return new Date(ms).toISOString().slice(0, 10); }
function addDays(iso, n) { return fromMs(toMs(iso) + n * DAY_MS); }
function dow(iso) { return new Date(toMs(iso)).getUTCDay(); }
function daysBetween(a, b) { return Math.round((toMs(b) - toMs(a)) / DAY_MS); }
function dateRange(start, end, max = MAX_RANGE_DAYS) {
  if (!isISODate(start) || !isISODate(end) || end < start) return [];
  const n = Math.min(daysBetween(start, end), max - 1);
  const out = [];
  for (let i = 0; i <= n; i++) out.push(addDays(start, i));
  return out;
}
const isWeekday = (iso) => { const w = dow(iso); return w >= 1 && w <= 5; };

// Local calendar date of a Jira timestamp, given the viewer's UTC offset in
// minutes east of UTC (= -Date#getTimezoneOffset()). A value that is already
// date-only (Kanban iterations) passes through unchanged.
function localDateOf(ts, utcOffsetMinutes = 0) {
  if (!ts) return null;
  if (typeof ts === 'string' && ISO_RE.test(ts)) return ts;
  const ms = Date.parse(ts);
  if (!Number.isFinite(ms)) return null;
  const off = Number.isFinite(Number(utcOffsetMinutes)) ? Math.max(-840, Math.min(840, Number(utcOffsetMinutes))) : 0;
  return fromMs(ms + off * 60000);
}

function addMonths(iso, months) {
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return fromMs(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d, last)));
}

// ── Validation ────────────────────────────────────────────────────────────────
function isValidAccountId(id) {
  return typeof id === 'string' && id !== 'unknown' && /^[A-Za-z0-9:_-]{6,128}$/.test(id);
}
function clampAllocation(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 100;
  return Math.max(0, Math.min(100, Math.round(n)));
}
function normalizeWorkDays(v) {
  if (!Array.isArray(v)) return [...DEFAULT_WORK_DAYS];
  const set = [...new Set(v.map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 5))].sort();
  return set.length ? set : [...DEFAULT_WORK_DAYS];
}

// Returns { block } or { error }. `id` is assigned by the caller.
function normalizeLeaveBlock(b) {
  if (!b || typeof b !== 'object') return { error: 'Missing leave.' };
  const { start, end } = b;
  if (!isISODate(start) || !isISODate(end)) return { error: 'Leave dates must be YYYY-MM-DD.' };
  if (end < start) return { error: 'Leave must end on or after its start date.' };
  if (daysBetween(start, end) + 1 > LEAVE_RANGE_MAX_DAYS) return { error: `Leave blocks can be at most ${LEAVE_RANGE_MAX_DAYS} days.` };
  return { block: { start, end, startHalf: !!b.startHalf, endHalf: start === end ? false : !!b.endHalf } };
}

// ── Leave blocks ──────────────────────────────────────────────────────────────
// Block: { id, start, end, startHalf, endHalf }. A single-day block with
// startHalf is a half day. Map date -> 1 (away) | 0.5 (half day).
function leaveMap(blocks) {
  const map = new Map();
  for (const b of blocks || []) {
    const days = dateRange(b.start, b.end, LEAVE_RANGE_MAX_DAYS);
    days.forEach((d, i) => {
      let v = 1;
      if (i === 0 && b.startHalf) v = 0.5;
      if (i === days.length - 1 && i > 0 && b.endHalf) v = 0.5;
      map.set(d, Math.max(map.get(d) || 0, v));
    });
  }
  return map;
}

// Sets single days to 0 (available), 0.5 or 1, splitting any block that
// covers a changed day, then merges consecutive full-day blocks.
function applyDayChanges(blocks, changes, newId) {
  let out = (blocks || []).map(b => ({ ...b }));
  for (const { date, value } of changes || []) {
    if (!isISODate(date)) continue;
    const next = [];
    for (const b of out) {
      if (date < b.start || date > b.end) { next.push(b); continue; }
      if (b.start < date) next.push({ ...b, end: addDays(date, -1), endHalf: false });
      if (date < b.end) next.push({ ...b, id: newId(), start: addDays(date, 1), startHalf: false });
    }
    out = next;
    if (value === 1 || value === 0.5) out.push({ id: newId(), start: date, end: date, startHalf: value === 0.5, endHalf: false });
  }
  return mergeBlocks(out);
}

function mergeBlocks(blocks) {
  const sorted = [...blocks].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  const out = [];
  for (const b of sorted) {
    const last = out[out.length - 1];
    const lastIsFullAtEnd = last && !last.endHalf && !(last.start === last.end && last.startHalf);
    const bIsFullAtStart = !b.startHalf;
    // Adjacent or overlapping full days merge into one block.
    if (last && lastIsFullAtEnd && bIsFullAtStart && b.start <= addDays(last.end, 1)) {
      if (b.end > last.end) { last.end = b.end; last.endHalf = b.endHalf; }
    } else {
      out.push({ ...b });
    }
  }
  return out;
}

function pruneOldLeave(blocks, todayISO, months = RETENTION_MONTHS) {
  const cutoff = addMonths(todayISO, -months);
  return (blocks || []).filter(b => b.end >= cutoff);
}

// ── Holidays ──────────────────────────────────────────────────────────────────
// data: holidays.json; overrides: { [region]: { added: [{date,name}], hidden: [date] } }
function buildHolidayIndex(data, overrides = {}) {
  const byRegion = new Map();
  const regionOf = (code) => {
    if (!byRegion.has(code)) {
      const m = new Map();
      for (const [date, name, flags = ''] of data?.days?.[code] || []) {
        m.set(date, { date, name, substitute: flags.includes('s'), estimated: flags.includes('e'), source: 'bundled' });
      }
      const o = overrides[code] || {};
      for (const d of o.hidden || []) m.delete(d);
      for (const a of o.added || []) {
        if (isISODate(a.date)) m.set(a.date, { date: a.date, name: String(a.name || 'Holiday'), substitute: false, estimated: false, source: 'admin' });
      }
      byRegion.set(code, m);
    }
    return byRegion.get(code);
  };
  return {
    get: (region, date) => (region ? regionOf(region).get(date) || null : null),
    list: (region, year) => [...regionOf(region).values()].filter(h => !year || h.date.startsWith(String(year))).sort((a, b) => (a.date < b.date ? -1 : 1)),
  };
}

// Bundled entries hidden by an admin, for the settings list (shown struck through).
function hiddenBundled(data, region, overrides = {}, year) {
  const hidden = new Set(overrides[region]?.hidden || []);
  return (data?.days?.[region] || [])
    .filter(([date]) => hidden.has(date) && (!year || date.startsWith(String(year))))
    .map(([date, name, flags = '']) => ({ date, name, substitute: flags.includes('s'), estimated: flags.includes('e'), source: 'hidden' }));
}

// ── Day states and period maths ──────────────────────────────────────────────
// States: we (weekend), nwd (not a working day for this person), out (not on
// the team that day), ph (public holiday or space custom day), off (away),
// half (half day), away-cover (covering another team), cov (working, covering
// another role on this team), av (available).
function memberDayState({ person, member, date, holidays, customDays, leave, outgoing, sameTeamCover }) {
  const wd = dow(date);
  if ((member.from && date < member.from) || (member.to && date > member.to)) return { s: 'out' };
  const workDays = person.workDays && person.workDays.length ? person.workDays : DEFAULT_WORK_DAYS;
  if (!workDays.includes(wd)) return { s: wd === 0 || wd === 6 ? 'we' : 'nwd' };
  const ph = holidays.get(person.region, date);
  if (ph) return { s: 'ph', name: ph.name, estimated: ph.estimated };
  const cd = customDays.get(date);
  if (cd) return { s: 'ph', name: cd, custom: true };
  const lv = leave.get(date) || 0;
  if (lv === 1) return { s: 'off' };
  const out = outgoing.get(date);
  if (out) return { s: 'away-cover', projectKey: out.projectKey, role: out.role };
  if (lv === 0.5) return { s: 'half' };
  const role = sameTeamCover.get(date);
  if (role) return { s: 'cov', role };
  return { s: 'av' };
}

function coverDates(c) { return dateRange(c.start, c.end, 62); }

// Inputs:
//  projectKey, start, end (date-only), members [{accountId, role, allocationPct, from, to}],
//  persons {accountId: {region, workDays, leave, covers}}, holidays (index),
//  customDays [{date,name}], coversIn [{role, start, end, coverAccountId, status}],
//  roleMinimums {role: n}, baseSp, baselineFte
function computeTeamPeriod(input) {
  const {
    projectKey, start, end, members = [], persons = {}, holidays,
    customDays = [], coversIn = [], roleMinimums = {}, baseSp = null, baselineFte = null,
  } = input;
  const dates = dateRange(start, end);
  const bizDays = dates.filter(isWeekday);
  const custom = new Map((customDays || []).filter(c => isISODate(c.date)).map(c => [c.date, c.name || 'Non-working day']));
  const memberIds = new Set(members.map(m => m.accountId));
  const confirmedIn = (coversIn || []).filter(c => c.status === 'confirmed');

  const rows = members.map(m => {
    const person = persons[m.accountId] || {};
    const leave = leaveMap(person.leave);
    const outgoing = new Map();
    // Only cover this person was lent out for FROM this team takes days away
    // from it (a same-team cover elsewhere must not affect their other teams).
    for (const c of person.covers || []) {
      if (c.status !== 'confirmed' || !c.fromProjectKey || c.fromProjectKey !== projectKey || c.projectKey === projectKey) continue;
      for (const d of coverDates(c)) outgoing.set(d, c);
    }
    const sameTeamCover = new Map();
    for (const c of confirmedIn) {
      if (c.coverAccountId !== m.accountId) continue;
      for (const d of coverDates(c)) sameTeamCover.set(d, c.role);
    }
    const a = clampAllocation(m.allocationPct) / 100;
    const states = {};
    let max = 0, hol = 0, lv = 0;
    for (const d of dates) {
      const st = memberDayState({ person, member: m, date: d, holidays, customDays: custom, leave, outgoing, sameTeamCover });
      states[d] = st;
      if (st.s === 'we' || st.s === 'nwd' || st.s === 'out') continue;
      max++;
      if (st.s === 'ph') hol++;
      else if (st.s === 'off' || st.s === 'away-cover') lv++;
      else if (st.s === 'half') lv += 0.5;
    }
    return { accountId: m.accountId, role: m.role, alloc: a, states, stats: { max, hol, lv, avail: max - hol - lv } };
  });

  let M = 0, A = 0, H = 0, L = 0;
  for (const r of rows) { M += r.stats.max * r.alloc; A += r.stats.avail * r.alloc; H += r.stats.hol * r.alloc; L += r.stats.lv * r.alloc; }

  // Cover from outside the team adds a day of that role for each weekday it spans.
  const external = confirmedIn.filter(c => !memberIds.has(c.coverAccountId));
  const externalByDate = new Map();
  for (const c of external) {
    for (const d of coverDates(c)) {
      if (d < start || d > end || !isWeekday(d)) continue;
      A += 1;
      if (!externalByDate.has(d)) externalByDate.set(d, []);
      externalByDate.get(d).push(c);
    }
  }

  // Team availability for each working day (allocation-weighted), for the
  // dashboard's day grid. Sums to totals.A / totals.M over the period.
  const daily = {};
  for (const d of bizDays) {
    let dm = 0, da = 0;
    for (const r of rows) {
      const s = r.states[d].s;
      if (s === 'we' || s === 'nwd' || s === 'out') continue;
      dm += r.alloc;
      if (s === 'ph' || s === 'off' || s === 'away-cover') continue;
      da += s === 'half' ? r.alloc / 2 : r.alloc;
    }
    da += (externalByDate.get(d) || []).length;
    daily[d] = { A: Math.round(da * 100) / 100, M: Math.round(dm * 100) / 100 };
  }

  const fteNow = members
    .filter(m => (!m.to || m.to >= start) && (!m.from || m.from <= end))
    .reduce((s, m) => s + (clampAllocation(m.allocationPct) / 100) * ((persons[m.accountId]?.workDays || DEFAULT_WORK_DAYS).length / 5), 0);
  const fteBasis = Number(baselineFte) > 0 ? Number(baselineFte) : fteNow;
  const denom = fteBasis * bizDays.length;
  const suggestedSp = Number.isFinite(Number(baseSp)) && baseSp !== null && denom > 0
    ? Math.round(Number(baseSp) * A / denom) : null;

  // Role summary and coverage gaps.
  const roles = new Set(members.map(m => m.role).filter(Boolean));
  Object.keys(roleMinimums || {}).forEach(r => roles.add(r));
  const byRole = {};
  for (const r of roles) byRole[r] = { M: 0, A: 0, people: 0, minimum: Number(roleMinimums?.[r]) || 0, gapDays: 0 };
  for (const row of rows) {
    const o = byRole[row.role];
    if (!o) continue;
    o.people++;
    for (const d of dates) {
      const s = row.states[d].s;
      if (s === 'we' || s === 'nwd' || s === 'out') continue;
      o.M += row.alloc;
      if (s === 'av') o.A += row.alloc;
      else if (s === 'half') o.A += row.alloc / 2;
    }
  }
  const coverage = {};
  const gaps = [];
  for (const r of roles) {
    const need = Number(roleMinimums?.[r]) || 0;
    coverage[r] = {};
    for (const d of bizDays) {
      let have = 0;
      const coveredBy = [];
      let working = false;
      for (const row of rows) {
        const st = row.states[d];
        if (WORKING.has(st.s)) working = true;
        if (st.s === 'cov' && st.role === r) { have += row.alloc; coveredBy.push({ accountId: row.accountId, external: false }); continue; }
        if (row.role !== r) continue;
        if (st.s === 'av') have += row.alloc;
        else if (st.s === 'half') have += row.alloc / 2;
      }
      for (const c of externalByDate.get(d) || []) {
        working = true;
        if (c.role === r) { have += 1; coveredBy.push({ accountId: c.coverAccountId, external: true, fromProjectKey: c.fromProjectKey || null }); }
        if (byRole[c.role]) byRole[c.role].A += c.role === r ? 1 : 0;
      }
      for (const row of rows) {
        if (row.states[d].s === 'cov' && row.states[d].role === r && byRole[r]) byRole[r].A += row.alloc;
      }
      have = Math.round(have * 100) / 100;
      const gap = need > 0 && working && have < need - 1e-9;
      coverage[r][d] = { have, need, gap, working, coveredBy };
      if (gap) { gaps.push({ date: d, role: r, have, need }); if (byRole[r]) byRole[r].gapDays++; }
    }
  }

  return {
    dates, bizDays, rows, daily,
    totals: { M, A, H, L, factor: M > 0 ? Math.min(1, A / M) : 0 },
    fteNow, baselineFte: Number(baselineFte) > 0 ? Number(baselineFte) : null, suggestedSp,
    byRole, coverage, gaps,
  };
}

// What a leave block would cost: working days counted, non-working days and
// holidays skipped. Pure — the resolver adds the coverage impact.
function previewLeave({ person, block, holidays, customDays = [] }) {
  const custom = new Map((customDays || []).map(c => [c.date, c.name]));
  const workDays = person.workDays && person.workDays.length ? person.workDays : DEFAULT_WORK_DAYS;
  const days = dateRange(block.start, block.end, LEAVE_RANGE_MAX_DAYS);
  let counted = 0, skipped = 0;
  const holidayNames = [];
  days.forEach((d, i) => {
    if (!workDays.includes(dow(d))) { skipped++; return; }
    const ph = holidays.get(person.region, d) || (custom.get(d) ? { name: custom.get(d) } : null);
    if (ph) { holidayNames.push(ph.name); return; }
    let v = 1;
    if (i === 0 && block.startHalf) v = 0.5;
    if (i === days.length - 1 && i > 0 && block.endHalf) v = 0.5;
    counted += v;
  });
  return { counted, skippedNonWorking: skipped, holidays: holidayNames };
}

function teamFte(members, persons, onDate) {
  return members
    .filter(m => (!m.from || m.from <= onDate) && (!m.to || m.to >= onDate))
    .reduce((s, m) => s + (clampAllocation(m.allocationPct) / 100) * ((persons[m.accountId]?.workDays || DEFAULT_WORK_DAYS).length / 5), 0);
}

module.exports = {
  DEFAULT_ROLES, DEFAULT_WORK_DAYS, RETENTION_MONTHS, LEAVE_RANGE_MAX_DAYS, MAX_RANGE_DAYS,
  isISODate, addDays, addMonths, dow, daysBetween, dateRange, isWeekday, localDateOf,
  isValidAccountId, clampAllocation, normalizeWorkDays, normalizeLeaveBlock,
  leaveMap, applyDayChanges, mergeBlocks, pruneOldLeave,
  buildHolidayIndex, hiddenBundled,
  memberDayState, computeTeamPeriod, previewLeave, teamFte,
};
