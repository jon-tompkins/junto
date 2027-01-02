import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toOpenSmartCall, toSmartCall } from './leaderboard';
import {
  canonicalTicker,
  guardExtractedPosition,
  isScoredInstrument,
  presentClosedCall,
  presentOpenPosition,
  summarizeHitRate,
  tickerIlikeFilter,
  tickerMatchPatterns,
  tickerSpellings,
} from './instruments';
import { isPriceable, storedAnalystEntryPrice } from './prices';
import { EXTRACTION_USER_INSTRUCTION, PROFILE_EXTRACTION_SYSTEM_PROMPT } from './synthesis/tweet-stance';

const POST_ANT = '2026-11-19';
const PRE_ANT = '2026-11-18';
const POST_SPCX = '2026-06-12';

describe('listing dates and private companies', () => {
  it('a post-IPO ANT or SPCX call prices and scores normally', () => {
    assert.equal(storedAnalystEntryPrice('ANT', 'equity', ['Anthropic'], 119.2, POST_ANT), 119.2);
    assert.equal(storedAnalystEntryPrice('$ANT', 'equity', [], 119.2, '2026-12-01'), 119.2);
    assert.equal(storedAnalystEntryPrice('SPCX', 'equity', ['SpaceX'], 140, POST_SPCX), 140);
    assert.equal(isPriceable('ANT', 'equity'), true);
    assert.equal(isScoredInstrument('ANT', POST_ANT), true);
    assert.equal(isScoredInstrument('SPCX', '2026-12-01'), true);

    const rate = summarizeHitRate([
      { ticker: 'ANT', outcome: 'win', return_pct: 8, entry_date: POST_ANT },
      { ticker: 'SPCX', outcome: 'loss', return_pct: -4, entry_date: POST_SPCX },
    ]);
    assert.equal(rate.wins, 1);
    assert.equal(rate.losses, 1);
    assert.equal(rate.scored, 2);

    const closed = {
      outcome: 'win' as const,
      entry_date: POST_ANT,
      exit_date: '2026-12-20',
      is_reaction: false,
      alpha_pct: 6,
    };
    assert.equal(toSmartCall({ ticker: 'ANT', ...closed })?.alpha, 6);
    assert.equal(toOpenSmartCall({
      ticker: 'SPCX', since: POST_SPCX, last_mentioned: '2026-12-01', is_reaction: false, mark_alpha_pct: 3,
    }, { now: Date.parse('2026-12-15T00:00:00Z') })?.alpha, 3); // pinned clock: an open call goes stale with the calendar

    const view = presentOpenPosition('ANT', {
      stance: 'bullish' as const, since: POST_ANT, asset_class: 'equity' as const, entry_price: 83,
    });
    assert.equal(view.entry_price, 83);
    assert.equal(view.asset_class, 'equity');
  });

  it('a pre-IPO ANT call is unpriced and excluded, and a close stays unscored', () => {
    assert.equal(storedAnalystEntryPrice('ANT', 'equity', ['Anthropic'], 85.78, PRE_ANT), null);
    assert.equal(isScoredInstrument('ANT', PRE_ANT), false);
    assert.equal(isScoredInstrument('$ANT', PRE_ANT), false);

    const rate = summarizeHitRate([
      { ticker: 'ANT', outcome: 'win', return_pct: 40, entry_date: PRE_ANT },
      { ticker: 'NVDA', outcome: 'loss', return_pct: -10, entry_date: '2026-01-01' },
    ]);
    assert.equal(rate.wins, 0);
    assert.equal(rate.losses, 1);
    assert.equal(rate.scored, 1);
    assert.equal(rate.avg_return_pct, -10);

    assert.equal(toSmartCall({
      ticker: 'ANT', outcome: 'win', entry_date: PRE_ANT, exit_date: '2026-12-20',
      is_reaction: false, alpha_pct: 12,
    }), null);
    assert.equal(toOpenSmartCall({
      ticker: 'ANT', since: PRE_ANT, is_reaction: false, mark_alpha_pct: 9,
    }), null);

    const open = presentOpenPosition('ANT', {
      stance: 'bearish' as const, since: PRE_ANT, asset_class: 'equity' as const,
      entry_price: 85.78, entry_at: PRE_ANT,
    });
    assert.equal(open.entry_price, undefined);
    assert.equal(open.stance, 'bearish');

    const closed = presentClosedCall({
      ticker: 'ANT', entry_date: PRE_ANT, outcome: 'win', return_pct: 40,
      entry_price: 85.78, exit_price: 115, alpha_pct: -2.8,
    });
    assert.equal(closed.outcome, 'unscored');
    assert.equal(closed.return_pct, null);
    assert.equal(closed.entry_price, null);
    assert.equal(closed.alpha_pct, null);
  });

  it('OpenAI is unpriced and an alias does not unprice a real ticker', () => {
    assert.equal(storedAnalystEntryPrice('OpenAI', 'sector', [], 50, '2026-12-01'), null);
    assert.equal(storedAnalystEntryPrice('OAI', 'equity', [], 50, '2026-12-01'), null);
    assert.equal(storedAnalystEntryPrice('$OAI', 'equity', [], 50, '2026-12-01'), null);
    assert.equal(isScoredInstrument('OAI'), false);
    assert.equal(guardExtractedPosition('OAI', 'equity').priceable, false);
    assert.equal(guardExtractedPosition('OAI', 'equity').asset_class, 'sector');

    assert.equal(storedAnalystEntryPrice('TSLA', 'equity', ['Anthropic'], 250, '2026-12-01'), 250);
    assert.equal(storedAnalystEntryPrice('CBRS', 'equity', ['Cerebras'], 40, '2026-05-14'), 40);
    assert.equal(storedAnalystEntryPrice('ANTZ', 'equity', ['Anthropic'], 12, '2026-12-01'), 12);
    assert.equal(isPriceable('CBRS', 'equity'), true);
    assert.equal(isPriceable('TSLA', 'equity'), true);
    assert.equal(isPriceable('ANTZ', 'equity'), true);
    assert.equal(guardExtractedPosition('TSLA', 'equity', ['OpenAI']).priceable, true);
    assert.equal(guardExtractedPosition('CBRS', 'equity', ['Cerebras']).asset_class, 'equity');
  });

  it('tells the model to use real tickers for listings and names for private companies', () => {
    assert.match(PROFILE_EXTRACTION_SYSTEM_PROMPT, /Use the tickers ANT, SPCX, and CBRS/);
    assert.match(PROFILE_EXTRACTION_SYSTEM_PROMPT, /Do not invent one/);
    assert.match(PROFILE_EXTRACTION_SYSTEM_PROMPT, /OpenAI/);
    assert.match(PROFILE_EXTRACTION_SYSTEM_PROMPT, /asset_class "sector"/);
    assert.match(PROFILE_EXTRACTION_SYSTEM_PROMPT, /only this account's own words count as its stance/);
    assert.match(EXTRACTION_USER_INSTRUCTION, /do not invent a ticker/i);
  });

  it('ANTHROPIC spellings are ANT, and pre-listing calls stay unpriced', () => {
    assert.equal(canonicalTicker('ANTHROPIC'), 'ANT');
    assert.equal(canonicalTicker('$ANTHROPIC'), 'ANT');
    assert.equal(canonicalTicker('Anthropic'), 'ANT');
    assert.equal(canonicalTicker('$ant'), 'ANT');
    assert.ok(tickerSpellings('ANT').includes('ANTHROPIC'));
    assert.ok(tickerSpellings('ANT').includes('$ANTHROPIC'));
    assert.ok(tickerSpellings('$ANTHROPIC').includes('Anthropic'));
    assert.ok(tickerMatchPatterns('ANTHROPIC')?.includes('ANT'));
    assert.ok(tickerMatchPatterns('$ANTHROPIC')?.includes('$ANT'));
    assert.ok(tickerMatchPatterns('ANT')?.includes('Anthropic'));

    assert.equal(storedAnalystEntryPrice('ANTHROPIC', 'equity', [], 115, POST_ANT), 115);
    assert.equal(storedAnalystEntryPrice('$ANTHROPIC', 'equity', [], 115, '2026-12-01'), 115);
    assert.equal(storedAnalystEntryPrice('Anthropic', 'equity', [], 115, '2026-12-01'), 115);
    assert.equal(storedAnalystEntryPrice('ANTHROPIC', 'equity', [], 115, PRE_ANT), null);
    assert.equal(storedAnalystEntryPrice('$ANTHROPIC', 'sector', [], 80, PRE_ANT), null);
    assert.equal(isScoredInstrument('ANTHROPIC', PRE_ANT), false);
    assert.equal(isScoredInstrument('$ANTHROPIC', POST_ANT), true);
    assert.equal(isScoredInstrument('Anthropic', '2026-07-27'), false);
    assert.equal(isPriceable('ANTHROPIC', 'equity'), true);
    assert.equal(isPriceable('Anthropic', 'sector'), true);
  });

  it('matches mixed-case themes, KRX codes, and GPT-6 without uppercasing the request', () => {
    for (const theme of ['gold', 'Gold', 'GOLD', 'semiconductors', 'oil']) {
      const patterns = tickerMatchPatterns(theme);
      assert.ok(patterns, theme);
      assert.ok(patterns!.includes(theme.trim()), theme);
      const filter = tickerIlikeFilter(theme);
      assert.match(filter ?? '', /ticker\.ilike\./, theme);
      assert.equal(filter?.includes('.in.'), false);
    }
    assert.deepEqual(tickerMatchPatterns('034020'), ['034020']);
    assert.deepEqual(tickerMatchPatterns('GPT-6'), ['GPT-6']);
    const addr = '0x' + 'ab'.repeat(20);
    assert.ok(tickerMatchPatterns(addr)?.includes(addr));
    assert.ok(tickerMatchPatterns('Healthcare AI app (chronic condition monitoring)'));
    assert.ok(tickerMatchPatterns('ethereum:0x163f8c2467924be0ae7b5347228cabf260318753'));
  });

  it('escapes an underscore so the generated filter treats it as a literal', () => {
    const filter = tickerIlikeFilter('data_centers') ?? '';
    assert.match(filter, /ticker\.ilike\."data\\_centers"/);
    assert.equal(filter.includes('data_centers'), false);
    assert.equal(tickerMatchPatterns('_'), null);
  });

  it('rejects filter punctuation instead of building a query string', () => {
    for (const bad of ['%', '_', '"', ',', 'ANT%', 'ANT",id.eq.1', 'ANT,OR', "ANT'", '100%']) {
      assert.equal(tickerMatchPatterns(bad), null, bad);
      assert.equal(tickerIlikeFilter(bad), null, bad);
    }
    assert.equal(tickerMatchPatterns(''), null);
    const filter = tickerIlikeFilter('ANT') ?? '';
    assert.match(filter, /ticker\.ilike\./);
    assert.equal(filter.includes('.in.'), false);
    assert.ok(!filter.includes('%'));
    assert.ok(!filter.includes('"id'));
  });

  it('themes stay unpriced', () => {
    assert.equal(isPriceable('semiconductors', 'sector'), false);
    assert.equal(isPriceable('AI', 'sector'), false);
    assert.equal(storedAnalystEntryPrice('NVDA', 'equity', ['NVIDIA'], 140.25, '2026-12-01'), 140.25);
  });
});
