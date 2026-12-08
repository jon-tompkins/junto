import test from 'node:test';
import assert from 'node:assert/strict';
import { LISTING_DATES } from '../instruments';
import { displayTicker } from '../positions/theme-keys';
import {
  buildCleanupSql,
  classifyRetweet,
  formatCleanupReport,
  parseCleanupArgs,
  planHasWrites,
  planStaleCleanup,
  type CleanupInput,
  type CleanupPlan,
  type CleanupTweet,
  type RawPosition,
} from './stale-positions';

const CRYPTO = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PRESERVED = '44444444-4444-4444-8444-444444444444';
const CLOSED_GOLD = '33333333-3333-4333-8333-333333333333';
const CLOSED_ANT = '55555555-5555-4555-8555-555555555555';
const CLOSED_ANT_LISTED = '66666666-6666-4666-8666-666666666666';
const CLOSED_THEME = '77777777-7777-4777-8777-777777777777';
const BOB = '2123762648403571067';
const BOB_TEXT = 'RT @BobLoukas: Just closed all my gold shorts. Likely has more downside into DEC...';

function tweet(over: Partial<CleanupTweet> & Pick<CleanupTweet, 'twitter_id' | 'content' | 'posted_at'>): CleanupTweet {
  return { source_id: CRYPTO, is_retweet: false, raw_data: {}, ...over };
}

const BOB_TWEET = tweet({
  twitter_id: BOB,
  content: BOB_TEXT,
  posted_at: '2026-11-20T12:57:00.000Z',
  is_retweet: true,
  raw_data: {
    isRetweet: true,
    retweeted_tweet: { text: 'Just closed all my gold shorts.', author: { userName: 'BobLoukas' } },
  },
});

function row(over: Partial<RawPosition> & Pick<RawPosition, 'ticker'>): RawPosition {
  return { source_id: CRYPTO, stance: 'bullish', since: '2026-12-01', last_mentioned: '2026-12-01', ...over };
}

function replay(input: CleanupInput, plan: CleanupPlan): CleanupInput {
  const deleted = new Set(plan.deletePositions.map((item) => `${item.source_id}\0${item.ticker}`));
  const tableRows = input.tableRows.filter((item) => !deleted.has(`${item.source_id}\0${item.ticker.trim()}`));
  for (const upsert of plan.upsertPositions) {
    const id = `${upsert.source_id}\0${upsert.ticker}`;
    const idx = tableRows.findIndex((item) => `${item.source_id}\0${item.ticker.trim()}` === id);
    if (idx >= 0) tableRows[idx] = upsert;
    else tableRows.push(upsert);
  }
  const written = new Map(plan.profileWrites.map((item) => [item.source_id, item.positions]));
  const profiles = input.profiles.map((profile) => (
    written.has(profile.source_id)
      ? { source_id: profile.source_id, positions: written.get(profile.source_id) ?? {} }
      : profile
  ));
  const outcomes = input.outcomes.map((outcome) => (
    plan.outcomeUnscores.includes(outcome.id)
      ? {
          ...outcome,
          outcome: 'unscored' as const,
          entry_price: null,
          exit_price: null,
          return_pct: null,
          alpha_pct: null,
          benchmark_return_pct: null,
          pre_move_pct: null,
          pre_move_z: null,
          is_reaction: null,
        }
      : outcome
  ));
  return { tableRows, profiles, tweets: input.tweets, outcomes };
}

test('parseCleanupArgs defaults to dry-run', () => {
  assert.equal(parseCleanupArgs(['node', 'scripts/cleanup-stale-positions.ts']).apply, false);
  assert.equal(parseCleanupArgs(['node', 'scripts/cleanup-stale-positions.ts', '--apply']).apply, true);
});

