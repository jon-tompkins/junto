import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rotate, resolveSector, type SectorScore } from './sector-smart-money';

const row = (id: string, score: number, passes = true): SectorScore => ({
  source_id: id, handle: id, sector: 'Crypto', effective: 10, closed: 5, open: 2,
  avg_alpha_pct: score, score, profit_factor: 2, hit_rate: 0.6, reaction_share: 0,
  passes, fail_reason: passes ? null : 'negative alpha',
});

describe('rotate', () => {
  const ranked = Array.from({ length: 20 }, (_, i) => row(`s${i + 1}`, 20 - i));
  it('fills the top 8 on first run', () => {
    const r = rotate(ranked, new Set());
    assert.deepEqual(r.roster.map((x) => x.source_id), ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8']);
    assert.deepEqual(r.removed, []);
  });
  it('keeps an incumbent ranked 9–15 but drops one below 15', () => {
    const r = rotate(ranked, new Set(['s12', 's18']));
    const ids = r.roster.map((x) => x.source_id);
    assert.ok(ids.includes('s12'));
    assert.ok(!ids.includes('s18'));
    assert.deepEqual(r.removed.map((x) => x.source_id), ['s18']);
    assert.equal(r.roster.length, 8);
  });
  it('drops an incumbent that stops passing gates', () => {
    const ranked2 = [...ranked.slice(1), row('s1', 25, false)];
    const r = rotate(ranked2, new Set(['s1']));
    assert.equal(r.removed[0].source_id, 's1');
    assert.equal(r.removed[0].reason, 'negative alpha');
  });
});

describe('resolveSector', () => {
  const tech = new Map([['NVDA', 'Technology'], ['STX', 'Crypto'], ['LINK', 'Industrials']]);
  it('maps coins, themes and collisions', () => {
    assert.equal(resolveSector('BTC', tech), 'Crypto');
    assert.equal(resolveSector('nvda', tech), 'Technology');
    assert.equal(resolveSector('semiconductors', tech), 'Technology');
    assert.equal(resolveSector('STX', tech), 'Technology');
    assert.equal(resolveSector('ANT', new Map([['ANT', 'Crypto']])), 'Technology');
    assert.equal(resolveSector('ANTHROPIC', new Map([['ANT', 'Crypto']])), 'Technology');
    assert.equal(resolveSector('$ANTHROPIC', new Map()), 'Technology');
    assert.equal(resolveSector('ANT', new Map([['ANT', 'Technology']])), 'Technology');
    assert.equal(resolveSector('LINK', tech), 'Industrials');
    assert.equal(resolveSector('XBI', tech), 'Health Care');
    assert.equal(resolveSector('SPY', tech), null);
  });
});
