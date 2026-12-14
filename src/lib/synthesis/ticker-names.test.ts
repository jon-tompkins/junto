import test from 'node:test';
import assert from 'node:assert/strict';
import { tickerNamesBlock } from './ticker-names';

test('gives the real name for the tickers the writer got wrong', () => {
  const block = tickerNamesBlock('long $SKHY and $LPTH, $tpr is not a reactor company');
  assert.match(block, /\$SKHY = SK hynix Inc\./);
  assert.match(block, /\$LPTH = LightPath Technologies/);
  assert.match(block, /\$TPR = Tapestry/);
});

test('lists only cashtags that are in the prompt, once each', () => {
  const block = tickerNamesBlock('$MU $MU and NVDA without a cashtag, $1.5B raised');
  assert.equal(block.match(/\$MU = /g)?.length, 1);
  assert.doesNotMatch(block, /NVDA|\$B = /);
});

test('an unknown ticker or a token gets the rule but no name', () => {
  const block = tickerNamesBlock('$CXMT $SI $BTC');
  assert.match(block, /Never guess/);
  assert.doesNotMatch(block, / = /);
});