test('crypto_condom gold / GLD retweet is removed and a later original retargets the entry', () => {
  const own = tweet({
    twitter_id: 'own-gold',
    content: 'Still short gold here.',
    posted_at: '2026-12-01T15:00:00.000Z',
  });
  const input: CleanupInput = {
    tableRows: [
      row({
        ticker: 'gold',
        stance: 'bearish',
        since: '2026-11-20',
        aliases: ['gold'],
        entry_price: 180,
        entry_at: '2026-11-20T12:57:00.000Z',
        entry_tweet_id: BOB,
        asset_class: 'sector',
      }),
      row({
        ticker: 'GLD',
        stance: 'bearish',
        since: '2026-11-20',
        aliases: ['gold'],
        entry_price: 412,
        entry_tweet_id: BOB,
        asset_class: 'equity',
      }),
    ],
    profiles: [{
      source_id: CRYPTO,
      positions: {
        gold: { stance: 'bearish', since: '2026-11-20', aliases: ['gold'], entry_price: 180, note: 'RT @BobLoukas: shorts' },
        GLD: { stance: 'bearish', since: '2026-11-20', aliases: ['gold'], entry_price: 412 },
        BTC: { stance: 'bullish', since: '2026-01-01' },
      },
    }],
    tweets: [BOB_TWEET],
    outcomes: [{
      id: CLOSED_GOLD,
      source_id: CRYPTO,
      ticker: 'gold',
      stance: 'bearish',
      outcome: 'win',
      entry_date: '2026-11-20',
      entry_price: 180,
      return_pct: 4,
    }],
  };
  const plan = planStaleCleanup(input);
  assert.deepEqual(plan.retweetDrops.map((item) => item.ticker).sort(), ['GLD', 'gold']);
  assert.match(plan.retweetDrops.find((item) => item.ticker === 'gold')?.reason ?? '', new RegExp(BOB));
  assert.equal(plan.closedLogs.length, 1);
  assert.equal(plan.closedLogs[0].id, CLOSED_GOLD);
  assert.match(plan.closedLogs[0].reason, /left unchanged/);
  assert.equal(plan.outcomeUnscores.includes(CLOSED_GOLD), false);
  assert.equal(plan.profileWrites[0].positions.gold, undefined);
  assert.equal(plan.profileWrites[0].positions.GLD, undefined);
  assert.equal((plan.profileWrites[0].positions.BTC as { stance: string }).stance, 'bullish');

  const kept: CleanupInput = {
    ...input,
    tableRows: [row({
      ticker: 'gold',
      stance: 'bearish',
      since: '2026-11-02',
      aliases: ['gold'],
      entry_price: 180,
      entry_at: BOB_TWEET.posted_at,
      entry_tweet_id: BOB,
      asset_class: 'sector',
    })],
    profiles: [{
      source_id: CRYPTO,
      positions: {
        gold: {
          stance: 'bearish',
          since: '2026-11-02',
          aliases: ['gold'],
          entry_price: 180,
          entry_at: BOB_TWEET.posted_at,
          entry_tweet_id: BOB,
        },
      },
    }],
    tweets: [BOB_TWEET, own],
    outcomes: [],
  };
  const moved = planStaleCleanup(kept);
  assert.equal(moved.retweetDrops.length, 0);
  assert.equal(moved.retweetReanchors.length, 1);
  assert.equal(moved.retweetReanchors[0].entry_tweet_id, 'own-gold');
  assert.equal(moved.retweetReanchors[0].since, '2026-11-02');
  const upsert = moved.upsertPositions[0];
  assert.equal(upsert.entry_price, null);
  assert.equal(upsert.entry_tweet_id, 'own-gold');
  assert.equal(upsert.since, '2026-11-02');
  assert.equal(upsert.mark_return_pct, null);
  const patched = moved.profileWrites[0].positions.gold as { entry_price?: number; entry_tweet_id: string; since: string };
  assert.equal(patched.entry_tweet_id, 'own-gold');
  assert.equal(patched.entry_price, undefined);
  assert.equal(patched.since, '2026-11-02');
});

test('crypto_condom bearish gold is dropped when own posts mention gold without a bearish call', () => {
  const plan = planStaleCleanup({
    tableRows: [row({
      ticker: 'gold',
      stance: 'bearish',
      since: '2026-11-20',
      aliases: ['gold'],
      entry_price: 180,
      entry_at: BOB_TWEET.posted_at,
      entry_tweet_id: BOB,
      asset_class: 'sector',
    })],
    profiles: [{
      source_id: CRYPTO,
      positions: {
        gold: { stance: 'bearish', since: '2026-11-20', aliases: ['gold'], entry_price: 180, entry_tweet_id: BOB },
      },
    }],
    tweets: [
      BOB_TWEET,
      tweet({
        twitter_id: 'own-gold',
        content: 'Adding physical gold on this dip.',
        posted_at: '2026-12-01T15:00:00.000Z',
      }),
    ],
    outcomes: [],
  });
  assert.deepEqual(plan.retweetDrops.map((item) => item.ticker), ['gold']);
  assert.equal(plan.retweetReanchors.length, 0);
  assert.equal(plan.reanchorSkipped.length, 0);
  assert.equal(plan.profileWrites[0]?.positions.gold, undefined);
});

