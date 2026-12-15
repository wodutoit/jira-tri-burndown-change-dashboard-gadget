// Shared helpers for the Team Availability UI. Date-only strings everywhere;
// arithmetic goes through Date.UTC built from the string's own parts so no
// local time zone can shift a day (see PROJECT-CONTEXT bugs #3 and #8).

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function toUtcMs(iso) { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); }
export function addDaysISO(iso, n) { return new Date(toUtcMs(iso) + n * 864e5).toISOString().slice(0, 10); }
export function dowISO(iso) { return new Date(toUtcMs(iso)).getUTCDay(); }
export function dayName(iso) { return DAY_NAMES[dowISO(iso)]; }
export function fmtDay(iso) { if (!iso) return ''; const [, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]}`; }
export function fmtRange(a, b) { return a && b ? `${fmtDay(a)} – ${fmtDay(b)}` : ''; }

// The viewer's local calendar date of a Jira sprint timestamp. Kanban
// iteration dates are already date-only and pass through.
export function localDateOfTs(ts) {
  if (!ts) return null;
  if (ISO_RE.test(ts)) return ts;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
// Minutes east of UTC, for resolvers that convert sprint timestamps themselves.
export function utcOffsetMinutes() { return -new Date().getTimezoneOffset(); }

export function periodFromRow(row) {
  const start = localDateOfTs(row.startDate);
  // The planned end date: availability is about the days the team planned to work.
  const end = localDateOfTs(row.endDate);
  if (!start || !end || end < start) return null;
  return { id: String(row.id), name: row.name, state: row.state || row.status, start, end, releaseId: row.releaseId ?? null, capacitySp: row.capacitySp ?? null };
}

export const pct = f => `${Math.round((f || 0) * 100)}%`;
export const n1 = x => String(Math.round((x || 0) * 10) / 10);
export function toneOf(f) { return f >= 0.9 ? 'ok' : f >= 0.75 ? 'warn' : 'bad'; }
export const TONE = {
  ok: { bg: 'var(--ok-bg)', text: 'var(--ok-text)', bar: 'var(--ok)' },
  warn: { bg: 'var(--filling-bg)', text: 'var(--filling-text)', bar: 'var(--filling)' },
  bad: { bg: 'var(--over-bg)', text: 'var(--over-text)', bar: 'var(--over)' },
};
export function roleName(roles, id) { return roles?.find(r => r.id === id)?.name || id || '—'; }
export function initials(name) { return String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?'; }

// Stable colour per account, from the existing team palette tokens.
const AVATAR_COLOURS = ['var(--team-1)', 'var(--team-5)', 'var(--team-6)', 'var(--ok-text)', 'var(--filling-text)', 'var(--over-text)', 'var(--text-subtle)'];
export function avatarColour(id) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR_COLOURS[h % AVATAR_COLOURS.length];
}

// Picks the period to open on: the active one, else the next future one, else the latest.
export function defaultPeriodIndex(periods, todayISO) {
  const active = periods.findIndex(p => p.state === 'active');
  if (active >= 0) return active;
  const current = periods.findIndex(p => p.start <= todayISO && p.end >= todayISO);
  if (current >= 0) return current;
  const next = periods.findIndex(p => p.start > todayISO);
  if (next >= 0) return next;
  return Math.max(0, periods.length - 1);
}

export const WORKDAY_LABELS = [[1, 'M'], [2, 'T'], [3, 'W'], [4, 'T'], [5, 'F']];
