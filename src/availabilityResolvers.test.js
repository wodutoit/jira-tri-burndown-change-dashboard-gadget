'use strict';
// Authorization and data-handling tests for availabilityResolvers.js, with
// @forge/api and @forge/kvs replaced by in-memory fakes. The permission checks
// are exercised for real — nothing here mocks them away.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// ── Fakes ────────────────────────────────────────────────────────────────────
const store = new Map();
const fakeKvs = {
  get: async k => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : undefined),
  set: async (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); },
  delete: async k => { store.delete(k); },
  query: () => {
    let prefix = '';
    const q = {
      where: (_p, cond) => { prefix = cond.prefix; return q; },
      limit: () => q,
      cursor: () => q,
      getMany: async () => ({ results: [...store.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })) }),
    };
    return q;
  },
};
// perms[projectKey] = { browse, admin }, jiraAdmin global
let perms = {};
let jiraAdmin = false;
let reported = [];
let closedAccounts = new Set();
const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const fakeApi = {
  route: (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? String(vals[i]) : ''), ''),
  asUser: () => ({
    requestJira: async (url) => {
      if (url.startsWith('/rest/api/3/mypermissions')) {
        const key = (url.match(/projectKey=([^&]+)/) || [])[1];
        const p = perms[key] || {};
        return json({ permissions: {
          BROWSE_PROJECTS: { havePermission: !!p.browse },
          ADMINISTER_PROJECTS: { havePermission: !!p.admin },
          ADMINISTER: { havePermission: jiraAdmin },
        } });
      }
      if (url.startsWith('/rest/api/3/user/bulk')) return json({ values: [] });
      if (url.startsWith('/rest/api/3/user/search')) return json([
        { accountId: 'acc-new-111', accountType: 'atlassian', displayName: 'New Person', active: true },
        { accountId: 'app-bot-222', accountType: 'app', displayName: 'A bot', active: true },
      ]);
      return json({}, 404);
    },
  }),
  privacy: {
    reportPersonalData: async (accounts) => {
      reported = accounts;
      return accounts.filter(a => closedAccounts.has(a.accountId)).map(a => ({ accountId: a.accountId, status: 'closed' }));
    },
  },
};
const fakeKvsModule = { kvs: fakeKvs, WhereConditions: { beginsWith: prefix => ({ prefix }) } };
function stub(name, exportsObj) {
  const id = require.resolve(name, { paths: [path.join(__dirname, '..')] });
  require.cache[id] = { id, filename: id, loaded: true, exports: exportsObj };
}
stub('@forge/api', fakeApi);
stub('@forge/kvs', fakeKvsModule);
const R = require('./availabilityResolvers');

const defs = {};
R.register({ define: (name, fn) => { defs[name] = fn; } }, {
  getCapacitySettingsFor: async () => ({ baseCapacitySp: 40, releaseMappingEnabled: true }),
  getSpaceName: async k => `Space ${k}`,
  fetchProjectVersions: async () => [],
  pickAutoVersion: () => null,
  fetchReleaseMappedRows: async () => ({ rows: [] }),
});
const call = (name, payload, accountId = 'acc-admin-000') => defs[name]({ payload, context: { accountId } });

function reset() {
  store.clear();
  perms = { APO: { browse: true, admin: true }, ZEN: { browse: true, admin: false }, SEC: { browse: false, admin: false } };
  jiraAdmin = false;
  reported = [];
  closedAccounts = new Set();
}

async function seedTeam() {
  await call('saveTeamMember', { projectKey: 'APO', accountId: 'acc-qa-001', role: 'qa', region: 'ZA' });
  await call('saveTeamMember', { projectKey: 'APO', accountId: 'acc-dev-002', role: 'dev', region: 'AU-NSW' });
}

test('reads need Browse Projects on the space', async () => {
  reset();
  const denied = await call('getAvailabilityMeta', { projectKey: 'SEC' });
  assert.match(denied.error, /access/);
  const ok = await call('getAvailabilityMeta', { projectKey: 'APO' });
  assert.equal(ok.error, undefined);
  assert.equal(ok.perms.admin, true);
  assert.ok(ok.regions.some(r => r.code === 'AU-NSW'));
});

