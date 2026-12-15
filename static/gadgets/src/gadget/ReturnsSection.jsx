import React, { useState } from 'react';
import IssueLink from './IssueLink';

const RED_HDR = '#C00000';
const RED_ZEBRA = '#FCE4D633';

const td = { padding: '5px 10px', borderTop: '1px solid var(--border)' };

function fmtDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('en-AU', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}

function Chip({ label, value }) {
  return (
    <span style={{ fontSize: 11, border: '1px solid var(--border)', borderRadius: 12, padding: '2px 10px', color: 'var(--text)' }}>
      <strong>{value}</strong> <span style={{ color: 'var(--text-subtlest)' }}>{label}</span>
    </span>
  );
}

// Parent-ticket rollup of Return subtasks for TRI Rework / TRI Kanban Rework.
// `returns` is the resolver's `data.returns` ({ enabled, totalReturns,
// totalMoves, byParent }). Renders nothing when the gadget has no Return type
// configured, so unconfigured gadgets look exactly as they did before.
export default function ReturnsSection({ returns }) {
  const [open, setOpen] = useState({});
  if (!returns?.enabled) return null;
  const { totalReturns, totalMoves, byParent } = returns;

  return (
    <div style={{ marginTop: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 13, fontWeight: 700 }}>Returns</div>
        <Chip label={`return${totalReturns === 1 ? '' : 's'}`} value={totalReturns} />
        <Chip label={`backward move${totalMoves === 1 ? '' : 's'}`} value={totalMoves} />
        <Chip label={`ticket${byParent.length === 1 ? '' : 's'} affected`} value={byParent.length} />
      </div>
      <div style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 4 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr>
              {['Ticket', 'Title', 'Returns', 'Moves'].map(h => (
                <th key={h} style={{
                  background: RED_HDR, color: '#FFFFFF', fontWeight: 700,
                  textAlign: (h === 'Ticket' || h === 'Title') ? 'left' : 'center',
                  padding: '6px 10px', position: 'sticky', top: 0,
                }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {byParent.length === 0 && (
              <tr><td colSpan={4} style={{ padding: 10, textAlign: 'center', color: 'var(--text-subtlest)', fontStyle: 'italic' }}>No returns.</td></tr>
            )}
            {byParent.map((g, i) => {
              const isOpen = !!open[g.parentKey];
              const hasParent = g.parentKey !== '(no parent)';
              return (
                <React.Fragment key={g.parentKey}>
                  <tr style={{ background: i % 2 === 1 ? RED_ZEBRA : 'transparent' }}>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>
                      <button
                        onClick={() => setOpen(o => ({ ...o, [g.parentKey]: !o[g.parentKey] }))}
                        title={isOpen ? 'Hide returns' : 'Show returns'}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-subtlest)', padding: '0 4px 0 0', fontSize: 11 }}
                      >{isOpen ? '▾' : '▸'}</button>
                      {hasParent ? <IssueLink issueKey={g.parentKey} /> : <span style={{ fontStyle: 'italic' }}>{g.parentKey}</span>}
                    </td>
                    <td style={td}>{g.parentSummary}</td>
                    <td style={{ ...td, textAlign: 'center', fontWeight: 600 }}>{g.returnCount}</td>
                    <td style={{ ...td, textAlign: 'center', fontWeight: 600 }}>{g.moveCount}</td>
                  </tr>
                  {isOpen && g.returns.map(r => (
                    <tr key={r.key}>
                      <td style={{ ...td, paddingLeft: 28, whiteSpace: 'nowrap' }}><IssueLink issueKey={r.key} /></td>
                      <td style={td}>
                        {r.summary}
                        <div style={{ fontSize: 11, color: 'var(--text-subtlest)' }}>
                          {r.currentStatus}
                          {r.moves.map((m, j) => (
                            <span key={j}> · {fmtDate(m.ts)}: {m.from} → {m.to}</span>
                          ))}
                        </div>
                      </td>
                      <td style={{ ...td, textAlign: 'center' }}>—</td>
                      <td style={{ ...td, textAlign: 'center' }}>{r.moves.length}</td>
                    </tr>
                  ))}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
