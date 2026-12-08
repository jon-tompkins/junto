import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseCanonicalSpelling,
  closedCountForSpellings,
  collapseThemePositions,
  collapseThemeRows,
  comparisonKey,
  isPreservedKey,
  isThemeKey,
  normalizeThemeKey,
  outcomeQueryTicker,
  resolveEmittedPositions,
  resolveThemeStorageKey,
  selectPosition,
} from './theme-keys';

const VARIANTS: string[][] = [
  ['data centers', 'data_centers', 'Data Centers', 'data-centers', 'DATA CENTERS'],
  ['Samsung', 'SAMSUNG'],
  ['Hyperliquid', 'HYPERLIQUID'],
  ['open-source models', 'Open-source models'],
  ['nuclear', 'Nuclear'],
  ['Lighter', 'LIGHTER'],
  ['protein language model', 'protein language models', 'protein language model(s)'],
  ['Uranium', 'uranium', 'URANIUM'],
  ['Biotech', 'biotech'],
  ['datacenters', 'data centres'],
];

test('QA theme spellings normalize to one key', () => {
  for (const group of VARIANTS) {
    const keys = new Set(group.map((v) => normalizeThemeKey(v)));
    assert.equal(keys.size, 1, `${group.join(' | ')} → ${[...keys].join(', ')}`);
  }
  assert.equal(normalizeThemeKey('data centers'), 'data center');
  assert.equal(normalizeThemeKey('protein language model(s)'), 'protein language model');
  assert.equal(normalizeThemeKey('open-source models'), 'open source model');
  assert.equal(normalizeThemeKey('datacenters'), 'data center');
});

test('instrument symbols are not theme keys', () => {
  assert.equal(isThemeKey('BTC'), false);
  assert.equal(isThemeKey('btc', 'crypto'), false);
  assert.equal(isThemeKey('SMH', 'sector'), false);
  assert.equal(isThemeKey('DRO.AX'), false);
  assert.equal(isThemeKey('PQC'), false);
  assert.equal(isThemeKey('PQC', 'sector'), false);
  assert.equal(isThemeKey('uranium', 'sector'), true);
  assert.equal(isThemeKey('biotech'), true);
  assert.equal(isThemeKey('Samsung'), true);
  assert.equal(isThemeKey('data_centers', 'sector'), true);
  assert.equal(normalizeThemeKey('gas'), 'gas');
});

test('extraction reuses the source existing theme key', () => {
  const existing = {
    'data centers': { stance: 'bearish', last_mentioned: '2026-12-04', since: '2026-11-18', asset_class: 'sector' },
  };
  assert.equal(resolveThemeStorageKey('data_centers', existing, 'sector'), 'data centers');
  assert.equal(resolveThemeStorageKey('Data Centers', existing, 'sector'), 'data centers');
  assert.equal(resolveThemeStorageKey('data-centers', existing, 'sector'), 'data centers');

  assert.equal(resolveThemeStorageKey('Data_Centers', {}, 'sector'), 'Data_Centers');
  assert.equal(resolveThemeStorageKey('robotics', {}, 'sector'), 'robotics');
  assert.equal(normalizeThemeKey('robotics'), 'robotic');
  assert.equal(resolveThemeStorageKey('protein language models', {
    'protein language model(s)': { stance: 'bullish', last_mentioned: '2026-11-02', asset_class: 'sector' },
  }, 'sector'), 'protein language model(s)');

  assert.equal(resolveThemeStorageKey('BTC', { BTC: { stance: 'bullish', asset_class: 'crypto' } }, 'crypto'), 'BTC');
  assert.equal(resolveThemeStorageKey('SMH', { SMH: { stance: 'bullish', asset_class: 'sector' } }, 'sector'), 'SMH');
});

test('when several stored spellings exist, the write updates the latest one', () => {
  const both = {
    'data centers': { stance: 'bearish', last_mentioned: '2026-12-04', since: '2026-11-18', asset_class: 'sector' },
    data_centers: { stance: 'bearish', last_mentioned: '2026-12-08', since: '2026-11-19', asset_class: 'sector' },
  };
  assert.equal(resolveThemeStorageKey('Data Centers', both, 'sector'), 'data_centers');
});

