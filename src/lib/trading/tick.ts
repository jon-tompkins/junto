import { alpacaForMandate } from './client';
import {
  getActiveMandates,
  getMandateById,
  createPendingTrade,
  addJournalEntry,
  logSignal,
  logTickRun,
  getOpenTrades,
  createPendingAmendment,
  getPendingAmendmentsForTrade,
  getMandateOpenTickers,
  mandateHasAmendmentToday,
  markTweetsProcessed,
} from './db';
import { resolveFeed } from './feeds';
import { getHyperliquidMeta } from './hyperliquid';
import { decideTrades } from './decide';
import { suggestPortfolioAdjustments } from './adjustments';
import { decideAmendments } from './decide-amendments';
import { reviewPositions } from './review-positions';
import { monitorMandate } from './monitor';
import { protectMandate } from './protection';
import { rebalanceMandate } from './rebalance';
import { enforceStaleExits } from './stale-exit';
import { CATCH_UP_TAG } from './catch-up';
import { alertBlocked } from './block-alerts';

// A catch-up signal already has its candidate row (catch-up.ts) — stamp the
// decide outcome onto it instead of adding a second row (the shadow ledger
// scores one row per signal). Anything else gets its own skipped row.
async function logDecideRejection(mandateId: string, signal: import('./types').ExtractedSignal, reason: string) {
  if ((signal.rationale || '').startsWith(CATCH_UP_TAG)) {
    const sb = getSupabase();
    const { data } = await sb.from('trading_signals').select('id')
      .eq('mandate_id', mandateId).eq('ticker', signal.ticker).eq('direction', signal.direction)
      .like('decision_reason', 'catch-up candidate%')
      .gte('tick_at', new Date(Date.now() - 30 * 60_000).toISOString())
      .order('tick_at', { ascending: false }).limit(1);
    if (data?.[0]) {
      await sb.from('trading_signals').update({ decision_reason: reason.slice(0, 300) }).eq('id', data[0].id);
      return;
    }
  }
  await logSignal({ mandateId, signal, decision: 'skipped_guideline', decisionReason: reason.slice(0, 300) });
}
import { trailMandateStops, isTrailing, trailPricePct } from './trailing-stops';
import { capMarginToRisk, riskPerTradePct, profitLockEnabled, profitLockPlan, maxPositionMargin } from './profit-lock';
import { isEarlyEntry, earlySizeFraction } from './early-entry';
import { entriesPaused, checkDailyLoss, loadEntryContext, gateEntry, convictionFraction, singleTraderScale, autoEntries, autoExits, drawdownTripped, autoCapable, ALPACA_AUTO_DEFAULT_DAILY_ENTRIES, tickerHeldByOtherAlpacaMandate, notifyMandate, loadTape, planVolStop, copiedTraderLaddering, copiedLatestAddPx, type EntryContext } from './autopilot';
import { approveTrade } from './approval';
import { handleAmendmentCallback } from './amendment';
import { reconcileMandate } from './reconcile';
import { effectiveOrderCapUsd } from './live-guard-store';
import { sweepOrphans } from './orphans';
import { getSupabase } from '@/lib/db/client';
import { requestApproval } from './approval';
import { requestAmendmentApproval } from './amendment';
import type { Mandate, TickWindow } from './types';

// Claim today's position review for this mandate (atomic: only the first tick of
// the UTC day wins). Without this the review re-ran on every hourly/ws tick on
// days it proposed nothing (~30 Sonnet calls/day). If the claim errors, skip.
async function claimDailyReview(mandateId: string): Promise<boolean> {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const { data, error } = await getSupabase().from('trading_mandates')
      .update({ position_review_date: today })
      .eq('id', mandateId)
      .or(`position_review_date.is.null,position_review_date.lt.${today}`)
      .select('id');
    return !error && !!data?.length;
  } catch { return false; }
}

export interface TickResult {
  mandateId: string;
  mandateName: string;
  monitored: { opened: number; closed: number; journaled: number };
  tweetsReviewed: number;
  signals: number;
  decisions: number;
  proposed: number;
  amendments_proposed: number;
  position_review_suggested: number;
  adjustments: number;
  note?: string;
  errors: string[];
  portfolioMetrics?: {
    totalEquity: number;
    totalDeployedPct: number;
    largestPositionPct: number;
    top3ConcentrationPct: number;
  };
}

export async function runTick(window: TickWindow, opts?: { broker?: string; mandateId?: string }): Promise<TickResult[]> {
  // Single-mandate manual run: load it directly (by id) so an explicit "run tick"
  // works even if the mandate is paused — a deliberate user action, unlike the
  // scheduled cron which only sweeps active mandates.
  let mandates: Mandate[];
  if (opts?.mandateId) {
    const m = await getMandateById(opts.mandateId);
    mandates = m ? [m] : [];
  } else {
    const all = await getActiveMandates();
    // Optional broker scope: lets HL mandates tick 24/7 (HL never closes) on their
    // own cron while Alpaca mandates stay on the US-market-hours schedule.
    mandates = opts?.broker ? all.filter((m) => (m.broker || 'alpaca') === opts.broker) : all;
  }
  const results: TickResult[] = [];
  for (const mandate of mandates) {
    results.push(await tickMandateLocked(mandate, window));
  }
  return results;
}

