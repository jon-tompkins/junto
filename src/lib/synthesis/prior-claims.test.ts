import test from 'node:test';
import assert from 'node:assert/strict';
import { stripDamagingClaims } from './prior-claims';
import { buildSourceContentPrompt } from './generator-v2';

const SIGNAL = `Gold and silver are flashing liquidity warnings again. Simultaneously, banks are hemorrhaging from two vectors: AI-accelerated cryptanalysis (JPMorgan, Principal, Fidelity breached; Cloudflare insiders selling on collapse rumors) and retrofit capital drain. Weekly close above $1.5B matters.`;

test('drops only the sentences that make a damaging claim', () => {
  assert.equal(
    stripDamagingClaims(SIGNAL),
    'Gold and silver are flashing liquidity warnings again. Weekly close above $1.5B matters.',
  );
});

test('leaves ordinary market text alone', () => {
  const s = '- **$BTC / 40K zone** — Spot accumulation, not panic. Breakout above 45K = next inflection.';
  assert.equal(stripDamagingClaims(s), s);
});

test('prior dispatches reach the writer without the claim, current tweets are untouched', () => {
  const prompt = buildSourceContentPrompt(
    { a: [{ content: 'Acme says it was hacked, per its 8-K', posted_at: '2026-12-14T10:00:00Z', likes: 1, retweets: 0 }] } as never,
    undefined, null, 'x', undefined, undefined, undefined,
    [{ subject: 'Banks Bleed as Fidelity Breached', content: SIGNAL, generated_at: '2026-12-14T14:02:00Z' }],
  );
  const beforeRules = prompt.split('## OUTPUT FORMAT')[0];
  assert.ok(!/Fidelity/.test(beforeRules));
  assert.match(beforeRules, /Gold and silver/);
  assert.match(beforeRules, /Acme says it was hacked/);
});