test('conflicting duplicate themes show one stance — latest mention wins', () => {
  const zephyr = collapseThemePositions({
    Samsung: { stance: 'bullish', last_mentioned: '2026-12-02', since: '2026-11-01', asset_class: 'sector' },
    SAMSUNG: { stance: 'neutral', last_mentioned: '2026-11-20', since: '2026-11-01', asset_class: 'sector' },
  });
  assert.deepEqual(Object.keys(zephyr), ['Samsung']);
  assert.equal(zephyr.Samsung.stance, 'bullish');

  const evan = selectPosition({
    Hyperliquid: { stance: 'cautious', last_mentioned: '2026-11-01', since: '2026-10-01', asset_class: 'sector' },
    HYPERLIQUID: { stance: 'bearish', last_mentioned: '2026-12-01', since: '2026-11-01', asset_class: 'sector' },
  }, 'Hyperliquid');
  assert.equal(evan?.key, 'HYPERLIQUID');
  assert.equal(evan?.position.stance, 'bearish');

  const bindu = selectPosition({
    'open-source models': { stance: 'cautious', last_mentioned: '2026-11-02', since: '2026-10-01', asset_class: 'sector' },
    'Open-source models': { stance: 'bullish', last_mentioned: '2026-12-02', since: '2026-11-01', asset_class: 'sector' },
  }, 'OPEN-SOURCE MODELS');
  assert.equal(bindu?.key, 'Open-source models');
  assert.equal(bindu?.position.stance, 'bullish');

  const same = collapseThemePositions({
    'data centers': { stance: 'bearish', last_mentioned: '2026-12-04', since: '2026-11-18', conviction: 4, asset_class: 'sector' },
    data_centers: { stance: 'bearish', last_mentioned: '2026-12-08', since: '2026-11-19', conviction: 5, asset_class: 'sector' },
  });
  assert.deepEqual(Object.keys(same), ['data_centers']);
  assert.equal(same.data_centers.stance, 'bearish');
  assert.equal(same.data_centers.conviction, 5);
});

test('an older conflicting row wins when it was mentioned later', () => {
  const collapsed = collapseThemePositions({
    Samsung: { stance: 'bullish', last_mentioned: '2026-11-01', since: '2026-10-01' },
    SAMSUNG: { stance: 'neutral', last_mentioned: '2026-12-06', since: '2026-11-01' },
  });
  assert.equal(collapsed.SAMSUNG.stance, 'neutral');
});

test('collapse leaves listed symbols in place', () => {
  const out = collapseThemePositions({
    BTC: { stance: 'bullish', last_mentioned: '2026-12-01', asset_class: 'crypto' },
    ETH: { stance: 'bearish', last_mentioned: '2026-12-02', asset_class: 'crypto' },
    uranium: { stance: 'bullish', last_mentioned: '2026-12-03', asset_class: 'sector' },
    Uranium: { stance: 'cautious', last_mentioned: '2026-11-01', asset_class: 'sector' },
  });
  assert.equal(out.BTC.stance, 'bullish');
  assert.equal(out.ETH.stance, 'bearish');
  assert.equal(out.uranium.stance, 'bullish');
  assert.equal(Object.keys(out).length, 3);
});

test('per-source theme rows collapse and a symbol query still finds a theme spelling', () => {
  const rows = collapseThemeRows([
    { source_id: 'zephyr', ticker: 'SAMSUNG', stance: 'neutral', last_mentioned: '2026-11-20', asset_class: 'sector' },
    { source_id: 'zephyr', ticker: 'Samsung', stance: 'bullish', last_mentioned: '2026-12-02', asset_class: 'sector' },
    { source_id: 'other', ticker: 'Samsung', stance: 'bearish', last_mentioned: '2026-12-03', asset_class: 'sector' },
    { source_id: 'zephyr', ticker: 'BTC', stance: 'bullish', last_mentioned: '2026-12-01', asset_class: 'crypto' },
  ]);
  const zephyrThemes = rows.filter((r) => r.source_id === 'zephyr' && r.ticker !== 'BTC');
  assert.equal(zephyrThemes.length, 1);
  assert.equal(zephyrThemes[0].stance, 'bullish');
  assert.equal(zephyrThemes[0].ticker, 'Samsung');
  assert.equal(rows.filter((r) => r.ticker === 'Samsung').length, 2);

  const gold = selectPosition({
    gold: { stance: 'bullish', last_mentioned: '2026-12-01', asset_class: 'sector' },
  }, 'GOLD');
  assert.equal(gold?.key, 'gold');
  assert.equal(gold?.position.stance, 'bullish');
});