// Per-mandate lock so the hourly cron, the ws-listener and the wallet-poll
// (all of which call runTick) can't run the same mandate concurrently — that
// is how two ticks could each approve the same entry or double-count caps.
// Lease expires after 8 min (cron maxDuration is 5), so a crashed tick can't
// wedge a mandate. If the lock itself errors we proceed (don't stall trading).
const TICK_LOCK_MS = 8 * 60_000;
async function tickMandateLocked(mandate: Mandate, window: TickWindow): Promise<TickResult> {
  const supabase = getSupabase();
  let locked = false;
  try {
    const now = new Date();
    const { data, error } = await supabase
      .from('trading_mandates')
      .update({ tick_lock_until: new Date(now.getTime() + TICK_LOCK_MS).toISOString() })
      .eq('id', mandate.id)
      .or(`tick_lock_until.is.null,tick_lock_until.lt.${now.toISOString()}`)
      .select('id');
    if (!error) {
      if (!data?.length) {
        return {
          mandateId: mandate.id, mandateName: mandate.name,
          monitored: { opened: 0, closed: 0, journaled: 0 }, tweetsReviewed: 0, signals: 0, decisions: 0,
          proposed: 0, amendments_proposed: 0, position_review_suggested: 0, adjustments: 0,
          note: 'tick_locked', errors: [],
        };
      }
      locked = true;
    }
  } catch { /* proceed unlocked */ }
  try {
    return await tickMandate(mandate, window);
  } finally {
    if (locked) await supabase.from('trading_mandates').update({ tick_lock_until: null }).eq('id', mandate.id).then(() => {}, () => {});
  }
}

