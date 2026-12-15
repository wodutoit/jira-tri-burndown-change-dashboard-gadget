'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('./availability');

const HOL = {
  days: {
    'AU-NSW': [['2027-03-26', 'Good Friday'], ['2027-03-29', 'Easter Monday']],
    ZA: [['2027-03-22', 'Public Holiday', 's'], ['2027-03-26', 'Good Friday'], ['2027-03-29', 'Family Day']],
    US: [],
    PH: [['2027-03-09', 'End of Ramadan (Eid al-Fitr)', 'e']],
  },
};
let n = 0;
const newId = () => `b${++n}`;

test('date helpers are time-zone proof', () => {
  assert.equal(A.addDays('2027-03-31', 1), '2027-04-01');
  assert.equal(A.addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(A.dow('2027-03-22'), 1);
  assert.equal(A.dateRange('2027-03-22', '2027-03-28').length, 7);
  assert.deepEqual(A.dateRange('2027-03-22', '2027-03-21'), []);
  assert.equal(A.isISODate('2027-02-30'), false);
  assert.equal(A.isISODate('2027-02-28'), true);
  assert.equal(A.addMonths('2027-08-31', -18), '2026-02-28');
});

test('localDateOf converts a Jira timestamp with the viewer offset', () => {
  // Sydney Monday 09:00 (+10:00) is Sunday 23:00 UTC.
  assert.equal(A.localDateOf('2027-03-21T23:00:00.000Z', 600), '2027-03-22');
  assert.equal(A.localDateOf('2027-03-21T23:00:00.000Z', 0), '2027-03-21');
  assert.equal(A.localDateOf('2027-03-22', 600), '2027-03-22');
  assert.equal(A.localDateOf('garbage', 0), null);
});

test('validation', () => {
  assert.equal(A.isValidAccountId('unknown'), false);
  assert.equal(A.isValidAccountId('5be24ad8b1653240376955d2'), true);
  assert.equal(A.isValidAccountId('712020:2c1e-ab'), true);
  assert.equal(A.isValidAccountId('<script>'), false);
  assert.equal(A.clampAllocation(150), 100);
  assert.equal(A.clampAllocation('x'), 100);
  assert.deepEqual(A.normalizeWorkDays([4, 1, 1, 9, 2]), [1, 2, 4]);
  assert.deepEqual(A.normalizeWorkDays([]), [1, 2, 3, 4, 5]);
  assert.ok(A.normalizeLeaveBlock({ start: '2027-04-02', end: '2027-04-01' }).error);
  assert.ok(A.normalizeLeaveBlock({ start: '2027-01-01', end: '2028-06-01' }).error);
  assert.deepEqual(A.normalizeLeaveBlock({ start: '2027-04-01', end: '2027-04-01', endHalf: true }).block,
    { start: '2027-04-01', end: '2027-04-01', startHalf: false, endHalf: false });
});

test('leaveMap handles half days at both ends and single half days', () => {
  const m = A.leaveMap([
    { start: '2027-03-25', end: '2027-03-30', startHalf: true, endHalf: true },
    { start: '2027-04-05', end: '2027-04-05', startHalf: true },
  ]);
  assert.equal(m.get('2027-03-25'), 0.5);
  assert.equal(m.get('2027-03-26'), 1);
  assert.equal(m.get('2027-03-30'), 0.5);
  assert.equal(m.get('2027-04-05'), 0.5);
  assert.equal(m.get('2027-04-06'), undefined);
});

test('applyDayChanges splits blocks and merges consecutive full days', () => {
  let blocks = A.applyDayChanges([], [
    { date: '2027-03-22', value: 1 }, { date: '2027-03-23', value: 1 }, { date: '2027-03-24', value: 1 },
  ], newId);
  assert.equal(blocks.length, 1);
  assert.deepEqual([blocks[0].start, blocks[0].end], ['2027-03-22', '2027-03-24']);
  blocks = A.applyDayChanges(blocks, [{ date: '2027-03-23', value: 0 }], newId);
  assert.deepEqual(blocks.map(b => [b.start, b.end]), [['2027-03-22', '2027-03-22'], ['2027-03-24', '2027-03-24']]);
  blocks = A.applyDayChanges(blocks, [{ date: '2027-03-23', value: 0.5 }], newId);
  const m = A.leaveMap(blocks);
  assert.equal(m.get('2027-03-23'), 0.5);
  assert.equal(m.get('2027-03-24'), 1);
  // A half day isn't swallowed by a merge.
  assert.equal(blocks.length, 3);
});

test('mergeBlocks folds overlapping full-day blocks together', () => {
  const merged = A.mergeBlocks([
    { id: 'a', start: '2027-03-22', end: '2027-03-24' },
    { id: 'b', start: '2027-03-23', end: '2027-03-23' },
    { id: 'c', start: '2027-03-24', end: '2027-03-26' },
  ]);
  assert.deepEqual(merged.map(b => [b.start, b.end]), [['2027-03-22', '2027-03-26']]);
});

test('pruneOldLeave keeps 18 months', () => {
  const kept = A.pruneOldLeave([{ start: '2025-01-01', end: '2025-01-05' }, { start: '2026-01-01', end: '2026-01-02' }], '2027-03-01');
  assert.deepEqual(kept.map(b => b.start), ['2026-01-01']);
});

test('holiday index applies admin overrides', () => {
  const idx = A.buildHolidayIndex(HOL, { 'AU-NSW': { hidden: ['2027-03-29'], added: [{ date: '2027-12-23', name: 'Shutdown' }] } });
  assert.equal(idx.get('AU-NSW', '2027-03-26').name, 'Good Friday');
  assert.equal(idx.get('AU-NSW', '2027-03-29'), null);
  assert.equal(idx.get('AU-NSW', '2027-12-23').source, 'admin');
  assert.equal(idx.get('PH', '2027-03-09').estimated, true);
  assert.equal(idx.get(null, '2027-03-26'), null);
  assert.equal(A.hiddenBundled(HOL, 'AU-NSW', { 'AU-NSW': { hidden: ['2027-03-29'] } }).length, 1);
});

// Sprint 14 from the design mockup: one QA in South Africa, developers in AU and US.
function sprint14(extra = {}) {
  const holidays = A.buildHolidayIndex(HOL);
  return A.computeTeamPeriod({
    projectKey: 'APO', start: '2027-03-22', end: '2027-04-02', holidays,
    members: [
      { accountId: 'qa1', role: 'qa', allocationPct: 100 },
      { accountId: 'dev1', role: 'dev', allocationPct: 100 },
      { accountId: 'dev2', role: 'dev', allocationPct: 50 },
      { accountId: 'dev3', role: 'dev', allocationPct: 100 },
    ],
    persons: {
      qa1: { region: 'ZA' },
      dev1: { region: 'AU-NSW', leave: [{ start: '2027-03-30', end: '2027-04-02' }] },
      dev2: { region: 'AU-NSW', workDays: [1, 2, 3, 4] },
      dev3: { region: 'US', leave: [{ start: '2027-03-24', end: '2027-03-24', startHalf: true }] },
    },
    roleMinimums: { qa: 1, dev: 2 },
    baseSp: 40,
    ...extra,
  });
}

test('computeTeamPeriod: per-person stats and allocation-weighted totals', () => {
  const r = sprint14();
  const by = Object.fromEntries(r.rows.map(x => [x.accountId, x.stats]));
  assert.deepEqual(by.qa1, { max: 10, hol: 3, lv: 0, avail: 7 });
  assert.deepEqual(by.dev1, { max: 10, hol: 2, lv: 4, avail: 4 });
  assert.deepEqual(by.dev2, { max: 8, hol: 1, lv: 0, avail: 7 }); // Mon–Thu: Easter Monday only
  assert.deepEqual(by.dev3, { max: 10, hol: 0, lv: 0.5, avail: 9.5 });
  assert.equal(r.totals.M, 10 + 10 + 4 + 10);
  assert.equal(r.totals.A, 7 + 4 + 3.5 + 9.5);
  assert.equal(r.bizDays.length, 10);
  assert.equal(r.rows[0].states['2027-03-27'].s, 'we');
  assert.equal(r.rows[2].states['2027-03-26'].s, 'nwd');
  assert.equal(r.rows[0].states['2027-03-22'].name, 'Public Holiday');
});

test('computeTeamPeriod: daily team availability adds up to the period totals', () => {
  const r = sprint14();
  assert.deepEqual(Object.keys(r.daily), r.bizDays);
  const sum = k => Math.round(Object.values(r.daily).reduce((a, v) => a + v[k], 0) * 100) / 100;
  assert.equal(sum('M'), r.totals.M);
  assert.equal(sum('A'), r.totals.A);
  // Good Friday: the AU and ZA holidays take most of the team out that day.
  assert.ok(r.daily['2027-03-26'].A < r.daily['2027-03-26'].M);
});

test('suggested capacity uses the FTE baseline so leavers lower it', () => {
  const r = sprint14();
  // fteNow = 1 + 1 + 0.5*0.8 + 1 = 3.4 → denom 34
  assert.equal(Math.round(r.fteNow * 10) / 10, 3.4);
  assert.equal(r.suggestedSp, Math.round(40 * 24 / 34));
  const withBaseline = sprint14({ baselineFte: 4.4 });
  assert.equal(withBaseline.suggestedSp, Math.round(40 * 24 / 44));
  assert.equal(sprint14({ baseSp: null }).suggestedSp, null);
});

test('coverage gaps: QA below 1 and developers below 2 while the team works', () => {
  const r = sprint14();
  const qa = r.gaps.filter(g => g.role === 'qa').map(g => g.date);
  assert.deepEqual(qa, ['2027-03-22', '2027-03-26', '2027-03-29']);
  const dev = r.gaps.filter(g => g.role === 'dev').map(g => `${g.date}:${g.have}`);
  // Good Friday: only dev3 (US). Easter Monday: dev3 only (dev2 on holiday).
  // 30 Mar–1 Apr: dev2 0.5 + dev3 1 = 1.5 ; 2 Apr (Fri): dev3 only.
  assert.deepEqual(dev, ['2027-03-26:1', '2027-03-29:1', '2027-03-30:1.5', '2027-03-31:1.5', '2027-04-01:1.5', '2027-04-02:1']);
  assert.equal(r.byRole.qa.gapDays, 3);
  assert.equal(r.coverage.qa['2027-03-23'].gap, false);
});

test('a day when nobody works is not a gap', () => {
  const holidays = A.buildHolidayIndex(HOL);
  const r = A.computeTeamPeriod({
    projectKey: 'X', start: '2027-03-26', end: '2027-03-26', holidays,
    members: [{ accountId: 'q', role: 'qa', allocationPct: 100 }, { accountId: 'd', role: 'dev', allocationPct: 100 }],
    persons: { q: { region: 'ZA' }, d: { region: 'AU-NSW' } },
    roleMinimums: { qa: 1 },
  });
  assert.equal(r.gaps.length, 0);
});

test('same-team cover moves a person to the covered role; external cover adds a day', () => {
  const sameTeam = sprint14({ coversIn: [{ role: 'qa', start: '2027-03-22', end: '2027-03-22', coverAccountId: 'dev3', status: 'confirmed' }] });
  assert.equal(sameTeam.coverage.qa['2027-03-22'].gap, false);
  assert.equal(sameTeam.rows.find(x => x.accountId === 'dev3').states['2027-03-22'].s, 'cov');
  assert.equal(sameTeam.totals.A, sprint14().totals.A); // still working for the team

  const ext = sprint14({ coversIn: [{ role: 'qa', start: '2027-03-26', end: '2027-03-29', coverAccountId: 'other', fromProjectKey: 'ZEN', status: 'confirmed' }] });
  assert.equal(ext.coverage.qa['2027-03-26'].gap, false);
  assert.equal(ext.coverage.qa['2027-03-29'].gap, false);
  assert.equal(ext.totals.A, sprint14().totals.A + 2); // Fri + Mon, weekend skipped

  const proposed = sprint14({ coversIn: [{ role: 'qa', start: '2027-03-26', end: '2027-03-26', coverAccountId: 'other', status: 'proposed' }] });
  assert.equal(proposed.coverage.qa['2027-03-26'].gap, true);
});

test('covering another team takes the day away from the home team', () => {
  const holidays = A.buildHolidayIndex(HOL);
  const r = A.computeTeamPeriod({
    projectKey: 'ZEN', start: '2027-03-22', end: '2027-03-22', holidays,
    members: [{ accountId: 'k', role: 'qa', allocationPct: 100 }],
    persons: { k: { region: 'US', covers: [{ projectKey: 'APO', fromProjectKey: 'ZEN', role: 'qa', start: '2027-03-22', end: '2027-03-22', status: 'confirmed' }] } },
  });
  assert.equal(r.rows[0].states['2027-03-22'].s, 'away-cover');
  assert.equal(r.totals.A, 0);
});

test('cover borrowed from another team, or same-team cover elsewhere, leaves this team alone', () => {
  const holidays = A.buildHolidayIndex(HOL);
  const run = covers => A.computeTeamPeriod({
    projectKey: 'ZEN', start: '2027-03-22', end: '2027-03-22', holidays,
    members: [{ accountId: 'k', role: 'qa', allocationPct: 100 }],
    persons: { k: { region: 'US', covers } },
  }).rows[0].states['2027-03-22'].s;
  // Same-team cover on APO (fromProjectKey null) must not take the day from ZEN.
  assert.equal(run([{ projectKey: 'APO', fromProjectKey: null, role: 'qa', start: '2027-03-22', end: '2027-03-22', status: 'confirmed' }]), 'av');
  // Borrowed from a third team (ATL), not ZEN: ZEN keeps the day.
  assert.equal(run([{ projectKey: 'APO', fromProjectKey: 'ATL', role: 'qa', start: '2027-03-22', end: '2027-03-22', status: 'confirmed' }]), 'av');
});

test('membership dates bound who counts', () => {
  const holidays = A.buildHolidayIndex(HOL);
  const r = A.computeTeamPeriod({
    projectKey: 'X', start: '2027-03-22', end: '2027-03-26', holidays,
    members: [{ accountId: 'u', role: 'dev', allocationPct: 100, from: '2027-03-24' }],
    persons: { u: { region: 'US' } },
  });
  assert.equal(r.rows[0].stats.max, 3);
  assert.equal(r.rows[0].states['2027-03-22'].s, 'out');
});

test('previewLeave counts only working days', () => {
  const holidays = A.buildHolidayIndex(HOL);
  const p = A.previewLeave({ person: { region: 'AU-NSW' }, block: { start: '2027-03-25', end: '2027-04-02', endHalf: true }, holidays });
  assert.deepEqual(p, { counted: 4.5, skippedNonWorking: 2, holidays: ['Good Friday', 'Easter Monday'] });
});

test('teamFte', () => {
  const fte = A.teamFte([{ accountId: 'a', allocationPct: 50 }, { accountId: 'b', allocationPct: 100, to: '2027-01-01' }],
    { a: { workDays: [1, 2, 3, 4] } }, '2027-03-01');
  assert.equal(fte, 0.4);
});

test('bundled holiday file covers every region for 2026–2029', () => {
  const data = require('./holidays/holidays.json');
  assert.deepEqual(data.years, [2026, 2027, 2028, 2029]);
  assert.equal(Object.keys(data.days).length, data.regions.length);
  for (const r of data.regions) {
    const list = data.days[r.code] || [];
    assert.ok(list.length > 0, `no holidays for ${r.code}`);
    let prev = '';
    for (const [d, name, flags = ''] of list) {
      assert.ok(A.isISODate(d), `${r.code} ${d}`);
      assert.ok(A.isWeekday(d), `${r.code} ${d} is a weekend`);
      assert.ok(d > prev, `${r.code} ${d} is out of order or repeated`);
      assert.ok(typeof name === 'string' && name.trim(), `${r.code} ${d} has no name`);
      assert.match(flags, /^[se]*$/, `${r.code} ${d} has unknown flags`);
      prev = d;
    }
    for (const y of data.years) assert.ok(list.some(([d]) => d.startsWith(`${y}-`)), `${r.code} has nothing in ${y}`);
  }
  assert.ok(!/date-holidays|CC-BY-SA/i.test(data.source), 'holiday data must not come from a share-alike dataset');
});

test('bundled holidays match dates confirmed on official government pages', () => {
  const data = require('./holidays/holidays.json');
  const has = (region, date) => data.days[region].some(([d]) => d === date);
  // Spot checks read off the official pages listed in src/holidays/SOURCES.md.
  const confirmed = {
    'AU-ACT': ['2027-05-31', '2028-03-13', '2029-05-28'],
    'AU-NSW': ['2026-04-27', '2026-12-28', '2027-04-26', '2027-12-28'],
    'AU-NT': ['2027-08-02', '2028-05-01'],
    'AU-QLD': ['2027-10-04', '2028-01-03', '2029-05-07'],
    'AU-SA': ['2027-03-08', '2027-12-28', '2028-10-02'],
    'AU-TAS': ['2027-03-08', '2029-03-12'],
    'AU-VIC': ['2026-09-25', '2027-11-02', '2028-03-13'],
    'AU-WA': ['2026-09-28', '2027-09-27', '2028-11-13', '2029-03-19'],
    NZ: ['2026-07-10', '2027-06-25', '2028-07-14', '2029-07-06', '2027-01-04'],
    'NZ-STL': ['2027-03-30'],
    'NZ-CAN': ['2027-11-12'],
    US: ['2026-07-03', '2027-06-18', '2027-12-31', '2028-11-10', '2029-11-12'],
    ZA: ['2026-08-10', '2027-03-22', '2027-12-27'],
    PH: ['2026-03-20', '2026-05-27', '2027-03-25', '2027-08-30', '2027-11-02', '2027-12-24'],
    FJ: ['2026-05-15', '2026-11-09', '2027-05-14', '2027-05-28', '2027-10-11', '2027-10-29'],
  };
  for (const [region, dates] of Object.entries(confirmed)) for (const d of dates) assert.ok(has(region, d), `${region} missing ${d}`);
  // Not whole-day public holidays: evening-only days, the NSW bank holiday, and Fiji's former Constitution Day.
  assert.ok(!has('AU-SA', '2027-12-24') && !has('AU-NT', '2027-12-31') && !has('AU-NSW', '2027-08-02') && !has('FJ', '2027-09-07'));
});
