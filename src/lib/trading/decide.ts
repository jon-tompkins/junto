import { getAnthropic } from '@/lib/synthesis/client';
import { buildScorecardBlock } from './trader-scorecard';
import { NO_INVENTED_RULES } from './no-invented-rules';
import { recordCost, anthropicSonnetCostCents } from '@/lib/costs';
import type { Mandate, ExtractedSignal, TradeDecision } from './types';
import type { AlpacaPosition } from './alpaca';
import { getTradingStyle } from './styles';

const SONNET_MODEL = 'claude-sonnet-4-6';

export interface DecisionContext {
  mandate: Mandate;
  signals: ExtractedSignal[];
  positions: AlpacaPosition[];
  accountEquity: number;
  isBookFull?: boolean;
  // Diagnostic only: receives the raw decision-LLM text before parsing. Used by
  // tick-debug to surface WHY decide returned an empty list. No behaviour change.
  onRaw?: (text: string) => void;
  // Receives every candidate the step passed on, with a one-line reason, so a
  // skipped signal is never silent (Dec 8: ETH catch-up rejected 7x, no trace).
  onReject?: (signal: ExtractedSignal, reason: string) => void;
  // The tickers THIS mandate already holds (its own open/submitted trades).
  // On a shared broker account, `positions` is the whole account's book — using
  // it for the no-double-entry filter blocks a mandate from trading names that
  // belong to a sibling mandate (or are untracked orphans). Pass this so the
  // filter is scoped to the mandate's own slice. Falls back to `positions`.
  ownHeldTickers?: Set<string>;
}

