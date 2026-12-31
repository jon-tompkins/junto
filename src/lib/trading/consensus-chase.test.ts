import { test } from 'node:test';
import assert from 'node:assert/strict';
import { consensusChaseOk, sideNotional, CONSENSUS_CHASE_PCT } from './autopilot';
import { applyPortfolioNoVeto, isPortfolioLevelReject } from './decide';

test('consensusChaseOk: 3+ holders, ≥2:1 capital, within 10%', () => {
  assert.equal(consensusChaseOk(8.6, 6, 28e6, 8.6e6).ok, true);   // ZEC Dec 29
  assert.equal(consensusChaseOk(20.2, 6, 28e6, 8.6e6).ok, false); // too far past entry
  assert.equal(consensusChaseOk(5, 2, 28e6, 0).ok, false);        // too few holders
  assert.equal(consensusChaseOk(5, 3, 15e6, 10e6).ok, false);     // 1.5:1 isn't enough
  assert.equal(consensusChaseOk(CONSENSUS_CHASE_PCT, 3, 3e6, 0).ok, true); // no opposition
});

test('sideNotional sums roster capital per side, skipping dust', () => {
  const m = new Map<string, any[]>([
    ['a', [{ coin: 'ZEC', szi: 10, positionValue: 17e6 }]],
    ['b', [{ coin: 'ZEC', szi: -5, positionValue: 8.5e6 }]],
    ['c', [{ coin: 'ZEC', szi: 1, positionValue: 500 }]],
    ['d', [{ coin: 'HYPE', szi: 1, positionValue: 1e6 }]],
  ]);
  assert.deepEqual(sideNotional(m, 'ZEC'), { long: 17e6, short: 8.5e6 });
});

const sig = (ticker: string, conviction: any, urls = ['https://hypurrscan.io/address/0xabc']) =>
  ({ ticker, direction: 'long' as const, conviction, rationale: '[event] roster', source_urls: urls });

test('isPortfolioLevelReject: by kind or by wording', () => {
  assert.equal(isPortfolioLevelReject({ kind: 'portfolio', reason: 'x' }), true);
  assert.equal(isPortfolioLevelReject({ reason: 'Correlation budget already consumed by open ETH long' }), true);
  assert.equal(isPortfolioLevelReject({ reason: 'ETH long already -$31 consumes most long risk budget' }), true);
  assert.equal(isPortfolioLevelReject({ reason: 'Lead wallet 0x03ba95 has no ledger history', kind: 'signal' }), false);
});

test('applyPortfolioNoVeto: c4 portfolio veto opens at c3; signal vetoes and c3 stand', () => {
  const reasons = new Map([['ZEC', 'decide: risk budget'], ['PUMP', 'decide: unknown wallet'], ['TAO', 'decide: correlation']]);
  const out = applyPortfolioNoVeto([sig('ZEC', 4), sig('PUMP', 4), sig('TAO', 3)], [], reasons, new Set(['ZEC', 'TAO']), { max_position_pct: 10 }, 1000);
  assert.equal(out.length, 1);
  assert.equal(out[0].ticker, 'ZEC');
  assert.equal(out[0].conviction, 3);
  assert.match(out[0].entry_thesis, /risk budget/);
  assert.equal(reasons.has('ZEC'), false);
  assert.equal(reasons.has('PUMP'), true);
});

test('applyPortfolioNoVeto: keeps accepted decisions, no duplicates', () => {
  const d: any = { ticker: 'ZEC', side: 'long', conviction: 4, source_urls: ['u'] };
  const out = applyPortfolioNoVeto([sig('ZEC', 4)], [d], new Map(), new Set(['ZEC']), { max_position_pct: 10 }, 1000);
  assert.equal(out.length, 1);
  assert.equal(out[0], d);
});