test('display and storage keep an original spelling', () => {
  const single = collapseThemePositions({
    robotics: { stance: 'bullish', last_mentioned: '2026-12-01', asset_class: 'sector' },
    'S&P 500': { stance: 'bullish', last_mentioned: '2026-12-02', asset_class: 'sector' },
    'Claude Fable 5.2': { stance: 'cautious', last_mentioned: '2026-12-03', asset_class: 'sector' },
  });
  assert.deepEqual(Object.keys(single).sort(), ['Claude Fable 5.2', 'S&P 500', 'robotics']);
  assert.equal(normalizeThemeKey('robotics'), 'robotic');
  assert.equal(normalizeThemeKey('S&P 500'), 's p 500');
  assert.equal(normalizeThemeKey('Claude Fable 5.2'), 'claude fable 52');
  assert.equal(comparisonKey('robotics'), comparisonKey('robotic'));
  assert.equal(
    chooseCanonicalSpelling([
      { spelling: 'robotic', count: 1 },
      { spelling: 'robotics', count: 9 },
    ]),
    'robotics',
  );
});

test('chain addresses and punctuated tickers are not rewritten', () => {
  const sol = 'So11111111111111111111111111111111111111112';
  const prefixed = `solana:${sol}`;
  assert.equal(isPreservedKey(sol), true);
  assert.equal(isPreservedKey(prefixed), true);
  assert.equal(isPreservedKey('BRK-B'), true);
  assert.equal(isPreservedKey('BRK.B'), true);
  assert.equal(normalizeThemeKey('BRK-B'), 'BRK-B');
  assert.equal(normalizeThemeKey(prefixed), prefixed);
  assert.notEqual(comparisonKey('BRK-B'), comparisonKey('brk b'));
  assert.notEqual(comparisonKey(sol), comparisonKey(sol.toLowerCase()));
  const collapsed = collapseThemePositions({
    'BRK-B': { stance: 'bullish', last_mentioned: '2026-12-01', asset_class: 'equity' },
    [sol]: { stance: 'bullish', last_mentioned: '2026-12-01', asset_class: 'crypto' },
    [prefixed]: { stance: 'bearish', last_mentioned: '2026-12-02', asset_class: 'crypto' },
  });
  assert.equal(collapsed['BRK-B'].stance, 'bullish');
  assert.equal(collapsed[sol].stance, 'bullish');
  assert.equal(collapsed[prefixed].stance, 'bearish');
  assert.equal(resolveThemeStorageKey('BRK-B', {}, 'equity'), 'BRK-B');
  assert.equal(resolveThemeStorageKey(prefixed, {}), prefixed);
});

test('closed-call lookups stay on the raw ticker', () => {
  assert.equal(outcomeQueryTicker('S&P 500'), 'S&P 500');
  assert.equal(outcomeQueryTicker('Claude Fable 5.2'), 'Claude Fable 5.2');
  assert.equal(outcomeQueryTicker('robotics'), 'robotics');
  assert.notEqual(outcomeQueryTicker('S&P 500'), normalizeThemeKey('S&P 500'));
});

test('two spellings in one extraction resolve independently of object order', () => {
  const existing = {
    'data centers': { stance: 'bearish', last_mentioned: '2026-12-01', asset_class: 'sector' as const },
  };
  const forward = resolveEmittedPositions({
    'Data Centers': { stance: 'bullish', asset_class: 'sector' as const },
    data_centers: { stance: 'cautious', asset_class: 'sector' as const },
  }, existing);
  const backward = resolveEmittedPositions({
    data_centers: { stance: 'cautious', asset_class: 'sector' as const },
    'Data Centers': { stance: 'bullish', asset_class: 'sector' as const },
  }, existing);
  assert.deepEqual([...forward.keys()], ['data centers']);
  assert.deepEqual([...backward.keys()], ['data centers']);
  assert.equal(forward.get('data centers')?.stance, backward.get('data centers')?.stance);

  const freshA = resolveEmittedPositions({
    'Data Centers': { stance: 'bullish', asset_class: 'sector' as const },
    data_centers: { stance: 'cautious', asset_class: 'sector' as const },
  }, {});
  const freshB = resolveEmittedPositions({
    data_centers: { stance: 'cautious', asset_class: 'sector' as const },
    'Data Centers': { stance: 'bullish', asset_class: 'sector' as const },
  }, {});
  assert.deepEqual([...freshA.keys()], [...freshB.keys()]);
  assert.equal(freshA.get([...freshA.keys()][0])?.stance, freshB.get([...freshB.keys()][0])?.stance);
  assert.notEqual([...freshA.keys()][0], 'data center');
});

