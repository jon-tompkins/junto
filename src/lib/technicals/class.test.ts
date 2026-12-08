import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_BARS } from './phase';
import { shortHistoryAction, technicalsMismatch } from './class';

describe('technicals class vs current resolution', () => {
  it('does not serve a crypto row for an equity resolution', () => {
    assert.equal(technicalsMismatch('ANT', { sector: 'Crypto' }), true);
    assert.equal(technicalsMismatch('ANTHROPIC', { sector: 'Crypto' }), true);
    assert.equal(technicalsMismatch('CVX', { sector: 'Crypto' }), true);
    assert.equal(technicalsMismatch('CAKE', { sector: 'Crypto' }), true);
    assert.equal(technicalsMismatch('ANT', { sector: 'Technology' }), false);
    assert.equal(technicalsMismatch('BTC', { sector: 'Crypto' }), false);
    assert.equal(technicalsMismatch('NVDA', { sector: 'Technology' }), false);
    assert.equal(technicalsMismatch('ANT', { sector: null }), false);
  });

  it('still returns coins that are not in the equity override', () => {
    for (const ticker of ['HYPE', 'ZEC', 'TAO', 'XMR', 'TON']) {
      assert.equal(technicalsMismatch(ticker, { sector: 'Crypto' }), false, ticker);
      assert.equal(technicalsMismatch(ticker, { sector: 'Technology' }), false, ticker);
      assert.equal(shortHistoryAction({
        ticker, barCount: 13, storedSector: 'Crypto', votesOk: false,
      }), 'skip', ticker);
    }
  });

  it('clears a stale other-class row when the equity history is shorter than a phase', () => {
    assert.equal(shortHistoryAction({
      ticker: 'ANT', barCount: 13, storedSector: 'Crypto',
    }), 'clear');
    assert.equal(shortHistoryAction({
      ticker: 'ANT', barCount: MIN_BARS - 1, storedSector: 'Crypto',
    }), 'clear');
    assert.equal(shortHistoryAction({
      ticker: 'ANT', barCount: MIN_BARS, storedSector: 'Crypto',
    }), 'skip');
    assert.equal(shortHistoryAction({
      ticker: 'ANT', barCount: 13, storedSector: null,
    }), 'skip');
    assert.equal(shortHistoryAction({
      ticker: 'ANT', barCount: 13, storedSector: 'Technology',
    }), 'skip');
    assert.equal(shortHistoryAction({
      ticker: 'BTC', barCount: 13, storedSector: 'Crypto',
    }), 'skip');
    assert.equal(shortHistoryAction({
      ticker: 'ANT', barCount: 13, storedSector: 'Crypto', votesOk: false,
    }), 'skip');
    assert.equal(shortHistoryAction({
      ticker: 'HYPE', barCount: 10, storedSector: 'Crypto', votesOk: true,
    }), 'skip');
  });
});