test('re-anchor stays inside the current open run and a thesis note is not auto-dropped', () => {
  const rip = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const rtHood = tweet({
    source_id: rip,
    twitter_id: 'rt-hood',
    content: 'RT @someone: $HOOD weekly levels',
    posted_at: '2026-10-23T14:00:00.000Z',
    is_retweet: true,
  });
  const oldHood = tweet({
    source_id: rip,
    twitter_id: 'hood-may',
    content: 'Added $HOOD on this breakout.',
    posted_at: '2026-05-29T15:00:00.000Z',
  });
  const inRunHood = tweet({
    source_id: rip,
    twitter_id: 'hood-oct',
    content: 'Added $HOOD again, still long.',
    posted_at: '2026-10-24T15:00:00.000Z',
  });
  const priorOnly = planStaleCleanup({
    tableRows: [row({
      source_id: rip,
      ticker: 'HOOD',
      stance: 'bullish',
      since: '2026-10-22',
      entry_price: 40,
      entry_at: rtHood.posted_at,
      entry_tweet_id: 'rt-hood',
      asset_class: 'equity',
    })],
    profiles: [],
    tweets: [rtHood, oldHood],
    outcomes: [{
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      source_id: rip,
      ticker: 'HOOD',
      stance: 'bullish',
      outcome: 'win',
      entry_date: '2026-05-01',
      exit_date: '2026-10-22T12:00:00.000Z',
      close_reason: 'flip',
    }],
  });
  assert.equal(priorOnly.retweetReanchors.length, 0);
  assert.equal(priorOnly.retweetDrops.length, 0);
  assert.equal(priorOnly.reanchorSkipped.length, 1);
  assert.equal(priorOnly.reanchorSkipped[0]?.since, '2026-10-22');
  assert.equal(priorOnly.upsertPositions.length, 0);
  assert.match(formatCleanupReport(priorOnly), /left unchanged/);

  const inRun = planStaleCleanup({
    tableRows: priorOnly ? [row({
      source_id: rip,
      ticker: 'HOOD',
      stance: 'bullish',
      since: '2026-10-22',
      entry_price: 40,
      entry_at: rtHood.posted_at,
      entry_tweet_id: 'rt-hood',
      asset_class: 'equity',
    })] : [],
    profiles: [],
    tweets: [rtHood, oldHood, inRunHood],
    outcomes: [],
  });
  assert.equal(inRun.retweetReanchors.length, 1);
  assert.equal(inRun.retweetReanchors[0]?.entry_tweet_id, 'hood-oct');
  assert.equal(inRun.retweetReanchors[0]?.since, '2026-10-22');
  assert.equal(inRun.upsertPositions[0]?.since, '2026-10-22');
  assert.equal(inRun.upsertPositions[0]?.entry_price, null);
  assert.notEqual(inRun.upsertPositions[0]?.entry_tweet_id, 'hood-may');

  const review = planStaleCleanup({
    tableRows: [row({
      source_id: rip,
      ticker: 'LMT',
      stance: 'bullish',
      since: '2026-11-01',
      entry_tweet_id: 'rt-lmt',
      note: 'Defense prime, holding the breakout.',
      asset_class: 'equity',
    })],
    profiles: [{
      source_id: rip,
      positions: {
        LMT: { stance: 'bullish', since: '2026-11-01', note: 'Defense prime, holding the breakout.' },
      },
    }],
    tweets: [tweet({
      source_id: rip,
      twitter_id: 'rt-lmt',
      content: 'RT @desk: $LMT contract win',
      posted_at: '2026-11-02T12:00:00.000Z',
      is_retweet: true,
    })],
    outcomes: [],
  });
  assert.equal(review.retweetDrops.length, 0);
  assert.equal(review.deletePositions.length, 0);
  assert.equal(review.needsReview.length, 1);
  assert.equal(review.needsReview[0]?.ticker, 'LMT');
  assert.match(review.needsReview[0]?.note ?? '', /Defense prime/);
  assert.match(formatCleanupReport(review, { handles: new Map([[rip, 'ripster47']]) }), /needs review/);
  assert.match(formatCleanupReport(review), /Defense prime, holding the breakout/);
  assert.equal(review.profileWrites.length, 0);
});