test('all-caps duplicates fold with the same theme, not with a different ticker', () => {
  const mr = collapseThemePositions({
    gold: { stance: 'bearish', last_mentioned: '2026-11-01', asset_class: 'sector' },
    GOLD: { stance: 'bullish', last_mentioned: '2026-12-08', asset_class: 'equity' },
  });
  assert.equal(Object.keys(mr).length, 1);
  assert.equal(mr.GOLD.stance, 'bullish');

  const names = collapseThemePositions({
    Intel: { stance: 'bullish', last_mentioned: '2026-12-02' },
    INTEL: { stance: 'neutral', last_mentioned: '2026-11-01' },
    Turtle: { stance: 'cautious', last_mentioned: '2026-12-03' },
    TURTLE: { stance: 'bearish', last_mentioned: '2026-11-02' },
  });
  assert.equal(Object.keys(names).length, 2);
  assert.equal(names.Intel.stance, 'bullish');
  assert.equal(names.Turtle.stance, 'cautious');

  const spcx = collapseThemePositions({
    $SPCX: { stance: 'bearish', last_mentioned: '2026-11-01', asset_class: 'equity' },
    SPCX: { stance: 'bullish', last_mentioned: '2026-12-04', asset_class: 'equity' },
  });
  assert.deepEqual(Object.keys(spcx), ['SPCX']);
  assert.equal(spcx.SPCX.stance, 'bullish');
  assert.equal(resolveThemeStorageKey('$SPCX', { SPCX: { stance: 'bullish', asset_class: 'equity' } }), 'SPCX');

  const listed = collapseThemePositions({
    AAPL: { stance: 'bullish', last_mentioned: '2026-12-01', asset_class: 'equity' },
    MSFT: { stance: 'bearish', last_mentioned: '2026-12-01', asset_class: 'equity' },
    GOLD: { stance: 'bullish', last_mentioned: '2026-12-01', asset_class: 'equity' },
    GLD: { stance: 'bearish', last_mentioned: '2026-12-01', asset_class: 'equity' },
  });
  assert.deepEqual(Object.keys(listed).sort(), ['AAPL', 'GLD', 'GOLD', 'MSFT']);
});

test('closed counts add each lowercased spelling once', () => {
  const closed = new Map([['meta', 165], ['gold', 111], ['crypto', 74]]);
  assert.equal(closedCountForSpellings(['META', 'meta'], closed), 165);
  assert.equal(closedCountForSpellings(['gold', 'Gold', 'GOLD'], closed), 111);
  assert.equal(closedCountForSpellings(['crypto', 'CRYPTO'], closed), 74);
  assert.equal(closedCountForSpellings(['META'], closed), closedCountForSpellings(['META', 'Meta'], closed));
});

test('distinct CJK keys do not share an empty comparison key', () => {
  assert.notEqual(comparisonKey('币安人生'), comparisonKey('牛来'));
  assert.notEqual(comparisonKey('币安人生'), 'n:');
  const fresh = resolveEmittedPositions({
    '币安人生': { stance: 'bullish', asset_class: 'sector' },
    '牛来': { stance: 'bearish', asset_class: 'sector' },
  }, {});
  assert.equal(fresh.size, 2);
  assert.equal(fresh.get('币安人生')?.stance, 'bullish');
  assert.equal(fresh.get('牛来')?.stance, 'bearish');
  assert.equal(
    resolveThemeStorageKey('牛来', { '币安人生': { stance: 'bullish', asset_class: 'sector' } }, 'sector'),
    '牛来',
  );
});

test('themes keep their stored spelling; instruments prefer a stored all-caps ticker', () => {
  const theme = collapseThemePositions({
    gold: { stance: 'bullish', last_mentioned: '2026-12-01', asset_class: 'sector' },
  });
  assert.deepEqual(Object.keys(theme), ['gold']);

  const metaName = collapseThemePositions({
    Meta: { stance: 'bullish', last_mentioned: '2026-12-02', asset_class: 'equity' },
  });
  assert.deepEqual(Object.keys(metaName), ['Meta']);

  const metaStored = collapseThemePositions({
    Meta: { stance: 'bullish', last_mentioned: '2026-12-02', asset_class: 'equity' },
    META: { stance: 'neutral', last_mentioned: '2026-12-01', asset_class: 'equity' },
  });
  assert.equal(Object.keys(metaStored)[0], 'META');
  assert.equal(metaStored.META.stance, 'bullish');

  const metaPriced = collapseThemePositions({
    Meta: { stance: 'bullish', last_mentioned: '2026-12-02', asset_class: 'equity', entry_price: 20 },
    META: { stance: 'neutral', last_mentioned: '2026-12-01', asset_class: 'equity', entry_price: 20 },
  });
  assert.equal(Object.keys(metaPriced)[0], 'META');

  const cashtags = collapseThemePositions({
    $ANT: { stance: 'bullish', last_mentioned: '2026-12-02', asset_class: 'equity' },
    $OAI: { stance: 'bearish', last_mentioned: '2026-12-02', asset_class: 'sector' },
  });
  assert.equal(cashtags.$ANT.stance, 'bullish');
  assert.equal(cashtags.$OAI.stance, 'bearish');
});

