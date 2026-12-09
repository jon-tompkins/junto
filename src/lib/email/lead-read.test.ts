import { test } from 'node:test';
import assert from 'node:assert/strict';
import { marketReadEmail, tickerReadEmail } from './lead-read';

test('ticker read email: phase, crowd, reliable voices, escaped html, one-time footer', () => {
  const m = tickerReadEmail({
    ticker: 'NVDA',
    found: true,
    phase: 'dropping',
    sector_etf: 'XLK',
    sector_phase: 'dropping',
    chg_1m_pct: -27.3,
    crowd: 'split',
    voices: { bull: 29, bear: 36, neutral: 7 },
    reliable_voices: [{ handle: 'a<b', stance: 'bullish', hit_rate: 0.55, scored_calls: 273, smart_money: true }],
    trend: { voices_mentioning: { last_7d: 41, prior_7d: 15 } },
  });
  assert.equal(m.subject, 'The $NVDA read');
  assert.match(m.text, /29 bullish, 36 bearish/);
  assert.match(m.text, /55% hit rate over 273 scored calls \(smart money\)/);
  assert.match(m.text, /41 this week vs 15/);
  assert.match(m.text, /one-time email/);
  assert.match(m.html, /@a&lt;b/);
  assert.ok(!m.html.includes('@a<b'));
  assert.match(m.text, /myjunto\.xyz\/tickers\/NVDA/);
});

test('ticker read email: unknown ticker sends a pointer, not an empty read', () => {
  const m = tickerReadEmail({ ticker: 'ZZZ', found: false });
  assert.match(m.text, /don't have a read on \$ZZZ/);
});

test('market read email lists markets and voice lean', () => {
  const m = marketReadEmail({
    market: [{ ticker: 'SPY', label: 'S&P 500', phase: 'rolling_over', chg20d: -3.76 }],
    macro: [{ asset: 'Equities', bull: 15, bear: 31 }, { asset: 'Empty', bull: 0, bear: 0 }],
  });
  assert.match(m.text, /S&P 500 \(SPY\): .*-3\.8% over a month/);
  assert.match(m.text, /Equities: 15 bullish, 31 bearish/);
  assert.ok(!m.text.includes('Empty'));
  assert.match(m.html, /S&amp;P 500/);
});