test('a profile rewrite keeps _supports and every other _ key unchanged', () => {
  const supports = [{
    subject: 'gold',
    original_stance: 'bearish' as const,
    original_author: 'BobLoukas',
    tweet_id: BOB,
    retweeted_at: '2026-11-20T12:57:00.000Z',
  }];
  const supportsAt = '2026-12-08T19:00:00.000Z';
  const extra = { note: 'not a position' };
  const input: CleanupInput = {
    tableRows: [
      row({
        ticker: 'gold',
        stance: 'bearish',
        since: '2026-11-20',
        aliases: ['gold'],
        entry_price: 180,
        entry_tweet_id: BOB,
        asset_class: 'sector',
      }),
      row({ ticker: 'Samsung', stance: 'bullish', last_mentioned: '2026-12-02', since: '2026-10-01', asset_class: 'sector' }),
      row({ ticker: 'SAMSUNG', stance: 'neutral', last_mentioned: '2026-11-20', since: '2026-11-15', asset_class: 'sector' }),
      row({ ticker: 'ANT', since: '2026-11-18', entry_price: 85, asset_class: 'equity' }),
    ],
    profiles: [{
      source_id: CRYPTO,
      positions: {
        gold: { stance: 'bearish', since: '2026-11-20', aliases: ['gold'], entry_price: 180 },
        Samsung: { stance: 'bullish', last_mentioned: '2026-12-02', since: '2026-10-01', asset_class: 'sector' },
        SAMSUNG: { stance: 'neutral', last_mentioned: '2026-11-20', since: '2026-11-15', asset_class: 'sector' },
        ANT: { stance: 'bullish', since: '2026-11-18', entry_price: 85, asset_class: 'equity' },
        _supports: supports,
        _supports_at: supportsAt,
        _extra: extra,
      },
    }],
    tweets: [BOB_TWEET],
    outcomes: [],
  };
  const plan = planStaleCleanup(input);
  assert.equal(plan.summary.retweets_removed, 1);
  assert.equal(plan.summary.prelisting_open_unpriced, 1);
  assert.equal(plan.summary.theme_groups, 1);
  const tickers = [
    ...plan.retweetDrops,
    ...plan.retweetReanchors,
    ...plan.prelistingOpens,
    ...plan.deletePositions,
    ...plan.upsertPositions,
    ...plan.themeMerges.flatMap((item) => [{ ticker: item.canonical }, ...item.dropped.map((ticker) => ({ ticker }))]),
  ];
  assert.equal(tickers.some((item) => item.ticker.startsWith('_')), false);
  const written = plan.profileWrites[0]?.positions;
  assert.ok(written);
  assert.deepEqual(written._supports, supports);
  assert.equal(written._supports_at, supportsAt);
  assert.deepEqual(written._extra, extra);
  assert.equal(written.gold, undefined);
  const report = formatCleanupReport(plan);
  assert.doesNotMatch(report, /_supports/);
  assert.doesNotMatch(report, /_extra/);
  assert.deepEqual(input.profiles[0]?.positions?._supports, supports);
});

test('a retweet nested only in raw_data is still the only evidence', () => {
  const decision = classifyRetweet({
    source_id: CRYPTO,
    ticker: 'gold',
    since: '2026-11-20',
    entry_at: null,
    entry_tweet_id: null,
    note: null,
    aliases: [],
    evidence: null,
    entry_price: null,
    mark_price: null,
    mark_return_pct: null,
    benchmark_return_pct: null,
    mark_alpha_pct: null,
    pre_move_pct: null,
    pre_move_z: null,
  }, [tweet({
    twitter_id: 'nested',
    content: 'RT @BobLoukas',
    posted_at: '2026-11-20T12:57:00.000Z',
    raw_data: { retweeted_tweet: { text: 'Just closed all my gold shorts.' } },
  })]);
  assert.equal(decision.kind, 'drop');
});

