// Pure "Return" subtask helpers for TRI Rework / TRI Kanban Rework — no
// Forge/Jira imports, so they can be unit tested with `node --test`.
//
// A Return is a subtask raised against a ticket that failed testing/review. It
// has its own status lifecycle (e.g. In Progress → Code Review → Testing → back
// to In Progress → ... → Done), so the parent ticket itself often never
// bounces: the failure is recorded only as the Return and its own backward
// moves. Which issue type is a Return is a per-gadget setting (`returnType`),
// never hardcoded; blank means the feature is off and nothing changes.

const NO_PARENT = '(no parent)';

// Order of the phases a Return moves through. A "backward" move is a transition
// to a lower-ranked phase. `blocked` and `excluded` are deliberately unranked:
// Dev → Blocked is not a bounce, and a move into/out of an excluded status is
// a cancellation, not rework.
const PHASE_RANK = { backlog: 0, dev: 1, review: 2, test: 3, done: 4 };

const normType = (s) => String(s ?? '').trim().toLowerCase();

function isReturnIssue(issue, returnType) {
  const want = normType(returnType);
  return !!want && normType(issue?.issueType) === want;
}

// True if moving `from` → `to` goes to an earlier phase of the ladder.
function isBackwardMove(fromPhase, toPhase) {
  const f = PHASE_RANK[fromPhase];
  const t = PHASE_RANK[toPhase];
  return f !== undefined && t !== undefined && t < f;
}

// A Return's backward status transitions, oldest first: [{ ts, from, to }].
function backwardMoves(issue, statusMapping) {
  const moves = [];
  for (const t of issue.transitions || []) {
    if (isBackwardMove(statusMapping[t.from], statusMapping[t.to])) {
      moves.push({ ts: t.ts, from: t.from, to: t.to });
    }
  }
  return moves;
}

// Groups Returns by the ticket they were raised against.
//   issueData     { [key]: { issueType, parentKey, parentSummary, summary, created,
//                            currentStatus, transitions } }  (already windowed by the caller)
//   statusMapping { [statusName]: phase }
// Returns whose *current* status maps to `excluded` (cancelled / "test please
// ignore") are dropped. Returns { enabled, totalReturns, totalMoves, byParent }
// with byParent sorted by moves (desc), then returns (desc), then parent key.
function computeReturnsData(issueData, statusMapping, returnType) {
  const empty = { enabled: false, totalReturns: 0, totalMoves: 0, byParent: [] };
  if (!normType(returnType)) return empty;

  const groups = new Map();
  let totalReturns = 0;
  let totalMoves = 0;

  for (const [key, issue] of Object.entries(issueData || {})) {
    if (!isReturnIssue(issue, returnType)) continue;
    if (statusMapping[issue.currentStatus] === 'excluded') continue;

    const moves = backwardMoves(issue, statusMapping);
    const parentKey = issue.parentKey || NO_PARENT;
    let g = groups.get(parentKey);
    if (!g) {
      g = { parentKey, parentSummary: issue.parentSummary || '', returnCount: 0, moveCount: 0, returns: [] };
      groups.set(parentKey, g);
    }
    g.returnCount += 1;
    g.moveCount += moves.length;
    g.returns.push({
      key,
      summary: issue.summary || '',
      created: issue.created || null,
      currentStatus: issue.currentStatus || null,
      moves,
    });
    totalReturns += 1;
    totalMoves += moves.length;
  }

  const byParent = [...groups.values()];
  for (const g of byParent) g.returns.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  byParent.sort((a, b) =>
    b.moveCount - a.moveCount || b.returnCount - a.returnCount || a.parentKey.localeCompare(b.parentKey, undefined, { numeric: true }));

  return { enabled: true, totalReturns, totalMoves, byParent };
}

module.exports = { computeReturnsData, isReturnIssue, isBackwardMove, backwardMoves, PHASE_RANK, NO_PARENT };
