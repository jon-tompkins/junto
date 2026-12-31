import { getSupabase } from '@/lib/db/client';
import { getPendingAmendmentsForTrade, createPendingAmendment, getOpenTrades } from './db';
import { handleAmendmentCallback, requestAmendmentApproval } from './amendment';
import { autoExits, notifyMandate } from './autopilot';
import { loadRosterBook, scoreConsensus } from './consensus';
import type { Mandate } from './types';

// Deterministic staleness limit for copy-trade (Hyperliquid) mandates: a position
// held >= STALE_AFTER_HOURS is re-scored with the same roster-consensus conviction
// used for entries (consensus.ts); it keeps running while that conviction is
// >= STALE_MIN_CONVICTION and is closed once it drops below (Jon, Dec 31 2026:
// hold on conviction, not on a trader count). This is enforced HERE, by code, at exactly the limit — the
// LLM prompts are told not to invent or announce time rules (no-invented-rules.ts).
export const STALE_AFTER_HOURS = 48;
export const STALE_MIN_CONVICTION = 3;
const TAG = '[stale-exit]';

export async function enforceStaleExits(mandate: Mandate): Promise<string[]> {
  if (mandate.broker !== 'hyperliquid' || !mandate.junto_id) return [];
  const trades = await getOpenTrades(mandate.id);
  const now = Date.now();
  const due = trades.filter((t) => t.status === 'open' && t.entry_at && (now - Date.parse(t.entry_at)) / 3_600_000 >= STALE_AFTER_HOURS);
  if (!due.length) return [];

  // Fail safe: if the roster book can't load, skip this round (don't close blind).
  const book = await loadRosterBook(mandate.junto_id).catch(() => null);
  if (!book) return [];
  const out: string[] = [];

  for (const t of due) {
    const sc = scoreConsensus(book, String(t.ticker).toUpperCase(), t.side === 'short' ? 'short' : 'long');
    if (sc.conviction >= STALE_MIN_CONVICTION) continue; // conviction still stands — let it run
    const heldH = (now - Date.parse(t.entry_at as string)) / 3_600_000;
    const rationale = `${TAG} Held ${heldH.toFixed(1)}h (review after ${STALE_AFTER_HOURS}h): roster conviction now ${sc.conviction} (need ${STALE_MIN_CONVICTION}) — ${sc.summary}. Closing.`;

    const pending = (await getPendingAmendmentsForTrade(t.id)).find((p) => p.kind === 'close' && String(p.rationale).startsWith(TAG));
    const amendmentId = pending?.id ?? await createPendingAmendment({ tradeId: t.id, kind: 'close', oldValue: null, newValue: null, rationale, sourceUrls: [] });

    if (autoExits(mandate)) {
      const res = await handleAmendmentCallback({ data: `amend_approve:${amendmentId}` });
      await notifyMandate(mandate, `⏱ <b>${mandate.name}</b> stale-exit ${t.ticker}: ${res.message}\n${rationale.slice(TAG.length + 1)}`).catch(() => {});
      out.push(`${t.ticker}: ${res.message}`);
    } else if (!pending) {
      await requestAmendmentApproval({
        userId: mandate.user_id, mandateName: mandate.name, chatIdOverride: mandate.telegram_chat_id,
        ticker: t.ticker, amendmentId, kind: 'close', oldValue: null, newValue: null, rationale, sourceUrls: [],
      });
      out.push(`${t.ticker}: approval requested`);
    }
  }
  return out;
}
