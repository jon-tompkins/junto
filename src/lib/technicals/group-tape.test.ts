import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chartMatches, dispatchTape, etfsFor, homeEtfs, leanOf, namesAgainst, readGroup, readOn, recentTurns, verdictOf, type GroupCall, type NameTech, type TechLookup } from './group-tape';
import type { Phase } from './phase';

const tech = (phase: Phase, x: Partial<NameTech> = {}): NameTech => ({ phase, prev: null, since: null, sector: null, sectorEtf: null, industryEtf: null, ...x });
const semi = (phase: Phase, x: Partial<NameTech> = {}) => tech(phase, { sector: 'Technology', sectorEtf: 'XLK', industryEtf: 'SMH', ...x });
const T: TechLookup = {
  SMH: tech('dropping', { since: '2026-12-02' }),
  XLK: tech('dropping'),
  XBI: tech('running', { since: '2026-12-01' }),
  BTC: tech('dropping'),
  URA: tech('crabbing'),
  NVDA: semi('dropping'),
  AMD: semi('breaking_out', { prev: 'crabbing', since: '2026-12-11' }),
  ETH: tech('dropping', { sector: 'Crypto' }),
  CCJ: tech('dropping', { sector: 'Basic Materials', sectorEtf: 'XLB' }),
};
const call = (h: string, t: string, s: string, c = 3): GroupCall => ({ h, t, s, c });

describe('etfsFor', () => {
  it('goes from most specific to least, with themes and proxies first', () => {
    assert.deepEqual(etfsFor('NVDA', T.NVDA), ['SMH', 'XLK']);
    assert.deepEqual(etfsFor('CCJ', T.CCJ), ['URA']);
    assert.deepEqual(etfsFor('CRWD', tech('running', { sectorEtf: 'XLK', industryEtf: 'IGV' })), ['CIBR', 'IGV', 'XLK']);
    assert.deepEqual(etfsFor('SEMICONDUCTORS', undefined), ['SMH']);
    assert.deepEqual(etfsFor('ETH', T.ETH), ['BTC']);
    assert.deepEqual(etfsFor('SQQQ', undefined), []);
  });
});

describe('homeEtfs', () => {
  it('reads the label', () => {
    assert.deepEqual(homeEtfs('Biotech Smart Money'), ['XBI']);
    assert.deepEqual(homeEtfs('Uranium + power'), ['URA', 'XLU']);
    assert.deepEqual(homeEtfs('Semis + AI'), ['SMH', 'IGV']);
    assert.deepEqual(homeEtfs('Something new'), []);
  });
});

describe('chartMatches', () => {
  const crypto = tech('dropping', { sector: 'Crypto' });
  it('rejects a chart that belongs to another asset', () => {
    assert.equal(chartMatches('BEAM', 'equity', crypto, { equity: 1, crypto: 1 }), false);
    assert.equal(chartMatches('MET', 'crypto', tech('running', { sector: 'Finance' }), { equity: 1, crypto: 1 }), false);
    assert.equal(chartMatches('S', 'sector', tech('running'), { equity: 0, crypto: 0 }), false);
  });
  it('tolerates a stray label and keeps themes that stand for a benchmark', () => {
    assert.equal(chartMatches('HYPE', 'equity', crypto, { equity: 8, crypto: 25 }), true);
    assert.equal(chartMatches('GOLD', 'sector', tech('crabbing', { sector: 'Industrials' }), { equity: 0, crypto: 0 }), true);
    assert.equal(chartMatches('BTC', 'crypto', tech('dropping'), { equity: 0, crypto: 9 }), true);
  });
});

describe('readOn', () => {
  it('gives each account one vote however many calls it has', () => {
    const r = readOn('SMH', [call('loud', 'NVDA', 'bullish'), call('loud', 'AMD', 'bullish'), call('a', 'NVDA', 'bearish'), call('b', 'AMD', 'bearish'), call('c', 'AMD', 'bearish')], T);
    assert.equal(r.voices, 4);
    assert.equal(r.bulls, 1);
    assert.equal(r.bears, 3);
    assert.equal(r.net, -0.5);
    assert.equal(r.lean, 'bearish');
    assert.equal(r.verdict, 'with');
  });
  it('has no lean on a single account, and ignores unknown stances', () => {
    const r = readOn('SMH', [call('a', 'NVDA', 'bullish'), call('b', 'NVDA', 'watching')], T);
    assert.equal(r.voices, 1);
    assert.equal(r.lean, null);
    assert.equal(r.verdict, null);
  });
});

describe('leanOf', () => {
  it('always agrees with the counts shown next to it', () => {
    assert.equal(leanOf(1, 1, 3), 'split');
    assert.equal(leanOf(1, 0, 2), 'split');
    assert.equal(leanOf(3, 2, 5), 'split');
    assert.equal(leanOf(2, 0, 2), 'bullish');
    assert.equal(leanOf(10, 5, 16), 'leaning bullish');
    assert.equal(leanOf(2, 5, 8), 'leaning bearish');
  });
});

describe('verdictOf', () => {
  it('needs both a lean and a trend', () => {
    assert.equal(verdictOf('bullish', 'dropping'), 'against');
    assert.equal(verdictOf('leaning bullish', 'running'), 'with');
    assert.equal(verdictOf('bearish', 'breaking_out'), 'against');
    assert.equal(verdictOf('bullish', 'crabbing'), null);
    assert.equal(verdictOf('split', 'dropping'), null);
  });
});

describe('readGroup', () => {
  it('lists home benchmarks first even with no calls, and drops one-voice others', () => {
    const r = readGroup([call('a', 'NVDA', 'bullish'), call('b', 'NVDA', 'bullish'), call('a', 'ETH', 'bullish')], T, ['XBI']);
    assert.deepEqual(r.map((x) => x.etf), ['XBI', 'SMH']);
    assert.equal(r[1].verdict, 'against');
  });
  it('a broad home benchmark counts the calls filed under its industries', () => {
    const r = readGroup([call('a', 'NVDA', 'bullish'), call('b', 'AMD', 'bullish')], T, ['XLK']);
    assert.equal(r[0].etf, 'XLK');
    assert.equal(r[0].voices, 2);
  });
});

describe('dispatch text', () => {
  const now = Date.parse('2026-12-14T15:00:00Z');
  const calls = [call('a', 'NVDA', 'bullish'), call('b', 'NVDA', 'bullish'), call('a', 'AMD', 'bullish'), call('a', 'BTC', 'bullish'), call('b', 'BTC', 'bullish')];
  it('finds fresh turns and calls against the chart, names only', () => {
    assert.deepEqual(recentTurns(calls, T, now).map((x) => x.t), ['AMD']);
    assert.deepEqual(namesAgainst(calls, T).map((x) => x.t), ['NVDA']);
  });
  it('states the lean and keeps dates out of the writer block', () => {
    const d = dispatchTape(calls, T, { label: 'Semis + AI', noun: 'pod', asOf: '2026-12-11', now })!;
    assert.match(d.section, /\*\*Semiconductors \(SMH\)\*\* has been dropping since Dec 2\. The pod is bullish \(2 bullish\), against the trend\./);
    assert.match(d.section, /\$AMD breaking out \(Dec 11\)/);
    assert.doesNotMatch(d.block, /Dec \d/);
  });
  it('returns null when nothing maps', () => {
    assert.equal(dispatchTape([], {}, { label: 'x', noun: 'group', asOf: null }), null);
  });
});