test('only project admins can change the roster, roles or minimums', async () => {
  reset();
  perms.APO = { browse: true, admin: false };
  const r1 = await call('saveTeamMember', { projectKey: 'APO', accountId: 'acc-qa-001', role: 'qa' });
  assert.match(r1.error, /project admins/);
  const r2 = await call('setRoleMinimums', { projectKey: 'APO', minimums: { qa: 1 } });
  assert.match(r2.error, /project admins/);
  const r3 = await call('searchAvailabilityUsers', { projectKey: 'APO', query: 'new' });
  assert.match(r3.error, /project admins/);
  assert.equal(store.size, 0);
});

test('input validation rejects bad keys, accounts, roles and regions', async () => {
  reset();
  assert.match((await call('saveTeamMember', { projectKey: '../x', accountId: 'acc-qa-001', role: 'qa' })).error, /project key/);
  assert.match((await call('saveTeamMember', { projectKey: 'APO', accountId: 'unknown', role: 'qa' })).error, /account/);
  assert.match((await call('saveTeamMember', { projectKey: 'APO', accountId: 'acc-qa-001', role: 'wizard' })).error, /role/);
  assert.match((await call('saveTeamMember', { projectKey: 'APO', accountId: 'acc-qa-001', role: 'qa', region: 'XX' })).error, /region/);
  assert.match((await call('getTeamAvailability', { projectKey: 'APO', start: '2027-01-01', end: '2027-12-31' })).error, /range/);
});

test('user search returns only real, active Atlassian accounts and stores nothing', async () => {
  reset();
  const r = await call('searchAvailabilityUsers', { projectKey: 'APO', query: 'new' });
  assert.deepEqual(r.users.map(u => u.accountId), ['acc-new-111']);
  assert.equal(store.size, 0);
});

test('only the account ID is stored for a person — no names', async () => {
  reset();
  await seedTeam();
  const person = store.get('avail-person:acc-qa-001');
  assert.deepEqual(Object.keys(person).sort(), ['accountId', 'canCover', 'covers', 'leave', 'region', 'teams', 'updatedAt', 'workDays']);
  assert.equal(JSON.stringify([...store.values()]).includes('displayName'), false);
});

test('a person can edit their own leave; others need to be a project admin', async () => {
  reset();
  await seedTeam();
  perms.APO = { browse: true, admin: false };
  // Self: identity comes from the context, so this works without admin.
  const own = await call('saveLeaveBlock', { projectKey: 'APO', accountId: 'acc-dev-002', block: { start: '2027-03-30', end: '2027-04-02' } }, 'acc-dev-002');
  assert.equal(own.ok, true);
  // Someone else's leave: denied for a non-admin, even if the payload claims otherwise.
  const other = await call('saveLeaveBlock', { projectKey: 'APO', accountId: 'acc-qa-001', block: { start: '2027-03-30', end: '2027-03-30' }, contextAccountId: 'acc-qa-001' }, 'acc-dev-002');
  assert.match(other.error, /project admins/);
  // Admin can.
  perms.APO = { browse: true, admin: true };
  const admin = await call('setLeaveDays', { projectKey: 'APO', accountId: 'acc-qa-001', changes: [{ date: '2027-03-23', value: 1 }] });
  assert.equal(admin.ok, true);
  assert.equal(store.get('avail-person:acc-qa-001').leave.length, 1);
});

test('team leave list: blocks with working-day cost, and Browse Projects required', async () => {
  reset();
  await seedTeam();
  // Dev (AU-NSW): 25 Mar – 2 Apr 2027 skips the weekend, Good Friday and Easter Monday; half day at the end.
  await call('saveLeaveBlock', { projectKey: 'APO', accountId: 'acc-dev-002', block: { start: '2027-03-25', end: '2027-04-02', endHalf: true } });
  const r = await call('getTeamLeave', { projectKey: 'APO', todayISO: '2027-03-01' });
  const dev = r.byPerson['acc-dev-002'];
  assert.equal(dev.length, 1);
  assert.deepEqual({ start: dev[0].start, end: dev[0].end, endHalf: dev[0].endHalf, counted: dev[0].counted }, { start: '2027-03-25', end: '2027-04-02', endHalf: true, counted: 4.5 });
  assert.deepEqual(r.byPerson['acc-qa-001'], []);
  assert.equal(JSON.stringify(r).includes('reason'), false);
  const denied = await call('getTeamLeave', { projectKey: 'SEC' });
  assert.match(denied.error, /access/);
});

test('leave can only be edited for members of the space being used', async () => {
  reset();
  await seedTeam();
  perms.ZEN = { browse: true, admin: true };
  const r = await call('saveLeaveBlock', { projectKey: 'ZEN', accountId: 'acc-qa-001', block: { start: '2027-03-30', end: '2027-03-30' } });
  assert.match(r.error, /not on this team/);
});