test('pre-listing ANT, SPCX, and CBRS prices are cleared and closes are unscored', () => {
  assert.equal(LISTING_DATES.ANT, '2026-11-19');
  assert.equal(LISTING_DATES.SPCX, '2026-06-12');
  assert.equal(LISTING_DATES.CBRS, '2026-05-14');
  const input: CleanupInput = {
    tableRows: [
      row({ ticker: 'ANT', since: '2026-11-18', entry_price: 85.78, mark_return_pct: 12, entry_at: '2026-11-18T00:00:00Z', asset_class: 'equity' }),
      row({ ticker: '$ANT', since: '2026-11-01', entry_price: 10, asset_class: 'equity' }),
      row({ ticker: 'ANT', source_id: OTHER, since: '2026-11-19', entry_price: 119, asset_class: 'equity' }),
      row({ ticker: 'SPCX', since: '2026-06-11', entry_price: 40, asset_class: 'equity' }),
      row({ ticker: 'CBRS', since: '2026-05-13', entry_price: 20, asset_class: 'equity' }),
      row({ ticker: 'CBRS', source_id: OTHER, since: '2026-05-14', entry_price: 21, asset_class: 'equity' }),
      row({ ticker: 'ANT', source_id: PRESERVED, since: null, entry_at: '2026-11-01T00:00:00Z', entry_price: 9, asset_class: 'equity' }),
      row({ ticker: 'OAI', since: '2026-01-01', entry_price: 1, asset_class: 'sector' }),
    ],
    profiles: [],
    tweets: [],
    outcomes: [
      { id: CLOSED_ANT, source_id: CRYPTO, ticker: 'ANT', outcome: 'win', entry_date: '2026-11-01', entry_price: 80, exit_price: 100, return_pct: 25, alpha_pct: 10, is_reaction: false },
      { id: CLOSED_ANT_LISTED, source_id: CRYPTO, ticker: 'ANT', outcome: 'win', entry_date: '2026-11-19', entry_price: 119, return_pct: 2 },
      { id: '88888888-8888-4888-8888-888888888888', source_id: CRYPTO, ticker: 'SPCX', outcome: 'loss', entry_date: '2026-06-01', return_pct: -3, entry_price: 30 },
      { id: '99999999-9999-4999-8999-999999999999', source_id: CRYPTO, ticker: 'ANT', outcome: 'unscored', entry_date: '2026-10-01', entry_price: null, exit_price: null, return_pct: null, alpha_pct: null, benchmark_return_pct: null, pre_move_pct: null, pre_move_z: null, is_reaction: null },
    ],
  };
  const plan = planStaleCleanup(input);
  assert.deepEqual(plan.prelistingOpens.map((item) => `${item.source_id.slice(0, 8)}:${item.ticker}`).sort(), [
    `${CRYPTO.slice(0, 8)}:$ANT`,
    `${CRYPTO.slice(0, 8)}:ANT`,
    `${CRYPTO.slice(0, 8)}:CBRS`,
    `${CRYPTO.slice(0, 8)}:SPCX`,
    `${PRESERVED.slice(0, 8)}:ANT`,
  ].sort());
  assert.deepEqual(plan.outcomeUnscores, [CLOSED_ANT, '88888888-8888-4888-8888-888888888888'].sort());
  assert.equal(plan.outcomeUnscores.includes(CLOSED_ANT_LISTED), false);
  const ant = plan.upsertPositions.find((item) => item.ticker === 'ANT' && item.source_id === CRYPTO);
  assert.equal(ant?.entry_price, null);
  assert.equal(ant?.mark_return_pct, null);
  assert.equal(ant?.entry_at, '2026-11-18T00:00:00Z');
  assert.equal(plan.upsertPositions.some((item) => item.ticker === 'OAI'), false);
  assert.equal(plan.retweetDrops.length, 0);
});

