import test from 'node:test';
import assert from 'node:assert/strict';
import {
  scoreSourceSmartMoney,
  smartMoneyVerdict,
  sourceQualifiesForTrackRecord,
  toOpenSmartCall,
  toSmartCall,
  type SmartCall,
} from '@/lib/leaderboard';

// Same clock the freshness tests use, so a fresh open is inside 30 days and
// has been held well past the 21-day minimum.
const NOW = Date.parse('2026-12-08T15:00:00.000Z');

function daysAgo(days: number): string {
  return new Date(NOW - days * 86_400_000).toISOString().slice(0, 10);
}

type Closed = Parameters<typeof toSmartCall>[0];
type Open = Parameters<typeof toOpenSmartCall>[0];

// Five closed wins clear minClosed and the month gates but not minEffectiveCalls
// (weight 5 < 10). Twelve fresh opens at half weight are what makes this source
// SMART_MONEY — the fusionptcapital shape, where dropping the opens flips the badge.
const closed: Closed[] = ['2026-01-25', '2026-01-31', '2026-02-15', '2026-02-20', '2026-02-28'].map((exit) => ({
  outcome: 'win',
  entry_date: '2026-01-01',
  exit_date: exit,
  is_reaction: false,
  alpha_pct: 12,
}));

const opens: Open[] = Array.from({ length: 12 }, () => ({
  since: '2026-06-01',
  last_mentioned: daysAgo(10),
  is_reaction: false as boolean | null,
  mark_alpha_pct: 8,
}));

test('source route keeps fresh open calls and matches the leaderboard badge', () => {
  // /api/sources/[handle] calls scoreSourceSmartMoney. Leaderboard and MCP
  // (get_source / get_ticker / get_lens_signals) score the same rows through
  // toSmartCall + toOpenSmartCall and smartMoneyVerdict.
  const viaRoute = scoreSourceSmartMoney(closed, opens, { now: NOW });
  const calls: SmartCall[] = [];
  for (const row of closed) {
    const call = toSmartCall(row);
    if (call) calls.push(call);
  }
  for (const row of opens) {
    const call = toOpenSmartCall(row, { now: NOW });
    if (call) calls.push(call);
  }
  const viaLeaderboard = smartMoneyVerdict(calls);

  assert.ok(viaRoute.smart);
  assert.equal(viaRoute.smart!.open, 12);
  assert.equal(viaRoute.is_smart_money, true);
  assert.equal(viaRoute.is_smart_money, viaLeaderboard.is_smart_money);
  assert.equal(viaRoute.smart!.open, viaLeaderboard.smart!.open);
  assert.equal(viaRoute.smart!.effective_calls, viaLeaderboard.smart!.effective_calls);

  // Without the opens the book is not smart money — so a route that drops them
  // (the old `.map(toOpenSmartCall)`, which passed the array index as `now`)
  // would disagree with the leaderboard.
  const closedOnly = scoreSourceSmartMoney(closed, [], { now: NOW });
  assert.equal(closedOnly.is_smart_money, false);
  assert.equal(closedOnly.smart!.open, 0);
});

test('a reporter is not SMART_MONEY even when the book would otherwise pass', () => {
  const analyst = scoreSourceSmartMoney(closed, opens, { now: NOW, reporter: false });
  const reporter = scoreSourceSmartMoney(closed, opens, { now: NOW, reporter: true });
  assert.equal(analyst.is_smart_money, true);
  assert.equal(reporter.is_smart_money, false);
  assert.equal(reporter.smart_summary, null);
  // Closed history is still scored; only the badge is withheld.
  assert.equal(reporter.smart!.closed, analyst.smart!.closed);
  assert.equal(smartMoneyVerdict([], { reporter: true }).is_smart_money, false);
});

test('map cannot pass the array index as the open-call clock', () => {
  // @ts-expect-error the clock is an object; Array.map's index must not type-check as `now`
  opens.map(toOpenSmartCall);
});

test('a quiet book still has a lookup track record, and the 20-gate ignores stale rows', () => {
  // YouTube channels whose open rows are all expired used to fall out of
  // getSourceHitRates(1) and come back as track_record: null. A stored book
  // is eligible data for a lookup. It does not clear the leaderboard's 20.
  assert.equal(sourceQualifiesForTrackRecord(0, 8, 0, 1), true);
  assert.equal(sourceQualifiesForTrackRecord(0, 8, 0, 20), false);
  assert.equal(sourceQualifiesForTrackRecord(20, 40, 0, 20), true);
  assert.equal(sourceQualifiesForTrackRecord(0, 0, 3, 20), true);
  assert.equal(sourceQualifiesForTrackRecord(0, 0, 0, 1), false);
});
