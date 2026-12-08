import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  POSITION_EXPIRY_DAYS,
  SMART_MONEY_OPEN_FRESH_DAYS,
  activePositions,
  isOpenCallFresh,
  isPositionActive,
  isPositionExpired,
  positionActiveSince,
  positionAgeDays,
} from './position-freshness';
import { isSmartMoney, smartStats, toOpenSmartCall, toSmartCall, type SmartCall } from './leaderboard';

// Fixed clock so age math does not depend on when CI runs.
const NOW = Date.parse('2026-12-08T15:00:00.000Z');

function daysAgo(days: number): string {
  return new Date(NOW - days * 86_400_000).toISOString().slice(0, 10);
}

test('expiry window is the existing 60-day synthesis drop', () => {
  assert.equal(POSITION_EXPIRY_DAYS, 60);
  assert.equal(SMART_MONEY_OPEN_FRESH_DAYS, 30);
});

test('a quiet source with a 70-day-old position is not shown as active', () => {
  const quiet = { since: '2026-05-28', last_mentioned: daysAgo(70) };
  assert.equal(positionAgeDays(quiet, NOW)! >= 70, true);
  assert.equal(isPositionActive(quiet, NOW), false);
  assert.equal(isPositionExpired(quiet, NOW), true);

  const book = activePositions(
    {
      IOVA: quiet,
      NVDA: { since: '2026-11-01', last_mentioned: daysAgo(10) },
    },
    NOW,
  );
  assert.deepEqual(Object.keys(book), ['NVDA']);
});

test('positions inside the 60-day window stay active, including 30–59 day cooling calls', () => {
  assert.equal(isPositionActive({ last_mentioned: daysAgo(59) }, NOW), true);
  assert.equal(isPositionActive({ last_mentioned: daysAgo(40) }, NOW), true);
  assert.equal(isPositionActive({ last_mentioned: daysAgo(60) }, NOW), false);
  // No date at all is not a live call.
  assert.equal(isPositionActive({}, NOW), false);
  // last_mentioned wins over a fresh `since` — the staleness clock is the restatement.
  assert.equal(
    isPositionActive({ last_mentioned: daysAgo(70), since: daysAgo(1) }, NOW),
    false,
  );
  // Never restated: fall back to since.
  assert.equal(isPositionActive({ since: daysAgo(10) }, NOW), true);
  assert.equal(isPositionActive({ since: daysAgo(70) }, NOW), false);
});

test('positionActiveSince matches isPositionActive for date-only last_mentioned', () => {
  const since = positionActiveSince(NOW);
  assert.equal(isPositionActive({ last_mentioned: since }, NOW), true);
  const prev = new Date(Date.parse(`${since}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  assert.equal(isPositionActive({ last_mentioned: prev }, NOW), false);
});

test('a source whose only eligible open calls are >30d stale is not SMART_MONEY', () => {
  // Five closed wins across two months clear minClosed and the month gates,
  // but effective weight is 5, under minEffectiveCalls (10). Twelve open calls
  // at half weight would push it over — unless they are stale.
  const closed = ['2026-01-25', '2026-01-31', '2026-02-15', '2026-02-20', '2026-02-28'].map((exit) => {
    const call = toSmartCall({
      outcome: 'win',
      entry_date: '2026-01-01',
      exit_date: exit,
      is_reaction: false,
      alpha_pct: 12,
    });
    assert.ok(call, exit);
    return call as SmartCall;
  });

  const open = (last: string) =>
    toOpenSmartCall(
      { since: '2026-06-01', last_mentioned: last, is_reaction: false, mark_alpha_pct: 8 },
      { now: NOW },
    );

  const stale = Array.from({ length: 12 }, () => open(daysAgo(31)));
  assert.ok(stale.every((c) => c == null));
  assert.equal(isOpenCallFresh({ last_mentioned: daysAgo(31) }, NOW), false);
  assert.equal(isOpenCallFresh({ last_mentioned: daysAgo(30) }, NOW), true);

  const withoutOpens = smartStats(closed);
  assert.ok(withoutOpens);
  assert.equal(withoutOpens!.closed, 5);
  assert.equal(withoutOpens!.open, 0);
  assert.equal(isSmartMoney(withoutOpens), false);

  const fresh = Array.from({ length: 12 }, () => open(daysAgo(18)));
  assert.ok(fresh.every((c) => c != null));
  const withFresh = smartStats([...closed, ...(fresh as SmartCall[])]);
  assert.equal(isSmartMoney(withFresh), true);

  // The same 70-day quiet-source position does not count as an open call either.
  assert.equal(
    toOpenSmartCall(
      { since: '2026-05-28', last_mentioned: daysAgo(70), is_reaction: false, mark_alpha_pct: 5 },
      { now: NOW },
    ),
    null,
  );
});

test('public_pulse_summary expiry matches POSITION_EXPIRY_DAYS', () => {
  const dir = path.join(process.cwd(), 'migrations');
  const files = readdirSync(dir)
    .filter((name) => /^\d{3}_.+\.sql$/.test(name))
    .sort();
  const defined = files
    .map((name) => ({ name, sql: readFileSync(path.join(dir, name), 'utf8') }))
    .filter((file) => /function\s+public_pulse_summary\s*\(/i.test(file.sql));
  const latest = defined[defined.length - 1];
  assert.ok(latest, 'public_pulse_summary migration is missing');
  const expr = `(case when sp.last_mentioned is not null then sp.last_mentioned else sp.since end) > ((timezone('utc', now()))::date - ${POSITION_EXPIRY_DAYS})`;
  assert.equal(
    latest.sql.split(expr).length,
    2,
    `${latest.name} must exclude open positions with the position-freshness.ts expiry once`,
  );
  assert.match(latest.sql, /src\/lib\/position-freshness\.ts/);
  assert.match(
    latest.sql,
    /function public_pulse_summary\(window_days int default 1, asset text default null, exclude_handles text\[\] default '\{\}'\)/,
  );
  assert.match(latest.sql, /returns jsonb/);
  // Hit rate stays on closed history. The expiry predicate is only on open rows.
  assert.match(latest.sql, /from source_call_outcomes so/);
});

test('closed-call history still scores after the position would have expired', () => {
  const ancient = toSmartCall({
    outcome: 'loss',
    entry_date: '2025-01-02',
    exit_date: '2025-06-01',
    is_reaction: false,
    alpha_pct: -4,
  });
  assert.ok(ancient);
  assert.equal(ancient!.weight, 1);
  assert.equal(ancient!.alpha, -4);
  const stats = smartStats([ancient as SmartCall]);
  assert.equal(stats!.closed, 1);
  assert.equal(stats!.open, 0);
});