test('leave entries have no reason field even if one is sent', async () => {
  reset();
  await seedTeam();
  await call('saveLeaveBlock', { projectKey: 'APO', accountId: 'acc-qa-001', block: { start: '2027-03-30', end: '2027-03-31', reason: 'medical', note: 'x' } });
  const block = store.get('avail-person:acc-qa-001').leave[0];
  assert.deepEqual(Object.keys(block).sort(), ['end', 'endHalf', 'id', 'start', 'startHalf']);
});

test('grid availability shows QA gaps and the preview flags new gaps', async () => {
  reset();
  await seedTeam();
  await call('setRoleMinimums', { projectKey: 'APO', minimums: { qa: 1 } });
  const r = await call('getTeamAvailability', { projectKey: 'APO', start: '2027-03-22', end: '2027-04-02', baseSp: 40 });
  // 22 Mar is a ZA holiday while the NSW dev works. Good Friday and Easter
  // Monday are holidays for both, so nobody works and they aren't gaps.
  assert.deepEqual(r.gaps.map(g => g.date), ['2027-03-22']);
  const preview = await call('previewLeaveBlock', { projectKey: 'APO', accountId: 'acc-qa-001', block: { start: '2027-03-23', end: '2027-03-24' } });
  assert.equal(preview.counted, 2);
  assert.deepEqual(preview.newGaps.map(g => g.date), ['2027-03-23', '2027-03-24']);
});

test('cross-team cover is proposed until the coverer confirms', async () => {
  reset();
  await seedTeam();
  perms.ZEN = { browse: true, admin: true };
  await call('saveTeamMember', { projectKey: 'ZEN', accountId: 'acc-zqa-003', role: 'qa', region: 'US' });
  perms.ZEN = { browse: true, admin: false };
  const saved = await call('saveCover', { projectKey: 'APO', role: 'qa', start: '2027-03-22', coverAccountId: 'acc-zqa-003', fromProjectKey: 'ZEN' });
  assert.equal(saved.cover.status, 'proposed');
  // A ZEN non-admin who isn't the coverer can't accept.
  const denied = await call('respondCover', { projectKey: 'ZEN', coveredProjectKey: 'APO', accountId: 'acc-zqa-003', coverId: saved.cover.id, accept: true }, 'acc-other-999');
  assert.match(denied.error, /project admins/);
  const ok = await call('respondCover', { projectKey: 'ZEN', coveredProjectKey: 'APO', accountId: 'acc-zqa-003', coverId: saved.cover.id, accept: true }, 'acc-zqa-003');
  assert.equal(ok.ok, true);
  assert.equal(store.get('avail-cover:APO')[0].status, 'confirmed');
  const after = await call('getTeamAvailability', { projectKey: 'APO', start: '2027-03-22', end: '2027-03-22' });
  assert.equal(after.gaps.length, 0);
});

test('cover candidates never include people from spaces the viewer cannot browse', async () => {
  reset();
  await seedTeam();
  perms.SEC = { browse: true, admin: true };
  await call('saveTeamMember', { projectKey: 'SEC', accountId: 'acc-sqa-004', role: 'qa', region: 'US' });
  perms.SEC = { browse: false, admin: false };
  const r = await call('getCoverCandidates', { projectKey: 'APO', role: 'qa', date: '2027-03-23' });
  assert.equal(r.candidates.some(c => c.accountId === 'acc-sqa-004'), false);
});

test('holiday overrides need a Jira admin', async () => {
  reset();
  const denied = await call('setHolidayOverride', { region: 'AU-NSW', action: 'add', date: '2027-12-23', name: 'Shutdown' });
  assert.match(denied.error, /Jira admins/);
  jiraAdmin = true;
  assert.equal((await call('setHolidayOverride', { region: 'AU-NSW', action: 'add', date: '2027-12-23', name: 'Shutdown' })).ok, true);
  const cal = await call('getHolidayCalendar', { region: 'AU-NSW', year: 2027 });
  assert.ok(cal.holidays.some(h => h.date === '2027-12-23' && h.source === 'admin'));
});

