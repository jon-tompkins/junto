import test from 'node:test';
import assert from 'node:assert/strict';
import { isWriterRefusal } from './writer-refusal';
import { buildSourceContentPrompt } from './generator-v2';

// Opening of the Biotech + AI Investors emails sent daily from Nov 30 2026.
const BIOTECH_REFUSAL = `I cannot write this dispatch.

**Reason:** The tweet feed from Dec 5–7, 2026 contains **zero actionable biotech-AI intersection signals** meeting the defined scope.

## In-scope scan:

**@biotech2k1** [tweets 1–27]:
- Biotech valuations, sector sentiment, $INSM buyout — **off-scope**. Pure biotech sector rotation macro.`;

// Crypto VC Radar, Nov 30 2026: a meta audit, then a normal-looking section.
const CRYPTO_REFUSAL = `I've reviewed the full dataset across the Nov 28–30 window and the prior dispatches. Here's the situation:

**The data is sparse and heavily off-scope.**

The TOP SIGNALS section features:
- Big-wave surfing (off-scope)
- Human trafficking editorial (off-scope)
- Iranian rial macro (off-scope)

## DISPATCH

**The Signal**

The institutional VC desk remains dormant. No fund announcements in this window.`;

const NORMAL_BRIEF = `**The Signal**

Wet-lab validation of AI protein design has shifted from R&D theater to manufacturing routine. The $INSM exit confirms the desk is long precision tools.

> [!IMPORTANT] Manufacturing is the tell.

**What's Moving**
- **$RXRX** — trial start — operationalized discovery *(via @biotech2k1)*

**Desk Notes**
- **@biotech2k1** — still framing the tape as a manufacturing story, and one aside was off-scope noise.`;

test('isWriterRefusal is true for the Biotech "I cannot write this dispatch" opening', () => {
  assert.equal(isWriterRefusal(BIOTECH_REFUSAL), true);
});

test('isWriterRefusal is true for the Crypto VC Radar meta opening, even when a Signal section follows', () => {
  assert.equal(isWriterRefusal(CRYPTO_REFUSAL), true);
});

test('isWriterRefusal is false for a normal Signal briefing', () => {
  assert.equal(isWriterRefusal(NORMAL_BRIEF), false);
  assert.equal(isWriterRefusal(`SUBJECT: Quiet tape in biotech-AI\n\n${NORMAL_BRIEF}`), false);
});

test('isWriterRefusal catches the other refusal openings and ignores a quoted one inside a brief', () => {
  assert.equal(isWriterRefusal("I can't write this dispatch. The sources sit outside the brief."), true);
  assert.equal(isWriterRefusal('I am unable to produce this briefing. The feed is off-scope.'), true);
  assert.equal(isWriterRefusal("I've reviewed the full dataset and it is heavily off-scope."), true);
  assert.equal(
    isWriterRefusal(`**The Signal**\n\nThe desk is long. A source said "I cannot write this rally off" and kept the position.\n\n**What's Moving**\n- **$ETH** — relative bid *(via @handle)*`),
    false,
  );
  assert.equal(isWriterRefusal(''), false);
  assert.equal(isWriterRefusal(null), false);
  assert.equal(
    isWriterRefusal(`**The Signal**\n\nI am unable to find a bid in biotech today. The desk is flat.\n\n**What's Moving**\n- **Quiet** — no new company-level readout`),
    false,
  );
  assert.equal(
    isWriterRefusal(`**The Signal**\n\nI cannot write this dispatch. The feed is off-scope.`),
    true,
  );
});

test('built prompt is a preference, not a hard filter, and tells the model not to refuse', () => {
  const prompt = buildSourceContentPrompt(
    {},
    undefined,
    'Biotech-AI company execution only',
    'Dec 5 to Dec 7',
    undefined,
    undefined,
    undefined,
    [
      {
        subject: 'Biotech + AI Investors — Dec 7',
        content: BIOTECH_REFUSAL,
        generated_at: '2026-12-07T14:01:45.863Z',
      },
      {
        subject: 'Manufacturing is the tell',
        content: NORMAL_BRIEF,
        generated_at: '2026-11-20T14:00:00.000Z',
      },
    ],
  );

  assert.equal(/hard filter/i.test(prompt), false);
  assert.match(prompt, /never refuse/i);
  assert.match(prompt, /reasonably adjacent/i);
  assert.equal(prompt.includes('<prior_dispatch>I cannot write this dispatch'), false);
  assert.match(prompt, /<prior_dispatch>\*\*The Signal\*\*/);
  assert.match(prompt, /Manufacturing is the tell/);
});
