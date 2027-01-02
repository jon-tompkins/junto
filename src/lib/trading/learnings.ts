import { isTrailing } from './trailing-stops';
import { NO_INVENTED_RULES } from './no-invented-rules';
import { getAnthropic } from '@/lib/synthesis/client';
import { recordCost, anthropicSonnetCostCents } from '@/lib/costs';
import {
  getClosedTrades,
  getJournalEntriesForTrades,
  saveMandateLearnings,
  getOpenTrades,
} from './db';
import { alpacaForMandate } from './client';
import type { Mandate } from './types';
import { buildScorecardBlock } from './trader-scorecard';
import { loadActivityBlock } from './activity-check';

const SONNET_MODEL = 'claude-sonnet-4-6'; // still used for cost-rate bookkeeping
const LEARNINGS_MODEL = 'claude-fable-5-2';
const MIN_TRADES = 3;

// Synthesizes the engine's "trading thoughts" — a self-authored doc distilling
// what the mandate has learned from its own closed trades + live portfolio context.
// Enhanced for daily cron: now factors current open positions/state and any new notes/changes.
// Driven by post-mortems, user notes, and live book. Saved onto the mandate.
// Manual REGENERATE (with 24h cooldown) and on-close auto-regen continue unchanged.
// Daily cron at /api/admin/trading/daily-learnings-update (CRON_SECRET protected) ensures fresh synthesis.
const BY_DESIGN = `

IMPORTANT: exchange-side stops are this mandate's intentional, designed exit mechanism (a stop from entry, then a trailing stop that locks in profit once the trade has run). Never treat a stop-out, a trailing stop, or the absence of a take-profit as a process violation or mistake. Ignore any earlier lesson claiming otherwise. Internal bookkeeping notes starting with '[rebalance' are system data, not opposing positions or user input.`;
// Jon, Dec 8: HL signal conviction is scored by code (consensus.ts) from roster
// consensus + aligned capital + margin-%-of-account. Lessons may adjust for wallet
// track records but must not re-derive conviction or impose blanket per-kind caps.
const CONVICTION_BY_DESIGN = `

IMPORTANT: signal conviction is pre-scored by code from three factors the owner chose — roster consensus (aligned vs opposing traders), aligned capital, and margin committed as % of each trader's account. Lessons may adjust for individual wallet track records, but must not tell the engine to ignore those factors, re-derive conviction from other inputs, or impose blanket caps by signal type (e.g. "all catch-ups at conviction 2"). Signals logged before Dec 8 2026 used an older scoring (catch-ups flat at 4, events by %-of-book/leverage), so judge their results with that in mind. Single-trader entries (one roster wallet, long or short) are allowed by the owner (Dec 10 2026) and the engine automatically halves their size; lessons may raise the bar for specific unproven wallets but must not require 2+ aligned traders for longs (or any side) as a blanket rule. Side-level results (e.g. "longs are losing", "shorts are losing") are a SIZING input only (owner rule, Dec 27 2026): a lesson may say to size that side down one conviction step, but must never tell the engine to reject or avoid a side — full-consensus (conviction 5) signals are always taken.`;

