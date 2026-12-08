import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { MCP_TOOLS, guardToolCall } from '../mcp/guard';
import {
  assertAllowedArgs, normalizeTickers, encodeCursor, decodeCursor, resolveWindow, assembleChanges,
  loggableArgs, GET_CHANGES_ARGS, filterKnownInWindow, PORTFOLIO_FIELDS, ConnectorInputError, MAX_TICKERS,
} from './changes';

test('portfolio-shaped fields are rejected with a privacy message', () => {
  for (const f of ['qty', 'shares', 'weight', 'value', 'cost_basis', 'balance', 'account']) {
    assert.ok(PORTFOLIO_FIELDS.includes(f));
    assert.throws(() => assertAllowedArgs({ tickers: ['NVDA'], [f]: 1 }, GET_CHANGES_ARGS), (e: Error) => e instanceof ConnectorInputError && /only accepts ticker symbols/.test(e.message));
  }
  assert.throws(() => assertAllowedArgs({ tickers: ['NVDA'], foo: 1 }, GET_CHANGES_ARGS), /Unknown argument/);
  assert.deepEqual(assertAllowedArgs({ tickers: ['NVDA'], since: '2026-12-01' }, GET_CHANGES_ARGS), { tickers: ['NVDA'], since: '2026-12-01' });
});

test('tickers: strings only, normalized, deduped, capped', () => {
  assert.deepEqual(normalizeTickers(['$nvda', 'NVDA', ' btc ', 'BRK.B']), ['NVDA', 'BTC', 'BRK.B']);
  assert.throws(() => normalizeTickers([{ ticker: 'NVDA', qty: 10 }]), /plain symbol strings/);
  assert.throws(() => normalizeTickers([]), /non-empty/);
  assert.throws(() => normalizeTickers(['NVDA 100 shares']), /not a ticker/);
  assert.throws(() => normalizeTickers(Array.from({ length: MAX_TICKERS + 1 }, (_, i) => `T${i}`)), /at most 50/);
});

test('cursor round-trips and rejects junk', () => {
  const iso = '2026-12-08T15:00:00.000Z';
  assert.equal(decodeCursor(encodeCursor(iso)), iso);
  assert.throws(() => decodeCursor('nope'), /invalid cursor/);
  assert.throws(() => decodeCursor('mjc1.' + Buffer.from('not a date').toString('base64url')), /invalid cursor/);
});

test('window: default 7d, max 30d, since xor cursor', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  assert.deepEqual(resolveWindow({}, now), { from: '2026-12-01T12:00:00.000Z', to: '2026-12-08T12:00:00.000Z' });
  assert.throws(() => resolveWindow({ since: '2026-10-01' }, now), /at most 30 days/);
  assert.throws(() => resolveWindow({ since: 'yesterday' }, now), /ISO/);
  assert.throws(() => resolveWindow({ since: '2026-12-01', cursor: encodeCursor('2026-12-02T00:00:00Z') }, now), /either since or cursor/);
  assert.equal(resolveWindow({ cursor: encodeCursor('2026-12-07T00:00:00.000Z') }, now).from, '2026-12-07T00:00:00.000Z');
});

test('private tools log ticker count only', () => {
  assert.deepEqual(loggableArgs('get_changes', { tickers: ['NVDA', 'LLY'], since: 'x' }), { ticker_count: 2 });
  assert.deepEqual(loggableArgs('get_ticker', { ticker: 'NVDA' }), { ticker: 'NVDA' });
});

const base = () => ({
  rows: new Map<string, any>([['NVDA', { ticker: 'NVDA', phase: 'running', social: { bull: 4, bear: 0, neutral: 0, net: 1 } }]]),
  handles: new Map([['a', { handle: 'alice', reporter: false }], ['b', { handle: 'bob', reporter: false }], ['w', { handle: 'wire', reporter: true }]]),
  smart: new Set(['a']),
  tracked: new Set<string>(),
});

test('assembly: phase turn, new call, flip, close, reporter excluded, unknown ticker', () => {
  const out = assembleChanges({
    ...base(),
    tickers: ['NVDA', 'ZZZZ'],
    turns: [{ ticker: 'NVDA', from_phase: 'basing', to_phase: 'running', as_of: '2026-12-03' }],
    newPositions: [
      { source_id: 'a', ticker: 'NVDA', stance: 'bullish', since: '2026-12-04', conviction: 4, note: 'AI capex' },
      { source_id: 'b', ticker: 'NVDA', stance: 'bullish', since: '2026-12-05', conviction: null, note: null },
      { source_id: 'w', ticker: 'NVDA', stance: 'bullish', since: '2026-12-05', conviction: null, note: null },
    ],
    closed: [{ source_id: 'b', ticker: 'NVDA', stance: 'bearish', exit_date: '2026-12-05T10:00:00Z', close_reason: 'flip', outcome: 'loss', return_pct: -8.04, alpha_pct: -5 }],
  });
  assert.deepEqual(out[1], { ticker: 'ZZZZ', tracked: false });
  const n = out[0];
  assert.deepEqual(n.changes!.map((e) => e.type), ['stance_flip', 'new_call', 'phase_change']);
  assert.equal((n.changes![0] as any).from_stance, 'bearish');
  assert.equal((n.changes![0] as any).closed_return_pct, -8);
  assert.ok(!JSON.stringify(n).includes('wire'));
  assert.match(n.summary!, /phase turned basing → running; 1 new call \(1 bullish; incl\. smart money\); 1 voice flipped\. Crowd now bullish\./);
});

