import { test } from 'node:test';
import assert from 'node:assert/strict';
import { marketReadEmail, tickerReadEmail } from './lead-read';

test('ticker read email: phase, crowd, reliable voices, escaped html, weekly footer', () => {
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
  assert.match(m.text, /one short update a week/);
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

test('weekly ticker email: changes first, unsubscribe link in text + html', () => {
  const m = tickerReadEmail(
    { ticker: 'NVDA', found: true, phase: 'breaking_out' } as any,
    'https://www.myjunto.xyz/api/email/unsubscribe?token=abc',
    {
      summary: '2 new calls, trend turned up',
      changes: [
        { type: 'phase_change', date: '2026-12-08', from_phase: 'basing', to_phase: 'breaking_out' },
        { type: 'stance_flip', date: '2026-12-07', voice: 'someone', from_stance: 'bearish', to_stance: 'bullish', smart_money: true, closed_return_pct: -2 },
        { type: 'call_closed', date: '2026-12-06', voice: 'other', stance: 'bullish', reason: 'tp', outcome: 'win', return_pct: 12.34, alpha_pct: 5, smart_money: false },
      ],
    },
  );
  assert.equal(m.subject, '$NVDA this week');
  assert.ok(m.text.startsWith('This week: 2 new calls'));
  assert.match(m.text, /@someone \(smart money\) flipped bearish → bullish/);
  assert.match(m.text, /@other's bullish call closed \(\+12\.3%\)/);
  assert.match(m.text, /Unsubscribe: https:\/\/www\.myjunto\.xyz\/api\/email\/unsubscribe\?token=abc/);
  assert.match(m.html, /href="https:\/\/www\.myjunto\.xyz\/api\/email\/unsubscribe\?token=abc"/);
});

test('weekly ticker email with a quiet week still sends the read', () => {
  const m = tickerReadEmail({ ticker: 'AAPL', found: true } as any, undefined, { changes: [] });
  assert.match(m.text, /This week: quiet/);
  assert.ok(!m.text.includes('Unsubscribe:'));
});