test('admins can hide a holiday that is not observed, restore it, and add missed ones', async () => {
  reset();
  await seedTeam();
  jiraAdmin = true;
  const stateOn = async (date) => {
    const r = await call('getTeamAvailability', { projectKey: 'APO', start: date, end: date });
    return r.rows.find(x => x.accountId === 'acc-dev-002').states[date].s;
  };
  // Easter Monday 2027 is bundled for AU-NSW.
  assert.equal(await stateOn('2027-03-29'), 'ph');
  assert.equal((await call('setHolidayOverride', { region: 'AU-NSW', action: 'hide', date: '2027-03-29' })).ok, true);
  assert.equal(await stateOn('2027-03-29'), 'av');
  const cal = await call('getHolidayCalendar', { region: 'AU-NSW', year: 2027 });
  assert.ok(cal.holidays.some(h => h.date === '2027-03-29' && h.source === 'hidden'));
  await call('setHolidayOverride', { region: 'AU-NSW', action: 'reset', date: '2027-03-29' });
  assert.equal(await stateOn('2027-03-29'), 'ph');
  // A missed holiday becomes a non-working day for everyone in the region.
  assert.equal(await stateOn('2027-07-12'), 'av');
  await call('setHolidayOverride', { region: 'AU-NSW', action: 'add', date: '2027-07-12', name: 'Local show day' });
  assert.equal(await stateOn('2027-07-12'), 'ph');
  // Weekends are rejected; the year after the bundled data can be managed, later years cannot.
  assert.match((await call('setHolidayOverride', { region: 'AU-NSW', action: 'add', date: '2027-07-10', name: 'Sat' })).error, /Weekend/);
  const next = Math.max(...require('./holidays/holidays.json').years) + 1;
  assert.equal((await call('setHolidayOverride', { region: 'AU-NSW', action: 'add', date: `${next}-01-02`, name: 'Next year' })).ok, true);
  assert.ok((await call('getHolidayCalendar', { region: 'AU-NSW', year: next })).holidays.some(h => h.date === `${next}-01-02`));
  assert.match((await call('setHolidayOverride', { region: 'AU-NSW', action: 'add', date: `${next + 1}-01-02`, name: 'Too far' })).error, /not covered/);
});

test('removing someone from their last team erases their record', async () => {
  reset();
  await seedTeam();
  await call('removeTeamMember', { projectKey: 'APO', accountId: 'acc-qa-001' });
  assert.equal(store.has('avail-person:acc-qa-001'), false);
  assert.equal(store.get('avail-team:APO').members.length, 1);
});

test('weekly report sends account IDs only and erases closed accounts everywhere', async () => {
  reset();
  await seedTeam();
  perms.ZEN = { browse: true, admin: true };
  await call('saveTeamMember', { projectKey: 'ZEN', accountId: 'acc-qa-001', role: 'qa' });
  await call('saveCover', { projectKey: 'APO', role: 'qa', start: '2027-03-22', coverAccountId: 'acc-dev-002' });
  closedAccounts = new Set(['acc-qa-001', 'acc-dev-002']);
  await R.personalDataReport();
  assert.deepEqual(reported.map(a => Object.keys(a).sort().join()), ['accountId,updatedAt', 'accountId,updatedAt']);
  assert.equal(store.has('avail-person:acc-qa-001'), false);
  assert.equal(store.get('avail-team:APO').members.length, 0);
  assert.equal(store.get('avail-team:ZEN').members.length, 0);
  assert.equal(store.get('avail-cover:APO').length, 0);
  assert.equal(store.get('avail-pdr-state').erased, 2);
});

test('errors from unexpected failures are generic to the client', async () => {
  reset();
  const orig = fakeKvs.get;
  fakeKvs.get = async () => { throw new Error('internal detail: db host 10.0.0.1'); };
  const origErr = console.error; console.error = () => {};
  try {
    const r = await call('getAvailabilityMeta', { projectKey: 'APO' });
    assert.match(r.error, /Something went wrong \(ref [0-9a-f]{8}\)/);
    assert.equal(r.error.includes('10.0.0.1'), false);
  } finally {
    fakeKvs.get = orig;
    console.error = origErr;
  }
});

test('capacity source fills only rows without an override', async () => {
  reset();
  await seedTeam();
  const rows = [
    { id: 1, startDate: '2027-03-22T00:00:00.000Z', endDate: '2027-04-02T00:00:00.000Z', capacitySp: null },
    { id: 2, startDate: '2027-03-22T00:00:00.000Z', endDate: '2027-04-02T00:00:00.000Z', capacitySp: 33 },
  ];
  const off = await R.fillAvailabilityCapacity('APO', rows, { availabilityCapacitySource: 'manual', baseCapacitySp: 40 });
  assert.equal(off, rows);
  const on = await R.fillAvailabilityCapacity('APO', rows, { availabilityCapacitySource: 'availability', baseCapacitySp: 40 });
  // QA: 3 ZA holidays (22, 26, 29 Mar); dev: 2 NSW holidays → 15 of 20 days.
  assert.equal(on[0].capacitySp, 30);
  assert.equal(on[0].capacityFromAvailability, true);
  assert.equal(on[1].capacitySp, 33);
});