export async function decideTrades(ctx: DecisionContext): Promise<TradeDecision[]> {
  const { mandate, signals, positions, accountEquity, isBookFull = false } = ctx;
  if (signals.length === 0) return [];

  const heldSymbols = ctx.ownHeldTickers
    ? new Set(Array.from(ctx.ownHeldTickers).map((t) => t.toUpperCase()))
    : new Set(positions.map((p) => p.symbol.toUpperCase()));
  const candidates = signals.filter((s) => {
    if (s.direction === 'hold') return false;
    // Exit signals belong exclusively to the amendment engine (close/adjust an open
    // position). Feeding an exit on a held ticker into the open-a-position engine made
    // it argue "HOLD — do not exit" and render that as a contradictory BUY proposal
    // right alongside the amendment engine's "Close at market" card. Never open on exit.
    if (s.direction === 'exit') return false;
    if (mandate.allowed_tickers && !mandate.allowed_tickers.includes(s.ticker)) return false;
    if (mandate.blocked_tickers && mandate.blocked_tickers.includes(s.ticker)) return false;
    if (heldSymbols.has(s.ticker)) return false;
    // HL convictions are scored from roster consensus/capital/%-of-book
    // (consensus.ts) — 2 is a real, minimum-size signal there; 1 is noise.
    const floor = mandate.broker === 'hyperliquid' ? 2 : 3;
    if (s.conviction < floor) {
      if (mandate.broker === 'hyperliquid') ctx.onReject?.(s, `conviction ${s.conviction} below floor ${floor}`);
      return false;
    }
    return true;
  });

  if (candidates.length === 0) return [];

  // A/B take-all sleeve: no LLM judgement — every candidate that cleared the
  // filters above becomes a decision; code gates (chase/cooldown/volume/tape/
  // exposure) in tick.ts still apply.
  if (mandate.decide_mode === 'take_all') {
    const out = takeAllDecisions(candidates, mandate, accountEquity);
    const taken = new Set(out.map((d) => d.ticker));
    for (const s of candidates) if (!taken.has(s.ticker.toUpperCase())) ctx.onReject?.(s, 'take_all: no source to attribute');
    return out;
  }

  const positionsBlock = positions.length
    ? positions
        .map(
          (p) =>
            `${p.symbol} ${p.side} qty=${p.qty} entry=${p.avg_entry_price} now=${p.current_price} pnl%=${(Number(p.unrealized_plpc) * 100).toFixed(2)}`,
        )
        .join('\n')
    : '(none)';

  const signalsBlock = candidates
    .map(
      (s, i) =>
        `[${i + 1}] ${s.ticker} ${s.direction} conviction=${s.conviction}\n  rationale: ${s.rationale}\n  sources: ${s.source_urls.join(', ')}`,
    )
    .join('\n\n');

  const style = getTradingStyle(mandate.style);
  const styleBlock = style
    ? `Investing style — channel ${style.name}:\n${style.philosophy}\n\n`
    : '';

  const useLearnings = mandate.use_learnings && !!mandate.learnings?.trim();
  const learningsBlock = useLearnings
    ? `\n\nLessons from this mandate's own trade history (apply these — they were earned from real results; weight the recurring-mistake lessons heavily):\n${mandate.learnings}`
    : '';

  let scorecardBlock = '';
  if (mandate.broker === 'hyperliquid') {
    try { scorecardBlock = await buildScorecardBlock(mandate.id); } catch { /* evidence is optional */ }
  }

  const system = `You are a disciplined portfolio manager running a mandate. For each candidate signal, decide whether to open a position. You must respect the mandate's guidelines exactly.${style ? `\n\nYou operate in the style of ${style.name}. Let that philosophy govern how you read setups, size positions, and which signals you reject — but the mandate's hard rules (sizing caps, ticker filters, loss limits) always override the style.` : ''}${useLearnings ? '\n\nYou also have a record of lessons learned from your own past trades. Let those lessons shape sizing, setup selection, and which signals you reject.' : ''}

For every position you open, you write an entry thesis that captures:
- the specific edge being expressed
- expected holding period
- what would invalidate the thesis
- stop and target as percentages off entry (typical: stop 5-10%, target 15-25%, asymmetric to the upside)

${mandate.broker === 'hyperliquid'
  ? `Position size is set by code from your conviction score: 5 = full max position, 4 = 85%, 3 = 70%, 1-2 = 50%, then scaled down when the copied traders hold little of the coin. Use the full 1-5 range honestly — reserve 5 for several top traders aligned with large size, 1-2 for thin or hedge-like positioning. Still return a positive notional_usd (it is overridden).`
  : 'Use conservative position sizing. max_position_pct caps each notional as a % of equity.'}
${mandate.broker === 'hyperliquid'
  ? `Side-level results are a SIZING input, never a veto (owner rule, Dec 27 2026): do not reject a signal because longs (or shorts) as a group have been losing — at most lower that signal's conviction by one step. A conviction-5 signal (full roster consensus) MUST be opened; if you have concerns, express them by returning conviction 4, not by rejecting it. Portfolio-level concerns are also NOT grounds to reject a conviction-4 signal (owner rule, Dec 31 2026): risk budget already used, correlation with open positions, book near capacity, or how a side/coin has done before — open it one conviction step lower instead (code caps total exposure separately). Only reject a conviction-4 signal for reasons about THIS signal itself (e.g. thin/unknown wallet, hedge-like size, illiquid coin, stale or contradicted positioning), and in "rejected" set "kind": "signal"; any rejection driven by portfolio-level concerns must say "kind": "portfolio".\n`
  : ''}Reject low-quality signals — it is fine to return an empty list. For EVERY candidate you do not open, add an entry to "rejected" with a one-line reason.

${isBookFull ? 'PORTFOLIO STATUS: The book is currently near or at max risk capacity (most capital is already deployed in open positions). You may still propose trades, but the user will be warned that free capital is limited.' : ''}

When returning decisions, include a basic sector label if possible (e.g. "AI/Tech", "Crypto", "Biotech", "Financials").

Output strict JSON only:
{ "decisions": [
  { "ticker": "AAPL", "side": "long", "notional_usd": 5000, "entry_thesis": "...", "invalidation": "...", "stop_pct": 7, "target_pct": 20, "expected_hold_days": 30, "source_urls": ["..."], "conviction": 4 }
],
  "rejected": [ { "ticker": "XYZ", "reason": "one line: why not", "kind": "signal" } ] }`;

  const user = `${styleBlock}Mandate guidelines:
${mandate.guidelines}${learningsBlock}${scorecardBlock}

Account equity: $${accountEquity.toFixed(2)}
Max position size: ${mandate.max_position_pct}% (= $${((accountEquity * mandate.max_position_pct) / 100).toFixed(2)})
Daily loss limit: ${mandate.daily_loss_limit_pct}%

Current open positions:
${positionsBlock}

Candidate signals:
${signalsBlock}

Return JSON.`;

  const anthropic = getAnthropic();
  const res = await anthropic.messages.create({
    model: SONNET_MODEL,
    max_tokens: 3000,
    system: system + NO_INVENTED_RULES,
    messages: [{ role: 'user', content: user }],
  });

  // Record inference cost
  const inputTokens = (res as any).usage?.input_tokens ?? 0;
  const outputTokens = (res as any).usage?.output_tokens ?? 0;
  recordCost({
    supplier: 'anthropic',
    operation: 'trading.decideTrades',
    cost_cents: anthropicSonnetCostCents(inputTokens, outputTokens),
    usage_amount: inputTokens + outputTokens,
    usage_unit: 'tokens',
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    metadata: { mandate_id: mandate.id, model: SONNET_MODEL },
  });

  const rawText = res.content
    .filter((b) => b.type === 'text')
    .map((b: any) => b.text)
    .join('');
  ctx.onRaw?.(rawText);

  const text = res.content
    .filter((b) => b.type === 'text')
    .map((b: any) => b.text)
    .join('');

  const rejectRest = (accepted: Set<string>, reasons: Map<string, string>, fallback: string) => {
    if (!ctx.onReject) return;
    for (const s of candidates) {
      const k = s.ticker.toUpperCase();
      if (accepted.has(k)) continue;
      try { ctx.onReject(s, reasons.get(k) || fallback); } catch { /* logging only */ }
    }
  };

  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    const forced = mandate.broker === 'hyperliquid' ? applyFullConvictionOverride(candidates, [], new Map(), mandate, accountEquity) : [];
    rejectRest(new Set(forced.map((d) => d.ticker)), new Map(), 'decide: no JSON from model');
    return forced;
  }

  // Per-ticker source URLs from the candidate signals — used to backfill a
  // decision's attribution when the model drops source_urls. Signals carry
  // real post URLs from extraction, so this recovers a resolvable source
  // without an extra round-trip.
  const signalUrlsByTicker = new Map<string, string[]>();
  for (const s of candidates) {
    const arr = signalUrlsByTicker.get(s.ticker) || [];
    for (const u of s.source_urls) if (typeof u === 'string' && u) arr.push(u);
    signalUrlsByTicker.set(s.ticker, arr);
  }

  try {
    const parsed = JSON.parse(jsonMatch[0]);
    const decisions = Array.isArray(parsed.decisions) ? parsed.decisions : [];
    const maxNotional = (accountEquity * mandate.max_position_pct) / 100;
    // The model may only act on the candidates it was shown: ticker must be a
    // candidate, side must match that candidate's direction, one decision per
    // ticker, and cited URLs must come from that ticker's signals.
    const dirByTicker = new Map<string, Set<string>>();
    for (const s of candidates) {
      const k = s.ticker.toUpperCase();
      if (!dirByTicker.has(k)) dirByTicker.set(k, new Set());
      dirByTicker.get(k)!.add(s.direction);
    }
    const seenTickers = new Set<string>();
    const mapped = decisions
      .filter((d: any) => {
        if (
          typeof d.ticker !== 'string' ||
          !['long', 'short'].includes(d.side) ||
          !(Number(d.notional_usd) > 0) ||
          typeof d.entry_thesis !== 'string'
        ) return false;
        const k = d.ticker.toUpperCase();
        if (!dirByTicker.get(k)?.has(d.side)) {
          console.warn(`[decide] dropping ${d.ticker} ${d.side} — not a candidate signal / direction mismatch`);
          return false;
        }
        if (seenTickers.has(k)) return false;
        seenTickers.add(k);
        return true;
      })
      .map((d: any) => {
        const ticker = d.ticker.toUpperCase();
        const allowedUrls = new Set(signalUrlsByTicker.get(ticker) || []);
        const fromModel = Array.isArray(d.source_urls) ? d.source_urls.filter((u: any) => typeof u === 'string' && allowedUrls.has(u)) : [];
        // Backfill from the originating signal when the model omitted sources.
        // Dedupe so the same post/author doesn't repeat in the attribution.
        const source_urls = [...new Set(fromModel.length ? fromModel : (signalUrlsByTicker.get(ticker) || []))];
        return {
          ticker,
          side: d.side,
          notional_usd: Math.min(Number(d.notional_usd), maxNotional),
          entry_thesis: String(d.entry_thesis),
          invalidation: String(d.invalidation || ''),
          stop_pct: Math.max(2, Math.min(20, Number(d.stop_pct) || 7)),
          target_pct: Math.max(5, Math.min(50, Number(d.target_pct) || 15)),
          expected_hold_days: Math.max(1, Math.min(365, Number(d.expected_hold_days) || 14)),
          source_urls,
          conviction: Math.max(1, Math.min(5, Math.round(Number(d.conviction) || 3))),
        };
      }) as TradeDecision[];

    // Attribution gate: a trade must cite at least one source. If it isn't
    // strong enough to point at a source, it isn't strong enough to trade.
    const attributed: TradeDecision[] = [];
    for (const d of mapped) {
      if (d.source_urls.length === 0) {
        console.warn(`[decide] dropping ${d.ticker} ${d.side} — no resolvable source_urls (attribution gate)`);
        continue;
      }
      attributed.push(d);
    }
    const reasons = new Map<string, string>();
    const portfolioRejects = new Set<string>();
    for (const r of Array.isArray(parsed.rejected) ? parsed.rejected : []) {
      if (r && typeof r.ticker === 'string') {
        reasons.set(r.ticker.toUpperCase(), `decide: ${String(r.reason || 'no reason given')}`.slice(0, 300));
        if (isPortfolioLevelReject(r)) portfolioRejects.add(r.ticker.toUpperCase());
      }
    }
    for (const d of mapped) if (!attributed.includes(d)) reasons.set(d.ticker.toUpperCase(), 'decide: accepted but no source to attribute (attribution gate)');
    const final = mandate.broker === 'hyperliquid'
      ? applyPortfolioNoVeto(candidates, applyFullConvictionOverride(candidates, attributed, reasons, mandate, accountEquity), reasons, portfolioRejects, mandate, accountEquity)
      : attributed;
    rejectRest(new Set(final.map((d) => d.ticker.toUpperCase())), reasons, 'decide: not selected (no reason given)');
    return final;
  } catch {
    const forced = mandate.broker === 'hyperliquid' ? applyFullConvictionOverride(candidates, [], new Map(), mandate, accountEquity) : [];
    rejectRest(new Set(forced.map((d) => d.ticker)), new Map(), 'decide: unparseable model output');
    return forced;
  }
}

/** Pure: candidate signals → decisions, one per ticker, no model call (take_all sleeve). */
export function takeAllDecisions(candidates: ExtractedSignal[], mandate: Pick<Mandate, 'max_position_pct'>, accountEquity: number): TradeDecision[] {
  const maxNotional = (accountEquity * mandate.max_position_pct) / 100;
  const seen = new Set<string>();
  const out: TradeDecision[] = [];
  for (const s of candidates) {
    const ticker = s.ticker.toUpperCase();
    if (s.direction !== 'long' && s.direction !== 'short') continue;
    if (seen.has(ticker)) continue;
    const source_urls = [...new Set(s.source_urls.filter((u) => typeof u === 'string' && u))];
    if (!source_urls.length) continue;
    seen.add(ticker);
    out.push({
      ticker,
      side: s.direction,
      notional_usd: maxNotional,
      entry_thesis: `Take-all sleeve (A/B vs LLM-filtered mandate): copying roster signal as-is. ${s.rationale || ''}`.trim().slice(0, 1200),
      invalidation: 'Copied trader exits, or trailing stop hit.',
      stop_pct: 7,
      target_pct: 15,
      expected_hold_days: 3,
      source_urls,
      conviction: s.conviction,
    });
  }
  return out;
}

/**
 * Pure (HL only): full roster consensus overrides the decide model (Jon, Dec 27 2026).
 * - A conviction-5 candidate the model rejected/dropped is opened anyway at
 *   conviction 4 (85% size): the model's doubt becomes a sizing haircut, not a veto.
 * - A conviction-5 candidate the model accepted can be sized down at most one step.
 * Code gates in tick.ts (cooldown, chase, caps, drawdown) still apply afterwards.
 */
export function applyFullConvictionOverride(
  candidates: ExtractedSignal[],
  decisions: TradeDecision[],
  reasons: Map<string, string>,
  mandate: Pick<Mandate, 'max_position_pct'>,
  accountEquity: number,
): TradeDecision[] {
  const out = decisions.map((d) => ({ ...d }));
  const byTicker = new Map(out.map((d) => [d.ticker.toUpperCase(), d]));
  for (const s of candidates) {
    if (s.conviction < 5 || (s.direction !== 'long' && s.direction !== 'short')) continue;
    const k = s.ticker.toUpperCase();
    const existing = byTicker.get(k);
    if (existing) {
      if (existing.side === s.direction && existing.conviction < 4) existing.conviction = 4;
      continue;
    }
    const [forced] = takeAllDecisions([s], mandate, accountEquity);
    if (!forced) continue; // no attributable source — nothing to copy
    const why = reasons.get(k);
    forced.conviction = 4;
    forced.entry_thesis = `Full-conviction override: roster consensus is conviction 5, so the decide step's doubt only trims size (conviction 4) instead of skipping.${why ? ` Decide said: ${why.replace(/^decide: /, '')}` : ''} ${s.rationale || ''}`.trim().slice(0, 1200);
    out.push(forced);
    byTicker.set(k, forced);
    reasons.delete(k);
  }
  return out;
}

