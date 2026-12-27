import { getSupabase } from '@/lib/db/client';
import { logSignal } from './db';
import { loadRosterBook, scoreConsensus } from './consensus';
import type { Mandate, ExtractedSignal } from './types';

// Catch-up entries (HL copy mandates). Entries are normally event-driven (a roster
// trader opens/adds), so if we are flat on a coin the roster is STILL heavily
// positioned in — we were stopped out, closed early, or an event was consumed
// while we held the opposite side — nothing ever brings us back in. This pass
// turns strong, current roster consensus into ordinary signals, which then go
// through the same decide step, entry gates (cooldown, chase check, caps) and
// sizing as any other signal.
//
// Conviction comes from scoreConsensus (consensus + capital + %-of-book). Needs 2+ aligned traders
// that outnumber the other side by 2+ and 2x its notional, coins we already
// hold are never touched, and each coin is tried at most once per cooldown.
// Every candidate is logged with the '[catch-up' prefix so its value can be
// measured separately from event-driven entries.
export const CATCH_UP_MIN_ALIGNED = 2;
export const CATCH_UP_MIN_LEAD = 2;
export const CATCH_UP_NOTIONAL_RATIO = 2;
export const CATCH_UP_COOLDOWN_HOURS = 12;
export const CATCH_UP_MAX_PER_TICK = 3;
export const CATCH_UP_TAG = '[catch-up]';
// Only copy consensus that is MOVING: at least one aligned roster trader must have
// opened/added/flipped into this coin+side recently. Without this, a roster
// change (new wallets seeded with old positions) fired copies of stale books
// (Dec 9 HYPE short right after the roster refresh). Stale candidates are still
// logged (decision skipped) so the shadow ledger measures them.
export const CATCH_UP_FRESH_HOURS = 24;

// Freshness exemption (Jon, Dec 27 2026): a unanimous, full-conviction book
// (5+ roster traders on one side, nobody opposing) is copied even when they are
// holding rather than adding — Dec 25-27 the roster sat 7-8v0 long BTC ($27M)
// and the stale gate kept us flat. Cooldown/chase/caps still apply downstream.
export const CATCH_UP_UNANIMOUS_MIN = 5;
export function unanimousFullConviction(score: { n: number; other: number; conviction: number }): boolean {
  return score.conviction === 5 && score.other === 0 && score.n >= CATCH_UP_UNANIMOUS_MIN;
}

export async function loadCatchUpSignals(mandate: Mandate, ownTickers: Set<string>): Promise<ExtractedSignal[]> {
  if (mandate.broker !== 'hyperliquid' || !mandate.junto_id || mandate.execution_mode !== 'full_auto') return [];
  const sb = getSupabase();
  const book = await loadRosterBook(mandate.junto_id);
  const since = new Date(Date.now() - CATCH_UP_COOLDOWN_HOURS * 3_600_000).toISOString();
  const { data: recent } = await sb.from('trading_signals').select('ticker')
    .eq('mandate_id', mandate.id).gte('tick_at', since).like('rationale', `${CATCH_UP_TAG}%`);
  const cooling = new Set((recent || []).map((r: any) => String(r.ticker).toUpperCase()));

  const cands: Array<{ coin: string; side: 'long' | 'short'; score: ReturnType<typeof scoreConsensus> }> = [];
  for (const [coin, e] of book) {
    if (ownTickers.has(coin) || cooling.has(coin)) continue;
    const side: 'long' | 'short' = e.long.length >= e.short.length ? 'long' : 'short';
    const score = scoreConsensus(book, coin, side);
    if (score.n < CATCH_UP_MIN_ALIGNED || score.n - score.other < CATCH_UP_MIN_LEAD) continue;
    if (score.notional < CATCH_UP_NOTIONAL_RATIO * score.otherNotional) continue;
    cands.push({ coin, side, score });
  }
  cands.sort((x, y) => y.score.notional - x.score.notional);

  const top = cands.slice(0, CATCH_UP_MAX_PER_TICK);
  const fresh = await freshEntries(top.flatMap((c) => c.score.aligned.map((h) => h.address)), top.map((c) => c.coin));

  const signals: ExtractedSignal[] = [];
  for (const c of top) {
    const sig: ExtractedSignal = {
      ticker: c.coin,
      direction: c.side,
      conviction: c.score.conviction,
      rationale: `${CATCH_UP_TAG} roster is ${c.score.n} ${c.side} vs ${c.score.other} opposite on ${c.coin}; we are flat — consensus entry (${c.score.summary})`,
      // The aligned wallets ARE the source — without these the decide step's
      // attribution gate silently dropped every accepted catch-up entry.
      source_urls: c.score.aligned.slice(0, 3).map((h) => `https://hypurrscan.io/address/${h.address}`),
    };
    if (!unanimousFullConviction(c.score) && !c.score.aligned.some((h) => fresh.has(`${h.address.toLowerCase()}|${c.coin}|${c.side}`))) {
      await logSignal({ mandateId: mandate.id, signal: sig, decision: 'skipped_guideline', decisionReason: `catch-up stale: no aligned roster open/add in ${CATCH_UP_FRESH_HOURS}h` }).catch(() => {});
      continue;
    }
    signals.push(sig);
    await logSignal({ mandateId: mandate.id, signal: sig, decision: 'skipped_guideline', decisionReason: 'catch-up candidate (sent to decide; see later rows for outcome)' }).catch(() => {});
  }
  return signals;
}

/** address|COIN|side keys with an opened/increased/flipped event in the freshness window. */
async function freshEntries(addresses: string[], coins: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!addresses.length || !coins.length) return out;
  const since = new Date(Date.now() - CATCH_UP_FRESH_HOURS * 3_600_000).toISOString();
  const { data, error } = await getSupabase().from('hl_wallet_events')
    .select('address, coin, side')
    .in('address', [...new Set(addresses)])
    .in('coin', [...new Set(coins)])
    .in('kind', ['opened', 'increased', 'flipped'])
    .gte('detected_at', since);
  if (error) throw new Error(`catch-up freshness: ${error.message}`); // fail closed: caller drops catch-ups this tick
  for (const e of (data || []) as any[]) out.add(`${String(e.address).toLowerCase()}|${String(e.coin).toUpperCase()}|${e.side}`);
  return out;
}