async function tickMandate(mandate: Mandate, window: TickWindow): Promise<TickResult> {
  const result: TickResult = {
    mandateId: mandate.id,
    mandateName: mandate.name,
    monitored: { opened: 0, closed: 0, journaled: 0 },
    tweetsReviewed: 0,
    signals: 0,
    decisions: 0,
    proposed: 0,
    amendments_proposed: 0,
    position_review_suggested: 0,
    adjustments: 0,
    errors: [],
  };
  const persist = async () => {
    try {
      await logTickRun({
        mandateId: mandate.id,
        window,
        tweetsReviewed: result.tweetsReviewed,
        signalsExtracted: result.signals,
        decisionsMade: result.decisions,
        tradesProposed: result.proposed,
        monitoredOpened: result.monitored.opened,
        monitoredClosed: result.monitored.closed,
        monitoredJournaled: result.monitored.journaled,
        errors: result.errors,
        note: result.note,
      });
    } catch {
      // swallow — tick log failures shouldn't break the tick
    }
  };

  try {
    result.monitored = await monitorMandate(mandate);
  } catch (err: any) {
    result.errors.push(`monitor: ${err.message}`);
  }

  // A trade closed this tick → refresh the engine's trading-thoughts doc so its
  // self-authored lessons stay current. Best-effort; never breaks the tick.
  // Full-auto HL mandates regenerate on a weekly cron instead (so the weekly
  // changelog tweet reflects one coherent diff).
  const weeklyLearnings = mandate.broker === 'hyperliquid' && mandate.execution_mode === 'full_auto';
  if (result.monitored.closed > 0 && !weeklyLearnings) {
    try {
      const { regenerateLearnings } = await import('./learnings');
      await regenerateLearnings(mandate);
    } catch (err: any) {
      result.errors.push(`learnings: ${err.message}`);
    }
  }

  // Alpaca → DB drift correction. Runs after monitor (so trades it just
  // closed are no longer 'open') and before protect (so the protector sees
  // corrected qty/levels). Failures are non-fatal. (HL now implements the
  // order-mgmt reads/writes these need; both are no-ops until a position exists.)
  try {
    await reconcileMandate(mandate.id);
  } catch (err: any) {
    result.errors.push(`reconcile: ${err.message}`);
  }

  // HL: recover ghost trades and adopt orphan positions so nothing is naked.
  try {
    const notes = await sweepOrphans(mandate);
    if (notes.length) result.errors.push(`orphans: ${notes.join(', ')}`);
  } catch (err: any) {
    result.errors.push(`orphans: ${err.message}`);
  }

  // Hard daily-loss gate (HL): flattens + pauses before anything new happens.
  if (mandate.broker === 'hyperliquid') {
    try {
      const dl = await checkDailyLoss(mandate);
      if (dl.tripped) {
        result.note = `daily_loss_tripped ${dl.lossPct?.toFixed(1)}%`;
        await persist();
        return result;
      }
    } catch (err: any) {
      result.errors.push(`daily_loss: ${err.message}`);
    }
  }

  if (!mandate.junto_id) {
    result.note = 'no_junto_attached';
    await persist();
    return result;
  }

  let accountEquity = mandate.capital_allotted_usd;
  let positions: any[] = [];
  try {
    const alpaca = alpacaForMandate(mandate);
    const clock = await alpaca.getClock();
    if (!clock.is_open) {
      result.note = 'market_closed';
      await persist();
      return result;
    }
    const account = await alpaca.getAccount();
    // HL sizes off the real account equity so positions scale as it grows;
    // Alpaca keeps the allotted-capital ceiling.
    accountEquity = mandate.broker === 'hyperliquid'
      ? Number(account.equity) || mandate.capital_allotted_usd
      : Math.min(mandate.capital_allotted_usd, Number(account.equity) || mandate.capital_allotted_usd);
    positions = await alpaca.getPositions();
  } catch (err: any) {
    result.errors.push(`alpaca: ${err.message}`);
    await persist();
    return result;
  }

  // On a SHARED broker account (two Alpaca mandates on one login), `positions`
  // is the WHOLE account's book. Scope to THIS mandate's own slice (its
  // open/submitted trades) so book-capacity, concentration, and the positions
  // shown to the decide LLM reflect only what this mandate holds. Otherwise a
  // small-allocation mandate (e.g. Turnaround, $1k) sees a sibling's
  // multi-thousand book, reads isBookFull=true, and the LLM declines every
  // signal believing it's maxed out. Reused as the decide held-filter below.
  const ownTickers = await getMandateOpenTickers(mandate.id);
  const ownPositions = positions.filter((p: any) => ownTickers.has(String(p.symbol).toUpperCase()));

  // Book capacity check (short-term "no free capital" feature)
  const openNotional = ownPositions.reduce((sum: number, p: any) => sum + (Number(p.market_value) || 0), 0);
  const isBookFull = openNotional >= accountEquity * 0.82; // ~82%+ deployed = full book

  // Portfolio concentration metrics (Phase 1)
  const sortedByValue = [...ownPositions].sort((a: any, b: any) =>
    (Number(b.market_value) || 0) - (Number(a.market_value) || 0)
  );
  const top3Notional = sortedByValue.slice(0, 3).reduce((sum: number, p: any) => sum + (Number(p.market_value) || 0), 0);
  const top3ConcentrationPct = accountEquity > 0 ? (top3Notional / accountEquity) * 100 : 0;
  const largestPositionPct = accountEquity > 0 && sortedByValue.length > 0
    ? (Number(sortedByValue[0].market_value) || 0) / accountEquity * 100
    : 0;

  result.portfolioMetrics = {
    totalEquity: accountEquity,
    totalDeployedPct: accountEquity > 0 ? (openNotional / accountEquity) * 100 : 0,
    largestPositionPct: Number(largestPositionPct.toFixed(1)),
    top3ConcentrationPct: Number(top3ConcentrationPct.toFixed(1)),
  };

  let signals;
  let reviewedTwitterIds: string[] = [];
  try {
    // resolveFeed is null only without a junto, which returned above.
    const feed = (await resolveFeed(mandate))!;
    const loaded = await feed.load(mandate, {
      window, ownTickers, onReviewed: (n) => { result.tweetsReviewed = n; },
    });
    signals = loaded.signals;
    reviewedTwitterIds = loaded.reviewedIds;
    result.errors.push(...loaded.errors);
    result.signals = signals.length;
  } catch (err: any) {
    result.errors.push(`extract: ${err.message}`);
    await persist();
    return result;
  }

  // Close-window ticks still extract + monitor + amend (so exit/flip signals
  // get acted on) but skip opening fresh entries — no time for thesis to play
  // out and overnight gap risk is real.
  const ddStop = drawdownTripped(mandate, accountEquity);
  const paused = mandate.broker === 'hyperliquid' && (entriesPaused(mandate) || ddStop);
  if (ddStop) result.note = `max_drawdown ${mandate.max_drawdown_pct}% hit (equity $${accountEquity.toFixed(0)} vs $${mandate.capital_allotted_usd} allotted) — entries off`;
  else if (paused) result.note = `entries_paused_until ${String(mandate.entries_paused_until).slice(0, 16)}`;
  const allowNewEntries = window !== 'close' && !paused;
  let decisions: import('./types').TradeDecision[] = [];
  if (allowNewEntries) {
    try {
      // Scope the no-double-entry filter to THIS mandate's own open trades, not
      // the whole (possibly shared) broker account — otherwise a sibling
      // mandate's or an untracked orphan position silently blocks every signal
      // for that ticker (root cause of the July-3 trade-suggestion collapse).
      // ownPositions/ownTickers are the mandate's own slice of a shared account.
      const rejected: Array<{ signal: import('./types').ExtractedSignal; reason: string }> = [];
      decisions = await decideTrades({ mandate, signals, positions: ownPositions, accountEquity, isBookFull, ownHeldTickers: ownTickers, onReject: (signal, reason) => rejected.push({ signal, reason }) });
      result.decisions = decisions.length;
      for (const r of rejected) await logDecideRejection(mandate.id, r.signal, r.reason).catch(() => {});
      for (const r of rejected) await alertBlocked(mandate, { ticker: r.signal.ticker, side: String(r.signal.direction || '?'), conviction: r.signal.conviction }, r.reason);
    } catch (err: any) {
      result.errors.push(`decide: ${err.message}`);
      await persist();
      return result;
    }
  } else {
    result.note = 'close_window_amendments_only';
  }

  // Portfolio adjustment suggestions (reductions + idleness)
  try {
    const adjustments = await suggestPortfolioAdjustments(mandate, ownPositions, accountEquity);
    result.adjustments = adjustments.length;
  } catch (err: any) {
    result.errors.push(`adjustments: ${err.message}`);
  }

  const alpaca = alpacaForMandate(mandate);

  // For HL mandates, build the set of delisted/halted coins once so we never
  // generate a proposal card that the venue will only reject ("Trading is
  // halted"). Non-fatal if the meta fetch fails — fall back to no filter.
  const delistedHl = new Set<string>();
  if (mandate.broker === 'hyperliquid') {
    try {
      const universe = await getHyperliquidMeta(mandate.mode);
      for (const a of universe) if (a.isDelisted) delistedHl.add(a.name.toUpperCase());
    } catch {
      /* best-effort; venue still rejects on submit as backstop */
    }
  }

  // Entry gates + sqrt sizing context (HL), loaded once for this tick.
  let entryCtx: EntryContext | null = null;
  if (mandate.broker === 'hyperliquid' && decisions.length) {
    try { entryCtx = await loadEntryContext(mandate, accountEquity, ownPositions); } catch (err: any) { result.errors.push(`entry_ctx: ${err.message}`); }
  }

  for (const decision of decisions) {
    try {
      if (delistedHl.has(decision.ticker.toUpperCase())) {
        await logSignal({
          mandateId: mandate.id,
          signal: { ticker: decision.ticker, direction: decision.side, conviction: decision.conviction, source_urls: decision.source_urls },
          decision: 'skipped_guideline',
          decisionReason: 'delisted_asset',
        });
        continue;
      }
      if (mandate.broker === 'hyperliquid' && !entryCtx) {
        // Entry gates couldn't load (HL meta / wallet state down): fail closed.
        await logSignal({
          mandateId: mandate.id,
          signal: { ticker: decision.ticker, direction: decision.side, conviction: decision.conviction, source_urls: decision.source_urls },
          decision: 'skipped_guideline',
          decisionReason: 'gate: entry context unavailable (failing closed)',
        });
        continue;
      }
      const lastPrice = await alpaca.getLastTrade(decision.ticker);
      if (!lastPrice || lastPrice <= 0) {
        await logSignal({
          mandateId: mandate.id,
          signal: { ticker: decision.ticker, direction: decision.side, conviction: decision.conviction, source_urls: decision.source_urls },
          decision: 'skipped_guideline',
          decisionReason: 'no_quote',
        });
        continue;
      }

      // Sizing differs by venue: equities (Alpaca) trade in whole shares with a
      // sensible min of 1; crypto perps (Hyperliquid) trade FRACTIONAL coin
      // units, so flooring to an int and forcing min-1 turns a $100 idea on a
      // $59k coin into a 1-BTC ($59k) order. For HL keep the fractional qty
      // (the driver rounds to szDecimals) and skip if it's below HL's ~$10 min.
      const isHlMandate = mandate.broker === 'hyperliquid';
      let qty: number;
      let volStopPct: number | null = null; // set by the HL tape gate when it widens the stop
      if (isHlMandate) {
        // Margin-based sizing: decision.notional_usd is the capital (margin) to
        // commit — % of collateral. Leverage scales it into actual exposure, so
        // a $100 budget at 3x is a $300 notional position using $100 of margin.
        const leverage = Math.max(1, mandate.hl_max_leverage ?? 3);
        if (entryCtx) {
          // Smart sizing: conviction tier of the max margin, then × copy weight.
          decision.notional_usd = ((accountEquity * mandate.max_position_pct) / 100) * convictionFraction(Number(decision.conviction) || 3);
          const latestAddPx = await copiedLatestAddPx(decision.source_urls, decision.ticker.toUpperCase(), decision.side).catch(() => null);
          const v = gateEntry(mandate, entryCtx, decision, lastPrice, decision.notional_usd, leverage, latestAddPx);
          if (!v.ok) {
            await logSignal({
              mandateId: mandate.id,
              signal: { ticker: decision.ticker, direction: decision.side, conviction: decision.conviction, source_urls: decision.source_urls },
              decision: 'skipped_guideline',
              decisionReason: `gate: ${v.reason}`.slice(0, 200),
            });
            await alertBlocked(mandate, { ticker: decision.ticker, side: decision.side, conviction: decision.conviction }, `gate: ${v.reason}`, lastPrice);
            continue;
          }
          const early = isEarlyEntry(mandate);
          if (early) {
            // Early-entry sleeve: half the max position on a lone trader's fresh
            // open, full when 2+ roster wallets hold the same side. Rebalance
            // adds the rest as traders pile in or the trade reaches +arm.
            const holders = v.alignedHolders ?? 1;
            const frac = earlySizeFraction(holders);
            decision.notional_usd = maxPositionMargin(mandate, accountEquity) * frac;
            decision.entry_thesis = `Early-entry sleeve: copying a fresh open. ${decision.entry_thesis}\n\nSizing: ${holders} roster wallet${holders === 1 ? '' : 's'} hold ${decision.ticker} ${decision.side} → ${Math.round(frac * 100)}% of max position = $${decision.notional_usd.toFixed(2)} margin.`;
          } else {
          // sqrt-of-notional: hedges get small size, big conviction gets full.
          const convPct = Math.round(convictionFraction(Number(decision.conviction) || 3) * 100);
          decision.notional_usd = decision.notional_usd * v.weight;
          decision.entry_thesis = `${decision.entry_thesis}\n\nSizing: conviction ${decision.conviction} → ${convPct}% of max × copy weight ${Math.round(v.weight * 100)}% (copied traders hold $${Math.round(v.copiedNotional).toLocaleString()}) = $${decision.notional_usd.toFixed(2)} margin.`;
          }
          if (v.consensusChase) {
            const c = v.consensusChase;
            decision.notional_usd = decision.notional_usd * c.scale;
            decision.entry_thesis = `${decision.entry_thesis}\nConsensus chase: price is ${c.movedPct.toFixed(1)}% past the traders' ${latestAddPx ? 'latest add' : 'entry'} (normal max ${mandate.max_entry_chase_pct}%), allowed because ${c.holders} roster wallets hold ${decision.side} at ${Number.isFinite(c.ratio) ? c.ratio.toFixed(1) + ':1' : 'no opposing'} capital → size × ${c.scale} = $${decision.notional_usd.toFixed(2)} margin.`;
          }
          if (v.topUp && decision.notional_usd > v.topUp.roomMargin) {
            decision.notional_usd = v.topUp.roomMargin;
            decision.entry_thesis = `${decision.entry_thesis}\nCooldown top-up: already holding ${decision.ticker} ${decision.side} in profit inside the cooldown → add capped to the room left under max size = $${decision.notional_usd.toFixed(2)} margin.`;
          } else if (v.topUp) {
            decision.entry_thesis = `${decision.entry_thesis}\nCooldown top-up: already holding ${decision.ticker} ${decision.side} in profit inside the cooldown, under max size.`;
          }
          const single = early ? 1 : singleTraderScale(v.alignedHolders ?? 2);
          if (single < 1) {
            decision.notional_usd = decision.notional_usd * single;
            decision.entry_thesis = `${decision.entry_thesis}\nSingle trader: only one tracked wallet holds ${decision.ticker} ${decision.side} → size × ${single} = $${decision.notional_usd.toFixed(2)} margin.`;
          }

          // Tape gates: thin market / too volatile for any sane stop / copied
          // trader still laddering in. Otherwise widen the stop past recent
          // noise and shrink size so the $ at risk is unchanged. Fail closed.
          const coin = decision.ticker.toUpperCase();
          const basePct = isTrailing(mandate)
            ? trailPricePct(mandate, Number(mandate.trailing_stop_pct))
            : decision.stop_pct;
          let tapeSkip: string | null = null;
          try {
            const plan = planVolStop(basePct, await loadTape(mandate.mode, coin));
            if (!plan.ok) tapeSkip = plan.reason ?? 'tape gate';
            else {
              // Ladder = FLAG only (backtest Dec 8: waiting would have skipped a
              // +$107 STRK ladder short); the widened stop is what protects us.
              const ladder = await copiedTraderLaddering(decision.source_urls, coin, decision.side).catch(() => null);
              if (ladder) decision.entry_thesis = `${decision.entry_thesis}\n\n⚠️ Ladder: ${ladder.trim()}.`;
              if (plan.scale < 1) {
                volStopPct = plan.stopPct;
                decision.notional_usd = decision.notional_usd * plan.scale;
                decision.entry_thesis = `${decision.entry_thesis}\n\nVolatility: stop widened ${basePct.toFixed(2)}% → ${plan.stopPct.toFixed(2)}% to clear the last 15m range; size × ${plan.scale.toFixed(2)} so $ at risk is unchanged = $${decision.notional_usd.toFixed(2)} margin.`;
              }
            }
          } catch (err: any) {
            tapeSkip = `tape unavailable (failing closed): ${String(err?.message).slice(0, 80)}`;
          }
          if (tapeSkip) {
            await logSignal({
              mandateId: mandate.id,
              signal: { ticker: decision.ticker, direction: decision.side, conviction: decision.conviction, source_urls: decision.source_urls },
              decision: 'skipped_guideline',
              decisionReason: `gate: ${tapeSkip}`.slice(0, 200),
            });
            await alertBlocked(mandate, { ticker: decision.ticker, side: decision.side, conviction: decision.conviction }, `gate: ${tapeSkip}`, lastPrice);
            continue;
          }
        }
        // Risk cap: the loss at the stop on the whole position (what we hold
        // in the coin + this order) stays inside the per-trade risk budget.
        if (isTrailing(mandate)) {
          const riskStopPct = volStopPct ?? trailPricePct(mandate, Number(mandate.trailing_stop_pct));
          const held = entryCtx?.ownByCoin?.get(decision.ticker.toUpperCase());
          const risk = capMarginToRisk(decision.notional_usd, {
            equity: accountEquity,
            stopPct: riskStopPct,
            leverage,
            heldNotional: held && held.side === decision.side ? held.notional : 0,
          });
          if (risk.capped && risk.capNotional != null) {
            decision.entry_thesis = `${decision.entry_thesis}\n\nRisk cap: a ${riskStopPct.toFixed(2)}% stop may cost at most ${riskPerTradePct()}% of the account → position capped at $${risk.capNotional.toFixed(0)} notional; this order $${decision.notional_usd.toFixed(2)} → $${risk.margin.toFixed(2)} margin.`;
            decision.notional_usd = risk.margin;
          }
        }
        let exposureNotional = decision.notional_usd * leverage;
        // Over the live per-order cap? Size down to the cap (2% headroom for
        // price drift between sizing and the guard's own check) rather than
        // having the guard reject the whole entry.
        const orderCap = await effectiveOrderCapUsd(mandate, accountEquity).catch(() => null);
        if (orderCap && exposureNotional > orderCap * 0.98) {
          const capped = orderCap * 0.98;
          decision.entry_thesis = `${decision.entry_thesis}\n\nSize capped: $${exposureNotional.toFixed(0)} → $${capped.toFixed(0)} notional (per-order cap $${orderCap.toFixed(0)}).`;
          decision.notional_usd = capped / leverage;
          exposureNotional = capped;
        }
        if (exposureNotional < 10) {
          await logSignal({
            mandateId: mandate.id,
            signal: { ticker: decision.ticker, direction: decision.side, conviction: decision.conviction, source_urls: decision.source_urls },
            decision: 'skipped_guideline',
            decisionReason: 'below_min_notional',
          });
          continue;
        }
        qty = exposureNotional / lastPrice; // fractional; driver formats to szDecimals
      } else {
        qty = Math.max(1, Math.floor(decision.notional_usd / lastPrice));
      }
      // Trailing-stop mandates start at the trail distance, not the LLM's stop.
      // Trailing mandates: stop = margin trail ÷ leverage, and no take-profit —
      // exits ride the trail.
      const trailing = isTrailing(mandate);
      const stopPct = volStopPct ?? (trailing
        ? Number(trailPricePct(mandate, Number(mandate.trailing_stop_pct)).toFixed(2))
        : decision.stop_pct);
      decision.stop_pct = stopPct; // so the approval card shows the real stop
      if (trailing) decision.target_pct = 0;
      const stopPrice = decision.side === 'long'
        ? lastPrice * (1 - stopPct / 100)
        : lastPrice * (1 + stopPct / 100);
      const targetPrice = trailing ? null : decision.side === 'long'
        ? lastPrice * (1 + decision.target_pct / 100)
        : lastPrice * (1 - decision.target_pct / 100);

      const tradeId = await createPendingTrade({
        mandateId: mandate.id,
        ticker: decision.ticker,
        side: decision.side,
        qty,
        stopPrice,
        targetPrice,
        proposalPrice: lastPrice,
      });
      // A volatility-widened trail is per-trade: record it so approval places the
      // native trail at this distance and the trail tick doesn't snap it back.
      if (trailing && volStopPct != null) {
        await getSupabase().from('trades').update({ trail_pct: volStopPct }).eq('id', tradeId);
      }

      await addJournalEntry({
        tradeId,
        kind: 'entry',
        content: `Thesis: ${decision.entry_thesis}\n\nInvalidation: ${decision.invalidation}\n\nExpected hold: ~${decision.expected_hold_days}d. Conviction ${decision.conviction}/5.`,
        sourceUrls: decision.source_urls,
      });

      await logSignal({
        mandateId: mandate.id,
        signal: { ticker: decision.ticker, direction: decision.side, conviction: decision.conviction, rationale: decision.entry_thesis.slice(0, 300), source_urls: decision.source_urls },
        decision: 'skipped_awaiting_approval',
        decisionReason: 'awaiting_user_approval',
        tradeId,
      });

      if (entryCtx) {
        entryCtx.entriesToday++;
        entryCtx.lastEntryByCoin.set(decision.ticker.toUpperCase(), Date.now());
        entryCtx.openNotional += qty * lastPrice;
      }

      // Alpaca paper full-auto: no HL entry context, so cap auto entries per day
      // here; past the cap the trade falls back to a normal approval card.
      let alpacaAutoOk = false;
      if (mandate.broker !== 'hyperliquid' && autoCapable(mandate) && autoEntries(mandate)) {
        const cap = Number(mandate.max_new_positions_per_day) || ALPACA_AUTO_DEFAULT_DAILY_ENTRIES;
        const { count } = await getSupabase().from('trades').select('id', { count: 'exact', head: true })
          .eq('mandate_id', mandate.id).in('status', ['submitted', 'open', 'closed'])
          .gte('created_at', new Date().toISOString().slice(0, 10));
        alpacaAutoOk = (count ?? 0) < cap;
        if (!alpacaAutoOk) result.errors.push(`auto entry cap ${cap}/day reached — ${decision.ticker} sent for approval`);
        else if (await tickerHeldByOtherAlpacaMandate(mandate, decision.ticker)) {
          alpacaAutoOk = false;
          result.errors.push(`${decision.ticker} held by another Alpaca mandate (shared account) — sent for approval`);
        }
      }

      if ((mandate.broker === 'hyperliquid' && autoEntries(mandate)) || alpacaAutoOk) {
        // Full auto: execute now, then tell the group what happened.
        const res = await approveTrade(tradeId, 'auto');
        await notifyMandate(mandate, `🤖 <b>${mandate.name}</b> ${res.ok ? 'auto-entered' : 'could not auto-enter'} ${decision.side.toUpperCase()} ${decision.ticker} (~$${(qty * lastPrice).toFixed(0)}, ${profitLockEnabled(mandate) ? `${stopPct.toFixed(1)}% stop${volStopPct != null ? ' (volatility-widened, smaller size)' : ''}, profit-lock trail once it is up ${profitLockPlan(mandate).armPct.toFixed(1)}%` : isTrailing(mandate) ? (volStopPct != null ? `${volStopPct.toFixed(1)}% price trail (volatility-widened, smaller size), tightens if trader exits` : `${Number(mandate.trailing_stop_pct)}% margin trail, tightens if trader exits`) : `${decision.stop_pct}% stop`})\n${res.message}\n\n${clipText(decision.entry_thesis, 3000)}`);
      } else {
        await requestApproval({
          userId: mandate.user_id,
          mandateName: mandate.name,
          chatIdOverride: mandate.telegram_chat_id,
          tradeId,
          decision,
          entryPrice: lastPrice,
          leverage: mandate.broker === 'hyperliquid' ? Math.max(1, mandate.hl_max_leverage ?? 3) : 1,
        });
      }

      result.proposed++;
    } catch (err: any) {
      result.errors.push(`propose ${decision.ticker}: ${err.message}`);
    }
  }

  // Position amendments. Two sources, combined into one approval flow:
  //   1. Tweet-driven: any open trade touched by a fresh signal this tick.
  //   2. Daily review: ONCE per day (midday window), a full sweep of every
  //      open position against its thesis, journal notes, price action and the
  //      mandate's learnings — independent of whether a tweet arrived. This is
  //      the time-based "is anything worth adjusting?" check. Midday (16:30 UTC)
  //      deliberately dodges the open/close volatility windows.
  // Tweet-driven amendments are listed first so they win the per-trade/per-kind
  // dedup below if the two ever collide on the same position+kind.
  try {
    const openTrades = await getOpenTrades(mandate.id);
    if (openTrades.length > 0) {
      const reviewDriven = new Set<object>(); // LLM daily-review amendments: never auto-executed
      const amendments = await decideAmendments({
        mandate,
        signals,
        openTrades,
        positions,
      });

      // The daily position review is meant to run ONCE/day. The HL cron fires
      // the midday window every hour, which re-ran the review hourly and
      // re-proposed the same stop move each time (duplicate amendment cards).
      // Only run it if this mandate hasn't already had an amendment proposed
      // today — after the first proposal (whether the user applies or skips it),
      // no fresh review amendments stack on the same position that day.
      if (window === 'midday' && !(await mandateHasAmendmentToday(openTrades.map((t) => t.id))) && (await claimDailyReview(mandate.id))) {
        try {
          const reviewAmendments = await reviewPositions({ mandate, openTrades, positions });
          result.position_review_suggested = reviewAmendments.length;
          for (const r of reviewAmendments) reviewDriven.add(r);
          amendments.push(...reviewAmendments);
        } catch (err: any) {
          result.errors.push(`review: ${err.message}`);
        }
      }

      for (const amend of amendments) {
        try {
          const trade = openTrades.find((t) => t.id === amend.trade_id);
          if (!trade) continue;
          // Trailing-stop mandates: the exchange trail owns the stop and there
          // is no target, so only close suggestions are worth a ping.
          if (isTrailing(mandate) && amend.kind !== 'close') continue;
          // Avoid stacking duplicate pending amendments
          const pending = await getPendingAmendmentsForTrade(trade.id);
          if (pending.some((p) => p.kind === amend.kind)) continue;

          const oldValue =
            amend.kind === 'stop_move' ? trade.stop_price
            : amend.kind === 'target_move' ? trade.target_price
            : null;
          // Skip moves smaller than 2% — not worth a stop/target nudge or the
          // approval ping (per Jon: don't propose sub-2% adjustments).
          if (oldValue != null && amend.new_value != null && Math.abs(oldValue - amend.new_value) / oldValue < 0.02) continue;

          const amendmentId = await createPendingAmendment({
            tradeId: trade.id,
            kind: amend.kind,
            oldValue,
            newValue: amend.new_value,
            rationale: amend.rationale,
            sourceUrls: amend.source_urls,
          });

          if (amend.kind === 'close' && autoCapable(mandate) && autoExits(mandate) && !reviewDriven.has(amend)
            && (mandate.broker === 'hyperliquid' || !(await tickerHeldByOtherAlpacaMandate(mandate, trade.ticker)))) {
            const res = await handleAmendmentCallback({ data: `amend_approve:${amendmentId}` });
            await notifyMandate(mandate, `🤖 <b>${mandate.name}</b> auto-closed ${trade.ticker}: ${res.message}\nWhy: ${clipText(amend.rationale, 1500)}`);
            result.amendments_proposed++;
            continue;
          }
          await requestAmendmentApproval({
            userId: mandate.user_id,
            mandateName: mandate.name,
            chatIdOverride: mandate.telegram_chat_id,
            ticker: trade.ticker,
            amendmentId,
            kind: amend.kind,
            oldValue,
            newValue: amend.new_value,
            rationale: amend.rationale,
            sourceUrls: amend.source_urls,
          });

          result.amendments_proposed++;
        } catch (err: any) {
          result.errors.push(`amend ${amend.ticker}: ${err.message}`);
        }
      }
    }
  } catch (err: any) {
    result.errors.push(`amend: ${err.message}`);
  }

  // Deterministic staleness limit (48h, <2 aligned roster traders) — code-enforced.
  try { await enforceStaleExits(mandate); } catch (err: any) { result.errors.push(`stale_exit: ${err.message}`); }

  // Scale open HL positions up/down as aggregate roster conviction changes.
  // Runs before the trailing pass so an add's stop is re-placed at full size.
  try {
    if (mandate.broker === 'hyperliquid' && mandate.execution_mode === 'full_auto') {
      const rb = await rebalanceMandate(mandate, accountEquity, { allowAdds: !entriesPaused(mandate) && !drawdownTripped(mandate, accountEquity) });
      for (const r of rb) {
        if (r.action === 'error') result.errors.push(`rebalance ${r.ticker}: ${r.detail}`);
        else if (r.action === 'scaled_up' || r.action === 'scaled_down') {
          await notifyMandate(mandate, r.action === 'scaled_up' ? `📐 Scaled up ${r.ticker} — ${r.detail}` : `📐 Trimmed ${r.ticker} — ${r.detail}`).catch(() => {});
        }
      }
    }
  } catch (err: any) {
    result.errors.push(`rebalance: ${err.message}`);
  }

  // Trailing stops ratchet stop_price first so the protector re-attaches at the
  // trailed level if a stop leg is missing.
  try {
    const trail = await trailMandateStops(mandate);
    for (const r of trail) {
      if (r.action !== 'error' && r.action !== 'replace_failed') continue;
      // Benign race (26 of 29 non-outage tick errors Nov–Dec): the stop was already
      // replaced or filled between read and modify. The next tick re-reads the live
      // order / the monitor records the close, so keep it out of `errors` (which
      // the watchdog alerts on) and just log it.
      if (/not found \(already replaced or filled\)/.test(String(r.detail))) { console.warn(`[tick] trail ${r.ticker}: ${r.detail}`); continue; }
      result.errors.push(`trail ${r.ticker}: ${r.detail}`);
    }
  } catch (err: any) {
    result.errors.push(`trail: ${err.message}`);
  }

  // Ensure every open position carries live GTC OCO protection. Catches
  // newly-filled entries from this tick, and re-attaches stops for any
  // position whose legs have expired or were canceled out-of-band.
  try {
    await protectMandate(mandate.id);
  } catch (err: any) {
    result.errors.push(`protect: ${err.message}`);
  }

  // Mark every tweet we just showed the extractor as processed for this
  // mandate, so the next tick within the 24h lookback window doesn't re-run
  // the LLM over the same posts. Idempotent upsert.
  if (reviewedTwitterIds.length > 0) {
    try {
      await markTweetsProcessed(mandate.id, reviewedTwitterIds);
    } catch (err: any) {
      result.errors.push(`mark_processed: ${err.message}`);
    }
  }

  await persist();
  return result;
}

/** Trim long text for a Telegram alert (4096-char cap) at a word boundary, marking the cut with "…". */
function clipText(text: string, max: number): string {
  const t = String(text || '');
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.8 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}