test('assembly: empty window', () => {
  const [n] = assembleChanges({ ...base(), tickers: ['NVDA'], turns: [], newPositions: [], closed: [] });
  assert.deepEqual(n.changes, []);
  assert.equal(n.summary, 'No changes. Phase running, crowd bullish.');
});

test('connector code never touches trading or brokerage data', () => {
  const files = [path.join(__dirname, 'changes.ts'), path.join(__dirname, '../../app/api/mcp/route.ts')];
  for (const f of readdirSync(__dirname)) if (f.endsWith('.ts') && !f.endsWith('.test.ts')) files.push(path.join(__dirname, f));
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.ok(!/from ['"](@\/lib\/trading|\.\.?\/.*trading)/.test(src), `${f} imports trading code`);
    assert.ok(!/from\(['"](trading_[a-z_]+|broker_accounts|trades)['"]\)/.test(src), `${f} reads trading tables`);
  }
});

test('get_changes schema is strict and logs ticker count only', () => {
  const tool = MCP_TOOLS.find((t) => t.name === 'get_changes');
  assert.ok(tool);
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(tool.inputSchema.required, ['tickers']);
  const tickers = Array.from({ length: 50 }, (_, i) => `T${i}`);
  const g = guardToolCall({ name: 'get_changes', arguments: { tickers, since: '2026-12-01' } });
  assert.ok(g.ok);
  assert.deepEqual(g.logArgs, { tickers_count: 50, since: '2026-12-01' });
  assert.equal(guardToolCall({ name: 'get_changes', arguments: { tickers: ['NVDA'], qty: 3 } }).ok, false);
  assert.equal(guardToolCall({ name: 'get_changes', arguments: { tickers: [{ ticker: 'NVDA', weight: 0.2 }] } }).ok, false);
  assert.equal(guardToolCall({ name: 'get_changes', arguments: { tickers: [...tickers, 'X'] } }).ok, false);
});

test('window filter uses knowledge time, so a cursor never repeats events', () => {
  const from = '2026-12-08T18:00:00Z', to = '2026-12-09T18:00:00Z';
  const turns = [
    { ticker: 'X', from_phase: 'a', to_phase: 'b', as_of: '2026-12-08', created_at: '2026-12-08T23:00:00Z' }, // computed after cursor → keep
    { ticker: 'X', from_phase: 'b', to_phase: 'c', as_of: '2026-12-08', created_at: '2026-12-08T10:00:00Z' }, // before cursor → drop
  ];
  const positions = [
    { source_id: 's1', ticker: 'X', stance: 'bullish', since: '2026-12-08', conviction: null, note: null, created_at: '2026-12-08T12:00:00Z' }, // seen before cursor → drop
    { source_id: 's2', ticker: 'X', stance: 'bullish', since: '2026-12-08', conviction: null, note: null, created_at: '2026-08-01T00:00:00Z' }, // reopened via flip after cursor → keep
    { source_id: 's3', ticker: 'X', stance: 'bearish', since: '2026-12-09', conviction: null, note: null, created_at: '2026-12-09T09:00:00Z' }, // new → keep
  ];
  const closed = [
    { source_id: 's2', ticker: 'X', stance: 'bearish', exit_date: '2026-12-08T20:00:00Z', close_reason: 'flip', outcome: 'loss', return_pct: -2, alpha_pct: null },
    { source_id: 's4', ticker: 'X', stance: 'bullish', exit_date: '2026-12-08T17:00:00Z', close_reason: 'stale', outcome: 'win', return_pct: 5, alpha_pct: 1 }, // before cursor → drop
  ];
  const r = filterKnownInWindow(from, to, turns, positions, closed);
  assert.deepEqual(r.turns.map((x) => x.to_phase), ['b']);
  assert.deepEqual(r.positions.map((p) => p.source_id), ['s2', 's3']);
  assert.deepEqual(r.closed.map((o) => o.source_id), ['s2']);
});
