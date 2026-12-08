// Roster-consensus conviction for HL copy mandates (Jon, Dec 8): every signal's
// conviction is a function of three things, read from the live roster book —
//   1. consensus  — aligned roster traders vs those on the other side
//   2. capital    — aligned notional (and it must dwarf the opposing notional)
//   3. commitment — how much of their own account (margin) the aligned traders put in
// Used for both event signals (a trader opened/added) and catch-up entries, so a
// lone $50k punt and six wallets short $47M no longer arrive at the same score.
import { getSupabase } from '@/lib/db/client';
import { rosterAddresses } from './rebalance';

export type Holder = { address: string; value: number; pct: number };
export type RosterBook = Map<string, { long: Holder[]; short: Holder[] }>;

const STALE_MS = 2 * 3_600_000;

export async function loadRosterBook(juntoId: string): Promise<RosterBook> {
  const sb = getSupabase();
  const [roster, statesRes] = await Promise.all([
    rosterAddresses(juntoId),
    sb.from('hl_wallet_state').select('address, account_value, positions, updated_at'),
  ]);
  const book: RosterBook = new Map();
  const staleBefore = Date.now() - STALE_MS;
  for (const st of (statesRes.data || []) as any[]) {
    const addr = String(st.address).toLowerCase();
    if (!roster.has(addr)) continue;
    if (st.updated_at && Date.parse(st.updated_at) < staleBefore) continue;
    const acct = Number(st.account_value) || 0;
    for (const p of st.positions || []) {
      const coin = String(p.coin).toUpperCase();
      const value = Math.abs(Number(p.positionValue) || 0);
      const lev = Math.max(1, Number(p.leverage) || 1);
      const e = book.get(coin) || { long: [], short: [] };
      // %-of-book = MARGIN committed / account value — leverage-neutral (the
      // mandate follows direction, never leverage). Notional/account hit 500%+.
      (Number(p.szi) > 0 ? e.long : e.short).push({ address: addr, value, pct: acct > 0 ? (value / lev / acct) * 100 : 0 });
      book.set(coin, e);
    }
  }
  return book;
}

export type ConsensusScore = {
  conviction: 1 | 2 | 3 | 4 | 5;
  aligned: Holder[]; n: number; other: number; notional: number; otherNotional: number; medianPct: number;
  summary: string;
};

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const fmtM = (v: number) => `$${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M`;

/**
 * Score a coin/side from the roster book. `trigger` = the trader whose event fired
 * the signal; counted even if their snapshot hasn't caught up yet.
 * base 2, then:
 *   consensus: lead ≥4 → +2, lead ≥2 → +1, lead ≤0 → −1
 *   capital:   aligned ≥$10M → +2, ≥$1M → +1, <$100k → −1 (positive points only
 *              when aligned notional ≥ 2× opposing)
 *   commitment: median aligned margin-%-of-account ≥10% → +1, <2% → −1
 * clamp 1..5, then consensus caps it — capital alone can't make a 5:
 *   lead ≥4 → max 5, lead 2–3 → max 4, lead 1 (incl. single trader) → max 3, lead ≤0 → max 2.
 */
export function scoreConsensus(book: RosterBook, coin: string, side: 'long' | 'short', trigger?: Holder): ConsensusScore {
  const e = book.get(coin.toUpperCase()) || { long: [], short: [] };
  const aligned = [...(side === 'long' ? e.long : e.short)];
  const opposed = side === 'long' ? e.short : e.long;
  if (trigger && !aligned.some((h) => h.address === trigger.address.toLowerCase())) aligned.push(trigger);

  const n = aligned.length, other = opposed.length;
  const notional = aligned.reduce((a, h) => a + h.value, 0);
  const otherNotional = opposed.reduce((a, h) => a + h.value, 0);
  const medianPct = median(aligned.map((h) => h.pct).filter((p) => p > 0));
  const lead = n - other;

  const cons = lead >= 4 ? 2 : lead >= 2 ? 1 : lead <= 0 ? -1 : 0;
  const dominant = notional >= 2 * otherNotional;
  const cap = notional < 100_000 ? -1 : !dominant ? 0 : notional >= 10e6 ? 2 : notional >= 1e6 ? 1 : 0;
  const commit = medianPct >= 10 ? 1 : medianPct > 0 && medianPct < 2 ? -1 : 0;

  const ceiling = lead >= 4 ? 5 : lead >= 2 ? 4 : lead === 1 ? 3 : 2;
  const c = Math.min(ceiling, 2 + cons + cap + commit);
  const conviction = Math.max(1, Math.min(5, c)) as ConsensusScore['conviction'];
  const summary = `consensus ${n}v${other}, ${fmtM(notional)} vs ${fmtM(otherNotional)}, median ${medianPct.toFixed(0)}% of account (margin) → conviction ${conviction}`;
  return { conviction, aligned: [...aligned].sort((a, b) => b.value - a.value), n, other, notional, otherNotional, medianPct, summary };
}
