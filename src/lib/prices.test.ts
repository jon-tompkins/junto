import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  benchmarkTicker,
  classifyTicker,
  equitySectorFallback,
  isEquityDespiteCrypto,
  resolveListedClass,
  yahooSymbol,
} from './prices';

describe('equity symbols that collide with a crypto token', () => {
  it('classifies ANT as the equity, including aliases, even against a crypto majority', () => {
    assert.equal(classifyTicker('ANT'), 'equity');
    assert.equal(classifyTicker('$ANT'), 'equity');
    assert.equal(classifyTicker('ANTHROPIC'), 'equity');
    assert.equal(classifyTicker('$ANTHROPIC'), 'equity');
    assert.equal(classifyTicker('Anthropic'), 'equity');
    assert.equal(isEquityDespiteCrypto('ANTHROPIC'), true);
    assert.equal(equitySectorFallback('ANT'), 'Technology');
    assert.equal(equitySectorFallback('Anthropic'), 'Technology');

    assert.equal(resolveListedClass('ANT', 14), 'equity');
    assert.equal(resolveListedClass('ANTHROPIC', 100), 'equity');
    assert.equal(resolveListedClass('$ANTHROPIC', 1), 'equity');

    assert.equal(yahooSymbol('ANT'), 'ANT');
    assert.equal(yahooSymbol('ANTHROPIC'), 'ANT');
    assert.equal(yahooSymbol('$ANTHROPIC'), 'ANT');
    assert.equal(yahooSymbol('Anthropic'), 'ANT');
    assert.equal(benchmarkTicker('ANT'), 'SPY');
    assert.equal(benchmarkTicker('ANTHROPIC'), 'SPY');

    // Voices are equity-majority. The static crypto list must not win.
    assert.equal(classifyTicker('CVX'), 'equity');
    assert.equal(classifyTicker('CAKE'), 'equity');
    assert.equal(yahooSymbol('CVX'), 'CVX');
    assert.equal(yahooSymbol('CAKE'), 'CAKE');
    assert.equal(resolveListedClass('CVX', 10), 'equity');
    assert.equal(resolveListedClass('CAKE', 10), 'equity');
    assert.equal(equitySectorFallback('CVX'), 'Energy');
    assert.equal(equitySectorFallback('CAKE'), 'Consumer Discretionary');
  });

  it('still lets a crypto majority pick the coin when the symbol is not a known equity', () => {
    assert.equal(classifyTicker('BTC'), 'crypto');
    assert.equal(yahooSymbol('BTC'), 'BTC-USD');
    assert.equal(resolveListedClass('BTC', -20), 'crypto');
    assert.equal(benchmarkTicker('BTC'), 'BTC');

    // ZEC and STX are not in CRYPTO_TICKERS. Voices decide. ANT does not.
    assert.equal(classifyTicker('ZEC'), 'equity');
    assert.equal(resolveListedClass('ZEC', 4), 'crypto');
    assert.equal(resolveListedClass('ZEC', -3), 'equity');
    assert.equal(yahooSymbol('ZEC'), 'ZEC');
    assert.equal(resolveListedClass('STX', 1), 'crypto');
    assert.equal(resolveListedClass('STX', 0), 'equity');
  });

  it('leaves mixed-case names and ambiguous themes alone', () => {
    assert.equal(classifyTicker('Gold'), 'theme');
    assert.equal(classifyTicker('btc'), 'theme');
    assert.equal(yahooSymbol('Gold'), null);
    assert.equal(classifyTicker('NVDA'), 'equity');
    assert.equal(yahooSymbol('NVDA'), 'NVDA');
  });
});