export async function regenerateLearnings(mandate: Mandate): Promise<string> {
  const closed = await getClosedTrades(mandate.id, 40);

  if (closed.length < MIN_TRADES) {
    const text = `Not enough closed trades yet (${closed.length}). Need at least ${MIN_TRADES} to synthesize patterns. The engine will start building its trading thoughts once more trades close out.`;
    await saveMandateLearnings(mandate.id, text);
    return text;
  }

  const tradeIds = closed.map((t) => t.id);
  const journal = await getJournalEntriesForTrades(tradeIds, ['post_mortem', 'note', 'entry']);

  // Enhanced: fetch current open portfolio positions/state for context in synthesis
  let portfolioContext = 'No open positions detected.';
  try {
    const alp = alpacaForMandate(mandate as any);
    const positions: any[] = await alp.getPositions().catch(() => []);
    if (positions.length > 0) {
      portfolioContext = positions
        .map((p) => `${p.symbol} ${p.side || 'long'} qty:${p.qty} entry:${p.avg_entry_price} unrealized_pnl:${p.unrealized_pl}`)
        .join(' | ');
    }
  } catch {}

  // Note: new notes/changes since last update are already surfaced via journal entries on closed trades;
  // live open positions now explicitly included below so synthesis factors current book state.
  const byTrade = new Map<string, any[]>();
  for (const e of journal) {
    const arr = byTrade.get(e.trade_id) || [];
    arr.push(e);
    byTrade.set(e.trade_id, arr);
  }

  const now = Date.now();
  const blocks = closed.map((t) => {
    const entries = byTrade.get(t.id) || [];
    const pm = entries.find((e) => e.kind === 'post_mortem');
    const thesis = entries.find((e) => e.kind === 'entry');
    const notes = entries.filter((e) => e.kind === 'note' && !String(e.content).startsWith('[rebalance'));
    const pnl = t.realized_pnl_usd != null ? `$${t.realized_pnl_usd.toFixed(2)}` : 'n/a';
    const scores = pm && (pm.process_score || pm.outcome_score)
      ? ` [process ${pm.process_score ?? '?'}/5, outcome ${pm.outcome_score ?? '?'}/5]`
      : '';
    const closedAt = (t as any).exit_at ? Date.parse((t as any).exit_at) : null;
    const ageDays = closedAt ? Math.max(0, Math.round((now - closedAt) / 86_400_000)) : null;
    const age = ageDays != null ? ` (closed ${ageDays}d ago)` : '';
    const lines = [
      `### ${t.ticker} ${t.side} — PnL ${pnl}${scores}${age}`,
    ];
    if (thesis?.content) lines.push(`Thesis: ${thesis.content.slice(0, 400)}`);
    if (pm?.content) lines.push(`Post-mortem: ${pm.content.slice(0, 500)}`);
    for (const n of notes) lines.push(`User note: ${n.content.slice(0, 400)}`);
    return lines.join('\n');
  });

  const system = `You are the reflective memory of a disciplined trading mandate. You are handed the mandate's own closed-trade history — entry theses, post-mortems with process/outcome scores (1-5), and the user's own notes.

Write a concise "trading thoughts" document: the lessons this mandate has earned from its own results. This document will be fed back into the engine that proposes future trades, so make it actionable and specific.

Cover:
- What is working: setups/theses that produced good process AND good outcomes (skill, not luck).
- Recurring mistakes: patterns behind low process scores (bad theses, poor sizing, ignoring invalidation). These are the lessons — weight them heavily.
- Signal from the user's notes: what the human flagged that the engine should internalize.
- Concrete adjustments to apply going forward (e.g. "tighten stops on momentum names", "require a catalyst before sizing up", "avoid X setup").

Weight recent trades more heavily than old ones — each trade is tagged with how long ago it closed. A lesson from a trade 60+ days ago is lower-confidence than a pattern showing up in the last few weeks; if the recent record contradicts an older lesson, trust the recent one and let the stale lesson fade. Note when the book of evidence is thin.

Be honest and terse. Bad process with a lucky win is still bad process. No fluff, no restating the mandate's rules back. Under 600 words, markdown with short sections.`;

  const user = `Mandate: ${mandate.name}
Guidelines (for context — do not just repeat these back):
${mandate.guidelines}

Current open portfolio positions/state:
${portfolioContext}

Closed trades (most recent first), ${closed.length} total:

${blocks.join('\n\n')}

Write the trading thoughts document. Factor in live open positions when distilling lessons (e.g. sizing, risk management patterns visible in current book). Recent notes/changes since prior synthesis are reflected in the journaled entries.`;

  let scorecard = '';
  try { scorecard = await buildScorecardBlock(mandate.id); } catch { /* optional */ }
  let activity = '';
  // Activity goal applies to autopilot HL mandates (Jon, Dec 10).
  if (mandate.broker === 'hyperliquid' && (mandate as any).execution_mode === 'full_auto') {
    try { activity = await loadActivityBlock(mandate.id); } catch { /* optional */ }
  }
  const anthropic = getAnthropic();
  const res = await anthropic.messages.create({
    model: LEARNINGS_MODEL,
    max_tokens: 16000, // Fable reasoning ate 6000 on Dec 28 (truncated, not saved); doc itself is <600 words
    system: system + (isTrailing(mandate) ? BY_DESIGN : '') + (mandate.broker === 'hyperliquid' ? CONVICTION_BY_DESIGN : '') + NO_INVENTED_RULES,
    messages: [{ role: 'user', content: user + (scorecard ? `${scorecard}\n\nUse the shadow-ledger evidence to sanity-check lessons drawn from the (few) trades actually taken; it covers signals we rejected too.` : '') + (activity ? `\n\n${activity}` : '') }],
  });

  // Record inference cost
  const inputTokens = (res as any).usage?.input_tokens ?? 0;
  const outputTokens = (res as any).usage?.output_tokens ?? 0;
  recordCost({
    supplier: 'anthropic',
    operation: 'trading.regenerateLearnings',
    cost_cents: anthropicSonnetCostCents(inputTokens, outputTokens),
    usage_amount: inputTokens + outputTokens,
    usage_unit: 'tokens',
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    metadata: { mandate_id: mandate.id, model: LEARNINGS_MODEL, cost_rate: 'sonnet-estimate' },
  });

  // Never overwrite the learnings with a truncated doc.
  if ((res as any).stop_reason === 'max_tokens') throw new Error('learnings truncated (max_tokens) — not saved');

  const text = res.content
    .filter((b) => b.type === 'text')
    .map((b: any) => b.text)
    .join('')
    .trim();

  const out = text || 'Could not synthesize learnings this run.';
  await saveMandateLearnings(mandate.id, out);
  return out;
}