// Portfolio-level wording the model uses when it vetoes on book state rather than the signal.
const PORTFOLIO_REASON_RE = /risk budget|correlat|concentrat|book (is )?(near|at|full)|max risk capacity|existing (eth|btc|\w+) (long|short)|(longs|shorts) (as a group|have been|are) (losing|lost)|side-level|stressed/i;

/** Pure: did the model reject this for portfolio-level reasons (kind or wording)? */
export function isPortfolioLevelReject(r: { reason?: unknown; kind?: unknown }): boolean {
  if (String(r.kind || '').toLowerCase() === 'portfolio') return true;
  return PORTFOLIO_REASON_RE.test(String(r.reason || ''));
}

/**
 * Pure (HL only): a conviction-4 candidate rejected for portfolio-level reasons
 * (risk budget, correlation, book capacity, side history) is opened anyway one
 * step lower, at conviction 3 (Jon, Dec 31 2026 — ZEC was vetoed twice on "risk
 * budget"/"correlation" and ran +29%). Signal-specific rejections stand. Code
 * gates (exposure cap, chase, cooldown, drawdown) still apply afterwards.
 */
export function applyPortfolioNoVeto(
  candidates: ExtractedSignal[],
  decisions: TradeDecision[],
  reasons: Map<string, string>,
  portfolioRejects: Set<string>,
  mandate: Pick<Mandate, 'max_position_pct'>,
  accountEquity: number,
): TradeDecision[] {
  const out = [...decisions];
  const taken = new Set(out.map((d) => d.ticker.toUpperCase()));
  for (const s of candidates) {
    const k = s.ticker.toUpperCase();
    if (s.conviction !== 4 || taken.has(k) || !portfolioRejects.has(k)) continue;
    const [forced] = takeAllDecisions([s], mandate, accountEquity);
    if (!forced) continue;
    const why = reasons.get(k);
    forced.conviction = 3;
    forced.entry_thesis = `Portfolio-concern override: conviction-4 roster signal; the decide step's portfolio-level doubt only trims size (conviction 3) instead of skipping.${why ? ` Decide said: ${why.replace(/^decide: /, '')}` : ''} ${s.rationale || ''}`.trim().slice(0, 1200);
    out.push(forced);
    taken.add(k);
    reasons.delete(k);
  }
  return out;
}