test('dashboard rollup: totals-only sends no names; no access means no data', async () => {
  reset();
  await seedTeam();
  const defs2 = {};
  R.register({ define: (name, fn) => { defs2[name] = fn; } }, {
    getCapacitySettingsFor: async () => ({ baseCapacitySp: 40, releaseMappingEnabled: true }),
    getSpaceName: async k => `Space ${k}`,
    fetchProjectVersions: async () => [{ id: 'v1', name: 'R1', released: false, archived: false, releaseDate: '2027-04-30' }],
    pickAutoVersion: v => v[0],
    fetchReleaseMappedRows: async () => ({ boardType: 'scrum', rows: [{ id: 1, name: 'S14', releaseId: 'v1', startDate: '2027-03-21T23:00:00.000Z', endDate: '2027-04-02T07:00:00.000Z' }] }),
  });
  const run = payload => defs2.getTeamAvailabilityRollup({ payload, context: { accountId: 'acc-admin-000' } });
  const withNames = await run({ spaces: [{ projectKey: 'APO' }], utcOffsetMinutes: 600 });
  const space = withNames.results[0];
  assert.equal(space.periods[0].start, '2027-03-22'); // Sydney-local date of the sprint start
  assert.equal(space.people.length, 2);
  // Day grid data: team availability per working day, gap roles, and (names on) each person's day states.
  const day = space.periods[0].days['2027-03-26'];
  assert.ok(day.M > 0 && day.A < day.M);
  assert.ok(Array.isArray(day.gaps));
  // Per-role headcount for the role view: Good Friday is a ZA and NSW holiday, so no QA or dev that day.
  assert.equal(day.have.qa, 0);
  assert.equal(typeof space.periods[0].days['2027-03-23'].have.dev, 'number');
  assert.equal(typeof day.working, 'boolean');
  assert.equal(space.people.find(m => m.accountId === 'acc-dev-002').allocationPct, 100);
  assert.equal(space.periods[0].people['acc-dev-002'].states['2027-03-26'].s, 'ph');
  assert.equal(space.periods[0].people['acc-dev-002'].states['2027-03-26'].name, 'Good Friday');
  const totalsOnly = await run({ spaces: [{ projectKey: 'APO' }], utcOffsetMinutes: 600, showNames: false });
  assert.equal(totalsOnly.results[0].people, undefined);
  assert.equal(totalsOnly.results[0].periods[0].people, undefined);
  assert.ok(totalsOnly.results[0].periods[0].days['2027-03-26']); // totals stay available without names
  assert.ok(totalsOnly.results[0].periods[0].days['2027-03-26'].have); // role counts too
  assert.equal(JSON.stringify(totalsOnly).includes('acc-qa-001'), false);
  const denied = await run({ spaces: [{ projectKey: 'SEC' }] });
  assert.match(denied.results[0].error, /access/);
  assert.equal(denied.results[0].periods, undefined);
});