test('theme duplicates collapse with the #173 key, spelling, and tie-break', () => {
  const sol = 'So11111111111111111111111111111111111111112';
  const input: CleanupInput = {
    tableRows: [
      row({ ticker: 'Samsung', stance: 'bullish', last_mentioned: '2026-12-02T18:00:00Z', since: '2026-10-01', note: 'later', asset_class: 'sector' }),
      row({ ticker: 'SAMSUNG', stance: 'neutral', last_mentioned: '2026-11-20', since: '2026-11-15', note: 'earlier', asset_class: 'sector' }),
      row({ ticker: 'Samsung', source_id: OTHER, stance: 'bearish', last_mentioned: '2026-12-03', asset_class: 'sector' }),
      row({ ticker: 'Meta', stance: 'bullish', last_mentioned: '2026-12-02', since: '2026-12-01', entry_price: 20, asset_class: 'equity' }),
      row({ ticker: 'META', stance: 'neutral', last_mentioned: '2026-12-01', since: '2026-11-01', entry_price: 22, asset_class: 'equity' }),
      row({ ticker: 'memecoins', stance: 'bearish', last_mentioned: '2026-12-01', since: '2026-11-01', note: 'plural', asset_class: 'sector' }),
      row({ ticker: 'memecoin', stance: 'bullish', last_mentioned: '2026-12-08', since: '2026-11-20', note: 'singular', asset_class: 'sector' }),
      row({ ticker: 'PANWS', stance: 'bullish', asset_class: 'equity' }),
      row({ ticker: 'PANW', stance: 'bearish', asset_class: 'equity' }),
      row({ ticker: 'longs', stance: 'bullish', asset_class: 'equity' }),
      row({ ticker: 'long', stance: 'bearish', asset_class: 'equity' }),
      row({ ticker: 'BRK-B', stance: 'bullish', asset_class: 'equity' }),
      row({ ticker: 'brk b', stance: 'bearish', asset_class: 'sector' }),
      row({ ticker: 'BRK.B', stance: 'neutral', asset_class: 'equity' }),
      row({ ticker: sol, stance: 'bullish', asset_class: 'crypto' }),
      row({ ticker: sol.toLowerCase(), stance: 'bearish', asset_class: 'crypto' }),
      row({ ticker: `solana:${sol}`, stance: 'cautious', asset_class: 'crypto' }),
      row({ ticker: `eth:${sol}`, stance: 'bullish', asset_class: 'crypto' }),
    ],
    profiles: [{
      source_id: CRYPTO,
      positions: {
        Samsung: { stance: 'bullish', last_mentioned: '2026-12-02T18:00:00Z', since: '2026-10-01', note: 'later', asset_class: 'sector', evidence: ['chip cycle'] },
        SAMSUNG: { stance: 'neutral', last_mentioned: '2026-11-20', since: '2026-11-15', note: 'earlier', asset_class: 'sector', evidence: ['folder phone'] },
        BTC: { stance: 'bullish', since: '2026-01-01' },
      },
    }],
    tweets: [],
    outcomes: [{ id: CLOSED_THEME, source_id: CRYPTO, ticker: 'SAMSUNG', outcome: 'win', entry_date: '2026-11-15', return_pct: 5 }],
  };
  const plan = planStaleCleanup(input);
  const samsung = plan.themeMerges.find((item) => item.canonical === 'Samsung' || item.dropped.includes('SAMSUNG'));
  assert.ok(samsung);
  assert.equal(samsung.canonical, 'Samsung');
  assert.equal(samsung.stance, 'bullish');
  assert.equal(samsung.since, '2026-10-01');
  assert.equal(samsung.last_mentioned, '2026-12-02');
  assert.deepEqual(samsung.dropped, ['SAMSUNG']);
  assert.equal(samsung.canonical, displayTicker([
    { spelling: 'Samsung', count: 1, asset_class: 'sector', entry_price: null },
    { spelling: 'SAMSUNG', count: 1, asset_class: 'sector', entry_price: null },
  ], 'Samsung'));
  const profile = plan.profileWrites[0].positions;
  const samsungPos = profile.Samsung as { note: string; evidence: string[]; stance: string };
  assert.equal(samsungPos.stance, 'bullish');
  assert.match(samsungPos.note, /later/);
  assert.match(samsungPos.note, /earlier/);
  assert.deepEqual(samsungPos.evidence.sort(), ['chip cycle', 'folder phone']);
  assert.equal(profile.SAMSUNG, undefined);
  assert.equal((profile.BTC as { stance: string }).stance, 'bullish');

  const meta = plan.themeMerges.find((item) => item.dropped.includes('Meta') || item.canonical === 'META');
  assert.equal(meta?.canonical, 'META');
  assert.equal(meta?.stance, 'bullish');
  assert.equal(meta?.since, '2026-11-01');
  const metaRow = plan.upsertPositions.find((item) => item.ticker === 'META');
  assert.equal(metaRow?.entry_price, 20);
  assert.equal(plan.deletePositions.some((item) => item.ticker === 'Meta'), true);

  const meme = plan.themeMerges.find((item) => item.dropped.includes('memecoins') || item.canonical === 'memecoin');
  assert.equal(meme?.canonical, 'memecoin');
  assert.equal(meme?.stance, 'bullish');
  assert.equal(meme?.since, '2026-11-01');
  assert.equal(meme?.last_mentioned, '2026-12-08');

  const mergedTickers = new Set(plan.themeMerges.flatMap((item) => [item.canonical, ...item.dropped]));
  for (const ticker of ['PANWS', 'PANW', 'longs', 'long', 'BRK-B', 'brk b', 'BRK.B', sol, sol.toLowerCase(), `solana:${sol}`, `eth:${sol}`, 'Samsung']) {
    if (ticker === 'Samsung' && mergedTickers.has('SAMSUNG')) continue;
    assert.equal(mergedTickers.has(ticker) && ticker !== 'Samsung' && ticker !== 'SAMSUNG', false, ticker);
  }
  assert.equal(plan.themeMerges.some((item) => item.source_id === OTHER), false);
  assert.equal(plan.outcomeUnscores.includes(CLOSED_THEME), false);
  assert.equal(plan.deletePositions.some((item) => item.ticker === 'SAMSUNG' && item.source_id === OTHER), false);
});

