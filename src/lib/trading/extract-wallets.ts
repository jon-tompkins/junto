// Wallet-junto extractor: turns Hyperliquid whale position-change events into
// the same ExtractedSignal shape the tweet path produces, so a wallet-only
// junto feeds the existing decide step. No NLP — the signal is the on-chain move.
//
// A junto is a "wallet junto" when its sources are type='hyperliquid_wallet'
// (handle_or_url = the followed wallet address). One junto type per mandate.
import { getSupabase } from '@/lib/db/client';
import { getProcessedTweetIds } from './db';
import type { Mandate, ExtractedSignal } from './types';
import { loadRosterBook, scoreConsensus, type RosterBook } from './consensus';
import { isEarlyEntry, earlyEventAllowed, earlyEventFresh } from './early-entry';

const HYPURRSCAN = 'https://hypurrscan.io/address/';
const LOOKBACK_HOURS = 24;

export async function isWalletJunto(juntoId: string | null): Promise<boolean> {
  if (!juntoId) return false;
  const { data } = await getSupabase()
    .from('junto_sources')
    .select('sources!inner(type)')
    .eq('junto_id', juntoId)
    .eq('sources.type', 'hyperliquid_wallet')
    .limit(1);
  return !!(data && data.length);
}

export async function loadWalletSignals(
  mandate: Mandate,
): Promise<{ signals: ExtractedSignal[]; reviewedEventIds: string[]; eventCount: number }> {
  const empty = { signals: [], reviewedEventIds: [], eventCount: 0 };
  if (!mandate.junto_id) return empty;
  const supabase = getSupabase();

  // Followed wallet addresses = the junto's hyperliquid_wallet sources.
  const { data: srcRows } = await supabase
    .from('junto_sources')
    .select('sources!inner(handle_or_url, type)')
    .eq('junto_id', mandate.junto_id)
    .eq('sources.type', 'hyperliquid_wallet');
  const addresses = (srcRows || [])
    .map((r: any) => r.sources?.handle_or_url as string | undefined)
    .filter((a): a is string => !!a);
  if (addresses.length === 0) return empty;

  const since = new Date(Date.now() - LOOKBACK_HOURS * 3600 * 1000).toISOString();
  const { data: events } = await supabase
    .from('hl_wallet_events')
    .select('id, address, label, coin, kind, side, leverage, position_value, pct_of_account, detected_at')
    .in('address', addresses)
    .gte('detected_at', since)
    .order('detected_at', { ascending: false })
    .limit(200);

  const all = events || [];
  const allIds = all.map((e: any) => e.id as string);
  const processed = await getProcessedTweetIds(mandate.id, allIds);
  const fresh = all.filter((e: any) => !processed.has(e.id));

  // Latest exit per wallet+coin. An entry signal that a later 'closed' event
  // already undid is stale — copying it would open a position the trader no
  // longer holds (Nov 15: ETH short copied 20 min after the trader had closed it).
  const lastClose = new Map<string, string>();
  for (const e of all) {
    if (e.kind !== 'closed') continue;
    const k = `${e.address}|${e.coin}`;
    if (!lastClose.has(k) || e.detected_at > lastClose.get(k)!) lastClose.set(k, e.detected_at);
  }

  // Conviction = roster consensus + capital + %-of-book (consensus.ts), scored
  // against the live roster book; loaded lazily (exits don't need it).
  let book: RosterBook | null = null;
  const signals: ExtractedSignal[] = [];
  const early = isEarlyEntry(mandate);
  for (const e of fresh) {
    // Early-entry sleeve: a trader's add comes later in the move; only fresh opens trigger.
    if (early && !earlyEventAllowed(String(e.kind))) continue;
    if (early && !earlyEventFresh(String(e.kind), String(e.detected_at))) continue;
    if (e.kind !== 'closed' && e.kind !== 'decreased') {
      const closedAt = lastClose.get(`${e.address}|${e.coin}`);
      if (closedAt && closedAt > e.detected_at) continue; // superseded by a later exit
    }
    let direction: ExtractedSignal['direction'];
    if (e.kind === 'closed') {
      // Trailing-stop mandates don't propose a close when a trader exits: the
      // position rides its exchange-side stops (trailing-stops.ts).
      if (Number(mandate.trailing_stop_pct) > 0) continue;
      direction = 'exit';
    }
    else if (e.kind === 'opened' || e.kind === 'increased' || e.kind === 'flipped') {
      direction = e.side === 'short' ? 'short' : 'long';
    } else {
      continue; // 'decreased' = trim, informational only
    }
    const pct = Number(e.pct_of_account) || 0;
    const lev = Number(e.leverage) || 0;
    const who = e.label || `${String(e.address).slice(0, 8)}…`;
    const usd = Math.round(Number(e.position_value) || 0).toLocaleString();
    let conviction: ExtractedSignal['conviction'] = 4;
    let scoreNote = '';
    if (direction !== 'exit') {
      book ??= await loadRosterBook(mandate.junto_id!).catch(() => new Map() as RosterBook);
      const sc = scoreConsensus(book, String(e.coin), direction as 'long' | 'short', {
        address: String(e.address).toLowerCase(), value: Math.abs(Number(e.position_value) || 0), pct: pct / Math.max(1, lev),
      });
      conviction = sc.conviction;
      scoreNote = ` · ${sc.summary}`;
    }
    signals.push({
      ticker: String(e.coin).toUpperCase(),
      direction,
      conviction,
      rationale: (`${who} ${e.kind} ${e.side || ''} ${e.coin} — $${usd} (${pct.toFixed(0)}% of book, ${lev}x)`.replace(/\s+/g, ' ').trim()) + scoreNote,
      source_urls: [`${HYPURRSCAN}${e.address}`],
    });
  }

  return { signals, reviewedEventIds: allIds, eventCount: fresh.length };
}