test('dashboard rollup: Kanban spaces show active+future iterations alone, or follow the Scrum release timeframe', async () => {
  reset();
  await seedTeam();
  perms.ZEN = { browse: true, admin: true };
  await call('saveTeamMember', { projectKey: 'ZEN', accountId: 'acc-zqa-003', role: 'qa', region: 'US' });
  const iterations = [
    { id: 'it-1', name: 'It 1', startDate: '2027-02-01', endDate: '2027-02-19', status: 'completed' },
    { id: 'it-2', name: 'It 2', startDate: '2027-03-08', endDate: '2027-03-26', status: 'active' },
    { id: 'it-3', name: 'It 3', startDate: '2027-03-29', endDate: '2027-04-16', status: 'future' },
    { id: 'it-4', name: 'It 4', startDate: '2027-05-03', endDate: '2027-05-21', status: 'future' },
  ];
  const defs2 = {};
  R.register({ define: (name, fn) => { defs2[name] = fn; } }, {
    // Kanban space without Release Mapping; Scrum space with it.
    getCapacitySettingsFor: async k => ({ baseCapacitySp: 40, releaseMappingEnabled: k === 'APO' }),
    getSpaceName: async k => `Space ${k}`,
    fetchProjectVersions: async () => [{ id: 'v1', name: 'R1', released: false, archived: false, releaseDate: '2027-04-02' }],
    pickAutoVersion: v => v[0],
    fetchReleaseMappedRows: async k => (k === 'ZEN'
      ? { boardType: 'kanban', rows: iterations }
      : { boardType: 'scrum', rows: [{ id: 1, name: 'S14', releaseId: 'v1', startDate: '2027-03-22', endDate: '2027-04-02' }] }),
  });
  const run = payload => defs2.getTeamAvailabilityRollup({ payload, context: { accountId: 'acc-admin-000' } });

  const alone = await run({ spaces: [{ projectKey: 'ZEN' }] });
  assert.equal(alone.timeframe.mode, 'iterations');
  assert.equal(alone.timeframe.hasScrum, false);
  assert.equal(alone.results[0].error, undefined);
  assert.equal(alone.results[0].timeframe, 'active-future');
  assert.deepEqual(alone.results[0].periods.map(p => p.id), ['it-2', 'it-3', 'it-4']);

  const mixed = await run({ spaces: [{ projectKey: 'APO' }, { projectKey: 'ZEN' }] });
  assert.equal(mixed.timeframe.mode, 'release');
  assert.deepEqual([mixed.timeframe.start, mixed.timeframe.end], ['2027-03-22', '2027-04-02']);
  assert.deepEqual(mixed.results.map(r => r.projectKey), ['APO', 'ZEN']); // configured order kept
  assert.equal(mixed.results[1].timeframe, 'overlap');
  assert.deepEqual(mixed.results[1].periods.map(p => p.id), ['it-2', 'it-3']); // iterations overlapping 22 Mar – 2 Apr

  // A Scrum space still needs Release Mapping.
  const defs3 = {};
  R.register({ define: (name, fn) => { defs3[name] = fn; } }, {
    getCapacitySettingsFor: async () => ({ baseCapacitySp: 40, releaseMappingEnabled: false }),
    getSpaceName: async k => `Space ${k}`,
    fetchProjectVersions: async () => [],
    pickAutoVersion: () => null,
    fetchReleaseMappedRows: async () => ({ boardType: 'scrum', rows: [] }),
  });
  const noMapping = await defs3.getTeamAvailabilityRollup({ payload: { spaces: [{ projectKey: 'APO' }] }, context: { accountId: 'acc-admin-000' } });
  assert.match(noMapping.results[0].error, /Release Mapping/);
});

test('an admin cannot approve their own cross-team request by adding the person to their roster', async () => {
  reset();
  await seedTeam();
  perms.ZEN = { browse: true, admin: true };
  await call('saveTeamMember', { projectKey: 'ZEN', accountId: 'acc-zqa-003', role: 'qa', region: 'US' });
  perms.ZEN = { browse: true, admin: false };
  const saved = await call('saveCover', { projectKey: 'APO', role: 'qa', start: '2027-03-22', coverAccountId: 'acc-zqa-003', fromProjectKey: 'ZEN' });
  // APO admin adds Kai to APO, then tries to accept as "APO".
  await call('saveTeamMember', { projectKey: 'APO', accountId: 'acc-zqa-003', role: 'dev', region: 'US' });
  const r = await call('respondCover', { projectKey: 'APO', coveredProjectKey: 'APO', accountId: 'acc-zqa-003', coverId: saved.cover.id, accept: true });
  assert.match(r.error, /borrowed from/);
  assert.equal(store.get('avail-cover:APO').find(c => c.id === saved.cover.id).status, 'proposed');
});

test('a same-team cover on one space does not remove the day from the person\'s other team', async () => {
  reset();
  await seedTeam();
  perms.ZEN = { browse: true, admin: true };
  await call('saveTeamMember', { projectKey: 'ZEN', accountId: 'acc-dev-002', role: 'dev', region: 'AU-NSW' });
  await call('saveCover', { projectKey: 'APO', role: 'qa', start: '2027-03-23', coverAccountId: 'acc-dev-002' });
  const zen = await call('getTeamAvailability', { projectKey: 'ZEN', start: '2027-03-23', end: '2027-03-23' });
  assert.equal(zen.rows[0].states['2027-03-23'].s, 'av');
  const apo = await call('getTeamAvailability', { projectKey: 'APO', start: '2027-03-23', end: '2027-03-23' });
  assert.equal(apo.rows.find(r => r.accountId === 'acc-dev-002').states['2027-03-23'].s, 'cov');
});