test('json-only theme spellings merge in the profile and do not invent a second source group', () => {
  const plan = planStaleCleanup({
    tableRows: [],
    profiles: [{
      source_id: CRYPTO,
      positions: {
        'data centers': { stance: 'bearish', last_mentioned: '2026-12-04', since: '2026-11-18', asset_class: 'sector', note: 'centers' },
        data_centers: { stance: 'bearish', last_mentioned: '2026-12-08', since: '2026-11-19', asset_class: 'sector', note: 'underscore' },
      },
    }],
    tweets: [],
    outcomes: [],
  });
  assert.equal(plan.summary.theme_groups, 1);
  assert.equal(plan.themeMerges[0].canonical, 'data_centers');
  assert.deepEqual(plan.themeMerges[0].dropped, ['data centers']);
  assert.equal(plan.themeMerges[0].since, '2026-11-18');
  assert.equal(plan.themeMerges[0].last_mentioned, '2026-12-08');
  assert.equal(plan.upsertPositions.length, 0);
  const note = (plan.profileWrites[0].positions.data_centers as { note: string }).note;
  assert.match(note, /underscore/);
  assert.match(note, /centers/);
  assert.equal(plan.profileWrites[0].positions['data centers'], undefined);
});

test('cleanup writes are idempotent and the apply SQL is one transactional DO block', () => {
  const input: CleanupInput = {
    tableRows: [
      row({ ticker: 'gold', stance: 'bearish', since: '2026-11-20', aliases: ['gold'], entry_price: 180, entry_tweet_id: BOB, asset_class: 'sector', note: 'RT @BobLoukas: shorts' }),
      row({ ticker: 'uranium', stance: 'bullish', since: '2026-11-01', aliases: ['uranium'], entry_price: 70, entry_at: '2026-11-01T00:00:00.000Z', entry_tweet_id: 'rt-uranium', asset_class: 'sector' }),
      row({ ticker: 'ANT', since: '2026-11-18', entry_price: 85, mark_return_pct: 4, asset_class: 'equity' }),
      row({ ticker: 'Samsung', stance: 'bullish', last_mentioned: '2026-12-02', since: '2026-10-01', asset_class: 'sector' }),
      row({ ticker: 'SAMSUNG', stance: 'neutral', last_mentioned: '2026-11-20', since: '2026-11-15', asset_class: 'sector' }),
    ],
    profiles: [{
      source_id: CRYPTO,
      positions: {
        gold: { stance: 'bearish', since: '2026-11-20', aliases: ['gold'], entry_price: 180 },
        uranium: { stance: 'bullish', since: '2026-11-01', aliases: ['uranium'], entry_price: 70, entry_tweet_id: 'rt-uranium' },
        ANT: { stance: 'bullish', since: '2026-11-18', entry_price: 85 },
        Samsung: { stance: 'bullish', last_mentioned: '2026-12-02', since: '2026-10-01' },
        SAMSUNG: { stance: 'neutral', last_mentioned: '2026-11-20', since: '2026-11-15' },
        BTC: { stance: 'bullish' },
      },
    }],
    tweets: [
      BOB_TWEET,
      tweet({ twitter_id: 'rt-uranium', content: 'RT @desk: uranium looks heavy', posted_at: '2026-11-01T00:00:00.000Z', is_retweet: true }),
      tweet({ twitter_id: 'own-uranium', content: 'Adding uranium on this dip.', posted_at: '2026-12-02T15:00:00.000Z' }),
    ],
    outcomes: [
      { id: CLOSED_GOLD, source_id: CRYPTO, ticker: 'gold', outcome: 'win', entry_date: '2026-11-20', return_pct: 4 },
      { id: CLOSED_ANT, source_id: CRYPTO, ticker: 'ANT', outcome: 'win', entry_date: '2026-11-01', entry_price: 80, return_pct: 10 },
    ],
  };
  const before = structuredClone(input);
  const plan = planStaleCleanup(input);
  assert.deepEqual(input, before);
  assert.equal(plan.summary.retweets_removed, 1);
  assert.equal(plan.summary.retweets_reanchored, 1);
  assert.equal(plan.summary.prelisting_open_unpriced, 1);
  assert.equal(plan.summary.prelisting_closed_unscored, 1);
  assert.equal(plan.summary.theme_groups, 1);
  assert.equal(plan.summary.theme_rows_removed, 1);
  const report = formatCleanupReport(plan, { handles: new Map([[CRYPTO, 'crypto_condom']]) });
  assert.match(report, /@crypto_condom gold/);
  assert.match(report, /rows changed/);
  assert.match(report, /removed=1 reanchored=1/);

  const second = planStaleCleanup(replay(input, plan));
  assert.equal(second.summary.retweets_removed, 0);
  assert.equal(second.summary.retweets_reanchored, 0);
  assert.equal(second.summary.prelisting_open_unpriced, 0);
  assert.equal(second.summary.prelisting_closed_unscored, 0);
  assert.equal(second.summary.theme_groups, 0);
  assert.equal(planHasWrites(second), false);
  assert.equal(buildCleanupSql(second), null);

  const sql = buildCleanupSql(plan);
  assert.ok(sql);
  assert.equal(sql.match(/\bdo\s+\$/gi)?.length, 1);
  assert.doesNotMatch(sql, /^\s*begin\s*;/im);
  assert.doesNotMatch(sql, /^\s*commit\s*;/im);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on table cleanup_backup_20261208_retweets/);
  assert.match(sql, /cleanup_backup_20261208_prelisting/);
  assert.match(sql, /cleanup_backup_20261208_themes/);
  assert.ok(sql.indexOf('insert into cleanup_backup_20261208_retweets') < sql.indexOf('delete from source_positions'));
  assert.match(sql, /lock table source_positions, source_analyst_profiles, source_call_outcomes/);
  assert.match(sql, /p\.last_updated is not distinct from d\.last_updated/);
  assert.match(sql, /skipped_profile/);
  assert.match(sql, new RegExp(CLOSED_ANT));
  assert.doesNotMatch(sql, new RegExp(CLOSED_GOLD));
  assert.equal(buildCleanupSql(planStaleCleanup({ tableRows: [], profiles: [], tweets: [], outcomes: [] })), null);
});

test('a note containing the dollar-quote tag still produces one DO block', () => {
  const plan = planStaleCleanup({
    tableRows: [row({
      ticker: 'gold',
      stance: 'bearish',
      since: '2026-11-20',
      aliases: ['gold'],
      note: 'RT @x: $junto_cleanup$ and $junto_cleanup_do$',
    })],
    profiles: [],
    tweets: [BOB_TWEET],
    outcomes: [],
  });
  const sql = buildCleanupSql(plan);
  assert.ok(sql);
  assert.equal(sql.match(/\bdo\s+\$/gi)?.length, 1);
  assert.match(sql, /junto_cleanup/);
});