test('ANTHROPIC spellings group onto ANT', () => {
  assert.equal(comparisonKey('ANTHROPIC'), comparisonKey('ANT'));
  assert.equal(comparisonKey('$ANTHROPIC'), comparisonKey('ANT'));
  assert.equal(comparisonKey('Anthropic'), comparisonKey('ANT'));
  assert.equal(isThemeKey('ANTHROPIC'), false);
  assert.equal(isThemeKey('$ANTHROPIC'), false);
  assert.equal(isThemeKey('Anthropic'), false);
  assert.equal(isThemeKey('Samsung'), true);

  const grouped = collapseThemePositions({
    ANTHROPIC: { stance: 'bullish', last_mentioned: '2026-12-01', asset_class: 'equity' },
    ANT: { stance: 'bearish', last_mentioned: '2026-12-06', asset_class: 'equity' },
    Anthropic: { stance: 'neutral', last_mentioned: '2026-11-01', asset_class: 'sector' },
  });
  assert.deepEqual(Object.keys(grouped), ['ANT']);
  assert.equal(grouped.ANT.stance, 'bearish');

  const picked = selectPosition({
    ANTHROPIC: { stance: 'bullish', last_mentioned: '2026-12-05', asset_class: 'equity' },
  }, 'ANT');
  assert.equal(picked?.key, 'ANTHROPIC');
  assert.equal(picked?.position.stance, 'bullish');
});

test('trailing s folds words and not ticker-shaped symbols', () => {
  assert.equal(comparisonKey('memecoins'), comparisonKey('memecoin'));
  assert.equal(comparisonKey('neoclouds'), comparisonKey('neocloud'));
  assert.equal(comparisonKey('grains'), comparisonKey('grain'));
  assert.notEqual(comparisonKey('PANWS'), comparisonKey('PANW'));
  assert.notEqual(comparisonKey('GRABS'), comparisonKey('GRAB'));
  assert.notEqual(comparisonKey('LONGS'), comparisonKey('LONG'));
  assert.notEqual(comparisonKey('longs', 'equity'), comparisonKey('long', 'equity'));
  assert.equal(normalizeThemeKey('Straße'), 'straße');
});

test('same-day opposite stances do not depend on key spelling', () => {
  const goldFirst = collapseThemePositions({
    gold: { stance: 'bearish', last_mentioned: '2026-12-08', since: '2026-11-01' },
    GOLD: { stance: 'bullish', last_mentioned: '2026-12-08', since: '2026-11-01' },
  });
  const capsFirst = collapseThemePositions({
    GOLD: { stance: 'bullish', last_mentioned: '2026-12-08', since: '2026-11-01' },
    gold: { stance: 'bearish', last_mentioned: '2026-12-08', since: '2026-11-01' },
  });
  assert.equal(Object.values(goldFirst)[0].stance, 'bullish');
  assert.equal(Object.values(capsFirst)[0].stance, 'bullish');
  const laterBear = collapseThemePositions({
    gold: { stance: 'bearish', last_mentioned: '2026-12-08T18:00:00Z', since: '2026-11-01' },
    GOLD: { stance: 'bullish', last_mentioned: '2026-12-08T09:00:00Z', since: '2026-11-01' },
  });
  assert.equal(Object.values(laterBear)[0].stance, 'bearish');

  // updated_at is finer than since when last_mentioned is the same day.
  const finer = collapseThemePositions({
    gold: { stance: 'bearish', last_mentioned: '2026-12-08', since: '2026-12-01', updated_at: '2026-12-08T18:00:00Z' },
    GOLD: { stance: 'bullish', last_mentioned: '2026-12-08', since: '2026-12-08', updated_at: '2026-12-08T09:00:00Z' },
  });
  assert.equal(Object.values(finer)[0].stance, 'bearish');
});
