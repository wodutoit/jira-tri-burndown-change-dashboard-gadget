const test = require('node:test');
const assert = require('node:assert/strict');
const { computeReturnsData, isReturnIssue, isBackwardMove } = require('./returns');

const MAP = {
  'To Do': 'backlog', 'In Progress': 'dev', 'Blocked': 'blocked', 'Code Review': 'review',
  'Testing': 'test', 'Done': 'done', 'Not Required': 'excluded',
};
const tr = (ts, from, to) => ({ ts, from, to });

// Shapes taken from the real APO / DEV4 Return subtasks.
const apo1965 = {
  issueType: 'Return', parentKey: 'APO-1821', parentSummary: 'BTPS2334 - Error in Delivery Docket Backorders',
  summary: 'Failed Cases', created: '2026-12-02T14:48+1100', currentStatus: 'Done',
  transitions: [
    tr('2026-12-03T18:10+1100', 'In Progress', 'Code Review'),
    tr('2026-12-04T09:56+1100', 'Code Review', 'Testing'),
    tr('2026-12-04T11:25+1100', 'Testing', 'In Progress'),          // backward
    tr('2026-12-07T16:01+1100', 'In Progress', 'Code Review'),
    tr('2026-12-07T16:18+1100', 'Code Review', 'Testing'),
    tr('2026-12-08T16:07+1100', 'Testing', 'Done'),
  ],
};
const dev4_1925 = {
  issueType: 'Return', parentKey: 'DEV4-1672', parentSummary: 'Future Price Review screen showing $0 sell price',
  summary: 'AC07', created: '2026-12-02T12:40+1100', currentStatus: 'Done',
  transitions: [
    tr('2026-12-02T22:04+1100', 'In Progress', 'Code Review'),
    tr('2026-12-07T12:47+1100', 'Code Review', 'In Progress'),      // backward
    tr('2026-12-07T16:12+1100', 'In Progress', 'Code Review'),
    tr('2026-12-08T08:26+1100', 'Code Review', 'Testing'),
    tr('2026-12-09T08:41+1100', 'Testing', 'Done'),
  ],
};
const dev4_1889 = {
  issueType: 'Return', parentKey: 'DEV4-1672', parentSummary: 'Future Price Review screen showing $0 sell price',
  summary: 'TEST PLEASE IGNORE', currentStatus: 'Not Required',
  transitions: [tr('2026-11-26T10:00+1100', 'Testing', 'In Progress'), tr('2026-11-26T10:05+1100', 'In Progress', 'Not Required')],
};
const parentBug = {
  issueType: 'Bug', parentKey: null, summary: 'Parent', currentStatus: 'Done',
  transitions: [tr('2026-12-01T15:16+1100', 'Code Review', 'Testing'), tr('2026-12-08T16:08+1100', 'Testing', 'Done')],
};

test('backward means moving to an earlier ranked phase; blocked/excluded are unranked', () => {
  assert.equal(isBackwardMove('test', 'dev'), true);
  assert.equal(isBackwardMove('review', 'dev'), true);
  assert.equal(isBackwardMove('dev', 'review'), false);
  assert.equal(isBackwardMove('test', 'test'), false);
  assert.equal(isBackwardMove('dev', 'blocked'), false);
  assert.equal(isBackwardMove('blocked', 'dev'), false);
  assert.equal(isBackwardMove('test', 'excluded'), false);
  assert.equal(isBackwardMove('done', 'dev'), true); // reopened
  assert.equal(isBackwardMove(undefined, 'dev'), false);
});

test('blank return type disables the feature entirely', () => {
  for (const t of ['', '  ', null, undefined]) {
    assert.deepEqual(computeReturnsData({ 'APO-1965': apo1965 }, MAP, t),
      { enabled: false, totalReturns: 0, totalMoves: 0, byParent: [] });
  }
});

test('issue type matching is case/space insensitive and exact otherwise', () => {
  assert.equal(isReturnIssue({ issueType: 'Return' }, ' return '), true);
  assert.equal(isReturnIssue({ issueType: 'Returns' }, 'Return'), false);
  assert.equal(isReturnIssue({ issueType: null }, 'Return'), false);
});

test('APO-1965: one return, one backward move (Testing → In Progress)', () => {
  const r = computeReturnsData({ 'APO-1965': apo1965, 'APO-1821': parentBug }, MAP, 'Return');
  assert.equal(r.totalReturns, 1);
  assert.equal(r.totalMoves, 1);
  assert.equal(r.byParent.length, 1);
  assert.equal(r.byParent[0].parentKey, 'APO-1821');
  assert.deepEqual(r.byParent[0].returns[0].moves, [{ ts: '2026-12-04T11:25+1100', from: 'Testing', to: 'In Progress' }]);
});

test('DEV4-1925: a Code Review → In Progress bounce counts', () => {
  const r = computeReturnsData({ 'DEV4-1925': dev4_1925 }, MAP, 'Return');
  assert.equal(r.totalMoves, 1);
  assert.equal(r.byParent[0].returns[0].moves[0].from, 'Code Review');
});

test('Returns in an excluded status are dropped, including their moves', () => {
  const r = computeReturnsData({ 'DEV4-1925': dev4_1925, 'DEV4-1889': dev4_1889 }, MAP, 'Return');
  assert.equal(r.totalReturns, 1);
  assert.equal(r.byParent[0].returnCount, 1);
  assert.equal(r.byParent[0].returns[0].key, 'DEV4-1925');
});

test('several Returns on one parent are grouped; groups sorted by moves desc', () => {
  const second = { ...dev4_1925, summary: 'AC08', transitions: [tr('2026-12-03T10:00+1100', 'Testing', 'In Progress'), tr('2026-12-03T11:00+1100', 'Testing', 'Code Review')] };
  const r = computeReturnsData({ 'DEV4-1925': dev4_1925, 'DEV4-1926': second, 'APO-1965': apo1965 }, MAP, 'Return');
  assert.equal(r.totalReturns, 3);
  assert.equal(r.totalMoves, 4);
  assert.equal(r.byParent[0].parentKey, 'DEV4-1672');
  assert.equal(r.byParent[0].returnCount, 2);
  assert.equal(r.byParent[0].moveCount, 3);
  assert.deepEqual(r.byParent[0].returns.map(x => x.key), ['DEV4-1925', 'DEV4-1926']);
});

test('a Return with no parent is grouped under a placeholder, not dropped', () => {
  const orphan = { ...apo1965, parentKey: null, parentSummary: '' };
  const r = computeReturnsData({ 'APO-1': orphan }, MAP, 'Return');
  assert.equal(r.byParent[0].parentKey, '(no parent)');
});

test('non-Return issues never contribute', () => {
  const r = computeReturnsData({ 'APO-1821': parentBug }, MAP, 'Return');
  assert.equal(r.enabled, true);
  assert.equal(r.totalReturns, 0);
  assert.deepEqual(r.byParent, []);
});
